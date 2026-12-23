import 'dart:async';

/// 「她們的動態」第一頁與翻頁的備援讀取（[circleReadWithBackup]）什麼時候送：
///
/// - `slowAfter`：正式開啟送出後過了這麼久還沒回。平常碰不到：#227 量到首頁在東京執行時，伺服器時間的中位數約
///   2～3 秒。
/// - `failurePause`：正式開啟在那之前就失敗，隔這麼久才送。剛回到前景、網路還沒接上時，馬上再送多半一樣失敗。
typedef CircleBackupReadTiming = ({Duration slowAfter, Duration failurePause});

const CircleBackupReadTiming kCircleBackupReadTiming = (
  slowAfter: Duration(seconds: 4),
  failurePause: Duration(seconds: 1),
);

/// 讀一頁（第一頁，或往下翻的一頁）：送出 [open]（正式開啟），太慢或失敗時另外送一次 [backup]（純讀取），用先讀到的那一份。
/// 最多等 [timeout]，最多送一次備援。
///
/// 原本雪梨那一區太慢、剛啟動，或手機的連線卡住時，要等滿 16 秒才顯示「連不上」，再由使用者按重試（2026-12-22
/// 實機回報）。備援只能是純讀取：server 不排生成、不叫 AI，一次打開還是只有一次正式開啟（載入優化規格 v1.1 第 4.1
/// 節：不自動改打會產生費用的模式）。
///
/// - [open] 失敗，但 server 已經明確回答（[mayReadAgain] 是 false，例如沒有權限）：不送備援，直接失敗。
/// - [stillWanted] 是 false（換了帳號、離開畫面、又重整了一次）：不送備援。
/// - [backup] 失敗，或回 null（server 不支援、沒有內容可以畫）：照樣等 [open]。
/// - 兩個都不行：丟 [open] 的錯誤；時間到了 [open] 還沒回就丟 [TimeoutException]。
/// - [failureWait]：[open] 失敗之後最多再等 [backup] 這麼久（從失敗算起，含送出前停的那 1 秒），到了就丟 [open] 的錯誤。沒給
///   就等到 [timeout]。
///
/// 沒用到的那一份之後才回來，不論成功失敗都丟掉。[open] 在這裡同步呼叫，前面沒有 await。
Future<T> circleReadWithBackup<T extends Object>({
  required Future<T> Function() open,
  required Future<T?> Function() backup,
  required bool Function(Object error) mayReadAgain,
  required bool Function() stillWanted,
  required Duration timeout,
  Duration? failureWait,
  CircleBackupReadTiming timing = kCircleBackupReadTiming,
}) =>
    _ReadWithBackup<T>(
      open: open,
      backup: backup,
      mayReadAgain: mayReadAgain,
      stillWanted: stillWanted,
      timeout: timeout,
      failureWait: failureWait,
      timing: timing,
    ).run();

enum _BackupStep { notSent, reading, done }

class _ReadWithBackup<T extends Object> {
  _ReadWithBackup({
    required this.open,
    required this.backup,
    required this.mayReadAgain,
    required this.stillWanted,
    required this.timeout,
    required this.failureWait,
    required this.timing,
  });

  final Future<T> Function() open;
  final Future<T?> Function() backup;
  final bool Function(Object error) mayReadAgain;
  final bool Function() stillWanted;
  final Duration timeout;
  final Duration? failureWait;
  final CircleBackupReadTiming timing;

  final Completer<T> _answer = Completer<T>();
  Timer? _deadline;
  Timer? _backupTimer;
  Timer? _failureTimer;
  _BackupStep _backupStep = _BackupStep.notSent;

  /// 正式開啟失敗的原因；null＝還沒回來。
  ({Object error, StackTrace stackTrace})? _openFailure;

  Future<T> run() {
    _deadline = Timer(timeout, _fail);
    _backupTimer = Timer(timing.slowAfter, _sendBackup);
    open().then(_use, onError: _openFailed);
    return _answer.future;
  }

  void _use(T answer) {
    if (_answer.isCompleted) return;
    _stopTimers();
    _answer.complete(answer);
  }

  void _openFailed(Object error, StackTrace stackTrace) {
    if (_answer.isCompleted) return;
    _openFailure = (error: error, stackTrace: stackTrace);
    if (!mayReadAgain(error)) return _fail();
    final failureWait = this.failureWait;
    if (failureWait != null) _failureTimer = Timer(failureWait, _fail);
    switch (_backupStep) {
      case _BackupStep.notSent:
        _backupTimer?.cancel();
        _backupTimer = Timer(timing.failurePause, _sendBackup);
      case _BackupStep.reading:
        break;
      case _BackupStep.done:
        _fail();
    }
  }

  Future<void> _sendBackup() async {
    T? answer;
    if (stillWanted()) {
      _backupStep = _BackupStep.reading;
      try {
        answer = await backup();
      } catch (_) {
        // 備援讀不到：當作沒有，照樣等正式開啟。
      }
    }
    _backupStep = _BackupStep.done;
    if (answer != null) {
      _use(answer);
    } else if (_openFailure != null) {
      _fail();
    }
  }

  /// 沒有別的可以等了。
  void _fail() {
    if (_answer.isCompleted) return;
    _stopTimers();
    final failure = _openFailure;
    if (failure == null) {
      _answer.completeError(
        TimeoutException('practice_circle_feed', timeout),
        StackTrace.current,
      );
    } else {
      _answer.completeError(failure.error, failure.stackTrace);
    }
  }

  void _stopTimers() {
    _deadline?.cancel();
    _backupTimer?.cancel();
    _failureTimer?.cancel();
  }
}
