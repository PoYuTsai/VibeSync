import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:vibesync/features/conversation/domain/entities/conversation.dart';
import 'package:vibesync/features/partner/data/repositories/partner_repository.dart';
import 'package:vibesync/features/partner/domain/entities/partner.dart';
import 'package:vibesync/features/partner/domain/extensions/partner_aggregates.dart';
import 'package:vibesync/features/partner/presentation/providers/partner_providers.dart';
import 'package:vibesync/features/partner/presentation/screens/partner_list_screen.dart';
import 'package:vibesync/features/partner/presentation/widgets/getting_started_checklist.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_feature_entries.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_hero_card.dart';
import 'package:vibesync/features/partner/presentation/widgets/partner_list_card.dart';
import 'package:vibesync/features/analysis_history/domain/entities/analysis_history_event.dart';
import 'package:vibesync/features/follow_up_notification/data/follow_up_opt_in_store.dart';
import 'package:vibesync/features/follow_up_notification/data/providers/follow_up_notification_service.dart';
import 'package:vibesync/features/follow_up_notification/domain/follow_up_opt_in.dart';
import 'package:vibesync/features/report/data/providers/report_providers.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/presentation/widgets/home_quota_strip.dart';
import 'package:vibesync/features/user_profile/data/providers/user_profile_providers.dart';
import 'package:vibesync/features/user_profile/domain/entities/user_profile.dart';

Partner _p(String id, String name) => Partner(
      id: id,
      name: name,
      createdAt: DateTime(2026, 4, 20),
      updatedAt: DateTime(2026, 4, 20),
      ownerUserId: 'u1',
    );

PartnerAggregateView _agg({
  int rounds = 0,
  int? heat,
  List<String> interests = const [],
  List<String> traits = const [],
  DateTime? lastInteraction,
}) =>
    PartnerAggregateView(
      unionInterests: interests,
      unionTraits: traits,
      unionNotes: null,
      latestHeat: heat,
      totalRounds: rounds,
      totalMessages: 0,
      lastInteraction: lastInteraction,
    );

Conversation _conv(String id, String partnerId) => Conversation(
      id: id,
      name: 'c-$id',
      ownerUserId: 'u1',
      createdAt: DateTime(2026, 4, 20),
      updatedAt: DateTime(2026, 4, 20),
      messages: const [],
      partnerId: partnerId,
    );

/// Seeded subscription notifier（my_report_screen_test idiom）：首頁掛了
/// HomeQuotaStrip 後，測試一律用 seeded 訂閱態＋no-op 刷新保持封閉。
class _SeededSubscriptionNotifier extends SubscriptionNotifier {
  _SeededSubscriptionNotifier(SubscriptionState seed) {
    state = seed;
  }
}

class _NullUserProfileController extends UserProfileController {
  @override
  Future<UserProfile?> build() async => null;
}

class _FakeOptInStore extends FollowUpOptInStore {
  @override
  FollowUpOptIn read() => FollowUpOptIn.unknown;

  @override
  Future<void> write(FollowUpOptIn value) async {}
}

/// 首頁掛了 QuotaStrip＋起步清單後，測試一律 seed 這批訊號 provider
/// 保持封閉（不碰 Supabase／Hive）。
List<Override> _subscriptionOverrides({
  SubscriptionState seed = const SubscriptionState(),
}) =>
    [
      subscriptionProvider
          .overrideWith((_) => _SeededSubscriptionNotifier(seed)),
      subscriptionScreenRefreshProvider.overrideWithValue(() async {}),
      userProfileControllerProvider
          .overrideWith(_NullUserProfileController.new),
      analysisHistoryEventsProvider.overrideWithValue(
        const <AnalysisHistoryEvent>[],
      ),
      followUpOptInStoreProvider.overrideWithValue(_FakeOptInStore()),
    ];

List<Override> _partnerOverrides(int count) {
  final partners = [
    for (var i = 0; i < count; i++) _p('p$i', 'Person ${i + 1}'),
  ];

  return [
    partnerListProvider.overrideWith((_) => partners),
    for (final partner in partners) ...[
      partnerAggregateProvider(partner.id).overrideWith((_) => _agg()),
      conversationsByPartnerProvider(
        partner.id,
      ).overrideWith((_) => const <Conversation>[]),
    ],
  ];
}

Widget _screen({required List<Override> overrides}) => ProviderScope(
      overrides: [..._subscriptionOverrides(), ...overrides],
      child: const MaterialApp(
        home: MediaQuery(
          data: MediaQueryData(disableAnimations: true),
          child: Scaffold(body: PartnerListScreen()),
        ),
      ),
    );

/// GoRouter harness：＋與分析聊天會 context.push／開面板，導覽要有真的路由
/// 可以落地。
Widget _routedScreen({required List<Override> overrides}) => ProviderScope(
      overrides: [..._subscriptionOverrides(), ...overrides],
      child: MaterialApp.router(
        routerConfig: GoRouter(
          initialLocation: '/',
          routes: [
            GoRoute(
              path: '/',
              builder: (_, __) => const MediaQuery(
                data: MediaQueryData(disableAnimations: true),
                child: Scaffold(body: PartnerListScreen()),
              ),
            ),
            GoRoute(
              path: '/partner/new',
              builder: (_, state) => Scaffold(
                body: Text(
                  'partner-new-screen '
                  'next=${state.uri.queryParameters['next']}',
                ),
              ),
            ),
            GoRoute(
              path: '/practice-collection',
              builder: (_, __) =>
                  const Scaffold(body: Text('practice-collection-screen')),
            ),
          ],
        ),
      ),
    );

void main() {
  testWidgets('empty state renders without partner cards', (t) async {
    await t.pumpWidget(
      _screen(
        overrides: [partnerListProvider.overrideWith((_) => const <Partner>[])],
      ),
    );
    await t.pumpAndSettle();

    expect(find.byType(PartnerListCard), findsNothing);
  });

  testWidgets('renders one PartnerListCard per partner with premium visuals', (
    t,
  ) async {
    await t.pumpWidget(
      _screen(
        overrides: [
          partnerListProvider.overrideWith(
            (_) => [_p('a', 'Alice'), _p('b', 'Bob')],
          ),
          partnerAggregateProvider('a').overrideWith(
            (_) => _agg(
              rounds: 3,
              heat: 70,
              interests: const ['coffee'],
              traits: const ['bold'],
            ),
          ),
          partnerAggregateProvider('b').overrideWith((_) => _agg(rounds: 1)),
          conversationsByPartnerProvider(
            'a',
          ).overrideWith((_) => const <Conversation>[]),
          conversationsByPartnerProvider(
            'b',
          ).overrideWith((_) => const <Conversation>[]),
        ],
      ),
    );
    await t.pumpAndSettle();

    expect(find.text('Alice'), findsOneWidget);
    expect(find.text('Bob'), findsOneWidget);
    expect(find.text('AL'), findsOneWidget);
    expect(find.text('BO'), findsOneWidget);
    expect(find.byIcon(Icons.local_fire_department_rounded), findsOneWidget);
    expect(find.text('本次投入 70'), findsOneWidget);
    expect(find.byIcon(Icons.insights_rounded), findsOneWidget);
    expect(find.text('待分析'), findsOneWidget);
    expect(find.text('coffee · bold'), findsOneWidget);
    expect(find.byIcon(Icons.delete_outline), findsNWidgets(2));
  });

  testWidgets('20 partner cards: the last card scrolls fully into view', (
    t,
  ) async {
    await t.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => t.binding.setSurfaceSize(null));

    await t.pumpWidget(_screen(overrides: _partnerOverrides(20)));
    await t.pumpAndSettle();

    final last = find.widgetWithText(PartnerListCard, 'Person 20');
    await t.scrollUntilVisible(last, 300, scrollable: find.byType(Scrollable));
    await t.pumpAndSettle();

    expect(t.getRect(last).bottom, lessThanOrEqualTo(844));
    expect(find.byType(PartnerListCard), findsWidgets);
  });

  testWidgets('list preserves order from partnerListProvider', (t) async {
    await t.pumpWidget(
      _screen(
        overrides: [
          partnerListProvider.overrideWith(
            (_) => [_p('z', 'Zoe'), _p('a', 'Alice')],
          ),
          partnerAggregateProvider('z').overrideWith((_) => _agg()),
          partnerAggregateProvider('a').overrideWith((_) => _agg()),
          conversationsByPartnerProvider(
            'z',
          ).overrideWith((_) => const <Conversation>[]),
          conversationsByPartnerProvider(
            'a',
          ).overrideWith((_) => const <Conversation>[]),
        ],
      ),
    );
    await t.pumpAndSettle();

    final zoe = t.getTopLeft(find.text('Zoe'));
    final alice = t.getTopLeft(find.text('Alice'));
    expect(zoe.dy < alice.dy, isTrue, reason: 'Zoe must render above Alice');
  });

  group('首頁 v1.1 版面', () {
    testWidgets('沒有對象：主視覺＋分析聊天＋三個捷徑＋起步任務，額度小條在最下面', (t) async {
      await t.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => t.binding.setSurfaceSize(null));
      await t.pumpWidget(
        _screen(
          overrides: [
            partnerListProvider.overrideWith((_) => const <Partner>[]),
          ],
        ),
      );
      await t.pumpAndSettle();

      expect(find.byKey(PartnerListScreen.heroKey), findsOneWidget);
      expect(find.text('這句怎麼回？'), findsOneWidget);
      expect(find.byKey(kHomeAnalyzeButtonKey), findsOneWidget);
      expect(find.byType(HomeFeatureEntries), findsOneWidget);
      expect(find.byKey(PartnerListScreen.partnersHeaderKey), findsNothing);
      expect(find.byType(PartnerListCard), findsNothing);
      // 舊版空狀態的兩顆按鈕已經拿掉。
      expect(find.text('建立對象卡，開始分析'), findsNothing);
      expect(find.text('先去練習室熱身'), findsNothing);

      await t.drag(find.byType(Scrollable), const Offset(0, -1000));
      await t.pumpAndSettle();
      final checklist = t.getRect(find.byKey(GettingStartedChecklist.cardKey));
      final quota = t.getRect(find.byType(HomeQuotaStrip));
      final entries = t.getRect(find.byType(HomeFeatureEntries));
      expect(checklist.top, greaterThan(entries.bottom));
      expect(quota.top, greaterThan(checklist.bottom));
    });

    testWidgets('已有對象：頂欄版分析聊天＋我的對象（計數）＋卡片，沒有主視覺', (t) async {
      await t.pumpWidget(_screen(overrides: _partnerOverrides(2)));
      await t.pumpAndSettle();

      expect(find.byKey(PartnerListScreen.heroKey), findsNothing);
      expect(find.byKey(kHomeAnalyzeButtonKey), findsOneWidget);
      expect(find.byType(HomeFeatureEntries), findsOneWidget);
      final header = find.byKey(PartnerListScreen.partnersHeaderKey);
      expect(header, findsOneWidget);
      expect(
        find.descendant(of: header, matching: find.text('我的對象')),
        findsOneWidget,
      );
      expect(find.descendant(of: header, matching: find.text('2')),
          findsOneWidget);
      expect(t.getSize(header).height, greaterThanOrEqualTo(44));
      expect(find.byType(PartnerListCard), findsNWidgets(2));
      expect(find.byType(HomeQuotaStrip), findsOneWidget);
    });

    testWidgets('名單載入中：不閃空名單、任務與額度', (t) async {
      await t.pumpWidget(
        _screen(
          overrides: [
            partnerListPendingProvider.overrideWithValue(true),
            partnerListProvider.overrideWith((_) => const <Partner>[]),
          ],
        ),
      );
      await t.pumpAndSettle();

      expect(find.byKey(kHomeAnalyzeButtonKey), findsOneWidget);
      expect(find.byType(HomeFeatureEntries), findsOneWidget);
      expect(find.byKey(PartnerListScreen.partnersHeaderKey), findsNothing);
      expect(find.byKey(GettingStartedChecklist.cardKey), findsNothing);
      expect(find.byType(HomeQuotaStrip), findsNothing);
    });

    testWidgets('＋ → /partner/new', (t) async {
      await t.pumpWidget(_routedScreen(overrides: _partnerOverrides(1)));
      await t.pumpAndSettle();

      await t.tap(find.byKey(PartnerListScreen.addPartnerKey));
      await t.pumpAndSettle();

      expect(find.text('partner-new-screen next=null'), findsOneWidget);
    });

    testWidgets('沒有對象：分析聊天 → 新增對象頁（建好卡接著選截圖）', (t) async {
      await t.pumpWidget(
        _routedScreen(
          overrides: [
            partnerListProvider.overrideWith((_) => const <Partner>[]),
          ],
        ),
      );
      await t.pumpAndSettle();

      await t.tap(find.byKey(kHomeAnalyzeButtonKey));
      await t.pumpAndSettle();

      expect(find.text('跟誰聊天？'), findsNothing);
      expect(find.text('partner-new-screen next=screenshot'), findsOneWidget);
    });

    testWidgets('已有對象：分析聊天 → 開「跟誰聊天？」，不直接換頁', (t) async {
      await t.pumpWidget(_routedScreen(overrides: _partnerOverrides(1)));
      await t.pumpAndSettle();

      await t.tap(find.byKey(kHomeAnalyzeButtonKey));
      await t.pumpAndSettle();

      expect(find.text('跟誰聊天？'), findsOneWidget);
      expect(find.textContaining('partner-new-screen'), findsNothing);
    });
  });

  group('delete dialog two-mode', () {
    testWidgets(
      'tapping delete with conversationCount==0 shows confirm dialog',
      (t) async {
        await t.pumpWidget(
          _screen(
            overrides: [
              partnerListProvider.overrideWith((_) => [_p('a', 'Alice')]),
              partnerAggregateProvider('a').overrideWith((_) => _agg()),
              conversationsByPartnerProvider(
                'a',
              ).overrideWith((_) => const <Conversation>[]),
            ],
          ),
        );
        await t.pumpAndSettle();

        await t.tap(find.byIcon(Icons.delete_outline));
        await t.pumpAndSettle();

        expect(find.byType(AlertDialog), findsOneWidget);
        expect(find.byType(TextButton), findsNWidgets(2));
      },
    );

    testWidgets(
      'tapping delete with conversationCount>0 shows informational dialog',
      (t) async {
        await t.pumpWidget(
          _screen(
            overrides: [
              partnerListProvider.overrideWith((_) => [_p('a', 'Alice')]),
              partnerAggregateProvider(
                'a',
              ).overrideWith((_) => _agg(rounds: 0)),
              conversationsByPartnerProvider(
                'a',
              ).overrideWith((_) => [_conv('c1', 'a'), _conv('c2', 'a')]),
            ],
          ),
        );
        await t.pumpAndSettle();

        await t.tap(find.byIcon(Icons.delete_outline));
        await t.pumpAndSettle();

        expect(find.byType(AlertDialog), findsOneWidget);
        expect(find.byType(TextButton), findsOneWidget);
      },
    );

    testWidgets('confirm dialog calls controller.delete and shows SnackBar', (
      t,
    ) async {
      final fake = _FakePartnerRepo();
      await t.pumpWidget(
        _screen(
          overrides: [
            partnerRepositoryProvider.overrideWithValue(fake),
            partnerListProvider.overrideWith((_) => [_p('a', 'Alice')]),
            partnerAggregateProvider('a').overrideWith((_) => _agg()),
            conversationsByPartnerProvider(
              'a',
            ).overrideWith((_) => const <Conversation>[]),
          ],
        ),
      );
      await t.pumpAndSettle();

      await t.tap(find.byIcon(Icons.delete_outline));
      await t.pumpAndSettle();
      await t.tap(find.byType(TextButton).last);
      await t.pumpAndSettle();

      expect(fake.deletedIds, ['a']);
      expect(find.byType(SnackBar), findsOneWidget);
    });

    testWidgets(
      'confirm dialog surfaces defensive SnackBar when repository blocks delete',
      (t) async {
        final throwing = _FakePartnerRepo(throwBlockCount: 4);
        await t.pumpWidget(
          _screen(
            overrides: [
              partnerRepositoryProvider.overrideWithValue(throwing),
              partnerListProvider.overrideWith((_) => [_p('a', 'Alice')]),
              partnerAggregateProvider('a').overrideWith((_) => _agg()),
              conversationsByPartnerProvider(
                'a',
              ).overrideWith((_) => const <Conversation>[]),
            ],
          ),
        );
        await t.pumpAndSettle();

        await t.tap(find.byIcon(Icons.delete_outline));
        await t.pumpAndSettle();
        await t.tap(find.byType(TextButton).last);
        await t.pumpAndSettle();

        expect(find.byType(SnackBar), findsOneWidget);
        expect(find.textContaining('4'), findsOneWidget);
      },
    );
  });
}

class _FakePartnerRepo implements PartnerRepository {
  _FakePartnerRepo({this.throwBlockCount});
  final int? throwBlockCount;
  final List<String> deletedIds = [];

  @override
  Future<void> delete(String partnerId) async {
    if (throwBlockCount != null) {
      throw PartnerHasConversationsException(throwBlockCount!);
    }
    deletedIds.add(partnerId);
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
