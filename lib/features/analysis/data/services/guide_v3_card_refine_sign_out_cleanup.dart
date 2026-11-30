import 'dart:async';

import 'package:flutter/foundation.dart' show debugPrint;
import 'package:supabase_flutter/supabase_flutter.dart'
    show AuthChangeEvent, AuthState;

/// 登出就清掉任務卡「再調一下」的本機紀錄（#128 規格 3.2：登出、刪帳號時清掉；刪帳號走 `StorageService.clearAll()`）。
///
/// 設定頁登出、分析頁的「重新登入」、登入過期都會發 `signedOut`，所以聽登入狀態，不只在設定頁那一條路清。App 啟動時
/// 沒有人登入也清一次（登出後還沒清完 App 就被關掉）。清不掉不擋登出：紀錄照帳號分開，一天後也不再用。
class GuideV3CardRefineSignOutCleanup {
  GuideV3CardRefineSignOutCleanup._(this._subscription);

  final StreamSubscription<AuthState> _subscription;

  static GuideV3CardRefineSignOutCleanup? _active;

  /// App 啟動時呼叫一次（再呼叫會換掉前一個）。
  static Future<GuideV3CardRefineSignOutCleanup> start({
    required Stream<AuthState> authStateChanges,
    required String? Function() currentUserId,
    required Future<void> Function() clear,
  }) async {
    await _active?.dispose();
    final cleanup = GuideV3CardRefineSignOutCleanup._(
      authStateChanges.listen(
        (state) {
          if (state.event == AuthChangeEvent.signedOut) {
            unawaited(_clearQuietly(clear));
          }
        },
        // 登入狀態的串流出錯：記下來就好，不當成登出、不清資料；訂閱留著，之後的 signedOut 照樣清
        // （#136 程式主審第 1 輪 P2-2）。
        onError: (Object error, StackTrace stackTrace) {
          debugPrint(
              'Guide v3 card refine sign-out cleanup: auth error: $error');
        },
      ),
    );
    _active = cleanup;
    if (currentUserId() == null) await _clearQuietly(clear);
    return cleanup;
  }

  Future<void> dispose() async {
    if (identical(_active, this)) _active = null;
    await _subscription.cancel();
  }

  static Future<void> _clearQuietly(Future<void> Function() clear) async {
    try {
      await clear();
    } catch (error) {
      debugPrint('Guide v3 card refine sign-out cleanup failed: $error');
    }
  }
}
