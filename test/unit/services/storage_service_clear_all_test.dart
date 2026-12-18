import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/core/constants/app_constants.dart';
import 'package:vibesync/core/services/storage_service.dart';
import 'package:vibesync/features/analysis/data/services/guide_v3_card_refine_store.dart';
import 'package:vibesync/features/analysis/data/services/reply_refine_draft_store.dart';
import 'package:vibesync/features/analysis_history/domain/entities/analysis_history_event.dart';
import 'package:vibesync/features/coach_chat/domain/entities/coach_chat_result.dart';
import 'package:vibesync/features/coach_chat/domain/entities/unified_coach_result.dart';
import 'package:vibesync/features/coach_follow_up/domain/entities/coach_follow_up_result.dart';
import 'package:vibesync/features/coaching_memory/domain/entities/coaching_outcome_event.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation_summary.dart';
import 'package:vibesync/features/conversation/domain/entities/message.dart';
import 'package:vibesync/features/conversation/domain/entities/session_context.dart';
import 'package:vibesync/features/partner/domain/entities/partner.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_draw_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_hint_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/user_profile/domain/entities/partner_data_quality_state.dart';
import 'package:vibesync/features/user_profile/domain/entities/partner_style_override.dart';
import 'package:vibesync/features/user_profile/domain/entities/user_profile.dart';

/// 真的 Hive 的首頁快照，刪快照可以設成「寫檔失敗、原值還原」（#233 主審第 1 輪 P1）：真的刪掉（鍵暫時不見），
/// 等 [deleteGate]，失敗就把原值寫回去再丟錯。寫入可以設成失敗、手機上不變（手機空間滿了；#233 主審第 2 輪 P1）。
class _FlakySnapshotStore extends HivePracticeCircleFeedSnapshotStore {
  _FlakySnapshotStore() : super(() => StorageService.settingsBox);

  int failDeletes = 0;
  int failPuts = 0;
  Completer<void>? deleteGate;

  @override
  Future<void> putRaw(String key, Object value) async {
    if (failPuts > 0) {
      failPuts--;
      throw StateError('disk full');
    }
    await super.putRaw(key, value);
  }

  @override
  Future<void> deleteRaw(String key) async {
    if (key != HivePracticeCircleFeedSnapshotStore.storageKey) {
      return super.deleteRaw(key);
    }
    final box = StorageService.settingsBox;
    final before = box.get(key);
    await super.deleteRaw(key);
    final waiting = deleteGate;
    if (waiting != null) await waiting.future;
    if (failDeletes > 0) {
      failDeletes--;
      if (before != null) await box.put(key, before);
      throw StateError('disk write failed');
    }
  }
}

PracticeCircleFeedSnapshot _feedSnapshot(String owner) =>
    PracticeCircleFeedSnapshot(
      owner: owner,
      savedAt: DateTime.now(),
      items: [
        CirclePost.fromJson({
          'kind': 'post',
          'key': 'c:pb_002:2026-11-27:1',
          'author': {
            'kind': 'passerby',
            'id': 'pb_002',
            'displayName': '米米',
            'handle': 'mimi_bakes03',
            'avatar': {'assetId': 'pb_002', 'glyph': '米'},
          },
          'postedAt': '2026-11-27T04:12:00.000Z',
          'body': '排了四十分鐘的蔥油餅',
          'topicCode': 'D01',
          'counts': {'likes': 1, 'replies': 0},
          'thread': {'status': 'ready', 'preview': <Object?>[]},
        })!,
      ],
      features: const CircleFeatures(circle: true, feedCache: true),
    );

void main() {
  setUpAll(() {
    Hive.init('./.dart_tool/test_hive_storage_clear_all');
    if (!Hive.isAdapterRegistered(0)) {
      Hive.registerAdapter(ConversationAdapter());
    }
    if (!Hive.isAdapterRegistered(1)) Hive.registerAdapter(MessageAdapter());
    if (!Hive.isAdapterRegistered(2)) {
      Hive.registerAdapter(ConversationSummaryAdapter());
    }
    if (!Hive.isAdapterRegistered(3)) {
      Hive.registerAdapter(MeetingContextAdapter());
    }
    if (!Hive.isAdapterRegistered(4)) {
      Hive.registerAdapter(AcquaintanceDurationAdapter());
    }
    if (!Hive.isAdapterRegistered(5)) Hive.registerAdapter(UserGoalAdapter());
    if (!Hive.isAdapterRegistered(6)) {
      Hive.registerAdapter(SessionContextAdapter());
    }
    if (!Hive.isAdapterRegistered(7)) Hive.registerAdapter(UserStyleAdapter());
    if (!Hive.isAdapterRegistered(8)) Hive.registerAdapter(PartnerAdapter());
    if (!Hive.isAdapterRegistered(9)) {
      Hive.registerAdapter(UserProfileAdapter());
    }
    if (!Hive.isAdapterRegistered(10)) {
      Hive.registerAdapter(InteractionStyleAdapter());
    }
    if (!Hive.isAdapterRegistered(11)) {
      Hive.registerAdapter(PracticeGoalAdapter());
    }
    if (!Hive.isAdapterRegistered(12)) Hive.registerAdapter(TopicSeedAdapter());
    if (!Hive.isAdapterRegistered(13)) {
      Hive.registerAdapter(PartnerStyleOverrideAdapter());
    }
    if (!Hive.isAdapterRegistered(14)) {
      Hive.registerAdapter(PartnerDataQualityStateAdapter());
    }
    if (!Hive.isAdapterRegistered(15)) {
      Hive.registerAdapter(NamePairAdapter());
    }
    if (!Hive.isAdapterRegistered(16)) {
      Hive.registerAdapter(CoachFollowUpResultAdapter());
    }
    if (!Hive.isAdapterRegistered(17)) {
      Hive.registerAdapter(CoachChatResultAdapter());
    }
    if (!Hive.isAdapterRegistered(18)) {
      Hive.registerAdapter(CoachingOutcomeEventAdapter());
    }
    if (!Hive.isAdapterRegistered(19)) {
      Hive.registerAdapter(CoachingOutcomeSourceAdapter());
    }
    if (!Hive.isAdapterRegistered(20)) {
      Hive.registerAdapter(CoachingUserActionAdapter());
    }
    if (!Hive.isAdapterRegistered(21)) {
      Hive.registerAdapter(CoachingOutcomeSignalAdapter());
    }
    if (!Hive.isAdapterRegistered(22)) {
      Hive.registerAdapter(PracticeMessageAdapter());
    }
    if (!Hive.isAdapterRegistered(23)) {
      Hive.registerAdapter(PracticeSessionAdapter());
    }
    if (!Hive.isAdapterRegistered(24)) {
      Hive.registerAdapter(AnalysisHistoryEventAdapter());
    }
    if (!Hive.isAdapterRegistered(25)) {
      Hive.registerAdapter(AnalysisHistoryKindAdapter());
    }
    if (!Hive.isAdapterRegistered(26)) {
      Hive.registerAdapter(UnifiedCoachResultAdapter());
    }
  });

  tearDown(() async {
    await Hive.deleteBoxFromDisk(AppConstants.conversationsBox);
    await Hive.deleteBoxFromDisk(AppConstants.partnersBox);
    await Hive.deleteBoxFromDisk('user_profile');
    await Hive.deleteBoxFromDisk('partner_style_overrides');
    await Hive.deleteBoxFromDisk('partner_data_quality_states');
    await Hive.deleteBoxFromDisk('coach_follow_up_results');
    await Hive.deleteBoxFromDisk('coach_chat_results');
    await Hive.deleteBoxFromDisk('unified_coach_results');
    await Hive.deleteBoxFromDisk(AppConstants.coachingOutcomeEventsBox);
    await Hive.deleteBoxFromDisk(AppConstants.analysisHistoryEventsBox);
    await Hive.deleteBoxFromDisk('practice_sessions');
    await Hive.deleteBoxFromDisk(AppConstants.settingsBox);
    await Hive.deleteBoxFromDisk(AppConstants.usageBox);
  });

  tearDownAll(() async {
    await Hive.close();
  });

  test('clearAll clears the About Me user_profile box too', () async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    await Hive.openBox<Partner>(AppConstants.partnersBox);
    await Hive.openBox<UserProfile>('user_profile');
    await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
    await Hive.openBox<PartnerDataQualityState>(
      'partner_data_quality_states',
    );
    await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
    await Hive.openBox<CoachChatResult>('coach_chat_results');
    await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
    await Hive.openBox<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
    );
    await Hive.openBox<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
    );
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    await Hive.openBox(AppConstants.usageBox);

    final now = DateTime.utc(2026, 4, 30);
    await StorageService.userProfileBox.put(
      'profile:user-a',
      UserProfile.create(
        interactionStyle: InteractionStyle.gentle,
        notes: 'private About Me memo',
        updatedAt: now,
      ),
    );
    await StorageService.settingsBox.put('seen_onboarding', true);
    await StorageService.usageBox.put('monthly_count', 3);

    await StorageService.clearAll();

    expect(StorageService.userProfileBox.isEmpty, isTrue);
    expect(StorageService.settingsBox.isEmpty, isTrue);
    expect(StorageService.usageBox.isEmpty, isTrue);
  });

  test('clearAll also clears the partner_style_overrides box (Spec 2)',
      () async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    await Hive.openBox<Partner>(AppConstants.partnersBox);
    await Hive.openBox<UserProfile>('user_profile');
    await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
    await Hive.openBox<PartnerDataQualityState>(
      'partner_data_quality_states',
    );
    await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
    await Hive.openBox<CoachChatResult>('coach_chat_results');
    await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
    await Hive.openBox<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
    );
    await Hive.openBox<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
    );
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    await Hive.openBox(AppConstants.usageBox);

    await StorageService.partnerStyleOverridesBox.put(
      'p1',
      PartnerStyleOverride.create(
        partnerId: 'p1',
        interactionStyle: InteractionStyle.steady,
        updatedAt: DateTime.utc(2026, 5, 1),
      ),
    );
    expect(StorageService.partnerStyleOverridesBox.isNotEmpty, isTrue);

    await StorageService.clearAll();

    expect(StorageService.partnerStyleOverridesBox.isEmpty, isTrue);
  });

  test('clearAll() purges partner_data_quality_states box', () async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    await Hive.openBox<Partner>(AppConstants.partnersBox);
    await Hive.openBox<UserProfile>('user_profile');
    await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
    await Hive.openBox<PartnerDataQualityState>(
      'partner_data_quality_states',
    );
    await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
    await Hive.openBox<CoachChatResult>('coach_chat_results');
    await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
    await Hive.openBox<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
    );
    await Hive.openBox<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
    );
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    await Hive.openBox(AppConstants.usageBox);

    await StorageService.partnerDataQualityStatesBox.put(
      'p1',
      PartnerDataQualityState.empty(
        'p1',
        updatedAt: DateTime.utc(2026, 5, 1),
      ),
    );
    expect(StorageService.partnerDataQualityStatesBox.isNotEmpty, isTrue);

    await StorageService.clearAll();

    expect(StorageService.partnerDataQualityStatesBox.isEmpty, isTrue);
  });

  test('clearAll() purges coach_follow_up_results box (Spec 5)', () async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    await Hive.openBox<Partner>(AppConstants.partnersBox);
    await Hive.openBox<UserProfile>('user_profile');
    await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
    await Hive.openBox<PartnerDataQualityState>(
      'partner_data_quality_states',
    );
    await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
    await Hive.openBox<CoachChatResult>('coach_chat_results');
    await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
    await Hive.openBox<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
    );
    await Hive.openBox<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
    );
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    await Hive.openBox(AppConstants.usageBox);

    await StorageService.coachFollowUpResultsBox.put(
      'p1',
      CoachFollowUpResult(
        partnerId: 'p1',
        phase: 'postDateReflection',
        headline: 'h',
        observation: 'o',
        task: 't',
        boundaryReminder: 'b',
        generatedAt: DateTime.utc(2026, 5, 2, 16),
        modelUsed: 'claude-sonnet-4-20250514',
      ),
    );
    expect(StorageService.coachFollowUpResultsBox.isNotEmpty, isTrue);

    await StorageService.clearAll();

    expect(StorageService.coachFollowUpResultsBox.isEmpty, isTrue);
  });

  test('clearAll() purges coach_chat_results box (Spec 6A)', () async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    await Hive.openBox<Partner>(AppConstants.partnersBox);
    await Hive.openBox<UserProfile>('user_profile');
    await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
    await Hive.openBox<PartnerDataQualityState>(
      'partner_data_quality_states',
    );
    await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
    await Hive.openBox<CoachChatResult>('coach_chat_results');
    await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
    await Hive.openBox<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
    );
    await Hive.openBox<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
    );
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    await Hive.openBox(AppConstants.usageBox);

    await StorageService.coachChatResultsBox.put(
      'c1-1',
      CoachChatResult(
        id: 'c1-1',
        conversationId: 'c1',
        partnerId: 'p1',
        question: '她這句話是真的有興趣嗎？',
        mode: 'replyCraft',
        headline: '先接球',
        answer: '她是在丟觀察，不是要你證明自己。',
        userState: '你可能急著解釋。',
        nextStep: '承認一半再反問。',
        suggestedLine: '被妳發現了。妳也是亂逛派嗎？',
        boundaryReminder: '不要把一句觀察放大成考試。',
        needsReflection: false,
        generatedAt: DateTime.utc(2026, 5, 7, 12),
        provider: 'claude',
        modelUsed: 'claude-sonnet-4-20250514',
      ),
    );
    expect(StorageService.coachChatResultsBox.isNotEmpty, isTrue);

    await StorageService.clearAll();

    expect(StorageService.coachChatResultsBox.isEmpty, isTrue);
  });

  test('clearAll() purges unified_coach_results box', () async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    await Hive.openBox<Partner>(AppConstants.partnersBox);
    await Hive.openBox<UserProfile>('user_profile');
    await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
    await Hive.openBox<PartnerDataQualityState>(
      'partner_data_quality_states',
    );
    await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
    await Hive.openBox<CoachChatResult>('coach_chat_results');
    await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
    await Hive.openBox<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
    );
    await Hive.openBox<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
    );
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    await Hive.openBox(AppConstants.usageBox);

    await StorageService.unifiedCoachResultsBox.put(
      'u1-1',
      UnifiedCoachResult(
        id: 'u1-1',
        conversationId: 'c1',
        partnerId: 'p1',
        question: '她這句話是真的有興趣嗎？',
        mode: 'replyCraft',
        headline: '先接球',
        answer: '她是在丟觀察，不是要你證明自己。',
        userState: '你可能急著解釋。',
        nextStep: '承認一半再反問。',
        suggestedLine: '被妳發現了。妳也是亂逛派嗎？',
        boundaryReminder: '不要把一句觀察放大成考試。',
        needsReflection: false,
        generatedAt: DateTime.utc(2026, 7, 21, 12),
        provider: 'claude',
        modelUsed: 'claude-sonnet-4-20250514',
        scopeType: 'conversation',
        scopeId: 'c1',
      ),
    );
    expect(StorageService.unifiedCoachResultsBox.isNotEmpty, isTrue);

    await StorageService.clearAll();

    expect(StorageService.unifiedCoachResultsBox.isEmpty, isTrue);
  });

  test('clearAll() purges coaching_outcome_events box', () async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    await Hive.openBox<Partner>(AppConstants.partnersBox);
    await Hive.openBox<UserProfile>('user_profile');
    await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
    await Hive.openBox<PartnerDataQualityState>(
      'partner_data_quality_states',
    );
    await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
    await Hive.openBox<CoachChatResult>('coach_chat_results');
    await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
    await Hive.openBox<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
    );
    await Hive.openBox<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
    );
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    await Hive.openBox(AppConstants.usageBox);

    await StorageService.coachingOutcomeEventsBox.put(
      'event-1',
      CoachingOutcomeEvent.create(
        id: 'event-1',
        partnerId: 'p1',
        source: CoachingOutcomeSource.coach,
        suggestedMoveSummary: '低壓接球',
        userAction: CoachingUserAction.sentAsIs,
        outcome: CoachingOutcomeSignal.engaged,
        createdAt: DateTime.utc(2026, 5, 15),
      ),
    );
    expect(StorageService.coachingOutcomeEventsBox.isNotEmpty, isTrue);

    await StorageService.clearAll();

    expect(StorageService.coachingOutcomeEventsBox.isEmpty, isTrue);
  });

  test('clearAll() purges analysis_history_events box (案2)', () async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    await Hive.openBox<Partner>(AppConstants.partnersBox);
    await Hive.openBox<UserProfile>('user_profile');
    await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
    await Hive.openBox<PartnerDataQualityState>(
      'partner_data_quality_states',
    );
    await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
    await Hive.openBox<CoachChatResult>('coach_chat_results');
    await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
    await Hive.openBox<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
    );
    await Hive.openBox<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
    );
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    await Hive.openBox(AppConstants.usageBox);

    await StorageService.analysisHistoryEventsBox.put(
      'h-1',
      AnalysisHistoryEvent.analyze(
        id: 'h-1',
        createdAt: DateTime.utc(2026, 7, 6),
        conversationId: 'c-1',
        enthusiasmScore: 60,
      ),
    );
    expect(StorageService.analysisHistoryEventsBox.isNotEmpty, isTrue);

    await StorageService.clearAll();

    expect(StorageService.analysisHistoryEventsBox.isEmpty, isTrue);
  });

  test(
      'clearPracticeRoomState() 清掉練習室存在手機上的全部資料（場次、草稿、套用過的提示、翻牌／提示／拆解卡的待重送紀錄、動態首頁的快照），其他設定和練習室資料主人的紀錄留著；一開始就換練習室資料的世代、不動本機資料的世代（#174、#176 主審第 1 輪）',
      () async {
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    final settings = StorageService.settingsBox;

    await StorageService.practiceSessionsBox.put(
      'practice-1',
      PracticeSession(
        id: 'practice-1',
        createdAt: DateTime.utc(2026, 6, 28, 10),
        messages: const [PracticeMessage(role: 'user', text: 'hi')],
      ),
    );
    const practiceKeys = [
      HivePracticeDrawDraftStore.storageKey,
      HivePracticePendingDrawStore.storageKey,
      HivePracticePendingHintStore.storageKey,
      '${HivePracticePendingHintStore.storageKey}:v2:c2Vzc2lvbg:1',
      // 提示的這一版格子（帳號＋場次＋回合，#173 第 3 輪）：已登入與未登入的都清。
      '${HivePracticePendingHintStore.storageKey}:v3:dXNlci1h:c2Vzc2lvbg:1',
      '${HivePracticePendingHintStore.storageKey}:v3:-:c2Vzc2lvbg:1',
      HivePracticePendingDebriefStore.storageKey,
      '${HivePracticePendingDebriefStore.storageKey}:v2:c2Vzc2lvbg:digest',
      HivePracticeAppliedHintStore.storageKey,
      '${HivePracticeAppliedHintStore.storageKey}:c2Vzc2lvbg',
      // 「她們的動態」首頁的手機快照與待清除的標記（載入優化 PR-10a）：由快照那一列刪並確認。
      HivePracticeCircleFeedSnapshotStore.storageKey,
      HivePracticeCircleFeedSnapshotStore.pendingClearKey,
    ];
    for (final key in practiceKeys) {
      await settings.put(key, '{"sessionId":"session"}');
    }
    const cardKey = '${HiveGuideV3CardRefineStore.storageKeyPrefix}aaa';
    const draftKey =
        '${HiveReplyRefineDraftStore.storageKeyPrefix}owner:digest';
    await settings.put('seen_onboarding', true);
    await settings.put(cardKey, '{"owner":"a"}');
    await settings.put(draftKey, '{"draft":true}');
    // 名字只是像，不是練習室的紀錄：留著。
    await settings.put('practice_pending_hintish', 'keep');
    // 練習室資料的主人由資料關卡在清乾淨之後才改寫；清的時候不能順手刪掉，否則清到一半就像沒主人的舊資料。
    await settings.put(HivePracticeDataOwnerStore.storageKey, 'user-a');
    final practiceBefore = StorageService.practiceDataEpoch;
    final localBefore = StorageService.localDataEpoch;

    final clearing = StorageService.clearPracticeRoomState();
    // 一開始、還沒 await 就換練習室的世代：還在路上的舊聊天控制器之後核對得到。
    expect(StorageService.practiceDataEpoch, practiceBefore + 1);
    // 本機資料的世代不動：下一個帳號剛開始的任務卡「再調一下」不會被當成過期。
    expect(StorageService.localDataEpoch, localBefore);
    await clearing;
    expect(StorageService.practiceDataEpoch, practiceBefore + 1);
    expect(StorageService.localDataEpoch, localBefore);

    expect(StorageService.practiceSessionsBox.isEmpty, isTrue);
    for (final key in practiceKeys) {
      expect(settings.containsKey(key), isFalse, reason: key);
    }
    expect(settings.get('seen_onboarding'), isTrue);
    expect(settings.get(cardKey), '{"owner":"a"}');
    expect(settings.get(draftKey), '{"draft":true}');
    expect(settings.get('practice_pending_hintish'), 'keep');
    expect(settings.get(HivePracticeDataOwnerStore.storageKey), 'user-a');
  });

  test('clearPracticeRoomState() 場次清不掉也照樣清設定裡的練習室紀錄，最後把錯誤丟出來（#174）', () async {
    // 場次的 box 沒開：清場次會丟錯。
    await Hive.openBox(AppConstants.settingsBox);
    final settings = StorageService.settingsBox;
    await settings.put(HivePracticePendingDrawStore.storageKey, '{}');
    await settings.put(
      '${HivePracticePendingHintStore.storageKey}:v2:c2Vzc2lvbg:1',
      '{}',
    );
    await settings.put('seen_onboarding', true);

    await expectLater(
        StorageService.clearPracticeRoomState(), throwsA(anything));

    expect(
        settings.containsKey(HivePracticePendingDrawStore.storageKey), isFalse);
    expect(
      settings.containsKey(
        '${HivePracticePendingHintStore.storageKey}:v2:c2Vzc2lvbg:1',
      ),
      isFalse,
    );
    expect(settings.get('seen_onboarding'), isTrue);
  });

  group('clearPracticeRoomState() 與首頁快照（#233 主審第 1 輪 P1）', () {
    late _FlakySnapshotStore snapshots;

    setUp(() async {
      await Hive.openBox<PracticeSession>('practice_sessions');
      await Hive.openBox(AppConstants.settingsBox);
      snapshots = _FlakySnapshotStore();
      StorageService.practiceCircleFeedSnapshots = snapshots;
    });

    tearDown(() => StorageService.practiceCircleFeedSnapshots = null);

    test('路上的快照刪除還沒寫完（鍵暫時不見）、之後失敗被還原：等它做完再刪掉並確認；清的期間不寫，期間送出的讀取之後也不寫', () async {
      final settings = StorageService.settingsBox;
      await snapshots.write(_feedSnapshot('user-a'));
      snapshots
        ..deleteGate = Completer<void>()
        ..failDeletes = 1;
      // A 還在路上的首頁讀取回來說開關關了（不看世代、直接清）：刪除停在寫檔那一步。
      final late = practiceCircleFeedSnapshotQuietly(snapshots.clear);
      await pumpEventQueue();
      expect(settings.keys,
          isNot(contains(HivePracticeCircleFeedSnapshotStore.storageKey)),
          reason: '鍵暫時不見：列舉 settings 的鍵看不到它');

      var done = false;
      final cleanup =
          StorageService.clearPracticeRoomState().then((_) => done = true);
      await pumpEventQueue();
      expect(done, isFalse, reason: '等那次刪除做完才確認');
      // 清的期間：決定要寫的不寫；這時送出的首頁讀取記下的世代，清完之後也對不上。
      final during = snapshots.generation;
      await snapshots.write(_feedSnapshot('user-b'));

      snapshots.deleteGate!.complete();
      snapshots.deleteGate = null;
      await late;
      await cleanup;
      expect(done, isTrue);
      expect(
        settings.containsKey(HivePracticeCircleFeedSnapshotStore.storageKey),
        isFalse,
        reason: '被還原的 A 那一份也刪掉了',
      );
      expect(
        settings.containsKey(
          HivePracticeCircleFeedSnapshotStore.pendingClearKey,
        ),
        isFalse,
      );
      expect(snapshots.clearPending, isFalse);
      expect(snapshots.generation, isNot(during));
    });

    test('快照刪不掉：丟錯（資料關卡顯示［再試一次］、不記新的主人），其他練習室資料照樣清；儲存恢復後再清一次就好', () async {
      final settings = StorageService.settingsBox;
      await snapshots.write(_feedSnapshot('user-a'));
      await settings.put(HivePracticePendingDrawStore.storageKey, '{}');
      snapshots.failDeletes = 1;

      await expectLater(
        StorageService.clearPracticeRoomState(),
        throwsStateError,
      );
      expect(
        settings.containsKey(HivePracticePendingDrawStore.storageKey),
        isFalse,
      );
      expect(
        settings.containsKey(HivePracticeCircleFeedSnapshotStore.storageKey),
        isTrue,
      );
      expect(snapshots.read(owner: 'user-a', now: DateTime.now()), isNull,
          reason: '確認之前讀不到');

      await StorageService.clearPracticeRoomState();
      expect(
        settings.containsKey(HivePracticeCircleFeedSnapshotStore.storageKey),
        isFalse,
      );
      expect(
        settings.containsKey(
          HivePracticeCircleFeedSnapshotStore.pendingClearKey,
        ),
        isFalse,
      );
    });
  });

  group('clearAll()（刪帳號）與首頁快照（#233 主審第 2 輪 P1）', () {
    late _FlakySnapshotStore snapshots;

    setUp(() async {
      await Hive.openBox<Conversation>(AppConstants.conversationsBox);
      await Hive.openBox<Partner>(AppConstants.partnersBox);
      await Hive.openBox<UserProfile>('user_profile');
      await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
      await Hive.openBox<PartnerDataQualityState>(
        'partner_data_quality_states',
      );
      await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
      await Hive.openBox<CoachChatResult>('coach_chat_results');
      await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
      await Hive.openBox<CoachingOutcomeEvent>(
        AppConstants.coachingOutcomeEventsBox,
      );
      await Hive.openBox<AnalysisHistoryEvent>(
        AppConstants.analysisHistoryEventsBox,
      );
      await Hive.openBox<PracticeSession>('practice_sessions');
      await Hive.openBox(AppConstants.settingsBox);
      await Hive.openBox(AppConstants.usageBox);
      snapshots = _FlakySnapshotStore();
      StorageService.practiceCircleFeedSnapshots = snapshots;
    });

    tearDown(() => StorageService.practiceCircleFeedSnapshots = null);

    test('快照那一列清不掉（手機空間滿了，寫不進待清除標記）：settings、usage 照樣整盒清掉，快照的兩個鍵都不在', () async {
      final settings = StorageService.settingsBox;
      await snapshots.write(_feedSnapshot('user-a'));
      await settings.put(HivePracticePendingDrawStore.storageKey, '{}');
      await settings.put('seen_onboarding', true);
      await StorageService.usageBox.put('monthly_count', 3);
      snapshots.failPuts = 1;
      // 這時候走快照那一列清：寫不進標記，清不掉。
      await expectLater(snapshots.clear(), throwsStateError);
      expect(
        settings.containsKey(HivePracticeCircleFeedSnapshotStore.storageKey),
        isTrue,
      );
      snapshots.failPuts = 1000;

      await StorageService.clearAll();

      expect(settings.isEmpty, isTrue);
      expect(StorageService.usageBox.isEmpty, isTrue);
      expect(
        settings.containsKey(HivePracticeCircleFeedSnapshotStore.storageKey),
        isFalse,
      );
      expect(
        settings.containsKey(
          HivePracticeCircleFeedSnapshotStore.pendingClearKey,
        ),
        isFalse,
      );
    });

    test('快照那一列卡住（排在前面的刪除一直沒做完）：不等它、照樣清完；清的期間不寫，之前送出的首頁讀取回來也不寫', () async {
      final settings = StorageService.settingsBox;
      await snapshots.write(_feedSnapshot('user-a'));
      snapshots.deleteGate = Completer<void>();
      // A 還在路上的首頁讀取回來說開關關了：刪除停在寫檔那一步，一直沒做完。
      final stuck = practiceCircleFeedSnapshotQuietly(snapshots.clear);
      await pumpEventQueue();
      final sentBefore = snapshots.generation;

      final deleting = StorageService.clearAll();
      await snapshots.write(_feedSnapshot('user-a'));
      await deleting.timeout(const Duration(seconds: 5));

      expect(settings.isEmpty, isTrue);
      expect(StorageService.usageBox.isEmpty, isTrue);
      expect(snapshots.generation, isNot(sentBefore));

      snapshots.deleteGate!.complete();
      snapshots.deleteGate = null;
      await stuck;
      await pumpEventQueue();
      expect(settings.isEmpty, isTrue);
    });
  });

  test('clearAll() purges practice sessions and draw draft', () async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    await Hive.openBox<Partner>(AppConstants.partnersBox);
    await Hive.openBox<UserProfile>('user_profile');
    await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
    await Hive.openBox<PartnerDataQualityState>(
      'partner_data_quality_states',
    );
    await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
    await Hive.openBox<CoachChatResult>('coach_chat_results');
    await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
    await Hive.openBox<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
    );
    await Hive.openBox<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
    );
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    await Hive.openBox(AppConstants.usageBox);

    await StorageService.practiceSessionsBox.put(
      'practice-1',
      PracticeSession(
        id: 'practice-1',
        createdAt: DateTime.utc(2026, 6, 28, 10),
        messages: const [PracticeMessage(role: 'user', text: 'hi')],
      ),
    );
    await StorageService.settingsBox.put(
      HivePracticeDrawDraftStore.storageKey,
      '{"sessionId":"draft-1"}',
    );

    await StorageService.clearAll();

    expect(StorageService.practiceSessionsBox.isEmpty, isTrue);
    expect(
      StorageService.settingsBox.get(HivePracticeDrawDraftStore.storageKey),
      isNull,
    );
  });

  test('F11 換用戶零殘留：unified 雙 scope＋legacy 兩箱 clearAll 全清', () async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    await Hive.openBox<Partner>(AppConstants.partnersBox);
    await Hive.openBox<UserProfile>('user_profile');
    await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
    await Hive.openBox<PartnerDataQualityState>(
      'partner_data_quality_states',
    );
    await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
    await Hive.openBox<CoachChatResult>('coach_chat_results');
    await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
    await Hive.openBox<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
    );
    await Hive.openBox<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
    );
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    await Hive.openBox(AppConstants.usageBox);

    // 模擬用戶 A 的完整教練足跡：unified conversation＋partner 雙 scope，
    // 加上 legacy-17／legacy-16 各一筆。
    await StorageService.unifiedCoachResultsBox.put(
      'ua-conv',
      UnifiedCoachResult(
        id: 'ua-conv',
        conversationId: 'c1',
        partnerId: 'p1',
        question: '她這句話是真的有興趣嗎？',
        mode: 'replyCraft',
        headline: '先接球',
        answer: '她是在丟觀察。',
        userState: '你可能急著解釋。',
        nextStep: '承認一半再反問。',
        boundaryReminder: '不要放大成考試。',
        needsReflection: false,
        generatedAt: DateTime.utc(2026, 7, 21, 12),
        provider: 'claude',
        modelUsed: 'claude-sonnet-5',
        scopeType: 'conversation',
        scopeId: 'c1',
      ),
    );
    await StorageService.unifiedCoachResultsBox.put(
      'ua-partner',
      UnifiedCoachResult(
        id: 'ua-partner',
        partnerId: 'p1',
        question: '接下來怎麼推進？',
        mode: 'partnerFollowUp',
        headline: '維持輕鬆節奏',
        answer: '她回覆變快。',
        userState: '你可能太急。',
        nextStep: '丟一個開放式問題。',
        boundaryReminder: '不要連發三則。',
        needsReflection: false,
        generatedAt: DateTime.utc(2026, 7, 21, 13),
        provider: 'claude',
        modelUsed: 'claude-sonnet-5',
        scopeType: 'partner',
        scopeId: 'p1',
      ),
    );
    await StorageService.coachChatResultsBox.put(
      'legacy-chat',
      CoachChatResult(
        id: 'legacy-chat',
        conversationId: 'c1',
        partnerId: 'p1',
        question: '她這句話是真的有興趣嗎？',
        mode: 'replyCraft',
        headline: '先接球',
        answer: '她是在丟觀察。',
        userState: '你可能急著解釋。',
        nextStep: '承認一半再反問。',
        boundaryReminder: '不要放大成考試。',
        needsReflection: false,
        generatedAt: DateTime.utc(2026, 7, 20, 12),
        provider: 'claude',
        modelUsed: 'claude-sonnet-4-20250514',
      ),
    );
    await StorageService.coachFollowUpResultsBox.put(
      'p1',
      CoachFollowUpResult(
        partnerId: 'p1',
        phase: 'warming',
        headline: '維持輕鬆節奏',
        observation: '她回覆變快。',
        task: '丟一個開放式問題。',
        boundaryReminder: '不要連發三則。',
        generatedAt: DateTime.utc(2026, 7, 19, 12),
        modelUsed: 'claude-sonnet-4-20250514',
      ),
    );
    expect(StorageService.unifiedCoachResultsBox.length, 2);
    expect(StorageService.coachChatResultsBox.isNotEmpty, isTrue);
    expect(StorageService.coachFollowUpResultsBox.isNotEmpty, isTrue);

    await StorageService.clearAll();

    // 換用戶（F11）：三箱教練紀錄全空＝新用戶零殘留。
    expect(StorageService.unifiedCoachResultsBox.isEmpty, isTrue);
    expect(StorageService.coachChatResultsBox.isEmpty, isTrue);
    expect(StorageService.coachFollowUpResultsBox.isEmpty, isTrue);
  });

  test('登出時只清任務卡「再調一下」的紀錄：草稿和其他設定都留著；一開始就換本機資料的世代（#128 規格 3.2、程式主審第 2 輪 P2-3）',
      () async {
    await Hive.openBox(AppConstants.settingsBox);
    final box = StorageService.settingsBox;
    const cardA = '${HiveGuideV3CardRefineStore.storageKeyPrefix}aaa';
    const cardB = '${HiveGuideV3CardRefineStore.storageKeyPrefix}bbb';
    const draft = '${HiveReplyRefineDraftStore.storageKeyPrefix}owner:digest';
    await box.put(cardA, '{"owner":"a"}');
    await box.put(cardB, '{"owner":"b"}');
    await box.put(draft, '{"draft":true}');
    await box.put('seen_onboarding', true);
    final before = StorageService.localDataEpoch;

    final clearing = StorageService.clearGuideV3CardRefineRecords();
    // 一開始、還沒 await 就換世代：之後舊工作的寫入核對得到。
    expect(StorageService.localDataEpoch, before + 1);
    await clearing;

    expect(box.containsKey(cardA), isFalse);
    expect(box.containsKey(cardB), isFalse);
    expect(box.get(draft), '{"draft":true}');
    expect(box.get('seen_onboarding'), isTrue);

    // 沒有紀錄也照樣換世代。
    await StorageService.clearGuideV3CardRefineRecords();
    expect(StorageService.localDataEpoch, before + 2);
  });

  test('刪帳號的 clearAll 一開始、還沒 await 就換本機資料和練習室資料的世代（程式主審第 2 輪 P2-3、#176）',
      () async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    await Hive.openBox<Partner>(AppConstants.partnersBox);
    await Hive.openBox<UserProfile>('user_profile');
    await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
    await Hive.openBox<PartnerDataQualityState>(
      'partner_data_quality_states',
    );
    await Hive.openBox<CoachFollowUpResult>('coach_follow_up_results');
    await Hive.openBox<CoachChatResult>('coach_chat_results');
    await Hive.openBox<UnifiedCoachResult>('unified_coach_results');
    await Hive.openBox<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
    );
    await Hive.openBox<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
    );
    await Hive.openBox<PracticeSession>('practice_sessions');
    await Hive.openBox(AppConstants.settingsBox);
    await Hive.openBox(AppConstants.usageBox);
    final before = StorageService.localDataEpoch;
    final practiceBefore = StorageService.practiceDataEpoch;

    final clearing = StorageService.clearAll();
    expect(StorageService.localDataEpoch, before + 1);
    // 刪帳號也清掉練習室：還在路上的舊聊天控制器之後不再讀寫。
    expect(StorageService.practiceDataEpoch, practiceBefore + 1);
    await clearing;
    expect(StorageService.settingsBox.isEmpty, isTrue);
  });
}
