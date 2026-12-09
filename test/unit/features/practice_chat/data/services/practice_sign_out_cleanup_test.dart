// 練習室存在手機上的資料登出就清（#174）：聽登入狀態的 signedOut（設定頁登出、分析頁重新登入、登入過期都會發），
// App 啟動時沒有人登入也清一次；沒先登出就換成另一個帳號也清；清不掉不擋登出，下一次有人登入時再清；
// 每清完一次就通知聊天控制器重建。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:supabase_flutter/supabase_flutter.dart'
    show AuthChangeEvent, AuthState, Session, User;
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

  /// 帶著登入著的帳號的事件（登入、換 token、更新資料、重設密碼連結都帶）。
  Future<void> emitAs(AuthChangeEvent event, String userId) async {
    auth.add(
      AuthState(
        event,
        Session(
          accessToken: 'token',
          tokenType: 'bearer',
          user: User(
            id: userId,
            appMetadata: const {},
            userMetadata: const {},
            aud: 'authenticated',
            createdAt: '2026-12-09T00:00:00.000Z',
          ),
        ),
      ),
    );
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

  test('沒先收到 signedOut 就換成另一個帳號（例如 A 登入著時點開 B 的驗證連結）：清一次；之後 B 換 token 不再清',
      () async {
    cleanup = await PracticeSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => 'user-a',
      clear: () async => clears++,
    );

    await emitAs(AuthChangeEvent.signedIn, 'user-b');
    expect(clears, 1);
    expect(notified, hasLength(1));

    await emitAs(AuthChangeEvent.tokenRefreshed, 'user-b');
    await emitAs(AuthChangeEvent.userUpdated, 'user-b');
    expect(clears, 1);
  });

  test('同一個帳號換 token、更新資料、再登入一次：不清', () async {
    cleanup = await PracticeSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => 'user-a',
      clear: () async => clears++,
    );

    for (final event in [
      AuthChangeEvent.initialSession,
      AuthChangeEvent.tokenRefreshed,
      AuthChangeEvent.userUpdated,
      AuthChangeEvent.signedIn,
    ]) {
      await emitAs(event, 'user-a');
    }
    expect(clears, 0);
    expect(notified, isEmpty);
  });

  test('登出時已經清過：下一個帳號登入不再清', () async {
    cleanup = await PracticeSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => 'user-a',
      clear: () async => clears++,
    );

    await emit(AuthChangeEvent.signedOut);
    expect(clears, 1);
    await emitAs(AuthChangeEvent.signedIn, 'user-b');
    expect(clears, 1);
  });

  test('啟動時沒人登入（清過）：第一個登入的人不再清；他登入著時換成另一個帳號（例如重設密碼的連結）才清', () async {
    cleanup = await PracticeSignOutCleanup.start(
      authStateChanges: auth.stream,
      currentUserId: () => null,
      clear: () async => clears++,
    );
    expect(clears, 1);

    await emitAs(AuthChangeEvent.signedIn, 'user-a');
    expect(clears, 1);
    await emitAs(AuthChangeEvent.passwordRecovery, 'user-b');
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
