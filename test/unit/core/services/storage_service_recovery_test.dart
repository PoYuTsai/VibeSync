// 稽核 #6（2026-08-07）：加密 box 損毀/金鑰不符時，openBoxWithRecovery 必須
// 就地重建讓 App 能啟動，而不是丟 HiveError 進啟動死循環；健康 box 的資料
// 絕不能被重建誤殺。
//
// 註：垃圾位元組、金鑰不符這兩種，Hive 自己會把讀不懂的部分截掉、照樣開起來（不丟錯），不會走到刪掉重建；
// 真的丟錯的是 Hive 修不了的情況，例如裡面有這一版不認得的資料型別（新版存的、又裝回舊版）。

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce_flutter/hive_ce_flutter.dart';
import 'package:vibesync/core/constants/app_constants.dart';
import 'package:vibesync/core/services/storage_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';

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
}
