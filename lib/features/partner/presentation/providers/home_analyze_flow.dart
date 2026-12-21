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
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../shared/services/screenshot_batch_picker.dart';
import '../../../conversation/data/providers/conversation_providers.dart';
import '../../../conversation/domain/entities/session_context.dart';
import '../../data/providers/partner_write_controller.dart';
import '../../data/services/partner_id_factory.dart';
import '../../domain/entities/partner.dart';
import '../../domain/services/partner_memory_tag_catalog.dart';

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
  })  : memoryTags = memoryTags ?? <String>{},
        forExistingPartner = false;

  /// 選了既有對象：直接沿用那張卡，不再建卡、也不改卡上的設定。
  HomeAnalyzeDraft.existing(Partner partner)
      : name = partner.name,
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

  /// 一產生就記住；失敗重試沿用同一個 ID。
  String? partnerId;

  /// 卡已經寫進本機（既有對象一開始就是 true）。
  bool partnerSaved = false;

  /// 已經走到分析頁；文字頁返回時用來分辨「完成」還是「放棄」。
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

/// 確保草稿對應的對象卡已在本機，回傳對象 ID。
///
/// 既有對象直接回傳。新對象第一次呼叫時產生 ID、立刻記在草稿上，再呼叫既有的
/// [PartnerWriteController.create]；失敗時 ID 留著，下次重試寫同一張卡。
Future<String> ensureDraftPartner(WidgetRef ref, HomeAnalyzeDraft draft) async {
  final existingId = draft.partnerId;
  if (existingId != null && draft.partnerSaved) return existingId;

  final ownerUserId =
      ref.read(authConversationScopeProvider).valueOrNull?.trim();
  if (ownerUserId == null || ownerUserId.isEmpty) {
    throw const HomeAnalyzeNotSignedIn();
  }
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
