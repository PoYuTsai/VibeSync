// test/widget/features/partner/home_feature_entries_test.dart
//
// 首頁 v1.1 三個捷徑（規格 §4、§6）：
// - 開場救星 → /opener，埋點 opener_entry_tap。
// - 問教練 Sydney → /coach，埋點 coach_entry_tap（帶 has_partner）；縮圖固定是
//   CoachHeadAvatar(48)。
// - AI 實戰練習室 → /practice-collection，不新增事件；縮圖是指定九張照片＋橘色手把。
// - 縮圖、文字、列尾箭頭共用一次點擊，各自都只導覽一次；朗讀只念名稱，
//   拼貼照片不產生額外焦點。

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:vibesync/core/services/funnel_tracker.dart';
import 'package:vibesync/core/theme/app_colors.dart';
import 'package:vibesync/features/partner/domain/entities/partner.dart';
import 'package:vibesync/features/partner/presentation/providers/partner_providers.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_feature_entries.dart';
import 'package:vibesync/shared/widgets/coach_head_avatar.dart';
import 'package:vibesync/shared/widgets/onboarding_practice_collage.dart';

import '../../../helpers/home_shell_harness.dart';
import '../../../helpers/onboarding_test_harness.dart';

GoRouter _stubRouter() => GoRouter(
      initialLocation: '/',
      routes: [
        GoRoute(
          path: '/',
          builder: (_, __) => Scaffold(
            body: ListView(
              padding: const EdgeInsets.all(20),
              children: const [HomeFeatureEntries()],
            ),
          ),
        ),
        GoRoute(
          path: '/opener',
          builder: (_, __) => const Scaffold(body: Text('opener-screen')),
        ),
        GoRoute(
          path: '/coach',
          builder: (_, __) => const Scaffold(body: Text('coach-screen')),
        ),
        GoRoute(
          path: '/practice-collection',
          builder: (_, __) => const Scaffold(body: Text('practice-screen')),
        ),
      ],
    );

Future<GoRouter> _pumpEntries(
  WidgetTester tester, {
  List<Partner> partners = const [],
  FunnelTracker? tracker,
}) async {
  final router = _stubRouter();
  addTearDown(router.dispose);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        partnerListProvider.overrideWithValue(partners),
        funnelTrackerProvider.overrideWithValue(
          tracker ?? RecordingFunnelTracker(),
        ),
      ],
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await tester.pump();
  return router;
}

/// 目前堆疊有幾頁（首頁＝1）。
int _depth(GoRouter router) =>
    router.routerDelegate.currentConfiguration.matches.length;

Finder _inRow(Key row, Finder matching) =>
    find.descendant(of: find.byKey(row), matching: matching);

void main() {
  testWidgets('三列：名稱、順序、每列至少 72 高', (tester) async {
    await _pumpEntries(tester);

    final labels = ['開場救星', '問教練 Sydney', 'AI 實戰練習室'];
    final keys = [
      HomeFeatureEntries.openerKey,
      HomeFeatureEntries.coachKey,
      HomeFeatureEntries.practiceKey,
    ];
    double? lastTop;
    for (var i = 0; i < 3; i++) {
      expect(_inRow(keys[i], find.text(labels[i])), findsOneWidget);
      final rect = tester.getRect(find.byKey(keys[i]));
      expect(rect.height, greaterThanOrEqualTo(72), reason: labels[i]);
      if (lastTop != null) expect(rect.top, greaterThan(lastTop));
      lastTop = rect.top;
    }
    // 名稱沿用 App 原本的功能名（2026-12-21 決定），不用規格示意的名稱。
    expect(find.text('幫我想開場白'), findsNothing);
    expect(find.text('問 Sydney'), findsNothing);
    expect(find.text('去練習室'), findsNothing);
  });

  testWidgets('問教練 Sydney 的縮圖固定是揮手圖的臉（48）', (tester) async {
    await _pumpEntries(tester);

    final avatar = tester.widget<CoachHeadAvatar>(
      _inRow(HomeFeatureEntries.coachKey, find.byType(CoachHeadAvatar)),
    );
    expect(avatar.size, 48);
    final image = tester.widget<Image>(
      _inRow(HomeFeatureEntries.coachKey, find.byType(Image)),
    );
    expect(
      (image.image as AssetImage).assetName,
      'assets/images/coach/sydney_greeting.png',
    );
  });

  testWidgets('AI 實戰練習室的縮圖是指定九張照片＋橘色手把', (tester) async {
    await _pumpEntries(tester);

    final collage = tester.widget<OnboardingPracticeCollage>(
      _inRow(
        HomeFeatureEntries.practiceKey,
        find.byType(OnboardingPracticeCollage),
      ),
    );
    expect(collage.size, 48);
    expect(collage.grid, 3);
    expect(collage.dim, 0.55);
    expect(collage.iconSize, 22);

    final photos = tester
        .widgetList<Image>(
          _inRow(HomeFeatureEntries.practiceKey, find.byType(Image)),
        )
        .map((image) => (image.image as ResizeImage).imageProvider)
        .cast<AssetImage>()
        .map((provider) => provider.assetName)
        .toList();
    expect(photos, OnboardingPracticeCollage.assetsFor(3));

    final controller = tester.widget<Icon>(
      _inRow(
        HomeFeatureEntries.practiceKey,
        find.byIcon(Icons.sports_esports_outlined),
      ),
    );
    expect(controller.color, AppColors.ctaStart);
  });

  group('縮圖、文字、箭頭都直達同一頁，各只導覽一次', () {
    final cases = [
      (
        name: '開場救星',
        key: HomeFeatureEntries.openerKey,
        thumb: find.byIcon(Icons.textsms_outlined),
        screen: 'opener-screen',
        events: ['opener_entry_tap'],
      ),
      (
        name: '問教練 Sydney',
        key: HomeFeatureEntries.coachKey,
        thumb: find.byType(CoachHeadAvatar),
        screen: 'coach-screen',
        events: ['coach_entry_tap'],
      ),
      (
        name: 'AI 實戰練習室',
        key: HomeFeatureEntries.practiceKey,
        thumb: find.byType(OnboardingPracticeCollage),
        screen: 'practice-screen',
        events: <String>[],
      ),
    ];

    for (final c in cases) {
      testWidgets(c.name, (tester) async {
        final tracker = RecordingFunnelTracker();
        final router = await _pumpEntries(tester, tracker: tracker);
        final targets = {
          '縮圖': _inRow(c.key, c.thumb),
          '文字': _inRow(c.key, find.text(c.name)),
          '箭頭': _inRow(c.key, find.byIcon(Icons.chevron_right_rounded)),
        };

        for (final MapEntry(key: part, value: target) in targets.entries) {
          tracker.events.clear();
          await tester.tap(target);
          await tester.pumpAndSettle();

          expect(find.text(c.screen), findsOneWidget, reason: part);
          expect(_depth(router), 2, reason: '$part：只推一頁');
          expect(tracker.names, c.events, reason: '$part：事件各一次');

          router.pop();
          await tester.pumpAndSettle();
          expect(_depth(router), 1);
        }
      });
    }
  });

  testWidgets('問教練 Sydney 的埋點照舊帶 has_partner', (tester) async {
    final empty = RecordingFunnelTracker();
    await _pumpEntries(tester, tracker: empty);
    await tester.tap(find.text('問教練 Sydney'));
    await tester.pumpAndSettle();
    expect(empty.propsOf('coach_entry_tap'), [
      {'has_partner': false},
    ]);

    final withPartner = RecordingFunnelTracker();
    await _pumpEntries(
      tester,
      partners: [homeTestPartner('p1', '小晴')],
      tracker: withPartner,
    );
    await tester.tap(find.text('問教練 Sydney'));
    await tester.pumpAndSettle();
    expect(withPartner.propsOf('coach_entry_tap'), [
      {'has_partner': true},
    ]);
  });

  testWidgets('朗讀：每列一個按鈕、只念名稱；拼貼照片沒有額外焦點', (tester) async {
    final semantics = tester.ensureSemantics();
    await _pumpEntries(tester);

    for (final label in ['開場救星', '問教練 Sydney', 'AI 實戰練習室']) {
      final node = tester.getSemantics(find.bySemanticsLabel(label));
      expect(
        node,
        isSemantics(label: label, isButton: true, hasTapAction: true),
      );
      expect(node.childrenCount, 0, reason: '$label：縮圖不另外成為焦點');
    }
    expect(
      find.bySemanticsLabel(OnboardingPracticeCollage.pageSemanticLabel),
      findsNothing,
    );
    semantics.dispose();
  });
}
