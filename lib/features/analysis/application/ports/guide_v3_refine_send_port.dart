/// 任務卡「再調一下」送出的那一跳（#128 規格 3.3、3.4、3.7）：協調器只認這些型別，HTTP、權杖、重試在 data 端的
/// `GuideV3RefineTransport`。
library;

import '../../../conversation/domain/entities/message.dart';
import '../../../conversation/domain/entities/session_context.dart';
import '../../domain/entities/analysis_models.dart';
import '../../domain/entities/guide_v3_refine.dart';
import '../../domain/entities/guide_v3_result.dart';

sealed class GuideV3RefineHttpOutcome {
  const GuideV3RefineHttpOutcome();
}

/// 伺服器回 200。
final class GuideV3RefineHttpSuccess extends GuideV3RefineHttpOutcome {
  const GuideV3RefineHttpSuccess({required this.body, required this.result});

  final Map<String, dynamic> body;
  final AnalysisResult result;
}

/// 伺服器回了確定的答案（不是 200）。
final class GuideV3RefineHttpRejected extends GuideV3RefineHttpOutcome {
  const GuideV3RefineHttpRejected({
    required this.status,
    required this.code,
    required this.message,
    required this.body,
    this.sentBefore = false,
  });

  final int status;
  final String? code;
  final String message;
  final Map<String, dynamic> body;

  /// 這一次之前已經有一次送出過（例如先逾時、重試時才被擋）。
  final bool sentBefore;
}

/// 至少送出過一次，重試用完（或中途換了帳號、畫面不要了）還是沒有確定的答案：可能已經算過 1 次免費。
final class GuideV3RefineHttpUncertain extends GuideV3RefineHttpOutcome {
  const GuideV3RefineHttpUncertain(
      {this.lastCode, this.accountChanged = false});

  final String? lastCode;
  final bool accountChanged;
}

/// 一次都沒送出（沒網路、還沒送就發現換帳號、登入失效、畫面不要了）：一定沒算。
final class GuideV3RefineHttpNotSent extends GuideV3RefineHttpOutcome {
  const GuideV3RefineHttpNotSent({required this.code});

  /// `NETWORK_ERROR`、`ACCOUNT_CHANGED`、`UNAUTHORIZED`、`CANCELLED`。
  final String code;
}

/// 一次任務卡再調送出的內容（App 的 body）。
class GuideV3RefineRequest {
  const GuideV3RefineRequest({
    required this.messages,
    required this.userDraft,
    required this.refineInstruction,
    required this.anchorText,
    required this.spec,
    required this.quick,
    required this.requestId,
    required this.expectedUserId,
    this.sessionContext,
    this.conversationSummary,
    this.partnerSummary,
    this.effectiveStyleContext,
    this.knownContactName,
  });

  final List<Message> messages;
  final String userDraft;
  final String refineInstruction;
  final String anchorText;
  final GuideV3RefineSpec spec;
  final GuideV3RefineQuick? quick;
  final String requestId;
  final String expectedUserId;
  final SessionContext? sessionContext;
  final String? conversationSummary;
  final String? partnerSummary;
  final String? effectiveStyleContext;
  final String? knownContactName;
}

typedef GuideV3RefineSend = Future<GuideV3RefineHttpOutcome> Function(
  GuideV3RefineRequest request, {
  bool Function()? stillWanted,
});
