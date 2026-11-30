// 任務卡「再調一下」的本機紀錄登出就清（#128 規格 3.2）：聽登入狀態的 signedOut（設定頁登出、分析頁重新登入、登入過期
// 都會發），App 啟動時沒有人登入也清一次；清不掉不擋登出。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:supabase_flutter/supabase_flutter.dart'
    show AuthChangeEvent, AuthState;
import 'package:vibesync/features/analysis/data/services/guide_v3_card_refine_sign_out_cleanup.dart';

void main() {
  late StreamController<AuthState> auth;
  late int clears;
  GuideV3CardRefineSignOutCleanup? cleanup;

  setUp(() {
    auth = StreamController<AuthState>.broadcast();
    clears = 0;
  });

  tearDown(() async {
    await cleanup?.dispose();
    cleanup = null;
    await auth.close();
  });

  Future<void> emit(AuthChangeEvent event) async {
    auth.add(AuthState(event, null));
    await Future<void>.delayed(Duration.zero);
  }

  test('登入中啟動不清；之後收到 signedOut 就清，其他登入事件不清', () async {
    cleanup = await GuideV3CardRefineSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => 'user-a',
      clear: () async => clears++,
    );
    expect(clears, 0);

    await emit(AuthChangeEvent.signedIn);
    await emit(AuthChangeEvent.tokenRefreshed);
    await emit(AuthChangeEvent.userUpdated);
    expect(clears, 0);

    await emit(AuthChangeEvent.signedOut);
    expect(clears, 1);
  });

  test(
      '登入狀態的串流出錯：不當成登出、不清，也沒有未處理的例外；訂閱留著，之後收到 signedOut 照樣清（#136 程式主審第 1 輪 P2-2）',
      () async {
    final uncaught = <Object>[];
    await runZonedGuarded(() async {
      cleanup = await GuideV3CardRefineSignOutCleanup.start(
        authStateChanges: auth.stream,
        currentUserId: () => 'user-a',
        clear: () async => clears++,
      );
      auth.addError(StateError('auth stream broke'));
      await Future<void>.delayed(Duration.zero);
      expect(clears, 0);

      await emit(AuthChangeEvent.signedOut);
      expect(clears, 1);
    }, (error, stackTrace) => uncaught.add(error));
    expect(uncaught, isEmpty);
  });

  test('啟動時沒有人登入（登出後還沒清完 App 就被關掉）：先清一次', () async {
    cleanup = await GuideV3CardRefineSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => null,
      clear: () async => clears++,
    );
    expect(clears, 1);
  });

  test('清不掉不擋登出，之後再登出照樣再清', () async {
    cleanup = await GuideV3CardRefineSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => null,
      clear: () async {
        clears++;
        throw StateError('box closed');
      },
    );
    expect(clears, 1);
    await emit(AuthChangeEvent.signedOut);
    expect(clears, 2);
  });

  test('再啟動一次：換掉前一個，不會清兩次', () async {
    var firstClears = 0;
    await GuideV3CardRefineSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => 'user-a',
      clear: () async => firstClears++,
    );
    cleanup = await GuideV3CardRefineSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => 'user-a',
      clear: () async => clears++,
    );
    await emit(AuthChangeEvent.signedOut);
    expect(firstClears, 0);
    expect(clears, 1);
  });
}
