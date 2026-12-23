// 第一則送出之後離開聊天，再點同一位的卡回來（#269 第 1 項），畫面接得對不對。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hive_ce/hive_ce.dart' show Box;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_first_send_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_chat_screen.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/domain/services/subscription_tier_helper.dart';
import 'package:vibesync/shared/widgets/ai_data_sharing_consent.dart';

class _UnusedPracticeSessionBox extends Fake implements Box<PracticeSession> {}

class _MemoryPracticeSessionRepository extends PracticeSessionRepository {
  _MemoryPracticeSessionRepository() : super(_UnusedPracticeSessionBox());

  final _sessions = <String, PracticeSession>{};

  @override
  Future<void> save(PracticeSession session) async =>
      _sessions[session.id] = session;

  @override
  List<PracticeSession> recentSessions() => _sessions.values.toList();

  @override
  PracticeSession? getById(String id) => _sessions[id];
}

class _SeededSubscriptionNotifier extends SubscriptionNotifier {
  _SeededSubscriptionNotifier(String tier) {
    state = SubscriptionState(tier: tier, monthlyLimit: 100, dailyLimit: 30);
  }
}

/// 同圖鑑頁：一直看著聊天的控制器，離開聊天也不收掉。
class _CollectionStandIn extends ConsumerWidget {
  const _CollectionStandIn();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(practiceChatControllerProvider);
    return const Scaffold(body: Text('collection'));
  }
}

void main() {
  const cta = ValueKey('practice-start-chat-cta');

  testWidgets('等第一則的回覆時離開又點回來：看得到那則與輸入中；沒收到就留在對話框，字還給他，再送是同一場', (tester) async {
    SharedPreferences.setMockInitialValues({
      AiDataSharingConsent.practiceConsentKey: true,
    });
    final sentTo = <String>[];
    final firstReply = Completer<PracticeInvokeResponse>();
    final repository = _MemoryPracticeSessionRepository();
    final router = GoRouter(
      routes: [
        GoRoute(path: '/', builder: (_, __) => const _CollectionStandIn()),
        GoRoute(
          path: '/chat',
          builder: (_, __) =>
              const PracticeChatScreen(startProfileId: 'practice_girl_010'),
        ),
      ],
    );
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          practiceSessionRepositoryProvider.overrideWithValue(repository),
          practiceChatControllerProvider.overrideWith(
            (ref) => PracticeChatController(
              repository: repository,
              api: PracticeChatApiService(invoker: (_, {required body}) async {
                sentTo.add(body['sessionId'] as String);
                if (sentTo.length == 1) return firstReply.future;
                return const PracticeInvokeResponse(
                  status: 200,
                  data: {'reply': '嗯？', 'aiTurnCount': 2, 'costDeducted': 0},
                );
              }),
            ),
          ),
        ],
        child: MaterialApp.router(routerConfig: router),
      ),
    );

    Future<void> tapHerCard() async {
      unawaited(router.push('/chat'));
      // 等回覆時「輸入中」的動畫不會停，不能用 pumpAndSettle。
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
    }

    await tapHerCard();
    await tester.tap(find.byKey(cta));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '嗨');
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('practice-send-button')));
    await tester.pump();

    router.pop();
    await tester.pump(const Duration(seconds: 1));
    expect(find.text('collection'), findsOneWidget);
    await tapHerCard();
    expect(find.text('嗨'), findsOneWidget);
    expect(find.byKey(cta), findsNothing);

    firstReply.completeError(TimeoutException('回覆沒送到手機'));
    await tester.pumpAndSettle();
    expect(find.byKey(cta), findsNothing, reason: '留在對話框，不跳回資料卡');
    expect(
      tester.widget<TextField>(find.byType(TextField)).controller!.text,
      '嗨',
    );

    await tester.tap(find.byKey(const ValueKey('practice-send-button')));
    await tester.pumpAndSettle();
    expect(find.text('嗯？'), findsOneWidget);
    expect(sentTo, hasLength(2));
    expect(sentTo.toSet(), hasLength(1), reason: '同一場，伺服器只扣一次');
  });

  for (final (tier, roundIndex, outcome) in [
    (SubscriptionTierHelper.starter, 2, '付費：回到那一輪'),
    (SubscriptionTierHelper.free, 1, '免費（方案到期）：照舊開新的一場'),
  ]) {
    testWidgets('續聊她的第一則沒收到，再點她的卡。$outcome', (tester) async {
      final repository = _MemoryPracticeSessionRepository();
      await repository.save(PracticeSession(
        id: 'last',
        createdAt: DateTime.now(),
        aiReplyCount: 1,
        messages: const [
          PracticeMessage(role: 'user', text: '上次聊到一半'),
          PracticeMessage(role: 'ai', text: '對呀'),
        ],
        profileId: 'practice_girl_010',
        debriefSummary: '不錯',
      ));
      final pending = InMemoryPracticePendingFirstSendStore();
      await pending.save(const PracticePendingFirstSend(
        sessionId: 'lost-round',
        visiblePracticeThreadId: 'last',
        profileId: 'practice_girl_010',
        difficulty: 'normal',
        difficultyPreference: PracticeDifficultyPreference.normal,
        learningModes: [PracticeLearningMode.standard],
        firstSetupLocked: false,
      ));
      final controller = PracticeChatController(
        repository: repository,
        api: PracticeChatApiService(
          invoker: (_, {required body}) => throw TimeoutException('沒有網路'),
        ),
        pendingFirstSendStore: pending,
      );
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            practiceSessionRepositoryProvider.overrideWithValue(repository),
            practiceChatControllerProvider.overrideWith((ref) => controller),
            subscriptionProvider
                .overrideWith((ref) => _SeededSubscriptionNotifier(tier)),
          ],
          child: const MaterialApp(
            home: PracticeChatScreen(startProfileId: 'practice_girl_010'),
          ),
        ),
      );
      await tester.pump();

      expect(controller.currentState.roundIndex, roundIndex);
      expect(
        controller.currentState.sessionId,
        roundIndex == 2 ? 'lost-round' : isNot('lost-round'),
      );
    });
  }
}
