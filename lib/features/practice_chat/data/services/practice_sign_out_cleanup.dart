import 'dart:async';

import 'package:flutter/foundation.dart' show debugPrint;
import 'package:supabase_flutter/supabase_flutter.dart'
    show AuthChangeEvent, AuthState;

/// 登出就清掉練習室存在手機上的資料（#174）：場次、翻牌草稿、套用過的提示，以及翻牌、提示、拆解卡的
/// 待重送紀錄（`StorageService.clearPracticeRoomState`）。
///
/// 設定頁登出、分析頁的「重新登入」、登入過期都會發 `signedOut`，所以聽登入狀態，不只在設定頁那一條路清
/// （比照任務卡「再調一下」的 `GuideV3CardRefineSignOutCleanup`）。不清的話，下一個帳號在同一支手機進練習室，
/// 會接回上一個帳號還沒結束的那一場、在「最近練習」看到上一個帳號的對話。
///
/// - App 啟動時沒有人登入也清一次（登出後還沒清完 App 就被關掉）。
/// - 沒先收到 signedOut 就換成另一個帳號也清：例如 A 登入著時點開 B 的驗證連結（直接發 B 的 signedIn），
///   或登出時寫手機失敗、signedOut 沒發出來，B 接著登入。同一個帳號換 token、更新資料不清。
/// - 清不掉不擋登出；下一次有人登入時再清一次，不讓那個帳號接到上一個帳號留下的場次。
/// - 每清完一次（不論成功失敗）就在 [clears] 送出新的次數。聊天控制器聽它整個重建：清完之後才從手機讀場次，
///   不會在清到一半時又把上一個帳號的那一場接回來。
class PracticeSignOutCleanup {
  PracticeSignOutCleanup._(this._clear, this._lastUserId);

  final Future<void> Function() _clear;
  late final StreamSubscription<AuthState> _subscription;

  /// 上一次清理失敗：下一次有人登入時再清一次。
  bool _retryOnNextSignIn = false;

  /// 最後看到登入著的帳號；登出後是 null（手機上的練習資料已經清了，下一個登入的人不用再清）。
  String? _lastUserId;

  static PracticeSignOutCleanup? _active;
  static final StreamController<int> _clears =
      StreamController<int>.broadcast();
  static int _clearCount = 0;

  /// 每清完一次（不論成功失敗）就送一次，值是 App 這次開著以來第幾次清。
  static Stream<int> get clears => _clears.stream;

  /// App 啟動時呼叫一次（再呼叫會換掉前一個）。
  static Future<PracticeSignOutCleanup> start({
    required Stream<AuthState> authStateChanges,
    required String? Function() currentUserId,
    required Future<void> Function() clear,
  }) async {
    await _active?.dispose();
    final cleanup = PracticeSignOutCleanup._(clear, currentUserId());
    cleanup._subscription = authStateChanges.listen(
      cleanup._onAuthState,
      // 登入狀態的串流出錯：記下來就好，不當成登出、不清資料；訂閱留著，之後的 signedOut 照樣清。
      onError: (Object error, StackTrace stackTrace) {
        debugPrint('Practice sign-out cleanup: auth error: $error');
      },
    );
    _active = cleanup;
    if (cleanup._lastUserId == null) await cleanup._run();
    return cleanup;
  }

  void _onAuthState(AuthState state) {
    var shouldClear = false;
    if (state.event == AuthChangeEvent.signedOut) {
      shouldClear = true;
      _lastUserId = null;
    } else {
      if (state.event == AuthChangeEvent.signedIn && _retryOnNextSignIn) {
        shouldClear = true;
      }
      final userId = state.session?.user.id;
      if (userId != null) {
        // 沒先登出就換成另一個帳號（#174 預審 P3-1）。
        if (_lastUserId != null && userId != _lastUserId) shouldClear = true;
        _lastUserId = userId;
      }
    }
    if (shouldClear) unawaited(_run());
  }

  Future<void> dispose() async {
    if (identical(_active, this)) _active = null;
    await _subscription.cancel();
  }

  Future<void> _run() async {
    try {
      await _clear();
      _retryOnNextSignIn = false;
    } catch (error) {
      _retryOnNextSignIn = true;
      debugPrint('Practice sign-out cleanup failed: $error');
    }
    _clears.add(++_clearCount);
  }
}
