import 'dart:io';

/// [path] 那個檔案現在有幾個位元組；讀不到（不存在、出錯）回 null。
Future<int?> practiceCircleFeedSnapshotFileLength(String path) async {
  try {
    return await File(path).length();
  } catch (_) {
    return null;
  }
}
