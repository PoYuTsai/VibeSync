// 「試玩用完」說明跟著當下的方案（#173 主審第 2 輪第 4 項）：第一次畫之前就已經升級、被別頁
// 蓋著的時候升級，說明都要收掉自己那一層，不再露出來、不進付費頁。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_trial_used_up_sheet.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/domain/services/subscription_tier_helper.dart';

class _SeededSubscriptionNotifier extends SubscriptionNotifier {
  _SeededSubscriptionNotifier(SubscriptionState seed) {
    state = seed;
  }

  void become(String tier) =>
      state = SubscriptionState(tier: tier, monthlyLimit: 100, dailyLimit: 30);
}

const _sheet = ValueKey('practice-trial-used-up-sheet');
const _plans = ValueKey('practice-trial-used-up-plans');
const _paywall = ValueKey('fake-paywall');
const _other = ValueKey('other-page');

void main() {
  late _SeededSubscriptionNotifier subscription;
  late GoRouter router;
  late BuildContext homeContext;

  Future<void> pumpHome(WidgetTester tester) async {
    router = GoRouter(
      routes: [
        GoRoute(
          path: '/',
          builder: (_, __) => Scaffold(
            body: Builder(
              builder: (context) {
                homeContext = context;
                return const Text('home');
              },
            ),
          ),
        ),
        GoRoute(
          path: '/other',
          builder: (_, __) => const Scaffold(key: _other, body: Text('other')),
        ),
        GoRoute(
          path: '/paywall',
          builder: (_, state) => Scaffold(
            key: _paywall,
            body: Text('paywall:${state.extra}'),
          ),
        ),
      ],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          subscriptionProvider.overrideWith(
            (ref) => subscription = _SeededSubscriptionNotifier(
              const SubscriptionState(
                tier: SubscriptionTierHelper.free,
                monthlyLimit: 30,
                dailyLimit: 15,
              ),
            ),
          ),
        ],
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pumpAndSettle();
    // 首頁沒用到方案，先建起來，測試才能在說明第一次畫之前就換方案。
    ProviderScope.containerOf(homeContext, listen: false)
        .read(subscriptionProvider.notifier);
  }

  /// 跳說明；回傳「說明那一段整個結束了沒（含要不要進付費頁）」。用旗標不用 await，
  /// 說明沒收掉時測試直接失敗，不會卡住。
  bool Function() show(PracticeTrialBlock block) {
    var finished = false;
    unawaited(
      showPracticeTrialUsedUpSheet(homeContext, block: block)
          .then((_) => finished = true),
    );
    return () => finished;
  }

  testWidgets('免費：說明照常出現，查看方案進付費頁', (tester) async {
    await pumpHome(tester);
    final done = show(PracticeTrialBlock.total);
    await tester.pumpAndSettle();
    expect(find.byKey(_sheet), findsOneWidget);

    await tester.tap(find.byKey(_plans));
    await tester.pumpAndSettle();
    expect(done(), isTrue);
    expect(find.text('paywall:PaywallEntry.practiceTrialTotalUsed'),
        findsOneWidget);
  });

  testWidgets('說明第一次畫出來之前就已經升級：自己收掉，不進付費頁', (tester) async {
    await pumpHome(tester);
    final done = show(PracticeTrialBlock.daily);
    // 說明已經推上去、還沒畫第一次的時候升級；只聽「變化」的話會漏掉這次。
    subscription.become(SubscriptionTierHelper.starter);
    await tester.pumpAndSettle();
    expect(done(), isTrue);

    expect(find.byKey(_sheet, skipOffstage: false), findsNothing);
    expect(find.byKey(_paywall), findsNothing);
    expect(find.text('home'), findsOneWidget);
  });

  testWidgets('在最上層的時候升級：照常收起來，不進付費頁', (tester) async {
    await pumpHome(tester);
    final done = show(PracticeTrialBlock.total);
    await tester.pumpAndSettle();
    expect(find.byKey(_sheet), findsOneWidget);

    subscription.become(SubscriptionTierHelper.essential);
    await tester.pumpAndSettle();
    expect(done(), isTrue);
    expect(find.byKey(_sheet, skipOffstage: false), findsNothing);
    expect(find.byKey(_paywall), findsNothing);
  });

  testWidgets('被別頁蓋著的時候升級：只拿掉說明自己，上面那頁不動；關掉那頁說明也不再露出', (tester) async {
    await pumpHome(tester);
    final done = show(PracticeTrialBlock.total);
    await tester.pumpAndSettle();
    expect(find.byKey(_sheet), findsOneWidget);

    // 例如點了通知，說明上面開了另一頁。
    unawaited(router.push('/other'));
    await tester.pumpAndSettle();
    expect(find.byKey(_other), findsOneWidget);
    expect(find.byKey(_sheet), findsNothing);
    expect(find.byKey(_sheet, skipOffstage: false), findsOneWidget);

    subscription.become(SubscriptionTierHelper.starter);
    await tester.pumpAndSettle();
    expect(done(), isTrue);
    expect(find.byKey(_other), findsOneWidget);
    expect(find.byKey(_sheet, skipOffstage: false), findsNothing);

    router.pop();
    await tester.pumpAndSettle();
    expect(find.text('home'), findsOneWidget);
    expect(find.byKey(_sheet, skipOffstage: false), findsNothing);
    expect(find.byKey(_paywall), findsNothing);
  });

  testWidgets('按知道了的同一刻升級：照常關一次，不重複關、不出錯', (tester) async {
    await pumpHome(tester);
    final done = show(PracticeTrialBlock.daily);
    await tester.pumpAndSettle();

    // 說明已經在關（關閉動畫中還會再畫），這時才收到升級：不能再關一次。
    await tester.tap(find.byKey(const ValueKey('practice-trial-used-up-ok')));
    subscription.become(SubscriptionTierHelper.starter);
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(done(), isTrue);
    expect(find.byKey(_sheet, skipOffstage: false), findsNothing);
    expect(find.byKey(_paywall), findsNothing);
    expect(find.text('home'), findsOneWidget);
  });

  testWidgets('按查看方案的那一刻已經升級（說明還沒收掉）：只關掉，不進付費頁', (tester) async {
    await pumpHome(tester);
    final done = show(PracticeTrialBlock.daily);
    await tester.pumpAndSettle();

    // 升級跟按下去在同一個畫面內，說明還來不及收。
    subscription.become(SubscriptionTierHelper.starter);
    await tester.tap(find.byKey(_plans));
    await tester.pumpAndSettle();
    expect(done(), isTrue);

    expect(find.byKey(_sheet, skipOffstage: false), findsNothing);
    expect(find.byKey(_paywall), findsNothing);
  });
}
