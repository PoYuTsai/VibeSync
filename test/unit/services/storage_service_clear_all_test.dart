import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart'
    show AsyncValueX, ProviderContainer;
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart'
    show AuthChangeEvent, AuthState;
import 'package:vibesync/core/constants/app_constants.dart';
import 'package:vibesync/core/services/account_deletion_cleanup.dart';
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
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart'
    show practiceChatApiServiceProvider, practiceCollectionOwnerProvider;
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_moderation_provider.dart'
    show CircleMuteFeedback, practiceCircleModerationProvider;
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart'
    show kCircleHomeFeedQuery, practiceCircleFeedProvider;
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_guide_repository.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_draw_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_first_send_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_hint_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart'
    show PracticeChatApiService, PracticeInvokeResponse;
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/user_profile/domain/entities/partner_data_quality_state.dart';
import 'package:vibesync/features/user_profile/domain/entities/partner_style_override.dart';
import 'package:vibesync/features/user_profile/domain/entities/user_profile.dart';

import '../../helpers/captured_debug_print.dart';
import '../../helpers/controllable_hive_files.dart';
import '../../helpers/controllable_prefs.dart';

/// 真的 Hive 的首頁快照（快照自己的盒子），刪快照可以設成「寫檔失敗、原值還原」（#233 主審第 1 輪 P1）：真的刪掉
/// （鍵暫時不見），等 [deleteGate]，失敗就把原值寫回去再丟錯。寫入可以設成失敗、手機上不變（手機空間滿了；
/// #233 主審第 2 輪 P1）。
class _FlakySnapshotStore extends HivePracticeCircleFeedSnapshotStore {
  _FlakySnapshotStore()
      : super(() => StorageService.practiceCircleFeedSnapshotBox);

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
    final box = StorageService.practiceCircleFeedSnapshotBox;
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

PracticeCircleFeedSnapshot _feedSnapshot(String owner, {DateTime? savedAt}) =>
    PracticeCircleFeedSnapshot(
      owner: owner,
      savedAt: savedAt ?? DateTime.now(),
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

/// 真的檔案 IO 什麼時候做完不看 event loop 轉幾圈：等到 [condition] 成立，最多 5 秒；逾時不在這裡報錯，交給後面的
/// expect 報出來。
Future<void> _waitFor(bool Function() condition) async {
  final deadline = DateTime.now().add(const Duration(seconds: 5));
  while (!condition() && DateTime.now().isBefore(deadline)) {
    await Future<void>.delayed(const Duration(milliseconds: 1));
  }
}

/// 刪帳號（被強殺之後下次開 App 補做）的整套清理，其他步驟換成只記下有做（#236 主審第 1 輪建議 2）。
Future<List<String>> _replayAccountDeletion(SharedPreferences prefs) async {
  final steps = <String>[];
  await AccountDeletionCleanup.replayIfNeeded(
    purgeKeyboardContext: (_) async => steps.add('keyboard context'),
    clearLocalStorage: StorageService.clearAll,
    purgeKeyboardCredentials: () async => steps.add('keyboard credentials'),
    clearSession: () async => steps.add('session'),
    prefsProvider: () async => prefs,
  );
  return steps;
}

/// 假的 practice-chat（#254 主審第 1 輪建議的測試）：靜音一律回 408（認不得的 4xx：確認不了還沒寫入，算不知道成功了
/// 沒有），其他請求（首頁讀取）一律回 500。
class _MuteTimeoutServer {
  final List<Map<String, dynamic>> calls = [];

  int get muteCalls => calls
      .where(
          (c) => c['mode'] == 'practice_circle_report' && c['action'] == 'mute')
      .length;

  Future<PracticeInvokeResponse> invoke(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    calls.add(body);
    if (body['mode'] == 'practice_circle_report' && body['action'] == 'mute') {
      return const PracticeInvokeResponse(
        status: 408,
        data: {'error': 'request_timeout'},
      );
    }
    return const PracticeInvokeResponse(
      status: 500,
      data: {'error': 'internal_error'},
    );
  }
}

/// 練習室的共用狀態（首頁、靜音）：[owner] 登入，網路換成 [server]；首頁的手機快照照產品程式碼用
/// `StorageService.practiceCircleFeedSnapshots`。等登入者讀到才回來。
Future<ProviderContainer> _signedInContainer(
  _MuteTimeoutServer server, {
  String owner = 'user-a',
}) async {
  final container = ProviderContainer(overrides: [
    practiceCollectionOwnerProvider.overrideWith(
      (ref) => Stream<String?>.value(owner),
    ),
    practiceChatApiServiceProvider.overrideWithValue(
      PracticeChatApiService(invoker: server.invoke),
    ),
  ]);
  addTearDown(container.dispose);
  container.listen(practiceCircleModerationProvider, (_, __) {});
  await container.read(practiceCollectionOwnerProvider.future);
  await pumpEventQueue();
  expect(container.read(practiceCircleModerationProvider).owner, owner);
  return container;
}

/// 在「追蹤中」靜音米米（`pb_002`），收到 408。
Future<CircleMuteFeedback?> _muteMimi(
  ProviderContainer container, {
  String owner = 'user-a',
}) =>
    container.read(practiceCircleModerationProvider.notifier).setMuted(
          const CircleMuteTarget.author('pb_002'),
          muted: true,
          owner: owner,
        );

/// clearAll() 會清的 13 個盒子（快照自己那一盒另外開）。
Future<void> _openClearAllBoxes() async {
  await Hive.openBox<Conversation>(AppConstants.conversationsBox);
  await Hive.openBox<Partner>(AppConstants.partnersBox);
  await Hive.openBox<UserProfile>('user_profile');
  await Hive.openBox<PartnerStyleOverride>('partner_style_overrides');
  await Hive.openBox<PartnerDataQualityState>('partner_data_quality_states');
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
}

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
    await Hive.deleteBoxFromDisk(AppConstants.practiceCircleFeedSnapshotBox);
    // 共用的那一份快照存取（排隊、待確認）不帶到下一個測試。
    StorageService.practiceCircleFeedSnapshots = null;
    StorageService.practiceCircleFeedSnapshotPrefs =
        SharedPreferences.getInstance;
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
    await Hive.openBox(AppConstants.practiceCircleFeedSnapshotBox);
    final settings = StorageService.settingsBox;
    final snapshotBox = StorageService.practiceCircleFeedSnapshotBox;
    // 「她們的動態」首頁的手機快照與待清除的標記（快照自己的盒子）：由快照那一列刪並確認。
    await snapshotBox.put(
      HivePracticeCircleFeedSnapshotStore.storageKey,
      encodePracticeCircleFeedSnapshot(_feedSnapshot('user-a')),
    );
    await snapshotBox.put(
      HivePracticeCircleFeedSnapshotStore.pendingClearKey,
      true,
    );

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
      HivePracticePendingFirstSendStore.storageKey,
      HivePracticePendingHintStore.storageKey,
      '${HivePracticePendingHintStore.storageKey}:v2:c2Vzc2lvbg:1',
      // 提示的這一版格子（帳號＋場次＋回合，#173 第 3 輪）：已登入與未登入的都清。
      '${HivePracticePendingHintStore.storageKey}:v3:dXNlci1h:c2Vzc2lvbg:1',
      '${HivePracticePendingHintStore.storageKey}:v3:-:c2Vzc2lvbg:1',
      HivePracticePendingDebriefStore.storageKey,
      '${HivePracticePendingDebriefStore.storageKey}:v2:c2Vzc2lvbg:digest',
      HivePracticeAppliedHintStore.storageKey,
      '${HivePracticeAppliedHintStore.storageKey}:c2Vzc2lvbg',
      HivePracticeGuideStore.storageKey,
      // 首頁快照在 #233 存在 settings box 時的兩個鍵：搬到自己的盒子之後沒有人讀，萬一手機上有，跟著清掉。
      'practice_circle_feed_snapshot',
      'practice_circle_feed_snapshot_pending_clear',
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
    expect(snapshotBox.isEmpty, isTrue, reason: '快照與待清除標記都刪掉了');
    expect(StorageService.practiceCircleFeedSnapshots.clearPending, isFalse);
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
      await Hive.openBox(AppConstants.practiceCircleFeedSnapshotBox);
      snapshots = _FlakySnapshotStore();
      StorageService.practiceCircleFeedSnapshots = snapshots;
    });

    tearDown(() => StorageService.practiceCircleFeedSnapshots = null);

    test('路上的快照刪除還沒寫完（鍵暫時不見）、之後失敗被還原：等它做完再刪掉並確認；清的期間不寫，期間送出的讀取之後也不寫', () async {
      final snapshotBox = StorageService.practiceCircleFeedSnapshotBox;
      await snapshots.write(_feedSnapshot('user-a'));
      snapshots
        ..deleteGate = Completer<void>()
        ..failDeletes = 1;
      // A 還在路上的首頁讀取回來說開關關了（不看世代、直接清）：刪除停在寫檔那一步。
      final late = practiceCircleFeedSnapshotQuietly(snapshots.clear);
      await pumpEventQueue();
      expect(snapshotBox.keys,
          isNot(contains(HivePracticeCircleFeedSnapshotStore.storageKey)),
          reason: '鍵暫時不見：列舉盒子的鍵看不到它');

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
        snapshotBox.containsKey(HivePracticeCircleFeedSnapshotStore.storageKey),
        isFalse,
        reason: '被還原的 A 那一份也刪掉了',
      );
      expect(
        snapshotBox
            .containsKey(HivePracticeCircleFeedSnapshotStore.pendingClearKey),
        isFalse,
      );
      expect(snapshots.clearPending, isFalse);
      expect(snapshots.generation, isNot(during));
    });

    test('快照刪不掉：丟錯（資料關卡顯示［再試一次］、不記新的主人），其他練習室資料照樣清；儲存恢復後再清一次就好', () async {
      final settings = StorageService.settingsBox;
      final snapshotBox = StorageService.practiceCircleFeedSnapshotBox;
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
        snapshotBox.containsKey(HivePracticeCircleFeedSnapshotStore.storageKey),
        isTrue,
      );
      expect(snapshots.read(owner: 'user-a', now: DateTime.now()), isNull,
          reason: '確認之前讀不到');

      await StorageService.clearPracticeRoomState();
      expect(
        snapshotBox.containsKey(HivePracticeCircleFeedSnapshotStore.storageKey),
        isFalse,
      );
      expect(
        snapshotBox
            .containsKey(HivePracticeCircleFeedSnapshotStore.pendingClearKey),
        isFalse,
      );
    });
  });

  group('clearAll()（刪帳號）與首頁快照（#233 主審第 2 輪 P1；快照自己一盒，Bruce 2026-12-18 選定）', () {
    late _FlakySnapshotStore snapshots;

    setUp(() async {
      await _openClearAllBoxes();
      await Hive.openBox(AppConstants.practiceCircleFeedSnapshotBox);
      snapshots = _FlakySnapshotStore();
      StorageService.practiceCircleFeedSnapshots = snapshots;
    });

    test('快照那一列寫不進待清除標記（手機空間滿了）：settings、usage 照樣整盒清掉；快照的盒子最後照樣整盒清掉並確認',
        () async {
      final settings = StorageService.settingsBox;
      final snapshotBox = StorageService.practiceCircleFeedSnapshotBox;
      await snapshots.write(_feedSnapshot('user-a'));
      await settings.put(HivePracticePendingDrawStore.storageKey, '{}');
      await settings.put('seen_onboarding', true);
      await StorageService.usageBox.put('monthly_count', 3);
      snapshots.failPuts = 1;
      // 這時候走快照那一列清：寫不進標記，清不掉。
      await expectLater(snapshots.clear(), throwsStateError);
      expect(
        snapshotBox.containsKey(HivePracticeCircleFeedSnapshotStore.storageKey),
        isTrue,
      );
      snapshots.failPuts = 1000;

      await StorageService.clearAll();

      expect(settings.isEmpty, isTrue);
      expect(StorageService.usageBox.isEmpty, isTrue);
      expect(snapshotBox.isEmpty, isTrue, reason: '整盒清除不用多寫東西：標記寫不進去也清得掉');
      expect(snapshots.clearPending, isFalse);
    });
  });

  // #233 拆小之後主審的第 1、2 項與建議 4：用受控的檔案層，讓真的 Hive 停在截檔（整盒清除）或寫檔那一步，
  // 再照常做完、失敗或一直不結束。
  group('clearAll()（刪帳號）與首頁快照：真的 Hive 停在截檔、寫檔那一步（#233 拆小之後主審）', () {
    late HiveFileControl files;
    late HivePracticeCircleFeedSnapshotStore snapshots;

    /// 真的檔案 IO 什麼時候做完不看 event loop 轉幾圈：等到 [condition] 成立，最多 5 秒；逾時不在這裡報錯，交給
    /// 後面的 expect 報出來。
    Future<void> waitFor(bool Function() condition) async {
      final deadline = DateTime.now().add(const Duration(seconds: 5));
      while (!condition() && DateTime.now().isBefore(deadline)) {
        await Future<void>.delayed(const Duration(milliseconds: 1));
      }
    }

    /// 關掉快照的盒子、從檔案重開（不經過受控的檔案層）：看手機上真的留下什麼。
    Future<Box<dynamic>> reopenSnapshotBox() async {
      await StorageService.practiceCircleFeedSnapshotBox.close();
      return Hive.openBox(AppConstants.practiceCircleFeedSnapshotBox);
    }

    setUp(() async {
      await _openClearAllBoxes();
      files = HiveFileControl();
      await files.run(
        () => Hive.openBox(AppConstants.practiceCircleFeedSnapshotBox),
      );
      snapshots = HivePracticeCircleFeedSnapshotStore(
        () => StorageService.practiceCircleFeedSnapshotBox,
      );
      StorageService.practiceCircleFeedSnapshots = snapshots;
      await StorageService.settingsBox.put('seen_onboarding', true);
      await StorageService.usageBox.put('monthly_count', 3);
    });

    test(
        '快照的盒子從來沒存過（開關沒開過，檔案 0 位元組；開 App 時查過）：刪帳號不截檔、不再查檔案大小，截檔或查大小會卡住也不多等；接著登出、馬上換帳號，清除馬上做完，新帳號照常存（#234 主審第 1 輪 P1-2、第 2 輪開開關之前第 2 項）',
        () async {
      final box = StorageService.practiceCircleFeedSnapshotBox;
      expect(box.isEmpty, isTrue);
      // 開 App 時開好盒子就查一次（`StorageService.openPracticeCircleFeedSnapshotBox`）。
      await files.run(snapshots.checkEmptyFile);
      expect(files.lengths, 1);
      final truncate = files.holdNextTruncate();
      addTearDown(truncate.release);
      final length = files.holdNextLength();
      addTearDown(length.release);

      final elapsed = Stopwatch()..start();
      await files
          .run(StorageService.clearAll)
          .timeout(const Duration(seconds: 10));
      elapsed.stop();
      expect(elapsed.elapsed, lessThan(kPracticeCircleFeedSnapshotWipeWait),
          reason: '不用等那 3 秒');
      expect(truncate.isReached, isFalse);
      expect(files.truncates, 0, reason: '確定沒有東西可清：不截檔');
      expect(length.isReached, isFalse, reason: '刪帳號不再查檔案大小');
      expect(files.lengths, 1);
      expect(snapshots.clearPending, isFalse);
      expect(StorageService.settingsBox.isEmpty, isTrue);
      expect(StorageService.usageBox.isEmpty, isTrue);

      // 登出、馬上換帳號：練習室資料關卡的清除不用排在截檔後面等（關卡不會停在整理中）。
      await StorageService.clearPracticeRoomState()
          .timeout(const Duration(seconds: 1));
      expect(snapshots.clearPending, isFalse);
      await snapshots.write(_feedSnapshot('user-b'));
      expect(snapshots.read(owner: 'user-b', now: DateTime.now()), isNotNull);
      expect(files.truncates, 0);
    });

    test(
        '開 App 時查檔案大小慢（800 毫秒）、最後查到 0 位元組（#234 主審第 2 輪的建議）：之後刪帳號不等那 800 毫秒、不截檔，刪帳號後面的步驟（登出、換帳號的清除）也不延後',
        () async {
      final length = files.holdNextLength();
      final checking = files.run(snapshots.checkEmptyFile);
      await length.reached;
      await Future<void>.delayed(const Duration(milliseconds: 800));
      length.release();
      await checking;
      // 刪帳號時要是再查檔案大小，會一直停在這一步。
      final next = files.holdNextLength();
      addTearDown(next.release);

      final elapsed = Stopwatch()..start();
      await files
          .run(StorageService.clearAll)
          .timeout(const Duration(seconds: 10));
      final deletion = elapsed.elapsed;
      await StorageService.clearPracticeRoomState()
          .timeout(const Duration(seconds: 1));
      elapsed.stop();
      expect(next.isReached, isFalse, reason: '刪帳號不再查檔案大小');
      expect(files.lengths, 1);
      expect(files.truncates, 0);
      expect(deletion, lessThan(kPracticeCircleFeedSnapshotWipeWait),
          reason: '刪帳號沒有等查大小，也沒有等到 3 秒的上限');
      expect(elapsed.elapsed, lessThan(kPracticeCircleFeedSnapshotWipeWait),
          reason: '接著登出、換帳號的清除也不用排在後面等');
      expect(snapshots.clearPending, isFalse);
    });

    for (final marked in [true, false]) {
      test(
          '整盒清除已經開始、記憶體還沒清，這時才要求的單鍵清除（${marked ? '手機上有前一次刪除失敗留下的待清除標記' : '手機上還沒有標記'}）：排在整盒清除後面，沒有單鍵刪除的交易跨過去，之後寫檔失敗也還原不回來；當下的盒子與重開之後都沒有快照（第 1 項）',
          () async {
        final box = StorageService.practiceCircleFeedSnapshotBox;
        // 1. 手機上有 A 的快照（還可能有前一次刪除失敗留下的待清除標記）。
        await snapshots.write(_feedSnapshot('user-a'));
        if (marked) {
          await box.put(
            HivePracticeCircleFeedSnapshotStore.pendingClearKey,
            true,
          );
        }
        // 2. clearAll 跑到最後整盒清快照：Hive 開始截檔，記憶體還沒清。
        final truncate = files.holdNextTruncate();
        final deleting = StorageService.clearAll();
        await truncate.reached;
        expect(
          box.containsKey(HivePracticeCircleFeedSnapshotStore.storageKey),
          isTrue,
          reason: '記憶體還沒清',
        );
        final writesBefore = files.writes;
        // 3. A 之前送出的首頁讀取回來、說開關關了：要求清除（帳號清理只擋寫入，不擋清除）。
        final late = practiceCircleFeedSnapshotQuietly(snapshots.clear);
        await pumpEventQueue();
        // 4. 之後的寫檔都失敗（暫時的寫入錯誤）：要是有單鍵刪除的交易跨過整盒清除，Hive 會把 A 的快照還原回記憶體。
        files.failWrites = 1000;
        // 5. 整盒清除做完，clearAll 回來。
        truncate.release();
        await deleting;
        await late;
        await pumpEventQueue();

        expect(box.isEmpty, isTrue, reason: '當下的盒子：快照與標記都不在（沒有被 Hive 還原回記憶體）');
        expect(files.writes, writesBefore,
            reason: '單鍵清除排在整盒清除後面，那時已經沒有東西可刪：沒有寫檔，也就沒有交易可以還原');
        expect(snapshots.clearPending, isFalse);
        expect(snapshots.read(owner: 'user-a', now: DateTime.now()), isNull);
        expect(StorageService.settingsBox.isEmpty, isTrue);
        expect(StorageService.usageBox.isEmpty, isTrue);

        // 6. 重開之後也沒有。
        files.failWrites = 0;
        final reopened = await reopenSnapshotBox();
        expect(reopened.isEmpty, isTrue);
        expect(
          HivePracticeCircleFeedSnapshotStore(() => reopened)
              .read(owner: 'user-a', now: DateTime.now()),
          isNull,
        );
      });
    }

    for (final predecessor in ['首頁讀取存新的一份', '清除先記待清除標記']) {
      for (final outcome in ['照常寫完', '寫檔失敗', '一直不結束']) {
        test(
            '排在前面的「$predecessor」拿著 Hive 的寫入鎖、$outcome：settings、usage 照樣整盒清掉，刪帳號照樣往下做；快照確認清掉之前讀不到、不寫（第 2 項）',
            () async {
          final box = StorageService.practiceCircleFeedSnapshotBox;
          await snapshots.write(_feedSnapshot('user-a'));

          final write = files.holdNextWrite();
          // 一直不結束的那一種測完才放掉：不然 Hive 關不掉、刪不掉這個盒子。
          addTearDown(write.fail);
          final before = predecessor == '首頁讀取存新的一份'
              ? practiceCircleFeedSnapshotQuietly(
                  () => snapshots.write(
                    _feedSnapshot(
                      'user-a',
                      savedAt: DateTime.now().add(const Duration(minutes: 1)),
                    ),
                  ),
                )
              : practiceCircleFeedSnapshotQuietly(snapshots.clear);
          await write.reached;
          final sentBefore = snapshots.generation;

          final elapsed = Stopwatch()..start();
          var deleted = false;
          final deleting = StorageService.clearAll().then((_) {
            elapsed.stop();
            deleted = true;
          });
          // 等 clearAll 清完 usage（整盒清快照的前一步），整盒清快照排到拿著寫入鎖的那一個後面。
          await waitFor(() => StorageService.usageBox.isEmpty);
          await pumpEventQueue();
          expect(deleted, isFalse, reason: '整盒清快照在等拿著寫入鎖的那一個');
          expect(StorageService.settingsBox.isEmpty, isTrue);
          expect(snapshots.read(owner: 'user-a', now: DateTime.now()), isNull,
              reason: '清的期間讀不到');
          // 清的期間要寫的不寫。
          await snapshots.write(_feedSnapshot('user-b'));

          if (outcome == '照常寫完') write.release();
          if (outcome == '寫檔失敗') write.fail();
          await deleting.timeout(const Duration(seconds: 10));
          expect(StorageService.settingsBox.isEmpty, isTrue);
          expect(StorageService.usageBox.isEmpty, isTrue);
          expect(snapshots.generation, isNot(sentBefore),
              reason: '之前送出的首頁讀取回來也不寫');

          if (outcome == '一直不結束') {
            expect(elapsed.elapsed,
                greaterThanOrEqualTo(kPracticeCircleFeedSnapshotWipeWait),
                reason: '等滿 3 秒才往下做');
            expect(
              elapsed.elapsed,
              lessThan(
                kPracticeCircleFeedSnapshotWipeWait +
                    const Duration(seconds: 2),
              ),
              reason: '最多等 3 秒就往下做（加 2 秒容差：CI 機器慢）',
            );
            expect(snapshots.clearPending, isTrue);
            expect(snapshots.read(owner: 'user-a', now: DateTime.now()), isNull,
                reason: '確認清掉之前誰都讀不到');
            // 登出時練習室資料關卡再清一次：也排在後面等（關卡停在整理中，練習室這時不能用；快照照樣讀不到）。
            var gateCleared = false;
            final gateClearing = StorageService.clearPracticeRoomState()
                .then((_) => gateCleared = true);
            await Future<void>.delayed(const Duration(milliseconds: 200));
            expect(gateCleared, isFalse);
            // 卡住的那一個終於回來（失敗）：排著的整盒清除與關卡的清除接著做完。
            write.fail();
            await gateClearing.timeout(const Duration(seconds: 10));
          }
          await before;
          await waitFor(() => !snapshots.clearPending);
          expect(snapshots.clearPending, isFalse);
          expect(box.isEmpty, isTrue, reason: '當下的盒子：快照與標記都不在');

          final reopened = await reopenSnapshotBox();
          expect(reopened.isEmpty, isTrue, reason: '重開之後也沒有');
        });
      }
    }
  });

  group('首頁快照的盒子這一次開不了（#234 主審第 1 輪 P1-1，Bruce 2026-12-18 選定）', () {
    late ControllablePrefs prefs;

    setUp(() async {
      await _openClearAllBoxes();
      prefs = ControllablePrefs();
      StorageService.practiceCircleFeedSnapshotPrefs = () async => prefs;
      // 開、重試、刪掉重建都失敗：這一次開 App 不用快照。
      final files = HiveFileControl()..failOpens = 1000;
      await files.run(
        () => StorageService.openPracticeCircleFeedSnapshotBox(
          HiveAesCipher(Hive.generateSecureKey()),
        ),
      );
    });

    test('登出、換帳號：練習室的資料照樣清掉，不會因為快照的盒子開不了一直失敗，並在 SharedPreferences 記一筆「下次開得了先整盒清」（不記在 settings）；刪帳號照樣清掉其他資料，不用等那 3 秒，那一筆留著（#234 主審第 2 輪開開關之前第 3 項、#236 主審第 1 輪 P1）', () async {
      expect(
        StorageService.practiceCircleFeedSnapshots,
        isA<UnavailablePracticeCircleFeedSnapshotStore>(),
      );
      final settings = StorageService.settingsBox;
      await settings.put(HivePracticePendingDrawStore.storageKey, '{}');
      await settings.put('seen_onboarding', true);

      await StorageService.clearPracticeRoomState()
          .timeout(const Duration(seconds: 1));
      expect(
        settings.containsKey(HivePracticePendingDrawStore.storageKey),
        isFalse,
      );
      expect(settings.get('seen_onboarding'), isTrue);
      expect(prefs.getBool(kPracticeCircleFeedSnapshotClearOnOpenKey), isTrue,
          reason: '登出時清不到快照的盒子：記下來，下次開得了先整盒清');
      expect(settings.containsKey(kPracticeCircleFeedSnapshotClearOnOpenKey),
          isFalse,
          reason: '不記在 settings');

      await StorageService.usageBox.put('monthly_count', 3);
      final elapsed = Stopwatch()..start();
      await StorageService.clearAll().timeout(const Duration(seconds: 10));
      elapsed.stop();
      expect(elapsed.elapsed, lessThan(kPracticeCircleFeedSnapshotWipeWait));
      expect(settings.isEmpty, isTrue);
      expect(StorageService.usageBox.isEmpty, isTrue);
      expect(prefs.getBool(kPracticeCircleFeedSnapshotClearOnOpenKey), isTrue,
          reason: '刪帳號清 settings 不會清掉它');
      expect(prefs.writes[kPracticeCircleFeedSnapshotClearOnOpenKey], 1,
          reason: '記過了就不重寫');
      expect(StorageService.practiceCircleFeedSnapshots.clearPending, isFalse);
    });

    test('記那一筆時一直不回來（主審第 1 輪 P1 的第 1 條路：開關關著，首頁讀取要求清快照）：最多多等 1 秒、照樣算清掉；之後刪帳號、啟動補做的刪帳號清理照樣清掉 settings、usage 並做完（主審第 1 輪建議 2）', () async {
      prefs.hangingKeys.add(kPracticeCircleFeedSnapshotClearOnOpenKey);
      final settings = StorageService.settingsBox;
      await settings.put('seen_onboarding', true);
      await StorageService.usageBox.put('monthly_count', 3);
      final snapshots = StorageService.practiceCircleFeedSnapshots;

      // 開關關著：首頁讀取回來要求清快照（`practice_circle_providers.dart`），記那一筆時卡在寫進手機那一步。
      final elapsed = Stopwatch()..start();
      await snapshots.clear().timeout(const Duration(seconds: 5));
      elapsed.stop();
      expect(
        elapsed.elapsed,
        lessThan(
          kPracticeCircleFeedSnapshotClearOnOpenNoteWait +
              const Duration(seconds: 2),
        ),
        reason: '最多多等 1 秒（加 2 秒容差：CI 機器慢）',
      );
      expect(snapshots.clearPending, isFalse, reason: '記不進去也算清掉（同 main）');
      expect(prefs.writes[kPracticeCircleFeedSnapshotClearOnOpenKey], 1);

      // 刪帳號：settings 不用等那一筆，usage 照樣清。
      await StorageService.clearAll().timeout(const Duration(seconds: 5));
      expect(settings.isEmpty, isTrue);
      expect(StorageService.usageBox.isEmpty, isTrue);
      expect(snapshots.clearPending, isFalse);

      // 上一次刪帳號被強殺、這一次啟動補做：同一份 SharedPreferences，重放標記照樣拿得掉。
      await settings.put('seen_onboarding', true);
      await StorageService.usageBox.put('monthly_count', 3);
      prefs.values[AccountDeletionCleanup.markerKey] = 'user-a';
      final steps = await _replayAccountDeletion(prefs)
          .timeout(const Duration(seconds: 5));
      expect(steps, ['keyboard context', 'keyboard credentials', 'session']);
      expect(settings.isEmpty, isTrue);
      expect(StorageService.usageBox.isEmpty, isTrue);
      expect(prefs.containsKey(AccountDeletionCleanup.markerKey), isFalse);
    });

    test('記那一筆回 false（Android 寫不進去；#236 主審第 2 輪開開關之前第 2 項，Bruce 2026-12-19 選定）：記一行，照樣算清掉（同 main）；之後刪帳號照樣清掉 settings、usage 並做完', () async {
      const key = kPracticeCircleFeedSnapshotClearOnOpenKey;
      final logs = captureDebugPrint();
      prefs.rejectingKeys.add(key);
      final settings = StorageService.settingsBox;
      await settings.put('seen_onboarding', true);
      await StorageService.usageBox.put('monthly_count', 3);
      final snapshots = StorageService.practiceCircleFeedSnapshots;

      await StorageService.clearPracticeRoomState()
          .timeout(const Duration(seconds: 1));
      expect(snapshots.clearPending, isFalse, reason: '寫不進去也算清掉（同 main）');
      expect(prefs.writes[key], 1);
      expect(prefs.persisted.containsKey(key), isFalse, reason: '沒寫進手機');
      expect(
          logs.where((line) => line.contains('note not saved')), hasLength(1),
          reason: '回 false 記一行');

      await StorageService.clearAll().timeout(const Duration(seconds: 5));
      expect(settings.isEmpty, isTrue);
      expect(StorageService.usageBox.isEmpty, isTrue);
      expect(snapshots.clearPending, isFalse);
    });

    test('手機上那一筆不是 true（型別不對，例如存成字串）：登出時照樣記成 true，不會因為讀不懂而記不進去', () async {
      const key = kPracticeCircleFeedSnapshotClearOnOpenKey;
      prefs.values[key] = 'true';
      await StorageService.clearPracticeRoomState()
          .timeout(const Duration(seconds: 1));
      expect(prefs.persisted[key], isTrue);
      expect(StorageService.practiceCircleFeedSnapshots.clearPending, isFalse);
    });
  });

  group('首頁快照的盒子開得了：開盒時的查檔案大小與「下次開得了先整盒清」（#236 主審第 1 輪）', () {
    final cipher = HiveAesCipher(List<int>.generate(32, (i) => i));
    late ControllablePrefs prefs;

    setUp(() async {
      await _openClearAllBoxes();
      prefs = ControllablePrefs();
      StorageService.practiceCircleFeedSnapshotPrefs = () async => prefs;
      await StorageService.settingsBox.put('seen_onboarding', true);
      await StorageService.usageBox.put('monthly_count', 3);
    });

    for (final outcome in ['一下子就查到 0 位元組', '一直查不完']) {
      test('開好盒子、還在查檔案大小（$outcome）就登出、馬上換帳號、刪帳號（主審第 1 輪建議 1、P2 第 2 項）：登出、換帳號不等它；刪帳號清掉其他資料，最後清快照最多等到查的上限（1 秒），不發新的查詢', () async {
        final files = HiveFileControl();
        final length = files.holdNextLength();
        addTearDown(length.release);
        await files
            .run(() => StorageService.openPracticeCircleFeedSnapshotBox(cipher))
            .timeout(const Duration(seconds: 5));
        await length.reached;
        final found = outcome.startsWith('一下子');
        if (found) {
          unawaited(
            Future<void>.delayed(
              const Duration(milliseconds: 400),
              length.release,
            ),
          );
        }
        final snapshots = StorageService.practiceCircleFeedSnapshots;

        // 登出、馬上換帳號：練習室資料關卡各清一次。
        final switching = Stopwatch()..start();
        await StorageService.clearPracticeRoomState()
            .timeout(const Duration(seconds: 5));
        await StorageService.clearPracticeRoomState()
            .timeout(const Duration(seconds: 5));
        switching.stop();
        expect(switching.elapsed, lessThan(const Duration(milliseconds: 300)),
            reason: '不排在查檔案大小後面');
        expect(snapshots.clearPending, isFalse);

        final deleting = Stopwatch()..start();
        await files
            .run(StorageService.clearAll)
            .timeout(const Duration(seconds: 10));
        deleting.stop();
        expect(StorageService.settingsBox.isEmpty, isTrue);
        expect(StorageService.usageBox.isEmpty, isTrue);
        expect(snapshots.clearPending, isFalse);
        expect(files.lengths, 1, reason: '不發新的查詢');
        expect(
          deleting.elapsed,
          lessThan(
            kPracticeCircleFeedSnapshotFileCheckWait +
                const Duration(seconds: 2),
          ),
          reason: '最多等到查的上限（加 2 秒容差：CI 機器慢），不會等到 3 秒',
        );
        expect(files.truncates, found ? 0 : 1,
            reason: found ? '查到 0 位元組：不截檔' : '查不完：不確定是空的，照樣整盒清');
      });
    }

    test('上一次刪帳號被強殺（重放標記還在）、也留著「下次開得了先整盒清」那一筆；這一次開得了盒子，拿掉那一筆時一直不回來（主審第 1 輪 P1 的第 2 條路）：啟動補做的刪帳號清理照樣做完（主審第 1 輪建議 2）', () async {
      final before = await Hive.openBox(
        AppConstants.practiceCircleFeedSnapshotBox,
        encryptionCipher: cipher,
      );
      await before.put(
        kPracticeCircleFeedSnapshotKey,
        encodePracticeCircleFeedSnapshot(_feedSnapshot('user-a')),
      );
      await before.close();
      prefs.values
        ..[kPracticeCircleFeedSnapshotClearOnOpenKey] = true
        ..[AccountDeletionCleanup.markerKey] = 'user-a';
      prefs.hangingKeys.add(kPracticeCircleFeedSnapshotClearOnOpenKey);

      // 開 App：開好盒子，背景整盒清、拿掉那一筆（卡在寫進手機那一步）。
      await StorageService.openPracticeCircleFeedSnapshotBox(cipher)
          .timeout(const Duration(seconds: 5));
      final snapshots = StorageService.practiceCircleFeedSnapshots;
      await _waitFor(
        () => prefs.removes[kPracticeCircleFeedSnapshotClearOnOpenKey] == 1,
      );
      expect(prefs.removes[kPracticeCircleFeedSnapshotClearOnOpenKey], 1);

      // 啟動接著補做上一次沒做完的刪帳號清理。
      final elapsed = Stopwatch()..start();
      final steps = await _replayAccountDeletion(prefs)
          .timeout(const Duration(seconds: 5));
      elapsed.stop();
      expect(elapsed.elapsed, lessThan(kPracticeCircleFeedSnapshotWipeWait));
      expect(steps, ['keyboard context', 'keyboard credentials', 'session']);
      expect(StorageService.settingsBox.isEmpty, isTrue);
      expect(StorageService.usageBox.isEmpty, isTrue);
      expect(prefs.containsKey(AccountDeletionCleanup.markerKey), isFalse,
          reason: '清理做完才拿掉重放標記');
      expect(snapshots.clearPending, isFalse);
      expect(StorageService.practiceCircleFeedSnapshotBox.isEmpty, isTrue);
    });
  });

  group('要靜音卻不知道成功了沒有之後的首頁快照（#254 主審第 1 輪建議）', () {
    const key = kPracticeCircleFeedSnapshotClearOnOpenKey;
    final cipher = HiveAesCipher(List<int>.generate(32, (i) => i));

    setUp(_openClearAllBoxes);

    for (final outcome in ['一下子就查到 0 位元組', '一直查不完']) {
      test(
          '兩次開 App（P2，Eric 2026-12-21 接受為已知風險）：第一次快照的盒子開不了、為你推薦讀取失敗、在追蹤中靜音收到 408，記下「下次開得了先整盒清」；第二次開得了盒子、還在查檔案大小（$outcome）時登出又馬上換帳號：排在開盒那一次整盒清後面，最多等到查的上限（1 秒）就做完、不會卡住，整盒清完拿掉那一筆（#254 主審第 1 輪建議第 1 項）',
          () async {
        // 第一次開 App：快照的盒子開不了（開、重試、刪掉重建都失敗），這一次不用快照。
        final prefs = ControllablePrefs();
        StorageService.practiceCircleFeedSnapshotPrefs = () async => prefs;
        await (HiveFileControl()..failOpens = 1000).run(
          () => StorageService.openPracticeCircleFeedSnapshotBox(cipher),
        );
        expect(
          StorageService.practiceCircleFeedSnapshots,
          isA<UnavailablePracticeCircleFeedSnapshotStore>(),
        );
        final server = _MuteTimeoutServer();
        final container = await _signedInContainer(server);

        // 為你推薦讀取失敗：讀取失敗不清快照，到這裡還沒有那一筆。
        final home = practiceCircleFeedProvider(kCircleHomeFeedQuery);
        container.listen(home, (_, __) {});
        await _waitFor(() => container.read(home).hasError);
        expect(container.read(home).hasError, isTrue);
        await pumpEventQueue();
        expect(prefs.persisted.containsKey(key), isFalse);

        // 切到追蹤中靜音米米，收到 408（認不得的 4xx，不是明確拒絕）：不知道成功了沒有，照樣清快照；這一次清不到
        // 盒子，就記下次開得了先整盒清。
        expect(await _muteMimi(container), CircleMuteFeedback.failed);
        expect(server.muteCalls, 1);
        await _waitFor(() => prefs.persisted[key] == true);
        expect(prefs.persisted[key], isTrue);

        // 沒再成功讀過首頁就關掉 App。下一次開 App：盒子開得了，開好先查一次檔案大小（停在那一步）；有那一筆，
        // 接著整盒清，排在列裡等這次查完。
        container.dispose();
        final next = prefs.nextLaunch();
        StorageService.practiceCircleFeedSnapshotPrefs = () async => next;
        StorageService.practiceCircleFeedSnapshots = null;
        final files = HiveFileControl();
        final length = files.holdNextLength();
        addTearDown(length.release);
        await files
            .run(() => StorageService.openPracticeCircleFeedSnapshotBox(cipher))
            .timeout(const Duration(seconds: 5));
        await length.reached;
        final snapshots = StorageService.practiceCircleFeedSnapshots;
        expect(snapshots, isA<HivePracticeCircleFeedSnapshotStore>());

        // 這時登出、馬上換帳號：練習室資料關卡各清一次，排在整盒清後面。
        final elapsed = Stopwatch()..start();
        var settled = false;
        final switching = () async {
          await StorageService.clearPracticeRoomState();
          await StorageService.clearPracticeRoomState();
        }();
        unawaited(switching.then((_) => settled = true));
        await Future<void>.delayed(const Duration(milliseconds: 200));
        expect(settled, isFalse, reason: '有那一筆：整盒清在等查檔案大小，登出排在它後面（沒有那一筆時不等）');
        final found = outcome.startsWith('一下子');
        if (found) length.release();
        await switching.timeout(const Duration(seconds: 5));
        elapsed.stop();
        expect(
          elapsed.elapsed,
          lessThan(
            kPracticeCircleFeedSnapshotFileCheckWait +
                const Duration(seconds: 2),
          ),
          reason: '最多等到查的上限（加 2 秒容差：CI 機器慢），不會卡住',
        );
        if (!found) {
          expect(
            elapsed.elapsed,
            greaterThan(const Duration(milliseconds: 500)),
            reason: '查不完：等到查的上限才整盒清',
          );
        }
        expect(snapshots.clearPending, isFalse);
        expect(files.truncates, found ? 0 : 1,
            reason: found ? '查到 0 位元組：確定是空的，不截檔' : '查不完：不確定是空的，照樣整盒清');
        await _waitFor(() => !next.persisted.containsKey(key));
        expect(next.persisted.containsKey(key), isFalse, reason: '整盒清完拿掉那一筆');
        expect(StorageService.practiceCircleFeedSnapshotBox.isEmpty, isTrue);
      });
    }

    final cleanups = <String, Future<void> Function()>{
      '登出、換帳號的清理（clearPracticeRoomState）':
          StorageService.clearPracticeRoomState,
      '刪帳號的清理（clearAll）': StorageService.clearAll,
    };
    for (final MapEntry(key: cleanupName, value: cleanup) in cleanups.entries) {
      for (final cleanupFirst in [true, false]) {
        final order = cleanupFirst ? '清理先開始、等的期間靜音收到 408' : '先靜音收到 408、之後才清理';
        test(
            '永遠不放開的擋（要靜音卻不知道成功了沒有）跟$cleanupName重疊（$order）：清理照樣做完並確認；之後登出、登入 B、換回 A，資料關卡照樣放行；這次開 App 首頁快照一直讀不到、存不進去（#254 主審第 1 輪建議第 2 項）',
            () async {
          final prefs = ControllablePrefs();
          StorageService.practiceCircleFeedSnapshotPrefs = () async => prefs;
          final files = HiveFileControl();
          await files
              .run(() =>
                  StorageService.openPracticeCircleFeedSnapshotBox(cipher))
              .timeout(const Duration(seconds: 5));
          final snapshots = StorageService.practiceCircleFeedSnapshots;
          final box = StorageService.practiceCircleFeedSnapshotBox;
          await snapshots.write(_feedSnapshot('user-a'));
          expect(
              snapshots.read(owner: 'user-a', now: DateTime.now()), isNotNull);

          // 資料關卡：手機上的練習資料是 A 的，A 登入。
          await StorageService.settingsBox
              .put(HivePracticeDataOwnerStore.storageKey, 'user-a');
          String? signedIn = 'user-a';
          final auth = StreamController<AuthState>.broadcast();
          addTearDown(auth.close);
          final gate = await PracticeDataGate.start(
            authStateChanges: auth.stream,
            currentUserId: () => signedIn,
            ownerStore:
                HivePracticeDataOwnerStore(() => StorageService.settingsBox),
            clear: StorageService.clearPracticeRoomState,
          );
          addTearDown(gate.dispose);
          await _waitFor(() => gate.access.isReady);
          expect(gate.access.ownerId, 'user-a');

          final server = _MuteTimeoutServer();
          final container = await _signedInContainer(server);

          if (cleanupFirst) {
            // 清理停在快照那一列：前面排著一次卡在寫檔那一步的存（首頁讀取回來存的）。
            final held = files.holdNextWrite();
            addTearDown(held.release);
            final writing = snapshots.write(_feedSnapshot('user-a'));
            await held.reached;
            final before = snapshots.generation;
            var cleaned = false;
            final cleaning = cleanup();
            unawaited(cleaning.then((_) => cleaned = true));
            // 擋住寫入、要求清除（或整盒清）各加一次世代：清理已經排進快照那一列。
            await _waitFor(() => snapshots.generation >= before + 2);
            expect(snapshots.generation, greaterThanOrEqualTo(before + 2));
            expect(cleaned, isFalse, reason: '清理排在卡住的寫檔後面');

            expect(await _muteMimi(container), CircleMuteFeedback.failed);
            held.release();
            await writing;
            await cleaning.timeout(const Duration(seconds: 5));
          } else {
            expect(await _muteMimi(container), CircleMuteFeedback.failed);
            await cleanup().timeout(const Duration(seconds: 5));
          }
          expect(server.muteCalls, 1);
          expect(snapshots.clearPending, isFalse, reason: '清理做完並確認');
          expect(box.containsKey(kPracticeCircleFeedSnapshotKey), isFalse);
          expect(box.containsKey(kPracticeCircleFeedSnapshotPendingClearKey),
              isFalse);

          /// 這次開 App 首頁快照一直擋著：[owner] 讀到的首頁存不進去，手機上也沒有可以畫的。
          Future<void> expectStillHeld(String owner) async {
            await snapshots.write(_feedSnapshot(owner));
            await pumpEventQueue();
            expect(box.containsKey(kPracticeCircleFeedSnapshotKey), isFalse,
                reason: '$owner：存不進去');
            expect(snapshots.read(owner: owner, now: DateTime.now()), isNull,
                reason: '$owner：讀不到');
          }

          await expectStillHeld('user-a');

          // 登出、登入 B、換回 A：資料關卡每一次都清得完、放行。
          signedIn = null;
          auth.add(AuthState(AuthChangeEvent.signedOut, null));
          await _waitFor(
              () => gate.access.status == PracticeDataStatus.signedOut);
          expect(gate.access.status, PracticeDataStatus.signedOut);
          for (final owner in ['user-b', 'user-a']) {
            signedIn = owner;
            auth.add(AuthState(AuthChangeEvent.signedIn, null));
            await _waitFor(
                () => gate.access.isReady && gate.access.ownerId == owner);
            expect(gate.access.isReady, isTrue, reason: owner);
            expect(gate.access.ownerId, owner);
            await expectStillHeld(owner);
          }
          expect(snapshots.clearPending, isFalse);
        });
      }
    }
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
