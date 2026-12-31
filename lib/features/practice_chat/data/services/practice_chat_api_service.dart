import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:uuid/uuid.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_region_route.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_activity.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_girl_catalog.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_moment_post.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_temperature.dart';
import 'package:vibesync/features/practice_chat/domain/practice_guide_policy.dart';
import 'package:vibesync/features/subscription/presentation/quota_copy.dart';

/// 一則送進 practice-chat 的對話 turn。
class PracticeTurnDto {
  final String role; // 'user' | 'ai'
  final String text;
  const PracticeTurnDto({required this.role, required this.text});

  Map<String, dynamic> toJson() => {'role': role, 'text': text};
}

class PracticeAppliedHintTurnDto {
  final int turnIndex;
  final PracticeHintReplyType type;
  final String originalHintText;
  final String sentText;
  final bool exact;
  final String? hintRequestId;
  final PracticeHintDecision? decision;

  const PracticeAppliedHintTurnDto({
    required this.turnIndex,
    required this.type,
    required this.originalHintText,
    required this.sentText,
    required this.exact,
    this.hintRequestId,
    this.decision,
  });

  Map<String, dynamic> toJson({bool includeDecision = true}) => {
        'turnIndex': turnIndex,
        'type': switch (type) {
          PracticeHintReplyType.warmUp => 'warm_up',
          PracticeHintReplyType.steady => 'steady',
        },
        'originalHintText': originalHintText,
        'sentText': sentText,
        'exact': exact,
        if (hintRequestId != null && hintRequestId!.trim().isNotEmpty)
          'hintRequestId': hintRequestId!.trim(),
        if (includeDecision && decision != null && !decision!.isEmpty)
          'decision': decision!.toJson(),
      };

  /// Server accountability must resolve the authoritative decision from the
  /// settled Hint ledger via [hintRequestId], never trust a client-supplied
  /// decision object. The decision remains local-only for durable UI context.
  Map<String, dynamic> toRequestJson() => toJson(includeDecision: false);

  static PracticeAppliedHintTurnDto? fromJson(dynamic raw) {
    if (raw is! Map) return null;
    final turnIndex = raw['turnIndex'];
    final originalHintText = raw['originalHintText'];
    final sentText = raw['sentText'];
    final exact = raw['exact'];
    final type = switch (raw['type']) {
      'warm_up' => PracticeHintReplyType.warmUp,
      'steady' => PracticeHintReplyType.steady,
      _ => null,
    };
    if (turnIndex is! num ||
        turnIndex.toInt() < 0 ||
        type == null ||
        originalHintText is! String ||
        originalHintText.trim().isEmpty ||
        sentText is! String ||
        sentText.trim().isEmpty ||
        exact is! bool) {
      return null;
    }
    return PracticeAppliedHintTurnDto(
      turnIndex: turnIndex.toInt(),
      type: type,
      originalHintText: originalHintText.trim(),
      sentText: sentText.trim(),
      exact: exact,
      hintRequestId: _nonEmptyString(raw['hintRequestId']),
      decision: PracticeHintDecision.fromJson(raw['decision']),
    );
  }

  static String? _nonEmptyString(dynamic raw) {
    if (raw is! String) return null;
    final trimmed = raw.trim();
    return trimmed.isEmpty ? null : trimmed;
  }
}

/// 本場「對象＋難度」的請求 metadata。client 只送 allowlisted id（絕不送 prompt
/// 文字）；server 帶 profileId 時會綁定該位的 persona，並要求 nameId/professionId/
/// photoId 與該位相符。身份欄位可空：舊路徑（無 catalog）只送 personaId+difficulty。
class PracticeProfileDto {
  final String personaId;
  final String difficulty;
  final String? profileId;
  final String? nameId;
  final String? professionId;
  final String? photoId;

  const PracticeProfileDto({
    required this.personaId,
    required this.difficulty,
    this.profileId,
    this.nameId,
    this.professionId,
    this.photoId,
  });

  Map<String, dynamic> toJson() => {
        'personaId': personaId,
        'difficulty': difficulty,
        if (profileId != null) 'profileId': profileId,
        if (nameId != null) 'nameId': nameId,
        if (professionId != null) 'professionId': professionId,
        if (photoId != null) 'photoId': photoId,
      };
}

/// chat 模式成功回應。
class PracticePartnerState {
  final String mood;
  final String innerThought;

  const PracticePartnerState({
    required this.mood,
    required this.innerThought,
  });

  Map<String, dynamic> toJson() => {
        'mood': mood,
        'innerThought': innerThought,
      };
}

class PracticeChatReply {
  final String reply;
  final int aiTurnCount;
  final bool sessionComplete;

  /// 練習室對話主體意識 Phase 4.5c：Game 模式她這一輪「先去忙了」
  /// （`checked_out`）或之後只回已讀（`read_only`）。其他情形 server 連 key
  /// 都不會給 → null。認不得的值一律當 null（舊 client 對新值 fail-closed，
  /// 只是少一行提示，不會擋住聊天）。
  final String? partnerStatus;
  final int costDeducted;
  final int? monthlyRemaining;
  final int? dailyRemaining;
  final PracticeTemperature? temperature;
  final PracticePartnerState? partnerState;
  final int? hintUsedCount;

  const PracticeChatReply({
    required this.reply,
    required this.aiTurnCount,
    required this.sessionComplete,
    required this.costDeducted,
    this.partnerStatus,
    this.monthlyRemaining,
    this.dailyRemaining,
    this.temperature,
    this.partnerState,
    this.hintUsedCount,
  });
}

/// debrief 模式成功回應（教練拆解卡）。
class PracticeGameBreakdown {
  final String? phaseReached;
  final String? missedVariable;
  final String? failureState;
  final String? nextFirstLine;
  final String? inviteDirection;

  const PracticeGameBreakdown({
    this.phaseReached,
    this.missedVariable,
    this.failureState,
    this.nextFirstLine,
    this.inviteDirection,
  });

  bool get isEmpty =>
      (phaseReached?.trim().isEmpty ?? true) &&
      (missedVariable?.trim().isEmpty ?? true) &&
      (failureState?.trim().isEmpty ?? true) &&
      (nextFirstLine?.trim().isEmpty ?? true) &&
      (inviteDirection?.trim().isEmpty ?? true);

  bool get isComplete =>
      (phaseReached?.trim().isNotEmpty ?? false) &&
      (missedVariable?.trim().isNotEmpty ?? false) &&
      (failureState?.trim().isNotEmpty ?? false) &&
      (nextFirstLine?.trim().isNotEmpty ?? false) &&
      (inviteDirection?.trim().isNotEmpty ?? false);
}

class PracticeDebrief {
  final String summary;
  final List<String> strengths;
  final List<String> watchouts;
  final String suggestedLine;
  final String vibe;
  final String? dateChance;
  final String? dateChanceReason;
  final String? nextInviteMove;
  final PracticeGameBreakdown? gameBreakdown;
  final int? monthlyRemaining;
  final int? dailyRemaining;
  final String? qualitySchemaVersion;

  /// Transport idempotency key. The controller clears it only after the card
  /// is durably persisted; keeping it out of the UI/domain serialization
  /// avoids stranding a server-completed card during an app-kill window.
  final String? idempotencyRequestId;

  const PracticeDebrief({
    required this.summary,
    required this.strengths,
    required this.watchouts,
    required this.suggestedLine,
    required this.vibe,
    this.dateChance,
    this.dateChanceReason,
    this.nextInviteMove,
    this.gameBreakdown,
    this.monthlyRemaining,
    this.dailyRemaining,
    this.qualitySchemaVersion = kPracticeDebriefQualitySchemaVersion,
    this.idempotencyRequestId,
  });

  bool get hasCurrentQualitySchema =>
      qualitySchemaVersion == kPracticeDebriefQualitySchemaVersion;
}

/// 翻牌成功回應：server 選定的對象身份（display-only id）。
class PracticeDrawnProfile {
  final String profileId;
  final String nameId;
  final String professionId;
  final String photoId;
  final String personaId;

  const PracticeDrawnProfile({
    required this.profileId,
    required this.nameId,
    required this.professionId,
    required this.photoId,
    required this.personaId,
  });
}

/// 翻牌收據：本次扣費與免費額度狀態（server 為單一真實來源）。
class PracticeDrawReceipt {
  final int costMessages;
  final int freeAllowance;
  final int freeUsed;
  final int freeRemaining;
  final int extraCostMessages;

  /// 今天還能扣額度加抽幾次（抽卡額度改版第二刀）；舊伺服器沒帶是 null。
  final int? extraRemaining;
  final String nextResetAt;

  const PracticeDrawReceipt({
    required this.costMessages,
    required this.freeAllowance,
    required this.freeUsed,
    required this.freeRemaining,
    required this.extraCostMessages,
    this.extraRemaining,
    required this.nextResetAt,
  });
}

/// 翻牌後的 quota 用量快照（付費額外翻牌會扣一般 quota，用來同步訂閱計數）。
class PracticeDrawUsage {
  final int monthlyUsed;
  final int monthlyLimit;
  final int dailyUsed;
  final int dailyLimit;

  const PracticeDrawUsage({
    required this.monthlyUsed,
    required this.monthlyLimit,
    required this.dailyUsed,
    required this.dailyLimit,
  });

  int get monthlyRemaining =>
      (monthlyLimit - monthlyUsed).clamp(0, monthlyLimit);
  int get dailyRemaining => (dailyLimit - dailyUsed).clamp(0, dailyLimit);
}

/// `mode: draw_profile` 成功回應（200）。
class PracticeDrawResult {
  final PracticeDrawnProfile profile;
  final PracticeDrawReceipt draw;
  final PracticeDrawUsage usage;

  const PracticeDrawResult({
    required this.profile,
    required this.draw,
    required this.usage,
  });
}

typedef PracticeChatInvoker = Future<PracticeInvokeResponse> Function(
  String functionName, {
  required Map<String, dynamic> body,
});

class PracticeInvokeResponse {
  final int status;
  final dynamic data;
  const PracticeInvokeResponse({required this.status, this.data});
}

class PracticeApiException implements Exception {
  final String message;
  final int? status;
  PracticeApiException(this.message, {this.status});
  @override
  String toString() => 'PracticeApiException($status): $message';
}

/// 生活圈的純讀取（`practice_circle_feed_read`、`practice_circle_thread_read`，「她們的動態」載入優化
/// 規格 4.1）的結果。「不支援」跟正式開啟的「生活圈關了」（null）分開：server 沒有新版讀取或開關關著
/// 時，只是不能自動讀，生活圈照樣開著，不能退回舊畫面，也不能記下「生活圈不可用」。
sealed class CirclePureRead<T> {
  const CirclePureRead();
}

/// 讀到了，而且回應確認了新版讀取。
final class CirclePureReadOk<T> extends CirclePureRead<T> {
  const CirclePureReadOk(this.value);

  final T value;
}

/// server 不支援純讀取：400 `invalid_mode`、`invalid_read_version`、回應沒有確認版本，或
/// `features.circle` 不是 true。
final class CirclePureReadUnsupported<T> extends CirclePureRead<T> {
  const CirclePureReadUnsupported();
}

/// 首局引導帳號進度（`practice_guide`）一次請求的回答。讀不到、回應壞掉都丟例外，不會變成一份空白的進度。
sealed class PracticeGuideReply {
  const PracticeGuideReply();
}

/// 伺服器沒有這個功能：舊 server 或開關沒開（400 `invalid_mode`），或不認得這一版引導。
final class PracticeGuideUnsupported extends PracticeGuideReply {
  const PracticeGuideUnsupported();
}

enum PracticeGuideOutcome {
  accepted,

  /// 偏好沒寫進去：手上的版本過期了（409）。
  revisionConflict,

  /// 偏好沒寫進去：帳號還不能自選（409）。
  preferenceLocked,
}

/// 伺服器目前的進度；[claimToken] 只有要到顯示權時才有。
final class PracticeGuideAnswer extends PracticeGuideReply {
  const PracticeGuideAnswer(
    this.progress, {
    this.outcome = PracticeGuideOutcome.accepted,
    this.claimToken,
  });

  final PracticeGuideProgress progress;
  final PracticeGuideOutcome outcome;
  final String? claimToken;
}

/// 生活圈的串或個人頁看不到了（server 回 404：貼文不在、沒抽到的她、不認得的帳號）。
/// 跟讀取失敗分開，畫面顯示「看不到了」，不給重試。
class PracticeCircleNotFoundException implements Exception {
  const PracticeCircleNotFoundException();
  @override
  String toString() => 'PracticeCircleNotFoundException';
}

class PracticeQuotaExceededException implements Exception {
  final String message;
  final int? used;
  final int? limit;
  final int? monthlyRemaining;
  final int? dailyRemaining;

  /// 是本月還是今日的額度擋下（quota_copy.dart 的 quotaPayloadIsMonthly：照伺服器說的，
  /// 分不出來當本月）。[message] 是伺服器那句、不分方案，畫面照目前方案自己組字
  /// （Onboarding 第 3 步補）。
  final bool isMonthly;

  /// Free 試玩上限擋下時不是 [PracticeTrialBlock.none]：文案與付費頁入口都
  /// 不同，額度其實可能還有剩。
  final PracticeTrialBlock trialBlock;
  PracticeQuotaExceededException(
    this.message, {
    this.trialBlock = PracticeTrialBlock.none,
    this.used,
    this.limit,
    this.monthlyRemaining,
    this.dailyRemaining,
    this.isMonthly = true,
  });
  @override
  String toString() => 'PracticeQuotaExceededException: $message';
}

class PracticeGenerationFailedException implements Exception {
  final String message;

  /// server 對「重按一次有沒有用」的判斷：`transport`（連線／模型沒回，重試會好）
  /// 或 `content`（模型有輸出但救不起來，重試多半一樣）。舊 server 不帶此鍵＝null，
  /// 文案回退到既有的通用句（2026-08-06 W3 Task 3.3）。
  final String? failureReason;

  PracticeGenerationFailedException(this.message, {this.failureReason});
  @override
  String toString() => 'PracticeGenerationFailedException: $message';
}

/// 「她們的動態」第一頁讀不到，而且 server 已經明確回答：沒登入、沒有權限、請求不對，或回了看不懂的內容。再讀一次也是
/// 一樣的結果，所以不自動送備援讀取（載入優化規格 v1.1 第 6.3 節：已經知道沒有權限時不再發請求）。
class PracticeCircleFeedRejectedException
    extends PracticeGenerationFailedException {
  PracticeCircleFeedRejectedException() : super('practice_circle_feed_failed');
}

class PracticeHintLimitException implements Exception {
  PracticeHintLimitException();
  @override
  String toString() => 'PracticeHintLimitException';
}

/// 練習已滿 20 則 AI 回覆（伺服器回 409）。前端應引導去拆解卡。
class PracticeSessionCompleteException implements Exception {
  PracticeSessionCompleteException();
  @override
  String toString() => 'PracticeSessionCompleteException';
}

/// 同一輪已用另一種模式進行中（伺服器回 409 `practice_mode_locked`）。前端應
/// 提示切回原本的模式，**絕不**當成場次已滿——誤標 sessionComplete 會引導
/// 「續聊同一位」開新 billing session 多扣費。
class PracticeModeLockedException implements Exception {
  PracticeModeLockedException();
  @override
  String toString() => 'PracticeModeLockedException';
}

/// server 否決本場對象的 Game（403 `practice_game_sr_only`，2026-08-13 起唯一
/// 成因＝這位不是 SR）。client 用內建 catalog 的 rarity 判定，舊版 App 的
/// catalog 落後時兩邊會不一致，唯一真相在 server：收到就把這位標回未解鎖。
class PracticeGameNotUnlockedException implements Exception {
  PracticeGameNotUnlockedException();
  @override
  String toString() => 'PracticeGameNotUnlockedException';
}

/// Free 帳號續「同一位」需升級（伺服器回 402 `upgrade_required`）。
/// 前端必須明確導向付費牆／升級 CTA，不可落入 generic 失敗訊息。
class PracticeUpgradeRequiredException implements Exception {
  PracticeUpgradeRequiredException();
  @override
  String toString() => 'PracticeUpgradeRequiredException';
}

/// Free 帳號每日免費翻牌用完、且該層級不開放付費額外翻牌（伺服器回 402
/// `practice_draw_upgrade_required`）。前端必須導向付費牆，並可用 [extraCostMessages]
/// / [nextResetAt] 組出文案。與續同一位的 [PracticeUpgradeRequiredException] 分開。
class PracticeDrawUpgradeRequiredException implements Exception {
  final String message;
  final int? freeAllowance;
  final int? extraCostMessages;
  final String? nextResetAt;
  PracticeDrawUpgradeRequiredException({
    this.message = '',
    this.freeAllowance,
    this.extraCostMessages,
    this.nextResetAt,
  });
  @override
  String toString() => 'PracticeDrawUpgradeRequiredException: $message';
}

/// 這一次會扣額度加抽，但請求沒帶使用者同意（伺服器回 409
/// `practice_draw_confirm_required`，抽卡額度改版 D12）：伺服器沒扣、沒寫事件。前端要
/// 跳扣額度確認窗（價格照 [extraCostMessages]），使用者按確認才帶同意重送。
class PracticeDrawConfirmRequiredException implements Exception {
  final int? freeAllowance;
  final int? extraCostMessages;

  /// 今天還能加抽幾次（第二刀）；沒帶是 null。
  final int? extraRemaining;
  final String? nextResetAt;
  PracticeDrawConfirmRequiredException({
    this.freeAllowance,
    this.extraCostMessages,
    this.extraRemaining,
    this.nextResetAt,
  });
  @override
  String toString() => 'PracticeDrawConfirmRequiredException';
}

/// 今天的翻牌都用完了（伺服器回 429 `practice_draw_used_up`，抽卡額度改版 D11）：
/// Essential 的加抽也用完、或圖鑑集滿不開放加抽。跟「訊息額度不足」的 429 分開，
/// 不帶訊息額度欄位。前端只提示 [message]，不開付費頁（D10）。
class PracticeDrawUsedUpException implements Exception {
  final String message;
  final String? nextResetAt;
  PracticeDrawUsedUpException(this.message, {this.nextResetAt});
  @override
  String toString() => 'PracticeDrawUsedUpException: $message';
}

/// SR 限定翻牌券已用過或不存在（伺服器回 409 `sr_ticket_not_available`）。
/// 呼叫端應刷新券狀態並收起金券入口，不重試。
class PracticeSrTicketUnavailableException implements Exception {
  PracticeSrTicketUnavailableException();
  @override
  String toString() => 'PracticeSrTicketUnavailableException';
}

/// ensure_subscription_sr_ticket 回應：eligible＝tier 有此權益；granted＝券已
/// 存在（冪等）；consumed＝已用掉。
typedef SrTicketStatus = ({bool eligible, bool granted, bool consumed});

/// Free 練習室試玩被哪一道上限擋下（ADR #62）。
enum PracticeTrialBlock {
  none,
  daily,
  total;

  /// 伺服器 429 的 `code`；認不得就是一般額度不足。
  static PracticeTrialBlock fromCode(Object? code) => switch (code) {
        'PRACTICE_FREE_TRIAL_DAILY_USED' => daily,
        'PRACTICE_FREE_TRIAL_TOTAL_USED' => total,
        _ => none,
      };
}

/// `mode: practice_free_trial_status` 回應。[enforced] 為 false 時畫面不顯示
/// 任何場次資訊：開關沒開、付費方案或測試帳號都不算場次。[nextResetAt] 是今天的場次
/// 什麼時候恢復（台北早上 8 點）；在算場次時一定有，沒在算時是 null。
typedef PracticeFreeTrialStatus = ({
  bool enforced,
  int remaining,
  int remainingToday,
  DateTime? nextResetAt,
});

/// 已經過了今天場次的恢復時間：[PracticeFreeTrialStatus.remainingToday] 是恢復前的舊數字，
/// 不拿來擋、也不照著寫今天還剩幾場（#173 主審第 1 輪 P2）。總數不會恢復，照樣算。
bool practiceFreeTrialTodayStale(
  PracticeFreeTrialStatus status, {
  DateTime? now,
}) {
  final reset = status.nextResetAt;
  return reset != null && !(now ?? DateTime.now()).isBefore(reset);
}

/// 圖鑑顯示的那一句；沒有在算場次時是 null。
String? practiceFreeTrialLine(PracticeFreeTrialStatus? status,
    {DateTime? now}) {
  if (status == null || !status.enforced) return null;
  if (status.remaining <= 0) return '試玩用完了';
  if (status.remainingToday <= 0 &&
      !practiceFreeTrialTodayStale(status, now: now)) {
    return '免費試玩 剩 ${status.remaining} 場・明天再來';
  }
  return '免費試玩 剩 ${status.remaining} 場';
}

/// 照場次查詢的結果，現在開新的一場會不會被擋（生活圈規格 9.2，PR-9c：按 ✈︎ 當下先說）。
/// 跟伺服器同一個順序：總數用完先算總數，再看今天。沒有在算場次時一律不擋；今天的已經過了
/// 恢復時間（例如早上 8 點前查的、8 點後才回來）也不擋。
PracticeTrialBlock practiceTrialBlockOf(
  PracticeFreeTrialStatus? status, {
  DateTime? now,
}) {
  if (status == null || !status.enforced) return PracticeTrialBlock.none;
  if (status.remaining <= 0) return PracticeTrialBlock.total;
  if (status.remainingToday <= 0 &&
      !practiceFreeTrialTodayStale(status, now: now)) {
    return PracticeTrialBlock.daily;
  }
  return PracticeTrialBlock.none;
}

/// `mode: draw_status` 回應（唯讀翻牌額度狀態，圖鑑額度列 v2）。[extraCostMessages] 是
/// 免費用完後每次加抽的價格（抽卡額度改版 D13；不能加抽的方案是 0），
/// [extraRemaining] 是今天還能加抽幾次（第二刀）；舊伺服器沒帶是 null。
typedef PracticeDrawQuotaStatus = ({
  int freeAllowance,
  int freeUsed,
  int freeRemaining,
  int? extraCostMessages,
  int? extraRemaining,
  String nextResetAt,
});

/// Debrief may use up to six bounded provider calls, but every call shares the
/// server's request-entry 85s deadline. Keep the 90s client fence below the
/// 105s server owner fence so record/response and same-request replay have room.
const Duration kPracticeDebriefRequestTimeout = Duration(seconds: 90);

/// practice-chat 伺服器收的請求本文上限（`handler.ts` 的 `MAX_BODY_BYTES = 64 * 1024`，超過回
/// 413）。伺服器量的是 JSON 文字的字元數（UTF-16 單位，`rawText.length`）。
const int kPracticeChatMaxRequestBodyLength = 64 * 1024;

/// 選填的能力宣告欄位不得把請求推過伺服器的大小上限：整份請求（含 requestId）組好以後，
/// 帶著 [optionalField] 超過上限、拿掉就不超過，就拿掉再送——那一次請求等於舊版 App 送的，
/// 伺服器照舊版回。其他情況（沒超過、或拿掉也一樣超過）原樣送。
///
/// 兩種量法各自判斷，任一種成立就拿掉：伺服器現在用的字元數，以及 UTF-8 位元組數（保守：
/// 中間任何一層若照位元組算也不會被這一格推過線）。拿掉永遠安全，只是那一次少了新行為。
Map<String, dynamic> practiceChatBodyWithinLimit(
  Map<String, dynamic> body,
  String optionalField,
) {
  if (!body.containsKey(optionalField)) return body;
  const limit = kPracticeChatMaxRequestBodyLength;
  final encoded = jsonEncode(body);
  // UTF-8 最多是字元數的 3 倍；連 3 倍都不到上限，兩種量法都不會超過。
  if (encoded.length * 3 <= limit) return body;
  final trimmed = <String, dynamic>{...body}..remove(optionalField);
  final trimmedEncoded = jsonEncode(trimmed);
  if (encoded.length > limit && trimmedEncoded.length <= limit) return trimmed;
  if (utf8.encode(encoded).length > limit &&
      utf8.encode(trimmedEncoded).length <= limit) {
    return trimmed;
  }
  return body;
}

class PracticeChatApiService {
  /// [backupInvoker]＝不指定區域的送法（首頁的備援讀取、正式開啟還卡在路上時的翻頁）；沒給時，有給 [invoker] 就用
  /// 同一個。
  PracticeChatApiService({
    PracticeChatInvoker? invoker,
    PracticeChatInvoker? backupInvoker,
    Duration debriefRequestTimeout = kPracticeDebriefRequestTimeout,
    String Function()? requestIdFactory,
    PracticePendingDebriefStore? pendingDebriefStore,
  })  : _invoke = _mapFunctionExceptions(invoker ?? _defaultInvoker),
        _invokeBackup = _mapFunctionExceptions(
          backupInvoker ?? invoker ?? _defaultBackupInvoker,
        ),
        _debriefRequestTimeout = debriefRequestTimeout,
        _requestIdFactory = requestIdFactory ?? _newRequestId,
        _pendingDebriefStore =
            pendingDebriefStore ?? InMemoryPracticePendingDebriefStore();

  final PracticeChatInvoker _invoke;
  final PracticeChatInvoker _invokeBackup;
  final Duration _debriefRequestTimeout;
  final String Function() _requestIdFactory;
  final PracticePendingDebriefStore _pendingDebriefStore;

  final Map<String, PracticePendingDebrief> _pendingDebriefRequests = {};

  static String _newRequestId() => const Uuid().v4();

  static String _payloadDigest(Map<String, dynamic> intentBody) =>
      sha256.convert(utf8.encode(jsonEncode(intentBody))).toString();

  static String _debriefIntentKey(String sessionId, String payloadDigest) =>
      '${sessionId.trim()}::$payloadDigest';

  Future<PracticePendingDebrief> _requestIdForDebrief({
    required String sessionId,
    required String payloadDigest,
  }) async {
    bool matches(PracticePendingDebrief pending) =>
        pending.sessionId == sessionId &&
        pending.payloadDigest == payloadDigest;

    final intentKey = _debriefIntentKey(sessionId, payloadDigest);
    final memoryPending = _pendingDebriefRequests[intentKey];
    final stored = _pendingDebriefStore.loadFor(
      sessionId: sessionId,
      payloadDigest: payloadDigest,
    );
    final pending = memoryPending != null && matches(memoryPending)
        ? memoryPending
        : stored != null && matches(stored)
            ? stored
            : PracticePendingDebrief(
                sessionId: sessionId,
                payloadDigest: payloadDigest,
                requestId: _requestIdFactory(),
              );
    _pendingDebriefRequests[intentKey] = pending;
    // 每次計費 request 前都要確認同一個 id 已持久化。即使前次 save 失敗後
    // 記憶體仍有 pending，retry 也不得跳過這一步；save 失敗會直接阻止 HTTP。
    await _pendingDebriefStore.save(pending);
    return pending;
  }

  Future<void> _clearPendingDebrief(PracticePendingDebrief pending) async {
    final intentKey = _debriefIntentKey(
      pending.sessionId,
      pending.payloadDigest,
    );
    if (_pendingDebriefRequests[intentKey]?.requestId == pending.requestId) {
      _pendingDebriefRequests.remove(intentKey);
    }
    // Store 也以 session＋payload 分槽並 compare-and-delete。晚到 A response
    // 絕不會清掉 B，或同一意圖後來換發的新 id。
    try {
      await _pendingDebriefStore.clearFor(pending);
    } catch (_) {
      // Persistence cleanup is fail-open. A stale key only replays the same
      // completed response for its own session/payload.
    }
  }

  /// A successful HTTP response is not enough to retire the requestId: the app
  /// may be killed before the debrief card reaches Hive. The controller calls
  /// this only after its session persistence succeeds.
  Future<void> confirmDebriefPersisted({
    required String sessionId,
    required String requestId,
  }) async {
    PracticePendingDebrief? matching;
    for (final pending in _pendingDebriefRequests.values) {
      if (pending.sessionId == sessionId && pending.requestId == requestId) {
        matching = pending;
        break;
      }
    }
    final latest = matching == null ? _pendingDebriefStore.load() : null;
    if (matching == null &&
        latest?.sessionId == sessionId &&
        latest?.requestId == requestId) {
      matching = latest;
    }
    if (matching != null) {
      await _clearPendingDebrief(matching);
    }
  }

  /// functions_client 2.5.0 的 `invoke` 對非 2xx **一律 throw [FunctionException]**
  /// （status＋details＝decode 後的 body），不會把狀態碼帶回 [FunctionResponse]。
  /// 不接住的話，下面所有 402/429/409 的 status→typed exception 映射全是死碼，
  /// 錯誤一路落到 controller 的 catch-all 變通用「失敗了再試一次」。這裡把它
  /// 轉回 [PracticeInvokeResponse] 餵進既有映射（只包 practice-chat 這個 service）。
  static PracticeChatInvoker _mapFunctionExceptions(
    PracticeChatInvoker inner,
  ) {
    return (String fn, {required Map<String, dynamic> body}) async {
      try {
        return await inner(fn, body: body);
      } on FunctionException catch (e) {
        return PracticeInvokeResponse(status: e.status, data: e.details);
      }
    };
  }

  static const _functionName = 'practice-chat';

  /// server `validate.ts` 的 `MAX_QUOTED_MOMENT_REF_LEN`（UTF-16 長度，Dart 的
  /// `String.length` 也是）。
  static const _quotedMomentRefMaxLength = 80;

  /// 生活圈私訊引用的兩個選填欄位（規格 9.2，PR-9c）。ref 是她那則貼文的鍵
  /// `g:{profileId}:{YYYY-MM-DD}:{0|1}`；fresh 只在帶了 ref 時才送，代表「這一則
  /// 就是回貼文的那則」（hint 則是「引用列還掛著」）。server 每一輪自己重查，
  /// 格式不對一律當作沒帶、不回 400，所以這裡只做最基本的整理：空字串不送、
  /// 超過 80 字不送（server 也不收）。
  static Map<String, dynamic> _quotedMomentFields({
    required String? quotedMomentRef,
    required bool quotedMomentFresh,
  }) {
    final ref = quotedMomentRef?.trim();
    if (ref == null || ref.isEmpty || ref.length > _quotedMomentRefMaxLength) {
      return const {};
    }
    return {
      'quotedMomentRef': ref,
      if (quotedMomentFresh) 'quotedMomentFresh': true,
    };
  }

  Future<PracticeChatReply> sendMessage({
    required String sessionId,
    required PracticeProfileDto profile,
    required List<PracticeTurnDto> turns,
    int roundIndex = 1,
    String? visiblePracticeThreadId,
    PracticeLearningMode practiceMode = PracticeLearningMode.standard,
    int? temperatureScore,
    int? familiarityScore,
    String? memorySummary,
    PracticePartnerState? continuationPartnerState,
    PracticeHintReplyType? appliedHintType,
    String? appliedHintText,
    String? quotedMomentRef,
    bool quotedMomentFresh = false,
  }) async {
    final normalizedAppliedHintText = appliedHintText?.trim();
    final normalizedMemorySummary = memorySummary?.trim();
    final response = await _invoke(
      _functionName,
      body: {
        'mode': 'chat',
        'sessionId': sessionId,
        'practiceMode': practiceMode.wireName,
        ...profile.toJson(),
        'turns': turns.map((t) => t.toJson()).toList(),
        if (normalizedMemorySummary != null &&
            normalizedMemorySummary.isNotEmpty)
          'memorySummary': normalizedMemorySummary,
        'roundIndex': roundIndex,
        if (temperatureScore != null) 'temperatureScore': temperatureScore,
        if (familiarityScore != null) 'familiarityScore': familiarityScore,
        if (practiceMode.usesAssistedLearning && appliedHintType != null)
          'appliedHintType': _hintReplyTypeWireName(appliedHintType),
        if (practiceMode.usesAssistedLearning &&
            appliedHintType != null &&
            normalizedAppliedHintText != null &&
            normalizedAppliedHintText.isNotEmpty)
          'appliedHintText': normalizedAppliedHintText,
        if (visiblePracticeThreadId != null)
          'visiblePracticeThreadId': visiblePracticeThreadId,
        if (continuationPartnerState != null)
          'continuationPartnerState': continuationPartnerState.toJson(),
        ..._quotedMomentFields(
          quotedMomentRef: quotedMomentRef,
          quotedMomentFresh: quotedMomentFresh,
        ),
      },
    );
    final data = _guardStatus(response);
    // 防半渲染：reply 必須是非空字串，否則會 append 一顆空白 AI 泡並持久化。
    final rawReply = data['reply'];
    if (rawReply is! String || rawReply.trim().isEmpty) {
      throw PracticeGenerationFailedException('empty_reply');
    }
    final rawTemperature = data['temperature'];
    final rawPartnerState = data['partnerState'];
    final nestedPartnerState = rawPartnerState == null && rawTemperature is Map
        ? rawTemperature['partnerState']
        : null;
    return PracticeChatReply(
      reply: rawReply.trim(),
      aiTurnCount: _asInt(data['aiTurnCount']) ?? 0,
      sessionComplete: data['sessionComplete'] == true,
      partnerStatus: _parsePartnerStatus(data['partnerStatus']),
      costDeducted: _asInt(data['costDeducted']) ?? 0,
      monthlyRemaining: _asInt(data['monthlyRemaining']),
      dailyRemaining: _asInt(data['dailyRemaining']),
      temperature: _parseTemperature(rawTemperature),
      partnerState: _parsePartnerState(rawPartnerState ?? nestedPartnerState),
      hintUsedCount: _asInt(data['hintUsedCount']),
    );
  }

  /// [requestId] 是 client 產的扣費 idempotency key（比照 opener）：同一次意圖
  /// 失敗重試沿用同 id，server 靠 (user, requestId) 去重傳輸層重試雙扣。
  Future<PracticeHintResult> requestHint({
    required String sessionId,
    required PracticeProfileDto profile,
    required List<PracticeTurnDto> turns,
    int roundIndex = 1,
    String? visiblePracticeThreadId,
    String? memorySummary,
    PracticePartnerState? continuationPartnerState,
    String? requestId,
    int? expectedAiCount,
    PracticeLearningMode practiceMode = PracticeLearningMode.beginner,
    String? quotedMomentRef,
    bool quotedMomentFresh = false,
  }) async {
    final data = await _invokeHint(
      sessionId: sessionId,
      profile: profile,
      turns: turns,
      roundIndex: roundIndex,
      visiblePracticeThreadId: visiblePracticeThreadId,
      memorySummary: memorySummary,
      continuationPartnerState: continuationPartnerState,
      requestId: requestId,
      expectedAiCount: expectedAiCount,
      practiceMode: practiceMode,
      quotedMomentRef: quotedMomentRef,
      quotedMomentFresh: quotedMomentFresh,
      prefetch: false,
    );
    return _parseHintResult(
      data,
      hintRequestId: requestId?.trim(),
    );
  }

  /// Pre-generates a Hint snapshot without exposing its content to the client.
  /// The matching [requestHint] call consumes that snapshot using the same
  /// [requestId].
  Future<void> prefetchHint({
    required String sessionId,
    required String requestId,
    required PracticeProfileDto profile,
    required List<PracticeTurnDto> turns,
    int roundIndex = 1,
    String? visiblePracticeThreadId,
    String? memorySummary,
    PracticePartnerState? continuationPartnerState,
    int? expectedAiCount,
    PracticeLearningMode practiceMode = PracticeLearningMode.beginner,
    String? quotedMomentRef,
    bool quotedMomentFresh = false,
  }) async {
    final normalizedRequestId = requestId.trim();
    if (normalizedRequestId.isEmpty) {
      throw ArgumentError.value(requestId, 'requestId', 'must not be empty');
    }

    final data = await _invokeHint(
      sessionId: sessionId,
      profile: profile,
      turns: turns,
      roundIndex: roundIndex,
      visiblePracticeThreadId: visiblePracticeThreadId,
      memorySummary: memorySummary,
      continuationPartnerState: continuationPartnerState,
      requestId: normalizedRequestId,
      expectedAiCount: expectedAiCount,
      practiceMode: practiceMode,
      quotedMomentRef: quotedMomentRef,
      quotedMomentFresh: quotedMomentFresh,
      prefetch: true,
    );
    if (data.length != 1 || data['prefetched'] != true) {
      throw PracticeGenerationFailedException(
        'malformed_hint_prefetch_ack',
      );
    }
  }

  Future<Map<String, dynamic>> _invokeHint({
    required String sessionId,
    required PracticeProfileDto profile,
    required List<PracticeTurnDto> turns,
    required int roundIndex,
    required String? visiblePracticeThreadId,
    required String? memorySummary,
    required PracticePartnerState? continuationPartnerState,
    required String? requestId,
    required int? expectedAiCount,
    required PracticeLearningMode practiceMode,
    required String? quotedMomentRef,
    required bool quotedMomentFresh,
    required bool prefetch,
  }) async {
    final response = await _invoke(
      _functionName,
      // 新欄位不得把原本送得出去的請求推過大小上限（提示與預取提示都走這裡）。
      body: practiceChatBodyWithinLimit(
        _hintBody(
          sessionId: sessionId,
          profile: profile,
          turns: turns,
          roundIndex: roundIndex,
          visiblePracticeThreadId: visiblePracticeThreadId,
          memorySummary: memorySummary,
          continuationPartnerState: continuationPartnerState,
          requestId: requestId,
          expectedAiCount: expectedAiCount,
          practiceMode: practiceMode,
          quotedMomentRef: quotedMomentRef,
          quotedMomentFresh: quotedMomentFresh,
          prefetch: prefetch,
        ),
        'acceptsGuidanceOnlyHint',
      ),
    );
    return _guardHintStatus(response);
  }

  Map<String, dynamic> _hintBody({
    required String sessionId,
    required PracticeProfileDto profile,
    required List<PracticeTurnDto> turns,
    required int roundIndex,
    required String? visiblePracticeThreadId,
    required String? memorySummary,
    required PracticePartnerState? continuationPartnerState,
    required String? requestId,
    required int? expectedAiCount,
    required PracticeLearningMode practiceMode,
    required String? quotedMomentRef,
    required bool quotedMomentFresh,
    required bool prefetch,
  }) {
    final normalizedRequestId = requestId?.trim();
    final normalizedMemorySummary = memorySummary?.trim();
    return {
      'mode': 'hint',
      'sessionId': sessionId,
      'acceptedQualitySchemaVersion': kPracticeHintQualitySchemaVersion,
      // 能力宣告：這個 build 認得「本輪沒有可貼句」的回應形狀（空 replies ＋
      // noPasteableReason）。server 缺席一律 fail-closed 回舊契約，所以舊 build
      // 不會收到自己畫不出來的 payload（比照 catalogSize 的做法）。
      'acceptsNoPasteableHint': true,
      // 能力宣告：這個 build 分得出兩種空提示——回應帶 `noPasteableKind: "guidance"` 是
      // 「她還想聊，只給一句方向」，沒帶是「她要求停止聯絡」。提示與預取提示都送（伺服器
      // 兩條路都讀）；只認布林 true，舊伺服器與開關關著的伺服器忽略這一格。
      'acceptsGuidanceOnlyHint': true,
      if (normalizedRequestId != null && normalizedRequestId.isNotEmpty)
        'requestId': normalizedRequestId,
      if (expectedAiCount != null) 'expectedAiCount': expectedAiCount,
      'prefetch': prefetch,
      'practiceMode': practiceMode.wireName,
      ...profile.toJson(),
      'turns': turns.map((t) => t.toJson()).toList(),
      if (normalizedMemorySummary != null && normalizedMemorySummary.isNotEmpty)
        'memorySummary': normalizedMemorySummary,
      'roundIndex': roundIndex,
      if (visiblePracticeThreadId != null)
        'visiblePracticeThreadId': visiblePracticeThreadId,
      if (continuationPartnerState != null)
        'continuationPartnerState': continuationPartnerState.toJson(),
      ..._quotedMomentFields(
        quotedMomentRef: quotedMomentRef,
        quotedMomentFresh: quotedMomentFresh,
      ),
    };
  }

  Future<PracticeDebrief> requestDebrief({
    required String sessionId,
    required PracticeProfileDto profile,
    required List<PracticeTurnDto> turns,
    PracticeLearningMode practiceMode = PracticeLearningMode.standard,
    int roundIndex = 1,
    String? visiblePracticeThreadId,
    String? memorySummary,
    PracticePartnerState? continuationPartnerState,
    List<PracticeAppliedHintTurnDto> appliedHintTurns = const [],
    String? quotedMomentRef,
  }) async {
    final normalizedMemorySummary = memorySummary?.trim();
    final normalizedAppliedHintTurns = appliedHintTurns
        .where((hint) =>
            hint.turnIndex >= 0 &&
            hint.originalHintText.trim().isNotEmpty &&
            hint.sentText.trim().isNotEmpty)
        .take(5)
        .toList(growable: false);
    // 冪等指紋只吃跨 controller/App 重建後仍可還原的場次事實。
    // appliedHintTurns 是 controller RAM side-channel；memory/partnerState 也屬衍生
    // context。把它們放進 digest 會讓同一場 lost-response retry 在重建後換 ID。
    final durableIntentBody = <String, dynamic>{
      'mode': 'debrief',
      'sessionId': sessionId,
      'practiceMode': practiceMode.wireName,
      ...profile.toJson(),
      'turns': turns.map((t) => t.toJson()).toList(),
      'roundIndex': roundIndex,
      if (visiblePracticeThreadId != null)
        'visiblePracticeThreadId': visiblePracticeThreadId,
    };
    final intentBody = <String, dynamic>{
      ...durableIntentBody,
      'acceptedQualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
      // 能力宣告：這個 build 收得下「她不談邀約時，教他約的句子被伺服器拿掉」的拆解卡
      // （欄位、型別、筆數都一樣，只是幾個文字欄位少了幾句）。只認布林 true，舊伺服器與
      // 開關關著的伺服器忽略這一格。放在冪等指紋之外：升級前後同一場的重試要沿用同一個
      // requestId，不能因為多了這一格就換 id、多算一次拆解。
      'acceptsHeldDebrief': true,
      if (normalizedMemorySummary != null && normalizedMemorySummary.isNotEmpty)
        'memorySummary': normalizedMemorySummary,
      if (continuationPartnerState != null)
        'continuationPartnerState': continuationPartnerState.toJson(),
      if (practiceMode.usesAssistedLearning &&
          normalizedAppliedHintTurns.isNotEmpty)
        'appliedHintTurns': normalizedAppliedHintTurns
            .map((hint) => hint.toRequestJson())
            .toList(),
      // 引用只記在記憶體（規格 9.2），重開 App 就不帶；所以跟 memorySummary 一樣
      // 放在指紋之外，不然同一場 lost-response retry 在重開後會換 requestId、多扣一次。
      // debrief 一律不帶 fresh：拆解時每一則都已經送出（9b）。
      ..._quotedMomentFields(
        quotedMomentRef: quotedMomentRef,
        quotedMomentFresh: false,
      ),
    };
    final pending = await _requestIdForDebrief(
      sessionId: sessionId,
      payloadDigest: _payloadDigest(durableIntentBody),
    );
    final requestId = pending.requestId;
    final response = await _invoke(
      _functionName,
      // 新欄位不得把原本送得出去的請求推過大小上限；requestId 已經算好，拿不拿掉都不影響它。
      body: practiceChatBodyWithinLimit(
        {
          ...intentBody,
          'requestId': requestId,
        },
        'acceptsHeldDebrief',
      ),
    ).timeout(_debriefRequestTimeout);
    // 一般 4xx 是明確拒絕，下一次屬於新意圖；429 只代表目前限流，前一輪同 id
    // 仍可能已 claim 未完成，所以和 timeout、網路例外、5xx、malformed 200 一樣
    // 保留 id，避免下次換 id 又吃一個 debrief 次數。425 表示同 id 還在 server
    // 生成中，也必須保留，稍後才能 replay 同一份結果。
    if (response.status >= 400 &&
        response.status < 500 &&
        response.status != 429 &&
        response.status != 425) {
      await _clearPendingDebrief(pending);
    }
    final data = _guardStatus(response);
    _rejectCannedGeneration(data, surface: 'debrief');
    final qualitySchemaVersion =
        _asNullableString(data['qualitySchemaVersion']);
    if (qualitySchemaVersion != kPracticeDebriefQualitySchemaVersion) {
      throw PracticeGenerationFailedException(
        'practice_debrief_quality_schema_mismatch',
      );
    }
    final card = data['card'];
    if (card is! Map) {
      throw PracticeGenerationFailedException('malformed_debrief');
    }
    final gameBreakdown = practiceMode == PracticeLearningMode.game
        ? _parseGameBreakdown(card['gameBreakdown'])
        : null;
    // 2026-08-06 W3：Game 拆盤改成**可選**區塊。server 兩發都產不出完整拆盤時
    // 會 salvage 端出一張沒有拆盤的完整卡（丟掉那一塊比丟掉整張卡好），此時
    // card['gameBreakdown'] 是 null。舊規則會把這種 200 判成 malformed_debrief，
    // server 端的降級就在 client 這裡被吃掉，503 清零沒有端到端成立
    //（Codex 首審 P1）。
    //
    // 仍要擋的是「有拆盤但殘缺」：那代表契約漂移，不是 server 有意的降級。
    final rawGameBreakdown = card['gameBreakdown'];
    if (practiceMode == PracticeLearningMode.game &&
        gameBreakdown == null &&
        rawGameBreakdown != null) {
      throw PracticeGenerationFailedException('malformed_debrief');
    }
    final debrief = PracticeDebrief(
      summary: _asString(card['summary']),
      strengths: _asStringList(card['strengths']),
      watchouts: _asStringList(card['watchouts']),
      suggestedLine: _asString(card['suggestedLine']),
      vibe: _asString(card['vibe']).isEmpty ? '中性' : _asString(card['vibe']),
      dateChance: _asNullableString(card['dateChance']),
      dateChanceReason: _asNullableString(card['dateChanceReason']),
      nextInviteMove: _asNullableString(card['nextInviteMove']),
      gameBreakdown: gameBreakdown,
      monthlyRemaining: _asInt(data['monthlyRemaining']),
      dailyRemaining: _asInt(data['dailyRemaining']),
      qualitySchemaVersion: qualitySchemaVersion,
      idempotencyRequestId: requestId,
    );
    return debrief;
  }

  /// 起步清單一次性贈抽 grant（冪等，可重呼）。回傳 consumed：贈抽是否已用掉，
  /// 供首頁領獎卡決定顯示。失敗直接丟例外，由呼叫端 best-effort 吞掉。
  Future<bool> grantOnboardingDrawBonus() async {
    final response = await _invoke(
      _functionName,
      body: const {'mode': 'grant_onboarding_draw_bonus'},
    );
    final data = response.data;
    if (response.status != 200 || data is! Map || data['granted'] != true) {
      throw PracticeGenerationFailedException('bonus_grant_failed');
    }
    return data['consumed'] == true;
  }

  /// 訂閱一次性 SR 限定翻牌券：冪等 grant 兼狀態查詢。server 以訂閱 tier 把關
  /// （free 不發券回 eligible:false）；既有訂閱者首次呼叫自然回溯補發。
  /// 失敗丟例外，由呼叫端 best-effort 吞掉。
  Future<SrTicketStatus> ensureSubscriptionSrTicket() async {
    final response = await _invoke(
      _functionName,
      body: const {'mode': 'ensure_subscription_sr_ticket'},
    );
    final data = response.data;
    if (response.status != 200 || data is! Map) {
      throw PracticeGenerationFailedException('sr_ticket_ensure_failed');
    }
    return (
      eligible: data['eligible'] == true,
      granted: data['granted'] == true,
      consumed: data['consumed'] == true,
    );
  }

  /// 唯讀 Free 試玩場次。失敗丟例外，由呼叫端當作不顯示（寧缺勿誤）。
  ///
  /// 在算場次時，剩幾場、今天剩幾場、恢復時間三個欄位要齊全而且合理才用；少了或壞了一樣丟
  /// 例外（當作查不到：不顯示、不擋），不補成 0 把還有場次的人擋在外面（#173 主審第 1 輪 P2）。
  /// 場次只收非負整數：0.5 這種不是場次的數字也算壞了，不截成 0 擋人（#173 主審第 2 輪）。
  Future<PracticeFreeTrialStatus> fetchFreeTrialStatus() async {
    final response = await _invoke(
      _functionName,
      body: const {'mode': 'practice_free_trial_status'},
    );
    final data = response.data;
    if (response.status != 200 || data is! Map) {
      throw PracticeGenerationFailedException('free_trial_status_failed');
    }
    if (data['enforced'] != true) {
      return (
        enforced: false,
        remaining: 0,
        remainingToday: 0,
        nextResetAt: null,
      );
    }
    final remaining = _asSessionCount(data['remaining']);
    final remainingToday = _asSessionCount(data['remainingToday']);
    final rawReset = data['nextResetAt'];
    final nextResetAt = rawReset is String ? DateTime.tryParse(rawReset) : null;
    if (remaining == null || remainingToday == null || nextResetAt == null) {
      throw PracticeGenerationFailedException('free_trial_status_invalid');
    }
    return (
      enforced: true,
      remaining: remaining,
      remainingToday: remainingToday,
      nextResetAt: nextResetAt,
    );
  }

  /// 首局引導的帳號進度：只讀寫登入者自己那一列，不叫模型、不扣額度、不算試玩場次。[fields] 是各動作自己的
  /// 欄位，多帶 server 會退回（`practice_guide.ts`）。
  ///
  /// 不走 [_guardStatus]：那裡把 409 當成場次已滿、429 當成額度用完，進度請求都不是。
  Future<PracticeGuideReply> practiceGuide(
    String action, [
    Map<String, Object> fields = const {},
  ]) async {
    final response = await _invoke(
      _functionName,
      body: {
        'mode': 'practice_guide',
        'action': action,
        'guideVersion': kPracticeGuideVersion,
        ...fields,
      },
    );
    final data = response.data;
    final error = data is Map ? data['error'] : null;
    if (response.status == 400 &&
        (error == 'invalid_mode' ||
            error == 'unsupported_practice_guide_version')) {
      return const PracticeGuideUnsupported();
    }
    final outcome = switch ((response.status, error)) {
      (200, null) => PracticeGuideOutcome.accepted,
      (409, 'practice_guide_revision_conflict') =>
        PracticeGuideOutcome.revisionConflict,
      (409, 'practice_guide_preference_locked') =>
        PracticeGuideOutcome.preferenceLocked,
      _ => null,
    };
    final progress =
        outcome == null ? null : PracticeGuideProgress.tryParse(data);
    if (outcome == null || progress == null) {
      throw PracticeApiException(
        'practice_guide_failed',
        status: response.status,
      );
    }
    final claimToken = _asNullableString(data['claimToken']);
    if (data['granted'] == true && claimToken == null) {
      throw PracticeApiException(
        'practice_guide_failed',
        status: response.status,
      );
    }
    return PracticeGuideAnswer(
      progress,
      outcome: outcome,
      claimToken: data['granted'] == true ? claimToken : null,
    );
  }

  /// 唯讀翻牌額度狀態（圖鑑額度列 v2）：本窗免費翻牌 allowance/used/remaining
  /// ＋下次重置點。server 端不 reset、不扣費、不寫任何東西。失敗丟例外，
  /// 由呼叫端 fail-quiet 吞掉（額度列寧缺勿誤）。
  Future<PracticeDrawQuotaStatus> fetchDrawQuotaStatus() async {
    final response = await _invoke(
      _functionName,
      body: const {'mode': 'draw_status'},
    );
    final data = response.data;
    if (response.status != 200 || data is! Map) {
      throw PracticeGenerationFailedException('draw_status_failed');
    }
    final draw = data['draw'];
    if (draw is! Map) {
      throw PracticeGenerationFailedException('draw_status_failed');
    }
    final allowance = _asInt(draw['freeAllowance']);
    final used = _asInt(draw['freeUsed']);
    final remaining = _asInt(draw['freeRemaining']);
    final extraCost = _asInt(draw['extraCostMessages']);
    final extraRemaining = _asInt(draw['extraRemaining']);
    final nextResetAt = draw['nextResetAt'];
    // typed-but-invalid（負數／不可解析的重置點）一律拒收：污染 state 比
    // 沒資料糟（額度列寧缺勿誤）。
    if (allowance == null ||
        used == null ||
        remaining == null ||
        allowance < 0 ||
        used < 0 ||
        remaining < 0 ||
        nextResetAt is! String ||
        DateTime.tryParse(nextResetAt) == null) {
      throw PracticeGenerationFailedException('draw_status_failed');
    }
    return (
      freeAllowance: allowance,
      freeUsed: used,
      freeRemaining: remaining,
      // 加抽價與剩幾次是新欄位：舊伺服器沒帶、帶了負數都當不知道（null），不拒收整份。
      extraCostMessages: extraCost != null && extraCost >= 0 ? extraCost : null,
      extraRemaining: _nonNegativeOrNull(extraRemaining),
      nextResetAt: nextResetAt,
    );
  }

  /// 角色圖鑑唯讀清單：這個帳號翻到過誰。server 的 `practice_profile_draw_events`
  /// 是唯一真相源——client 不再自己存一份，換帳號／刪帳號自然跟著對。
  /// 失敗丟例外，由呼叫端顯示重試（絕不退回空集合假裝圖鑑是空的）。
  Future<Set<String>> fetchPracticeCollection() async {
    final response = await _invoke(
      _functionName,
      body: const {'mode': 'practice_collection'},
    );
    final data = response.data;
    if (response.status != 200 || data is! Map) {
      throw PracticeGenerationFailedException('practice_collection_failed');
    }
    final ids = data['profileIds'];
    if (ids is! List) {
      throw PracticeGenerationFailedException('practice_collection_failed');
    }
    return ids.whereType<String>().where((id) => id.isNotEmpty).toSet();
  }

  /// 模擬社群動態 feed（唯讀）。只回這個帳號**已抽到**的角色、**已到時間**的貼文
  /// （可見範圍由 server 裁決，client 不過濾）。貼文是全域的，client 沒有任何
  /// 寫入路徑。失敗丟例外，由畫面顯示重試——**絕不退回空集合假裝她們今天沒發文**
  /// （沿用 [fetchPracticeCollection] 的既有原則）。
  Future<List<PracticeMomentPost>> fetchPracticeMoments() async {
    final response = await _invoke(
      _functionName,
      body: const {'mode': 'practice_moments'},
    );
    final data = response.data;
    if (response.status != 200 || data is! Map) {
      throw PracticeGenerationFailedException('practice_moments_failed');
    }
    final posts = data['posts'];
    if (posts is! List) {
      throw PracticeGenerationFailedException('practice_moments_failed');
    }
    // 單則壞掉只丟那一則：整份 feed 不該被一筆髒資料清空。排序以 server 的
    // postedAt 遞減為準，client 自己再排一次以防後端漏排。
    final parsed = <PracticeMomentPost>[];
    for (final raw in posts) {
      final post = PracticeMomentPost.fromJson(raw);
      if (post != null) parsed.add(post);
    }
    parsed.sort((a, b) => b.postedAt.compareTo(a.postedAt));
    return parsed;
  }

  /// 生活圈 feed 的一頁（唯讀，規格 8.1／8.4）。誰看得到、7 天範圍、過濾與排序都由
  /// server 裁決，client 只呈現。
  ///
  /// 回 null＝這個 server 沒有生活圈：舊 server 或旗標關時新 mode 回
  /// 400 `invalid_mode`，或 `features.circle` 不是 true。畫面據此退回舊的動態畫面
  /// （規格 14.5）。其他失敗丟例外，由畫面顯示重試——**絕不退回空頁假裝沒有動態**
  /// （沿用 [fetchPracticeMoments] 的原則）。
  ///
  /// 這是正式開啟（使用者打開列表、下拉重整、翻頁）：一律帶 `readVersion`（載入優化規格 4.1）。舊
  /// server 不認得這個欄位、照舊處理；新 server 的開關開著時才走新版讀取，回應帶回版本
  /// （[CircleFeedPage.readVersion]）。
  ///
  /// server 已經明確回答的失敗丟 [PracticeCircleFeedRejectedException]；連不上、5xx、不是 practice-chat 自己回的
  /// 錯誤，再讀一次可能就好了，丟原本的例外。
  ///
  /// [pinRegion] 是 false：這一次不指定區域（同備援讀取），給正式開啟還卡在路上時的翻頁用。
  Future<CircleFeedPage?> fetchPracticeCircleFeed({
    required CircleFeedTab tab,
    String? cursor,
    String? topic,
    bool pinRegion = true,
  }) async {
    // 送出之前拿一個按讚的時鐘值：之後結束的一輪按讚，這份資料不一定含；兩份讀取也照送出的
    // 先後分新舊（[CircleLikesClock]）。
    final likesReadAt = CircleLikesClock.tick();
    final response = await (pinRegion ? _invoke : _invokeBackup)(
      _functionName,
      body: {
        'mode': 'practice_circle_feed',
        'readVersion': kCircleReadVersion,
        'tab': tab.wireName,
        if (cursor != null && cursor.isNotEmpty) 'cursor': cursor,
        if (topic != null && topic.isNotEmpty) 'topic': topic,
      },
    );
    final data = response.data;
    if (_isCircleOff(response)) return null;
    if (response.status != 200) {
      throw _isCircleFeedRejected(response)
          ? PracticeCircleFeedRejectedException()
          : PracticeGenerationFailedException('practice_circle_feed_failed');
    }
    final page = data is Map
        ? CircleFeedPage.fromJson(data, likesReadAt: likesReadAt)
        : null;
    if (page == null) throw PracticeCircleFeedRejectedException();
    return page.features.circle ? page : null;
  }

  /// 生活圈 feed 第一頁的純讀取（`practice_circle_feed_read`，載入優化規格 4.1、第 5 節）：只讀已經寫
  /// 好的內容，server 不排任何生成。兩個地方用：空首頁的自動補查（同一次登入裡，正式開啟已經確認了新版讀取
  /// 之後），以及正式開啟太慢或失敗時的備援（[backup] 是 true，不指定區域，`circleReadWithBackup`）。
  ///
  /// [CirclePureReadUnsupported]：server 不支援。這不代表生活圈關了：呼叫端只停掉自動讀取，不記
  /// 「生活圈不可用」、不退回舊畫面，也不改打會排生成的正式開啟。其他失敗丟例外（同正式開啟）。
  Future<CirclePureRead<CircleFeedPage>> readPracticeCircleFeed({
    required CircleFeedTab tab,
    String? topic,
    bool backup = false,
  }) async {
    final likesReadAt = CircleLikesClock.tick();
    final response = await (backup ? _invokeBackup : _invoke)(
      _functionName,
      body: {
        'mode': 'practice_circle_feed_read',
        'readVersion': kCircleReadVersion,
        'tab': tab.wireName,
        if (topic != null && topic.isNotEmpty) 'topic': topic,
      },
    );
    // 先照請求的 mode 分流，再看其他錯誤：純讀取的 400 不能當成「生活圈關了」（規格 4.1）。
    if (_isPureReadUnsupported(response)) {
      return const CirclePureReadUnsupported();
    }
    final data = response.data;
    if (response.status != 200 || data is! Map) {
      throw PracticeGenerationFailedException('practice_circle_feed_read_failed');
    }
    final page = CircleFeedPage.fromJson(data, likesReadAt: likesReadAt);
    if (page == null) {
      throw PracticeGenerationFailedException('practice_circle_feed_read_failed');
    }
    if (page.readVersion != kCircleReadVersion || !page.features.circle) {
      return const CirclePureReadUnsupported();
    }
    return CirclePureReadOk(page);
  }

  /// 一串的詳情（規格 8.5 的 `practice_circle_thread`）：貼文與整串已經到時間的留言。
  ///
  /// 回 null＝這個 server 沒有生活圈（400 `invalid_mode` 或 `features.circle` 不是 true）。
  /// 404，或鍵的格式不對（400 `invalid_post_key`，只有手打的壞網址會這樣）丟
  /// [PracticeCircleNotFoundException]：再試也不會好；其他失敗丟例外，畫面顯示重試。
  ///
  /// 這是正式開啟（打開單篇、下拉重整）：一律帶 `readVersion`，同 [fetchPracticeCircleFeed]。
  Future<CircleThreadDetail?> fetchPracticeCircleThread(String postKey) async {
    final likesReadAt = CircleLikesClock.tick();
    final response = await _invoke(
      _functionName,
      body: {
        'mode': 'practice_circle_thread',
        'readVersion': kCircleReadVersion,
        'postKey': postKey,
      },
    );
    final data = response.data;
    if (_isCircleOff(response)) return null;
    if (_isCircleThreadGone(response)) {
      throw const PracticeCircleNotFoundException();
    }
    if (response.status != 200 || data is! Map) {
      throw PracticeGenerationFailedException('practice_circle_thread_failed');
    }
    final detail =
        CircleThreadDetail.fromJson(data, likesReadAt: likesReadAt);
    if (detail == null) {
      throw PracticeGenerationFailedException('practice_circle_thread_failed');
    }
    return detail.features.circle ? detail : null;
  }

  /// 一串的純讀取（`practice_circle_thread_read`，載入優化規格 4.1、第 5 節）：只讀已經寫好的留言，
  /// server 不補串，也不補個人 AI 回覆。只在這次進入的正式開啟已經確認了新版讀取之後才用（自動補查，
  /// 以及正式開啟成功之後的重試）。
  ///
  /// [CirclePureReadUnsupported] 的意思同 [readPracticeCircleFeed]。看不到了丟
  /// [PracticeCircleNotFoundException]（同正式開啟）；其他失敗丟例外。
  Future<CirclePureRead<CircleThreadDetail>> readPracticeCircleThread(
    String postKey,
  ) async {
    final likesReadAt = CircleLikesClock.tick();
    final response = await _invoke(
      _functionName,
      body: {
        'mode': 'practice_circle_thread_read',
        'readVersion': kCircleReadVersion,
        'postKey': postKey,
      },
    );
    if (_isPureReadUnsupported(response)) {
      return const CirclePureReadUnsupported();
    }
    if (_isCircleThreadGone(response)) {
      throw const PracticeCircleNotFoundException();
    }
    final data = response.data;
    if (response.status != 200 || data is! Map) {
      throw PracticeGenerationFailedException(
        'practice_circle_thread_read_failed',
      );
    }
    final detail =
        CircleThreadDetail.fromJson(data, likesReadAt: likesReadAt);
    if (detail == null) {
      throw PracticeGenerationFailedException(
        'practice_circle_thread_read_failed',
      );
    }
    if (detail.readVersion != kCircleReadVersion || !detail.features.circle) {
      return const CirclePureReadUnsupported();
    }
    return CirclePureReadOk(detail);
  }

  /// 個人頁的一頁（規格 8.5 的 `practice_circle_profile`）：卡片，加上貼文或回覆分頁。
  ///
  /// 回 null＝這個 server 沒有生活圈（400 `invalid_mode`）。404 丟
  /// [PracticeCircleNotFoundException]（沒抽到的她、不認得的帳號）；其他失敗丟例外。
  Future<CircleProfilePage?> fetchPracticeCircleProfile({
    required String authorId,
    required CircleProfileTab tab,
    String? cursor,
  }) async {
    final likesReadAt = CircleLikesClock.tick();
    final response = await _invoke(
      _functionName,
      body: {
        'mode': 'practice_circle_profile',
        'authorId': authorId,
        'tab': tab.wireName,
        if (cursor != null && cursor.isNotEmpty) 'cursor': cursor,
      },
    );
    final data = response.data;
    if (_isCircleOff(response)) return null;
    if (response.status == 404) throw const PracticeCircleNotFoundException();
    if (response.status != 200 || data is! Map) {
      throw PracticeGenerationFailedException('practice_circle_profile_failed');
    }
    final page =
        CircleProfilePage.fromJson(data, tab, likesReadAt: likesReadAt);
    if (page == null) {
      throw PracticeGenerationFailedException('practice_circle_profile_failed');
    }
    return page;
  }

  /// 活動頁的一頁（規格 8.5 末的 PR-7e 定案，`practice_circle_activity`，App 在 PR-8c）：AI 回你、
  /// AI 按你讚，新的在前。[markSeen] 只在打開活動頁的第一頁帶（server 標已讀到這一頁最新的一筆，
  /// 回應的 `seen` 說有沒有記下來）；翻頁不帶。
  ///
  /// 回 null＝這個 server 沒有活動頁：留言的旗標關著或舊 server（400 `invalid_mode`）、404
  /// `practice_circle_activity_unavailable`，或 `features` 沒開留言。其他失敗（500
  /// `practice_circle_failed`、回應形狀不對）丟例外，畫面顯示重試——不回少了列的一頁。
  Future<CircleActivityPage?> fetchPracticeCircleActivity({
    String? cursor,
    bool markSeen = false,
  }) async {
    final response = await _invoke(
      _functionName,
      body: {
        'mode': 'practice_circle_activity',
        if (cursor != null && cursor.isNotEmpty) 'cursor': cursor,
        if (markSeen) 'markSeen': true,
      },
    );
    final data = response.data;
    if (_isCircleOff(response)) return null;
    if (response.status == 404 &&
        data is Map &&
        data['error'] == 'practice_circle_activity_unavailable') {
      return null;
    }
    if (response.status != 200 || data is! Map) {
      throw PracticeGenerationFailedException('practice_circle_activity_failed');
    }
    final page = CircleActivityPage.fromJson(data);
    if (page == null) {
      throw PracticeGenerationFailedException('practice_circle_activity_failed');
    }
    return page.features.circle && page.features.replies ? page : null;
  }

  /// 按讚或取消讚（規格 7.1 的 `practice_circle_like`）。冪等；畫面先樂觀更新，失敗再回滾。
  ///
  /// 不丟例外，一律回 [CircleLikeResult]：按讚不走 [_guardStatus]——那裡把
  /// `MODEL_RATE_LIMITED` 以外的 429 都當成訂閱額度用完，按讚的上限不是付費牆。
  /// - 200 `{liked, changed, capped}`：`capped` 是今天按讚到上限，沒有按到。
  /// - 429：按太快（server 只回 `MODEL_RATE_LIMITED`，其他 429 也一樣當成太快）。
  /// - 404：看不到了。400 `invalid_mode`：server 沒開按讚。其他（500、連線、回應壞掉）：失敗。
  ///
  /// 分支節點（[CircleLikeTargetKind.reply]）要帶 [postKey]：server 從 `u:{uuid}` 看不出它在
  /// 哪一串（按讚時必帶，取消可以不帶；這裡一律帶）。
  Future<CircleLikeResult> setPracticeCircleLike({
    required String targetKey,
    required CircleLikeTargetKind kind,
    required bool liked,
    String? postKey,
  }) async {
    final PracticeInvokeResponse response;
    try {
      response = await _invoke(
        _functionName,
        body: {
          'mode': 'practice_circle_like',
          'targetKey': targetKey,
          'targetKind': kind.wireName,
          'liked': liked,
          if (kind == CircleLikeTargetKind.reply && postKey != null)
            'postKey': postKey,
        },
      );
    } catch (_) {
      return const CircleLikeResult(CircleLikeStatus.failed);
    }
    final data = response.data;
    if (response.status == 200 && data is Map) {
      final serverLiked = data['liked'];
      final capped = data['capped'];
      if (serverLiked is! bool || data['changed'] is! bool || capped is! bool) {
        return const CircleLikeResult(CircleLikeStatus.failed);
      }
      if (capped) return const CircleLikeResult(CircleLikeStatus.capped);
      return CircleLikeResult(CircleLikeStatus.ok, liked: serverLiked);
    }
    if (response.status == 429) {
      return const CircleLikeResult(CircleLikeStatus.rateLimited);
    }
    if (response.status == 404) {
      return const CircleLikeResult(CircleLikeStatus.notFound);
    }
    if (_isCircleOff(response)) {
      return const CircleLikeResult(CircleLikeStatus.unavailable);
    }
    return const CircleLikeResult(CircleLikeStatus.failed);
  }

  /// 送出一則留言（規格 7.2 的 `practice_circle_reply`，PR-8b）。[replyId] 是 App 產生的小寫
  /// UUID，重送用同一個（server 判重，不會重複、也不會再扣額度）。[body] 是已經去掉頭尾空白、
  /// 檢查過的內文（[circleReplyText]）。
  ///
  /// 不丟例外，一律回 [CircleReplyResult]；也不走 [_guardStatus]：額度用完是 200
  /// `capped: true`，不是付費牆（D8）。
  /// - 200 `{posted: true, replyKey}`：送出了。`{posted: false, capped: true}`：額度用完。
  ///   兩個都帶今天的 `quota`。
  /// - 404 `post_not_found`／`parent_not_found`：看不到了。409 `author_muted`：作者被你靜音。
  /// - 400 `invalid_reply_request`：格式不對。400 `invalid_mode`（或 404
  ///   `practice_circle_replies_unavailable`）：server 沒開留言。
  /// - 其他錯誤碼（500 等）：server 明確說失敗，用同一個 id 再送。
  /// - 連線出錯（分不出沒連上與中途斷掉），或 2xx 但看不懂：不知道有沒有送到
  ///   （[CircleReplyStatus.uncertain]），一樣用同一個 id 再送。
  Future<CircleReplyResult> sendPracticeCircleReply({
    required String replyId,
    required String postKey,
    required String parentKey,
    required String body,
  }) async {
    final PracticeInvokeResponse response;
    try {
      response = await _invoke(
        _functionName,
        body: {
          'mode': 'practice_circle_reply',
          'replyId': replyId,
          'postKey': postKey,
          'parentKey': parentKey,
          'body': body,
        },
      );
    } catch (_) {
      // 連線出錯：可能沒連上，也可能 server 已經寫了、回應在路上斷掉（Bruce 2026-12-05）。
      return const CircleReplyResult(CircleReplyStatus.uncertain);
    }
    final data = response.data;
    final error = data is Map ? data['error'] : null;
    if (response.status >= 200 && response.status < 300) {
      // 2xx 但看不懂：server 可能已經寫了，不能說沒送出。
      if (data is! Map) {
        return const CircleReplyResult(CircleReplyStatus.uncertain);
      }
      final posted = data['posted'];
      final capped = data['capped'];
      if (posted is! bool || capped is! bool) {
        return const CircleReplyResult(CircleReplyStatus.uncertain);
      }
      final quota = CircleReplyQuota.fromJson(data['quota']);
      if (posted && !capped && data['replyKey'] == 'u:$replyId') {
        return CircleReplyResult(
          CircleReplyStatus.posted,
          replyKey: 'u:$replyId',
          quota: quota,
        );
      }
      if (!posted && capped) {
        return CircleReplyResult(CircleReplyStatus.capped, quota: quota);
      }
      return const CircleReplyResult(CircleReplyStatus.uncertain);
    }
    if (response.status == 404) {
      return CircleReplyResult(
        error == 'practice_circle_replies_unavailable'
            ? CircleReplyStatus.unavailable
            : CircleReplyStatus.notFound,
      );
    }
    if (response.status == 409 && error == 'author_muted') {
      return const CircleReplyResult(CircleReplyStatus.authorMuted);
    }
    if (_isCircleOff(response)) {
      return const CircleReplyResult(CircleReplyStatus.unavailable);
    }
    if (response.status == 400 && error == 'invalid_reply_request') {
      return const CircleReplyResult(CircleReplyStatus.invalid);
    }
    return const CircleReplyResult(CircleReplyStatus.failed);
  }

  /// 回報 AI 內容（規格 8.5 末的 PR-7d 定案，`practice_circle_report` 的 `report`，App 在 PR-8d）。
  /// [targetKey] 是貼文鍵、全域留言鍵、你的分支裡 AI 給你的回覆（`u:{uuid}`），或帳號 id。
  ///
  /// 不丟例外，一律回 [CircleReportStatus]；也不走 [_guardStatus]：回報的 429 是送太快，不是付費牆。
  /// - 200 `{reported, duplicate, capped}`：`reported: true` 是記下來了（`duplicate: true` 也是）；
  ///   `capped: true` 是今天回報太多次，沒有記。
  /// - 404 `target_not_found`：看不到了。429：太快。400 `invalid_mode`（或 404
  ///   `practice_circle_reports_unavailable`）：server 沒開回報。其他（500、格式不對、連線、
  ///   回應壞掉）：失敗。
  Future<CircleReportStatus> reportPracticeCircleTarget({
    required String targetKey,
    required CircleReportReason reason,
  }) async {
    final PracticeInvokeResponse response;
    try {
      response = await _invoke(
        _functionName,
        body: {
          'mode': 'practice_circle_report',
          'action': 'report',
          'targetKey': targetKey,
          'reason': reason.wireName,
        },
      );
    } catch (_) {
      return CircleReportStatus.failed;
    }
    final data = response.data;
    if (response.status == 200 && data is Map) {
      final reported = data['reported'];
      final capped = data['capped'];
      if (reported is! bool || data['duplicate'] is! bool || capped is! bool) {
        return CircleReportStatus.failed;
      }
      if (reported && !capped) return CircleReportStatus.reported;
      if (!reported && capped) return CircleReportStatus.capped;
      return CircleReportStatus.failed;
    }
    if (response.status == 429) return CircleReportStatus.rateLimited;
    if (_isReportsOff(response)) return CircleReportStatus.unavailable;
    if (response.status == 404) return CircleReportStatus.notFound;
    return CircleReportStatus.failed;
  }

  /// 靜音或取消靜音一個帳號或話題（規格 8.5 末的 PR-7d 定案，`practice_circle_report` 的 `mute`，
  /// App 在 PR-8d）。冪等。
  ///
  /// 不丟例外，一律回 [CircleMuteResult]；也不走 [_guardStatus]（429 是太快，不是付費牆）。
  /// - 200 `{muted, changed, capped}`：`capped: true` 是靜音的帳號滿了（200 個），沒有靜音。
  /// - 404 `target_not_found`：帳號看不到了（只有靜音帳號會這樣）。429：太快。400
  ///   `invalid_mode`（或 404 `practice_circle_reports_unavailable`）：server 沒開。
  /// - 400 `invalid_report_request`、`invalid_request_body`，401、403、413：server 明確拒絕、還沒寫入（#239 主審第 1
  ///   輪開開關之前第 2 項；只認這幾種，[_isKnownMuteRejection]）。其他（其他 4xx 例如 408、499，500、連線、回應壞掉）：
  ///   不知道成功了沒有，server 可能已經記了。
  Future<CircleMuteResult> setPracticeCircleMute({
    required CircleMuteTarget target,
    required bool muted,
  }) async {
    final PracticeInvokeResponse response;
    try {
      response = await _invoke(
        _functionName,
        body: {
          'mode': 'practice_circle_report',
          'action': 'mute',
          if (target.isTopic) 'topic': target.value else 'authorId': target.value,
          'muted': muted,
        },
      );
    } catch (_) {
      return const CircleMuteResult(CircleMuteStatus.failed);
    }
    final data = response.data;
    if (response.status == 200 && data is Map) {
      final serverMuted = data['muted'];
      final capped = data['capped'];
      if (serverMuted is! bool || data['changed'] is! bool || capped is! bool) {
        return const CircleMuteResult(CircleMuteStatus.failed);
      }
      if (capped) return const CircleMuteResult(CircleMuteStatus.capped);
      return CircleMuteResult(CircleMuteStatus.ok, muted: serverMuted);
    }
    if (response.status == 429) {
      return const CircleMuteResult(CircleMuteStatus.rateLimited);
    }
    if (_isReportsOff(response)) {
      return const CircleMuteResult(CircleMuteStatus.unavailable);
    }
    if (response.status == 404) {
      return const CircleMuteResult(CircleMuteStatus.notFound);
    }
    if (_isKnownMuteRejection(response)) {
      return const CircleMuteResult(CircleMuteStatus.rejected);
    }
    return const CircleMuteResult(CircleMuteStatus.failed);
  }

  /// 靜音被明確拒絕、server 還沒寫入（#241 主審第 1 輪開開關之前要修：只認對得上的這幾種）。practice-chat 驗身分、
  /// 年齡閘門、讀請求本文都在寫入之前（401 `unauthorized`、403 `AGE_GATE_*`、413 `request_body_too_large`、400
  /// `invalid_request_body`），靜音的格式不對也是（400 `invalid_report_request`）；平台在進到 function 之前擋下的
  /// 401、403、413 也還沒寫。其他 4xx（408、499、認不得的 400 等）確認不了還沒寫入，照不知道成功了沒有處理。
  static bool _isKnownMuteRejection(PracticeInvokeResponse response) {
    final data = response.data;
    return switch (response.status) {
      401 || 403 || 413 => true,
      400 => data is Map &&
          (data['error'] == 'invalid_report_request' ||
              data['error'] == 'invalid_request_body'),
      _ => false,
    };
  }

  /// 「已靜音」清單（規格 8.5 末的 PR-7f 定案，`practice_circle_report` 的 `list_mutes`，App 在
  /// PR-8d）：你靜音的帳號與話題，都是最近靜音的在前。
  ///
  /// 回 null＝這個 server 沒有回報與靜音（400 `invalid_mode`、404
  /// `practice_circle_reports_unavailable`），或還沒有這份清單（只有 PR-7d 的 server 回 400
  /// `invalid_report_request`，例如 PR-7f 被撤掉；PR-7f 預審 P3）。其他失敗（500
  /// `practice_circle_failed`、回應形狀不對）丟例外，畫面顯示重試——不回少了幾筆的清單。
  Future<CircleMuteList?> fetchPracticeCircleMutes() async {
    final response = await _invoke(
      _functionName,
      body: {'mode': 'practice_circle_report', 'action': 'list_mutes'},
    );
    final data = response.data;
    if (_isReportsOff(response)) return null;
    if (response.status == 400 &&
        data is Map &&
        data['error'] == 'invalid_report_request') {
      return null;
    }
    if (response.status != 200 || data is! Map) {
      throw PracticeGenerationFailedException('practice_circle_mutes_failed');
    }
    final list = CircleMuteList.fromJson(data);
    if (list == null) {
      throw PracticeGenerationFailedException('practice_circle_mutes_failed');
    }
    return list;
  }

  /// 舊 server 或旗標關：生活圈的 mode 走到聊天的驗證，回 400 `invalid_mode`。
  static bool _isCircleOff(PracticeInvokeResponse response) {
    final data = response.data;
    return response.status == 400 &&
        data is Map &&
        data['error'] == 'invalid_mode';
  }

  /// 第一頁不是 200，而且是 practice-chat 明確回答的（[isPracticeChatAnswer]）：再讀一次也一樣。它自己的 5xx（例如
  /// 讀資料庫失敗）不算，再讀一次可能就好了。
  static bool _isCircleFeedRejected(PracticeInvokeResponse response) =>
      response.status < 500 &&
      isPracticeChatAnswer(
        FunctionException(status: response.status, details: response.data),
      );

  /// 純讀取不支援（載入優化規格 4.1）：舊 server、新版讀取的開關關著（兩個都回 400 `invalid_mode`，
  /// 跟還沒有這兩個 mode 時一樣），或版本不對（400 `invalid_read_version`）。
  static bool _isPureReadUnsupported(PracticeInvokeResponse response) {
    final data = response.data;
    return response.status == 400 &&
        data is Map &&
        (data['error'] == 'invalid_mode' ||
            data['error'] == 'invalid_read_version');
  }

  /// 這一串看不到了：404，或鍵的格式不對（400 `invalid_post_key`）。
  static bool _isCircleThreadGone(PracticeInvokeResponse response) {
    final data = response.data;
    return response.status == 404 ||
        (response.status == 400 &&
            data is Map &&
            data['error'] == 'invalid_post_key');
  }

  /// 回報與靜音沒開：handler 不收（400 `invalid_mode`，同舊 server），或生活圈的 handler 回 404
  /// `practice_circle_reports_unavailable`（規格 8.5 末的 PR-7d 定案）。
  static bool _isReportsOff(PracticeInvokeResponse response) {
    final data = response.data;
    return _isCircleOff(response) ||
        (response.status == 404 &&
            data is Map &&
            data['error'] == 'practice_circle_reports_unavailable');
  }

  /// 每日翻牌：server 選一位新對象並原子扣費（免費額度／付費額外）。
  /// [requestId] 是 client 產的冪等 key；[currentProfileId] 帶上目前這位以便排除
  /// （換一位不換回自己）。[confirmPaidExtra] 只在使用者於扣額度確認窗按下確認時帶
  /// （抽卡額度改版 D12）：沒帶時伺服器不扣，會扣額度的那一次回 409。
  /// 402 → upgrade required；409 → 先確認；429 → quota exceeded。
  Future<PracticeDrawResult> drawProfile({
    required String requestId,
    String? currentProfileId,
    String? visiblePracticeThreadId,
    bool srTicket = false,
    bool confirmPaidExtra = false,
    int? confirmPaidExtraCost,
  }) async {
    final response = await _invoke(
      _functionName,
      body: {
        'mode': 'draw_profile',
        'requestId': requestId,
        if (currentProfileId != null) 'currentProfileId': currentProfileId,
        if (visiblePracticeThreadId != null)
          'visiblePracticeThreadId': visiblePracticeThreadId,
        // 宣告本 build 的 catalog 人數：server 只從前 n 位抽，避免舊 build 抽到
        // 自己反查不到的新角色（會 fallback 渲染成第一位且額度白扣）。不硬編 100，
        // catalog 擴充/回滾時自動跟上。
        'catalogSize': practiceGirlProfiles.length,
        // SR 限定翻牌券（訂閱一次性權益）：券路徑保底 SR、不佔每日額度。
        if (srTicket) 'srTicket': true,
        // 使用者在扣額度確認窗按了確認（D12）：沒按過就不帶，伺服器不扣。同意綁確認窗上寫的
        // 價格：跟現價不同，伺服器回 409 附新價格（第二刀預審 P2-2）。
        if (confirmPaidExtra) 'confirmPaidExtra': true,
        if (confirmPaidExtra && confirmPaidExtraCost != null)
          'confirmPaidExtraCost': confirmPaidExtraCost,
      },
    );

    if (srTicket && response.status == 409) {
      throw PracticeSrTicketUnavailableException();
    }
    if (response.status == 409) {
      final data = response.data is Map ? response.data as Map : const {};
      if (data['error'] == 'practice_draw_confirm_required') {
        final draw = data['draw'] is Map ? data['draw'] as Map : const {};
        final nextResetAt = draw['nextResetAt'];
        throw PracticeDrawConfirmRequiredException(
          freeAllowance: _asInt(draw['freeAllowance']),
          extraCostMessages: _asInt(draw['extraCostMessages']),
          extraRemaining: _nonNegativeOrNull(_asInt(draw['extraRemaining'])),
          nextResetAt: nextResetAt is String ? nextResetAt : null,
        );
      }
    }

    switch (response.status) {
      case 200:
        final data = response.data;
        if (data is! Map) {
          throw PracticeGenerationFailedException('malformed_response');
        }
        return _parseDrawResult(Map<String, dynamic>.from(data));
      case 402:
        final data = response.data is Map ? response.data as Map : const {};
        final draw = data['draw'] is Map ? data['draw'] as Map : const {};
        throw PracticeDrawUpgradeRequiredException(
          message: (data['message'] as String?) ?? '',
          freeAllowance: _asInt(draw['freeAllowance']),
          extraCostMessages: _asInt(draw['extraCostMessages']),
          nextResetAt: draw['nextResetAt'] as String?,
        );
      case 429:
        final data = response.data is Map ? response.data as Map : const {};
        // 今天的翻牌都用完了（D11）：跟訊息額度不足分開，只提示、不開付費頁。
        if (data['error'] == 'practice_draw_used_up') {
          final draw = data['draw'] is Map ? data['draw'] as Map : const {};
          final nextResetAt = draw['nextResetAt'];
          throw PracticeDrawUsedUpException(
            (data['message'] as String?) ?? '今天的翻牌用完了，每天中午 12 點恢復。',
            nextResetAt: nextResetAt is String ? nextResetAt : null,
          );
        }
        throw PracticeQuotaExceededException(
          (data['message'] as String?) ?? '額度已用完',
          used: _asInt(data['used']),
          limit: _asInt(data['limit']),
          monthlyRemaining: _asInt(data['monthlyRemaining']),
          dailyRemaining: _asInt(data['dailyRemaining']),
          isMonthly: quotaPayloadIsMonthly(data),
        );
      default:
        if (response.status >= 500) {
          throw PracticeGenerationFailedException(
            'practice_draw_failed_${response.status}',
          );
        }
        final data = response.data is Map ? response.data as Map : const {};
        throw PracticeApiException(
          (data['error'] as String?) ?? 'practice_draw_error',
          status: response.status,
        );
    }
  }

  PracticeDrawResult _parseDrawResult(Map<String, dynamic> data) {
    final profile = data['profile'];
    final draw = data['draw'];
    final usage = data['usage'];
    if (profile is! Map || draw is! Map || usage is! Map) {
      throw PracticeGenerationFailedException('malformed_draw');
    }
    final profileId = profile['profileId'];
    if (profileId is! String || profileId.isEmpty) {
      throw PracticeGenerationFailedException('malformed_draw_profile');
    }
    return PracticeDrawResult(
      profile: PracticeDrawnProfile(
        profileId: profileId,
        nameId: _asString(profile['nameId']),
        professionId: _asString(profile['professionId']),
        photoId: _asString(profile['photoId']),
        personaId: _asString(profile['personaId']),
      ),
      draw: PracticeDrawReceipt(
        costMessages: _asInt(draw['costMessages']) ?? 0,
        freeAllowance: _asInt(draw['freeAllowance']) ?? 0,
        freeUsed: _asInt(draw['freeUsed']) ?? 0,
        freeRemaining: _asInt(draw['freeRemaining']) ?? 0,
        extraCostMessages: _asInt(draw['extraCostMessages']) ?? 0,
        extraRemaining: _nonNegativeOrNull(_asInt(draw['extraRemaining'])),
        nextResetAt: _asString(draw['nextResetAt']),
      ),
      usage: PracticeDrawUsage(
        monthlyUsed: _asInt(usage['monthlyUsed']) ?? 0,
        monthlyLimit: _asInt(usage['monthlyLimit']) ?? 0,
        dailyUsed: _asInt(usage['dailyUsed']) ?? 0,
        dailyLimit: _asInt(usage['dailyLimit']) ?? 0,
      ),
    );
  }

  PracticeHintResult _parseHintResult(
    Map<String, dynamic> data, {
    String? hintRequestId,
  }) {
    _rejectCannedGeneration(data, surface: 'hint');
    final qualitySchemaVersion =
        _asNullableString(data['qualitySchemaVersion']);
    if (qualitySchemaVersion != kPracticeHintQualitySchemaVersion) {
      throw PracticeGenerationFailedException(
        'practice_hint_quality_schema_mismatch',
      );
    }
    final rawReplies = data['replies'];
    final coaching = data['coaching'];
    final noPasteableReason = _asNullableString(data['noPasteableReason']);
    // 可貼句數量的合法範圍（2026-08-06 W3；W1 只做了 domain 層的 fromJson，
    // live 回應這條路徑漏掉，會把 server 端出的合法形狀判成 malformed_hint）：
    //   - 有 noPasteableReason ＝「本輪沒有可貼句」，replies 必須是空的；
    //     空 replies 又沒有說明＝靜默給空畫面，照樣判失敗。
    //   - 沒有 reason 時常態是兩句；salvage 去重後可能只剩一句，一句仍是可用的
    //     建議，不該因為數量不是 2 就整份丟掉。
    final repliesAreValid = rawReplies is List &&
        (noPasteableReason != null
            ? rawReplies.isEmpty
            : rawReplies.length == 1 || rawReplies.length == 2);
    if (!repliesAreValid || coaching is! String || coaching.trim().isEmpty) {
      throw PracticeGenerationFailedException('malformed_hint');
    }

    final replies = rawReplies
        .map((raw) => _parseHintReply(
              raw,
              hintRequestId: hintRequestId,
              requireCompleteDecision: true,
            ))
        .toList();
    return PracticeHintResult(
      replies: replies,
      coaching: coaching.trim(),
      noPasteableReason: noPasteableReason,
      // 只認 "guidance"，而且要沒有可貼句、有說明；其他值或缺少＝照原本的畫面。
      noPasteableKind: practiceHintNoPasteableKind(
        data['noPasteableKind'],
        hasReplies: replies.isNotEmpty,
        hasReason: noPasteableReason != null,
      ),
      costDeducted: _asInt(data['costDeducted']) ?? 0,
      hintUsedCount: _asInt(data['hintUsedCount']) ?? 0,
      monthlyRemaining: _asInt(data['monthlyRemaining']),
      dailyRemaining: _asInt(data['dailyRemaining']),
      qualitySchemaVersion: qualitySchemaVersion,
    );
  }

  PracticeHintReply _parseHintReply(
    dynamic raw, {
    String? hintRequestId,
    required bool requireCompleteDecision,
  }) {
    if (raw is! Map) {
      throw PracticeGenerationFailedException('malformed_hint');
    }
    final type = _parseHintReplyType(raw['type']);
    final label = raw['label'];
    final text = raw['text'];
    if (type == null ||
        label is! String ||
        label.trim().isEmpty ||
        text is! String ||
        text.trim().isEmpty) {
      throw PracticeGenerationFailedException('malformed_hint');
    }
    final decision = PracticeHintDecision.fromJson(raw['decision']);
    if (requireCompleteDecision && decision?.isComplete != true) {
      throw PracticeGenerationFailedException('malformed_hint_decision');
    }
    return PracticeHintReply(
      type: type,
      label: label.trim(),
      text: text.trim(),
      hintRequestId:
          decision == null || hintRequestId == null || hintRequestId.isEmpty
              ? null
              : hintRequestId,
      decision: decision,
    );
  }

  void _rejectCannedGeneration(
    Map<String, dynamic> data, {
    required String surface,
  }) {
    final source = data['generationSource'];
    final normalizedSource =
        source is String ? source.trim().toLowerCase() : '';
    final explicitModel =
        data['fallbackUsed'] == false && normalizedSource == 'model';
    if (!explicitModel) {
      throw PracticeGenerationFailedException(
        'practice_${surface}_fallback_rejected',
      );
    }
  }

  PracticeHintReplyType? _parseHintReplyType(dynamic value) {
    return switch (value) {
      'warm_up' => PracticeHintReplyType.warmUp,
      'steady' => PracticeHintReplyType.steady,
      _ => null,
    };
  }

  String _hintReplyTypeWireName(PracticeHintReplyType type) {
    return switch (type) {
      PracticeHintReplyType.warmUp => 'warm_up',
      PracticeHintReplyType.steady => 'steady',
    };
  }

  PracticeTemperature? _parseTemperature(dynamic raw) {
    if (raw == null) return null;
    if (raw is! Map) {
      throw PracticeGenerationFailedException('malformed_temperature');
    }
    final score = _asInt(raw['score']);
    final delta = _asInt(raw['delta']);
    final band = raw['band'];
    final reason = raw['reason'];
    final familiarityScore = _asInt(raw['familiarityScore']);
    final familiarityDelta = _asInt(raw['familiarityDelta']);
    final stageLabel = raw['stageLabel'];
    if (score == null ||
        delta == null ||
        band is! String ||
        reason is! String) {
      throw PracticeGenerationFailedException('malformed_temperature');
    }
    return PracticeTemperature(
      score: score,
      delta: delta,
      band: band,
      reason: reason,
      familiarityScore: familiarityScore,
      familiarityDelta: familiarityDelta,
      stageLabel: stageLabel is String ? stageLabel : null,
    );
  }

  PracticePartnerState? _parsePartnerState(dynamic raw) {
    if (raw == null) return null;
    if (raw is! Map) {
      throw PracticeGenerationFailedException('malformed_partner_state');
    }
    final mood = raw['mood'];
    final innerThought = raw['innerThought'];
    if (mood is! String || !_validPartnerMoods.contains(mood)) {
      throw PracticeGenerationFailedException('malformed_partner_state');
    }
    return PracticePartnerState(
      mood: mood,
      innerThought: innerThought is String ? innerThought.trim() : '',
    );
  }

  Map<String, dynamic> _guardHintStatus(PracticeInvokeResponse response) {
    if (response.status == 403) {
      final data = response.data is Map ? response.data as Map : const {};
      if (data['error'] == 'practice_hint_limit') {
        throw PracticeHintLimitException();
      }
    }
    if (response.status == 409) {
      final data = response.data is Map ? response.data as Map : const {};
      final error = data['error'];
      // Hint-specific conflicts are retry/recovery states, not a completed
      // practice session. Keep them out of the shared 409 fallback below.
      if (error == 'practice_hint_stale' ||
          error == 'practice_hint_prefetch_pending') {
        throw PracticeApiException(error as String, status: 409);
      }
    }
    return _guardStatus(response);
  }

  /// 把 HTTP 狀態映射成例外；200 回傳 data map。
  Map<String, dynamic> _guardStatus(PracticeInvokeResponse response) {
    // Game 被 server 否決不是生成失敗：落 generic 403 會顯示「生成失敗了」，
    // 使用者只會一直重試同一個必敗請求。
    if (response.status == 403 &&
        response.data is Map &&
        (response.data as Map)['error'] == 'practice_game_sr_only') {
      throw PracticeGameNotUnlockedException();
    }
    switch (response.status) {
      case 200:
        final data = response.data;
        if (data is Map) return Map<String, dynamic>.from(data);
        throw PracticeGenerationFailedException('malformed_response');
      case 429:
        final data = response.data is Map ? response.data as Map : const {};
        // server per-user 模型限流不是訂閱額度：絕不 throw quota 例外
        // （那會標 quotaExceeded 誤導升級），走 ApiException 顯示稍等文案。
        if (data['code'] == 'MODEL_RATE_LIMITED') {
          throw PracticeApiException(
            (data['message'] as String?) ?? '請求太頻繁，請稍後再試。',
            status: 429,
          );
        }
        throw PracticeQuotaExceededException(
          (data['message'] as String?) ?? '額度已用完',
          trialBlock: PracticeTrialBlock.fromCode(data['code']),
          used: _asInt(data['used']),
          limit: _asInt(data['limit']),
          monthlyRemaining: _asInt(data['monthlyRemaining']),
          dailyRemaining: _asInt(data['dailyRemaining']),
          isMonthly: quotaPayloadIsMonthly(data),
        );
      case 409:
        // 409 依 body error code 分流：mode locked 是「切回原模式」而非場次已滿；
        // 讀不到 body 一律回退場次已滿（既有行為）。
        final conflict = response.data is Map ? response.data as Map : const {};
        if (conflict['error'] == 'practice_mode_locked') {
          throw PracticeModeLockedException();
        }
        throw PracticeSessionCompleteException();
      case 402:
        throw PracticeUpgradeRequiredException();
      default:
        if (response.status >= 500) {
          final data = response.data is Map ? response.data as Map : const {};
          final error = data['error'];
          final failureReason = data['failureReason'];
          throw PracticeGenerationFailedException(
            error is String && error.trim().isNotEmpty
                ? error.trim()
                : 'practice_generation_failed_${response.status}',
            failureReason:
                failureReason is String && failureReason.trim().isNotEmpty
                    ? failureReason.trim()
                    : null,
          );
        }
        final data = response.data is Map ? response.data as Map : const {};
        throw PracticeApiException(
          (data['error'] as String?) ?? 'practice_api_error',
          status: response.status,
        );
    }
  }

  static String _asString(dynamic v) => v is String ? v : '';

  static String? _asNullableString(dynamic v) {
    if (v is! String) return null;
    final trimmed = v.trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  static PracticeGameBreakdown? _parseGameBreakdown(dynamic v) {
    if (v is! Map) return null;
    final breakdown = PracticeGameBreakdown(
      phaseReached: _asNullableString(v['phaseReached']),
      missedVariable: _asNullableString(v['missedVariable']),
      failureState: _asNullableString(v['failureState']),
      nextFirstLine: _asNullableString(v['nextFirstLine']),
      inviteDirection: _asNullableString(v['inviteDirection']),
    );
    return breakdown.isComplete ? breakdown : null;
  }

  static const Set<String> _validPartnerMoods = {
    'neutral',
    'curious',
    'amused',
    'comfortable',
    'guarded',
    'annoyed',
  };

  static int? _asInt(dynamic v) {
    if (v is int) return v;
    if (v is num) return v.toInt();
    return null;
  }

  /// 新加的計數欄位（例如今天還能加抽幾次）：負數當不知道（null），不拒收整份回應。
  static int? _nonNegativeOrNull(int? v) => v != null && v >= 0 ? v : null;

  /// 場次（幾場）：只收非負整數，沒有小數的 3.0 也算 3；負數、0.5 這種有小數的、字串都是
  /// null，不像 [_asInt] 那樣截掉小數（#173 主審第 2 輪：今天剩 0.5 被截成 0 會誤擋）。
  static int? _asSessionCount(dynamic v) {
    if (v is int) return v >= 0 ? v : null;
    if (v is double && v.isFinite && v >= 0 && v == v.truncateToDouble()) {
      return v.toInt();
    }
    return null;
  }

  /// Phase 4.5c 刀 3：白名單解析。server 之後多出新值時舊 client 回 null
  /// （少一行提示），而不是把不認得的字串一路帶進 UI。
  static String? _parsePartnerStatus(dynamic v) =>
      v == 'checked_out' || v == 'read_only' || v == 'blocked'
          ? v as String
          : null;

  static List<String> _asStringList(dynamic v) {
    if (v is List) {
      return v.whereType<String>().toList();
    }
    return const [];
  }
}

/// 送出都經過 [invokePracticeChatFunction]：只有首頁的兩種讀取指定在資料庫所在的區域執行（載入優化 S3，
/// [kPracticeChatRegionPinnedModes]），其他請求跟之前一樣。
Future<PracticeInvokeResponse> _defaultInvoker(
  String fn, {
  required Map<String, dynamic> body,
}) async {
  final res = await invokePracticeChatFunction(
    Supabase.instance.client.functions,
    fn,
    body: body,
  );
  return PracticeInvokeResponse(status: res.status, data: res.data);
}

/// 首頁備援讀取的送法：同 [_defaultInvoker]，但不指定區域。
Future<PracticeInvokeResponse> _defaultBackupInvoker(
  String fn, {
  required Map<String, dynamic> body,
}) async {
  final res = await invokePracticeChatFunction(
    Supabase.instance.client.functions,
    fn,
    body: body,
    pinRegion: false,
  );
  return PracticeInvokeResponse(status: res.status, data: res.data);
}

/// 送出那一刻的登入狀態：帳號與它的權杖，取自同一份 session（#176 主審第 1 輪 P1-4）。
class PracticeSessionCredentials {
  const PracticeSessionCredentials({
    required this.userId,
    required this.accessToken,
    this.isExpired = false,
  });

  final String userId;
  final String accessToken;

  /// 權杖過期（或快過期）、還沒換好新的。
  final bool isExpired;
}

/// 從同一份登入狀態讀帳號和權杖；session 的 user 跟 currentUser 不一樣就當沒有（比照任務卡「再調一下」的
/// `defaultGuideV3RefineSession`）。
PracticeSessionCredentials? currentPracticeSessionCredentials() {
  final auth = Supabase.instance.client.auth;
  final user = auth.currentUser;
  final session = auth.currentSession;
  if (user == null || session == null || session.user.id != user.id) {
    return null;
  }
  return PracticeSessionCredentials(
    userId: user.id,
    accessToken: session.accessToken,
    isExpired: session.isExpired,
  );
}

/// 帶著指定權杖送出。
typedef PracticeAuthorizedInvoker = Future<PracticeInvokeResponse> Function(
  String functionName, {
  required Map<String, dynamic> body,
  required String accessToken,
});

/// 正式 App 的送法：Supabase functions client，明確帶 `Authorization`（functions_client 2.5.0 會用呼叫端給的
/// headers 蓋過 client 當下的預設值），不用送出那一刻 client 身上剛好是誰的權杖。送出經過
/// [invokePracticeChatFunction]（只有首頁的兩種讀取指定區域，載入優化 S3），送出前同樣沒有 await。
Future<PracticeInvokeResponse> defaultPracticeAuthorizedInvoker(
  String fn, {
  required Map<String, dynamic> body,
  required String accessToken,
}) async {
  final res = await invokePracticeChatFunction(
    Supabase.instance.client.functions,
    fn,
    body: body,
    headers: {'Authorization': 'Bearer $accessToken'},
  );
  return PracticeInvokeResponse(status: res.status, data: res.data);
}

/// 請求沒有送出：這個聊天控制器已經過期（換帳號、清理中、資料清過），或登入的已經不是它的資料主人
/// （#176 主審第 1 輪 P1-4）。
class PracticeRequestNotSentException implements Exception {
  const PracticeRequestNotSentException(this.reason);

  /// `stale`＝控制器過期；`account_changed`＝登入的不是資料主人（或沒有人登入）。
  final String reason;

  @override
  String toString() => 'PracticeRequestNotSentException($reason)';
}

/// 一個聊天控制器送 HTTP 前要過的關（#176 主審第 1 輪 P1-4，做法比照任務卡「再調一下」的
/// `guide_v3_refine_transport.dart`）。
///
/// 控制器建立時記下資料主人（按下去的帳號）與「過期了沒」的判斷；每一次送出前、也就是呼叫端最後一次 await
/// 之後，同步核對：過期了，或同一份登入狀態裡的帳號不是資料主人，就丟 [PracticeRequestNotSentException]、
/// 不送。通過就用那一份登入狀態的權杖送，中間不再 await：上一個帳號的對話不會帶著下一個帳號的權杖送出去。
/// 對話、提示、預抓、拆解卡、翻牌，以及這個控制器其他的請求都走這裡。
class PracticeRequestGuard {
  PracticeRequestGuard({
    required String? ownerId,
    required bool Function() isStale,
    required PracticeSessionCredentials? Function() credentials,
  })  : _ownerId = ownerId,
        _isStale = isStale,
        _credentials = credentials;

  final String? _ownerId;
  final bool Function() _isStale;
  final PracticeSessionCredentials? Function() _credentials;

  /// 核對通過就回傳要帶的權杖；不通過就丟例外。
  String check() {
    if (_isStale()) throw const PracticeRequestNotSentException('stale');
    final owner = _ownerId;
    final credentials = _credentials();
    if (owner == null || credentials == null || credentials.userId != owner) {
      throw const PracticeRequestNotSentException('account_changed');
    }
    return credentials.accessToken;
  }

  /// 把「帶權杖送出」包成這個控制器的送出方式：每一次送出前先 [check]。
  PracticeChatInvoker bind(PracticeAuthorizedInvoker send) {
    return (fn, {required body}) {
      final accessToken = check();
      return send(fn, body: body, accessToken: accessToken);
    };
  }
}
