// test/widget/features/copy_sweep_snapshot_test.dart
//
// Anti-rot snapshot tests for ADR-15 vocabulary alignment ("對象 / 對話" two-tier).
//
// Any future PR that drifts these strings will fail these tests — fix the
// strings, don't relax the tests, unless ADR-15 itself is being amended.
//
// Vocabulary contract (Phase 4 Task 5 / ADR-15):
//   - Home tab affordances + global nav  → 「對象」(Partner-level)
//   - Partner detail interior + OCR flow → 「對話」(Conversation-level, kept)
//
// These tests assert RENDERED text via finders — they do not inspect string
// constants. Each test pumps the actual widget under test inside a minimal
// ProviderScope with the same overrides patterns used by the partner / detail
// suites (see partner_list_screen_test.dart and partner_detail_screen_test.dart).
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:vibesync/features/coach_chat/data/providers/coach_chat_providers.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation.dart';
import 'package:vibesync/features/partner/domain/entities/partner.dart';
import 'package:vibesync/features/partner/domain/extensions/partner_aggregates.dart';
import 'package:vibesync/features/partner/presentation/providers/partner_providers.dart';
import 'package:vibesync/features/partner/presentation/screens/partner_detail_screen.dart';
import 'package:vibesync/features/partner/presentation/screens/partner_list_screen.dart';
import 'package:vibesync/features/user_profile/data/providers/data_quality_flag_provider.dart';

import '../../helpers/motion_free_app.dart';
import '../../helpers/memory_coach_chat_repository.dart';
import '../../helpers/home_screen_overrides.dart';

Partner _p(String id, String name) => Partner(
      id: id,
      name: name,
      createdAt: DateTime(2026, 4, 20),
      updatedAt: DateTime(2026, 4, 20),
      ownerUserId: 'u1',
    );

void main() {
  testWidgets(
    'home 「我的對象」 header carries the 「新增對象」 add button (Partner-level vocabulary)',
    (t) async {
      // 首頁 v1.1 拿掉右下角 FAB，改成「我的對象」標題列右側的＋；朗讀名稱
      // 仍是「新增對象」。GoRouter stub 讓＋的 context.push('/partner/new')
      // 落得了地。
      final semantics = t.ensureSemantics();
      final router = GoRouter(
        initialLocation: '/',
        routes: [
          GoRoute(
            path: '/',
            builder: (_, __) => const Scaffold(body: PartnerListScreen()),
          ),
          GoRoute(
            path: '/partner/new',
            builder: (_, __) => const Scaffold(body: Text('partner-new-stub')),
          ),
        ],
      );

      await t.pumpWidget(ProviderScope(
        overrides: [
          ...homeScreenSignalOverrides(),
          partnerListProvider.overrideWith((_) => [_p('p1', 'Amy')]),
          partnerAggregateProvider('p1')
              .overrideWith((_) => PartnerAggregateView.empty()),
          conversationsByPartnerProvider('p1')
              .overrideWith((_) => const <Conversation>[]),
        ],
        child: motionFreeRouterApp(routerConfig: router),
      ));
      await t.pumpAndSettle();

      expect(find.text('我的對象'), findsOneWidget);
      expect(
        find.bySemanticsLabel('新增對象'),
        findsOneWidget,
        reason: 'Home add button must advertise 「新增對象」 (Partner-level, '
            'ADR-15). If you changed this string, amend ADR-15 first.',
      );
      semantics.dispose();
    },
  );

  testWidgets(
    'home empty state leads with the analyze entry, never 「對話」 wording',
    (t) async {
      await t.pumpWidget(ProviderScope(
        overrides: [
          ...homeScreenSignalOverrides(),
          partnerListProvider.overrideWith((_) => const <Partner>[]),
        ],
        child: const MaterialApp(home: Scaffold(body: PartnerListScreen())),
      ));
      await t.pumpAndSettle();

      // Exact string checks — drift detector（首頁 v1.1 主視覺）。
      expect(find.text('這句怎麼回？'), findsOneWidget);
      expect(find.text('用截圖或文字\n找出適合你的回覆'), findsOneWidget);
      expect(find.text('分析聊天'), findsOneWidget);
      // Negative assertion: no leftover 「對話」 wording in the empty state.
      expect(
        find.textContaining('還沒有對話'),
        findsNothing,
        reason: 'Empty state must NOT mention 對話 — that is Conversation-level.',
      );
    },
  );

  testWidgets(
    'partner detail uses independent analysis-fragment vocabulary',
    (t) async {
      // Spec 5 C24 — CoachFollowUpSection lives inside the same ListView,
      // pushing the empty-conversation hint past the default cache extent.
      // Tall surface keeps the hint in the build window.
      await t.binding.setSurfaceSize(const Size(400, 1200));
      addTearDown(() => t.binding.setSurfaceSize(null));

      await t.pumpWidget(ProviderScope(
        overrides: [
          partnerByIdProvider('p1').overrideWith((_) => _p('p1', 'Alice')),
          partnerAggregateProvider('p1')
              .overrideWith((_) => PartnerAggregateView.empty()),
          conversationsByPartnerProvider('p1')
              .overrideWith((_) => const <Conversation>[]),
          partnerListProvider.overrideWith((_) => [_p('p1', 'Alice')]),
          // Spec 3 Task 19 — PartnerDetailScreen now watches dataQualityFlag.
          // Default to unflagged so this snapshot test stays vocabulary-only.
          dataQualityFlagProvider('p1')
              .overrideWith((_) => const DataQualityFlag.unflagged()),
          // Phase E Task 6：section 掛 CoachSurface 後會經 coach chat repo。
          coachChatRepositoryProvider
              .overrideWithValue(MemoryCoachChatRepository()),
        ],
        child: motionFreeApp(home: const PartnerDetailScreen(partnerId: 'p1')),
      ));
      await t.pumpAndSettle();

      // The partner-bound entry closes the old stacking loophole: every new
      // analysis starts as a separate fragment under the same Partner.
      expect(
        find.text('+ 分析新片段'),
        findsOneWidget,
        reason: 'Partner detail must not imply that new input continues the '
            'previous analyzed transcript.',
      );
      expect(
        find.textContaining('還沒有分析片段'),
        findsOneWidget,
        reason:
            'The empty state should explain the independent-fragment model.',
      );
    },
  );
}
