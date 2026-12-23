// 打開 App 時手上那張草稿已經聊完了（#272 主審第 1 輪 P1-2）：圖鑑的翻牌鈕照樣當成「翻好了」來判斷。
//
// 真的圖鑑、聊天頁與控制器，只有伺服器、登入的人與手機上的儲存是假的。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_draw_draft.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_collection_screen.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/domain/services/subscription_tier_helper.dart';

import '../../../helpers/onboarding_test_harness.dart';
import '../../../helpers/practice_onboarding_harness.dart';

const _played = PracticeOnboardingHarness.cindy;
const _other = 'practice_girl_002';
const _drawButton = ValueKey('collection-draw-button');
const _paywall = 'stub:/paywall';

void main() {
  setUpAll(loadOnboardingRealFonts);

  testWidgets('Starter 最後一次免費翻牌沒收到結果：重開按翻牌進付費頁、不送出；過了中午再翻，拿回的是那一次',
      (tester) async {
    applyDeviceFrame(tester, iPhone14Frame);
    final draws = <String>{};
    var usedToday = 0;
    var losesReply = false;
    var resetAt = DateTime.now().add(const Duration(hours: 1));
    late PracticeOnboardingHarness h;

    Map<String, dynamic> quota() => {
          'freeAllowance': 1,
          'freeUsed': usedToday,
          'freeRemaining': 1 - usedToday,
          'extraCostMessages': 0,
          'nextResetAt': resetAt.toIso8601String(),
        };

    // 圖鑑的翻牌鈕會一直閃，等不到畫面靜止：固定推進到轉場走完。
    Future<void> settle() async {
      for (var i = 0; i < 12; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
    }

    /// 打開 App 進圖鑑；[phone]＝上一次打開時手機上存的東西。
    Future<void> open([PracticeOnboardingHarness? phone]) async {
      h = PracticeOnboardingHarness(collected: {_played, _other});
      if (phone != null) {
        for (final session in phone.sessions.recentSessions()) {
          await h.sessions.save(session);
        }
        if (phone.drafts.load() case final draft?) await h.drafts.save(draft);
        if (phone.pendingDraws.load() case final pending?) {
          await h.pendingDraws.save(pending);
        }
      }
      h.subscription.become(const SubscriptionState(
        tier: SubscriptionTierHelper.starter,
        monthlyLimit: 300,
        dailyLimit: 60,
      ));
      h.chat
        ..onDrawStatus = (() async =>
            PracticeInvokeResponse(status: 200, data: {'draw': quota()}))
        ..onDraw = (body) async {
          final id = body['requestId'] as String;
          if (!draws.contains(id)) {
            if (usedToday == 1) {
              return PracticeInvokeResponse(status: 402, data: {
                'error': 'practice_draw_upgrade_required',
                'draw': quota(),
              });
            }
            draws.add(id);
            usedToday++;
          }
          if (losesReply) throw TimeoutException('結果沒送到');
          return h.chat.drawReply();
        };
      await h.pumpApp(tester, theme: ThemeData(fontFamily: 'AppTC'));
      unawaited(h.router.push('/practice-collection'));
      await settle();
    }

    Future<PracticeOnboardingHarness> close() async {
      await tester.pumpWidget(const SizedBox());
      await settle();
      return h;
    }

    Future<void> press(ValueKey<String> key) async {
      await tester.tap(find.byKey(key));
      await settle();
    }

    Future<void> pickOtherThenDraw() async {
      await press(const ValueKey('collection-card-$_other'));
      h.router.pop();
      await settle();
      await press(_drawButton);
    }

    // 跟她聊完、看過拆解；對話存好了，草稿還沒清掉 App 就被關掉。
    final phone = PracticeOnboardingHarness();
    await phone.sessions.save(PracticeSession(
      id: 'played',
      createdAt: DateTime.now(),
      profileId: _played,
      messages: const [
        PracticeMessage(role: 'user', text: '嗨'),
        PracticeMessage(role: 'ai', text: '嗯？'),
      ],
      debriefSummary: '不錯',
    ));
    PracticeDrawDraft draft({required DateTime nextResetAt}) =>
        PracticeDrawDraft(
          sessionId: 'played',
          visiblePracticeThreadId: 'played',
          roundIndex: 1,
          profileId: _played,
          personaId: 'slow_worker',
          difficulty: 'normal',
          difficultyPreference: PracticeDifficultyPreference.normal,
          freeAllowance: 1,
          freeUsed: 0,
          freeRemaining: 1,
          extraCostMessages: 0,
          learningMode: PracticeLearningMode.standard,
          nextResetAt: nextResetAt,
          createdAt: DateTime.now(),
        );
    await phone.drafts.save(draft(nextResetAt: resetAt));

    await open(phone);
    losesReply = true;
    await pickOtherThenDraw();
    losesReply = false;
    expect(draws, hasLength(1));

    await open(await close());
    expect(
      ProviderScope.containerOf(
        tester.element(find.byType(PracticeCollectionScreen)),
      ).read(practiceChatControllerProvider).drawFreeRemaining,
      0,
    );
    await press(_drawButton);
    expect(find.text(_paywall), findsOneWidget);
    expect(h.chat.sent('draw_profile'), isEmpty);

    // 過了中午：伺服器換新的一天，手機上那張草稿過期。
    await close();
    usedToday = 0;
    resetAt = DateTime.now().add(const Duration(hours: 24));
    await h.drafts.save(draft(nextResetAt: DateTime.now()));
    await open(h);
    await pickOtherThenDraw();

    expect(h.chat.sent('draw_profile'), hasLength(1));
    expect(draws, hasLength(1), reason: '拿回沒收到的那一次');
    expect(usedToday, 0, reason: '新的一天還是一次都沒用');
  });
}
