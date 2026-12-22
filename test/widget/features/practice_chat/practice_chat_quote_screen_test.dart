// 生活圈私訊引用的聊天頁（規格 9.2 第 1、6 點，PR-9c）：從她的貼文按 ✈︎ 進來的資料卡、
// 引用列、引用卡、接回的那場聊不了時的小視窗、免費試玩用完的說明，以及只改這條路的
// AI 資料同意與 Game 教學卡時機（Bruce 選定）。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hive_ce/hive_ce.dart' show Box;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_game_intro_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_hint_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_chat_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_trial_used_up_sheet.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/domain/services/subscription_tier_helper.dart';
import 'package:vibesync/shared/widgets/ai_data_sharing_consent.dart';

import '../../../helpers/fake_practice_guide.dart';

class _SeededSubscriptionNotifier extends SubscriptionNotifier {
  _SeededSubscriptionNotifier(SubscriptionState seed) {
    state = seed;
  }

  /// 換方案（例如說明開著時升級成付費）。
  void become(String tier) =>
      state = SubscriptionState(tier: tier, monthlyLimit: 100, dailyLimit: 30);
}

class _UnusedPracticeSessionBox extends Fake implements Box<PracticeSession> {}

class _MemoryPracticeSessionRepository extends PracticeSessionRepository {
  _MemoryPracticeSessionRepository([Iterable<PracticeSession> seed = const []])
      : super(_UnusedPracticeSessionBox()) {
    for (final session in seed) {
      _sessions[session.id] = session;
    }
  }

  final Map<String, PracticeSession> _sessions = {};

  @override
  Future<void> save(PracticeSession session) async {
    _sessions[session.id] = session;
  }

  @override
  List<PracticeSession> recentSessions() {
    final sorted = _sessions.values.toList()
      ..sort((a, b) => b.createdAt.compareTo(a.createdAt));
    final seen = <String>{};
    final result = <PracticeSession>[];
    for (final s in sorted) {
      if (seen.add(PracticeSessionRepository.threadKeyOf(s))) result.add(s);
    }
    return result.take(PracticeSessionRepository.maxThreads).toList();
  }

  @override
  PracticeSession? getById(String id) => _sessions[id];
}

/// 記下每一次送出帶的引用；她每則都回。拆解請求停在半路（只看有沒有發出去）。
class _QuoteApi extends PracticeChatApiService {
  final sends = <({String text, String? quotedRef, bool quotedFresh})>[];

  /// 每一場她已經回了幾則（接回的那場要先填上）。
  final aiCount = <String, int>{};
  int debriefCalls = 0;
  final _debriefNever = Completer<PracticeDebrief>();

  /// 下一次送出失敗（她沒回）。
  bool failNextSend = false;

  /// 正式按提示：記下帶的引用，停在半路直到測試放行（測試可以換一個新的）。
  final hints = <({String? quotedRef, bool quotedFresh})>[];
  Completer<PracticeHintResult> hintGate = Completer<PracticeHintResult>();

  /// 正式按提示帶的 id（同一個 id 伺服器重播、不另扣）。
  final hintRequestIds = <String?>[];

  /// 預先產生的提示（新手模式她回了之後）：記下 id，伺服器收到就好。
  final prefetchRequestIds = <String>[];

  @override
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
    sends.add((
      text: turns.last.text,
      quotedRef: quotedMomentRef,
      quotedFresh: quotedMomentFresh,
    ));
    if (failNextSend) {
      failNextSend = false;
      throw StateError('offline');
    }
    final count = aiCount.update(sessionId, (n) => n + 1, ifAbsent: () => 1);
    return PracticeChatReply(
      reply: '你也有看到喔',
      aiTurnCount: count,
      sessionComplete: false,
      costDeducted: count == 1 ? 1 : 0,
    );
  }

  @override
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
  }) {
    hints.add((quotedRef: quotedMomentRef, quotedFresh: quotedMomentFresh));
    hintRequestIds.add(requestId);
    return hintGate.future;
  }

  @override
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
    prefetchRequestIds.add(requestId);
  }

  @override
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
  }) {
    debriefCalls++;
    return _debriefNever.future;
  }
}

/// 練習室資料關卡：已經放行、資料是 [ownerId] 的（#243：聊天頁接手引用時，跟按 ✈︎ 那一刻畫面上的動態是哪個帳號
/// 讀的比對）。
class _ReadyGate implements PracticeDataGateHandle {
  _ReadyGate(String ownerId)
      : access = PracticeDataAccess(
          status: PracticeDataStatus.ready,
          generation: 1,
          ownerId: ownerId,
        );

  @override
  final PracticeDataAccess access;

  @override
  Stream<PracticeDataAccess> get changes => const Stream.empty();

  @override
  String? currentUserId() => access.ownerId;

  @override
  Future<void> retry() async {}

  @override
  Future<void> waitUntilSettled() async {}
}

/// 同圖鑑頁：一直看著聊天的 controller，離開聊天也不收掉（帶引用的那則要自己丟）。
class _CollectionStandIn extends ConsumerWidget {
  const _CollectionStandIn();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(practiceChatControllerProvider);
    return const Scaffold(body: Text('collection'));
  }
}

const _girlId = 'practice_girl_010'; // R 卡 Lily
const _srGirlId = 'practice_girl_004'; // SR 卡 Mia：可以玩 Game

PracticeChatQuote _quoteOf(
  String profileId, {
  int slot = 0,
  String body = '騎車回家一路都是橘色的天空，今天的夕陽好美',
  String? owner,
}) =>
    PracticeChatQuote(
      postKey: 'g:$profileId:2026-12-07:$slot',
      profileId: profileId,
      body: body,
      postedAt: DateTime.now().subtract(const Duration(hours: 3)),
      owner: owner,
    );

/// 伺服器產生的提示（品質版本對得上，畫面才會顯示、才存得成可還原的）。
const _hintResult = PracticeHintResult(
  replies: [
    PracticeHintReply(
      type: PracticeHintReplyType.warmUp,
      label: '暖',
      text: '這是在哪裡拍的？好美',
      decision: PracticeHintDecision(
        phase: '建立互動',
        targetVariable: '投入感',
        move: '承接她的貼文並邀請她多說一點',
        rationale: '讓她有容易接的具體方向',
        inviteRoute: 'hold',
      ),
    ),
  ],
  coaching: '先接她的夕陽',
  costDeducted: 1,
  hintUsedCount: 1,
  qualitySchemaVersion: kPracticeHintQualitySchemaVersion,
);

PracticeSession _sessionWith({
  required String id,
  String profileId = _girlId,
  int aiReplyCount = 1,
  List<PracticeMessage> messages = const [
    PracticeMessage(role: 'user', text: '嗨，最近好嗎'),
    PracticeMessage(role: 'ai', text: '還不錯呀，你呢'),
  ],
  String? debriefSummary,
  String? practiceMode,
}) =>
    PracticeSession(
      id: id,
      createdAt: DateTime(2026, 12, 7, 12),
      aiReplyCount: aiReplyCount,
      messages: messages,
      profileId: profileId,
      debriefSummary: debriefSummary,
      practiceMode: practiceMode,
    );

/// 場次查詢的結果；[resetAt] 是今天的場次什麼時候恢復（預設還沒到）。
PracticeFreeTrialStatus _trial(int remaining, int today,
        {bool enforced = true, DateTime? resetAt}) =>
    (
      enforced: enforced,
      remaining: remaining,
      remainingToday: today,
      nextResetAt: resetAt ?? DateTime.now().add(const Duration(hours: 6)),
    );

const _cta = ValueKey('practice-start-chat-cta');
const _heroQuote = ValueKey('practice-hero-quote-context');
const _bar = ValueKey('practice-quote-bar');
const _preview = ValueKey('practice-quote-preview');
const _endedDialog = ValueKey('practice-quote-ended-dialog');
const _endedFresh = ValueKey('practice-quote-ended-fresh');
const _endedDebrief = ValueKey('practice-quote-ended-debrief');
const _usedUpSheet = ValueKey('practice-trial-used-up-sheet');
const _introSheet = ValueKey('practice-game-intro-sheet');

void main() {
  late _MemoryPracticeSessionRepository repo;
  late _QuoteApi api;
  late InMemoryPracticeGameIntroStore introStore;
  late PracticeChatController controller;
  late _SeededSubscriptionNotifier subscription;
  late GoRouter router;
  PracticeFreeTrialStatus? trialStatus;
  late int trialFetches;

  /// 有設時，查場次改等它（測等場次的時候發生的事）。
  Future<PracticeFreeTrialStatus?> Function()? trialFetch;

  setUp(() {
    SharedPreferences.setMockInitialValues({
      AiDataSharingConsent.practiceConsentKey: true,
    });
    repo = _MemoryPracticeSessionRepository();
    api = _QuoteApi();
    introStore = InMemoryPracticeGameIntroStore(seen: true);
    trialStatus = null;
    trialFetches = 0;
    trialFetch = null;
  });

  Future<void> pumpScreen(
    WidgetTester tester, {
    String profileId = _girlId,
    PracticeChatQuote? quote,
    PracticeChatQuote? secondQuote,
    String tier = SubscriptionTierHelper.free,
    bool underCollection = false,
    bool? Function()? circleDmQuote,
    PracticePendingHintStore? pendingHintStore,
    PracticeAppliedHintStore? appliedHintStore,
    PracticeDataGateHandle? dataGate,
  }) async {
    controller = PracticeChatController(
      api: api,
      repository: repo,
      circleDmQuote: circleDmQuote,
      pendingHintStore: pendingHintStore,
      appliedHintStore: appliedHintStore,
    );
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    router = GoRouter(
      routes: [
        GoRoute(
          path: '/',
          builder: (_, __) => underCollection
              ? const _CollectionStandIn()
              : PracticeChatScreen(startProfileId: profileId, quote: quote),
        ),
        GoRoute(
          path: '/chat-quote',
          builder: (_, __) =>
              PracticeChatScreen(startProfileId: profileId, quote: quote),
        ),
        // 同一位的另一則貼文按 ✈︎ 進來。
        GoRoute(
          path: '/chat-quote-2',
          builder: (_, __) =>
              PracticeChatScreen(startProfileId: profileId, quote: secondQuote),
        ),
        GoRoute(
          path: '/chat',
          builder: (_, __) => PracticeChatScreen(startProfileId: profileId),
        ),
        GoRoute(
          path: '/chat-plain',
          builder: (_, __) => const PracticeChatScreen(),
        ),
        GoRoute(
          path: '/paywall',
          builder: (_, state) => Scaffold(
            key: const ValueKey('fake-paywall'),
            body: Text('paywall:${state.extra}'),
          ),
        ),
      ],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          practiceChatControllerProvider.overrideWith((ref) => controller),
          if (dataGate != null) ...[
            practiceDataGateProvider.overrideWithValue(dataGate),
            // 這裡測的是引用，不是第一局：兩個帳號都聊過了。
            ...unlockedPracticeAccounts(dataGate, ['user-1', 'user-2']),
          ],
          // 右上「最近練習」列的是同一份場次。
          practiceSessionRepositoryProvider.overrideWithValue(repo),
          practiceGameIntroStoreProvider.overrideWithValue(introStore),
          subscriptionProvider.overrideWith(
            (ref) => subscription = _SeededSubscriptionNotifier(
              SubscriptionState(tier: tier, monthlyLimit: 100, dailyLimit: 30),
            ),
          ),
          // 同正式的：只有免費用戶查得到場次。
          practiceFreeTrialStatusProvider.overrideWith((ref) async {
            final isFree = ref.watch(
              subscriptionProvider.select((s) => s.isFreeUser),
            );
            if (!isFree) return null;
            trialFetches++;
            final slow = trialFetch;
            return slow != null ? await slow() : trialStatus;
          }),
        ],
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> tapStart(WidgetTester tester) async {
    await tester.tap(find.byKey(_cta));
    await tester.pumpAndSettle();
  }

  Future<void> send(WidgetTester tester, String text) async {
    await tester.enterText(find.byType(TextField), text);
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('practice-send-button')));
    await tester.pumpAndSettle();
  }

  /// 開右上「最近練習」，點那一場（列上寫的是他在那場說的第一句）。
  Future<void> pickFromHistory(WidgetTester tester, String firstLine) async {
    await tester.tap(find.byIcon(Icons.history));
    await tester.pumpAndSettle();
    await tester.tap(find.text(firstLine).last);
    await tester.pumpAndSettle();
  }

  Future<void> acceptConsent(WidgetTester tester) async {
    await tester.ensureVisible(find.byType(CheckboxListTile));
    await tester.tap(find.byType(CheckboxListTile));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('同意並繼續'));
    await tester.tap(find.text('同意並繼續'));
    await tester.pumpAndSettle();
  }

  group('資料卡：開新的一場', () {
    testWidgets('免費試玩在算場次：寫從動態來的、這場會用掉 1 場（今天還剩 N 場）', (tester) async {
      trialStatus = _trial(4, 2);
      final quote = _quoteOf(_girlId);
      await pumpScreen(tester, quote: quote);

      expect(find.byKey(_cta), findsOneWidget);
      expect(find.byKey(_heroQuote), findsOneWidget);
      expect(find.textContaining('你在動態看到她的貼文'), findsOneWidget);
      expect(find.textContaining('會用掉 1 場（今天還剩 2 場）'), findsOneWidget);
      // 沒跟她聊過：不說「她不記得上次」。
      expect(find.textContaining('這是新的一段練習'), findsNothing);
      // 引用列等進了對話框才掛；引用已經帶著。
      expect(find.byKey(_bar), findsNothing);
      expect(controller.currentState.pendingQuote, quote);
      expect(trialFetches, 1);
    });

    testWidgets('一般進來（不帶引用）：資料卡照舊，不查場次也不寫', (tester) async {
      trialStatus = _trial(4, 2);
      await pumpScreen(tester);

      expect(find.byKey(_cta), findsOneWidget);
      expect(find.byKey(_heroQuote), findsNothing);
      expect(find.textContaining('會用掉'), findsNothing);
      expect(trialFetches, 0);
    });

    testWidgets('今天還剩幾場取總數與今天兩者較小的', (tester) async {
      trialStatus = _trial(1, 3);
      await pumpScreen(tester, quote: _quoteOf(_girlId));

      expect(find.textContaining('會用掉 1 場（今天還剩 1 場）'), findsOneWidget);
    });

    testWidgets('查到的已經過了早上 8 點的恢復時間：今天剩幾場是舊的，只寫會用掉 1 場（#173 主審第 1 輪 P2）',
        (tester) async {
      trialStatus = _trial(
        4,
        1,
        resetAt: DateTime.now().subtract(const Duration(minutes: 1)),
      );
      await pumpScreen(tester, quote: _quoteOf(_girlId));

      expect(find.textContaining('會用掉 1 場'), findsOneWidget);
      expect(find.textContaining('今天還剩'), findsNothing);
    });

    testWidgets('付費、或免費試玩沒在算場次：不寫場次', (tester) async {
      trialStatus = _trial(6, 3, enforced: false);
      await pumpScreen(tester, quote: _quoteOf(_girlId));

      expect(find.textContaining('你在動態看到她的貼文'), findsOneWidget);
      expect(find.textContaining('會用掉'), findsNothing);
    });

    testWidgets('付費用戶：不寫場次', (tester) async {
      trialStatus = _trial(4, 2);
      await pumpScreen(
        tester,
        quote: _quoteOf(_girlId),
        tier: SubscriptionTierHelper.starter,
      );

      expect(find.textContaining('你在動態看到她的貼文'), findsOneWidget);
      expect(find.textContaining('會用掉'), findsNothing);
    });

    testWidgets('上一段聊完的免費用戶：開新的一段，資料卡說她不記得上次', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'done-1', debriefSummary: '整體不錯'),
      ]);
      await pumpScreen(tester, quote: _quoteOf(_girlId));

      expect(controller.currentState.sessionId, isNot('done-1'));
      expect(controller.currentState.messages, isEmpty);
      expect(find.byKey(_cta), findsOneWidget);
      expect(
        find.textContaining('這是新的一段練習，她不記得上次'),
        findsOneWidget,
      );
    });

    testWidgets('上一段聊完的付費用戶：接著上一段，直接進對話框、引用列掛在輸入框上方', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'done-1', debriefSummary: '整體不錯'),
      ]);
      await pumpScreen(
        tester,
        quote: _quoteOf(_girlId),
        tier: SubscriptionTierHelper.starter,
      );

      expect(find.byKey(_cta), findsNothing);
      expect(find.byKey(_heroQuote), findsNothing);
      expect(find.textContaining('還不錯呀，你呢'), findsOneWidget);
      expect(find.byKey(_bar), findsOneWidget);
      expect(controller.currentState.roundIndex, 2);
    });
  });

  group('進來之前私訊引用關了（#173 主審第 1 輪 P2）', () {
    testWidgets('帶著貼文進來、但最新的讀取說關了：照一般進來，不帶引用，按開始也不先問同意', (tester) async {
      SharedPreferences.setMockInitialValues({});
      await pumpScreen(
        tester,
        quote: _quoteOf(_girlId),
        circleDmQuote: () => false,
      );

      expect(controller.currentState.pendingQuote, isNull);
      expect(find.byKey(_cta), findsOneWidget);
      expect(find.byKey(_heroQuote), findsNothing);
      await tapStart(tester);
      expect(find.text('資料使用說明'), findsNothing);
      expect(find.byType(TextField), findsOneWidget);
      expect(find.byKey(_bar), findsNothing);
    });
  });

  group('按 ✈︎ 之後、接手之前換了帳號（#243）', () {
    testWidgets('那則是上一個帳號的動態上的（練習室資料現在是 user-2 的）：照一般進來，不帶那則；送出不帶引用',
        (tester) async {
      await pumpScreen(
        tester,
        quote: _quoteOf(_girlId, owner: 'user-1'),
        dataGate: _ReadyGate('user-2'),
      );

      expect(controller.currentState.pendingQuote, isNull);
      expect(find.byKey(_cta), findsOneWidget);
      expect(find.byKey(_heroQuote), findsNothing);
      expect(find.textContaining('你在動態看到她的貼文'), findsNothing);
      await tapStart(tester);
      expect(find.byKey(_bar), findsNothing);
      await send(tester, '嗨');
      expect(api.sends.single.quotedRef, isNull);
      expect(api.sends.single.quotedFresh, isFalse);
    });

    testWidgets('那則是上一個帳號的：同意的時機也照一般進來（按開始不先問）', (tester) async {
      SharedPreferences.setMockInitialValues({});
      await pumpScreen(
        tester,
        quote: _quoteOf(_girlId, owner: 'user-1'),
        dataGate: _ReadyGate('user-2'),
      );

      await tapStart(tester);
      expect(find.text('資料使用說明'), findsNothing);
      expect(find.byType(TextField), findsOneWidget);
    });

    testWidgets('對照：練習室資料是同一個帳號的（user-1）：接手那則，送出帶著引用', (tester) async {
      final quote = _quoteOf(_girlId, owner: 'user-1');
      await pumpScreen(tester, quote: quote, dataGate: _ReadyGate('user-1'));

      expect(controller.currentState.pendingQuote, quote);
      expect(find.byKey(_heroQuote), findsOneWidget);
      await tapStart(tester);
      expect(find.byKey(_bar), findsOneWidget);
      await send(tester, '這是在哪裡拍的');
      expect(api.sends.single.quotedRef, quote.postKey);
    });
  });

  group('AI 資料同意時機（只改從動態私訊進來的）', () {
    testWidgets('從動態私訊進來：按「開始和她聊」先問；不同意留在資料卡', (tester) async {
      SharedPreferences.setMockInitialValues({});
      await pumpScreen(tester, quote: _quoteOf(_girlId));

      await tapStart(tester);
      expect(find.text('資料使用說明'), findsOneWidget);
      await tester.tap(find.text('暫不同意'));
      await tester.pumpAndSettle();
      expect(find.byKey(_cta), findsOneWidget);
      expect(find.byType(TextField), findsNothing);

      await tapStart(tester);
      await acceptConsent(tester);
      expect(find.byType(TextField), findsOneWidget);
      expect(find.byKey(_bar), findsOneWidget);

      // 已經同意：送出時不再問。
      await send(tester, '這是在哪裡拍的');
      expect(find.text('資料使用說明'), findsNothing);
      expect(api.sends, hasLength(1));
    });

    testWidgets('一般進來（不帶引用）：按「開始和她聊」不問，送出時才問（照舊）', (tester) async {
      SharedPreferences.setMockInitialValues({});
      await pumpScreen(tester);

      await tapStart(tester);
      expect(find.text('資料使用說明'), findsNothing);
      expect(find.byType(TextField), findsOneWidget);
      expect(find.byKey(_bar), findsNothing);

      await tester.enterText(find.byType(TextField), '嗨');
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('practice-send-button')));
      await tester.pumpAndSettle();
      expect(find.text('資料使用說明'), findsOneWidget);
      expect(api.sends, isEmpty);
    });
  });

  group('引用列與引用卡', () {
    testWidgets('引用列：點開看整則貼文；✕ 取消後送出不帶引用', (tester) async {
      final quote = _quoteOf(_girlId);
      await pumpScreen(tester, quote: quote);
      await tapStart(tester);

      expect(find.byKey(_bar), findsOneWidget);
      expect(find.textContaining('回覆Lily的貼文'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('practice-quote-bar-open')));
      await tester.pumpAndSettle();
      expect(find.byKey(_preview), findsOneWidget);
      expect(
        find.descendant(
          of: find.byKey(_preview),
          matching: find.text(quote.body),
        ),
        findsOneWidget,
      );
      await tester.tapAt(const Offset(195, 40));
      await tester.pumpAndSettle();
      expect(find.byKey(_preview), findsNothing);

      await tester.tap(find.byKey(const ValueKey('practice-quote-bar-cancel')));
      await tester.pumpAndSettle();
      expect(find.byKey(_bar), findsNothing);
      expect(controller.currentState.pendingQuote, isNull);

      await send(tester, '嗨');
      expect(api.sends.single.quotedRef, isNull);
      expect(api.sends.single.quotedFresh, isFalse);
      expect(find.byKey(const ValueKey('practice-quote-card-0')), findsNothing);
    });

    testWidgets('提示產生中：引用列的 ✕ 不能按（那一發的引用已經定了），提示回來才能取消', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'open-1', practiceMode: 'beginner'),
      ]);
      final quote = _quoteOf(_girlId);
      await pumpScreen(tester, quote: quote);
      expect(controller.currentState.sessionId, 'open-1');
      expect(find.byKey(_bar), findsOneWidget);
      IconButton cancel() => tester.widget<IconButton>(
            find.byKey(const ValueKey('practice-quote-bar-cancel')),
          );
      expect(cancel().onPressed, isNotNull);

      final hintButton = find.byKey(const ValueKey('practice-hint-button'));
      await tester.ensureVisible(hintButton);
      await tester.tap(hintButton);
      await tester.pump();
      expect(controller.currentState.isHintLoading, isTrue);
      // 引用列還掛著：這一發提示帶回貼文的那則（fresh）。
      expect(api.hints.single, (quotedRef: quote.postKey, quotedFresh: true));
      expect(cancel().onPressed, isNull);

      api.hintGate.complete(
        const PracticeHintResult(
          replies: [
            PracticeHintReply(
              type: PracticeHintReplyType.warmUp,
              label: '暖',
              text: '這是在哪裡拍的？好美',
            ),
          ],
          coaching: '先接她的夕陽',
          costDeducted: 1,
          hintUsedCount: 1,
        ),
      );
      await tester.pumpAndSettle();
      expect(controller.currentState.isHintLoading, isFalse);
      expect(cancel().onPressed, isNotNull);
      await tester.tap(find.byKey(const ValueKey('practice-quote-bar-cancel')));
      await tester.pumpAndSettle();
      expect(find.byKey(_bar), findsNothing);
      expect(controller.currentState.pendingQuote, isNull);
    });

    testWidgets('送出第一則帶著那則貼文；那則上方出引用卡，下一則只帶回過的那則', (tester) async {
      final quote = _quoteOf(_girlId);
      await pumpScreen(tester, quote: quote);
      await tapStart(tester);

      await send(tester, '這是在哪裡拍的');
      expect(api.sends.single.quotedRef, quote.postKey);
      expect(api.sends.single.quotedFresh, isTrue);
      expect(find.byKey(_bar), findsNothing);
      expect(
          find.byKey(const ValueKey('practice-quote-card-0')), findsOneWidget);
      expect(find.text('你回覆了Lily的貼文'), findsOneWidget);

      await send(tester, '下次帶我去');
      expect(api.sends[1].quotedRef, quote.postKey);
      expect(api.sends[1].quotedFresh, isFalse);
      expect(find.byKey(const ValueKey('practice-quote-card-2')), findsNothing);
      expect(find.byKey(const ValueKey('practice-quote-card')), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('practice-quote-card')));
      await tester.pumpAndSettle();
      expect(find.byKey(_preview), findsOneWidget);
    });

    testWidgets('接回還能聊的那場：直接進對話框，引用列掛在下一則', (tester) async {
      repo = _MemoryPracticeSessionRepository([_sessionWith(id: 'open-1')]);
      api.aiCount['open-1'] = 1;
      final quote = _quoteOf(_girlId);
      await pumpScreen(tester, quote: quote);

      expect(controller.currentState.sessionId, 'open-1');
      expect(find.byKey(_cta), findsNothing);
      expect(find.byKey(_endedDialog), findsNothing);
      expect(find.textContaining('還不錯呀，你呢'), findsOneWidget);
      expect(find.byKey(_bar), findsOneWidget);

      await send(tester, '妳拍的夕陽好美');
      expect(api.sends.single.quotedRef, quote.postKey);
      expect(api.sends.single.quotedFresh, isTrue);
      expect(
          find.byKey(const ValueKey('practice-quote-card-2')), findsOneWidget);
    });
  });

  group('右上「最近練習」是一般入口（#173 主審第 1 輪 P2）', () {
    testWidgets('從貼文接回、還沒送出就在最近練習點回同一場：引用列收掉，下一則不帶引用', (tester) async {
      repo = _MemoryPracticeSessionRepository([_sessionWith(id: 'open-1')]);
      api.aiCount['open-1'] = 1;
      await pumpScreen(tester, quote: _quoteOf(_girlId));
      expect(find.byKey(_bar), findsOneWidget);

      await pickFromHistory(tester, '嗨，最近好嗎');

      expect(controller.currentState.sessionId, 'open-1');
      expect(find.byKey(_bar), findsNothing);
      await send(tester, '在忙嗎');
      expect(api.sends.single.quotedRef, isNull);
      expect(api.sends.single.quotedFresh, isFalse);
    });

    testWidgets('從貼文進來、在最近練習換到別場：之後照一般進來的時機（新的一場按開始不先問同意）', (tester) async {
      SharedPreferences.setMockInitialValues({});
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(
          id: 'other-1',
          profileId: _srGirlId,
          messages: const [
            PracticeMessage(role: 'user', text: '上次說到哪了'),
            PracticeMessage(role: 'ai', text: '說到你的貓'),
          ],
        ),
      ]);
      api.aiCount['other-1'] = 1;
      await pumpScreen(tester, quote: _quoteOf(_girlId));
      expect(find.byKey(_heroQuote), findsOneWidget);

      await pickFromHistory(tester, '上次說到哪了');
      expect(controller.currentState.sessionId, 'other-1');
      expect(controller.currentState.pendingQuote, isNull);

      // 之後在這一頁開了新的一場（例如拆解後的「重新開始」）：按開始不先問，送出時才問。
      controller.startFreshSessionWithProfile(_girlId);
      await tester.pumpAndSettle();
      await tapStart(tester);
      expect(find.text('資料使用說明'), findsNothing);
      expect(find.byType(TextField), findsOneWidget);
    });
  });

  group('接回的那場聊不了：小視窗', () {
    testWidgets('聊滿 20 回合：說原因、開新的一場（用掉 1 場）、可以先看拆解', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'full-1', aiReplyCount: kMaxPracticeAiReplies),
      ]);
      trialStatus = _trial(4, 2);
      await pumpScreen(tester, quote: _quoteOf(_girlId));

      expect(find.byKey(_endedDialog), findsOneWidget);
      expect(find.text('要回她這則貼文嗎？'), findsOneWidget);
      expect(
        find.text('上一場已經聊滿 20 回合。要回這則得開新的一場，她不會記得上一場。'),
        findsOneWidget,
      );
      expect(find.text('開新的一場回這則（用掉 1 場）'), findsOneWidget);
      expect(find.byKey(_endedDebrief), findsOneWidget);
    });

    testWidgets('開新的一場：資料卡說新的一段、會用掉 1 場，引用帶過去', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'full-1', aiReplyCount: kMaxPracticeAiReplies),
      ]);
      trialStatus = _trial(4, 2);
      final quote = _quoteOf(_girlId);
      await pumpScreen(tester, quote: quote);

      await tester.tap(find.byKey(_endedFresh));
      await tester.pumpAndSettle();

      expect(find.byKey(_endedDialog), findsNothing);
      expect(controller.currentState.sessionId, isNot('full-1'));
      expect(controller.currentState.messages, isEmpty);
      expect(controller.currentState.pendingQuote, quote);
      expect(find.byKey(_cta), findsOneWidget);
      expect(
        find.textContaining('這是新的一段練習，她不記得上次'),
        findsOneWidget,
      );
      expect(find.textContaining('會用掉 1 場（今天還剩 2 場）'), findsOneWidget);
    });

    testWidgets('她封鎖了、付費用戶：說被封鎖，開新的一場扣 1 則', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(
          id: 'blocked-1',
          messages: const [
            PracticeMessage(role: 'user', text: '在嗎'),
            PracticeMessage(role: 'ai', text: kPracticeBlockedReplyText),
          ],
        ),
      ]);
      await pumpScreen(
        tester,
        quote: _quoteOf(_girlId),
        tier: SubscriptionTierHelper.starter,
      );

      expect(
        find.textContaining('上一場她已經封鎖你了。'),
        findsOneWidget,
      );
      expect(find.text('開新的一場回這則（扣 1 則）'), findsOneWidget);
    });

    testWidgets('免費但查不到場次：不寫要花什麼；試玩沒在算場次：扣 1 則', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'full-1', aiReplyCount: kMaxPracticeAiReplies),
      ]);
      await pumpScreen(tester, quote: _quoteOf(_girlId));
      expect(find.text('開新的一場回這則'), findsOneWidget);
    });

    testWidgets('免費試玩沒在算場次：開新的一場扣 1 則', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'full-1', aiReplyCount: kMaxPracticeAiReplies),
      ]);
      trialStatus = _trial(6, 3, enforced: false);
      await pumpScreen(tester, quote: _quoteOf(_girlId));
      expect(find.text('開新的一場回這則（扣 1 則）'), findsOneWidget);
    });

    testWidgets('沒得拆解（她一則都還沒回就封鎖）：不給「先看上一場的拆解」', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(
          id: 'blocked-0',
          aiReplyCount: 0,
          messages: const [
            PracticeMessage(role: 'user', text: '在嗎'),
            PracticeMessage(role: 'ai', text: kPracticeBlockedReplyText),
          ],
        ),
      ]);
      await pumpScreen(tester, quote: _quoteOf(_girlId));

      expect(find.byKey(_endedDialog), findsOneWidget);
      expect(find.byKey(_endedDebrief), findsNothing);
    });

    testWidgets('先看上一場的拆解：發出拆解請求，留在上一場', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'full-1', aiReplyCount: kMaxPracticeAiReplies),
      ]);
      await pumpScreen(tester, quote: _quoteOf(_girlId));

      await tester.tap(find.byKey(_endedDebrief));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.byKey(_endedDialog), findsNothing);
      expect(api.debriefCalls, 1);
      expect(controller.currentState.sessionId, 'full-1');
    });

    testWidgets('點外面關掉：留在上一場，引用先停著（輸入鎖住，不顯示引用列）', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'full-1', aiReplyCount: kMaxPracticeAiReplies),
      ]);
      final quote = _quoteOf(_girlId);
      await pumpScreen(tester, quote: quote);

      await tester.tapAt(const Offset(12, 12));
      await tester.pumpAndSettle();

      expect(find.byKey(_endedDialog), findsNothing);
      expect(controller.currentState.sessionId, 'full-1');
      expect(controller.currentState.pendingQuote, quote);
      expect(find.byKey(_bar), findsNothing);
      expect(find.text('這場練習已聊滿 20 回合'), findsOneWidget);
    });

    testWidgets('等場次的時候換到別場（例如從最近練習接回）：不跳小視窗', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'full-1', aiReplyCount: kMaxPracticeAiReplies),
        _sessionWith(id: 'other-1', profileId: _srGirlId),
      ]);
      final gate = Completer<PracticeFreeTrialStatus?>();
      trialFetch = () => gate.future;
      await pumpScreen(tester, quote: _quoteOf(_girlId));
      expect(find.byKey(_endedDialog), findsNothing);

      controller.resumeSession(repo.getById('other-1')!);
      await tester.pump();
      gate.complete(_trial(4, 2));
      await tester.pumpAndSettle();

      expect(find.byKey(_endedDialog), findsNothing);
      expect(controller.currentState.sessionId, 'other-1');
    });

    testWidgets('等場次的時候他開了別的頁（例如付費頁）：不在那一頁上面跳小視窗', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'full-1', aiReplyCount: kMaxPracticeAiReplies),
      ]);
      final gate = Completer<PracticeFreeTrialStatus?>();
      trialFetch = () => gate.future;
      await pumpScreen(tester, quote: _quoteOf(_girlId));

      unawaited(router.push('/paywall', extra: 'x'));
      await tester.pumpAndSettle();
      gate.complete(_trial(4, 2));
      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('fake-paywall')), findsOneWidget);
      expect(find.byKey(_endedDialog), findsNothing);
      expect(controller.currentState.sessionId, 'full-1');
    });

    testWidgets('等場次的時候在最近練習點回同一場：算一般進來，不跳小視窗、引用也丟了', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'full-1', aiReplyCount: kMaxPracticeAiReplies),
      ]);
      final gate = Completer<PracticeFreeTrialStatus?>();
      trialFetch = () => gate.future;
      await pumpScreen(tester, quote: _quoteOf(_girlId));

      await pickFromHistory(tester, '嗨，最近好嗎');
      gate.complete(_trial(4, 2));
      await tester.pumpAndSettle();

      expect(find.byKey(_endedDialog), findsNothing);
      expect(controller.currentState.sessionId, 'full-1');
      expect(controller.currentState.pendingQuote, isNull);
    });

    group('選了開新的一場、第二次等場次的時候（#173 主審第 1 輪 P2）', () {
      late Completer<PracticeFreeTrialStatus?> gate;

      /// 接回聊滿的那場、按「開新的一場回這則」；這一次查場次停在 [gate]。
      Future<void> tapFreshAndWait(WidgetTester tester) async {
        repo = _MemoryPracticeSessionRepository([
          _sessionWith(id: 'full-1', aiReplyCount: kMaxPracticeAiReplies),
        ]);
        trialStatus = _trial(0, 0);
        await pumpScreen(tester, quote: _quoteOf(_girlId));
        expect(find.byKey(_endedDialog), findsOneWidget);
        gate = Completer<PracticeFreeTrialStatus?>();
        trialFetch = () => gate.future;
        await tester.tap(find.byKey(_endedFresh));
        await tester.pumpAndSettle();
      }

      testWidgets('什麼都沒換：照常開新的一場', (tester) async {
        await tapFreshAndWait(tester);
        expect(controller.currentState.sessionId, 'full-1');

        gate.complete(_trial(4, 2));
        await tester.pumpAndSettle();
        expect(controller.currentState.sessionId, isNot('full-1'));
        expect(controller.currentState.pendingQuote, isNotNull);
      });

      testWidgets('開了最近練習、結果是用完：說明不跳在最近練習上面', (tester) async {
        await tapFreshAndWait(tester);
        await tester.tap(find.byIcon(Icons.history));
        await tester.pumpAndSettle();

        gate.complete(_trial(0, 0));
        await tester.pumpAndSettle();
        expect(find.byKey(_usedUpSheet), findsNothing);
        expect(controller.currentState.sessionId, 'full-1');
      });

      testWidgets('開了別的頁（例如付費頁）、結果是還有：不在背後換成新的一場', (tester) async {
        await tapFreshAndWait(tester);
        unawaited(router.push('/paywall', extra: 'x'));
        await tester.pumpAndSettle();

        gate.complete(_trial(4, 2));
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('fake-paywall')), findsOneWidget);
        expect(controller.currentState.sessionId, 'full-1');
      });

      testWidgets('等的時候升級成付費、結果還是用完：不跳說明，照常開新的一場（#173 主審第 1 輪 P2）',
          (tester) async {
        await tapFreshAndWait(tester);
        subscription.become(SubscriptionTierHelper.starter);
        await tester.pump();

        gate.complete(_trial(0, 0));
        await tester.pumpAndSettle();
        expect(find.byKey(_usedUpSheet), findsNothing);
        expect(controller.currentState.sessionId, isNot('full-1'));
      });

      testWidgets('在最近練習點回同一場（算一般進來）、結果是還有：不開新的一場，引用也丟了', (tester) async {
        await tapFreshAndWait(tester);
        await pickFromHistory(tester, '嗨，最近好嗎');

        gate.complete(_trial(4, 2));
        await tester.pumpAndSettle();
        expect(controller.currentState.sessionId, 'full-1');
        expect(controller.currentState.pendingQuote, isNull);
        expect(find.byKey(_usedUpSheet), findsNothing);
      });
    });
  });

  group('免費試玩用完了', () {
    Future<void> pumpEndedAndTapFresh(WidgetTester tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'full-1', aiReplyCount: kMaxPracticeAiReplies),
      ]);
      await pumpScreen(tester, quote: _quoteOf(_girlId));
      await tester.tap(find.byKey(_endedFresh));
      await tester.pumpAndSettle();
    }

    testWidgets('總數用完：跳說明、不開新的一場；查看方案進付費頁', (tester) async {
      trialStatus = _trial(0, 0);
      await pumpEndedAndTapFresh(tester);

      expect(find.byKey(_usedUpSheet), findsOneWidget);
      expect(
        find.text('免費試玩用完了，升級後她會記得你，每天中午還有新的她。'),
        findsOneWidget,
      );
      expect(controller.currentState.sessionId, 'full-1');

      await tester
          .tap(find.byKey(const ValueKey('practice-trial-used-up-plans')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('fake-paywall')), findsOneWidget);
      expect(
        find.text('paywall:PaywallEntry.practiceTrialTotalUsed'),
        findsOneWidget,
      );
    });

    testWidgets('今天的用完：說早上 8 點恢復；按知道了留在上一場', (tester) async {
      trialStatus = _trial(3, 0);
      await pumpEndedAndTapFresh(tester);

      expect(
        find.text('今天的 3 場試玩用完了，每天早上 8 點恢復，升級就能現在繼續。'),
        findsOneWidget,
      );
      await tester.tap(find.byKey(const ValueKey('practice-trial-used-up-ok')));
      await tester.pumpAndSettle();

      expect(find.byKey(_usedUpSheet), findsNothing);
      expect(find.byKey(const ValueKey('fake-paywall')), findsNothing);
      expect(controller.currentState.sessionId, 'full-1');
    });

    testWidgets('說明開著時升級成付費：說明自己收起來（#173 主審第 1 輪 P2）', (tester) async {
      trialStatus = _trial(0, 0);
      await pumpEndedAndTapFresh(tester);
      expect(find.byKey(_usedUpSheet), findsOneWidget);

      subscription.become(SubscriptionTierHelper.starter);
      await tester.pumpAndSettle();

      expect(find.byKey(_usedUpSheet), findsNothing);
      expect(find.byKey(const ValueKey('fake-paywall')), findsNothing);
    });

    testWidgets('今天的用完、按查看方案：付費頁是今天用完的入口', (tester) async {
      trialStatus = _trial(3, 0);
      await pumpEndedAndTapFresh(tester);

      await tester
          .tap(find.byKey(const ValueKey('practice-trial-used-up-plans')));
      await tester.pumpAndSettle();
      expect(
        find.text('paywall:PaywallEntry.practiceTrialDailyUsed'),
        findsOneWidget,
      );
    });
  });

  group('圖鑑一直看著 controller（離開聊天也不收掉）', () {
    testWidgets('從貼文進來沒送就離開：引用丟掉；再從圖鑑一般進來同一場，不帶引用列', (tester) async {
      repo = _MemoryPracticeSessionRepository([_sessionWith(id: 'open-1')]);
      await pumpScreen(tester, quote: _quoteOf(_girlId), underCollection: true);

      unawaited(router.push('/chat-quote'));
      await tester.pumpAndSettle();
      expect(controller.currentState.sessionId, 'open-1');
      expect(find.byKey(_bar), findsOneWidget);

      router.pop();
      await tester.pumpAndSettle();
      expect(controller.mounted, isTrue);
      expect(controller.currentState.pendingQuote, isNull);

      unawaited(router.push('/chat'));
      await tester.pumpAndSettle();
      expect(controller.currentState.sessionId, 'open-1');
      expect(find.byKey(_bar), findsNothing);
      await send(tester, '又是我');
      expect(api.sends.single.quotedRef, isNull);
      expect(api.sends.single.quotedFresh, isFalse);
    });

    testWidgets('從貼文進來的那一頁還在下面、上面又開一般的聊天頁：引用列不帶過去', (tester) async {
      repo = _MemoryPracticeSessionRepository([_sessionWith(id: 'open-1')]);
      await pumpScreen(tester, quote: _quoteOf(_girlId), underCollection: true);
      unawaited(router.push('/chat-quote'));
      await tester.pumpAndSettle();
      expect(find.byKey(_bar), findsOneWidget);

      unawaited(router.push('/chat-plain'));
      await tester.pumpAndSettle();

      expect(controller.currentState.sessionId, 'open-1');
      expect(controller.currentState.pendingQuote, isNull);
      expect(find.byKey(_bar), findsNothing);
    });

    testWidgets(
        '回過貼文 A、按提示後退回圖鑑，提示晚到：不顯示、不存成可還原；從貼文 B 接回也看不到 A 的提示，'
        '再按沿用同一個 id、不另扣（#173 主審第 3 輪 P1）', (tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'open-1', practiceMode: 'beginner'),
      ]);
      api.aiCount['open-1'] = 1;
      // 在測試裡面建：放行之後 pumpAndSettle 推得動（setUp 建的那個要等真的時間）。
      api.hintGate = Completer<PracticeHintResult>();
      final pendingHints = InMemoryPracticePendingHintStore();
      final appliedHints = InMemoryPracticeAppliedHintStore();
      final quoteA = _quoteOf(_girlId);
      final quoteB = _quoteOf(_girlId, slot: 1, body: '下雨了，今天想窩在家');
      await pumpScreen(
        tester,
        quote: quoteA,
        secondQuote: quoteB,
        underCollection: true,
        pendingHintStore: pendingHints,
        appliedHintStore: appliedHints,
      );

      unawaited(router.push('/chat-quote'));
      await tester.pumpAndSettle();
      expect(controller.currentState.sessionId, 'open-1');
      await send(tester, '這是在哪裡拍的');
      expect(api.sends.single.quotedRef, quoteA.postKey);
      expect(controller.currentState.aiReplyCount, 2);

      final hintButton = find.byKey(const ValueKey('practice-hint-button'));
      await tester.ensureVisible(hintButton);
      await tester.tap(hintButton);
      await tester.pump();
      expect(controller.currentState.isHintLoading, isTrue);
      // 回過那則貼文之後，這一發帶著貼文 A（不是 fresh）。
      expect(api.hints.single, (quotedRef: quoteA.postKey, quotedFresh: false));
      final id = api.hintRequestIds.single;
      expect(id, isNotNull);

      // 退回圖鑑：圖鑑一直看著 controller，它不會收掉。
      router.pop();
      await tester.pumpAndSettle();
      expect(controller.mounted, isTrue);

      api.hintGate.complete(_hintResult);
      await tester.pumpAndSettle();
      expect(controller.currentState.isHintLoading, isFalse);
      expect(controller.currentState.hintReplies, isEmpty);
      expect(appliedHints.load('open-1')?.latestHint, isNull);
      expect(
        pendingHints
            .loadFor(sessionId: 'open-1', aiCount: 2, ownerId: null)
            ?.requestId,
        id,
      );

      // 從貼文 B 接回同一場：看不到 A 的那份提示。
      unawaited(router.push('/chat-quote-2'));
      await tester.pumpAndSettle();
      expect(controller.currentState.sessionId, 'open-1');
      expect(find.byKey(_bar), findsOneWidget);
      expect(controller.currentState.hintReplies, isEmpty);
      expect(find.byKey(const ValueKey('practice-hint-reply-0')), findsNothing);

      // 再按：沿用同一個 id（伺服器重播存好的那一份、不另扣），這次顯示、存成可還原的。
      await tester.ensureVisible(hintButton);
      await tester.tap(hintButton);
      await tester.pumpAndSettle();
      expect(api.hintRequestIds, [id, id]);
      expect(controller.currentState.hintReplies, isNotEmpty);
      expect(
        find.byKey(const ValueKey('practice-hint-reply-0')),
        findsOneWidget,
      );
      expect(appliedHints.load('open-1')?.latestHint?.requestId, id);
    });

    // 下面三條：回過貼文 A、按提示，提示還在路上時聊天頁離開；之後提示回來、從貼文 B 接回同一場再按。
    // 只差聊天頁怎麼離開（#173 主審第 4 輪 P1）。
    late InMemoryPracticePendingHintStore leftPendingHints;
    late InMemoryPracticeAppliedHintStore leftAppliedHints;

    Future<String?> pressHintAfterReplyingToA(WidgetTester tester) async {
      repo = _MemoryPracticeSessionRepository([
        _sessionWith(id: 'open-1', practiceMode: 'beginner'),
      ]);
      api.aiCount['open-1'] = 1;
      // 在測試裡面建：放行之後 pumpAndSettle 推得動（setUp 建的那個要等真的時間）。
      api.hintGate = Completer<PracticeHintResult>();
      leftPendingHints = InMemoryPracticePendingHintStore();
      leftAppliedHints = InMemoryPracticeAppliedHintStore();
      final quoteA = _quoteOf(_girlId);
      await pumpScreen(
        tester,
        quote: quoteA,
        secondQuote: _quoteOf(_girlId, slot: 1, body: '下雨了，今天想窩在家'),
        underCollection: true,
        pendingHintStore: leftPendingHints,
        appliedHintStore: leftAppliedHints,
      );
      unawaited(router.push('/chat-quote'));
      await tester.pumpAndSettle();
      await send(tester, '這是在哪裡拍的');
      expect(api.sends.single.quotedRef, quoteA.postKey);

      final hintButton = find.byKey(const ValueKey('practice-hint-button'));
      await tester.ensureVisible(hintButton);
      await tester.tap(hintButton);
      await tester.pump();
      expect(controller.currentState.isHintLoading, isTrue);
      expect(api.hints.single, (quotedRef: quoteA.postKey, quotedFresh: false));
      final id = api.hintRequestIds.single;
      expect(id, isNotNull);
      return id;
    }

    /// A 的提示回來過了：沒顯示、沒存成可還原，在途 id 還在；從貼文 B 接回看不到，再按沿用同一個 id
    /// （伺服器重播存好的那一份、不另扣），這次顯示、存成可還原的。
    Future<void> expectHiddenThenReplayedFromB(
      WidgetTester tester,
      String? id,
    ) async {
      expect(controller.mounted, isTrue);
      expect(controller.currentState.isHintLoading, isFalse);
      expect(controller.currentState.hintReplies, isEmpty);
      expect(leftAppliedHints.load('open-1')?.latestHint, isNull);
      expect(
        leftPendingHints
            .loadFor(sessionId: 'open-1', aiCount: 2, ownerId: null)
            ?.requestId,
        id,
      );

      unawaited(router.push('/chat-quote-2'));
      await tester.pumpAndSettle();
      expect(controller.currentState.sessionId, 'open-1');
      expect(find.byKey(_bar), findsOneWidget);
      expect(controller.currentState.hintReplies, isEmpty);
      expect(find.byKey(const ValueKey('practice-hint-reply-0')), findsNothing);

      final hintButton = find.byKey(const ValueKey('practice-hint-button'));
      await tester.ensureVisible(hintButton);
      await tester.tap(hintButton);
      await tester.pumpAndSettle();
      expect(api.hintRequestIds, [id, id]);
      expect(controller.currentState.hintReplies, isNotEmpty);
      expect(
        find.byKey(const ValueKey('practice-hint-reply-0')),
        findsOneWidget,
      );
      expect(leftAppliedHints.load('open-1')?.latestHint?.requestId, id);
    }

    for (final (label, goBack)
        in <(String, Future<void> Function(WidgetTester))>[
      ('router.pop()', (tester) async => router.pop()),
      ('系統返回鍵', (tester) => tester.binding.handlePopRoute()),
    ]) {
      testWidgets(
          '按返回（$label）後、退場動畫還在跑時提示回來：聊天頁還掛著也不顯示、不存成可還原；'
          '從貼文 B 接回看不到，再按沿用同一個 id、不另扣（#173 主審第 4 輪 P1）', (tester) async {
        final id = await pressHintAfterReplyingToA(tester);

        // 路由已經接受返回，聊天頁要等退場動畫跑完才收掉：只推進一幀、還掛著的時候放行 A 的結果。
        await goBack(tester);
        await tester.pump();
        expect(find.byType(PracticeChatScreen), findsOneWidget,
            reason: '退場動畫還在跑，聊天頁仍掛著');
        api.hintGate.complete(_hintResult);
        await tester.pump();
        expect(find.byType(PracticeChatScreen), findsOneWidget,
            reason: '提示是在退場動畫裡回來的');
        expect(controller.currentState.hintReplies, isEmpty);
        expect(
          find.byKey(const ValueKey('practice-hint-reply-0')),
          findsNothing,
        );

        await tester.pumpAndSettle();
        expect(find.byType(PracticeChatScreen), findsNothing);
        await expectHiddenThenReplayedFromB(tester, id);
      });
    }

    testWidgets(
        '聊天頁不是按返回離開的（上面蓋著付費頁、整疊換回圖鑑）：晚到的提示一樣不顯示，'
        '從貼文 B 接回再按沿用同一個 id（#173 主審第 4 輪：dispose 留著補位）', (tester) async {
      final id = await pressHintAfterReplyingToA(tester);

      unawaited(router.push('/paywall'));
      await tester.pumpAndSettle();
      router.go('/');
      await tester.pumpAndSettle();
      expect(find.byType(PracticeChatScreen), findsNothing);
      expect(find.text('collection'), findsOneWidget);

      api.hintGate.complete(_hintResult);
      await tester.pumpAndSettle();
      await expectHiddenThenReplayedFromB(tester, id);
    });
  });

  group('現在擋不擋（practiceTrialBlockNow）', () {
    late WidgetRef probeRef;
    late int fetches;
    late Future<PracticeFreeTrialStatus?> Function() fetch;
    late _SeededSubscriptionNotifier probeSubscription;

    Future<void> pumpProbe(
      WidgetTester tester, {
      String tier = SubscriptionTierHelper.free,
      bool keepWatching = true,
    }) async {
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            subscriptionProvider.overrideWith(
              (ref) => probeSubscription = _SeededSubscriptionNotifier(
                SubscriptionState(
                  tier: tier,
                  monthlyLimit: 100,
                  dailyLimit: 30,
                ),
              ),
            ),
            practiceFreeTrialStatusProvider.overrideWith((ref) {
              fetches++;
              return fetch();
            }),
          ],
          child: MaterialApp(
            home: Consumer(
              builder: (context, ref, _) {
                probeRef = ref;
                // 畫面上有人在看（例如資料卡）：結果會被記著。
                if (keepWatching) ref.watch(practiceFreeTrialStatusProvider);
                return const SizedBox.shrink();
              },
            ),
          ),
        ),
      );
      await tester.pump();
    }

    setUp(() {
      fetches = 0;
    });

    testWidgets('記著的說今天用完、重查是還有（過了早上 8 點）：不擋', (tester) async {
      var status = _trial(3, 0);
      fetch = () async => status;
      await pumpProbe(tester);
      expect(fetches, 1);

      status = _trial(3, 3);
      final block = await practiceTrialBlockNow(probeRef);

      expect(block, PracticeTrialBlock.none);
      expect(fetches, 2);
    });

    testWidgets('記著的說還有：照記著的，不重查', (tester) async {
      fetch = () async => _trial(3, 3);
      await pumpProbe(tester);

      expect(await practiceTrialBlockNow(probeRef), PracticeTrialBlock.none);
      expect(fetches, 1);
    });

    testWidgets('重查還是用完：擋，分總數與今天', (tester) async {
      fetch = () async => _trial(0, 0);
      await pumpProbe(tester);
      expect(await practiceTrialBlockNow(probeRef), PracticeTrialBlock.total);

      fetch = () async => _trial(2, 0);
      fetches = 0;
      await pumpProbe(tester);
      expect(await practiceTrialBlockNow(probeRef), PracticeTrialBlock.daily);
    });

    testWidgets('沒記著的（這次才查的）說用完：直接擋，不再重查', (tester) async {
      fetch = () async => _trial(0, 0);
      await pumpProbe(tester, keepWatching: false);

      expect(await practiceTrialBlockNow(probeRef), PracticeTrialBlock.total);
      expect(fetches, 1);
    });

    testWidgets('畫面上還在查（還沒有結果）：等這次的就好，說用完也不重查', (tester) async {
      fetch = () => Future.delayed(
            const Duration(milliseconds: 500),
            () => _trial(2, 0),
          );
      await pumpProbe(tester);

      PracticeTrialBlock? block;
      unawaited(practiceTrialBlockNow(probeRef).then((b) => block = b));
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pump(const Duration(milliseconds: 600));

      expect(block, PracticeTrialBlock.daily);
      expect(fetches, 1);
    });

    testWidgets('記著的正在更新、更新完說用完又重查：兩次加起來也是 2 秒就放行', (tester) async {
      fetch = () async => _trial(3, 3);
      await pumpProbe(tester);
      // 更新要 1.5 秒、說用完；重查卡住。分開算的話要等到 3.5 秒。
      fetch = () => fetches == 2
          ? Future.delayed(
              const Duration(milliseconds: 1500),
              () => _trial(0, 0),
            )
          : Completer<PracticeFreeTrialStatus?>().future;
      probeRef.invalidate(practiceFreeTrialStatusProvider);
      await tester.pump();

      PracticeTrialBlock? block;
      unawaited(practiceTrialBlockNow(probeRef).then((b) => block = b));
      await tester.pump(
        kPracticeTrialCheckTimeout + const Duration(milliseconds: 100),
      );

      expect(fetches, 3);
      expect(block, PracticeTrialBlock.none);
      await tester.pump(kPracticeTrialCheckTimeout);
    });

    testWidgets('付費用戶：不查、不擋', (tester) async {
      fetch = () async => _trial(0, 0);
      await pumpProbe(
        tester,
        tier: SubscriptionTierHelper.starter,
        keepWatching: false,
      );

      expect(await practiceTrialBlockNow(probeRef), PracticeTrialBlock.none);
      expect(fetches, 0);
    });

    testWidgets('查場次失敗：不擋', (tester) async {
      fetch = () async => throw StateError('offline');
      await pumpProbe(tester, keepWatching: false);

      expect(await practiceTrialBlockNow(probeRef), PracticeTrialBlock.none);
    });

    testWidgets('查太久（超過 2 秒）：照舊放行', (tester) async {
      fetch = () => Completer<PracticeFreeTrialStatus?>().future;
      await pumpProbe(tester, keepWatching: false);

      final pending = practiceTrialBlockNow(probeRef);
      await tester
          .pump(kPracticeTrialCheckTimeout + const Duration(seconds: 1));

      expect(await pending, PracticeTrialBlock.none);
    });

    // 正式的查詢會跟著方案重查；這裡故意不跟，驗的是查回來那一刻自己再看一次方案。
    testWidgets('等的時候升級成付費：查回來的場次不算數（#173 主審第 1 輪 P2）', (tester) async {
      final gate = Completer<PracticeFreeTrialStatus?>();
      fetch = () => gate.future;
      await pumpProbe(tester, keepWatching: false);

      final result = practiceTrialStatusNow(probeRef);
      probeSubscription.become(SubscriptionTierHelper.starter);
      gate.complete(_trial(0, 0));
      expect(await result, isNull);
    });

    testWidgets('沒人在看時查完就收掉：下一次重新查', (tester) async {
      final status = _trial(3, 3);
      fetch = () async => status;
      await pumpProbe(tester, keepWatching: false);

      expect(await practiceTrialStatusNow(probeRef), status);
      await tester.pump();
      expect(await practiceTrialStatusNow(probeRef), status);
      expect(fetches, 2);
    });
  });

  group('用完的那一句', () {
    test('總數與今天各一句（Bruce 選定）', () {
      expect(
        practiceTrialUsedUpMessage(PracticeTrialBlock.total),
        '免費試玩用完了，升級後她會記得你，每天中午還有新的她。',
      );
      expect(
        practiceTrialUsedUpMessage(PracticeTrialBlock.daily),
        '今天的 3 場試玩用完了，每天早上 8 點恢復，升級就能現在繼續。',
      );
    });

    test('資料卡的場次那一句：取兩者較小的；沒在算或沒剩就不寫', () {
      expect(practiceQuoteTrialLine(null), isNull);
      expect(practiceQuoteTrialLine(_trial(6, 3, enforced: false)), isNull);
      expect(practiceQuoteTrialLine(_trial(6, 3)), '會用掉 1 場（今天還剩 3 場）');
      expect(practiceQuoteTrialLine(_trial(2, 3)), '會用掉 1 場（今天還剩 2 場）');
      expect(practiceQuoteTrialLine(_trial(3, 0)), isNull);
      expect(practiceQuoteTrialLine(_trial(0, 3)), isNull);
    });

    test('資料卡的場次那一句：過了恢復時間只寫會用掉 1 場；總數沒剩照樣不寫（#173 主審第 1 輪 P2）', () {
      final reset = DateTime.utc(2026, 12, 10);
      final before = reset.subtract(const Duration(minutes: 1));
      final after = reset.add(const Duration(minutes: 1));
      expect(
        practiceQuoteTrialLine(_trial(4, 1, resetAt: reset), now: before),
        '會用掉 1 場（今天還剩 1 場）',
      );
      expect(
        practiceQuoteTrialLine(_trial(4, 0, resetAt: reset), now: after),
        '會用掉 1 場',
      );
      expect(
        practiceQuoteTrialLine(_trial(0, 0, resetAt: reset), now: after),
        isNull,
      );
    });

    test('小視窗的原因：被封鎖優先，再來是聊滿 20 回合，其他都說已經結束', () {
      final girl = girlProfileById(_girlId)!;
      PracticeChatState stateWith({
        int aiReplyCount = 3,
        bool sessionComplete = false,
        bool ended = false,
        bool blocked = false,
      }) =>
          PracticeChatState(
            sessionId: 'reason-1',
            createdAt: DateTime(2026, 12, 7, 12),
            girl: girl,
            personaId: girl.personaId,
            personaLabel: '暖場',
            difficulty: 'normal',
            difficultyLabel: '普通',
            messages: [
              const PracticeMessage(role: 'user', text: '在嗎'),
              PracticeMessage(
                role: 'ai',
                text: blocked ? kPracticeBlockedReplyText : '在呀',
              ),
            ],
            aiReplyCount: aiReplyCount,
            sessionComplete: sessionComplete,
            ended: ended,
          );

      expect(
        practiceQuoteEndedReason(stateWith(blocked: true)),
        '上一場她已經封鎖你了。',
      );
      expect(
        practiceQuoteEndedReason(
          stateWith(
            blocked: true,
            aiReplyCount: kMaxPracticeAiReplies,
            sessionComplete: true,
          ),
        ),
        '上一場她已經封鎖你了。',
      );
      expect(
        practiceQuoteEndedReason(
          stateWith(
            aiReplyCount: kMaxPracticeAiReplies,
            sessionComplete: true,
          ),
        ),
        '上一場已經聊滿 20 回合。',
      );
      // 還沒聊滿 20 回合就結束的（例如伺服器先收掉、按了結束練習）：不說聊滿。
      expect(
        practiceQuoteEndedReason(stateWith(sessionComplete: true)),
        '上一場已經結束了。',
      );
      expect(
        practiceQuoteEndedReason(stateWith(ended: true)),
        '上一場已經結束了。',
      );
    });
  });

  group('Game 教學卡時機（只改從動態私訊進來的）', () {
    testWidgets('從動態私訊進來：選 Game、按開始都不跳，送出第一則她回了才跳', (tester) async {
      introStore = InMemoryPracticeGameIntroStore();
      await pumpScreen(
        tester,
        profileId: _srGirlId,
        quote: _quoteOf(_srGirlId),
      );

      await tester
          .tap(find.byKey(const ValueKey('practice-learning-mode-game')));
      await tester.pumpAndSettle();
      expect(controller.currentState.learningMode, PracticeLearningMode.game);
      expect(find.byKey(_introSheet), findsNothing);

      await tapStart(tester);
      expect(find.byKey(_introSheet), findsNothing);

      await send(tester, '這是在哪裡拍的');
      expect(api.sends, hasLength(1));
      expect(find.byKey(_introSheet), findsOneWidget);
    });

    testWidgets('從動態私訊進來、Game：第一則沒送出去（她沒回）不跳，重送她回了才跳', (tester) async {
      introStore = InMemoryPracticeGameIntroStore();
      await pumpScreen(
        tester,
        profileId: _srGirlId,
        quote: _quoteOf(_srGirlId),
      );
      await tester
          .tap(find.byKey(const ValueKey('practice-learning-mode-game')));
      await tester.pumpAndSettle();
      await tapStart(tester);

      api.failNextSend = true;
      await send(tester, '這是在哪裡拍的');
      expect(controller.currentState.aiReplyCount, 0);
      expect(find.byKey(_introSheet), findsNothing);

      await send(tester, '這是在哪裡拍的');
      expect(controller.currentState.aiReplyCount, 1);
      expect(find.byKey(_introSheet), findsOneWidget);
    });

    testWidgets('從動態私訊進來、標準模式：送出後不跳', (tester) async {
      introStore = InMemoryPracticeGameIntroStore();
      await pumpScreen(
        tester,
        profileId: _srGirlId,
        quote: _quoteOf(_srGirlId),
      );
      await tapStart(tester);

      await send(tester, '這是在哪裡拍的');
      expect(find.byKey(_introSheet), findsNothing);
      // 不是 Game：鍵盤不收，可以接著打（只有要跳教學卡時才收）。
      final field = tester.widget<EditableText>(find.byType(EditableText));
      expect(field.focusNode.hasFocus, isTrue);
    });

    testWidgets('一般進來（不帶引用）：選 Game 當下就跳（照舊）', (tester) async {
      introStore = InMemoryPracticeGameIntroStore();
      await pumpScreen(tester, profileId: _srGirlId);

      await tester
          .tap(find.byKey(const ValueKey('practice-learning-mode-game')));
      await tester.pumpAndSettle();
      expect(find.byKey(_introSheet), findsOneWidget);
    });
  });
}
