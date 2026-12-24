// test/widget/app_guide_progress_test.dart
//
// 首局引導的帳號進度：App 一打開就先問，不等進練習室；登入、換帳號馬上重問，沒登入不問。
// App 的起手式照 test/widget_test.dart：splash 跑完前就拆掉，不進真的路由。

import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:vibesync/app/app.dart';
import 'package:vibesync/core/config/environment.dart';
import 'package:vibesync/core/services/supabase_service.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_providers.dart';
import 'package:vibesync/features/follow_up_notification/data/providers/follow_up_notification_service.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';

import '../features/follow_up_notification/fake_notification_gateway.dart';
import '../helpers/fake_practice_guide.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() async {
    SharedPreferences.setMockInitialValues({});
    await SupabaseService.initialize(
      url: AppConfig.supabaseUrl,
      anonKey: AppConfig.supabaseAnonKey,
    );
  });

  Future<FakePracticeGuideServer> open(
    WidgetTester tester,
    FakePracticeDataGate gate,
  ) async {
    App.debugKeyboardQuotaSignalOverride = () async => false;
    addTearDown(() => App.debugKeyboardQuotaSignalOverride = null);
    addTearDown(gate.close);
    final server = FakePracticeGuideServer();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          conversationsProvider.overrideWithValue([]),
          notificationGatewayProvider
              .overrideWithValue(FakeNotificationGateway()),
          practiceDataGateProvider.overrideWithValue(gate),
          practiceSessionCredentialsProvider.overrideWithValue(
            () => switch (gate.currentUserId()) {
              final user? =>
                PracticeSessionCredentials(userId: user, accessToken: 't'),
              null => null,
            },
          ),
          ...server.overrides(),
        ],
        child: const App(),
      ),
    );
    await tester.pump();
    return server;
  }

  Future<void> close(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
  }

  GoTrueClient auth() => SupabaseService.client.auth;

  /// 換成這個人的登入狀態，跟正式的一樣會通知 App。
  Future<void> session(
    String user, {
    bool expired = false,
    bool adult = true,
  }) =>
      auth().setInitialSession(
        jsonEncode({
          'access_token': _jwt(expired ? -3600 : 3600),
          'token_type': 'bearer',
          'user': {
            'id': user,
            'aud': 'authenticated',
            'created_at': '2026-01-01T00:00:00Z',
            'app_metadata': {
              if (adult)
                'age_gate': {
                  'result': 'adult',
                  'policy': 1,
                  'at': '2026-01-01T00:00:00Z',
                },
            },
            'user_metadata': <String, dynamic>{},
          },
        }),
      );

  Future<void> settle(WidgetTester tester) async {
    await tester.pump();
    await tester.pump();
  }

  Future<void> signOut(WidgetTester tester) async {
    await tester.runAsync(
      () => auth().signOut(scope: SignOutScope.local).catchError((_) {}),
    );
    await settle(tester);
    expect(auth().currentSession, isNull);
  }

  testWidgets('一打開就問，換新權杖不多問；登出不問，換人登入馬上問那個人的', (tester) async {
    await session('user-a');
    final gate = FakePracticeDataGate(owner: 'user-a');
    final server = await open(tester, gate);
    await settle(tester);
    expect(server.requests, ['sync']);
    expect(server.row('user-a'), isNotNull);

    await session('user-a');
    await settle(tester);
    expect(server.requests, ['sync']);

    gate.set(PracticeDataStatus.signedOut);
    await signOut(tester);
    expect(server.requests, ['sync']);

    await session('user-b');
    gate.set(PracticeDataStatus.ready, owner: 'user-b');
    await settle(tester);
    expect(server.requests, ['sync', 'sync']);
    expect(server.row('user-b'), isNotNull);
    await close(tester);
  });

  // 這時候問，送出去的會是舊權杖：supabase 2.10.2 只等換完，不會換掉呼叫端帶的。
  testWidgets('權杖過期還在換新：先不問，換好馬上問', (tester) async {
    await session('user-a', expired: true);
    final gate = FakePracticeDataGate(owner: 'user-a');
    final server = await open(tester, gate);
    await settle(tester);
    expect(server.requests, isEmpty);

    await session('user-a');
    await settle(tester);
    expect(server.requests, ['sync']);
    await close(tester);
  });

  testWidgets('權杖換不到、被登出：一次都不問', (tester) async {
    await session('user-a', expired: true);
    final gate = FakePracticeDataGate(owner: 'user-a');
    final server = await open(tester, gate);

    await signOut(tester);
    gate.set(PracticeDataStatus.signedOut);
    await settle(tester);
    expect(server.requests, isEmpty);
    await close(tester);
  });

  testWidgets('剛註冊還沒確認年齡：先不問，確認完馬上問', (tester) async {
    await session('user-a', adult: false);
    final gate = FakePracticeDataGate(owner: 'user-a');
    final server = await open(tester, gate);
    await settle(tester);
    expect(server.requests, isEmpty);

    await session('user-a');
    await settle(tester);
    expect(server.requests, ['sync']);
    await close(tester);
  });

  testWidgets('換成還沒確認年齡的人：被拒絕，確認完再問一次', (tester) async {
    await session('user-a');
    final gate = FakePracticeDataGate(owner: 'user-a');
    final server = await open(tester, gate);
    await settle(tester);
    expect(server.requests, ['sync']);

    server.offline = true;
    await session('user-b', adult: false);
    gate.set(PracticeDataStatus.ready, owner: 'user-b');
    await settle(tester);
    expect(server.requests, ['sync', 'sync']);
    expect(server.row('user-b'), isNull);

    server.offline = false;
    await session('user-b');
    await settle(tester);
    expect(server.requests, ['sync', 'sync', 'sync']);
    expect(server.row('user-b'), isNotNull);
    await close(tester);
  });
}

String _jwt(int secondsFromNow) {
  String part(Map<String, Object> value) =>
      base64Url.encode(utf8.encode(jsonEncode(value))).replaceAll('=', '');
  final exp = DateTime.now().millisecondsSinceEpoch ~/ 1000 + secondsFromNow;
  return '${part({'alg': 'HS256'})}.${part({'exp': exp})}.sig';
}
