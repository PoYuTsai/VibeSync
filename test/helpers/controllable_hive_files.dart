import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

/// 測試用的檔案層：讓真的 Hive 寫檔（`writeFrom`）或整盒清除（`truncate`）停在那一步，再照常做完或失敗
/// （#233 拆小之後主審的建議 4）；開 box 時建新檔（`create`）、開檔（`open`）、看檔案大小（`length`）也可以停住
/// 或失敗（#234 主審第 1、2 輪）。
///
/// 在 [run] 裡開的 box，Hive 拿到的 `.hive` 主檔都經過這裡；box 開好之後，在 [run] 外面呼叫 put、delete、clear
/// 也照樣受控（Hive 一直用開的時候拿到的那幾個）。lock 檔與 [run] 外面開的 box 照常讀寫真的檔案。
///
/// 停在寫檔那一步時，Hive 拿著那個 box 的寫入鎖（`syncWrite`）；停在截檔那一步時拿著讀寫鎖（`syncReadWrite`），
/// 記憶體裡的資料還沒清。
class HiveFileControl {
  HeldFileOp? _nextWrite;
  HeldFileOp? _nextTruncate;
  HeldFileOp? _nextOpen;
  HeldFileOp? _nextLength;
  HeldFileOp? _nextLengthResult;

  /// 接下來幾次寫檔直接失敗、不寫（Hive 會把那一次的記憶體還原，再把錯丟出去）。
  int failWrites = 0;

  /// 接下來幾次寫檔先照常寫進檔案，再丟錯：模擬寫進去一部分之後才失敗（#236 主審第 1 輪 P2-2）。Hive 只把寫入位置
  /// 移回去、把那一次的記憶體還原，寫進去的位元組留在檔案裡，到下一次寫入蓋掉或整盒清截掉為止。
  int failWritesAfterWriting = 0;

  /// 寫檔（`writeFrom`）的次數，含失敗的。
  int writes = 0;

  /// 截檔（`truncate`，整盒清除）的次數，含失敗的。
  int truncates = 0;

  /// 接下來幾次建 `.hive` 主檔（`File.create`：新的 box 第一次開）直接失敗，例如手機空間不夠建新檔。
  int failCreates = 0;

  /// 建 `.hive` 主檔（`File.create`）的次數，含失敗的。
  int creates = 0;

  /// 接下來幾次開 `.hive` 主檔（`File.open`）直接失敗：Hive 開 box 時丟錯（重試、刪掉重建也一樣）。
  int failOpens = 0;

  /// 開 `.hive` 主檔（`File.open`）的次數，含失敗的。Hive 開一個 box 會開好幾次（讀、寫各一個）。
  int opens = 0;

  /// 接下來幾次看檔案大小（`File.length`）直接失敗（#234 主審第 2 輪：查不到檔案大小）。只管在 [run] 裡新建的 [File]。
  int failLengths = 0;

  /// 看檔案大小（`File.length`）的次數，含失敗的。只算在 [run] 裡新建的 [File]。
  int lengths = 0;

  /// 下一次寫檔停在寫檔那一步，等測試決定。
  HeldFileOp holdNextWrite() => _nextWrite = HeldFileOp._();

  /// 下一次截檔停在截檔那一步，等測試決定。
  HeldFileOp holdNextTruncate() => _nextTruncate = HeldFileOp._();

  /// 下一次開 `.hive` 主檔停在開檔那一步（開 box 一直不回來），等測試決定。
  HeldFileOp holdNextOpen() => _nextOpen = HeldFileOp._();

  /// 下一次看 `.hive` 主檔有幾個位元組（`File.length`）停在那一步，等測試決定。只管在 [run] 裡新建的 [File]：
  /// 要停住的那一次，得在 [run] 裡呼叫。
  HeldFileOp holdNextLength() => _nextLength = HeldFileOp._();

  /// 下一次看 `.hive` 主檔有幾個位元組：讀到之後先停住，等測試放行才把讀到的交回去（#236 主審第 1 輪 P2-2：查的期間
  /// 檔案變了，交回去的已經是舊的）。[HeldFileOp.fail] 就丟錯。只管在 [run] 裡新建的 [File]。
  HeldFileOp holdNextLengthResult() => _nextLengthResult = HeldFileOp._();

  /// 在這個檔案層裡跑 [body]：開 box 要在裡面開。
  Future<T> run<T>(Future<T> Function() body) =>
      IOOverrides.runWithIOOverrides(body, _ControlledIOOverrides(this));

  Future<void> _beforeWrite() async {
    writes++;
    final held = _nextWrite;
    if (held != null) {
      _nextWrite = null;
      await held._wait();
    }
    if (failWrites > 0) {
      failWrites--;
      throw const FileSystemException('injected write failure');
    }
  }

  void _afterWrite() {
    if (failWritesAfterWriting > 0) {
      failWritesAfterWriting--;
      throw const FileSystemException('injected failure after writing');
    }
  }

  Future<void> _beforeTruncate() async {
    truncates++;
    final held = _nextTruncate;
    if (held != null) {
      _nextTruncate = null;
      await held._wait();
    }
  }

  void _beforeCreate() {
    creates++;
    if (failCreates > 0) {
      failCreates--;
      throw const FileSystemException('injected create failure');
    }
  }

  Future<void> _beforeOpen() async {
    opens++;
    final held = _nextOpen;
    if (held != null) {
      _nextOpen = null;
      await held._wait();
    }
    if (failOpens > 0) {
      failOpens--;
      throw const FileSystemException('injected open failure');
    }
  }

  Future<void> _beforeLength() async {
    lengths++;
    final held = _nextLength;
    if (held != null) {
      _nextLength = null;
      await held._wait();
    }
    if (failLengths > 0) {
      failLengths--;
      throw const FileSystemException('injected length failure');
    }
  }

  Future<void> _afterLength() async {
    final held = _nextLengthResult;
    if (held != null) {
      _nextLengthResult = null;
      await held._wait();
    }
  }
}

/// 一個被攔下來的檔案操作。
class HeldFileOp {
  HeldFileOp._();

  final _reached = Completer<void>();
  final _outcome = Completer<bool>();

  /// Hive 真的走到這一步、停在這裡時完成。
  Future<void> get reached => _reached.future;

  bool get isReached => _reached.isCompleted;

  /// 照常做。
  void release() {
    if (!_outcome.isCompleted) _outcome.complete(true);
  }

  /// 不做，丟 [FileSystemException]。
  void fail() {
    if (!_outcome.isCompleted) _outcome.complete(false);
  }

  Future<void> _wait() async {
    _reached.complete();
    if (!await _outcome.future) {
      throw const FileSystemException('injected failure');
    }
  }
}

final class _ControlledIOOverrides extends IOOverrides {
  _ControlledIOOverrides(this._control);

  final HiveFileControl _control;

  @override
  File createFile(String path) {
    final file = super.createFile(path);
    return path.endsWith('.hive') ? _ControlledFile(file, _control) : file;
  }
}

/// Hive 用到的 [File] 方法照原樣轉給真的檔案（建檔、開檔、看大小先經過 [HiveFileControl]），開出來的
/// [RandomAccessFile] 換成受控的。Hive 沒用到的方法走 [noSuchMethod]，呼叫到就丟錯（測試會直接看到）。
class _ControlledFile implements File {
  _ControlledFile(this._file, this._control);

  final File _file;
  final HiveFileControl _control;

  @override
  String get path => _file.path;

  @override
  Future<bool> exists() => _file.exists();

  @override
  bool existsSync() => _file.existsSync();

  @override
  Future<File> create({bool recursive = false, bool exclusive = false}) async {
    _control._beforeCreate();
    await _file.create(recursive: recursive, exclusive: exclusive);
    return this;
  }

  @override
  Future<FileSystemEntity> delete({bool recursive = false}) =>
      _file.delete(recursive: recursive);

  @override
  Future<File> rename(String newPath) async =>
      _ControlledFile(await _file.rename(newPath), _control);

  @override
  Future<Uint8List> readAsBytes() => _file.readAsBytes();

  @override
  Future<int> length() async {
    await _control._beforeLength();
    final length = await _file.length();
    await _control._afterLength();
    return length;
  }

  @override
  Future<RandomAccessFile> open({FileMode mode = FileMode.read}) async {
    await _control._beforeOpen();
    return _ControlledRandomAccessFile(await _file.open(mode: mode), _control);
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _ControlledRandomAccessFile implements RandomAccessFile {
  _ControlledRandomAccessFile(this._raf, this._control);

  final RandomAccessFile _raf;
  final HiveFileControl _control;

  @override
  String get path => _raf.path;

  @override
  Future<RandomAccessFile> writeFrom(
    List<int> buffer, [
    int start = 0,
    int? end,
  ]) async {
    await _control._beforeWrite();
    await _raf.writeFrom(buffer, start, end);
    _control._afterWrite();
    return this;
  }

  @override
  Future<RandomAccessFile> truncate(int length) async {
    await _control._beforeTruncate();
    await _raf.truncate(length);
    return this;
  }

  @override
  Future<void> close() => _raf.close();

  @override
  Future<int> length() => _raf.length();

  @override
  Future<int> position() => _raf.position();

  @override
  Future<RandomAccessFile> setPosition(int position) async {
    await _raf.setPosition(position);
    return this;
  }

  @override
  Future<Uint8List> read(int count) => _raf.read(count);

  @override
  Future<int> readInto(List<int> buffer, [int start = 0, int? end]) =>
      _raf.readInto(buffer, start, end);

  @override
  Future<RandomAccessFile> flush() async {
    await _raf.flush();
    return this;
  }

  @override
  void flushSync() => _raf.flushSync();

  @override
  void writeStringSync(String string, {Encoding encoding = utf8}) =>
      _raf.writeStringSync(string, encoding: encoding);

  @override
  Future<RandomAccessFile> lock([
    FileLock mode = FileLock.exclusive,
    int start = 0,
    int end = -1,
  ]) async {
    await _raf.lock(mode, start, end);
    return this;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
