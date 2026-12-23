// 首局引導帳號進度的請求格式、回應解析與手機上的那一份。請求與回應的欄位以 `practice_guide.ts` 為準。
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_guide_repository.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_local_data_fence.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/practice_guide_policy.dart';

const _snapshot = <String, dynamic>{
  'guideVersion': 1,
  'revision': 4,
  'cohort': 'new',
  'setupStep': 'start',
  'hasSuccessfulChat': false,
  'hasUsedHint': false,
  'avatarSeen': true,
  'temperatureSeen': false,
  'hintSeen': false,
  'lastDifficulty': null,
  'lastMode': null,
};

void main() {
  final bodies = <Map<String, dynamic>>[];
  setUp(bodies.clear);

  PracticeGuideRepository returning(int status, Object? data) =>
      ApiPracticeGuideRepository(PracticeChatApiService(
        invoker: (fn, {required body}) async {
          expect(fn, 'practice-chat');
          bodies.add(body);
          return PracticeInvokeResponse(status: status, data: data);
        },
      ));

  Future<PracticeGuideAnswer> answer(Future<PracticeGuideReply> reply) async =>
      await reply as PracticeGuideAnswer;

  group('請求', () {
    test('每個動作只帶自己的欄位', () async {
      final repository = returning(200, _snapshot);
      await repository.sync();
      await repository.advance(PracticeGuideSetupStep.done);
      await repository.savePreference(
        expectedRevision: 4,
        difficulty: PracticeDifficultyPreference.random,
      );
      await repository.savePreference(
        expectedRevision: 5,
        mode: PracticeLearningMode.game,
      );
      await repository.claim(PracticeGuideCue.temperature, requestId: 'r-1');
      await repository.ack(PracticeGuideCue.hint, claimToken: 't-1');
      await repository.release(PracticeGuideCue.avatar, claimToken: 't-2');

      Map<String, dynamic> request(
        String action, [
        Map<String, dynamic> fields = const {},
      ]) =>
          {
            'mode': 'practice_guide',
            'action': action,
            'guideVersion': 1,
            ...fields,
          };
      expect(bodies, [
        request('sync'),
        request('advance', {'step': 'done'}),
        request('preference', {'expectedRevision': 4, 'difficulty': 'random'}),
        request('preference', {'expectedRevision': 5, 'practiceMode': 'game'}),
        request('claim', {'cue': 'temperature', 'requestId': 'r-1'}),
        request('ack', {'cue': 'hint', 'claimToken': 't-1'}),
        request('release', {'cue': 'avatar', 'claimToken': 't-2'}),
      ]);
    });
  });

  group('回應', () {
    test('完整快照：照單全收', () async {
      final reply = await answer(returning(200, _snapshot).sync());
      expect(reply.progress.toJson(), _snapshot);
      expect(reply.outcome, PracticeGuideOutcome.accepted);
      expect(reply.claimToken, isNull);
    });

    test('要到顯示權才有 token；沒要到就是 null', () async {
      final granted = await answer(returning(200, {
        ..._snapshot,
        'granted': true,
        'claimToken': 'token-1',
        'expiresAt': '2026-12-22T00:00:30.000Z',
      }).claim(PracticeGuideCue.temperature, requestId: 'r'));
      expect(granted.claimToken, 'token-1');

      final denied = await answer(returning(200, {
        ..._snapshot,
        'granted': false,
      }).claim(PracticeGuideCue.temperature, requestId: 'r'));
      expect(denied.claimToken, isNull);
    });

    test('版本衝突、帳號還不能自選：409 帶著最新快照，不是場次已滿', () async {
      for (final (error, outcome) in [
        (
          'practice_guide_revision_conflict',
          PracticeGuideOutcome.revisionConflict
        ),
        (
          'practice_guide_preference_locked',
          PracticeGuideOutcome.preferenceLocked
        ),
      ]) {
        final reply = await answer(
          returning(409, {'error': error, ..._snapshot}).savePreference(
            expectedRevision: 1,
            mode: PracticeLearningMode.standard,
          ),
        );
        expect(reply.outcome, outcome);
        expect(reply.progress.revision, 4);
      }
    });

    test('舊 server、開關沒開、不認得這一版：伺服器沒有這個功能', () async {
      for (final error in [
        'invalid_mode',
        'unsupported_practice_guide_version',
      ]) {
        expect(
          await returning(400, {'error': error}).sync(),
          isA<PracticeGuideUnsupported>(),
        );
      }
    });

    test('讀不到、回應壞掉：丟例外，不變成空白的進度', () async {
      final broken = <(int, Object?)>[
        (200, null),
        (200, 'ok'),
        (200, {..._snapshot}..remove('hasSuccessfulChat')),
        (200, {..._snapshot, 'cohort': 'vip'}),
        (200, {..._snapshot, 'granted': true}),
        (400, {'error': 'invalid_practice_guide_request'}),
        (401, {'error': 'unauthorized'}),
        (409, {'error': 'practice_guide_revision_conflict'}),
        (409, {'error': 'session_complete', ..._snapshot}),
        (429, {'error': 'quota'}),
        (503, {'error': 'practice_guide_unavailable', 'retryable': true}),
      ];
      for (final (status, data) in broken) {
        await expectLater(
          returning(status, data).sync(),
          throwsA(isA<PracticeApiException>()),
          reason: '$status $data',
        );
      }
    });
  });

  group('手機上的那一份', () {
    final record = PracticeGuideRecord(
      ownerId: 'user-a',
      server: PracticeGuideProgress.tryParse(_snapshot),
      setupStep: PracticeGuideSetupStep.done,
      hasSuccessfulChat: true,
      shownCues: const {
        PracticeGuideCue.temperature: 'token-1',
        PracticeGuideCue.avatar: null,
      },
      chosenDifficulty: const PracticeGuideChoice(
        PracticeDifficultyPreference.easy,
        base: null,
        fresh: true,
      ),
      chosenMode: const PracticeGuideChoice(
        PracticeLearningMode.standard,
        base: PracticeLearningMode.beginner,
      ),
    );

    test('進度＝伺服器給的，加上這台先發生的事', () {
      expect(record.progress!.toJson(), {
        ..._snapshot,
        'setupStep': 'done',
        'hasSuccessfulChat': true,
        'temperatureSeen': true,
        'lastDifficulty': 'easy',
        'lastMode': 'standard',
      });
    });

    test('從沒問到過、或上次說沒有這個功能：沒有進度', () {
      expect(const PracticeGuideRecord(ownerId: 'a').progress, isNull);
      final off = record.copyWith(unsupported: true);
      expect(off.progress, isNull);
      expect(off.copyWith(unsupported: false).progress, record.progress);
    });

    test('存成 JSON 再讀回來都還在；「剛選的」不留到下次開 App', () {
      final restored = PracticeGuideRecord.fromJson(
        jsonDecode(jsonEncode(record.toJson())),
      )!;
      expect(restored.toJson(), record.toJson());
      expect(restored.progress, record.progress);
      expect(restored.shownCues, record.shownCues);
      expect(restored.chosenMode!.base, PracticeLearningMode.beginner);
      expect(record.chosenDifficulty!.fresh, isTrue);
      expect(restored.chosenDifficulty!.fresh, isFalse);
    });

    test('讀不懂就當作沒有', () {
      for (final json in <Object?>[null, 'x', <String, Object?>{}, 3]) {
        expect(PracticeGuideRecord.fromJson(json), isNull);
      }
    });

    group('Hive', () {
      late Box<dynamic> box;
      late HivePracticeGuideStore store;

      setUp(() async {
        Hive.init('./.dart_tool/test_hive_practice_guide');
        box = await Hive.openBox<dynamic>(
          'practice_guide_${DateTime.now().microsecondsSinceEpoch}',
        );
        store = HivePracticeGuideStore(() => box);
      });
      tearDown(() => box.deleteFromDisk());

      test('只讀得到自己帳號的那一份', () async {
        await store.save(record);
        expect(store.load('user-a')!.toJson(), record.toJson());
        expect(store.load('user-b'), isNull);
      });

      test('內容壞掉、box 打不開：讀回沒有，存不進去也不丟例外', () async {
        await box.put(HivePracticeGuideStore.storageKey, '{壞掉');
        expect(store.load('user-a'), isNull);
        await box.put(HivePracticeGuideStore.storageKey, 3);
        expect(store.load('user-a'), isNull);

        final closed = HivePracticeGuideStore(() => throw StateError('closed'));
        expect(closed.load('user-a'), isNull);
        await closed.save(record);
      });
    });

    test('換過帳號、清過資料之後：讀不到也寫不進去', () async {
      var epoch = 0;
      final inner = InMemoryPracticeGuideStore();
      final store = FencedPracticeGuideStore(
        inner,
        PracticeLocalDataFence(
          currentEpoch: () => epoch,
          currentAccess: () => const PracticeDataAccess(
            status: PracticeDataStatus.ready,
            ownerId: 'user-a',
            generation: 1,
          ),
        ),
      );
      await store.save(record);
      expect(store.load('user-a'), isNotNull);

      epoch++;
      expect(store.load('user-a'), isNull);
      await store.save(const PracticeGuideRecord(ownerId: 'user-a'));
      expect(inner.load('user-a'), same(record));
    });
  });
}
