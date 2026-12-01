import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 生活圈說明卡的文案版本（規格 3.5）。
///
/// 第 1 版是唯讀版的字（Bruce 2026-11-30 選定）：這一版還不能按讚、留言，所以先不講
/// 「你的留言和按讚只有你自己看得到」。按讚與留言上線時，文案補上後半句、版本改成 2，
/// 已經看過第 1 版的人會再看到一次。
const int kPracticeCircleIntroVersion = 1;

/// 說明卡的內文（第 1 版，唯讀）。
const String kPracticeCircleIntroText = '這是練習用的模擬生活圈。路人和她們都是 AI。';

/// 說明卡看過到第幾版。仿 [PracticeGameIntroStore] 的 SharedPreferences 做法：整台裝置
/// 一份（跟帳號無關），單純 async 讀寫，不進 router redirect。
abstract class PracticeCircleIntroStore {
  /// 看過的最新版本；沒看過回 0。
  Future<int> seenVersion();

  Future<void> markSeen(int version);
}

class SharedPrefsPracticeCircleIntroStore implements PracticeCircleIntroStore {
  static const String storageKey = 'practice_circle_intro_seen_version';

  @override
  Future<int> seenVersion() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getInt(storageKey) ?? 0;
  }

  @override
  Future<void> markSeen(int version) async {
    final prefs = await SharedPreferences.getInstance();
    final current = prefs.getInt(storageKey) ?? 0;
    if (version > current) await prefs.setInt(storageKey, version);
  }
}

/// 測試／無持久化情境用的記憶體版本。
class InMemoryPracticeCircleIntroStore implements PracticeCircleIntroStore {
  InMemoryPracticeCircleIntroStore({int seenVersion = 0})
      : _seenVersion = seenVersion;

  int _seenVersion;

  @override
  Future<int> seenVersion() async => _seenVersion;

  @override
  Future<void> markSeen(int version) async {
    if (version > _seenVersion) _seenVersion = version;
  }
}

final practiceCircleIntroStoreProvider = Provider<PracticeCircleIntroStore>(
  (ref) => SharedPrefsPracticeCircleIntroStore(),
);
