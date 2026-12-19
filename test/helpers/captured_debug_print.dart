import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';

/// 這個測試期間 `debugPrint` 印的每一行（測試結束還原）：看「只記一行」的那些路徑有沒有記。
List<String> captureDebugPrint() {
  final lines = <String>[];
  final original = debugPrint;
  debugPrint = (String? message, {int? wrapWidth}) => lines.add(message ?? '');
  addTearDown(() => debugPrint = original);
  return lines;
}
