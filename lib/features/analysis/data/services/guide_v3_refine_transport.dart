/// 任務卡「再調一下」自己的傳輸（#128 規格 3.3、3.4、3.7）。截圖辨識、草稿潤飾、一般微調照舊走
/// `AnalysisAuxiliaryClient`（早取權杖、單次送出的那一條不動）；這裡是另一條取權杖的路徑：
///
/// - 每一次 HTTP（包括自動重試）：先等完訂閱資料和 App 版本，再從同一份登入狀態取出帳號和權杖，核對是按下去的帳號後
///   馬上送出，中間不再 await。帳號不符就停，不重試。
/// - 送出後沒拿到確定的答案（503 處理中／次數服務暫時讀不到、結算回應中斷、其他 5xx、逾時、連線中斷）用同一個
///   requestId 自動重試；重試用完還是沒有確定的答案，回 [GuideV3RefineHttpUncertain]（可能已計次，讓使用者查回）。
/// - 確定的答案（200、400、401、403、409、429、502、503 功能停用）照原樣交回，由協調器分成「一定沒算」與「確認已計次」。
library;

import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import '../../../../core/config/environment.dart';
import '../../../../core/services/message_calculator.dart';
import '../../../../core/services/supabase_service.dart';
import '../../../conversation/domain/entities/message.dart';
import '../../../conversation/domain/entities/session_context.dart';
import '../../domain/entities/analysis_models.dart';
import '../../domain/entities/guide_v3_refine.dart';
import '../../domain/entities/guide_v3_result.dart';
import 'analysis_auxiliary_client.dart' show kAnalyzeTextRequestTimeout;
import 'analysis_transport_support.dart';

/// 同一份登入狀態裡的帳號與權杖。
class GuideV3RefineSessionSnapshot {
  const GuideV3RefineSessionSnapshot({
    required this.userId,
    required this.accessToken,
  });

  final String userId;
  final String accessToken;
}

/// 從同一份登入狀態讀帳號和權杖（session 的 user 跟 currentUser 不一樣就當沒有）。
GuideV3RefineSessionSnapshot? defaultGuideV3RefineSession() {
  final user = SupabaseService.currentUser;
  if (user == null) return null;
  final session = SupabaseService.client.auth.currentSession;
  if (session == null || session.user.id != user.id) return null;
  return GuideV3RefineSessionSnapshot(
    userId: user.id,
    accessToken: session.accessToken,
  );
}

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
  });

  final int status;
  final String? code;
  final String message;
  final Map<String, dynamic> body;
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

  /// 帳號、App 版本與訂閱資料之外的部分（每一次重試都一樣）。指令照原樣送：按快捷指令時就是那一顆的固定文字。
  Map<String, dynamic> toJson() {
    final draft = userDraft.trim();
    final anchor = anchorText.trim();
    String? optional(String? value) {
      final trimmed = value?.trim();
      return trimmed == null || trimmed.isEmpty ? null : trimmed;
    }

    final context = sessionContext;
    final note = optional(context?.analysisContextNote);
    return {
      'messages': messages.map(analysisMessagePayload).toList(),
      if (context != null)
        'sessionContext': {
          'meetingContext': context.meetingContext.label,
          'duration': context.duration.label,
          'goal': context.goal.label,
          if (note != null) 'analysisContextNote': note,
        },
      if (optional(conversationSummary) != null)
        'conversationSummary': optional(conversationSummary),
      if (optional(partnerSummary) != null)
        'partnerSummary': optional(partnerSummary),
      if (optional(effectiveStyleContext) != null)
        'effectiveStyleContext': optional(effectiveStyleContext),
      if (optional(knownContactName) != null)
        'knownContactName': optional(knownContactName),
      'userDraft': draft,
      'refineInstruction': refineInstruction,
      if (anchor.isNotEmpty && anchor != draft) 'refineAnchorText': anchor,
      'guideV3Card': spec.toRequestJson(quick: quick?.wire),
      'expectedUserId': expectedUserId,
      'requestId': requestId,
      'billingProtocolVersion': MessageCalculator.billingProtocolVersion,
    };
  }
}

/// 送出後沒拿到確定答案、可以用同一個 requestId 再送的伺服器代碼。
const _retryableCodes = {
  'GUIDE_V3_REFINE_SETTLING',
  'GUIDE_V3_REFINE_ALLOWANCE_UNAVAILABLE',
  'OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE',
};

/// 確定的答案：不重試。
bool _definitive(int status, String? code) {
  if (status < 500) return true;
  if (status == 502) return true;
  if (status == 503 && code == 'GUIDE_V3_REFINE_DISABLED') return true;
  return false;
}

/// 連線根本沒建立（沒網路、找不到主機、被拒絕連線）：這一次沒送出。只看錯誤的字（不引用 dart:io，網頁版照樣能編）。
bool _neverReachedServer(Object error) {
  final text = error.toString();
  final transport = error is http.ClientException ||
      text.startsWith('SocketException') ||
      text.contains('SocketException:');
  return transport &&
      (text.contains('Failed host lookup') ||
          text.contains('Network is unreachable') ||
          text.contains('Connection refused') ||
          text.contains('No address associated with hostname') ||
          text.contains('appears to be offline'));
}

class GuideV3RefineTransport {
  GuideV3RefineTransport({
    http.Client Function()? clientFactory,
    GuideV3RefineSessionSnapshot? Function()? session,
    String? Function()? expectedTierProvider,
    Future<String?> Function()? revenueCatAppUserIdProvider,
    Future<int?> Function()? clientBuildProvider,
    Future<void> Function(Duration delay)? sleep,
    this.timeout = kAnalyzeTextRequestTimeout,
    this.maxAttempts = 3,
  })  : _clientFactory = clientFactory ?? http.Client.new,
        _session = session ?? defaultGuideV3RefineSession,
        _expectedTierProvider =
            expectedTierProvider ?? defaultAnalysisExpectedTier,
        _revenueCatAppUserIdProvider =
            revenueCatAppUserIdProvider ?? defaultAnalysisRevenueCatAppUserId,
        _clientBuildProvider =
            clientBuildProvider ?? defaultAnalysisClientBuild,
        _sleep = sleep ?? Future<void>.delayed;

  final http.Client Function() _clientFactory;
  final GuideV3RefineSessionSnapshot? Function() _session;
  final String? Function() _expectedTierProvider;
  final Future<String?> Function() _revenueCatAppUserIdProvider;
  final Future<int?> Function() _clientBuildProvider;
  final Future<void> Function(Duration delay) _sleep;
  final Duration timeout;
  final int maxAttempts;

  /// [stillWanted]＝面板與這份分析結果還在、還是原帳號（每一次 HTTP 前看）。
  Future<GuideV3RefineHttpOutcome> send(
    GuideV3RefineRequest request, {
    bool Function()? stillWanted,
  }) async {
    final base = request.toJson();
    var sent = false;
    String? lastCode;
    for (var attempt = 0; attempt < maxAttempts; attempt++) {
      // 先等完訂閱資料和 App 版本……
      final entitlement = await buildAnalysisEntitlementContext(
        expectedTierProvider: _expectedTierProvider,
        revenueCatAppUserIdProvider: _revenueCatAppUserIdProvider,
      );
      final clientBuild = await _clientBuildProvider();
      if (stillWanted != null && !stillWanted()) {
        return sent
            ? GuideV3RefineHttpUncertain(lastCode: lastCode)
            : const GuideV3RefineHttpNotSent(code: 'CANCELLED');
      }
      // ……再從同一份登入狀態取出帳號和權杖，核對後馬上送出，中間不再 await。
      final session = _session();
      if (session == null) {
        return sent
            ? GuideV3RefineHttpUncertain(lastCode: lastCode)
            : const GuideV3RefineHttpNotSent(code: 'UNAUTHORIZED');
      }
      if (session.userId != request.expectedUserId) {
        return sent
            ? GuideV3RefineHttpUncertain(
                lastCode: lastCode,
                accountChanged: true,
              )
            : const GuideV3RefineHttpNotSent(code: 'ACCOUNT_CHANGED');
      }
      final body = {
        ...base,
        if (clientBuild != null) 'clientBuild': clientBuild,
        if (entitlement.expectedTier != null)
          'expectedTier': entitlement.expectedTier,
        if (entitlement.revenueCatAppUserId != null)
          'revenueCatAppUserId': entitlement.revenueCatAppUserId,
      };
      final client = _clientFactory();
      Duration? retryAfter;
      try {
        final response = await client
            .post(
              Uri.parse('${AppConfig.supabaseUrl}/functions/v1/analyze-chat'),
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ${session.accessToken}',
                'apikey': AppConfig.supabaseAnonKey,
              },
              body: jsonEncode(body),
            )
            .timeout(timeout);
        sent = true;
        final data = decodeAnalysisResponseBody(response);
        final status = response.statusCode;
        if (status == 200 && data['_nonJson'] != true) {
          return GuideV3RefineHttpSuccess(
            body: data,
            result: AnalysisResult.fromJson(data),
          );
        }
        final code = data['code'] is String ? data['code'] as String : null;
        if (status != 200 &&
            _definitive(status, code) &&
            !_retryableCodes.contains(code)) {
          final message = data['message'] is String
              ? data['message'] as String
              : data['error'] is String
                  ? data['error'] as String
                  : '';
          return GuideV3RefineHttpRejected(
            status: status,
            code: code,
            message: message,
            body: data,
          );
        }
        lastCode = code ?? 'HTTP_$status';
        final hint = data['retryAfterMs'];
        if (hint is num && hint > 0) {
          retryAfter = Duration(milliseconds: hint.round().clamp(0, 5000));
        }
      } on TimeoutException {
        sent = true;
        lastCode = 'TIMEOUT';
      } catch (error) {
        if (!_neverReachedServer(error)) sent = true;
        lastCode = 'NETWORK_ERROR';
      } finally {
        client.close();
      }
      if (attempt + 1 < maxAttempts) {
        final backoff = Duration(seconds: attempt + 1);
        await _sleep(
          retryAfter != null && retryAfter > backoff ? retryAfter : backoff,
        );
      }
    }
    return sent
        ? GuideV3RefineHttpUncertain(lastCode: lastCode)
        : const GuideV3RefineHttpNotSent(code: 'NETWORK_ERROR');
  }
}
