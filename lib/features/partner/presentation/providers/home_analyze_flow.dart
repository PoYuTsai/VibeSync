// lib/features/partner/presentation/providers/home_analyze_flow.dart
//
// 首頁 v1.1「分析聊天」的本地草稿、建卡與落點（規格 §5A）。
//
// - 建立對象前，暱稱、情境、關於她只存在 [HomeAnalyzeDraft]；關面板不建卡。
// - 選到能用的截圖、或在文字頁按「建立對話」之後才建卡（[ensureDraftPartner]）。
// - 對象 ID 一產生就記在草稿上，之後重試都沿用同一個 ID；
//   PartnerWriteController.create 走 upsertIfAbsent，不會重複建卡。
// - 完成後的堆疊是 首頁 → 她的對象頁 → 分析頁（Eric 2026-12-21 選「先回她的
//   對象頁」），新舊對象都一樣。
// - 草稿記下開始它的帳號（[HomeAnalyzeDraft.ownerUserId]）。選既有對象、每一步
//   寫入前、每一次等待回來之後都核對現在登入的還是他；換了帳號或登出就默默停下：
//   不寫、不換頁、不提示（同 #246 的作法，只比帳號）。建對話的那一步交給儲存庫
//   在寫入當下核對（`expectedOwnerUserId`），卡也要是他的才掛上去。
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/services/supabase_service.dart';
import '../../../../shared/services/screenshot_batch_picker.dart';
import '../../../conversation/data/providers/conversation_providers.dart';
import '../../../conversation/domain/entities/session_context.dart';
import '../../data/providers/partner_write_controller.dart';
import '../../data/services/partner_id_factory.dart';
import '../../domain/entities/partner.dart';
import '../../domain/services/partner_memory_tag_catalog.dart';
import 'partner_providers.dart';

/// 「選聊天截圖」用的相簿入口；測試換成替身（取消、不合格、成功）。
final homeScreenshotPickerProvider = Provider<ScreenshotBatchPicker>(
  (ref) => pickScreenshotBatch,
);

/// 本次「分析聊天」流程的本地草稿。同一份物件在面板、文字頁之間傳遞，
/// 所以從文字頁返回、取消相簿時暱稱與情境都還在。
class HomeAnalyzeDraft {
  HomeAnalyzeDraft({
    this.name = '',
    this.meetingContext = MeetingContext.datingApp,
    this.duration = AcquaintanceDuration.justMet,
    this.goal = UserGoal.dateInvite,
    Set<String>? memoryTags,
    this.ownerUserId,
  })  : memoryTags = memoryTags ?? <String>{},
        forExistingPartner = false;

  /// 選了既有對象：直接沿用那張卡，不再建卡、也不改卡上的設定。草稿的帳號就是
  /// 那張卡的主人。
  HomeAnalyzeDraft.existing(Partner partner)
      : ownerUserId = homeAnalyzeOwnerId(partner.ownerUserId),
        name = partner.name,
        meetingContext =
            partner.defaultMeetingContext ?? MeetingContext.datingApp,
        duration =
            partner.defaultAcquaintanceDuration ?? AcquaintanceDuration.justMet,
        goal = partner.defaultGoal ?? UserGoal.dateInvite,
        memoryTags = PartnerMemoryTagCatalog.parse(partner.customNote),
        forExistingPartner = true,
        partnerId = partner.id,
        partnerSaved = true;

  /// 對方的暱稱（唯一必填）。
  String name;
  MeetingContext meetingContext;
  AcquaintanceDuration duration;
  UserGoal goal;

  /// 「關於她」選填標籤，建卡時序列化成 customNote。
  Set<String> memoryTags;

  final bool forExistingPartner;

  /// 開始這份草稿的帳號。開面板時登入狀態還在載入就先是 null，第一次知道是誰
  /// 時記下來（[claimHomeDraftOwner]），之後不再改。
  String? ownerUserId;

  /// 一產生就記住；失敗重試沿用同一個 ID。
  String? partnerId;

  /// 卡已經寫進本機（既有對象一開始就是 true）。
  bool partnerSaved = false;

  /// 流程已經交出去（走到分析頁，或建好卡之後帶到她的對象頁）；文字頁返回時
  /// 用來分辨「交出去了」還是「放棄」，交出去了就不再把草稿放回面板。
  bool completed = false;

  String get trimmedName => name.trim();

  bool get hasName => trimmedName.isNotEmpty;

  /// 「交友軟體・剛認識・邀約見面」。
  String get contextSummary => [
        meetingContext.displayLabel,
        duration.displayLabel,
        goal.displayLabel,
      ].join('・');
}

/// 登入狀態還沒就緒：沒有 ownerUserId 建出來的卡會從名單消失，先擋下來。
class HomeAnalyzeNotSignedIn implements Exception {
  const HomeAnalyzeNotSignedIn();
}

/// 草稿開始之後換了帳號或登出：這一次默默停下，不寫、不換頁、不提示。
class HomeAnalyzeOwnerChanged implements Exception {
  const HomeAnalyzeOwnerChanged();
}

/// 帳號 ID 正規化：去掉前後空白，空字串當作沒有。
String? homeAnalyzeOwnerId(String? raw) {
  final trimmed = raw?.trim();
  return trimmed == null || trimmed.isEmpty ? null : trimmed;
}

/// 現在登入的是誰（登入狀態 [authConversationScopeProvider] 的值）。
///
/// 換帳號的過渡期，Supabase 的目前使用者已經換人、登入狀態還沒跟上；兩邊不一致
/// 時當作不知道是誰，這段期間什麼都不寫。
String? homeAnalyzeCurrentOwner(AsyncValue<String?> scope) {
  final scoped = homeAnalyzeOwnerId(scope.valueOrNull);
  if (scoped == null) return null;
  final live = homeAnalyzeOwnerId(SupabaseService.currentUser?.id);
  if (live != null && live != scoped) return null;
  return scoped;
}

/// [homeAnalyzeCurrentOwner] 的 WidgetRef 版。元件已卸載、ref 不能用時當作不知道。
String? homeAnalyzeSignedInOwner(WidgetRef ref) {
  try {
    return homeAnalyzeCurrentOwner(ref.read(authConversationScopeProvider));
  } catch (_) {
    return null;
  }
}

/// 草稿的帳號就是 [currentOwner]（兩邊都要知道是誰）。
bool homeDraftOwnedBy(HomeAnalyzeDraft draft, String? currentOwner) =>
    draft.ownerUserId != null && draft.ownerUserId == currentOwner;

/// 現在登入的還是開始這份草稿的帳號。
bool homeDraftStillOwned(WidgetRef ref, HomeAnalyzeDraft draft) =>
    homeDraftOwnedBy(draft, homeAnalyzeSignedInOwner(ref));

/// 送出前確認草稿的帳號：還沒記就記下現在登入的人。
///
/// 回傳 false＝這次不往下做：還不知道是誰時丟 [HomeAnalyzeNotSignedIn]
/// （由呼叫端提示「請先登入」），換了帳號或登出則默默回 false。
bool claimHomeDraftOwner(WidgetRef ref, HomeAnalyzeDraft draft) {
  final current = homeAnalyzeSignedInOwner(ref);
  final owner = draft.ownerUserId ??= current;
  if (owner == null) throw const HomeAnalyzeNotSignedIn();
  return owner == current;
}

/// 建對話前最後一次核對，呼叫端緊接著寫入、中間不 await：現在登入的還是草稿的
/// 帳號，而且這張卡是他的。不是就丟 [HomeAnalyzeOwnerChanged]。
void ensureHomeDraftAttachable(
  WidgetRef ref,
  HomeAnalyzeDraft draft,
  String partnerId,
) {
  if (!homeDraftStillOwned(ref, draft)) throw const HomeAnalyzeOwnerChanged();
  final Partner? partner;
  try {
    partner = ref.read(partnerRepositoryProvider).getById(partnerId);
  } catch (_) {
    throw const HomeAnalyzeOwnerChanged();
  }
  if (partner == null) {
    // 卡不在本機（寫入回報成功卻沒落地）：當一般失敗，下次重試再寫一次卡。
    if (!draft.forExistingPartner) draft.partnerSaved = false;
    throw StateError('partner $partnerId is missing');
  }
  if (homeAnalyzeOwnerId(partner.ownerUserId) != draft.ownerUserId) {
    throw const HomeAnalyzeOwnerChanged();
  }
}

/// 確保草稿對應的對象卡已在本機，回傳對象 ID。
///
/// 既有對象直接回傳。新對象第一次呼叫時產生 ID、立刻記在草稿上，再呼叫既有的
/// [PartnerWriteController.create]；失敗時 ID 留著，下次重試寫同一張卡。
/// 卡的主人是草稿的帳號；寫之前（同一個同步段落）先核對現在登入的還是他。
Future<String> ensureDraftPartner(WidgetRef ref, HomeAnalyzeDraft draft) async {
  final ownerUserId = draft.ownerUserId;
  if (ownerUserId == null) throw const HomeAnalyzeNotSignedIn();
  if (!homeDraftStillOwned(ref, draft)) throw const HomeAnalyzeOwnerChanged();
  final existingId = draft.partnerId;
  if (existingId != null && draft.partnerSaved) return existingId;

  final partnerId = draft.partnerId ??= PartnerIdFactory.generate();
  final now = DateTime.now();
  final note = PartnerMemoryTagCatalog.serialize(draft.memoryTags);
  await ref.read(partnerWriteControllerProvider.notifier).create(
        Partner(
          id: partnerId,
          name: draft.trimmedName,
          createdAt: now,
          updatedAt: now,
          ownerUserId: ownerUserId,
          customNote: note.isEmpty ? null : note,
          defaultMeetingContext: draft.meetingContext,
          defaultAcquaintanceDuration: draft.duration,
          defaultGoal: draft.goal,
        ),
      );
  draft.partnerSaved = true;
  return partnerId;
}

/// 同一幀把她的對象頁、分析頁依序疊上去：只有最上層有轉場，返回時先回對象頁。
/// [replaceCurrent] 為 true 時把目前這頁（文字頁）換成對象頁。
void showDraftConversation(
  GoRouter router, {
  required String partnerId,
  required String conversationId,
  ScreenshotBatch? screenshots,
  bool replaceCurrent = false,
}) {
  final partnerLocation = '/partner/$partnerId';
  if (replaceCurrent) {
    router.pushReplacement<void>(partnerLocation);
  } else {
    router.push<void>(partnerLocation);
  }
  router.push<void>('/conversation/$conversationId', extra: screenshots);
}

/// 「手動輸入」的文字頁位置：既有對象帶 partnerId，新對象只帶草稿（extra）。
String homeManualEntryLocation(HomeAnalyzeDraft draft) {
  final partnerId = draft.forExistingPartner ? draft.partnerId : null;
  if (partnerId == null) return '/new';
  return Uri(path: '/new', queryParameters: {'partnerId': partnerId})
      .toString();
}
