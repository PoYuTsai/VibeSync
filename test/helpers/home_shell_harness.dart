// test/helpers/home_shell_harness.dart
//
// 首頁 v1.1 的 widget／截圖鷹架：真的 MainShell（固定頂欄、Sydney 圖層）＋
// 真的首頁分頁；報告與學習分頁換成替身（正式版會碰 Hive）。所有訊號 provider
// 一律 seed，不碰 Supabase／Hive／網路；導覽落在 stub 路由，看得到真的去哪。
import 'dart:collection';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/app/main_shell.dart';
import 'package:vibesync/core/services/funnel_tracker.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_providers.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation.dart';
import 'package:vibesync/features/partner/domain/entities/partner.dart';
import 'package:vibesync/features/partner/domain/extensions/partner_aggregates.dart';
import 'package:vibesync/features/partner/presentation/providers/partner_providers.dart';
import 'package:vibesync/features/partner/presentation/screens/partner_list_screen.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_coach_presence.dart';
import 'package:vibesync/shared/services/screenshot_batch_picker.dart';

import 'home_screen_overrides.dart';
import 'onboarding_test_harness.dart';

/// 照順序吐出指定值的亂數；用完還被抽就丟錯，順便數抽了幾次。
class ScriptedRandom implements Random {
  ScriptedRandom({
    Iterable<int> ints = const [],
    Iterable<double> doubles = const [],
  })  : _ints = Queue.of(ints),
        _doubles = Queue.of(doubles);

  final Queue<int> _ints;
  final Queue<double> _doubles;
  int draws = 0;

  @override
  int nextInt(int max) {
    draws++;
    if (_ints.isEmpty) throw StateError('unexpected nextInt($max)');
    final value = _ints.removeFirst();
    if (value < 0 || value >= max) {
      throw RangeError.range(value, 0, max - 1, 'scripted nextInt');
    }
    return value;
  }

  @override
  double nextDouble() {
    draws++;
    if (_doubles.isEmpty) throw StateError('unexpected nextDouble()');
    return _doubles.removeFirst();
  }

  @override
  bool nextBool() => throw UnsupportedError('nextBool');
}

Partner homeTestPartner(String id, String name) => Partner(
      id: id,
      name: name,
      createdAt: DateTime(2026, 12, 1),
      updatedAt: DateTime(2026, 12, 1),
      ownerUserId: 'u-home',
    );

PartnerAggregateView homeTestAggregate() => const PartnerAggregateView(
      unionInterests: <String>[],
      unionTraits: <String>[],
      unionNotes: null,
      latestHeat: null,
      totalRounds: 0,
      totalMessages: 0,
      lastInteraction: null,
    );

/// 首頁需要的訊號 seed＋對象名單（每位對象的彙總、片段都給空值）。
/// [uid] 給 null＝還沒登入。
List<Override> homeShellOverrides({
  List<Partner> partners = const [],
  bool pending = false,
  FunnelTracker? tracker,
  String? uid = 'u-home',
}) =>
    [
      ...homeScreenSignalOverrides(),
      funnelTrackerProvider.overrideWithValue(
        tracker ?? RecordingFunnelTracker(),
      ),
      authConversationScopeProvider.overrideWith((_) => Stream.value(uid)),
      partnerListPendingProvider.overrideWithValue(pending),
      partnerListProvider.overrideWithValue(partners),
      for (final partner in partners) ...[
        partnerAggregateProvider(partner.id)
            .overrideWith((_) => homeTestAggregate()),
        conversationsByPartnerProvider(partner.id)
            .overrideWith((_) => const <Conversation>[]),
      ],
    ];

/// 報告、學習分頁的替身；首頁用真的 PartnerListScreen。
Widget homeShellTabs(BuildContext context, int index, HomeCoachPose pose) {
  if (index == 0) return PartnerListScreen(coachPose: pose);
  return Center(child: Text('tab-$index'));
}

/// 這個 router 最近一次打開文字頁（`/new`）時帶的 extra（首頁草稿）；測試拿來
/// 模擬文字頁裡發生的事。每建一個 [homeShellRouter] 就清掉。
Object? homeShellLastManualExtra;

/// 首頁會導去的地方，全部換成看得到位置與參數的 stub。
GoRouter homeShellRouter({
  required Random random,
  MainShellTabBuilder tabBuilder = homeShellTabs,
}) {
  Widget stub(String text) => Scaffold(body: Center(child: Text(text)));
  homeShellLastManualExtra = null;
  return GoRouter(
    initialLocation: '/',
    routes: [
      GoRoute(
        path: '/',
        builder: (_, state) => MainShell(
          initialTabIndex:
              MainShell.tabIndexFromRoute(state.uri.queryParameters['tab']),
          routeTab: state.uri.queryParameters['tab'],
          random: random,
          tabBuilder: tabBuilder,
        ),
      ),
      GoRoute(path: '/settings', builder: (_, __) => stub('settings-screen')),
      GoRoute(
        path: '/settings/keyboard',
        builder: (_, __) => stub('keyboard-screen'),
      ),
      GoRoute(path: '/opener', builder: (_, __) => stub('opener-screen')),
      GoRoute(path: '/coach', builder: (_, __) => stub('coach-screen')),
      GoRoute(
        path: '/practice-collection',
        builder: (_, __) => stub('practice-screen'),
      ),
      GoRoute(
        path: '/profile/about-me',
        builder: (_, __) => stub('about-me-screen'),
      ),
      GoRoute(
        path: '/new',
        builder: (_, state) {
          homeShellLastManualExtra = state.extra;
          return stub(
            'manual-screen partner=${state.uri.queryParameters['partnerId']}',
          );
        },
      ),
      GoRoute(
        path: '/partner/new',
        builder: (_, __) => stub('partner-new-screen'),
      ),
      GoRoute(
        path: '/partner/:partnerId',
        builder: (_, state) =>
            stub('partner-${state.pathParameters['partnerId']}'),
      ),
      GoRoute(
        path: '/conversation/:id',
        builder: (_, state) {
          final batch = state.extra is ScreenshotBatch
              ? state.extra as ScreenshotBatch
              : null;
          return stub(
            'conversation-${state.pathParameters['id']} '
            'shots=${batch?.images.length ?? 0}',
          );
        },
      ),
    ],
  );
}

/// 掛上首頁（MainShell＋真的首頁分頁）。[frame] 給真機尺寸與安全區。
Future<GoRouter> pumpHomeShell(
  WidgetTester tester, {
  List<Partner> partners = const [],
  bool pending = false,
  Random? random,
  OnboardingDevice frame = iPhone14Frame,
  double textScale = 1,
  bool disableAnimations = true,
  List<Override> extraOverrides = const [],
  FunnelTracker? tracker,
  String? uid = 'u-home',
  TextStyle? textStyle,
  Key? captureKey,
}) async {
  SharedPreferences.setMockInitialValues(const <String, Object>{});
  applyDeviceFrame(tester, frame, textScale: textScale);
  final router = homeShellRouter(random: random ?? ScriptedRandom(ints: [0]));
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        ...homeShellOverrides(
          partners: partners,
          pending: pending,
          tracker: tracker,
          uid: uid,
        ),
        ...extraOverrides,
      ],
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        theme: textStyle == null
            ? null
            : ThemeData(fontFamily: textStyle.fontFamily, useMaterial3: true),
        routerConfig: router,
        builder: (context, child) {
          Widget result = child ?? const SizedBox.shrink();
          if (textStyle != null) {
            result = DefaultTextStyle.merge(style: textStyle, child: result);
          }
          if (captureKey != null) {
            result = RepaintBoundary(key: captureKey, child: result);
          }
          if (!disableAnimations) return result;
          return MediaQuery(
            data: MediaQuery.of(context).copyWith(disableAnimations: true),
            child: result,
          );
        },
      ),
    ),
  );
  await tester.pump();
  return router;
}
