// 打開 App 時，翻好的那張牌其實已經聊完了：對話存好、草稿還沒清掉，App 就被關掉（#272）。
//
// 真的控制器與手機上的儲存（Hive），只有伺服器與登入的人是假的。伺服器照正式的記帳：第一則一場扣一次，翻牌一個編號
// 用掉一次。
import 'dart:async';
import 'dart:convert';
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
import 'package:vibesync/features/practice_chat/domain/entities/practice_draw_draft.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';

import '../../../../../helpers/fake_practice_guide.dart';
import '../../../../../helpers/memory_analysis_history_repository.dart';

const _drawnGirl = 'practice_girl_037';
const _otherGirl = 'practice_girl_010';
const _srGirl = 'practice_girl_004';
const _draftKey = HivePracticeDrawDraftStore.storageKey;

class _Server {
  /// 扣過第一則的場次 → 那一場鎖定的模式。
  final Map<String, String> charged = {};

  /// 用掉的翻牌：請求編號 → 翻到誰。
  final Map<String, String> draws = {};

  /// 處理完了，回應沒送到手機。
  bool losesReplies = false;

  /// 查翻牌額度：還沒回來就等它；完成在錯誤就是讀不到。
  Future<void> quotaRead = Future.value();

  Future<PracticeInvokeResponse> call(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    if (body['mode'] == 'draw_status') {
      await quotaRead;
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
      () => body['srTicket'] == true || body['ticket'] != null
          ? _srGirl
          : draws.isEmpty
              ? _drawnGirl
              : 'practice_girl_01${draws.length}',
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

  for (final guideOn in [false, true]) {
    group('首局引導${guideOn ? '開著（聊過的帳號）' : '關著'}', () {
      /// 翻到她、設定選好、還沒開聊時的樣子，和那張草稿。
      late PracticeChatState drawn;
      late Object draft;

      setUp(() async {
        guide = FakePracticeGuideServer()..supported = guideOn;
        if (guideOn) guide.seedLegacy('user-a');
        await openApp();
        await chat().drawNewPracticeGirl();
        chat().setDifficultyPreference(PracticeDifficultyPreference.challenge);
        await chat().setPracticeLearningMode(PracticeLearningMode.beginner);
        await pumpEventQueue();
        drawn = state();
        draft = settings.get(_draftKey)! as Object;
        await chat().sendMessage('嗨');
        await chat().endPractice();
        expect(state().debrief?.summary, '不錯');
        // 對話存好了，草稿還沒清掉 App 就被關掉。
        await settings.put(_draftKey, draft);
        await reopenApp();
      });

      test('照樣翻好她，設定與額度都不變，只有空白的是新的一場', () {
        final s = state();
        expect(s.isRevealed, isTrue);
        expect(s.messages, isEmpty);
        expect(s.girl!.profileId, _drawnGirl);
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
        expect(DateTime.parse(s.drawNextResetAt!), DateTime.utc(2099, 1, 1, 4));
        expect(s.sessionId, isNot(drawn.sessionId));
        expect((s.visiblePracticeThreadId, s.roundIndex), (s.sessionId, 1));
      });

      test('再聊一場：聊完的對話與拆解都還在，新的排在前面', () async {
        await chat().sendMessage('又是我');

        final recent = PracticeSessionRepository(sessions).recentSessions();
        expect(
          [for (final s in recent) s.messages.map((m) => m.text).join('/')],
          ['又是我/嗯？', '嗨/嗯？'],
        );
        // 手機上只存到毫秒，跟翻牌當時的時間比才準；兩場時間一樣的話，誰排前面不一定。
        expect(recent.first.createdAt.isAfter(drawn.createdAt), isTrue);
        expect(recent.last.debriefSummary, '不錯');
        expect(server.charged.keys, [drawn.sessionId, recent.first.id]);
      });

      for (final (how, draftSaved) in [('', true), ('，草稿也沒存進去', false)]) {
        test('第一則沒收到回覆$how：重開還是同一場，不再扣一次', () async {
          await lost(() => chat().sendMessage('又是我'));
          if (!draftSaved) await settings.put(_draftKey, draft);
          await reopenApp();
          await chat().sendMessage('又是我');

          expect(state().aiReplyCount, 1);
          expect(server.charged, hasLength(2), reason: '聊完的那場一次、這一場一次');
        });
      }

      test('送出第一則之前，草稿記成這一場、設定不再改（跟平常一樣）', () async {
        await lost(() => chat().sendMessage('又是我'));

        final saved = HivePracticeDrawDraftStore(settings).load()!;
        if (!guideOn) expect(saved.sessionId, state().sessionId);
        expect(saved.firstSetupLocked, isFalse);
      });

      test('這一場也聊完、草稿又沒清掉：再換一個編號，兩場都還在', () async {
        final second = state().sessionId;
        await chat().sendMessage('又是我');
        await chat().endPractice();
        await settings.put(_draftKey, draft);
        await reopenApp();

        expect(state().messages, isEmpty);
        expect(state().sessionId, isNot(anyOf(drawn.sessionId, second)));
        await chat().sendMessage('第三次');
        expect(
          sessions.values.map((s) => s.messages.first.text),
          unorderedEquals(['嗨', '又是我', '第三次']),
        );
      });

      test('從她的貼文付費續聊：接的是聊完的那一場，原本的訊息都在', () {
        final opened = chat().openFromCircleQuote(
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

        expect(opened, PracticeCircleQuoteOpen.continued);
        expect(state().messages.map((m) => m.text), ['嗨', '嗯？']);
        expect(
          (state().visiblePracticeThreadId, state().roundIndex),
          (drawn.sessionId, 2),
        );
      });

      for (final ticket in [false, true]) {
        test('換一位（${ticket ? 'SR 券' : '免費翻牌'}）沒收到結果：重開再翻是同一次', () async {
          await lost(() => chat().drawNewPracticeGirl(srTicket: ticket));
          await reopenApp();
          expect(chat().hasResumableDrawRequest, !ticket);
          await chat().drawNewPracticeGirl(srTicket: ticket);

          expect(server.draws, hasLength(2), reason: '翻到她一次、換一位一次');
        });
      }

      for (final (quota, read) in [('晚到', true), ('讀不到', false)]) {
        group('翻牌額度$quota，先點了別位、改了設定', () {
          for (final (what, change) in [
            (
              '難度',
              () async => chat()
                  .setDifficultyPreference(PracticeDifficultyPreference.easy),
            ),
            (
              '模式',
              () =>
                  chat().setPracticeLearningMode(PracticeLearningMode.standard),
            ),
          ]) {
            Future<void> pickOther() async {
              final answer = Completer<void>();
              server.quotaRead = answer.future;
              final reading = chat().refreshDrawQuotaStatus();
              chat().startSessionWithProfile(_otherGirl);
              await change();
              read ? answer.complete() : answer.completeError('讀不到');
              await reading;
            }

            test('改$what，翻牌沒收到結果：重開手上還是別位，再翻是同一次', () async {
              await pickOther();
              await lost(() => chat().drawNewPracticeGirl());
              await reopenApp();
              expect(state().girl!.profileId, _otherGirl);
              await chat().drawNewPracticeGirl();

              expect(server.draws, hasLength(2));
            });

            test('改$what，第一則沒收到回覆：重開接回別位那一場，不再扣一次', () async {
              await pickOther();
              final setup = (state().difficulty, state().learningMode);
              await lost(() => chat().sendMessage('妳好'));
              await reopenApp();
              expect(state().girl!.profileId, _otherGirl);
              expect((state().difficulty, state().learningMode), setup);
              await chat().sendMessage('妳好');

              expect(state().aiReplyCount, 1);
              expect(server.charged, hasLength(2));
            });
          }

          test('SR 券抽到後改模式，第一則沒收到回覆：重開還是那個模式，收得到回覆', () async {
            await chat().drawNewPracticeGirl(srTicket: true);
            await chat().setPracticeLearningMode(PracticeLearningMode.game);
            await lost(() => chat().sendMessage('妳好'));
            await reopenApp();
            expect(state().girl!.profileId, _srGirl);
            await chat().sendMessage('妳好');

            expect(state().learningMode, PracticeLearningMode.game);
            expect(state().aiReplyCount, 1);
            expect(server.charged, hasLength(2));
          });
        });
      }
    });
  }

  group('草稿本身', () {
    setUp(() async {
      guide = FakePracticeGuideServer()..supported = false;
      await openApp();
      await chat().drawNewPracticeGirl();
    });

    PracticeDrawDraft stored() => HivePracticeDrawDraftStore(settings).load()!;

    test('還沒聊過：照原樣接回，編號也不變', () async {
      final before = state();
      await sessions.put(
        'other',
        PracticeSession(
          id: 'other',
          createdAt: DateTime(2026, 12),
          messages: const [PracticeMessage(role: 'user', text: '別場')],
          debriefSummary: '不錯',
        ),
      );
      await reopenApp();

      final s = state();
      expect(
        (s.sessionId, s.visiblePracticeThreadId, s.girl!.profileId),
        (before.sessionId, before.sessionId, _drawnGirl),
      );
      expect(s.createdAt, before.createdAt);
    });

    List<String> recentFirstLines() => [
          for (final s in PracticeSessionRepository(sessions).recentSessions())
            s.messages.first.text,
        ];

    test('草稿一直清不掉，同一張牌聊了八場：剛聊完的每次都在最前面，留最近五場', () async {
      final draft = settings.get(_draftKey)! as Object;
      for (var i = 1; i <= 8; i++) {
        await chat().sendMessage('第$i場');
        await chat().endPractice();
        await settings.put(_draftKey, draft);
        await reopenApp();
        expect(recentFirstLines().first, '第$i場');
        expect(state().messages, isEmpty);
      }
      expect(recentFirstLines(), [for (var i = 8; i > 3; i--) '第$i場']);
    });

    test('還沒聊過，先聊了別場、草稿沒清掉：編號不變，之後聊的排在別場前面', () async {
      final before = state();
      final draft = settings.get(_draftKey)! as Object;
      chat().startSessionWithProfile(_otherGirl);
      await chat().sendMessage('別場');
      await chat().endPractice();
      await settings.put(_draftKey, draft);
      await reopenApp();

      expect(state().girl!.profileId, _drawnGirl);
      expect(state().sessionId, before.sessionId);
      await chat().sendMessage('嗨');
      expect(recentFirstLines(), ['嗨', '別場']);
    });

    test('記著的是續聊那一輪：空白的從第一輪、自己的一段開始', () async {
      final draft = stored();
      await settings.put(
        _draftKey,
        jsonEncode({
          ...draft.toJson(),
          'visiblePracticeThreadId': 'first-round',
          'roundIndex': 2,
        }),
      );
      await sessions.put(
        draft.sessionId,
        PracticeSession(
          id: draft.sessionId,
          createdAt: DateTime(2026, 12),
          messages: const [PracticeMessage(role: 'user', text: '嗨')],
          visiblePracticeThreadId: 'first-round',
          roundIndex: 2,
          debriefSummary: '不錯',
        ),
      );
      await reopenApp();

      final s = state();
      expect(s.sessionId, isNot(draft.sessionId));
      expect((s.visiblePracticeThreadId, s.roundIndex), (s.sessionId, 1));
    });
  });
}
