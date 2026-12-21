// 稽核 #6（2026-08-07）：加密 box 損毀/金鑰不符時，openBoxWithRecovery 必須
// 就地重建讓 App 能啟動，而不是丟 HiveError 進啟動死循環；健康 box 的資料
// 絕不能被重建誤殺。
//
// 註：垃圾位元組、金鑰不符這兩種，Hive 自己會把讀不懂的部分截掉、照樣開起來（不丟錯），不會走到刪掉重建；
// 真的丟錯的是 Hive 修不了的情況，例如裡面有這一版不認得的資料型別（新版存的、又裝回舊版）。

import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce_flutter/hive_ce_flutter.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/core/constants/app_constants.dart';
import 'package:vibesync/core/services/storage_service.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';

import '../../../helpers/captured_debug_print.dart';
import '../../../helpers/controllable_hive_files.dart';
import '../../../helpers/controllable_prefs.dart';

/// 這一版不認得的資料型別（新版存進去、又裝回舊版）：Hive 讀到就丟錯、自己修不了，走刪掉重建。
class _NewerVersionValue {
  const _NewerVersionValue(this.text);
  final String text;
}

class _NewerVersionAdapter extends TypeAdapter<_NewerVersionValue> {
  @override
  final int typeId = 223;

  @override
  _NewerVersionValue read(BinaryReader reader) =>
      _NewerVersionValue(reader.readString());

  @override
  void write(BinaryWriter writer, _NewerVersionValue obj) =>
      writer.writeString(obj.text);
}

PracticeCircleFeedSnapshot _feedSnapshot(String owner) =>
    PracticeCircleFeedSnapshot(
      owner: owner,
      savedAt: DateTime.now(),
      items: [
        CirclePost.fromJson({
          'kind': 'post',
          'key': 'c:pb_002:2026-11-27:1',
          'author': {
            'kind': 'passerby',
            'id': 'pb_002',
            'displayName': '米米',
            'handle': 'mimi_bakes03',
            'avatar': {'assetId': 'pb_002', 'glyph': '米'},
          },
          'postedAt': '2026-11-27T04:12:00.000Z',
          'body': '排了四十分鐘的蔥油餅',
          'topicCode': 'D01',
          'counts': {'likes': 1, 'replies': 0},
          'thread': {'status': 'ready', 'preview': <Object?>[]},
        })!,
      ],
      features: const CircleFeatures(circle: true, feedCache: true),
    );

/// 真的檔案 IO 什麼時候做完不看 event loop 轉幾圈：等到 [condition] 成立，最多 5 秒；逾時不在這裡報錯，交給後面的
/// expect 報出來。
Future<void> _waitFor(bool Function() condition) async {
  final deadline = DateTime.now().add(const Duration(seconds: 5));
  while (!condition() && DateTime.now().isBefore(deadline)) {
    await Future<void>.delayed(const Duration(milliseconds: 1));
  }
}

void main() {
  late Directory tempDir;
  final keyA = List<int>.generate(32, (i) => i);
  final keyB = List<int>.generate(32, (i) => 31 - i);

  setUp(() async {
    tempDir = await Directory.systemTemp.createTemp('hive_recovery_test');
    Hive.init(tempDir.path);
  });

  tearDown(() async {
    await Hive.close();
    await tempDir.delete(recursive: true);
  });

  /// 寫一個這一版讀不懂的 box：開的時候丟錯、重試也一樣，最後刪掉重建。
  Future<void> writeUnreadableBox(
    String name, {
    Map<String, Object> before = const {},
  }) async {
    if (!Hive.isAdapterRegistered(223)) {
      Hive.registerAdapter(_NewerVersionAdapter());
    }
    final box = await Hive.openBox(name, encryptionCipher: HiveAesCipher(keyA));
    for (final entry in before.entries) {
      await box.put(entry.key, entry.value);
    }
    await box.put('saved_by_newer_version', const _NewerVersionValue('x'));
    await box.close();
    // 裝回舊版：不認得這個型別。
    Hive.resetAdapters();
  }

  test('健康 box 開啟不動資料', () async {
    final box = await Hive.openBox(
      'healthy_box',
      encryptionCipher: HiveAesCipher(keyA),
    );
    await box.put('k', 'v');
    await box.close();

    final reopened = await StorageService.openBoxWithRecovery(
      'healthy_box',
      cipher: HiveAesCipher(keyA),
    );
    expect(reopened.get('k'), 'v');
  });

  test('box 檔是垃圾位元組 → 重建為可用空 box', () async {
    final file = File('${tempDir.path}/corrupt_box.hive');
    await file.writeAsBytes(List<int>.filled(64, 0x5a));

    final box = await StorageService.openBoxWithRecovery(
      'corrupt_box',
      cipher: HiveAesCipher(keyA),
    );
    expect(box.isEmpty, isTrue);
    await box.put('k', 'v');
    expect(box.get('k'), 'v');
  });

  test('金鑰不符（備份還原情境）→ 重建為可用空 box', () async {
    final box = await Hive.openBox(
      'keyswap_box',
      encryptionCipher: HiveAesCipher(keyA),
    );
    await box.put('k', 'v');
    await box.close();

    final recovered = await StorageService.openBoxWithRecovery(
      'keyswap_box',
      cipher: HiveAesCipher(keyB),
    );
    expect(recovered.isEmpty, isTrue);
    await recovered.put('k2', 'v2');
    expect(recovered.get('k2'), 'v2');
  });

  test('這一版讀不懂的資料型別（新版存的、又裝回舊版）→ 刪掉重建為可用空 box', () async {
    await writeUnreadableBox('unreadable_box', before: {'k': 'v'});

    final box = await StorageService.openBoxWithRecovery(
      'unreadable_box',
      cipher: HiveAesCipher(keyA),
    );
    expect(box.isEmpty, isTrue);
    await box.put('k2', 'v2');
    expect(box.get('k2'), 'v2');
  });

  group('重建前刪檔：撞上 Hive 自己在背景收尾', () {
    test('第一次丟「找不到檔案」（lock 檔剛被 Hive 刪掉）：再刪一次就過', () async {
      final calls = <String>[];
      await StorageService.deleteBoxForRecreate(
        'raced_box',
        deleteBoxFromDisk: (name) async {
          calls.add(name);
          if (calls.length == 1) {
            throw const PathNotFoundException(
              'raced_box.lock',
              OSError('No such file or directory', 2),
              'Cannot delete file',
            );
          }
        },
      );
      expect(calls, ['raced_box', 'raced_box']);
    });

    test('第一次就刪掉：只刪一次', () async {
      final calls = <String>[];
      await StorageService.deleteBoxForRecreate(
        'clean_box',
        deleteBoxFromDisk: (name) async => calls.add(name),
      );
      expect(calls, ['clean_box']);
    });

    test('兩次都刪不掉：照舊往外丟', () async {
      var calls = 0;
      await expectLater(
        StorageService.deleteBoxForRecreate(
          'stuck_box',
          deleteBoxFromDisk: (_) async {
            calls++;
            throw const FileSystemException(
                'Permission denied', 'stuck_box.hive');
          },
        ),
        throwsA(isA<FileSystemException>()),
      );
      expect(calls, 2);
    });
  });

  group('重建之後補紀錄（onRecreated，#176 主審第 2 輪第 1 件）', () {
    test('健康 box：不呼叫', () async {
      final box = await Hive.openBox(
        'healthy_hook_box',
        encryptionCipher: HiveAesCipher(keyA),
      );
      await box.put('k', 'v');
      await box.close();

      var calls = 0;
      final reopened = await StorageService.openBoxWithRecovery(
        'healthy_hook_box',
        cipher: HiveAesCipher(keyA),
        onRecreated: (_) async => calls++,
      );
      expect(calls, 0);
      expect(reopened.get('k'), 'v');
    });

    test('Hive 自己截掉就開得起來的（垃圾位元組）：不算重建，不呼叫', () async {
      final file = File('${tempDir.path}/truncated_hook_box.hive');
      await file.writeAsBytes(List<int>.filled(64, 0x5a));

      var calls = 0;
      final box = await StorageService.openBoxWithRecovery(
        'truncated_hook_box',
        cipher: HiveAesCipher(keyA),
        onRecreated: (_) async => calls++,
      );
      expect(box.isEmpty, isTrue);
      expect(calls, 0);
    });

    test('讀不懂、刪掉重建：呼叫一次，拿到的就是重建後的 box', () async {
      await writeUnreadableBox('corrupt_hook_box');

      final seen = <Box<dynamic>>[];
      final box = await StorageService.openBoxWithRecovery(
        'corrupt_hook_box',
        cipher: HiveAesCipher(keyA),
        onRecreated: (recreated) async => seen.add(recreated),
      );
      expect(seen, hasLength(1));
      expect(seen.single, same(box));
      expect(box.containsKey('saved_by_newer_version'), isFalse);
    });

    test('補紀錄失敗：照樣回傳可用的 box，不擋啟動', () async {
      await writeUnreadableBox('corrupt_hook_fail_box');

      final box = await StorageService.openBoxWithRecovery(
        'corrupt_hook_fail_box',
        cipher: HiveAesCipher(keyA),
        onRecreated: (_) async => throw StateError('disk'),
      );
      await box.put('k', 'v');
      expect(box.get('k'), 'v');
    });

    test('settings 刪掉重建：練習室資料的主人記成「不知道是誰的」，資料關卡下一次比對會先清', () async {
      // 原本記著 A，但這一版讀不懂整個 box：重建之後主人的紀錄也不見了。
      await writeUnreadableBox(
        AppConstants.settingsBox,
        before: {HivePracticeDataOwnerStore.storageKey: 'user-a'},
      );

      final settings = await StorageService.openSettingsBox(
        HiveAesCipher(keyA),
      );
      expect(
        HivePracticeDataOwnerStore(() => settings).read(),
        PracticeDataOwnerStore.unknownOwner,
      );
    });

    test('settings 好好的：主人照舊，不補記', () async {
      final box = await Hive.openBox(
        AppConstants.settingsBox,
        encryptionCipher: HiveAesCipher(keyA),
      );
      await box.put(HivePracticeDataOwnerStore.storageKey, 'user-a');
      await box.close();

      final settings = await StorageService.openSettingsBox(
        HiveAesCipher(keyA),
      );
      expect(HivePracticeDataOwnerStore(() => settings).read(), 'user-a');
    });
  });
  group('首頁快照的盒子開不了：這一次開 App 不用快照，照樣往下啟動（#234 主審第 1 輪 P1-1，Bruce 2026-12-18 選定）', () {
    const name = AppConstants.practiceCircleFeedSnapshotBox;

    setUp(() {
      StorageService.practiceCircleFeedSnapshots = null;
      SharedPreferences.setMockInitialValues({});
    });
    tearDown(() {
      StorageService.practiceCircleFeedSnapshots = null;
      StorageService.practiceCircleFeedSnapshotPrefs =
          SharedPreferences.getInstance;
    });

    /// SharedPreferences 裡「下次開得了先整盒清」那一筆（#236 主審第 1 輪 P1：不記在 settings）。
    Future<bool?> clearOnOpenNote() async =>
        (await SharedPreferences.getInstance())
            .getBool(kPracticeCircleFeedSnapshotClearOnOpenKey);

    test('最多等 3 秒（Bruce 選定）', () {
      expect(kPracticeCircleFeedSnapshotOpenWait, const Duration(seconds: 3));
    });

    test('好好的盒子：照常開，快照存在這一盒', () async {
      await StorageService.openPracticeCircleFeedSnapshotBox(
        HiveAesCipher(keyA),
      );
      final store = StorageService.practiceCircleFeedSnapshots;
      expect(store, isA<HivePracticeCircleFeedSnapshotStore>());
      await store.write(_feedSnapshot('user-a'));
      expect(
        Hive.box(name).containsKey(kPracticeCircleFeedSnapshotKey),
        isTrue,
      );
      expect(store.read(owner: 'user-a', now: DateTime.now()), isNotNull);
    });

    for (final failure in ['建新檔失敗（例如手機空間不夠，主審重現的那一種）', '開檔失敗']) {
      test('每一次都$failure（開、重試、刪掉重建都一樣）：不丟錯，這一次不存、不讀；清除與整盒清在 SharedPreferences 記一筆「下次開得了先整盒清」就算確認，不碰 settings（#236 主審第 1 輪 P1）', () async {
        // 開 App 時 settings 在快照的盒子之前開好（[StorageService.initialize] 的順序）。
        final settings = await StorageService.openSettingsBox(
          HiveAesCipher(keyA),
        );
        final createFails = failure.startsWith('建新檔');
        final files = HiveFileControl();
        if (createFails) {
          files.failCreates = 1000;
        } else {
          files.failOpens = 1000;
        }
        await files.run(
          () => StorageService.openPracticeCircleFeedSnapshotBox(
            HiveAesCipher(keyA),
          ),
        );
        expect(
          createFails ? files.creates : files.opens,
          greaterThanOrEqualTo(3),
          reason: '開、重試、刪掉重建都試過',
        );
        expect(Hive.isBoxOpen(name), isFalse);

        final store = StorageService.practiceCircleFeedSnapshots;
        expect(store, isA<UnavailablePracticeCircleFeedSnapshotStore>());
        await store.write(_feedSnapshot('user-a'));
        expect(store.read(owner: 'user-a', now: DateTime.now()), isNull);
        expect(await clearOnOpenNote(), isNull, reason: '沒有清除就不記');
        await store.clear().timeout(const Duration(seconds: 1));
        expect(await clearOnOpenNote(), isTrue);
        await store.wipe().timeout(const Duration(seconds: 1));
        expect(store.clearPending, isFalse);
        expect(await clearOnOpenNote(), isTrue);
        expect(settings.isEmpty, isTrue, reason: '不記在 settings');
      });
    }

    test('開檔一直不回來：等到上限就往下走、這一次不用快照；晚一點才開好的盒子，這一次也不用', () async {
      final files = HiveFileControl();
      final open = files.holdNextOpen();
      addTearDown(open.release);
      final elapsed = Stopwatch()..start();
      await files
          .run(
            () => StorageService.openPracticeCircleFeedSnapshotBox(
              HiveAesCipher(keyA),
              wait: const Duration(milliseconds: 200),
            ),
          )
          .timeout(const Duration(seconds: 5));
      elapsed.stop();
      expect(open.isReached, isTrue);
      expect(elapsed.elapsed, lessThan(const Duration(seconds: 2)));
      final store = StorageService.practiceCircleFeedSnapshots;
      expect(store, isA<UnavailablePracticeCircleFeedSnapshotStore>());

      open.release();
      await _waitFor(() => Hive.isBoxOpen(name));
      expect(Hive.isBoxOpen(name), isTrue, reason: '晚一點才開好');
      expect(StorageService.practiceCircleFeedSnapshots, same(store));
      await store.write(_feedSnapshot('user-a'));
      expect(Hive.box(name).isEmpty, isTrue, reason: '這一次不存進晚開好的盒子');
      expect(store.read(owner: 'user-a', now: DateTime.now()), isNull);
    });

    test('上一次清到一半（待清除標記還在）：這一次開不了誰都讀不到；下一次開得了，讀的時候先看標記，不用、再清一次', () async {
      // 上一次開 App：A 的快照清到一半，標記與快照都留在手機上。
      final before = await Hive.openBox(
        name,
        encryptionCipher: HiveAesCipher(keyA),
      );
      await before.put(
        kPracticeCircleFeedSnapshotKey,
        encodePracticeCircleFeedSnapshot(_feedSnapshot('user-a')),
      );
      await before.put(kPracticeCircleFeedSnapshotPendingClearKey, true);
      await before.close();

      // 這一次：開檔一直不回來。
      final files = HiveFileControl();
      final open = files.holdNextOpen();
      addTearDown(open.release);
      await files.run(
        () => StorageService.openPracticeCircleFeedSnapshotBox(
          HiveAesCipher(keyA),
          wait: const Duration(milliseconds: 200),
        ),
      );
      expect(
        StorageService.practiceCircleFeedSnapshots
            .read(owner: 'user-a', now: DateTime.now()),
        isNull,
      );
      open.release();
      await _waitFor(() => Hive.isBoxOpen(name));
      expect(
        Hive.box(name).containsKey(kPracticeCircleFeedSnapshotKey),
        isTrue,
        reason: '檔案裡還在，這一次誰都讀不到',
      );
      await Hive.box(name).close();

      // 下一次開 App：開得了盒子。
      StorageService.practiceCircleFeedSnapshots = null;
      await StorageService.openPracticeCircleFeedSnapshotBox(
        HiveAesCipher(keyA),
      );
      final next = StorageService.practiceCircleFeedSnapshots;
      expect(next, isA<HivePracticeCircleFeedSnapshotStore>());
      expect(next.read(owner: 'user-a', now: DateTime.now()), isNull,
          reason: '同一個帳號、還在有效期限內，只因為標記還在就不用');
      await _waitFor(() => Hive.box(name).isEmpty);
      expect(Hive.box(name).isEmpty, isTrue, reason: '讀的時候再清一次');
    });

    /// 手機上留著 [owner] 的快照（還在有效期限內），沒有待清除標記。
    Future<void> storeSnapshotOnDisk(String owner) async {
      final box = await Hive.openBox(
        name,
        encryptionCipher: HiveAesCipher(keyA),
      );
      await box.put(
        kPracticeCircleFeedSnapshotKey,
        encodePracticeCircleFeedSnapshot(_feedSnapshot(owner)),
      );
      await box.close();
    }

    test('上一次開 App 盒子開不了、A 登出（清不到盒子，在 SharedPreferences 記一筆）：這一次開得了，先整盒清；清掉之前讀不到，A 再登入也看不到登出前那一份；清掉才拿掉那一筆（#234 主審第 2 輪開開關之前第 3 項，Bruce 2026-12-19 選定）', () async {
      final prefs = await SharedPreferences.getInstance();
      await storeSnapshotOnDisk('user-a');

      // 上一次開 App：開檔一直不回來，這一次不用快照；A 登出，練習室資料關卡清練習室的資料。
      final files = HiveFileControl();
      final open = files.holdNextOpen();
      addTearDown(open.release);
      await files.run(
        () => StorageService.openPracticeCircleFeedSnapshotBox(
          HiveAesCipher(keyA),
          wait: const Duration(milliseconds: 200),
        ),
      );
      final unavailable = StorageService.practiceCircleFeedSnapshots;
      expect(unavailable, isA<UnavailablePracticeCircleFeedSnapshotStore>());
      // 登出：練習室資料關卡（`StorageService.clearPracticeRoomState`）最後清的就是這個。
      await unavailable.clear().timeout(const Duration(seconds: 1));
      expect(unavailable.clearPending, isFalse, reason: '登出不會一直失敗');
      expect(prefs.getBool(kPracticeCircleFeedSnapshotClearOnOpenKey), isTrue);
      open.release();
      await _waitFor(() => Hive.isBoxOpen(name));
      expect(
        Hive.box(name).containsKey(kPracticeCircleFeedSnapshotKey),
        isTrue,
        reason: '這一次清不到：A 登出前那一份還在檔案裡',
      );
      await Hive.box(name).close();

      // 這一次開 App：開得了。
      StorageService.practiceCircleFeedSnapshots = null;
      await StorageService.openPracticeCircleFeedSnapshotBox(
        HiveAesCipher(keyA),
      );
      final store = StorageService.practiceCircleFeedSnapshots;
      expect(store, isA<HivePracticeCircleFeedSnapshotStore>());
      expect(store.read(owner: 'user-a', now: DateTime.now()), isNull,
          reason: '清掉之前讀不到：A 24 小時內再登入，也看不到自己登出前那一份');
      await _waitFor(
        () => !prefs.containsKey(kPracticeCircleFeedSnapshotClearOnOpenKey),
      );
      expect(
        prefs.containsKey(kPracticeCircleFeedSnapshotClearOnOpenKey),
        isFalse,
        reason: '清掉才拿掉那一筆',
      );
      final box = Hive.box(name);
      expect(box.isEmpty, isTrue);
      expect(File(box.path!).lengthSync(), 0, reason: '整盒清：舊的位元組也截掉');
      expect(store.clearPending, isFalse);
      expect(store.read(owner: 'user-a', now: DateTime.now()), isNull);

      await store.write(_feedSnapshot('user-a'));
      expect(store.read(owner: 'user-a', now: DateTime.now()), isNotNull,
          reason: '清完照常存、照常讀');
    });

    test('那一筆在、這一次整盒清不掉（截檔失敗）：那一筆留著，這一次讀不到；下次開 App 再整盒清', () async {
      final prefs = await SharedPreferences.getInstance();
      await storeSnapshotOnDisk('user-a');
      await prefs.setBool(kPracticeCircleFeedSnapshotClearOnOpenKey, true);

      final files = HiveFileControl();
      final truncate = files.holdNextTruncate();
      addTearDown(truncate.release);
      await files.run(
        () => StorageService.openPracticeCircleFeedSnapshotBox(
          HiveAesCipher(keyA),
        ),
      );
      final store = StorageService.practiceCircleFeedSnapshots;
      expect(store.read(owner: 'user-a', now: DateTime.now()), isNull);
      await truncate.reached;
      truncate.fail();
      await _waitFor(() => !store.clearPending);
      expect(store.read(owner: 'user-a', now: DateTime.now()), isNull,
          reason: '這一次照樣讀不到');
      expect(prefs.getBool(kPracticeCircleFeedSnapshotClearOnOpenKey), isTrue,
          reason: '清不掉就留著，下次開 App 再清');
      await Hive.box(name).close();

      // 下次開 App：整盒清得掉。
      StorageService.practiceCircleFeedSnapshots = null;
      await StorageService.openPracticeCircleFeedSnapshotBox(
        HiveAesCipher(keyA),
      );
      await _waitFor(
        () => !prefs.containsKey(kPracticeCircleFeedSnapshotClearOnOpenKey),
      );
      expect(
        prefs.containsKey(kPracticeCircleFeedSnapshotClearOnOpenKey),
        isFalse,
      );
      expect(File(Hive.box(name).path!).lengthSync(), 0);
    });

    test('沒有那一筆：照常開，不清（手機上那一份照常給同一個帳號用）', () async {
      await storeSnapshotOnDisk('user-a');
      await StorageService.openPracticeCircleFeedSnapshotBox(
        HiveAesCipher(keyA),
      );
      final store = StorageService.practiceCircleFeedSnapshots;
      expect(store.read(owner: 'user-a', now: DateTime.now()), isNotNull);
      await pumpEventQueue();
      expect(
        Hive.box(name).containsKey(kPracticeCircleFeedSnapshotKey),
        isTrue,
      );
    });

    test('開好盒子之後查一次檔案大小（#234 主審第 2 輪開開關之前第 2 項）：從來沒寫過的盒子，刪帳號不截檔、不再查', () async {
      final files = HiveFileControl();
      await files.run(
        () => StorageService.openPracticeCircleFeedSnapshotBox(
          HiveAesCipher(keyA),
        ),
      );
      final store = StorageService.practiceCircleFeedSnapshots;
      // 開盒時那一次查完之前就刪帳號，也是等它查完（#236 主審第 1 輪 P2-2）；在受控的檔案層裡跑，刪帳號要是再查
      // 檔案大小也數得到。
      await files.run(store.wipe).timeout(const Duration(seconds: 2));
      expect(files.lengths, 1, reason: '只有開盒時查的那一次');
      expect(files.truncates, 0);
      expect(store.clearPending, isFalse);
    });

    test('讀「下次開得了先整盒清」那一筆一直不回來（SharedPreferences 卡住）：最多等 1 秒就往下開；不知道有沒有，當作有、照樣整盒清，記一行（#236 主審第 2 輪開開關之前第 1 項，Bruce 2026-12-19 選定）', () async {
      await storeSnapshotOnDisk('user-a');
      final logs = captureDebugPrint();
      StorageService.practiceCircleFeedSnapshotPrefs =
          () => Completer<SharedPreferences>().future;
      final elapsed = Stopwatch()..start();
      await StorageService.openPracticeCircleFeedSnapshotBox(
        HiveAesCipher(keyA),
      ).timeout(const Duration(seconds: 5));
      elapsed.stop();
      expect(elapsed.elapsed,
          greaterThanOrEqualTo(kPracticeCircleFeedSnapshotClearOnOpenNoteWait));
      expect(
        elapsed.elapsed,
        lessThan(
          kPracticeCircleFeedSnapshotClearOnOpenNoteWait +
              const Duration(seconds: 2),
        ),
        reason: '最多等 1 秒（加 2 秒容差：CI 機器慢）',
      );
      final store = StorageService.practiceCircleFeedSnapshots;
      expect(store, isA<HivePracticeCircleFeedSnapshotStore>());
      expect(store.read(owner: 'user-a', now: DateTime.now()), isNull,
          reason: '當作有：清掉之前讀不到，A 再登入也看不到之前那一份');
      await _waitFor(() => !store.clearPending);
      expect(store.clearPending, isFalse);
      expect(File(Hive.box(name).path!).lengthSync(), 0, reason: '整盒清');
      expect(
          logs.where((line) => line.contains('clearing anyway')), hasLength(1));
    });

    for (final noted in [true, false]) {
      test('讀那一筆時 SharedPreferences 第一次載入丟錯（手機上${noted ? '有' : '沒有'}那一筆）：當作有、照樣整盒清，記一行；清完再載一次，${noted ? '拿掉那一筆' : '沒有那一筆就不寫'}（#236 主審第 2 輪開開關之前第 1 項）', () async {
        const key = kPracticeCircleFeedSnapshotClearOnOpenKey;
        await storeSnapshotOnDisk('user-a');
        final logs = captureDebugPrint();
        final prefs = ControllablePrefs({if (noted) key: true});
        var loads = 0;
        StorageService.practiceCircleFeedSnapshotPrefs = () async {
          loads++;
          if (loads == 1) throw StateError('injected first load failure');
          return prefs;
        };
        await StorageService.openPracticeCircleFeedSnapshotBox(
          HiveAesCipher(keyA),
        ).timeout(const Duration(seconds: 5));
        final store = StorageService.practiceCircleFeedSnapshots;
        expect(store.read(owner: 'user-a', now: DateTime.now()), isNull,
            reason: '當作有：清掉之前讀不到');
        await _waitFor(() => !store.clearPending && loads == 2);
        await pumpEventQueue();
        expect(File(Hive.box(name).path!).lengthSync(), 0, reason: '整盒清');
        expect(prefs.persisted.containsKey(key), isFalse);
        expect(prefs.removes[key], noted ? 1 : isNull,
            reason: noted ? '清完才拿掉那一筆' : '沒有那一筆：不多寫一次');
        expect(logs.where((line) => line.contains('clearing anyway')),
            hasLength(1));
      });
    }

    test('那一筆不是 true（型別不對，例如存成字串）：當作有、照樣整盒清，記一行；清完拿掉它（#236 主審第 2 輪開開關之前第 1 項）', () async {
      const key = kPracticeCircleFeedSnapshotClearOnOpenKey;
      await storeSnapshotOnDisk('user-a');
      final logs = captureDebugPrint();
      final prefs = ControllablePrefs({key: 'true'});
      StorageService.practiceCircleFeedSnapshotPrefs = () async => prefs;
      await StorageService.openPracticeCircleFeedSnapshotBox(
        HiveAesCipher(keyA),
      ).timeout(const Duration(seconds: 5));
      final store = StorageService.practiceCircleFeedSnapshots;
      expect(store.read(owner: 'user-a', now: DateTime.now()), isNull);
      await _waitFor(() => !prefs.persisted.containsKey(key));
      expect(prefs.persisted.containsKey(key), isFalse, reason: '清完拿掉它');
      expect(File(Hive.box(name).path!).lengthSync(), 0, reason: '整盒清');
      expect(
          logs.where((line) => line.contains('clearing anyway')), hasLength(1));
    });

    test('整盒清完、拿掉那一筆回 false（Android 寫不進去）：記一行，整盒清照樣確認；那一筆還在手機上，下次開 App 再整盒清一次，只少了快照（#236 主審第 2 輪開開關之前第 2 項，Bruce 2026-12-19 選定）', () async {
      const key = kPracticeCircleFeedSnapshotClearOnOpenKey;
      await storeSnapshotOnDisk('user-a');
      final logs = captureDebugPrint();
      final prefs = ControllablePrefs({key: true})..rejectingKeys.add(key);
      StorageService.practiceCircleFeedSnapshotPrefs = () async => prefs;
      await StorageService.openPracticeCircleFeedSnapshotBox(
        HiveAesCipher(keyA),
      ).timeout(const Duration(seconds: 5));
      final store = StorageService.practiceCircleFeedSnapshots;
      await _waitFor(
        () => logs.any((line) => line.contains('note not removed')),
      );
      expect(prefs.removes[key], 1);
      expect(
          logs.where((line) => line.contains('note not removed')), hasLength(1),
          reason: '回 false 記一行');
      expect(prefs.persisted[key], isTrue, reason: '還在手機上');
      expect(store.clearPending, isFalse, reason: '整盒清照樣確認');
      expect(File(Hive.box(name).path!).lengthSync(), 0);

      // 之後照常存、照常讀：B 登入，存了自己的那一份。
      await store.write(_feedSnapshot('user-b'));
      expect(store.read(owner: 'user-b', now: DateTime.now()), isNotNull);
      await Hive.box(name).close();

      // 下次開 App：那一筆還在，再整盒清一次（B 存的那一份也清掉）；這次拿得掉。
      final next = prefs.nextLaunch();
      StorageService.practiceCircleFeedSnapshotPrefs = () async => next;
      StorageService.practiceCircleFeedSnapshots = null;
      await StorageService.openPracticeCircleFeedSnapshotBox(
        HiveAesCipher(keyA),
      ).timeout(const Duration(seconds: 5));
      final again = StorageService.practiceCircleFeedSnapshots;
      expect(again.read(owner: 'user-b', now: DateTime.now()), isNull,
          reason: '再整盒清一次：只少了快照，不會讀到別人的');
      await _waitFor(() => !next.persisted.containsKey(key));
      expect(next.persisted.containsKey(key), isFalse);
      expect(again.clearPending, isFalse);
      expect(File(Hive.box(name).path!).lengthSync(), 0);
    });

    test('拿掉那一筆一直不回來（SharedPreferences 卡住）：整盒清照樣做完並確認，之後的清除、存、讀都不等它（#236 主審第 1 輪 P1）', () async {
      await storeSnapshotOnDisk('user-a');
      final prefs = ControllablePrefs({
        kPracticeCircleFeedSnapshotClearOnOpenKey: true,
      })
        ..hangingKeys.add(kPracticeCircleFeedSnapshotClearOnOpenKey);
      StorageService.practiceCircleFeedSnapshotPrefs = () async => prefs;
      await StorageService.openPracticeCircleFeedSnapshotBox(
        HiveAesCipher(keyA),
      ).timeout(const Duration(seconds: 5));
      final store = StorageService.practiceCircleFeedSnapshots;
      await _waitFor(
        () => prefs.removes[kPracticeCircleFeedSnapshotClearOnOpenKey] == 1,
      );
      expect(prefs.removes[kPracticeCircleFeedSnapshotClearOnOpenKey], 1,
          reason: '整盒清完才拿掉那一筆（卡在寫進手機那一步）');
      expect(store.clearPending, isFalse);
      expect(File(Hive.box(name).path!).lengthSync(), 0);

      await store.clear().timeout(const Duration(seconds: 1));
      await store
          .write(_feedSnapshot('user-a'))
          .timeout(const Duration(seconds: 1));
      expect(store.read(owner: 'user-a', now: DateTime.now()), isNotNull);
    });

    group('靜音之後（clearAfterMute，PR-10b 之二，Bruce 2026-12-19 選定「背景清快照＋記『下次先清』」）',
        () {
      const key = kPracticeCircleFeedSnapshotClearOnOpenKey;

      /// 開一次 App：SharedPreferences 用 [prefs]，快照的盒子在 [files] 的檔案層裡開（之後的寫檔都受控）。
      Future<PracticeCircleFeedSnapshotStore> launch(
        ControllablePrefs prefs, {
        HiveFileControl? files,
      }) async {
        StorageService.practiceCircleFeedSnapshots = null;
        StorageService.practiceCircleFeedSnapshotPrefs = () async => prefs;
        Future<void> open() => StorageService.openPracticeCircleFeedSnapshotBox(
              HiveAesCipher(keyA),
            );
        await (files == null ? open() : files.run(open));
        return StorageService.practiceCircleFeedSnapshots;
      }

      test(
          '手機上有那一份，這一次的清除寫不進去（連待清除標記也寫不進去），App 就被收掉：SharedPreferences 記了一筆，下次開 App 先整盒清，不畫靜音之前那一份；清掉才拿掉那一筆',
          () async {
        await storeSnapshotOnDisk('user-a');
        final prefs = ControllablePrefs();
        final files = HiveFileControl();
        final store = await launch(prefs, files: files);
        expect(store, isA<HivePracticeCircleFeedSnapshotStore>());
        expect(store.read(owner: 'user-a', now: DateTime.now()), isNotNull);

        files.failWrites = 1000;
        store.clearAfterMute();
        expect(store.read(owner: 'user-a', now: DateTime.now()), isNull,
            reason: '這一次一靜音就讀不到');
        await _waitFor(() => prefs.persisted[key] == true);
        // 排在列裡的清除（靜音的那一次，加上上面讀的時候再排的一次）都做完才看盒子：Hive 寫檔失敗時，新的值先放進
        // 記憶體，做完一次真的檔案操作（`setPosition`）才還原，什麼時候做完不看 event loop 轉幾圈。全套一起跑、機器忙
        // 的時候，固定輪數的 `pumpEventQueue` 等不到，會看到還沒還原的待清除標記。再排一次清除、等它也寫不進去：列照
        // 順序做，它回來時前面的都做完、也還原了。
        await expectLater(store.clear(), throwsA(isA<FileSystemException>()));
        expect(files.writes, greaterThan(0), reason: '真的試著寫檔');
        expect(prefs.persisted[key], isTrue);
        final box = Hive.box(name);
        expect(box.containsKey(kPracticeCircleFeedSnapshotKey), isTrue,
            reason: '清除寫不進去：靜音之前那一份還在檔案裡');
        expect(box.containsKey(kPracticeCircleFeedSnapshotPendingClearKey),
            isFalse,
            reason: '待清除標記也寫不進去');
        await box.close();

        // 下次開 App。
        final next = prefs.nextLaunch();
        final reopened = await launch(next);
        expect(reopened.read(owner: 'user-a', now: DateTime.now()), isNull,
            reason: '同一個帳號、還在 24 小時內，也不畫靜音之前那一份');
        await _waitFor(() => !next.persisted.containsKey(key));
        expect(next.persisted.containsKey(key), isFalse, reason: '清掉才拿掉那一筆');
        expect(Hive.box(name).isEmpty, isTrue);
        expect(File(Hive.box(name).path!).lengthSync(), 0);
        expect(reopened.clearPending, isFalse);
      });

      test(
          '清除排在卡住的寫檔後面（#233 主審第 2 輪的第 2 個問題）：一靜音就讀不到，那一筆照樣馬上記進手機，不等那一列；寫檔回來之後清掉並確認',
          () async {
        final prefs = ControllablePrefs();
        final files = HiveFileControl();
        final store = await launch(prefs, files: files);
        await store.write(_feedSnapshot('user-a'));
        final held = files.holdNextWrite();
        addTearDown(held.release);
        final writing = store.write(_feedSnapshot('user-a'));
        await held.reached;

        store.clearAfterMute();
        expect(store.read(owner: 'user-a', now: DateTime.now()), isNull);
        await _waitFor(() => prefs.persisted[key] == true);
        expect(prefs.persisted[key], isTrue, reason: '不等卡住的寫檔');
        expect(
          Hive.box(name)
              .containsKey(kPracticeCircleFeedSnapshotPendingClearKey),
          isFalse,
          reason: '清除還排在卡住的寫檔後面',
        );

        held.release();
        await writing;
        await _waitFor(() => !store.clearPending);
        expect(store.clearPending, isFalse);
        expect(Hive.box(name).containsKey(kPracticeCircleFeedSnapshotKey),
            isFalse);
      });

      test(
          '還剩的風險（Bruce 2026-12-18 接受）：那一筆也記不進去（回 false）、清除也寫不進去，App 就被收掉：下次開 App 讀得到靜音之前那一份',
          () async {
        await storeSnapshotOnDisk('user-a');
        final prefs = ControllablePrefs()..rejectingKeys.add(key);
        final files = HiveFileControl();
        final store = await launch(prefs, files: files);
        files.failWrites = 1000;
        store.clearAfterMute();
        expect(store.read(owner: 'user-a', now: DateTime.now()), isNull,
            reason: '這一次照樣讀不到');
        await _waitFor(() => prefs.writes[key] == 1 && files.writes > 0);
        await pumpEventQueue();
        expect(prefs.persisted.containsKey(key), isFalse);
        await Hive.box(name).close();

        final reopened = await launch(prefs.nextLaunch());
        expect(reopened.read(owner: 'user-a', now: DateTime.now()), isNotNull,
            reason: '手機儲存完全寫不進去，又在清成功之前被收掉');
      });

      test('開關沒開過（盒子從來沒寫過）：靜音不寫檔、不記那一筆（同 main，下次開 App 也不多一次整盒清）', () async {
        final prefs = ControllablePrefs();
        final files = HiveFileControl();
        final store = await launch(prefs, files: files);
        store.clearAfterMute();
        await _waitFor(() => !store.clearPending);
        await pumpEventQueue();
        expect(store.clearPending, isFalse);
        expect(files.writes, 0);
        expect(files.truncates, 0);
        expect(prefs.writes, isEmpty);
        expect(prefs.removes, isEmpty);
      });
    });
  });
}
