// test/widget/app_guide_progress_test.dart
//
// 首局引導的帳號進度：App 一打開就先問，不等進練習室；登入、換帳號馬上重問，沒登入不問。
// App 的起手式照 test/widget_test.dart：splash 跑完前就拆掉，不進真的路由。

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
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

  testWidgets('一打開就問；登出不問，換人登入馬上問那個人的', (tester) async {
    App.debugKeyboardQuotaSignalOverride = () async => false;
    addTearDown(() => App.debugKeyboardQuotaSignalOverride = null);
    final gate = FakePracticeDataGate(owner: 'user-a');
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
    expect(server.requests, ['sync']);
    expect(server.row('user-a'), isNotNull);

    gate.set(PracticeDataStatus.signedOut);
    await tester.pump();
    await tester.pump();
    expect(server.requests, ['sync']);

    gate.set(PracticeDataStatus.ready, owner: 'user-b');
    await tester.pump();
    await tester.pump();
    expect(server.requests, ['sync', 'sync']);
    expect(server.row('user-b'), isNotNull);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
  });
}
