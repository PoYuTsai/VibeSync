// lib/features/partner/presentation/providers/partner_providers.dart
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../analysis/data/providers/analysis_record_providers.dart';
import '../../../analysis/data/services/analysis_archive_lifecycle.dart';
import '../../../analysis/domain/entities/analysis_record.dart';
import '../../../conversation/data/providers/conversation_providers.dart';
import '../../../conversation/domain/entities/conversation.dart';
import '../../data/repositories/partner_repository.dart';
import '../../domain/entities/partner.dart';
import '../../domain/extensions/partner_aggregates.dart';
import '../../domain/services/partner_light_history.dart';

/// Single instance for the app lifecycle. Construction is cheap (just box
/// references), no auth dependency.
final partnerRepositoryProvider = Provider<PartnerRepository>((ref) {
  return PartnerRepository();
});

/// Single Partner by id. Returns null if absent (deleted / merged away).
final partnerByIdProvider = Provider.family<Partner?, String>((ref, id) {
  final repo = ref.watch(partnerRepositoryProvider);
  return repo.getById(id);
});

/// Owner-scoped Partner list. Auth scope binding ensures account swaps
/// rebuild the list (login_screen invalidates authConversationScopeProvider).
final partnerListProvider = Provider<List<Partner>>((ref) {
  final userId = ref.watch(authConversationScopeProvider).valueOrNull;
  if (userId == null) return const <Partner>[];
  final repo = ref.watch(partnerRepositoryProvider);
  final partners = [...repo.listByOwner(userId)];
  partners.sort((a, b) {
    final aLast =
        ref.watch(_partnerLastInteractionProvider(a.id)) ?? a.updatedAt;
    final bLast =
        ref.watch(_partnerLastInteractionProvider(b.id)) ?? b.updatedAt;
    return bLast.compareTo(aLast);
  });
  return partners;
});

/// 名單還在等登入狀態（通常只有第一幀）：這時 [partnerListProvider] 一定是
/// 空的，但不代表真的沒有對象。首頁先排 Sydney 與入口，不把它當「沒有對象」。
final partnerListPendingProvider = Provider<bool>((ref) {
  final scope = ref.watch(authConversationScopeProvider);
  return scope.isLoading && !scope.hasValue && !scope.hasError;
});

final _partnerLastInteractionProvider =
    Provider.family<DateTime?, String>((ref, partnerId) {
  final conversations = ref.watch(conversationsByPartnerProvider(partnerId));
  return conversations.isEmpty ? null : conversations.first.updatedAt;
});

/// Conversations belonging to a specific Partner.
///
/// **Narrow contract (HS-A2-1)**: This provider does NOT watch the global
/// `conversationsProvider`; cross-partner writes don't fan out to other
/// partners' aggregates. The provider re-evaluates only when:
///   - the controller invalidates `conversationsByPartnerProvider(partnerId)`
///     for THIS partnerId, OR
///   - the auth scope changes (account swap).
final conversationsByPartnerProvider =
    Provider.family<List<Conversation>, String>((ref, partnerId) {
  ref.watch(authConversationScopeProvider);
  final repo = ref.watch(conversationRepositoryProvider);
  return repo.listByPartner(partnerId);
});

/// 對象作戰板可直接消費的獨立分析歷史（新到舊）。
///
/// 沿用既有加密 AnalysisRecord store，不開新表、不打新 API；未登入、box 尚未
/// 初始化或沒有紀錄時一律 fail closed 為空清單，builder 會回退到 Conversation
/// 的最後快照，兼容舊資料。autoDispose 避免離開分析頁後沿用 record 寫入前的
/// 舊快取；再次進作戰板時會重讀現有紀錄。
final partnerAnalysisRecordsProvider =
    Provider.autoDispose.family<List<AnalysisRecord>, String>((ref, partnerId) {
  final ownerUserId = ref.watch(analysisRecordOwnerProvider)?.trim();
  final conversations = ref.watch(conversationsByPartnerProvider(partnerId));
  if (ownerUserId == null || ownerUserId.isEmpty || conversations.isEmpty) {
    return const <AnalysisRecord>[];
  }
  return AnalysisArchiveLifecycle.recordsFor(
    store: ref.read(analysisRecordStoreProvider),
    ownerUserId: ownerUserId,
    conversations: conversations,
  );
});

/// 對象頁的燈號紀錄（每次 v3 分析一筆，新到舊；Eric 2026-10-18）。從分析紀錄的快照算一次，
/// 頁面重建時不重解析；跟著紀錄一起 autoDispose。
final partnerLightHistoryProvider = Provider.autoDispose
    .family<List<PartnerLightHistoryEntry>, String>((ref, partnerId) {
  return buildPartnerLightHistory(
    ref.watch(partnerAnalysisRecordsProvider(partnerId)),
  );
});

/// Aggregated Partner view for the detail screen + AI prompt summary.
final partnerAggregateProvider =
    Provider.family<PartnerAggregateView, String>((ref, partnerId) {
  final partner = ref.watch(partnerByIdProvider(partnerId));
  final conversations = ref.watch(conversationsByPartnerProvider(partnerId));
  if (partner == null) return PartnerAggregateView.empty();
  return partner.aggregateOver(conversations);
});
