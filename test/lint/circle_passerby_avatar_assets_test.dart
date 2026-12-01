// 生活圈路人頭像的素材守門（規格 16「素材」列、4.6、D31）。
//
// 四方對帳：Edge 名冊（circle_roster.ts 的 assetId）、App 的路徑規則
// （circlePasserbyAvatarAsset）、磁碟上的檔案、pubspec 的資產宣告。任何一方漂移的
// 症狀都一樣：**那位路人的頭像安靜地退回字加漸層，不報錯、不 crash、看不出來**；
// pubspec 漏掛則是 release 整批裝不進 bundle。Edge 端的 deno 測試只確認檔案在，
// 尺寸與大小上限在這裡釘。
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';

const _assetDir = 'assets/images/practice_passersby';
const _roster = 'supabase/functions/practice-chat/circle_roster.ts';

/// 單檔與總量上限（D31：單檔 ≤ 40 KB、總量 ≤ 4 MB）。
const _maxFileBytes = 40 * 1024;
const _maxTotalBytes = 4 * 1024 * 1024;

void main() {
  final files = Directory(_assetDir)
      .listSync()
      .whereType<File>()
      .toList()
    ..sort((a, b) => a.path.compareTo(b.path));
  final names = files.map((f) => f.uri.pathSegments.last).toList();

  test('資料夾裡正好是 pb_001.jpg…pb_100.jpg，沒有名冊以外的檔案', () {
    expect(names, [
      for (var i = 1; i <= 100; i++) 'pb_${i.toString().padLeft(3, '0')}.jpg',
    ]);
  });

  test('Edge 名冊的 assetId 跟檔案一一對應', () {
    final source = File(_roster).readAsStringSync();
    final ids = RegExp(r'assetId:\s*"(pb_\d{3})"')
        .allMatches(source)
        .map((m) => m.group(1)!)
        .toList();
    expect(ids, hasLength(100), reason: '名冊抽出的 assetId 數不對，抽法或宣告形狀變了');
    expect(ids.toSet(), hasLength(100), reason: 'assetId 有重複');
    expect(
      ids.map((id) => '$id.jpg').toSet(),
      names.toSet(),
    );
  });

  test('App 的路徑規則：每個 id 都指到真的檔案', () {
    for (final name in names) {
      final id = name.substring(0, name.length - '.jpg'.length);
      final path = circlePasserbyAvatarAsset(id);
      expect(path, '$_assetDir/$name');
      expect(File(path!).existsSync(), isTrue, reason: path);
    }
  });

  test('每張都是 256×256 JPEG；單檔 ≤ 40 KB、總量 ≤ 4 MB', () {
    var total = 0;
    for (final file in files) {
      final bytes = file.readAsBytesSync();
      total += bytes.length;
      expect(bytes.length, lessThanOrEqualTo(_maxFileBytes), reason: file.path);
      final decoded = img.decodeJpg(bytes);
      expect(decoded, isNotNull, reason: '${file.path} 不是 JPEG');
      expect(decoded!.width, 256, reason: file.path);
      expect(decoded.height, 256, reason: file.path);
    }
    expect(total, lessThanOrEqualTo(_maxTotalBytes));
  });

  test('pubspec 掛了頭像資料夾（漏掛＝release 裝不進 bundle）', () {
    final pubspec = File('pubspec.yaml').readAsStringSync();
    expect(pubspec.contains('- $_assetDir/'), isTrue);
  });
}
