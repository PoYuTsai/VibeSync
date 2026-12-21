// lib/shared/services/screenshot_batch_picker.dart
//
// 首頁 v1.1「選聊天截圖」：開相簿選 1–3 張，跑完檢查鏈，整批交給分析頁的
// 選圖確認區。辨識、內容核對、同意與額度確認都還在分析頁照舊進行，這裡只負責
// 「選到能用的圖」，不碰任何伺服器或額度。
//
// 檢查鏈與 ImagePickerWidget._processImage、AnalysisScreen._repickScreenshots
// 同一套（格式 → preflight → 壓縮 → 大小），三處改規則要一起改。跟
// _repickScreenshots 一樣：任一張不合格就整批作廢，使用者重選即可。
import 'package:flutter/foundation.dart';
import 'package:image_picker/image_picker.dart';

import '../widgets/image_picker_widget.dart' show SelectedImageMetrics;
import 'image_compress_service.dart';
import 'screenshot_preflight_service.dart';

/// 一次最多帶幾張（與分析頁選圖上限相同）。
const int screenshotBatchLimit = 3;

/// 一批已檢查、已壓縮、可以直接交給分析頁辨識的截圖。
@immutable
class ScreenshotBatch {
  ScreenshotBatch({
    required List<Uint8List> images,
    required List<SelectedImageMetrics> metrics,
  })  : assert(images.length == metrics.length),
        images = List.unmodifiable(images),
        metrics = List.unmodifiable(metrics);

  final List<Uint8List> images;
  final List<SelectedImageMetrics> metrics;

  bool get isEmpty => images.isEmpty;
}

sealed class ScreenshotBatchPickResult {
  const ScreenshotBatchPickResult();
}

/// 使用者在相簿按了取消（或一張都沒選）。
class ScreenshotBatchCancelled extends ScreenshotBatchPickResult {
  const ScreenshotBatchCancelled();
}

/// 開相簿失敗，或有一張過不了檢查；[message] 直接給使用者看。
class ScreenshotBatchRejected extends ScreenshotBatchPickResult {
  const ScreenshotBatchRejected(this.message);

  final String message;
}

/// 整批都能用。[warning] 是 preflight 覺得「可能辨識較不穩」的提醒，不擋流程。
class ScreenshotBatchPicked extends ScreenshotBatchPickResult {
  const ScreenshotBatchPicked(this.batch, {this.warning});

  final ScreenshotBatch batch;
  final String? warning;
}

/// 可注入的選圖入口：正式版走 [pickScreenshotBatch]，測試換成替身。
typedef ScreenshotBatchPicker = Future<ScreenshotBatchPickResult> Function();

/// 開相簿並跑完檢查鏈。[selectFiles] 只給測試換掉系統相簿。
Future<ScreenshotBatchPickResult> pickScreenshotBatch({
  Future<List<XFile>> Function(int limit)? selectFiles,
}) async {
  final List<XFile> files;
  try {
    files = await (selectFiles ?? _pickFromGallery)(screenshotBatchLimit);
  } catch (_) {
    return const ScreenshotBatchRejected('選取圖片失敗，請稍後再試。');
  }
  if (files.isEmpty) return const ScreenshotBatchCancelled();

  final images = <Uint8List>[];
  final metrics = <SelectedImageMetrics>[];
  String? warning;
  try {
    for (final file in files.take(screenshotBatchLimit)) {
      if (!ImageCompressService.isSupportedFormat(file.mimeType)) {
        return const ScreenshotBatchRejected('目前只支援 JPEG、PNG、WebP、HEIC 截圖。');
      }
      final bytes = await file.readAsBytes();
      final preflight = ScreenshotPreflightService.inspect(bytes);
      if (preflight.isRejected) {
        return ScreenshotBatchRejected(
          preflight.message ?? '這張圖片暫時不適合做聊天截圖辨識。',
        );
      }
      if (preflight.isWarning) {
        warning ??= preflight.message ?? '這張截圖可能辨識較不穩，請先確認內容。';
      }
      final compressed = await ImageCompressService.compressImage(bytes);
      if (compressed == null ||
          compressed.length > ImageCompressService.maxSizeBytes) {
        return const ScreenshotBatchRejected('截圖處理失敗，請換一張再試。');
      }
      images.add(compressed);
      metrics.add(
        SelectedImageMetrics(
          originalBytes: bytes.length,
          compressedBytes: compressed.length,
        ),
      );
    }
  } catch (_) {
    return const ScreenshotBatchRejected('截圖處理失敗，請換一張再試。');
  }
  return ScreenshotBatchPicked(
    ScreenshotBatch(images: images, metrics: metrics),
    warning: warning,
  );
}

Future<List<XFile>> _pickFromGallery(int limit) =>
    ImagePicker().pickMultiImage(limit: limit);
