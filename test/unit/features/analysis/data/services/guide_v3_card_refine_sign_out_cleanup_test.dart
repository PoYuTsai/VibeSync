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
