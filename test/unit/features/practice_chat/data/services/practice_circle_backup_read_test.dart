// 「她們的動態」第一頁的備援讀取：正式開啟太慢或失敗時另外純讀一次，用先拿到的那一份（2026-12-22 實機回報：載入很久，
// 最後顯示「連不上」）。這裡只測先後與失敗的規則，一律用假的時間；接到動態頁的部分在 practice_circle_feed_test.dart。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_region_route.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_circle_backup_read.dart';

/// server 已經明確回答的失敗。
class _Rejected implements Exception {}

/// 一次讀取：正式開啟與備援都由測試決定什麼時候回、回什麼。
class _Read {
  _Read(this.tester) {
    circleReadWithBackup<String>(
      open: () {
        opens++;
        return open.future;
      },
      backup: () {
        backups++;
        return backup.future;
      },
      mayReadAgain: (error) => error is! _Rejected,
      stillWanted: () => wanted,
      timeout: timeout,
    ).then<void>((value) => result = value, onError: (Object e) => result = e);
  }

  static const timeout = Duration(seconds: 16);

  final WidgetTester tester;
  final open = Completer<String>();
  final backup = Completer<String?>();
  var opens = 0;
  var backups = 0;
  var wanted = true;

  /// 交回來的那一份，或丟出來的錯誤；null＝還在等。
  Object? result;

  /// 過 [time]。
  Future<void> wait(Duration time) => tester.pump(time);

  /// 讓剛完成的那一份傳完。
  Future<void> flush() => tester.pump();
}

void main() {
  const slowAfter = Duration(seconds: 4);
  const failurePause = Duration(seconds: 1);
  const almost = Duration(milliseconds: 1);

  test('時間：備援比路由退回預設區域早；失敗後的停頓比它短；都在 16 秒內', () {
    expect(kCircleBackupReadTiming.slowAfter, slowAfter);
    expect(kCircleBackupReadTiming.failurePause, failurePause);
    expect(slowAfter < kPracticeChatRegionSlowFallback, isTrue);
    expect(slowAfter < kPracticeCircleFeedRequestTimeout, isTrue);
  });

  testWidgets('正式開啟同步送出；4 秒內就回：用它，不送備援', (tester) async {
    final read = _Read(tester);
    expect(read.opens, 1, reason: '前面沒有 await');
    await read.wait(slowAfter - almost);
    read.open.complete('正式');
    await read.flush();
    expect(read.result, '正式');
    await read.wait(_Read.timeout);
    expect(read.backups, 0);
  });

  testWidgets('4 秒還沒回：送一次備援，備援先回來就用它；正式開啟晚回來，不論成敗都丟掉', (tester) async {
    for (final late in <void Function(Completer<String>)>[
      (open) => open.complete('正式'),
      (open) => open.completeError(StateError('late')),
    ]) {
      final read = _Read(tester);
      await read.wait(slowAfter - almost);
      expect(read.backups, 0);
      await read.wait(almost);
      expect(read.backups, 1);
      read.backup.complete('備援');
      await read.flush();
      expect(read.result, '備援');

      late(read.open);
      await read.flush();
      expect(read.result, '備援');
      await read.wait(_Read.timeout);
      expect(read.opens, 1, reason: '正式開啟只送一次');
      expect(read.backups, 1);
    }
  });

  testWidgets('備援送出之後正式開啟先回來：用正式開啟；備援晚回來，不論成敗都丟掉', (tester) async {
    for (final late in <void Function(Completer<String?>)>[
      (backup) => backup.complete('備援'),
      (backup) => backup.completeError(StateError('late')),
    ]) {
      final read = _Read(tester);
      await read.wait(slowAfter);
      read.open.complete('正式');
      await read.flush();
      expect(read.result, '正式');
      late(read.backup);
      await read.flush();
      expect(read.result, '正式');
    }
  });

  testWidgets('正式開啟很快就失敗（連不上）：停 1 秒再送備援，讀到就用它', (tester) async {
    final read = _Read(tester);
    read.open.completeError(StateError('offline'));
    await read.flush();
    expect(read.result, isNull, reason: '還沒放棄');
    await read.wait(failurePause - almost);
    expect(read.backups, 0);
    await read.wait(almost);
    expect(read.backups, 1);
    read.backup.complete('備援');
    await read.flush();
    expect(read.result, '備援');
  });

  testWidgets('備援還在路上時正式開啟才失敗：等備援，不再送第二次', (tester) async {
    final read = _Read(tester);
    await read.wait(slowAfter);
    read.open.completeError(StateError('dropped'));
    await read.wait(failurePause);
    expect(read.result, isNull);
    expect(read.backups, 1);
    read.backup.complete('備援');
    await read.flush();
    expect(read.result, '備援');
  });

  testWidgets('兩個都失敗：丟正式開啟的錯誤，不論誰先失敗', (tester) async {
    final openFirst = _Read(tester);
    openFirst.open.completeError(StateError('open'));
    await openFirst.wait(failurePause);
    openFirst.backup.completeError(StateError('backup'));
    await openFirst.flush();
    expect('${openFirst.result}', contains('open'));

    final backupFirst = _Read(tester);
    await backupFirst.wait(slowAfter);
    backupFirst.backup.completeError(StateError('backup'));
    await backupFirst.flush();
    expect(backupFirst.result, isNull, reason: '照樣等正式開啟');
    backupFirst.open.completeError(StateError('open'));
    await backupFirst.flush();
    expect('${backupFirst.result}', contains('open'));
    await backupFirst.wait(_Read.timeout);
    expect(backupFirst.backups, 1);
  });

  testWidgets('server 已經明確回答（例如沒有權限）：馬上失敗，不送備援；備援已經送出也不等它', (tester) async {
    final early = _Read(tester);
    early.open.completeError(_Rejected());
    await early.flush();
    expect(early.result, isA<_Rejected>());
    await early.wait(_Read.timeout);
    expect(early.backups, 0);

    final late = _Read(tester);
    await late.wait(slowAfter);
    expect(late.backups, 1);
    late.open.completeError(_Rejected());
    await late.flush();
    expect(late.result, isA<_Rejected>());
    late.backup.complete('備援');
    await late.flush();
    expect(late.result, isA<_Rejected>());
  });

  testWidgets('備援沒有可以用的（不支援、空的一頁）：照樣等正式開啟；它失敗或時間到了就失敗', (tester) async {
    Future<_Read> nothing() async {
      final read = _Read(tester);
      await read.wait(slowAfter);
      read.backup.complete(null);
      await read.flush();
      expect(read.result, isNull);
      return read;
    }

    final succeeded = await nothing();
    succeeded.open.complete('正式');
    await succeeded.flush();
    expect(succeeded.result, '正式');

    final failed = await nothing();
    failed.open.completeError(StateError('open'));
    await failed.flush();
    expect('${failed.result}', contains('open'), reason: '不再停 1 秒');
    await failed.wait(_Read.timeout);
    expect(failed.backups, 1);

    final timedOut = await nothing();
    await timedOut.wait(_Read.timeout - slowAfter);
    expect(timedOut.result, isA<TimeoutException>());

    // 正式開啟先失敗，備援再說沒有：丟正式開啟的錯誤。
    final openFirst = _Read(tester);
    openFirst.open.completeError(StateError('open'));
    await openFirst.wait(failurePause);
    openFirst.backup.complete(null);
    await openFirst.flush();
    expect('${openFirst.result}', contains('open'));
  });

  testWidgets('兩個都沒回：從送出正式開啟算起 16 秒就逾時，不因為多送一次而等更久', (tester) async {
    final read = _Read(tester);
    await read.wait(slowAfter);
    await read.wait(_Read.timeout - slowAfter - almost);
    expect(read.result, isNull);
    await read.wait(almost);
    expect(read.result, isA<TimeoutException>());

    // 正式開啟失敗、備援卡住：時間到丟正式開啟的錯誤。
    final stuck = _Read(tester);
    stuck.open.completeError(StateError('open'));
    await stuck.wait(_Read.timeout);
    expect('${stuck.result}', contains('open'));
    expect(stuck.backups, 1);
  });

  testWidgets('這次讀取已經沒有人要了（換帳號、離開畫面、又重整）：不送備援', (tester) async {
    final slow = _Read(tester)..wanted = false;
    await slow.wait(slowAfter);
    expect(slow.backups, 0);
    slow.open.complete('正式');
    await slow.flush();
    expect(slow.result, '正式', reason: '正式開啟照樣交回去，由呼叫端決定要不要');

    final failed = _Read(tester);
    failed.open.completeError(StateError('open'));
    await failed.flush();
    failed.wanted = false;
    await failed.wait(failurePause);
    expect(failed.backups, 0);
    expect('${failed.result}', contains('open'));
  });
}
