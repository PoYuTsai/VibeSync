/// 任務卡「再調一下」送出的背景資料快照（#128 規格 3.3；程式主審第 1 輪 P1-1）。
///
/// 對話、情境、兩份摘要、風格、對象名稱都在任務卡的重播雜湊裡（`optimize_message_billing.ts` 的
/// `computeGuideV3RefineInputHash`）。待確認紀錄存這一份，「查回上一次的結果」原樣重送：之後對話、名稱或背景資料變了，
/// 伺服器照樣對得上帳本，拿得回已經算過的那一版。新的一次也從這一份組請求，兩邊一定一樣。
///
/// 只存在本機加密的 Hive（跟待確認一起，最多留一天，拿到結果或放棄就刪，登出、刪帳號時清掉）。
library;

import '../../../conversation/domain/entities/message.dart';
import '../../../conversation/domain/entities/session_context.dart';

/// 一則對話：只留送出時會用到的欄位（`analysisMessagePayload`）。
class GuideV3RefineContextMessage {
  const GuideV3RefineContextMessage({
    required this.isFromMe,
    required this.content,
    this.quotedReplyPreview,
    this.quotedReplyPreviewIsFromMe,
  });

  factory GuideV3RefineContextMessage.fromMessage(Message message) =>
      GuideV3RefineContextMessage(
        isFromMe: message.isFromMe,
        content: message.content,
        quotedReplyPreview: message.quotedReplyPreview,
        quotedReplyPreviewIsFromMe: message.quotedReplyPreviewIsFromMe,
      );

  final bool isFromMe;
  final String content;
  final String? quotedReplyPreview;
  final bool? quotedReplyPreviewIsFromMe;

  /// 給傳輸用同一個 `analysisMessagePayload` 組 JSON（id、時間不會送出去）。
  Message toMessage() => Message(
        id: '',
        content: content,
        isFromMe: isFromMe,
        timestamp: DateTime.utc(1970),
        quotedReplyPreview: quotedReplyPreview,
        quotedReplyPreviewIsFromMe: quotedReplyPreviewIsFromMe,
      );

  Map<String, Object?> toJson() => {
        'isFromMe': isFromMe,
        'content': content,
        if (quotedReplyPreview != null)
          'quotedReplyPreview': quotedReplyPreview,
        if (quotedReplyPreviewIsFromMe != null)
          'quotedReplyPreviewIsFromMe': quotedReplyPreviewIsFromMe,
      };

  static GuideV3RefineContextMessage? fromJson(Object? json) {
    if (json is! Map) return null;
    final isFromMe = json['isFromMe'];
    final content = json['content'];
    final preview = json['quotedReplyPreview'];
    final previewIsFromMe = json['quotedReplyPreviewIsFromMe'];
    if (isFromMe is! bool ||
        content is! String ||
        (preview != null && preview is! String) ||
        (previewIsFromMe != null && previewIsFromMe is! bool)) {
      return null;
    }
    return GuideV3RefineContextMessage(
      isFromMe: isFromMe,
      content: content,
      quotedReplyPreview: preview as String?,
      quotedReplyPreviewIsFromMe: previewIsFromMe as bool?,
    );
  }
}

/// 情境：送出的是這幾個字（`SessionContext` 的 label 與補充說明）。
class GuideV3RefineContextSession {
  const GuideV3RefineContextSession({
    required this.meetingContext,
    required this.duration,
    required this.goal,
    this.analysisContextNote,
  });

  factory GuideV3RefineContextSession.fromSessionContext(
    SessionContext context,
  ) =>
      GuideV3RefineContextSession(
        meetingContext: context.meetingContext.label,
        duration: context.duration.label,
        goal: context.goal.label,
        analysisContextNote: context.analysisContextNote,
      );

  final String meetingContext;
  final String duration;
  final String goal;
  final String? analysisContextNote;

  Map<String, Object?> toJson() => {
        'meetingContext': meetingContext,
        'duration': duration,
        'goal': goal,
        if (analysisContextNote != null)
          'analysisContextNote': analysisContextNote,
      };

  static GuideV3RefineContextSession? fromJson(Object? json) {
    if (json is! Map) return null;
    final meetingContext = json['meetingContext'];
    final duration = json['duration'];
    final goal = json['goal'];
    final note = json['analysisContextNote'];
    if (meetingContext is! String ||
        duration is! String ||
        goal is! String ||
        (note != null && note is! String)) {
      return null;
    }
    return GuideV3RefineContextSession(
      meetingContext: meetingContext,
      duration: duration,
      goal: goal,
      analysisContextNote: note as String?,
    );
  }
}

/// 一次送出的背景資料（每一次送出、待確認、查回都用這一份）。
class GuideV3RefineContext {
  const GuideV3RefineContext({
    required this.messages,
    this.session,
    this.conversationSummary,
    this.partnerSummary,
    this.effectiveStyleContext,
    this.knownContactName,
  });

  final List<GuideV3RefineContextMessage> messages;
  final GuideV3RefineContextSession? session;
  final String? conversationSummary;
  final String? partnerSummary;
  final String? effectiveStyleContext;
  final String? knownContactName;

  Map<String, Object?> toJson() => {
        'messages': messages.map((message) => message.toJson()).toList(),
        if (session != null) 'session': session!.toJson(),
        if (conversationSummary != null)
          'conversationSummary': conversationSummary,
        if (partnerSummary != null) 'partnerSummary': partnerSummary,
        if (effectiveStyleContext != null)
          'effectiveStyleContext': effectiveStyleContext,
        if (knownContactName != null) 'knownContactName': knownContactName,
      };

  /// 讀不出來就回 null（整份待確認當沒有，不拿一半的背景資料去查回）。
  static GuideV3RefineContext? fromJson(Object? json) {
    if (json is! Map) return null;
    final rawMessages = json['messages'];
    if (rawMessages is! List) return null;
    final messages = <GuideV3RefineContextMessage>[];
    for (final raw in rawMessages) {
      final message = GuideV3RefineContextMessage.fromJson(raw);
      if (message == null) return null;
      messages.add(message);
    }
    final rawSession = json['session'];
    final session = rawSession == null
        ? null
        : GuideV3RefineContextSession.fromJson(rawSession);
    if (rawSession != null && session == null) return null;
    String? optional(String key) {
      final value = json[key];
      return value is String ? value : null;
    }

    for (final key in const [
      'conversationSummary',
      'partnerSummary',
      'effectiveStyleContext',
      'knownContactName',
    ]) {
      if (json[key] != null && json[key] is! String) return null;
    }
    return GuideV3RefineContext(
      messages: List.unmodifiable(messages),
      session: session,
      conversationSummary: optional('conversationSummary'),
      partnerSummary: optional('partnerSummary'),
      effectiveStyleContext: optional('effectiveStyleContext'),
      knownContactName: optional('knownContactName'),
    );
  }
}
