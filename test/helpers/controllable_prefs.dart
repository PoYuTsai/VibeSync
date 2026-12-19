import 'dart:async';

import 'package:shared_preferences/shared_preferences.dart';

/// 測試用的 SharedPreferences（#236 主審第 1 輪 P1）：存在記憶體裡；指定的鍵寫入（`setBool`、`setString`）或拿掉
/// （`remove`）時可以一直不回來、失敗，或回 false（寫不進去；只有 Android 會，#236 主審第 2 輪開開關之前第 2 項）。
/// 同真的 SharedPreferences：讀的那一份（記憶體）先改好，寫進手機那一步才卡住、失敗或回 false，都不還原。只做到用得
/// 到的幾個方法，其他的呼叫到就丟錯（測試會直接看到）。
class ControllablePrefs implements SharedPreferences {
  ControllablePrefs([Map<String, Object> values = const {}])
      : values = {...values},
        persisted = {...values};

  /// 讀得到的值（記憶體）。
  final Map<String, Object> values;

  /// 寫進手機的那一份：寫進手機那一步成功才改，下次開 App 讀到的就是這一份（[nextLaunch]）。測試直接改 [values]
  /// 不會改到它。
  final Map<String, Object> persisted;

  /// 這些鍵寫入、拿掉時，寫進手機那一步一直不回來。
  final Set<String> hangingKeys = {};

  /// 這些鍵寫入、拿掉時，寫進手機那一步失敗。
  final Set<String> failingKeys = {};

  /// 這些鍵寫入、拿掉時，寫進手機那一步回 false（Android 的 `commit()` 寫不進去）。
  final Set<String> rejectingKeys = {};

  /// 每個鍵寫入（含失敗、還沒回來的）的次數。
  final Map<String, int> writes = {};

  /// 每個鍵拿掉（含失敗、還沒回來的）的次數。
  final Map<String, int> removes = {};

  /// 下次開 App：重新載入寫進手機的那一份（[persisted]），不帶這一次的卡住、失敗、回 false。
  ControllablePrefs nextLaunch() => ControllablePrefs(persisted);

  @override
  Object? get(String key) => values[key];

  @override
  bool? getBool(String key) => values[key] as bool?;

  @override
  String? getString(String key) => values[key] as String?;

  @override
  bool containsKey(String key) => values.containsKey(key);

  @override
  Future<bool> setBool(String key, bool value) => _write(key, value);

  @override
  Future<bool> setString(String key, String value) => _write(key, value);

  @override
  Future<bool> remove(String key) {
    removes[key] = (removes[key] ?? 0) + 1;
    values.remove(key);
    return _persist(key, () => persisted.remove(key));
  }

  Future<bool> _write(String key, Object value) {
    writes[key] = (writes[key] ?? 0) + 1;
    values[key] = value;
    return _persist(key, () => persisted[key] = value);
  }

  Future<bool> _persist(String key, void Function() save) async {
    if (hangingKeys.contains(key)) await Completer<void>().future;
    if (failingKeys.contains(key)) {
      throw StateError('injected SharedPreferences failure');
    }
    if (rejectingKeys.contains(key)) return false;
    save();
    return true;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
