// 練習室存在手機上的資料登出就清（#174）：聽登入狀態的 signedOut（設定頁登出、分析頁重新登入、登入過期都會發），
// App 啟動時沒有人登入也清一次；清不掉不擋登出，下一次有人登入時再清；每清完一次就通知聊天控制器重建。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:supabase_flutter/supabase_flutter.dart'
    show AuthChangeEvent, AuthState;
import 'package:vibesync/features/practice_chat/data/services/practice_sign_out_cleanup.dart';

void main() {
  late StreamController<AuthState> auth;
  late int clears;
  late List<int> notified;
  late StreamSubscription<int> notifications;
  PracticeSignOutCleanup? cleanup;

  setUp(() {
    auth = StreamController<AuthState>.broadcast();
    clears = 0;
    notified = [];
    notifications = PracticeSignOutCleanup.clears.listen(notified.add);
  });

  tearDown(() async {
    await cleanup?.dispose();
    cleanup = null;
    await notifications.cancel();
    await auth.close();
  });

  Future<void> emit(AuthChangeEvent event) async {
    auth.add(AuthState(event, null));
    await Future<void>.delayed(Duration.zero);
  }

  test('登入中啟動不清；之後收到 signedOut 就清、通知一次，其他登入事件不清', () async {
    cleanup = await PracticeSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => 'user-a',
      clear: () async => clears++,
    );
    expect(clears, 0);

    await emit(AuthChangeEvent.initialSession);
    await emit(AuthChangeEvent.signedIn);
    await emit(AuthChangeEvent.tokenRefreshed);
    await emit(AuthChangeEvent.userUpdated);
    expect(clears, 0);
    expect(notified, isEmpty);

    await emit(AuthChangeEvent.signedOut);
    expect(clears, 1);
    expect(notified, hasLength(1));
  });

  test('清完才通知：聊天控制器重建時，手機上的場次已經清掉', () async {
    final gate = Completer<void>();
    cleanup = await PracticeSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => 'user-a',
      clear: () async {
        clears++;
        await gate.future;
      },
    );

    await emit(AuthChangeEvent.signedOut);
    expect(clears, 1);
    expect(notified, isEmpty, reason: '還在清，不能先叫控制器重建');

    gate.complete();
    await Future<void>.delayed(Duration.zero);
    expect(notified, hasLength(1));
  });

  test('登入狀態的串流出錯：不當成登出、不清，也沒有未處理的例外；訂閱留著，之後收到 signedOut 照樣清', () async {
    final uncaught = <Object>[];
    await runZonedGuarded(() async {
      cleanup = await PracticeSignOutCleanup.start(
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
    cleanup = await PracticeSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => null,
      clear: () async => clears++,
    );
    expect(clears, 1);
  });

  test('清不掉不擋登出、照樣通知；下一次有人登入時再清一次，清好之後登入就不再清', () async {
    var failNext = true;
    cleanup = await PracticeSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => 'user-a',
      clear: () async {
        clears++;
        if (failNext) {
          failNext = false;
          throw StateError('box closed');
        }
      },
    );

    await emit(AuthChangeEvent.signedOut);
    expect(clears, 1);
    expect(notified, hasLength(1));

    // 上一次沒清乾淨：下一個帳號一登入就再清，不讓他接到上一個帳號留下的場次。
    await emit(AuthChangeEvent.signedIn);
    expect(clears, 2);
    expect(notified, hasLength(2));

    // 這次清好了：之後再登入不清。
    await emit(AuthChangeEvent.signedOut);
    expect(clears, 3);
    await emit(AuthChangeEvent.signedIn);
    expect(clears, 3);
  });

  test('啟動時清不掉：第一個登入的人進來前再清一次', () async {
    var failNext = true;
    cleanup = await PracticeSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => null,
      clear: () async {
        clears++;
        if (failNext) {
          failNext = false;
          throw StateError('box closed');
        }
      },
    );
    expect(clears, 1);

    await emit(AuthChangeEvent.signedIn);
    expect(clears, 2);
  });

  test('再啟動一次：換掉前一個，不會清兩次', () async {
    var firstClears = 0;
    await PracticeSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => 'user-a',
      clear: () async => firstClears++,
    );
    cleanup = await PracticeSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => 'user-a',
      clear: () async => clears++,
    );
    await emit(AuthChangeEvent.signedOut);
    expect(firstClears, 0);
    expect(clears, 1);
    expect(notified, hasLength(1));
  });
}
