// lib/features/conversation/data/repositories/conversation_repository.dart
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:uuid/uuid.dart';
import '../../../../core/services/storage_service.dart';
import '../../../../core/services/supabase_service.dart';
import '../../../coach_chat/domain/entities/unified_coach_result.dart';
import '../services/memory_service.dart';
import '../../domain/entities/conversation.dart';
import '../../domain/entities/message.dart';

class ConversationDeleteOutcome {
  const ConversationDeleteOutcome({
    required this.deleted,
    this.deletedOwnerUserId,
    this.cleanupError,
    this.cleanupStackTrace,
  });

  const ConversationDeleteOutcome.notFound()
      : deleted = false,
        deletedOwnerUserId = null,
        cleanupError = null,
        cleanupStackTrace = null;

  final bool deleted;
  final String? deletedOwnerUserId;

  /// A secondary local cleanup failed after the conversation row was already
  /// committed as deleted. Callers must continue their own cascades, then may
  /// surface this error without pretending the primary delete rolled back.
  final Object? cleanupError;
  final StackTrace? cleanupStackTrace;
}

/// 建立對話時，登入的帳號已經不是呼叫端預期的那一個（流程開始之後換了帳號或
/// 登出）。什麼都沒寫。
class ConversationOwnerChangedException implements Exception {
  const ConversationOwnerChangedException();

  @override
  String toString() =>
      'ConversationOwnerChangedException: signed-in account changed';
}

class ConversationRepository {
  ConversationRepository({
    MemoryService? memoryService,
    @visibleForTesting String? Function()? currentUserIdOverride,
  })  : _memoryService = memoryService ?? MemoryService(),
        _currentUserIdOverride = currentUserIdOverride;

  final _uuid = const Uuid();
  final MemoryService _memoryService;

  /// Test seam only — production callers leave it null and resolve the
  /// signed-in user through [SupabaseService].
  final String? Function()? _currentUserIdOverride;
  static const _legacyConversationMigrationLockedKey =
      'legacy_conversation_migration_locked';

  String? get _currentUserId {
    final override = _currentUserIdOverride;
    return override != null ? override() : SupabaseService.currentUser?.id;
  }

  void _lockLegacyConversationsIfNeeded() {
    final settingsBox = StorageService.settingsBox;
    if (settingsBox.get(_legacyConversationMigrationLockedKey) == true) {
      return;
    }

    final hasOwnerlessConversation = StorageService.conversationsBox.values.any(
      (conversation) => conversation.ownerUserId == null,
    );

    if (!hasOwnerlessConversation) {
      return;
    }

    settingsBox.put(_legacyConversationMigrationLockedKey, true);
  }

  List<Conversation> getAllConversations() {
    final currentUserId = _currentUserId;
    if (currentUserId == null) {
      return const [];
    }

    _lockLegacyConversationsIfNeeded();

    return StorageService.conversationsBox.values
        .where((conversation) => conversation.ownerUserId == currentUserId)
        .toList()
      ..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
  }

  Conversation? getConversation(String id) {
    final currentUserId = _currentUserId;
    if (currentUserId == null) {
      return null;
    }

    _lockLegacyConversationsIfNeeded();
    final conversation = StorageService.conversationsBox.get(id);
    if (conversation == null || conversation.ownerUserId != currentUserId) {
      return null;
    }

    return conversation;
  }

  /// [expectedOwnerUserId]：呼叫端開始這個流程時登入的帳號（例如首頁分析草稿）。
  /// 給了就在寫入當下核對現在登入的還是他，不是就丟
  /// [ConversationOwnerChangedException]、什麼都不寫；不給維持原本的行為。
  Future<Conversation> createConversation({
    required String name,
    required List<Message> messages,
    String? partnerId,
    String? expectedOwnerUserId,
  }) async {
    final currentUserId = _currentUserId;
    if (currentUserId == null) {
      throw StateError(
          'Cannot create a conversation without an authenticated user.');
    }
    if (expectedOwnerUserId != null &&
        expectedOwnerUserId.trim() != currentUserId.trim()) {
      throw const ConversationOwnerChangedException();
    }

    final now = DateTime.now();
    final conversation = Conversation(
      id: _uuid.v4(),
      name: name,
      messages: messages,
      createdAt: now,
      updatedAt: now,
      currentRound: _calculateRoundCount(messages),
      ownerUserId: currentUserId,
      partnerId: partnerId,
    );

    await StorageService.conversationsBox.put(conversation.id, conversation);
    return conversation;
  }

  /// Returns all conversations attached to [partnerId], sorted by updatedAt
  /// descending. partnerId is globally unique (UUID v5 derived from
  /// conversationId, see PartnerIdFactory) so this is implicitly owner-safe.
  List<Conversation> listByPartner(String partnerId) {
    return StorageService.conversationsBox.values
        .where((c) => c.partnerId == partnerId)
        .toList()
      ..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
  }

  Future<void> updateConversation(Conversation conversation) async {
    final currentUserId = _currentUserId;
    if (currentUserId == null) {
      throw StateError(
          'Cannot update a conversation without an authenticated user.');
    }

    conversation.ownerUserId ??= currentUserId;

    if (conversation.ownerUserId != currentUserId) {
      throw StateError(
          'Conversation does not belong to the current signed-in user.');
    }

    conversation.currentRound = _calculateRoundCount(conversation.messages);
    await _maybeGenerateSummary(conversation);
    conversation.updatedAt = DateTime.now();
    await conversation.save();
  }

  Future<ConversationDeleteOutcome> deleteConversation(String id) async {
    final conversation = getConversation(id);
    if (conversation == null) {
      return const ConversationDeleteOutcome.notFound();
    }

    await StorageService.conversationsBox.delete(id);
    try {
      await _deleteCoachChatForConversation(id);
      return ConversationDeleteOutcome(
        deleted: true,
        deletedOwnerUserId: conversation.ownerUserId,
      );
    } catch (error, stackTrace) {
      return ConversationDeleteOutcome(
        deleted: true,
        deletedOwnerUserId: conversation.ownerUserId,
        cleanupError: error,
        cleanupStackTrace: stackTrace,
      );
    }
  }

  Future<void> deleteAll() async {
    final currentUserId = _currentUserId;
    if (currentUserId == null) {
      return;
    }

    final conversationIds = StorageService.conversationsBox.values
        .where((conversation) => conversation.ownerUserId == currentUserId)
        .map((conversation) => conversation.id)
        .toList();

    await Future.wait(
      conversationIds.map(StorageService.conversationsBox.delete),
    );
    await Future.wait(conversationIds.map(_deleteCoachChatForConversation));
  }

  /// legacy-17 與 unified 兩段清理各自獨立 try-catch：任一段失敗不得連坐
  /// 另一段（review P2-1，否則留下隱私孤兒 rows）。首個錯誤照原 stack trace
  /// 重拋，維持既有 cleanupError 回報慣例。
  Future<void> _deleteCoachChatForConversation(String conversationId) async {
    Object? firstError;
    StackTrace? firstStackTrace;

    try {
      if (Hive.isBoxOpen('coach_chat_results')) {
        final ids = StorageService.coachChatResultsBox.values
            .where((result) => result.conversationId == conversationId)
            .map((result) => result.id)
            .toList();
        await Future.wait(ids.map(StorageService.coachChatResultsBox.delete));
      }
    } catch (error, stackTrace) {
      firstError = error;
      firstStackTrace = stackTrace;
    }

    // 教練統一 Phase D：unified box 的 conversation-scope rows 也要跟著清，
    // 否則刪對話後留下孤兒教練紀錄（隱私縫）。box 未開時跳過不炸。
    try {
      if (Hive.isBoxOpen('unified_coach_results')) {
        final unifiedBox = StorageService.unifiedCoachResultsBox;
        final unifiedIds = unifiedBox.values
            .where(
              (r) =>
                  r.scopeType == CoachScopeType.conversation &&
                  r.scopeId == conversationId,
            )
            .map((r) => r.id)
            .toList();
        await Future.wait(unifiedIds.map(unifiedBox.delete));
      }
    } catch (error, stackTrace) {
      if (firstError == null) {
        firstError = error;
        firstStackTrace = stackTrace;
      }
    }

    if (firstError != null) {
      Error.throwWithStackTrace(firstError, firstStackTrace!);
    }
  }

  List<Message> parseMessages(String rawText) {
    final lines = rawText.trim().split('\n');
    final messages = <Message>[];

    for (final line in lines) {
      final trimmed = line.trim();
      if (trimmed.isEmpty) continue;

      final isFromMe = trimmed.startsWith('我:') || trimmed.startsWith('我：');
      final isFromThem = trimmed.startsWith('她:') ||
          trimmed.startsWith('她：') ||
          trimmed.startsWith('他:') ||
          trimmed.startsWith('他：');

      if (!isFromMe && !isFromThem) continue;

      final content = trimmed.substring(2).trim();
      if (content.isEmpty) continue;

      messages.add(Message(
        id: _uuid.v4(),
        content: content,
        isFromMe: isFromMe,
        timestamp: DateTime.now(),
      ));
    }

    return messages;
  }

  /// Create messages from a list of maps (for chat-style input)
  List<Message> createMessagesFromList(List<Map<String, dynamic>> messageList) {
    return messageList
        .map((m) => Message(
              id: _uuid.v4(),
              content: m['content'] as String,
              isFromMe: m['isFromMe'] as bool,
              timestamp: DateTime.now(),
            ))
        .toList();
  }

  int _calculateRoundCount(List<Message> messages) {
    return messages.where((message) => !message.isFromMe).length;
  }

  Future<void> _maybeGenerateSummary(Conversation conversation) async {
    final summarizedRounds = conversation.summaries
            ?.fold<int>(0, (total, summary) => total + summary.roundsCovered) ??
        0;
    final availableOlderRounds = conversation.currentRound -
        summarizedRounds -
        MemoryService.maxRecentRounds;

    if (availableOlderRounds < MemoryService.minRoundsPerSummary) {
      return;
    }

    final fromRound = summarizedRounds;
    final toRound = summarizedRounds + availableOlderRounds;
    if (toRound <= fromRound) {
      return;
    }

    final summary = await _memoryService.generateSummary(
      conversation,
      fromRound,
      toRound,
    );

    if (summary.roundsCovered <= 0 || summary.content.trim().isEmpty) {
      return;
    }

    final alreadyCovered = conversation.summaries?.any(
          (existing) =>
              existing.roundsCovered == summary.roundsCovered &&
              existing.content == summary.content,
        ) ??
        false;
    if (alreadyCovered) {
      return;
    }

    conversation.addSummary(summary);
    if (conversation.ownerUserId == null && _currentUserId != null) {
      conversation.ownerUserId = _currentUserId;
      unawaited(conversation.save());
    }
  }
}
