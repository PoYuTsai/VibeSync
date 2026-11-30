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
import '../../domain/entities/analysis_models.dart';
import '../../application/ports/guide_v3_refine_send_port.dart';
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

/// 帳號、App 版本與訂閱資料之外的部分（每一次重試都一樣）。指令照原樣送：按快捷指令時就是那一顆的固定文字。
Map<String, dynamic> guideV3RefineRequestJson(GuideV3RefineRequest request) {
  final draft = request.userDraft.trim();
  final anchor = request.anchorText.trim();
  String? optional(String? value) {
    final trimmed = value?.trim();
    return trimmed == null || trimmed.isEmpty ? null : trimmed;
  }

  // 背景資料一律從快照組（新的一次與查回都是），查回時跟當時送出的一字不差（程式主審第 1 輪 P1-1）。
  final context = request.context;
  final session = context.session;
  final note = optional(session?.analysisContextNote);
  return {
    'messages': context.messages
        .map((message) => analysisMessagePayload(message.toMessage()))
        .toList(),
    if (session != null)
      'sessionContext': {
        'meetingContext': session.meetingContext,
        'duration': session.duration,
        'goal': session.goal,
        if (note != null) 'analysisContextNote': note,
      },
    if (optional(context.conversationSummary) != null)
      'conversationSummary': optional(context.conversationSummary),
    if (optional(context.partnerSummary) != null)
      'partnerSummary': optional(context.partnerSummary),
    if (optional(context.effectiveStyleContext) != null)
      'effectiveStyleContext': optional(context.effectiveStyleContext),
    if (optional(context.knownContactName) != null)
      'knownContactName': optional(context.knownContactName),
    'userDraft': draft,
    'refineInstruction': request.refineInstruction,
    if (anchor.isNotEmpty && anchor != draft) 'refineAnchorText': anchor,
    'guideV3Card': request.spec.toRequestJson(quick: request.quick?.wire),
    'expectedUserId': request.expectedUserId,
    'requestId': request.requestId,
    'billingProtocolVersion': MessageCalculator.billingProtocolVersion,
  };
}

/// 送出後沒拿到確定答案、可以用同一個 requestId 再送的伺服器代碼。
const _retryableCodes = {
  'GUIDE_V3_REFINE_SETTLING',
  'GUIDE_V3_REFINE_ALLOWANCE_UNAVAILABLE',
  'OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE',
};

/// 這一次 HTTP 有確定的答案：不重試（是不是「原本那個 requestId 結案了」由協調器看代碼決定）。
bool _definitive(int status, String? code) {
  if (status < 500) return true;
  // 502 只有伺服器自己帶了代碼（例如定稿沒過）才算；沒有代碼的是閘道錯誤，請求可能已經處理了，照樣重試
  // （程式主審第 1 輪 P1-2）。
  if (status == 502) return code != null;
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
    final base = guideV3RefineRequestJson(request);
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
            sentBefore: attempt > 0,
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
