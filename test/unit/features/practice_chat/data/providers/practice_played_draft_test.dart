// 打開 App 時，翻好的那張牌其實已經聊完了：對話存好、草稿還沒清掉，App 就被關掉（#272）。
//
// 真的控制器與手機上的儲存（Hive），只有伺服器與登入的人是假的。伺服器照正式的記帳：第一則一場扣一次，翻牌一個編號
// 用掉一次。
import 'dart:async';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/core/constants/app_constants.dart';
import 'package:vibesync/features/analysis_history/data/providers/analysis_history_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';

import '../../../../../helpers/fake_practice_guide.dart';
import '../../../../../helpers/memory_analysis_history_repository.dart';

const _drawnGirl = 'practice_girl_037';
const _otherGirls = [
  'practice_girl_010',
  'practice_girl_002',
  'practice_girl_003',
  'practice_girl_004',
  'practice_girl_005',
];
const _draftKey = HivePracticeDrawDraftStore.storageKey;

class _Server {
  /// 扣過第一則的場次 → 那一場鎖定的模式。
  final Map<String, String> charged = {};

  /// 用掉的翻牌：請求編號 → 翻到誰。
  final Map<String, String> draws = {};

  /// 處理完了，回應沒送到手機。
  bool losesReplies = false;

  Future<PracticeInvokeResponse> call(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    if (body['mode'] == 'draw_status') {
      return _ok({'draw': _quota});
    }
    final answer = switch (body['mode']) {
      'chat' => _chat(body),
      'draw_profile' => _draw(body),
      'debrief' => _ok({
          'fallbackUsed': false,
          'generationSource': 'model',
          'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
          'card': {
            'summary': '不錯',
            'strengths': ['開場好'],
            'watchouts': ['別急'],
            'suggestedLine': '約她',
            'vibe': '暖',
          },
        }),
      _ => const PracticeInvokeResponse(status: 400, data: {'error': 'x'}),
    };
    if (losesReplies) throw TimeoutException('回應沒送到');
    return answer;
  }

  PracticeInvokeResponse _chat(Map<String, dynamic> body) {
    final mode = body['practiceMode'] as String;
    final locked = charged.putIfAbsent(body['sessionId'] as String, () => mode);
    return locked == mode
        ? _ok({'reply': '嗯？', 'aiTurnCount': 1, 'costDeducted': 1})
        : const PracticeInvokeResponse(
            status: 409,
            data: {'error': 'practice_mode_locked'},
          );
  }

  PracticeInvokeResponse _draw(Map<String, dynamic> body) {
    final girl = draws.putIfAbsent(
      body['requestId'] as String,
      () => draws.isEmpty ? _drawnGirl : 'practice_girl_01${draws.length}',
    );
    return _ok({
      'profile': {
        'profileId': girl,
        'nameId': 'n',
        'professionId': 'p',
        'photoId': girl,
        'personaId': 'slow_worker',
      },
      'draw': {'costMessages': 0, ..._quota},
      'usage': {'monthlyRemaining': 30, 'dailyRemaining': 15},
    });
  }

  Map<String, dynamic> get _quota => {
        'freeAllowance': 5,
        'freeUsed': draws.length,
        'freeRemaining': 5 - draws.length,
        'extraCostMessages': 20,
        'nextResetAt': '2099-01-01T04:00:00.000Z',
      };

  static PracticeInvokeResponse _ok(Map<String, dynamic> data) =>
      PracticeInvokeResponse(status: 200, data: data);
}

void main() {
  late Directory phone;
  late Box<PracticeSession> sessions;
  late Box<dynamic> settings;
  late _Server server;
  late FakePracticeGuideServer guide;
  late ProviderContainer app;

  PracticeChatController chat() =>
      app.read(practiceChatControllerProvider.notifier);
  PracticeChatState state() => app.read(practiceChatControllerProvider);

  Future<void> openApp() async {
    sessions = await Hive.openBox<PracticeSession>('practice_sessions');
    settings = await Hive.openBox<dynamic>(AppConstants.settingsBox);
    final gate = FakePracticeDataGate(owner: 'user-a');
    app = ProviderContainer(overrides: [
      practiceDataGateProvider.overrideWithValue(gate),
      practiceSessionCredentialsProvider.overrideWithValue(
        () => const PracticeSessionCredentials(
          userId: 'user-a',
          accessToken: 'test-token',
        ),
      ),
      practiceControllerApiFactoryProvider.overrideWithValue(
        (_, __) => PracticeChatApiService(invoker: server.call),
      ),
      analysisHistoryRepositoryProvider
          .overrideWithValue(MemoryAnalysisHistoryRepository()),
      ...guide.overrides(),
    ]);
    addTearDown(gate.close);
    app.listen(practiceChatControllerProvider, (_, __) {});
    await pumpEventQueue();
  }

  Future<void> closeApp() async {
    app.dispose();
    await sessions.close();
    await settings.close();
  }

  Future<void> reopenApp() async {
    await closeApp();
    await openApp();
  }

  /// 伺服器處理完了，結果沒送到手機。
  Future<void> lost(Future<void> Function() request) async {
    server.losesReplies = true;
    await request();
    server.losesReplies = false;
  }

  setUp(() async {
    phone = await Directory.systemTemp.createTemp('practice_played_draft');
    Hive.init(phone.path);
    if (!Hive.isAdapterRegistered(22)) {
      Hive.registerAdapter(PracticeMessageAdapter());
    }
    if (!Hive.isAdapterRegistered(23)) {
      Hive.registerAdapter(PracticeSessionAdapter());
    }
    server = _Server();
  });

  tearDown(() async {
    await closeApp();
    await phone.delete(recursive: true);
  });

  List<String> firstLines(List<PracticeSession> list) =>
      [for (final s in list) s.messages.first.text];
  List<String> recent() =>
      firstLines(PracticeSessionRepository(sessions).recentSessions());
  List<PracticeSession> history() => app.read(recentPracticeSessionsProvider);

  /// 跟 [girl] 聊完一場。
  Future<void> finishOneWith(String girl) async {
    chat().startSessionWithProfile(girl);
    await pumpEventQueue();
    await chat().sendMessage(girl);
    await chat().endPractice();
  }

  PracticeCircleQuoteOpen openHerPost() => chat().openFromCircleQuote(
        profileId: _drawnGirl,
        isPaid: true,
        quote: PracticeChatQuote(
          postKey: 'g:$_drawnGirl:2026-12-07:0',
          profileId: _drawnGirl,
          body: '今天試了新的貓眼色',
          postedAt: DateTime.now(),
          owner: 'user-a',
        ),
      );

  for (final guideOn in [false, true]) {
    group('首局引導${guideOn ? '開著（聊過的帳號）' : '關著'}', () {
      /// 翻到她、設定選好、還沒開聊時的樣子，和那張草稿。
      late PracticeChatState drawn;
      late Object draft;

      /// 聊完、看過拆解；對話存好了，草稿還沒清掉 App 就被關掉，再打開。
      Future<void> finishThenReopen(String text) async {
        await chat().sendMessage(text);
        await chat().endPractice();
        expect(state().debrief?.summary, '不錯');
        await settings.put(_draftKey, draft);
        await reopenApp();
        await chat().refreshDrawQuotaStatus();
      }

      Future<void> open() async {
        guide = FakePracticeGuideServer()..supported = guideOn;
        if (guideOn) guide.seedLegacy('user-a');
        await openApp();
      }

      Future<void> draw() async {
        await chat().drawNewPracticeGirl();
        chat().setDifficultyPreference(PracticeDifficultyPreference.challenge);
        await chat().setPracticeLearningMode(PracticeLearningMode.beginner);
        await pumpEventQueue();
        drawn = state();
        draft = settings.get(_draftKey)! as Object;
      }

      group('只聊過她', () {
        setUp(() async {
          await open();
          await draw();
          await finishThenReopen('嗨');
        });

        test('重開後照翻好的那張牌：編號、對話識別、時間、設定、額度都不變，還沒送就什麼都不多存', () async {
          await reopenApp(); // 還沒跟伺服器重抓額度
          final s = state();
          expect(
            (s.isRevealed, s.messages.length, s.girl!.profileId),
            (true, 0, _drawnGirl),
          );
          expect(
            (s.sessionId, s.visiblePracticeThreadId, s.roundIndex, s.createdAt),
            (drawn.sessionId, drawn.sessionId, 1, drawn.createdAt),
          );
          expect(
            (s.difficulty, s.difficultyPreference, s.learningMode),
            (
              'challenge',
              PracticeDifficultyPreference.challenge,
              PracticeLearningMode.beginner,
            ),
          );
          expect(
            (s.drawFreeAllowance, s.drawFreeRemaining, s.drawExtraCost),
            (5, 4, 20),
          );
          expect(s.drawExtraRemaining, drawn.drawExtraRemaining);
          expect(
            DateTime.parse(s.drawNextResetAt!),
            DateTime.parse(drawn.drawNextResetAt!),
          );
          expect(firstLines(history()), ['嗨']);
          expect(sessions, hasLength(1));
        });

        test('再聊一場：聊完的對話與拆解都還在，新的排在前面；接回與續聊只看得到新的，不多扣', () async {
          await chat().sendMessage('又是我');

          expect(firstLines(history()), ['又是我', '嗨']);
          final [fresh, kept] = history();
          expect(fresh.id, drawn.sessionId);
          expect(fresh.visiblePracticeThreadId, drawn.sessionId);
          expect(kept.messages.map((m) => m.text), ['嗨', '嗯？']);
          expect((kept.debriefSummary, kept.isOpen), ('不錯', false));
          expect(kept.id, matches('^kept:.{36}:${drawn.sessionId}\$'));
          expect(kept.visiblePracticeThreadId, kept.id);
          expect(recent(), ['又是我']);
          expect(server.charged.keys, [drawn.sessionId]);

          await reopenApp();
          expect(firstLines(history()), ['又是我', '嗨'], reason: '重開也一樣');
          expect(state().messages.first.text, '又是我');
          expect(chat().resumeSessionById(kept.id), isFalse);
        });

        test('每次都這樣關掉：每一場都還在，不會互相蓋掉', () async {
          await finishThenReopen('第二次');
          await finishThenReopen('第三次');
          await chat().sendMessage('第四次');

          expect(firstLines(history()), ['第四次', '第三次', '第二次', '嗨']);
          expect(recent(), ['第四次']);
        });

        test('第一則沒收到回覆：什麼都不多存；重開再送是同一則，才留一份', () async {
          await lost(() => chat().sendMessage('又是我'));
          expect(firstLines(history()), ['嗨']);
          await reopenApp();
          expect(firstLines(history()), ['嗨']);
          await chat().sendMessage('又是我');

          expect(firstLines(history()), ['又是我', '嗨']);
          expect(server.charged, hasLength(1));
        });

        test('換一位沒收到結果、換了模式：第一則照樣被拒，再翻還是同一次（第 2 輪 P1-3）', () async {
          await lost(() => chat().drawNewPracticeGirl());
          await reopenApp();
          await chat().setPracticeLearningMode(PracticeLearningMode.standard);
          await chat().sendMessage('又是我');
          expect(state().messages, isEmpty);
          expect(firstLines(history()), ['嗨'], reason: '沒收下就不多存');

          await reopenApp();
          expect(state().girl!.profileId, _drawnGirl);
          await chat().drawNewPracticeGirl();
          expect(server.draws, hasLength(2), reason: '翻到她一次、換一位一次');
          expect(server.charged, hasLength(1));
        });

        test('從她的貼文進來：接新的那場；刪掉新的，留著的還看得到，但不會拿來接', () async {
          await chat().sendMessage('又是我');
          expect(openHerPost(), PracticeCircleQuoteOpen.resumed);
          expect(state().messages.first.text, '又是我');
          await chat().endPractice();
          expect(openHerPost(), PracticeCircleQuoteOpen.continued);
          expect(state().messages.first.text, '又是我');

          await chat().deleteVisibleThread(drawn.sessionId);
          app.invalidate(recentPracticeSessionsProvider);
          expect(firstLines(history()), ['嗨']);
          expect(
            chat().entryStartsNewConversation(
              profileId: _drawnGirl,
              fromCircleQuote: true,
              isPaid: true,
            ),
            isTrue,
          );
          expect(openHerPost(), PracticeCircleQuoteOpen.fresh);
          expect(state().quoteStartsNewSegment, isFalse);
        });

        test('只有第一則才會多留：聊到一半按完成、下一則才回來，照平常存', () async {
          await chat().sendMessage('又是我');
          final reply = chat().sendMessage('第二則');
          expect(await chat().closeCurrentSession(), isTrue);
          await reply;

          expect(firstLines(history()), ['又是我', '嗨']);
          expect(history().first.messages, hasLength(4));
        });

        test('只刪留著的那一份：新的那場不受影響', () async {
          await chat().sendMessage('又是我');
          await chat().deleteVisibleThread(
            PracticeSessionRepository.threadKeyOf(history().last),
          );
          app.invalidate(recentPracticeSessionsProvider);

          expect(firstLines(history()), ['又是我']);
        });
      });

      test('最近練習已經存滿 5 段：別的對話一段都不少，留著的不佔名額', () async {
        await open();
        for (final girl in _otherGirls.take(4)) {
          await finishOneWith(girl);
        }
        await draw();
        await finishThenReopen('嗨');
        final others = _otherGirls.take(4).toList().reversed;
        expect(recent(), ['嗨', ...others]);
        await chat().sendMessage('又是我');

        expect(recent(), ['又是我', ...others]);
        expect(firstLines(history()), ['又是我', '嗨', ...others]);
      });

      test('她是存滿的 5 段裡最舊的一段：照樣留著；她那段輪到被淘汰時一起走', () async {
        await open();
        await draw();
        await chat().sendMessage('嗨');
        await chat().endPractice();
        for (final girl in _otherGirls.take(4)) {
          await finishOneWith(girl);
        }
        await settings.put(_draftKey, draft);
        await reopenApp();
        final others = _otherGirls.take(4).toList().reversed;
        await chat().sendMessage('又是我');
        await chat().endPractice();
        expect(firstLines(history()), [...others, '又是我', '嗨']);

        await finishOneWith(_otherGirls.last);
        app.invalidate(recentPracticeSessionsProvider);
        expect(firstLines(history()), [_otherGirls.last, ...others]);
        expect(sessions, hasLength(5), reason: '手機上也沒有剩下的');
      });
    });
  }
}
