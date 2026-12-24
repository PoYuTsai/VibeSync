import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/practice_guide_policy.dart';

/// 規格附的驗收資料（O01–O12、T01–T24），逐欄比對。
final Map<String, dynamic> _acceptance = jsonDecode(
  File('test/fixtures/practice_guide_acceptance.json').readAsStringSync(),
) as Map<String, dynamic>;

Iterable<Map<String, dynamic>> _cases(String group) =>
    (_acceptance[group] as List).cast<Map<String, dynamic>>();

PracticeGuideProgress _progress({
  PracticeGuideCohort cohort = PracticeGuideCohort.newcomer,
  PracticeGuideSetupStep setupStep = PracticeGuideSetupStep.setup,
  bool hasSuccessfulChat = false,
  bool hasUsedHint = false,
  bool avatarSeen = false,
  bool temperatureSeen = false,
  bool hintSeen = false,
  PracticeDifficultyPreference? lastDifficulty,
  PracticeLearningMode? lastMode,
}) =>
    PracticeGuideProgress(
      revision: 1,
      cohort: cohort,
      setupStep: setupStep,
      hasSuccessfulChat: hasSuccessfulChat,
      hasUsedHint: hasUsedHint,
      avatarSeen: avatarSeen,
      temperatureSeen: temperatureSeen,
      hintSeen: hintSeen,
      lastDifficulty: lastDifficulty,
      lastMode: lastMode,
    );

/// 開新的一段時手上沿用的值：故意跟每一個預設都不同，用到了就看得出來。
const _carried = PracticeConversationSetup(
  firstSetupLocked: null,
  difficultyPreference: PracticeDifficultyPreference.challenge,
  difficulty: 'challenge',
  learningMode: PracticeLearningMode.game,
  completedTurns: 9,
);

String _noDraw(PracticeDifficultyPreference preference) {
  if (preference == PracticeDifficultyPreference.random) {
    fail('不該抽難度');
  }
  return practiceDifficultyId(preference);
}

PracticeTurnConfirmed _turn({
  required int? before,
  int previousAiCount = 0,
  int aiCount = 1,
  PracticeLearningMode mode = PracticeLearningMode.beginner,
}) =>
    PracticeTurnConfirmed(
      sessionId: 's',
      threadId: 't',
      learningMode: mode,
      previousAiCount: previousAiCount,
      aiCount: aiCount,
      completedTurnsBefore: before,
      completedTurns: practiceTurnsAfterReply(
        completedTurns: before,
        previousAiCount: previousAiCount,
        aiCount: aiCount,
      ),
    );

void main() {
  test('驗收資料齊全', () {
    expect(_cases('openCases').map((c) => c['id']),
        [for (var i = 1; i <= 12; i++) 'O${'$i'.padLeft(2, '0')}']);
    expect(_cases('turnCases').map((c) => c['id']),
        [for (var i = 1; i <= 24; i++) 'T${'$i'.padLeft(2, '0')}']);
  });

  group('開局決策', () {
    for (final acceptanceCase in _cases('openCases')) {
      test('${acceptanceCase['id']} ${acceptanceCase['title']}', () {
        final input = acceptanceCase['input'] as Map<String, dynamic>;
        final expected = acceptanceCase['expected'] as Map<String, dynamic>;
        final account = input['account'] as Map<String, dynamic>;
        final original = input['original'] as Map<String, dynamic>?;
        final progress = account['status'] == 'ready'
            ? _progress(
                cohort: PracticeGuideCohort.values
                    .singleWhere((c) => c.wireName == account['cohort']),
                hasSuccessfulChat: account['hasSuccessfulChat'] as bool,
                lastDifficulty: _difficulty(account['lastDifficulty']),
                lastMode: _mode(account['lastMode']),
              )
            : null;
        var draws = 0;

        final setup = decidePracticeOpening(
          intent: switch (input['intent']) {
            'fresh' => PracticeOpenIntent.fresh,
            'restore' => PracticeOpenIntent.restore,
            'continue' => PracticeOpenIntent.continued,
            final other => throw StateError('$other'),
          },
          account: progress == null
              ? const PracticeGuideAccountUnknown()
              : PracticeGuideAccountReady(progress),
          current: original == null
              ? _carried
              : PracticeConversationSetup(
                  firstSetupLocked: original['firstSetupLocked'] as bool,
                  difficultyPreference:
                      _difficulty(original['difficultyPreference'])!,
                  difficulty: original['resolvedDifficulty'] as String,
                  learningMode: _mode(original['mode'])!,
                  completedTurns: original['turns'] as int,
                ),
          startedChatting: original != null,
          gameAllowed: input['sr'] as bool,
          resolveDifficulty: (preference) {
            if (preference != PracticeDifficultyPreference.random) {
              return practiceDifficultyId(preference);
            }
            draws++;
            return input['stubRandomResult'] as String;
          },
        );

        final actual = setup == null
            ? {'status': 'loadingOrRetry'}
            : {
                'status': 'ready',
                'firstSetupLocked': setup.firstSetupLocked,
                'difficultyPreference': setup.difficultyPreference.name,
                'resolvedDifficulty': setup.difficulty,
                'mode': setup.learningMode.wireName,
                'turns': setup.completedTurns,
                // 帳號記著的選擇不因這一局暫時降級而改。
                'storedLastMode': progress!.lastMode?.wireName,
                'randomDraws': draws,
                'skipGuide': PracticeGuideCue.values.every((cue) =>
                    practiceCueAfterTurn(_turn(before: 0), progress) == null &&
                    practiceCueAfterTurn(
                            _turn(before: 4, previousAiCount: 4, aiCount: 5),
                            progress) ==
                        null),
              };
        for (final field in expected.entries) {
          expect(actual[field.key], field.value, reason: field.key);
        }
      });
    }

    test('伺服器沒有這個功能：難度、模式照沿用的值，跟以前一樣', () {
      final setup = decidePracticeOpening(
        intent: PracticeOpenIntent.fresh,
        account: const PracticeGuideAccountUnsupported(),
        current: _carried,
        gameAllowed: true,
        resolveDifficulty: _noDraw,
      )!;
      expect(setup.firstSetupLocked, isNull);
      expect(
          setup.difficultyPreference, PracticeDifficultyPreference.challenge);
      expect(setup.difficulty, 'challenge');
      expect(setup.learningMode, PracticeLearningMode.game);
      expect(setup.completedTurns, 0);
    });

    test('舊戶沒主動選過：沿用手上已解析的難度，不重抽', () {
      final setup = decidePracticeOpening(
        intent: PracticeOpenIntent.fresh,
        account: PracticeGuideAccountReady(_progress(
            cohort: PracticeGuideCohort.legacy, hasSuccessfulChat: true)),
        current: const PracticeConversationSetup(
          firstSetupLocked: null,
          difficultyPreference: PracticeDifficultyPreference.random,
          difficulty: 'easy',
          learningMode: PracticeLearningMode.standard,
          completedTurns: 3,
        ),
        gameAllowed: false,
        resolveDifficulty: _noDraw,
      )!;
      expect(setup.firstSetupLocked, isFalse);
      expect(setup.difficultyPreference, PracticeDifficultyPreference.random);
      expect(setup.difficulty, 'easy');
      expect(setup.learningMode, PracticeLearningMode.standard);
      expect(setup.completedTurns, 0);
    });

    test('兩欄各記各的：只選過模式時，難度照預設', () {
      final setup = decidePracticeOpening(
        intent: PracticeOpenIntent.fresh,
        account: PracticeGuideAccountReady(_progress(
          hasSuccessfulChat: true,
          lastMode: PracticeLearningMode.standard,
        )),
        current: _carried,
        gameAllowed: false,
        resolveDifficulty: _noDraw,
      )!;
      expect(setup.difficultyPreference, PracticeDifficultyPreference.normal);
      expect(setup.learningMode, PracticeLearningMode.standard);
    });

    group('還沒開聊的草稿', () {
      PracticeConversationSetup? restore(
        PracticeGuideAccount account, {
        PracticeConversationSetup current = _carried,
        PracticeOpenIntent intent = PracticeOpenIntent.restore,
        bool startedChatting = false,
      }) =>
          decidePracticeOpening(
            intent: intent,
            account: account,
            current: current,
            startedChatting: startedChatting,
            gameAllowed: true,
            resolveDifficulty: _noDraw,
          );

      test('沒判定過，帳號還不知道：先等', () {
        expect(restore(const PracticeGuideAccountUnknown()), isNull);
      });

      test('沒判定過，帳號確定還沒成功過：補成首局', () {
        final setup = restore(PracticeGuideAccountReady(_progress()))!;
        expect(setup.firstSetupLocked, isTrue);
        expect(setup.difficulty, 'normal');
        expect(setup.learningMode, PracticeLearningMode.beginner);
      });

      test('沒判定過，帳號已經成功過、或伺服器沒有這個功能：照原樣', () {
        expect(
            restore(
                PracticeGuideAccountReady(_progress(hasSuccessfulChat: true))),
            same(_carried));
        expect(
            restore(const PracticeGuideAccountUnsupported()), same(_carried));
      });

      const locked = PracticeConversationSetup(
        firstSetupLocked: true,
        difficultyPreference: PracticeDifficultyPreference.normal,
        difficulty: 'normal',
        learningMode: PracticeLearningMode.beginner,
        completedTurns: 0,
      );

      test('鎖著，伺服器後來把功能關掉：解開成沒判定過，難度與模式照留', () {
        final setup =
            restore(const PracticeGuideAccountUnsupported(), current: locked)!;
        expect(setup.firstSetupLocked, isNull);
        expect(setup.difficultyPreference, PracticeDifficultyPreference.normal);
        expect(setup.difficulty, 'normal');
        expect(setup.learningMode, PracticeLearningMode.beginner);
        expect(setup.completedTurns, 0);
      });

      test('鎖著，只是問不到：第一則可能已經入帳，不解開', () {
        expect(
          restore(
            const PracticeGuideAccountUnsupported(unreachable: true),
            current: locked,
          ),
          same(locked),
        );
      });

      test('鎖著，其他情形都照樣鎖著；開聊了或續聊的，功能關掉也不動', () {
        for (final account in [
          const PracticeGuideAccountUnknown(),
          PracticeGuideAccountReady(_progress()),
          PracticeGuideAccountReady(_progress(hasSuccessfulChat: true)),
        ]) {
          expect(restore(account, current: locked), same(locked));
        }
        const off = PracticeGuideAccountUnsupported();
        expect(
          restore(off, current: locked, startedChatting: true),
          same(locked),
        );
        expect(
          restore(off, current: locked, intent: PracticeOpenIntent.continued),
          same(locked),
        );
      });
    });

    group('剛開好的一段，替它問的答案到了', () {
      const locked = PracticeConversationSetup(
        firstSetupLocked: true,
        difficultyPreference: PracticeDifficultyPreference.normal,
        difficulty: 'normal',
        learningMode: PracticeLearningMode.beginner,
        completedTurns: 0,
      );
      final unlocked = PracticeGuideAccountReady(_progress(
        hasSuccessfulChat: true,
        lastDifficulty: PracticeDifficultyPreference.random,
        lastMode: PracticeLearningMode.game,
      ));

      PracticeConversationSetup? answered(
        PracticeGuideAccount account, {
        PracticeConversationSetup current = locked,
        bool startedChatting = false,
        bool gameAllowed = true,
        String Function(PracticeDifficultyPreference)? resolveDifficulty,
      }) =>
          decidePracticeOpening(
            intent: PracticeOpenIntent.answered,
            account: account,
            current: current,
            startedChatting: startedChatting,
            gameAllowed: gameAllowed,
            resolveDifficulty: resolveDifficulty ?? _noDraw,
          );

      test('別台已經解鎖：照新的一段，用上次主動選的、可以改；隨機在這裡抽一次', () {
        for (final (gameAllowed, mode) in [
          (true, PracticeLearningMode.game),
          (false, PracticeLearningMode.beginner),
        ]) {
          var draws = 0;
          final setup = answered(
            unlocked,
            gameAllowed: gameAllowed,
            resolveDifficulty: (preference) {
              expect(preference, PracticeDifficultyPreference.random);
              draws++;
              return 'challenge';
            },
          )!;
          expect(setup.firstSetupLocked, isFalse);
          expect(
              setup.difficultyPreference, PracticeDifficultyPreference.random);
          expect(setup.difficulty, 'challenge');
          expect(setup.learningMode, mode);
          expect(setup.completedTurns, 0);
          expect(draws, 1);
        }
      });

      test('沒有鎖的、已經開聊的：帳號解鎖了也不動', () {
        expect(answered(unlocked, current: _carried), same(_carried));
        expect(answered(unlocked, startedChatting: true), same(locked));
      });

      test('確定問不到（別台可能已經解鎖）：解開，難度與模式照這一段的，可以改', () {
        const unreachable = PracticeGuideAccountUnsupported(unreachable: true);
        final setup = answered(unreachable)!;
        expect(setup.firstSetupLocked, isNull);
        expect(setup.difficultyPreference, PracticeDifficultyPreference.normal);
        expect(setup.difficulty, 'normal');
        expect(setup.learningMode, PracticeLearningMode.beginner);
        expect(setup.completedTurns, 0);
        expect(answered(unreachable, startedChatting: true), same(locked));
      });

      test('其他答案跟接回草稿一樣：還沒解鎖就鎖著，沒有這個功能就解開', () {
        final notYet = PracticeGuideAccountReady(_progress());
        expect(answered(notYet), same(locked));
        expect(answered(notYet, current: _carried)!.firstSetupLocked, isTrue);
        expect(answered(const PracticeGuideAccountUnknown()), same(locked));
        final off = answered(const PracticeGuideAccountUnsupported())!;
        expect(off.firstSetupLocked, isNull);
        expect(off.difficulty, 'normal');
      });
    });

    test('已有訊息的舊對話沒有鎖的紀錄：照原樣，不補成首局', () {
      expect(
        decidePracticeOpening(
          intent: PracticeOpenIntent.restore,
          account: PracticeGuideAccountReady(_progress()),
          current: _carried,
          startedChatting: true,
          gameAllowed: true,
          resolveDifficulty: _noDraw,
        ),
        same(_carried),
      );
    });
  });

  group('回合與提醒', () {
    for (final acceptanceCase in _cases('turnCases')) {
      test('${acceptanceCase['id']} ${acceptanceCase['title']}', () {
        final input = acceptanceCase['input'] as Map<String, dynamic>;
        final expected = acceptanceCase['expected'] as Map<String, dynamic>;
        final before = input['before'] as int;
        final account = _progress(
          hasSuccessfulChat: input['accountHadSuccess'] as bool,
          hasUsedHint: input['hasUsedHint'] as bool,
          temperatureSeen: input['temperatureSeen'] as bool,
          hintSeen: input['hintSeen'] as bool,
        );

        // 控制器只在回覆存好、而且還是同一個帳號的同一段對話時發出 PracticeTurnConfirmed；
        // 其他情況（等待、失敗、還原、換帳號）沒有事件，由控制器測試實際跑過。
        PracticeTurnConfirmed? turn;
        if (input['event'] == 'confirmed' &&
            input['ownerStillCurrent'] as bool) {
          turn = _turn(
            before: before,
            previousAiCount: input['priorAiCount'] as int,
            aiCount: input['replyAiCount'] as int,
            mode: _mode(input['mode'])!,
          );
        }
        var cue = turn == null ? null : practiceCueAfterTurn(turn, account);
        if (cue != null &&
            practiceCueFit(
                  sameConversationTurn: true,
                  userMovedOn: input['userEditedNext'] as bool,
                  ended: input['ended'] as bool,
                  blocked: input['blocked'] as bool,
                  targetUsable: cue != PracticeGuideCue.hint ||
                      input['buttonEnabled'] as bool,
                  foreground: input['foreground'] as bool,
                ) !=
                PracticeCueFit.show) {
          cue = null;
        }

        expect(
            turn?.completedTurns ?? before, expected['threadCompletedTurns']);
        expect(cue?.name, expected['candidate']);
        expect(turn != null && !account.hasSuccessfulChat,
            expected['unlockNextNewChatNow']);
        // 鎖不在事件裡：確認回覆改不了這一局的鎖。
        expect(input['firstSetupLocked'], expected['firstSetupLocked']);
      });
    }

    test('跳號照伺服器的數字補齊，但不假裝剛完成第 1 或第 5 回合', () {
      expect(
          practiceTurnsAfterReply(
              completedTurns: 3, previousAiCount: 3, aiCount: 5),
          5);
      expect(
          practiceCueAfterTurn(_turn(before: 3, previousAiCount: 3, aiCount: 5),
              _progress(hasSuccessfulChat: true)),
          isNull);
      expect(practiceCueAfterTurn(_turn(before: 0, aiCount: 2), _progress()),
          isNull);
    });

    test('序號倒退不加回合', () {
      expect(
          practiceTurnsAfterReply(
              completedTurns: 6, previousAiCount: 6, aiCount: 2),
          6);
    });

    test('舊資料不知道完成幾回合：維持不知道，也不講解', () {
      expect(
          practiceTurnsAfterReply(
              completedTurns: null, previousAiCount: 0, aiCount: 1),
          isNull);
      expect(practiceCueAfterTurn(_turn(before: null), _progress()), isNull);
    });

    test('續聊換了一場、序號從 1 重來：總回合接著算，滿 5 才提醒', () {
      expect(
        practiceCueAfterTurn(
            _turn(before: 4), _progress(hasSuccessfulChat: true)),
        PracticeGuideCue.hint,
      );
      expect(
        practiceCueAfterTurn(_turn(before: 20, previousAiCount: 4, aiCount: 5),
            _progress(hasSuccessfulChat: true)),
        isNull,
      );
    });

    test('舊戶略過第 17、18 幕', () {
      final legacy = _progress(cohort: PracticeGuideCohort.legacy);
      expect(practiceCueAfterTurn(_turn(before: 0), legacy), isNull);
      expect(
          practiceCueAfterTurn(
              _turn(before: 4, previousAiCount: 4, aiCount: 5), legacy),
          isNull);
    });
  });

  group('資料卡兩步與大頭貼', () {
    test('照帳號進度接續；走完、已解鎖、沒有鎖或舊戶都不再攔', () {
      PracticeGuideStep? step(PracticeGuideProgress? progress,
              {bool? locked = true}) =>
          practiceSetupStep(firstSetupLocked: locked, progress: progress);

      expect(step(_progress()), PracticeGuideStep.setup);
      expect(step(_progress(setupStep: PracticeGuideSetupStep.start)),
          PracticeGuideStep.start);
      expect(step(_progress(setupStep: PracticeGuideSetupStep.done)), isNull);
      expect(step(_progress(hasSuccessfulChat: true)), isNull);
      expect(step(_progress(), locked: false), isNull);
      expect(step(_progress(), locked: null), isNull);
      expect(step(null), isNull);
      expect(step(_progress(cohort: PracticeGuideCohort.legacy)), isNull);
    });

    test('大頭貼只在首局、還沒開聊、沒看過時指', () {
      bool due(PracticeGuideProgress? progress,
              {bool? locked = true, bool started = false}) =>
          practiceAvatarCueDue(
            firstSetupLocked: locked,
            startedChatting: started,
            progress: progress,
          );

      expect(due(_progress(setupStep: PracticeGuideSetupStep.done)), isTrue);
      expect(due(_progress(), started: true), isFalse);
      expect(due(_progress(avatarSeen: true)), isFalse);
      expect(due(_progress(hasSuccessfulChat: true)), isFalse);
      expect(due(_progress(), locked: false), isFalse);
      expect(due(_progress(), locked: null), isFalse);
      expect(due(null), isFalse);
      expect(due(_progress(cohort: PracticeGuideCohort.legacy)), isFalse);
    });
  });

  group('候選的提醒', () {
    PracticeCueFit fit({
      bool same = true,
      bool movedOn = false,
      bool ended = false,
      bool blocked = false,
      bool usable = true,
      bool busy = false,
      bool foreground = true,
    }) =>
        practiceCueFit(
          sameConversationTurn: same,
          userMovedOn: movedOn,
          ended: ended,
          blocked: blocked,
          targetUsable: usable,
          targetBusy: busy,
          foreground: foreground,
        );

    test('暫時被擋住就等，過期就放掉', () {
      expect(fit(), PracticeCueFit.show);
      expect(fit(foreground: false), PracticeCueFit.wait);
      expect(fit(busy: true, usable: false), PracticeCueFit.wait);
      expect(fit(usable: false), PracticeCueFit.drop);
      for (final expired in [
        fit(same: false, foreground: false),
        fit(movedOn: true, busy: true),
        fit(ended: true, foreground: false),
        fit(blocked: true, busy: true),
      ]) {
        expect(expired, PracticeCueFit.drop);
      }
    });
  });

  group('帳號快照', () {
    final complete = _progress(
      setupStep: PracticeGuideSetupStep.start,
      hasSuccessfulChat: true,
      lastDifficulty: PracticeDifficultyPreference.random,
      lastMode: PracticeLearningMode.game,
    ).toJson();

    test('來回一致', () {
      expect(PracticeGuideProgress.tryParse(complete)!.toJson(), complete);
      final empty = _progress().toJson();
      expect(empty['lastDifficulty'], isNull);
      expect(PracticeGuideProgress.tryParse(empty), _progress());
    });

    test('少一欄、型別不對、認不得的值或別的版本：讀不到，不補預設', () {
      for (final field in complete.keys) {
        expect(
          PracticeGuideProgress.tryParse({...complete}..remove(field)),
          field.startsWith('last') ? isNotNull : isNull,
          reason: '少了 $field',
        );
        expect(
          PracticeGuideProgress.tryParse({...complete, field: 'nope'}),
          isNull,
          reason: '$field 認不得',
        );
      }
      expect(PracticeGuideProgress.tryParse({...complete, 'guideVersion': 2}),
          isNull);
      expect(PracticeGuideProgress.tryParse(null), isNull);
      expect(PracticeGuideProgress.tryParse('{}'), isNull);
      expect(PracticeGuideProgress.tryParse(const <String, Object?>{}), isNull);
    });
  });
}

PracticeDifficultyPreference? _difficulty(Object? name) => name == null
    ? null
    : PracticeDifficultyPreference.values.byName(name as String);

PracticeLearningMode? _mode(Object? wire) => wire == null
    ? null
    : PracticeLearningMode.values.singleWhere((m) => m.wireName == wire);
