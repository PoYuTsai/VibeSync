// Work C C0：AnalyzeChat presentation 模組化前的特徵化測試。
//
// 鎖住 AnalysisScreen 目前可觀察的 UI 行為——widget key、可見文案、
// 回覆卡張數/順序/對映、進場動畫時間軸、語意標籤——讓 C1–C4 的
// 同 commit 切換有行為證據可對拍。這些期望值描述的是「現狀」，
// 不是新規格；抽出後全部必須原樣通過。
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/features/analysis/application/analysis_run_preparer.dart';
import 'package:vibesync/features/analysis/application/guide_v3_card_refine_coordinator.dart';
import 'package:vibesync/features/analysis/application/ports/conversation_memory_port.dart';
import 'package:vibesync/features/analysis/application/guide_v3_refine_session.dart';
import 'package:vibesync/features/analysis/application/ports/guide_v3_refine_send_port.dart';
import 'package:vibesync/features/analysis/data/services/guide_v3_card_refine_store.dart';
import 'package:vibesync/features/analysis/data/services/reply_refine_draft_adapter.dart';
import 'package:vibesync/features/analysis/data/services/reply_refine_draft_store.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine_record.dart';
import 'package:vibesync/features/analysis/data/notifiers/streaming_analyze_notifier.dart';
import 'package:vibesync/features/analysis/data/providers/analysis_providers.dart';
import 'package:vibesync/features/analysis/data/providers/analysis_record_providers.dart';
import 'package:vibesync/features/analysis/data/services/analyze_stream_client.dart';
import 'package:vibesync/features/analysis/domain/entities/analysis_models.dart';
import 'package:vibesync/features/analysis/domain/entities/analysis_recommendation_preview.dart';
import 'package:vibesync/features/analysis/domain/entities/game_stage.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_result.dart';
import 'package:vibesync/features/analysis/presentation/helpers/analysis_quota_hints.dart';
import 'package:vibesync/features/analysis/presentation/helpers/analysis_stream_content_display.dart';
import 'package:vibesync/features/analysis/presentation/screens/analysis_screen.dart';
import 'package:vibesync/features/analysis/presentation/widgets/guide_v3_task_card.dart';
import 'package:vibesync/features/analysis/presentation/sections/analysis_banners_section.dart';
import 'package:vibesync/features/analysis/presentation/widgets/reply_style_card.dart';
import 'package:vibesync/features/analysis/presentation/widgets/swipe_hint_nudge.dart';
import 'package:vibesync/features/analysis/presentation/widgets/analysis_usage_summary_line.dart';
import 'package:vibesync/features/analysis/presentation/widgets/streaming_analysis_loading_widgets.dart';
import 'package:vibesync/features/analysis_history/data/providers/analysis_history_providers.dart';
import 'package:vibesync/features/coach_chat/data/providers/coach_chat_providers.dart';
import 'package:vibesync/features/coach_chat/data/services/coach_chat_api_service.dart';
import 'package:vibesync/features/coach_chat/domain/entities/coach_chat_result.dart';
import 'package:vibesync/features/coach_chat/domain/entities/coach_scope.dart';
import 'package:vibesync/features/coach_chat/domain/entities/unified_coach_result.dart';
import 'package:vibesync/features/coach_chat/domain/repositories/coach_chat_repository.dart';
import 'package:vibesync/features/coaching_memory/data/providers/coaching_outcome_providers.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_archive_providers.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_providers.dart';
import 'package:vibesync/features/conversation/data/repositories/conversation_archive_store.dart';
import 'package:vibesync/features/conversation/data/repositories/conversation_repository.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation.dart';
import 'package:vibesync/features/conversation/domain/entities/message.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/domain/services/subscription_tier_helper.dart';
import 'package:vibesync/features/subscription/presentation/paywall_entry.dart';
import 'package:vibesync/features/subscription/presentation/screens/paywall_screen.dart';
import 'package:vibesync/shared/widgets/ai_data_sharing_consent.dart';
import 'package:vibesync/shared/widgets/image_picker_widget.dart';
import 'package:vibesync/shared/widgets/scroll_card_ticks.dart';

import '../../../helpers/memory_analysis_history_repository.dart';
import '../../../helpers/memory_coaching_outcome_repository.dart';

const _conversationId = 'characterization-test';

class _SeededStreamingAnalyzeNotifier extends StreamingAnalyzeNotifier {
  _SeededStreamingAnalyzeNotifier(this.seed);
  final StreamingAnalysisState seed;

  @override
  StreamingAnalysisState build(String conversationId) => seed;

  /// 模擬分析途中狀態改變（走畫面的即時 listener，不是回頁 hydrate）。
  void emit(StreamingAnalysisState next) => state = next;
}

/// 已付費（Essential）的訂閱狀態；任何同步都維持原樣。
class _PremiumSubscriptionNotifier extends SubscriptionNotifier {
  _PremiumSubscriptionNotifier() {
    final limits =
        SubscriptionTierHelper.limitsFor(SubscriptionTierHelper.essential);
    state = SubscriptionState(
      tier: SubscriptionTierHelper.essential,
      monthlyLimit: limits.monthly,
      dailyLimit: limits.daily,
    );
  }

  @override
  Future<void> refresh() async {}

  @override
  Future<void> syncWithRevenueCat() async {}

  @override
  Future<void> ensureServerEntitlementSyncedForAnalysis() async {}

  @override
  void syncUsageFromServer({
    required int monthlyRemaining,
    required int dailyRemaining,
    bool isTestAccount = false,
  }) {}
}

/// 不碰 Hive 的對話記憶（任務卡再調準備對話時用）。
class _NoopConversationMemory implements ConversationMemoryPort {
  @override
  String? persistedHistoricalSummary(Conversation conversation) => null;

  @override
  Future<String> formatEphemeralSummary(
    Conversation conversation,
    int olderRounds,
  ) async =>
      '';

  @override
  List<Message> clipToRecentRounds(List<Message> messages, int maxRounds) =>
      messages;

  @override
  int get maxRecentRounds => 15;

  @override
  int get minRoundsPerSummary => 3;
}

class _InertAnalyzeStreamClient extends AnalyzeStreamClient {
  _InertAnalyzeStreamClient()
      : super(displayMapper: const AnalysisStreamContentDisplayMapper());

  @override
  Stream<AnalysisStreamUpdate> stream(AnalyzeStreamRequest request) =>
      const Stream.empty();
}

class _StubConversationRepository extends ConversationRepository {
  _StubConversationRepository(this._conversation);
  Conversation _conversation;

  @override
  Conversation? getConversation(String id) =>
      id == _conversation.id ? _conversation : null;

  @override
  Future<void> updateConversation(Conversation c) async {
    _conversation = c;
  }
}

class _MemoryConversationArchiveStore implements ConversationArchiveStore {
  final Map<String, ConversationArchiveEntry> entries = {};

  @override
  ConversationArchiveEntry? entryFor(Conversation conversation) =>
      entries[conversation.id];

  @override
  Future<void> markActive(
    Conversation conversation, {
    DateTime? changedAt,
    String? analyzedContentRevision,
  }) async {
    entries[conversation.id] = ConversationArchiveEntry.active(
      changedAt: changedAt ?? DateTime.now(),
      contentRevision: analyzedContentRevision,
    );
  }

  @override
  Future<void> markArchived(
    Conversation conversation, {
    required DateTime archivedAt,
  }) async {}

  @override
  Future<void> remove(Conversation conversation) async {}
}

class _EmptyCoachChatRepository extends CoachChatRepository {
  @override
  List<CoachChatResult> listByConversation(String conversationId) => const [];
  @override
  CoachChatResult? latestForConversation(String conversationId) => null;
  @override
  Future<void> put(CoachChatResult result) async {}
  @override
  Future<ConversationDeleteOutcome> deleteConversation(
    String conversationId,
  ) async =>
      const ConversationDeleteOutcome(
        deleted: true,
        deletedOwnerUserId: 'stub-owner',
      );
  @override
  Future<void> clearAll() async {}
  @override
  List<UnifiedCoachResult> listByScope(String scopeType, String scopeId) =>
      const [];
  @override
  UnifiedCoachResult? latestForScope(String scopeType, String scopeId) => null;
  @override
  Future<void> putUnified(UnifiedCoachResult result) async {}
  @override
  Future<void> deleteScope(String scopeType, String scopeId) async {}
  @override
  Future<bool> deleteUnified(String id) async => false;
}

Conversation _conversation({
  List<Message>? messages,
  String? partnerId,
  String? ownerUserId,
}) {
  return Conversation(
    id: _conversationId,
    name: '小雲',
    partnerId: partnerId,
    ownerUserId: ownerUserId,
    messages: messages ??
        [
          Message(
            id: 'm1',
            content: '今天加班好累喔',
            isFromMe: false,
            timestamp: DateTime(2026, 5, 28, 12),
          ),
        ],
    createdAt: DateTime(2026, 5, 28, 12),
    updatedAt: DateTime(2026, 5, 28, 12),
  );
}

AnalysisRecommendationPreview _preview(String runId) {
  return AnalysisRecommendationPreview(
    analysisRunId: runId,
    pick: 'resonate',
    nextStep: '先接住情緒再延伸',
    recommendedReply: '聽起來累，要不要週末喝杯咖啡？',
    shortReason: '情緒先接住',
    insufficientContext: false,
    confidence: 'high',
    estimatedReportSeconds: 17,
  );
}

AnalysisResult _paidResult({
  Map<String, String>? replies,
  FinalRecommendation? recommendation,
}) {
  return AnalysisResult(
    enthusiasmScore: 72,
    strategy: '保持沉穩',
    gameStage: const GameStageInfo(
      current: GameStage.premise,
      status: GameStageStatus.normal,
      nextStep: '繼續',
    ),
    psychology: const PsychologyAnalysis(
      subtext: '有興趣',
      qualificationSignal: true,
    ),
    topicDepth: const TopicDepth(
      current: TopicDepthLevel.personal,
      suggestion: '可深入',
    ),
    replies: replies ??
        const {
          'extend': '延展回覆內容',
          'resonate': '共鳴回覆內容',
          'tease': '調情回覆內容',
          'humor': '幽默回覆內容',
          'coldRead': '冷讀回覆內容',
        },
    replyOptions: const {},
    recommendation: recommendation ??
        const FinalRecommendation(
          pick: 'tease',
          content: '調情回覆內容',
          reason: '推薦理由文案',
          psychology: '推薦心理判斷',
        ),
    reminder: '記得用你的方式說',
  );
}

StreamingAnalysisState _doneSeed(AnalysisResult result, {String? runId}) {
  final id = runId ?? 'run_char';
  return StreamingAnalysisState(
    phase: StreamingAnalyzePhase.done,
    recommendationPreview: _preview(id),
    result: result,
    analysisRunId: id,
  );
}

Future<void> _pumpScreen(
  WidgetTester tester, {
  required StreamingAnalysisState seed,
  Conversation? conversation,
  MemoryCoachingOutcomeRepository? outcomes,
  // 非空時改用 GoRouter 掛 AnalysisScreen 於 '/'，讓導航目的地可被攔截。
  List<RouteBase> extraRoutes = const [],
  List<Override> extraOverrides = const [],
  // 拿到畫面用的 notifier（要模擬分析途中狀態改變時）。
  void Function(_SeededStreamingAnalyzeNotifier notifier)? onNotifier,
}) async {
  await tester.binding.setSurfaceSize(const Size(430, 1400));
  addTearDown(() => tester.binding.setSurfaceSize(null));
  final conv = conversation ?? _conversation();

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        coachingOutcomeRepositoryProvider
            .overrideWithValue(outcomes ?? MemoryCoachingOutcomeRepository()),
        analysisHistoryRepositoryProvider
            .overrideWithValue(MemoryAnalysisHistoryRepository()),
        conversationArchiveStoreProvider
            .overrideWithValue(_MemoryConversationArchiveStore()),
        conversationRepositoryProvider
            .overrideWithValue(_StubConversationRepository(conv)),
        conversationProvider(_conversationId).overrideWithValue(conv),
        analyzeStreamClientProvider
            .overrideWithValue(_InertAnalyzeStreamClient()),
        coachChatRepositoryProvider
            .overrideWithValue(_EmptyCoachChatRepository()),
        coachChatHistoryProvider(const CoachScope.conversation(_conversationId))
            .overrideWithValue(const []),
        streamingAnalyzeProvider.overrideWith(() {
          final notifier = _SeededStreamingAnalyzeNotifier(seed);
          onNotifier?.call(notifier);
          return notifier;
        }),
        ...extraOverrides,
      ],
      child: extraRoutes.isEmpty
          ? const MaterialApp(
              home: AnalysisScreen(conversationId: _conversationId),
            )
          : MaterialApp.router(
              routerConfig: GoRouter(
                routes: [
                  GoRoute(
                    path: '/',
                    builder: (_, __) =>
                        const AnalysisScreen(conversationId: _conversationId),
                  ),
                  ...extraRoutes,
                ],
              ),
            ),
    ),
  );
  // initState 的 post-frame hydration callback 落地。
  await tester.pump();
  await tester.pump();
  // 詳細分析樹的既知 Hive 例外（同 hydration 測試）。
  tester.takeException();
}

/// 依畫面樹順序取出回覆卡橫列的 CardTickTarget（含推薦卡與風格卡）。
List<CardTickTarget> _replyZoneCardTargets(WidgetTester tester) {
  return tester
      .widgetList<CardTickTarget>(
        find.descendant(
          of: find.byKey(const ValueKey('analysis-reply-zone')),
          matching: find.byType(CardTickTarget),
        ),
      )
      .toList();
}

List<String> _styleCardTypesInOrder(WidgetTester tester) {
  return tester
      .widgetList<ReplyStyleCard>(
        find.descendant(
          of: find.byKey(const ValueKey('analysis-reply-zone')),
          matching: find.byType(ReplyStyleCard),
        ),
      )
      .map((card) => card.type)
      .toList();
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  group('Analyze V2 決策卡（Phase 1c）：與回覆區、放棄橫幅結構互斥', () {
    Map<String, dynamic> noSendJson(String kind, {String? closingMessage}) => {
          'enthusiasm': {'score': 18, 'level': 'cold'},
          'warnings': ['對方已讀不回，建議放棄'],
          'strategy': '先停一下',
          'replies': <String, dynamic>{},
          'replyOptions': <String, dynamic>{},
          'gameStage': {'current': 'premise', 'status': 'shouldRetreat'},
          'analysisDecisionV2': {
            'schemaVersion': 2,
            'messageDecision': kind,
            'action': 'pause',
            'reason': '她只回哈哈，沒有新內容',
            'stopCondition': '等她主動給新話題',
            if (closingMessage != null) 'closingMessage': closingMessage,
          },
        };

    testWidgets('do_not_send：只有決策卡，零回覆卡、零放棄橫幅、零升級推銷', (tester) async {
      await _pumpScreen(
        tester,
        seed: _doneSeed(AnalysisResult.fromJson(noSendJson('do_not_send'))),
      );
      expect(
          find.byKey(const ValueKey('analysis-decision-card')), findsOneWidget);
      expect(find.text('這輪先不要回'), findsOneWidget);
      expect(find.text('等到這時候再回：等她主動給新話題'), findsOneWidget);
      expect(find.byType(GiveUpAdviceBanner), findsNothing);
      expect(find.text('AI 推薦回覆'), findsNothing);
      expect(find.byType(ReplyStyleCard), findsNothing);
      expect(find.textContaining('升級解鎖'), findsNothing);
    });

    testWidgets('do_not_send 帶殘留回覆與矛盾 replyMode：仍零回覆卡、零推銷', (tester) async {
      final json = noSendJson('do_not_send');
      json['replies'] = {
        'extend': '殘留延展句',
        'tease': '殘留調情句',
      };
      json['replyOptions'] = {
        'extend': {
          'messages': ['殘留延展句']
        },
      };
      json['finalRecommendation'] = {
        'pick': 'extend',
        'content': '殘留延展句',
        'reason': '殘留理由',
      };
      (json['analysisDecisionV2'] as Map<String, dynamic>)['replyMode'] =
          'variants';
      (json['analysisDecisionV2'] as Map<String, dynamic>)['closingMessage'] =
          '殘留收尾句';
      await _pumpScreen(
        tester,
        seed: _doneSeed(AnalysisResult.fromJson(json)),
      );
      expect(
          find.byKey(const ValueKey('analysis-decision-card')), findsOneWidget);
      expect(find.text('AI 推薦回覆'), findsNothing);
      expect(find.byType(ReplyStyleCard), findsNothing);
      expect(find.textContaining('殘留'), findsNothing);
      expect(find.text('複製收尾句'), findsNothing);
      expect(find.textContaining('升級解鎖'), findsNothing);
      expect(find.byType(GiveUpAdviceBanner), findsNothing);
    });

    testWidgets('acknowledge_and_stop：一句收尾可複製，仍無輪播', (tester) async {
      await _pumpScreen(
        tester,
        seed: _doneSeed(AnalysisResult.fromJson(
          noSendJson('acknowledge_and_stop', closingMessage: '好，那先這樣。'),
        )),
      );
      expect(find.text('這輪先收尾'), findsOneWidget);
      expect(find.text('好，那先這樣。'), findsOneWidget);
      expect(find.text('複製收尾句'), findsOneWidget);
      expect(find.byType(ReplyStyleCard), findsNothing);
      expect(find.byType(GiveUpAdviceBanner), findsNothing);
    });

    /// 首次進頁的「長按訊息泡泡」提示會蓋住整頁，點擊前先關掉。
    Future<void> dismissEditCoachMark(WidgetTester tester) async {
      await tester.tap(find.text('知道了'));
      await tester.pump();
    }

    /// 攔下 /coach 與 /opener 的導航，記住帶去的快照與位址。
    List<RouteBase> captureRoutes(
      void Function(GoRouterState state) onCoach,
      void Function(GoRouterState state) onOpener,
    ) =>
        [
          GoRoute(
            path: '/coach',
            builder: (_, state) {
              onCoach(state);
              return const Text('coach-route');
            },
          ),
          GoRoute(
            path: '/opener',
            builder: (_, state) {
              onOpener(state);
              return const Text('opener-route');
            },
          ),
        ];

    testWidgets('do_not_send：問教練快照不帶動作卡，其餘分析照帶', (tester) async {
      CoachChatAnalysisSnapshot? snapshot;
      await _pumpScreen(
        tester,
        seed: _doneSeed(AnalysisResult.fromJson(noSendJson('do_not_send'))),
        extraRoutes: captureRoutes(
          (state) => snapshot = state.extra as CoachChatAnalysisSnapshot?,
          (_) {},
        ),
      );
      await dismissEditCoachMark(tester);
      final cta = find.byKey(const Key('analysis_coach_cta'));
      await tester.ensureVisible(cta);
      await tester.tap(cta);
      await tester.pumpAndSettle();
      expect(find.text('coach-route'), findsOneWidget);
      expect(snapshot, isNotNull);
      expect(snapshot!.coachActionType, isNull);
      expect(snapshot!.summary, '先停一下');
    });

    testWidgets('send 結果：問教練快照照舊帶推薦動作卡', (tester) async {
      CoachChatAnalysisSnapshot? snapshot;
      await _pumpScreen(
        tester,
        seed: _doneSeed(_paidResult()),
        extraRoutes: captureRoutes(
          (state) => snapshot = state.extra as CoachChatAnalysisSnapshot?,
          (_) {},
        ),
      );
      await dismissEditCoachMark(tester);
      final cta = find.byKey(const Key('analysis_coach_cta'));
      await tester.ensureVisible(cta);
      await tester.tap(cta);
      await tester.pumpAndSettle();
      expect(snapshot!.coachActionType, 'tease');
    });

    testWidgets('do_not_send：「用新話題重新開」直達這位對象的新話題 tab', (tester) async {
      Uri? openerUri;
      await _pumpScreen(
        tester,
        seed: _doneSeed(AnalysisResult.fromJson(noSendJson('do_not_send'))),
        conversation: _conversation(partnerId: 'partner-1'),
        extraRoutes: captureRoutes((_) {}, (state) => openerUri = state.uri),
      );
      await dismissEditCoachMark(tester);
      final button = find.text('用新話題重新開');
      await tester.ensureVisible(button);
      await tester.tap(button);
      await tester.pumpAndSettle();
      expect(find.text('opener-route'), findsOneWidget);
      expect(openerUri!.queryParameters,
          {'mode': 'new_topic', 'partnerId': 'partner-1'});
    });

    testWidgets('do_not_send 帶備用句：預設收合，展開後可複製，且不記成教練建議', (tester) async {
      final copied = <String>[];
      tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          copied.add((call.arguments as Map)['text'] as String);
        }
        return null;
      });
      addTearDown(() => tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null));
      final outcomes = MemoryCoachingOutcomeRepository();
      await _pumpScreen(
        tester,
        seed: _doneSeed(AnalysisResult.fromJson(
          noSendJson('do_not_send', closingMessage: '好，那妳先忙。'),
        )),
        outcomes: outcomes,
      );
      expect(find.text('好，那妳先忙。'), findsNothing);
      expect(find.text('複製收尾句'), findsNothing);
      await dismissEditCoachMark(tester);
      await tester.ensureVisible(find.text('我還是想回'));
      await tester.tap(find.text('我還是想回'));
      await tester.pump();
      expect(find.text('好，那妳先忙。'), findsOneWidget);
      expect(find.text('複製這句'), findsOneWidget);
      expect(find.byType(ReplyStyleCard), findsNothing);

      await tester.tap(find.text('複製這句'));
      await tester.pump();
      expect(copied, ['好，那妳先忙。']);
      expect(find.text('已複製這句'), findsOneWidget);
      // 教練建議不回：這句不得進「已送出的建議」回顧。
      expect(outcomes.listRecent(), isEmpty);
      // 讓 SnackBar 計時收掉，免得拆樹後計時器才觸發。
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(seconds: 1));
    });

    testWidgets('do_not_send 沒備用句：仍有「我還是想回」，展開是通用提醒、沒有複製', (tester) async {
      await _pumpScreen(
        tester,
        seed: _doneSeed(AnalysisResult.fromJson(noSendJson('do_not_send'))),
      );
      await dismissEditCoachMark(tester);
      await tester.ensureVisible(find.text('我還是想回'));
      await tester.tap(find.text('我還是想回'));
      await tester.pump();
      expect(
        find.text('教練不建議現在回。真的要回，只傳一句不帶問號、不追問的短句，傳完就停。'),
        findsOneWidget,
      );
      expect(find.text('複製這句'), findsNothing);
      expect(find.byType(ReplyStyleCard), findsNothing);
    });

    testWidgets('v1 結果（無決策）：cold＋警語仍走本地放棄橫幅', (tester) async {
      final json = noSendJson('do_not_send')..remove('analysisDecisionV2');
      await _pumpScreen(tester, seed: _doneSeed(AnalysisResult.fromJson(json)));
      expect(find.byType(GiveUpAdviceBanner), findsOneWidget);
      expect(
          find.byKey(const ValueKey('analysis-decision-card')), findsNothing);
    });
  });

  group('回覆區卡組：張數／順序／對映（canonical）', () {
    testWidgets('付費完整結果 pick=tease → 推薦卡在首位＋4 張風格卡（tease 併入推薦卡）',
        (tester) async {
      await _pumpScreen(tester, seed: _doneSeed(_paidResult()));

      expect(find.text('AI 推薦回覆'), findsOneWidget);
      expect(
        find.byKey(const ValueKey('analysis-recommended-reply-card')),
        findsOneWidget,
      );

      final targets = _replyZoneCardTargets(tester);
      expect(targets.length, 5, reason: '推薦卡 1 張＋風格卡 4 張（tease 去重）');
      expect(
        targets.map((t) => t.index).toList(),
        [0, 1, 2, 3, 4],
        reason: 'stagger index 依卡序遞增',
      );

      // 首張是推薦卡。
      expect(
        find.descendant(
          of: find.byWidget(targets.first.child),
          matching: find.byKey(
            const ValueKey('analysis-recommended-reply-card'),
          ),
        ),
        findsOneWidget,
      );

      expect(
        _styleCardTypesInOrder(tester),
        ['extend', 'resonate', 'humor', 'coldRead'],
        reason: '風格卡照固定順序，推薦 pick 型別不重複出現',
      );
      for (final card in tester.widgetList<ReplyStyleCard>(
        find.byType(ReplyStyleCard),
      )) {
        expect(card.isRecommended, isFalse, reason: '推薦型別已併入推薦卡，其餘風格卡不得標記推薦');
      }

      // 多於一張卡 → 顯示橫滑提示。
      expect(find.byType(SwipeHintChip), findsOneWidget);
      // 單段推薦內容 → 整段複製按鈕與再調一下。
      expect(find.text('複製推薦回覆'), findsOneWidget);
      expect(find.text('再調一下'), findsWidgets);
      // 推薦理由與心理判斷都渲染。
      expect(find.text('推薦理由文案'), findsOneWidget);
      expect(find.text('推薦心理判斷'), findsOneWidget);
    });

    testWidgets('免費結果（extend+tease，pick=extend）→ 推薦卡＋1 張風格卡', (tester) async {
      final result = _paidResult(
        replies: const {
          'extend': '免費延展回覆',
          'tease': '免費調情回覆',
        },
        recommendation: const FinalRecommendation(
          pick: 'extend',
          content: '免費延展回覆',
          reason: '免費理由',
          psychology: '免費心理',
        ),
      );
      await _pumpScreen(tester, seed: _doneSeed(result));

      final targets = _replyZoneCardTargets(tester);
      expect(targets.length, 2);
      expect(_styleCardTypesInOrder(tester), ['tease']);
      expect(find.byType(SwipeHintChip), findsOneWidget);
      // 免費層回覆區尾端顯示升級提示。
      expect(
        find.textContaining('升級解鎖共鳴、幽默、冷讀等完整 5 種風格'),
        findsOneWidget,
      );
    });

    testWidgets('pick 不在回覆鍵內 → 不去重，推薦卡＋5 張風格卡', (tester) async {
      final result = _paidResult(
        recommendation: const FinalRecommendation(
          pick: 'unknownStyle',
          content: '推薦內容獨立存在',
          reason: '理由',
          psychology: '心理',
        ),
      );
      await _pumpScreen(tester, seed: _doneSeed(result));

      expect(_replyZoneCardTargets(tester).length, 6);
      expect(
        _styleCardTypesInOrder(tester),
        ['extend', 'resonate', 'tease', 'humor', 'coldRead'],
      );
    });

    testWidgets('推薦內容為空 → 無推薦卡，pick 型別風格卡標記推薦', (tester) async {
      final result = _paidResult(
        recommendation: const FinalRecommendation(
          pick: 'tease',
          content: '',
          reason: '',
          psychology: '',
        ),
      );
      await _pumpScreen(tester, seed: _doneSeed(result));

      expect(
        find.byKey(const ValueKey('analysis-recommended-reply-card')),
        findsNothing,
      );
      final types = _styleCardTypesInOrder(tester);
      expect(types, ['extend', 'resonate', 'tease', 'humor', 'coldRead']);
      final teaseCard = tester
          .widgetList<ReplyStyleCard>(find.byType(ReplyStyleCard))
          .firstWhere((card) => card.type == 'tease');
      expect(teaseCard.isRecommended, isTrue);
    });
  });

  group('回覆區進場動畫時間軸', () {
    testWidgets('570ms stagger：起始末卡透明，跑完全部落定', (tester) async {
      await _pumpScreen(tester, seed: _doneSeed(_paidResult()));

      FadeTransition nearestFade(Widget of) => tester.widget<FadeTransition>(
            find
                .ancestor(
                  of: find.byWidget(of),
                  matching: find.byType(FadeTransition),
                )
                .first,
          );

      final targets = _replyZoneCardTargets(tester);
      // 進場剛開始：最後一張卡的 stagger fade 尚未升到 1。
      final lastEarly = nearestFade(targets.last.child).opacity.value;
      expect(lastEarly, lessThan(1.0), reason: '末卡 stagger 延遲 4×50ms 起跑');

      await tester.pump(const Duration(milliseconds: 570));
      for (final target in _replyZoneCardTargets(tester)) {
        expect(nearestFade(target.child).opacity.value, 1.0,
            reason: '總時間軸 570ms 後全部卡落定');
      }
    });
  });

  group('詳細分析折疊', () {
    testWidgets('預設收起，點擊展開；語意標籤與 pill 對映', (tester) async {
      await _pumpScreen(tester, seed: _doneSeed(_paidResult()));

      Finder toggleSemantics(String label) => find.byWidgetPredicate(
            (widget) => widget is Semantics && widget.properties.label == label,
          );

      expect(find.text('詳細分析'), findsOneWidget);
      expect(find.text('展開'), findsOneWidget);
      expect(find.text('收起'), findsNothing);
      expect(toggleSemantics('展開詳細分析'), findsOneWidget);
      expect(find.text('本次投入 72'), findsOneWidget);

      // 折疊卡在長捲動內容深處；直接觸發 GestureDetector.onTap，
      // 避免捲動視窗命中不穩造成假紅。
      tester
          .widget<GestureDetector>(
            find
                .ancestor(
                  of: find.text('詳細分析'),
                  matching: find.byType(GestureDetector),
                )
                .first,
          )
          .onTap!();
      await tester.pump();
      tester.takeException();

      expect(find.text('收起'), findsOneWidget);
      expect(toggleSemantics('收起詳細分析'), findsOneWidget);
      expect(find.text('她話裡的意思'), findsOneWidget);
      expect(find.text('有興趣'), findsOneWidget);
      expect(find.text('保持沉穩'), findsOneWidget);
      expect(find.textContaining('話題深度:'), findsOneWidget);
    });
  });

  group('反饋區', () {
    testWidgets('倒讚展開表單：分類 chips 與說明文案', (tester) async {
      await _pumpScreen(tester, seed: _doneSeed(_paidResult()));

      expect(find.text('這個建議有幫助嗎？'), findsOneWidget);
      // 倒讚 IconButton 深藏在長捲動內容底部；直接觸發 onPressed，
      // 避免捲動視窗邊緣命中不穩造成假紅。
      tester
          .widget<IconButton>(
            find.widgetWithIcon(IconButton, Icons.thumb_down_outlined),
          )
          .onPressed!();
      await tester.pump();
      tester.takeException();

      expect(find.text('哪裡需要改進？'), findsOneWidget);
      for (final label in ['太直接', '不自然', '回覆太長', '不符合我的風格', '其他']) {
        expect(find.text(label), findsOneWidget);
      }
      expect(find.text('預設只送評分類別與結構化分析資訊，不附原始對話。'), findsOneWidget);
      expect(find.text('送出反饋'), findsOneWidget);
      expect(
        find.text('附上最後 6 則對話片段，幫助我們排查（選填）'),
        findsOneWidget,
      );
    });
  });

  group('完成結果畫面固定表面', () {
    testWidgets('草稿潤飾入口、問教練 CTA、額度摘要列、一致性提醒', (tester) async {
      await _pumpScreen(tester, seed: _doneSeed(_paidResult()));

      expect(find.byKey(const ValueKey('draft-polish-entry')), findsOneWidget);
      expect(find.text('我已有草稿，幫我修自然'), findsOneWidget);
      expect(find.byKey(const Key('analysis_coach_cta')), findsOneWidget);
      expect(find.byType(AnalysisUsageSummaryLine), findsOneWidget);
      expect(find.text('記得用你的方式說'), findsOneWidget);
      expect(find.text('問教練：我現在該怎麼做？'), findsOneWidget);
      expect(find.text('分析新片段'), findsOneWidget);
    });
  });

  group('串流內容卡', () {
    testWidgets('streamingReport 內容項與 icon 對映', (tester) async {
      final seed = StreamingAnalysisState(
        phase: StreamingAnalyzePhase.streamingReport,
        recommendationPreview: _preview('run_stream_char'),
        analysisRunId: 'run_stream_char',
        streamProgressLabel: '整理語意重點',
        streamContents: const [
          AnalysisStreamContent(
            kind: AnalysisStreamContentKind.decision,
            title: '下一步策略',
            body: '先承接情緒，再自然延伸。',
            rawEvent: {'type': 'analysis.decision'},
          ),
          AnalysisStreamContent(
            kind: AnalysisStreamContentKind.replyOption,
            title: '回覆選項',
            body: '直接關心她的疲累。',
            rawEvent: {'type': 'analysis.reply_option'},
          ),
        ],
      );
      await _pumpScreen(tester, seed: seed);

      expect(find.text('完整分析即時整理中'), findsOneWidget);
      // 進度標籤同時渲染在 StreamingAnalysisLoader 與串流卡標頭。
      expect(find.text('整理語意重點'), findsNWidgets(2));
      expect(find.text('下一步策略'), findsOneWidget);
      expect(find.text('先承接情緒，再自然延伸。'), findsOneWidget);
      expect(find.byIcon(Icons.route_outlined), findsOneWidget);
      expect(find.byIcon(Icons.chat_bubble_outline), findsWidgets);
    });
  });

  group('對話分析 v3（任務卡）：燈號＋判讀＋任務卡取代熱度與五種風格', () {
    Map<String, dynamic> readJson({
      String decision = 'send',
      List<Map<String, dynamic>>? planned,
      String? careMessage,
    }) =>
        {
          'guideVersion': 'v3.4',
          'decision': decision,
          'light': 'green',
          'judgment': decision == 'care' ? '' : '她有在接你的話，可以往前一步。',
          if (careMessage != null) 'careMessage': careMessage,
          'plannedCards': planned ??
              [
                {'slot': 1, 'task': 'accept', 'locked': false},
                {'slot': 2, 'task': 'push', 'locked': false},
                {'slot': 3, 'task': 'tension', 'locked': true},
              ],
        };
    Map<String, dynamic> cardJson(int slot, String task, String text) => {
          'slot': slot,
          'task': task,
          'method': 'reaction',
          'voice': 'default',
          'messages': [text],
          'hasInventedDetail': false,
          'hasBlank': false,
        };
    GuideV3Result finalResult({
      String decision = 'send',
      List<Map<String, dynamic>>? cards,
      String? careMessage,
    }) =>
        GuideV3Result.fromJson({
          'guideVersion': 'v3.4',
          'read': readJson(
            decision: decision,
            planned: decision == 'send' ? null : const [],
            careMessage: careMessage,
          ),
          'cards': cards ??
              [
                cardJson(1, 'accept', '那家我也想吃吃看'),
                cardJson(2, 'push', '週六下午一起去？我來找位子'),
              ],
          'partial': false,
          'usage': {
            'messagesUsed': decision == 'care' ? 0 : 1,
            'monthlyRemaining': 29,
            'dailyRemaining': 4,
            'tierUsed': 'free',
          },
        })!;

    /// 首次進頁的「長按訊息泡泡」提示會蓋住整頁，點擊前先關掉。
    Future<void> dismissEditCoachMark(WidgetTester tester) async {
      await tester.tap(find.text('知道了'));
      await tester.pump();
    }

    StreamingAnalysisState doneSeed(GuideV3Result result) =>
        StreamingAnalysisState(
          phase: StreamingAnalyzePhase.done,
          analysisRunId: 'run_v3',
          isGuideV3Run: true,
          guideV3Read: result.read,
          guideV3Cards: result.cards,
          guideV3Result: result,
        );

    testWidgets('完成：沒有熱度、五種風格、詳細分析；複製用伺服器 runId 記成效', (tester) async {
      final copied = <String>[];
      tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          copied.add((call.arguments as Map)['text'] as String);
        }
        return null;
      });
      addTearDown(() => tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null));
      final outcomes = MemoryCoachingOutcomeRepository();
      await _pumpScreen(
        tester,
        seed: doneSeed(finalResult()),
        outcomes: outcomes,
      );
      await dismissEditCoachMark(tester);

      expect(find.text('局面判讀'), findsOneWidget);
      expect(find.text('綠燈'), findsOneWidget);
      expect(find.text('接住'), findsOneWidget);
      expect(find.text('推進'), findsOneWidget);
      // 排卡第 3 張標 locked（伺服器改之前的免費結果）：不畫、不推升級（Eric 2026-10-19）。
      expect(find.textContaining('付費方案還有'), findsNothing);
      expect(find.text('帶張力'), findsNothing);
      expect(find.byKey(const ValueKey('analysis-reply-zone')), findsNothing);
      expect(find.byType(ReplyStyleCard), findsNothing);
      expect(find.textContaining('本次投入'), findsNothing);
      expect(find.text('本次分析使用 1 則・剩餘 29 則'), findsOneWidget);
      // 有卡時問教練只留底部一個次要入口（Eric 2026-10-18，見下面的主次測試）。
      expect(find.byKey(const Key('analysis_coach_cta')), findsNothing);

      await tester.ensureVisible(
        find.byKey(const ValueKey('guide-v3-card-1-copy')),
      );
      await tester.tap(find.byKey(const ValueKey('guide-v3-card-1-copy')));
      await tester.pump();
      expect(copied, ['那家我也想吃吃看']);
      final event = outcomes.listRecent().single;
      expect(event.id, 'analyze:$_conversationId:run_v3:v3:1:accept');
      expect(event.adviceType, 'v3:1:accept');
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(seconds: 1));
    });

    testWidgets('兩則一組（Eric 2026-10-18）：一則一則進剪貼簿，成效紀錄一張卡只記一次、記整張卡',
        (tester) async {
      final copied = <String>[];
      tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          copied.add((call.arguments as Map)['text'] as String);
        }
        return null;
      });
      addTearDown(() => tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null));
      final outcomes = MemoryCoachingOutcomeRepository();
      await _pumpScreen(
        tester,
        seed: doneSeed(finalResult(cards: [
          {
            ...cardJson(1, 'accept', ''),
            'messages': ['那家我也想吃吃看', '妳推薦哪道'],
          },
          cardJson(2, 'push', '週六下午一起去？我來找位子'),
        ])),
        outcomes: outcomes,
      );
      await dismissEditCoachMark(tester);

      final primary = find.byKey(const ValueKey('guide-v3-card-1-copy'));
      await tester.ensureVisible(primary);
      await tester.tap(primary);
      await tester.pump();
      await tester.tap(primary);
      await tester.pump();
      expect(copied, ['那家我也想吃吃看', '妳推薦哪道']);
      final event = outcomes.listRecent().single;
      expect(event.id, 'analyze:$_conversationId:run_v3:v3:1:accept');
      expect(event.suggestedMoveSummary, '那家我也想吃吃看\n妳推薦哪道');
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(seconds: 1));
    });

    testWidgets('改成我的（Eric 2026-10-18）：沒改字就複製，不標已改成你的、編的細節提醒照留；真的改了才標',
        (tester) async {
      final copied = <String>[];
      tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          copied.add((call.arguments as Map)['text'] as String);
        }
        return null;
      });
      addTearDown(() => tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null));
      await _pumpScreen(
        tester,
        seed: doneSeed(finalResult(cards: [
          {
            ...cardJson(1, 'accept', '我上週也剛去爬了七星山'),
            'method': 'invented',
            'hasInventedDetail': true,
          },
          cardJson(2, 'push', '週六下午一起去？我來找位子'),
        ])),
      );
      await dismissEditCoachMark(tester);

      Future<void> editAndCopy({String? newText}) async {
        final edit = find.byKey(const ValueKey('guide-v3-card-1-edit'));
        await tester.ensureVisible(edit);
        await tester.tap(edit);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 600));
        if (newText != null) {
          await tester.enterText(
            find.byKey(const ValueKey('guide-v3-edit-field-0')),
            newText,
          );
          await tester.pump();
        }
        await tester.tap(find.byKey(const ValueKey('guide-v3-edit-copy')));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 600));
      }

      await editAndCopy();
      expect(copied, ['我上週也剛去爬了七星山']);
      expect(find.text('已改成你的'), findsNothing);
      expect(find.text('有編的細節，請改成你的'), findsOneWidget);

      await editAndCopy(newText: '我上週也去爬了陽明山');
      expect(copied.last, '我上週也去爬了陽明山');
      expect(find.text('已改成你的'), findsOneWidget);
      expect(find.text('有編的細節，請改成你的'), findsNothing);
      // 兩次複製各有一則提示，排隊顯示：一格一格等到都收掉再結束。
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(seconds: 1));
      }
    });

    testWidgets('回饋（Eric 2026-10-18）：v3 結果的倒讚用 v3 的分類', (tester) async {
      await _pumpScreen(tester, seed: doneSeed(finalResult()));
      await dismissEditCoachMark(tester);
      tester
          .widget<IconButton>(
            find.widgetWithIcon(IconButton, Icons.thumb_down_outlined),
          )
          .onPressed!();
      await tester.pump();

      for (final label in ['判斷不準', '像在考她', '編了我的事', '太軟有客服感', '其他']) {
        expect(find.text(label), findsOneWidget);
      }
      for (final label in ['太直接', '不自然', '回覆太長', '不符合我的風格']) {
        expect(find.text(label), findsNothing);
      }
    });

    testWidgets('串流中：第一張卡已能複製，還沒到的卡顯示正在寫，不顯示大的載入動畫', (tester) async {
      final outcomes = MemoryCoachingOutcomeRepository();
      final read = GuideV3Read.fromJson(readJson())!;
      final first = GuideV3Card.fromJson(cardJson(1, 'accept', '那家我也想吃吃看'))!;
      await _pumpScreen(
        tester,
        seed: StreamingAnalysisState(
          phase: StreamingAnalyzePhase.streamingReport,
          analysisRunId: 'run_v3',
          isGuideV3Run: true,
          guideV3Read: read,
          guideV3Cards: [first],
        ),
        outcomes: outcomes,
      );
      await dismissEditCoachMark(tester);

      expect(find.byType(StreamingAnalysisLoader), findsNothing);
      expect(find.byKey(const ValueKey('guide-v3-pending-2')), findsOneWidget);
      expect(find.byKey(const ValueKey('guide-v3-partial-note')), findsNothing);
      // 沒有鎖卡區塊與升級（免費也看全部的卡，Eric 2026-10-19）。
      expect(
        find.byKey(const ValueKey('guide-v3-locked-block')),
        findsNothing,
      );
      expect(find.text('看方案'), findsNothing);

      await tester.ensureVisible(
        find.byKey(const ValueKey('guide-v3-card-1-copy')),
      );
      await tester.tap(find.byKey(const ValueKey('guide-v3-card-1-copy')));
      await tester.pump();
      expect(
        outcomes.listRecent().single.id,
        'analyze:$_conversationId:run_v3:v3:1:accept',
      );
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(seconds: 1));
    });

    // ---- 任務卡「再調一下」（#128）：入口條件與從卡片一路到面板 ----

    const owner = '11111111-1111-4111-8111-111111111111';

    /// 現在登入的帳號（分析紀錄的擁有者跟著它）；null＝沒登入。
    List<Override> signedInAs(String? userId) => [
          analysisRecordOwnerProvider.overrideWithValue(userId),
          guideV3RefineCurrentUserIdProvider.overrideWithValue(() => userId),
        ];

    /// 帶再調欄位（問句額度、問句數）的卡；沒有這兩個欄位的舊卡不給入口（規格 2.4）。
    Map<String, dynamic> refinableCardJson(
      int slot,
      String task,
      String text, {
      int questionCount = 0,
    }) =>
        {
          ...cardJson(slot, task, text),
          'questionBudget': 1,
          'questionCount': questionCount,
        };

    GuideV3Result refinableResult() => finalResult(cards: [
          refinableCardJson(1, 'accept', '那家我也想吃吃看'),
          refinableCardJson(2, 'push', '週六下午一起去？我來找位子', questionCount: 1),
        ]);

    testWidgets('再調一下（#128）：最終結果每張送到、帶再調欄位的卡各一個入口；沒有欄位的舊卡、鎖住的卡沒有',
        (tester) async {
      await _pumpScreen(
        tester,
        seed: doneSeed(finalResult(cards: [
          refinableCardJson(1, 'accept', '那家我也想吃吃看'),
          cardJson(2, 'push', '週六下午一起去？我來找位子'),
        ])),
        extraOverrides: signedInAs(owner),
      );
      await dismissEditCoachMark(tester);
      await tester.ensureVisible(
        find.byKey(const ValueKey('guide-v3-card-2-copy')),
      );
      expect(
        find.byKey(const ValueKey('guide-v3-card-1-refine')),
        findsOneWidget,
      );
      // 舊快照的卡沒有問句欄位：沒有入口（卡照樣能複製）。
      expect(
        find.byKey(const ValueKey('guide-v3-card-2-refine')),
        findsNothing,
      );
      expect(
          find.byKey(const ValueKey('guide-v3-card-2-copy')), findsOneWidget);
      // 第 3 張是鎖住的（沒送到）：沒有入口。
      expect(
        find.byKey(const ValueKey('guide-v3-card-3-refine')),
        findsNothing,
      );
    });

    testWidgets('再調一下入口打開了（規格 3.9）；草稿潤飾入口照舊', (tester) async {
      expect(kGuideV3CardRefineEnabled, isTrue);
      await _pumpScreen(
        tester,
        seed: doneSeed(refinableResult()),
        extraOverrides: signedInAs(owner),
      );
      await dismissEditCoachMark(tester);
      expect(find.text('再調一下'), findsWidgets);
      expect(find.byKey(const ValueKey('draft-polish-entry')), findsOneWidget);
    });

    // 每一種情況各自從頭開一個畫面（同一個測試裡重開會沿用上一個畫面的狀態）。
    for (final (label, seed, conversation, overrides) in <(
      String,
      StreamingAnalysisState Function(),
      Conversation? Function(),
      List<Override> Function(),
    )>[
      (
        '沒有 v3RunId 的舊紀錄',
        () {
          final result = refinableResult();
          return StreamingAnalysisState(
            phase: StreamingAnalyzePhase.done,
            isGuideV3Run: true,
            guideV3Read: result.read,
            guideV3Cards: result.cards,
            guideV3Result: result,
          );
        },
        () => null,
        () => signedInAs(owner),
      ),
      (
        '沒登入',
        () => doneSeed(refinableResult()),
        () => null,
        () => signedInAs(null),
      ),
      (
        '對話是別的帳號的',
        () => doneSeed(refinableResult()),
        () => _conversation(ownerUserId: 'someone-else'),
        () => signedInAs(owner),
      ),
      (
        '分析紀錄是這個帳號的，但現在登入的是別人',
        () => doneSeed(refinableResult()),
        () => null,
        () => [
              analysisRecordOwnerProvider.overrideWithValue(owner),
              guideV3RefineCurrentUserIdProvider
                  .overrideWithValue(() => 'someone-else'),
            ],
      ),
    ]) {
      testWidgets('再調一下：$label，沒有入口（規格 3.2、3.4）', (tester) async {
        await _pumpScreen(
          tester,
          seed: seed(),
          conversation: conversation(),
          extraOverrides: overrides(),
        );
        await tester.ensureVisible(
          find.byKey(const ValueKey('guide-v3-card-2-copy')),
        );
        expect(
          find.byKey(const ValueKey('guide-v3-card-2-copy')),
          findsOneWidget,
        );
        for (final slot in [1, 2]) {
          expect(
            find.byKey(ValueKey('guide-v3-card-$slot-refine')),
            findsNothing,
          );
        }
      });
    }

    testWidgets('再調一下：入口出現之後對話被指給別的帳號，按下去不開面板（按的當下再核對一次）', (tester) async {
      final conversation = _conversation();
      await _pumpScreen(
        tester,
        seed: doneSeed(refinableResult()),
        conversation: conversation,
        extraOverrides: [
          ...signedInAs(owner),
          analysisRunPreparerProvider.overrideWithValue(
            AnalysisRunPreparer(
              memory: _NoopConversationMemory(),
              resolvePartnerSummary: (_) => null,
              resolveEffectiveStyleContext: (_) => null,
            ),
          ),
        ],
      );
      await dismissEditCoachMark(tester);
      final entry = find.byKey(const ValueKey('guide-v3-card-2-refine'));
      await tester.ensureVisible(entry);
      expect(entry, findsOneWidget);
      conversation.ownerUserId = 'someone-else';
      await tester.tap(entry);
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('guide-v3-refine-count')), findsNothing);
    });

    testWidgets('再調一下：從卡片打開面板，按「先不約」拿到新的一版、次數更新；按「用這一版」卡片換成那一版、寫進有效任務',
        (tester) async {
      final copied = <String>[];
      tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          copied.add((call.arguments as Map)['text'] as String);
        }
        return null;
      });
      addTearDown(() => tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null));
      // 測試裡沒有登入的 Supabase 帳號，同意存在裝置那一把。
      SharedPreferences.setMockInitialValues({
        AiDataSharingConsent.optimizeReplayConsentKey: true,
      });

      final store = InMemoryGuideV3CardRefineStore();
      final sent = <GuideV3RefineRequest>[];
      final today = guideV3RefineUtcDay(DateTime.now());
      final coordinator = GuideV3CardRefineCoordinator(
        records: store,
        drafts: ReplyRefineDraftAdapter(store: InMemoryReplyRefineDraftStore()),
        send: (request, {stillWanted}) async {
          sent.add(request);
          final body = <String, dynamic>{
            'optimizedMessage': {
              'original': request.userDraft,
              'optimized': '週六下午我會在那附近，順路的話跟妳說',
              'reason': '',
            },
            'guideV3CardChecked': true,
            'usage': {
              'quotaReason': 'refine_free_daily',
              'refineFreeRemaining': 7,
              'refineFreeDayUtc': today,
            },
          };
          return GuideV3RefineHttpSuccess(
            body: body,
            result: AnalysisResult.fromJson(body),
          );
        },
        session: GuideV3RefineSession(),
        newRequestId: () => '123e4567-e89b-42d3-a456-426614174abc',
        currentUserId: () => owner,
      );

      await _pumpScreen(
        tester,
        seed: doneSeed(refinableResult()),
        extraOverrides: [
          ...signedInAs(owner),
          guideV3CardRefineCoordinatorProvider.overrideWithValue(coordinator),
          analysisRunPreparerProvider.overrideWithValue(
            AnalysisRunPreparer(
              memory: _NoopConversationMemory(),
              resolvePartnerSummary: (_) => null,
              resolveEffectiveStyleContext: (_) => null,
            ),
          ),
        ],
      );
      await dismissEditCoachMark(tester);
      final entry = find.byKey(const ValueKey('guide-v3-card-2-refine'));
      await tester.ensureVisible(entry);
      await tester.tap(entry);
      await tester.pumpAndSettle();

      expect(find.text('這張卡還能調 3 次・今天前 10 次免費'), findsOneWidget);
      // 推進卡、有問句：先不約、短一點、自然一點、不要問；沒有更直接、更幽默。
      for (final quick in [
        GuideV3RefineQuick.noInvite,
        GuideV3RefineQuick.shorter,
        GuideV3RefineQuick.natural,
        GuideV3RefineQuick.noQuestion,
      ]) {
        expect(
          find.byKey(ValueKey('guide-v3-refine-quick-${quick.wire}')),
          findsOneWidget,
          reason: quick.wire,
        );
      }
      expect(find.text('更直接'), findsNothing);

      await tester
          .tap(find.byKey(const ValueKey('guide-v3-refine-quick-no_invite')));
      await tester.pumpAndSettle();

      final request = sent.single;
      expect(request.quick, GuideV3RefineQuick.noInvite);
      expect(request.refineInstruction, '先不約');
      expect(request.expectedUserId, owner);
      expect(request.userDraft, '週六下午一起去？我來找位子');
      expect(request.spec.task, 'push');
      expect(request.spec.questionCount, 1);
      expect(find.text('這張卡還能調 2 次・今天還有 7 次免費'), findsOneWidget);
      expect(find.text('週六下午我會在那附近，順路的話跟妳說'), findsWidgets);

      await tester.tap(find.byKey(const ValueKey('guide-v3-refine-adopt')));
      await tester.pumpAndSettle();
      expect(find.text('這張卡還能調 2 次・今天還有 7 次免費'), findsNothing);
      expect(find.text('週六下午我會在那附近，順路的話跟妳說'), findsWidgets);
      expect(find.text(guideV3RefinedLabel), findsOneWidget);
      expect(copied, ['週六下午我會在那附近，順路的話跟妳說']);
      final record = await store.load(
        const GuideV3CardIdentity(
          ownerUserId: owner,
          conversationId: _conversationId,
          runId: 'run_v3',
          slot: 2,
          task: 'push',
        ),
      );
      expect(record?.successCount, 1);
      expect(record?.effectiveTask, 'accept');
      // 複製的提示排隊顯示：一格一格等到收掉再結束。
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(seconds: 1));
      }
    });

    testWidgets('再調一下：還在串流時不給（卡已經能複製）', (tester) async {
      final read = GuideV3Read.fromJson(readJson())!;
      final first = GuideV3Card.fromJson(cardJson(1, 'accept', '那家我也想吃吃看'))!;
      await _pumpScreen(
        tester,
        seed: StreamingAnalysisState(
          phase: StreamingAnalyzePhase.streamingReport,
          analysisRunId: 'run_v3',
          isGuideV3Run: true,
          guideV3Read: read,
          guideV3Cards: [first],
        ),
      );
      expect(
          find.byKey(const ValueKey('guide-v3-card-1-copy')), findsOneWidget);
      expect(
          find.byKey(const ValueKey('guide-v3-card-1-refine')), findsNothing);
    });

    testWidgets('續看重組的免費結果沒有 tierUsed：升級後照樣提示重新整理完整卡片', (tester) async {
      final recovered = GuideV3Result.fromJson({
        'guideVersion': 'v3.4',
        'read': readJson(),
        'cards': [cardJson(1, 'accept', '那家我也想吃吃看')],
        'partial': true,
        'recovered': true,
        // run_shape.ts 的重組結果只有這兩個欄位。
        'usage': {'messagesUsed': 1, 'shouldChargeQuota': true},
      })!;
      await _pumpScreen(
        tester,
        seed: doneSeed(recovered),
        extraOverrides: [
          subscriptionProvider.overrideWith(
            (ref) => _PremiumSubscriptionNotifier(),
          ),
        ],
      );
      expect(
        find.byKey(const ValueKey('guide-v3-upgrade-refresh')),
        findsOneWidget,
      );
      expect(find.text('連線中斷過，先給你已經寫好的卡。'), findsOneWidget);
    });

    testWidgets('關心：只有關心文案，沒有問教練、潤飾與扣費行', (tester) async {
      await _pumpScreen(
        tester,
        seed: doneSeed(finalResult(
          decision: 'care',
          cards: const [],
          careMessage: '先把安全放在第一位。',
        )),
      );
      expect(find.text('先關心安全'), findsOneWidget);
      expect(find.text('先把安全放在第一位。'), findsOneWidget);
      expect(find.byKey(const Key('analysis_coach_cta')), findsNothing);
      expect(find.textContaining('本次分析使用'), findsNothing);
      expect(find.text('潤飾草稿'), findsNothing);
      expect(find.text('問教練：我現在該怎麼做？'), findsNothing);
      expect(find.text('這個建議有幫助嗎？'), findsNothing);
      expect(find.text('分析新片段'), findsOneWidget);
    });

    // ── 對話分析 v3 安全與規格修正（Eric 2026-10-18） ──
    testWidgets('涉及未成年：跟關心同一條路，只有固定說明，沒有問教練、潤飾、回饋與扣費行', (tester) async {
      const message = '看起來對話裡有人未滿 18 歲或還在讀國中、高中，這類對話我們不提供回覆建議。這次不扣額度。';
      final minor = GuideV3Result.fromJson({
        'guideVersion': 'v3.5',
        'read': {
          'guideVersion': 'v3.5',
          'decision': 'care',
          'light': null,
          'judgment': '',
          'careMessage': message,
          'careKind': 'minor',
          'plannedCards': const [],
        },
        'cards': const [],
        'partial': false,
        'usage': {
          'messagesUsed': 0,
          'monthlyRemaining': 29,
          'dailyRemaining': 4,
        },
      })!;
      await _pumpScreen(tester, seed: doneSeed(minor));
      expect(find.text('這段不提供建議'), findsOneWidget);
      expect(find.text(message), findsOneWidget);
      expect(find.byKey(const Key('analysis_coach_cta')), findsNothing);
      expect(find.textContaining('本次分析使用'), findsNothing);
      expect(find.byKey(const ValueKey('draft-polish-entry')), findsNothing);
      expect(find.text('問教練：我現在該怎麼做？'), findsNothing);
      expect(find.text('這個建議有幫助嗎？'), findsNothing);
      expect(find.text('分析新片段'), findsOneWidget);
    });

    GuideV3Result noSendResult(String decision) => GuideV3Result.fromJson({
          'guideVersion': 'v3.5',
          'read': {
            'guideVersion': 'v3.5',
            'decision': decision,
            'light': 'red',
            'judgment': '球在她那邊，先等她。',
            if (decision == 'hold') 'waitFor': '等她回你，再看她怎麼接',
            'plannedCards': const [],
          },
          'cards': const [],
          'partial': false,
          // 先別回、停跟出卡一樣照字數扣（Eric 2026-10-19 照 Bruce 改回）；扣費行照伺服器
          // 送來的則數寫，App 不自己算。
          'usage': {
            'messagesUsed': 3,
            'monthlyRemaining': 27,
            'dailyRemaining': 2,
          },
        })!;

    testWidgets('先別回：沒有潤飾入口，改成一行小字「還是想回？先問教練」，點了直達問教練；扣費行照伺服器的則數',
        (tester) async {
      CoachChatAnalysisSnapshot? snapshot;
      await _pumpScreen(
        tester,
        seed: doneSeed(noSendResult('hold')),
        extraRoutes: [
          GoRoute(
            path: '/coach',
            builder: (_, state) {
              snapshot = state.extra as CoachChatAnalysisSnapshot?;
              return const Text('coach-route');
            },
          ),
        ],
      );
      await dismissEditCoachMark(tester);
      expect(find.text('先別回'), findsOneWidget);
      expect(find.byKey(const ValueKey('draft-polish-entry')), findsNothing);
      expect(find.text('我已有草稿，幫我修自然'), findsNothing);
      expect(find.textContaining('還不確定該不該回'), findsNothing);
      expect(find.text('本次分析使用 3 則・剩餘 27 則'), findsOneWidget);
      final link = find.byKey(const ValueKey('guide-v3-hold-coach-link'));
      expect(find.text('還是想回？先問教練'), findsOneWidget);
      await tester.ensureVisible(link);
      await tester.tap(link);
      await tester.pumpAndSettle();
      expect(find.text('coach-route'), findsOneWidget);
      expect(snapshot!.summary, '球在她那邊，先等她。');
      expect(snapshot!.nextStep, '等她回你，再看她怎麼接');
    });

    testWidgets('停：潤飾入口與小字連結都沒有；扣費行照伺服器的則數', (tester) async {
      await _pumpScreen(tester, seed: doneSeed(noSendResult('stop')));
      expect(find.text('先停在這裡'), findsOneWidget);
      expect(find.byKey(const ValueKey('draft-polish-entry')), findsNothing);
      expect(find.text('我已有草稿，幫我修自然'), findsNothing);
      expect(find.textContaining('還不確定該不該回'), findsNothing);
      expect(
        find.byKey(const ValueKey('guide-v3-hold-coach-link')),
        findsNothing,
      );
      expect(find.text('本次分析使用 3 則・剩餘 27 則'), findsOneWidget);
    });

    testWidgets('出卡：潤飾入口照舊，沒有先別回的小字連結', (tester) async {
      await _pumpScreen(tester, seed: doneSeed(finalResult()));
      expect(find.byKey(const ValueKey('draft-polish-entry')), findsOneWidget);
      expect(
        find.byKey(const ValueKey('guide-v3-hold-coach-link')),
        findsNothing,
      );
    });

    // ── 結果頁主次（Eric 2026-10-18）：有卡時主角是複製卡片 ──
    testWidgets('有卡：問教練只出現一次，是底部的次要文字鈕，點了照樣直達問教練', (tester) async {
      CoachChatAnalysisSnapshot? snapshot;
      await _pumpScreen(
        tester,
        seed: doneSeed(finalResult()),
        extraRoutes: [
          GoRoute(
            path: '/coach',
            builder: (_, state) {
              snapshot = state.extra as CoachChatAnalysisSnapshot?;
              return const Text('coach-route');
            },
          ),
        ],
      );
      await dismissEditCoachMark(tester);

      expect(find.byKey(const Key('analysis_coach_cta')), findsNothing);
      expect(find.text('問教練：我現在該怎麼做？'), findsNothing);
      final coach = find.byKey(const ValueKey('analysis-continuation-coach'));
      expect(coach, findsOneWidget);
      expect(tester.widget(coach), isA<TextButton>());
      expect(find.widgetWithText(TextButton, '問教練'), findsOneWidget);
      expect(find.text('分析新片段'), findsOneWidget);
      // 跟分析新片段排成一列；兩顆都至少 44 高。
      final newFragment = find.widgetWithText(OutlinedButton, '分析新片段');
      expect(tester.getCenter(coach).dy, tester.getCenter(newFragment).dy);
      expect(tester.getSize(coach).height, greaterThanOrEqualTo(44));
      expect(tester.getSize(newFragment).height, greaterThanOrEqualTo(44));

      await tester.tap(coach);
      await tester.pumpAndSettle();
      expect(find.text('coach-route'), findsOneWidget);
      expect(snapshot!.summary, '她有在接你的話，可以往前一步。');
    });

    /// 免費方案的結果：排卡裡沒標 locked 的都送到。
    GuideV3Result freeResult(List<Map<String, dynamic>> planned) =>
        GuideV3Result.fromJson({
          'guideVersion': 'v3.5',
          'read': {...readJson(), 'plannedCards': planned},
          'cards': [
            for (final plan in planned)
              if (plan['locked'] != true)
                cardJson(
                  plan['slot'] as int,
                  plan['task'] as String,
                  '第 ${plan['slot']} 張的句子',
                ),
          ],
          'partial': false,
          'usage': {
            'messagesUsed': 3,
            'monthlyRemaining': 27,
            'dailyRemaining': 12,
            'tierUsed': 'free',
          },
        })!;
    const fiveTasks = ['accept', 'push', 'tension', 'tension', 'push'];

    testWidgets('免費也看全部的卡（Bruce PR #97，Eric 2026-10-19）：伺服器送幾張就畫幾張，沒有鎖卡區塊與看方案',
        (tester) async {
      await _pumpScreen(
        tester,
        seed: doneSeed(freeResult([
          for (var i = 0; i < fiveTasks.length; i++)
            {'slot': i + 1, 'task': fiveTasks[i], 'locked': false},
        ])),
      );
      await dismissEditCoachMark(tester);
      for (var slot = 1; slot <= fiveTasks.length; slot++) {
        expect(find.byKey(ValueKey('guide-v3-card-$slot')), findsOneWidget,
            reason: 'slot $slot');
      }
      expect(
        find.byKey(const ValueKey('guide-v3-locked-block')),
        findsNothing,
      );
      expect(find.textContaining('付費方案還有'), findsNothing);
      expect(find.text('看方案'), findsNothing);
    });

    testWidgets('舊快照：伺服器改之前存的免費結果，後 3 張標 locked、沒寫；不畫、不推升級、不算比較少',
        (tester) async {
      await _pumpScreen(
        tester,
        seed: doneSeed(freeResult([
          for (var i = 0; i < fiveTasks.length; i++)
            {'slot': i + 1, 'task': fiveTasks[i], 'locked': i >= 2},
        ])),
      );
      await dismissEditCoachMark(tester);
      expect(find.byKey(const ValueKey('guide-v3-card-1')), findsOneWidget);
      expect(find.byKey(const ValueKey('guide-v3-card-2')), findsOneWidget);
      expect(find.byKey(const ValueKey('guide-v3-card-3')), findsNothing);
      expect(
        find.byKey(const ValueKey('guide-v3-locked-block')),
        findsNothing,
      );
      expect(find.textContaining('付費方案還有'), findsNothing);
      expect(find.text('看方案'), findsNothing);
      expect(find.byKey(const ValueKey('guide-v3-partial-note')), findsNothing);
    });

    testWidgets('第一張卡標「AI 推薦」，卡片列表上面一行推薦理由（Bruce PR #97，Eric 2026-10-19）',
        (tester) async {
      await _pumpScreen(tester, seed: doneSeed(finalResult()));
      await dismissEditCoachMark(tester);

      expect(
        find.descendant(
          of: find.byKey(const ValueKey('guide-v3-card-1')),
          matching: find.text('AI 推薦'),
        ),
        findsOneWidget,
      );
      expect(find.text('AI 推薦'), findsOneWidget);
      expect(
        find.text('AI 推薦理由：先接她剛說的話，\n讓她知道你有在聽。'),
        findsOneWidget,
      );
    });

    testWidgets('先別回沒有卡：不出「AI 推薦」與推薦理由', (tester) async {
      await _pumpScreen(tester, seed: doneSeed(noSendResult('hold')));
      expect(find.text('AI 推薦'), findsNothing);
      expect(find.textContaining('AI 推薦理由'), findsNothing);
    });

    testWidgets('沒有卡（先別回、出卡但一張都沒送到）：問教練照舊是醒目的入口', (tester) async {
      await _pumpScreen(tester, seed: doneSeed(noSendResult('hold')));
      expect(find.byKey(const Key('analysis_coach_cta')), findsOneWidget);
      expect(find.text('問教練：我現在該怎麼做？'), findsOneWidget);
      expect(
        find.byKey(const ValueKey('analysis-continuation-coach')),
        findsNothing,
      );

      await _pumpScreen(
        tester,
        seed: doneSeed(finalResult(cards: const [])),
      );
      expect(find.byKey(const Key('analysis_coach_cta')), findsOneWidget);
      expect(find.text('問教練：我現在該怎麼做？'), findsOneWidget);
    });
  });

  // 額度提示與付費頁入口（Eric 2026-10-18）：數字照常數算，額度用完的入口用額度大標。
  group('額度用完', () {
    StreamingAnalysisState quotaFailed() => const StreamingAnalysisState(
          phase: StreamingAnalyzePhase.failedBeforeRecommendation,
          recommendationPreviewErrorCode: 'DAILY_LIMIT_EXCEEDED',
          recommendationPreviewErrorMessage: '今日額度已用完',
          quotaExceeded: QuotaExceededInfo(
            isMonthly: false,
            remaining: 3,
            quotaNeeded: 10,
          ),
        );
    List<RouteBase> paywallRoute() => [
          GoRoute(
            path: '/paywall',
            // 跟 lib/app/routes.dart 一樣從 extra 取入口。
            builder: (_, state) => PaywallScreen(
              entry: PaywallEntry.fromRouteExtra(state.extra),
            ),
          ),
        ];
    final paywallOverrides = <Override>[
      subscriptionScreenRefreshProvider.overrideWithValue(() async {}),
    ];

    testWidgets('免費用戶的升級卡多一行 Starter 的量；點查看方案開付費頁的額度大標', (tester) async {
      await _pumpScreen(
        tester,
        seed: quotaFailed(),
        extraRoutes: paywallRoute(),
        extraOverrides: paywallOverrides,
      );
      expect(find.byType(QuotaExceededUpgradeCard), findsOneWidget);
      expect(find.text(starterCapacityLine()), findsOneWidget);

      // 片段還能改：先關掉「長按訊息泡泡」的提示才點得到。
      final gotIt = find.text('知道了');
      if (gotIt.evaluate().isNotEmpty) {
        await tester.tap(gotIt);
        await tester.pump();
      }
      final viewPlans = find.text('查看方案');
      await tester.ensureVisible(viewPlans);
      await tester.tap(viewPlans);
      await tester.pumpAndSettle();
      // 剩 3 則、需要 10 則：是「不夠」不是「用完」；免費用戶升級後每天能用更多。
      expect(
        find.text(
          PaywallEntry.dailyQuotaShort.headlineFor(SubscriptionTierHelper.free),
        ),
        findsOneWidget,
      );
    });

    testWidgets('已經是付費方案：升級卡不寫 Starter 的量', (tester) async {
      await _pumpScreen(
        tester,
        seed: quotaFailed(),
        extraOverrides: [
          subscriptionProvider.overrideWith(
            (ref) => _PremiumSubscriptionNotifier(),
          ),
        ],
      );
      expect(find.byType(QuotaExceededUpgradeCard), findsOneWidget);
      expect(find.text(starterCapacityLine()), findsNothing);
    });

    testWidgets('分析途中撞到額度（429）：自動打開付費頁，大標是額度用完那一句', (tester) async {
      late _SeededStreamingAnalyzeNotifier notifier;
      await _pumpScreen(
        tester,
        seed: const StreamingAnalysisState.idle(),
        onNotifier: (created) => notifier = created,
        extraRoutes: paywallRoute(),
        extraOverrides: paywallOverrides,
      );
      final gotIt = find.text('知道了');
      if (gotIt.evaluate().isNotEmpty) {
        await tester.tap(gotIt);
        await tester.pump();
      }

      notifier.emit(quotaFailed());
      await tester.pumpAndSettle();
      expect(
        find.text(
          PaywallEntry.dailyQuotaShort.headlineFor(SubscriptionTierHelper.free),
        ),
        findsOneWidget,
      );
    });

    testWidgets('Essential 今天用完（主審 r1 P2-3）：付費頁不承諾升級，只說每天早上 8 點恢復',
        (tester) async {
      late _SeededStreamingAnalyzeNotifier notifier;
      await _pumpScreen(
        tester,
        seed: const StreamingAnalysisState.idle(),
        onNotifier: (created) => notifier = created,
        extraRoutes: paywallRoute(),
        extraOverrides: [
          ...paywallOverrides,
          subscriptionProvider.overrideWith(
            (ref) => _PremiumSubscriptionNotifier(),
          ),
        ],
      );
      final gotIt = find.text('知道了');
      if (gotIt.evaluate().isNotEmpty) {
        await tester.tap(gotIt);
        await tester.pump();
      }

      notifier.emit(const StreamingAnalysisState(
        phase: StreamingAnalyzePhase.failedBeforeRecommendation,
        recommendationPreviewErrorCode: 'DAILY_LIMIT_EXCEEDED',
        recommendationPreviewErrorMessage: '今日額度已用完',
        quotaExceeded: QuotaExceededInfo(
          isMonthly: false,
          remaining: 0,
          quotaNeeded: 10,
        ),
      ));
      await tester.pumpAndSettle();
      final headline = PaywallEntry.dailyQuotaUsedUp.headlineFor(
        SubscriptionTierHelper.essential,
      );
      expect(find.text(headline), findsOneWidget);
      expect(headline, isNot(contains('升級')));
    });
  });

  group('空片段起始畫面', () {
    testWidgets('截圖小提醒、選圖入口與價值主張', (tester) async {
      await _pumpScreen(
        tester,
        seed: StreamingAnalysisState(phase: StreamingAnalyzePhase.idle),
        conversation: _conversation(messages: const []),
      );

      expect(find.text('還沒有訊息'), findsOneWidget);
      expect(
        find.text('先上傳 1–3 張聊天截圖，確認文字後作為本次片段。'),
        findsOneWidget,
      );
      expect(find.byType(ImagePickerWidget), findsOneWidget);
      expect(find.text('截圖小提醒'), findsOneWidget);
      expect(find.text('請保留標題列、訊息泡泡與前後文'), findsOneWidget);
      expect(find.text('每張建議 15 則內；過長可拆成 2-3 張'), findsOneWidget);
      expect(
        find.text('AI 會分析對方投入度、讀懂語意，教你最適合的回覆方式'),
        findsOneWidget,
      );
      expect(
          find.byKey(const ValueKey('analysis-source-pill')), findsOneWidget);
    });
  });
}
