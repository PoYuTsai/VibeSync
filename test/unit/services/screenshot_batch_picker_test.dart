// 首頁 v1.1「選聊天截圖」：相簿選圖的檢查鏈（格式 → preflight → 壓縮 → 大小）。
// 取消不算錯、任一張不合格整批作廢、上限 3 張；不碰伺服器也不碰額度。
import 'dart:typed_data';

import 'package:flutter_image_compress/flutter_image_compress.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:vibesync/shared/services/screenshot_batch_picker.dart';

Uint8List _jpg({required int width, required int height}) {
  final image = img.Image(width: width, height: height);
  img.fill(image, color: img.ColorRgb8(40, 40, 40));
  return Uint8List.fromList(img.encodeJpg(image));
}

XFile _file(Uint8List bytes, {String? mimeType = 'image/jpeg'}) =>
    XFile.fromData(bytes, mimeType: mimeType, name: 'shot.jpg');

/// 壓縮是原生外掛，測試裡換成原樣回傳（同 opener_v3_home_test 的做法）。
class _PassThroughCompress extends UnsupportedFlutterImageCompress {
  @override
  Future<Uint8List> compressWithList(
    Uint8List image, {
    int minWidth = 1920,
    int minHeight = 1080,
    int quality = 95,
    int rotate = 0,
    int inSampleSize = 1,
    bool autoCorrectionAngle = true,
    CompressFormat format = CompressFormat.jpeg,
    bool keepExif = false,
  }) async =>
      image;
}

void main() {
  late FlutterImageCompressPlatform original;
  setUpAll(() {
    original = FlutterImageCompressPlatform.instance;
    FlutterImageCompressPlatform.instance = _PassThroughCompress();
  });
  tearDownAll(() => FlutterImageCompressPlatform.instance = original);

  test('相簿按取消（一張都沒選）→ 取消，不是錯誤', () async {
    final result = await pickScreenshotBatch(selectFiles: (_) async => []);
    expect(result, isA<ScreenshotBatchCancelled>());
  });

  test('開相簿失敗 → 給使用者看得懂的訊息', () async {
    final result = await pickScreenshotBatch(
      selectFiles: (_) async => throw Exception('denied'),
    );
    expect(result, isA<ScreenshotBatchRejected>());
    expect(
      (result as ScreenshotBatchRejected).message,
      '選取圖片失敗，請稍後再試。',
    );
  });

  test('不支援的格式 → 整批作廢', () async {
    final result = await pickScreenshotBatch(
      selectFiles: (_) async => [
        _file(_jpg(width: 1170, height: 2532)),
        _file(Uint8List.fromList([1, 2, 3]), mimeType: 'image/gif'),
      ],
    );
    expect(result, isA<ScreenshotBatchRejected>());
    expect((result as ScreenshotBatchRejected).message, contains('只支援'));
  });

  test('打不開的圖 → 整批作廢，給使用者看得懂的訊息', () async {
    final result = await pickScreenshotBatch(
      selectFiles: (_) async => [
        _file(_jpg(width: 1170, height: 2532)),
        _file(Uint8List.fromList([0, 1, 2, 3])),
      ],
    );
    expect(result, isA<ScreenshotBatchRejected>());
    expect((result as ScreenshotBatchRejected).message, isNotEmpty);
  });

  test('太小的圖 → preflight 擋下', () async {
    final result = await pickScreenshotBatch(
      selectFiles: (_) async => [_file(_jpg(width: 200, height: 400))],
    );
    expect(result, isA<ScreenshotBatchRejected>());
    expect((result as ScreenshotBatchRejected).message, contains('太小'));
  });

  test('正常直式截圖 → 壓縮後整批交出，附大小紀錄', () async {
    int? askedLimit;
    final result = await pickScreenshotBatch(
      selectFiles: (limit) async {
        askedLimit = limit;
        return [
          _file(_jpg(width: 1170, height: 2532)),
          _file(_jpg(width: 1170, height: 2532)),
        ];
      },
    );
    expect(askedLimit, screenshotBatchLimit);
    expect(result, isA<ScreenshotBatchPicked>());
    final picked = result as ScreenshotBatchPicked;
    expect(picked.batch.images, hasLength(2));
    expect(picked.batch.metrics, hasLength(2));
    expect(picked.warning, isNull);
    for (final (i, bytes) in picked.batch.images.indexed) {
      expect(bytes.length, picked.batch.metrics[i].compressedBytes);
    }
  });

  test('preflight 只是提醒（橫向裁切）→ 照樣交出，附提醒文字', () async {
    final result = await pickScreenshotBatch(
      selectFiles: (_) async => [_file(_jpg(width: 780, height: 484))],
    );
    expect(result, isA<ScreenshotBatchPicked>());
    expect((result as ScreenshotBatchPicked).warning, contains('裁得比較橫'));
  });

  test('相簿多給也只帶前 3 張', () async {
    final result = await pickScreenshotBatch(
      selectFiles: (_) async => [
        for (var i = 0; i < 4; i++) _file(_jpg(width: 1170, height: 2532)),
      ],
    );
    expect((result as ScreenshotBatchPicked).batch.images, hasLength(3));
  });
}
