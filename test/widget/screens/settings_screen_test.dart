import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hive_ce/hive_ce.dart' show Box;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:supabase_flutter/supabase_flutter.dart'
    show AuthChangeEvent, AuthState;
import 'package:vibesync/core/constants/app_constants.dart';
import 'package:vibesync/core/services/keyboard_privacy_purge_service.dart';
import 'package:vibesync/features/keyboard/data/providers/keyboard_context_sync_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/presentation/screens/settings_screen.dart';
import 'package:vibesync/features/subscription/presentation/subscription_diagnostics_gate.dart';

class _UnusedPracticeSessionBox extends Fake implements Box<PracticeSession> {}

class _MemoryPracticeSessionRepository extends PracticeSessionRepository {
  _MemoryPracticeSessionRepository() : super(_UnusedPracticeSessionBox());

  @override
  List<PracticeSession> recentSessions() => const [];
}

class _NoopPracticeChatApi extends PracticeChatApiService {}

class _StubSubscriptionNotifier extends SubscriptionNotifier {
  _StubSubscriptionNotifier({this.onClearPendingDowngrade, this.onRestore});

  final Future<bool> Function()? onClearPendingDowngrade;
  final Future<bool> Function()? onRestore;

  void seedState(SubscriptionState value) => state = value;

  @override
  Future<bool> clearPendingDowngradeMetadata() {
    final handler = onClearPendingDowngrade;
    if (handler == null) {
      fail('clearPendingDowngradeMetadata should not be called in this test');
    }
    return handler();
  }

  @override
  Future<bool> restorePurchases() {
    final handler = onRestore;
    if (handler == null) {
      fail('restorePurchases should not be called in this test');
    }
    return handler();
  }
}

class _DisposablePracticeChatController extends PracticeChatController {
  _DisposablePracticeChatController({
    required this.onDispose,
    required super.api,
    required super.repository,
    required super.sessionId,
    required super.createdAt,
  });

  final VoidCallback onDispose;

  @override
  void dispose() {
    onDispose();
    super.dispose();
  }
}

class _FakeAccountDeletionActions extends AccountDeletionActions {
  _FakeAccountDeletionActions({
    this.deleteError,
    this.clearLocalStorageError,
    this.clearLocalSessionError,
    this.onClearLocalSessionAfterDeletion,
  });

  final Object? deleteError;
  Object? clearLocalStorageError;
  Object? clearLocalSessionError;
  Future<void> Function()? onClearLocalStorage;
  final Future<void> Function()? onClearLocalSessionAfterDeletion;
  final confirmations = <String>[];
  var clearLocalStorageCalls = 0;
  var clearLocalSessionCalls = 0;
  var purgeKeyboardCredentialsCalls = 0;

  @override
  Future<void> deleteAccount({required String confirmation}) async {
    confirmations.add(confirmation);
    final error = deleteError;
    if (error != null) throw error;
  }

  @override
  Future<void> clearLocalStorage() async {
    clearLocalStorageCalls++;
    await onClearLocalStorage?.call();
    final error = clearLocalStorageError;
    if (error != null) throw error;
  }

  @override
  Future<void> clearLocalSessionAfterDeletion() async {
    clearLocalSessionCalls++;
    final error = clearLocalSessionError;
    if (error != null) throw error;
    await onClearLocalSessionAfterDeletion?.call();
  }

  @override
  Future<void> purgeKeyboardCredentials() async {
    purgeKeyboardCredentialsCalls++;
  }

  // 基底預設走真 SharedPreferences（widget 測試沒有 plugin），必須覆寫。
  var markCleanupPendingCalls = 0;
  var clearCleanupMarkerCalls = 0;
  String? pendingOwnerUserId;

  @override
  Future<void> markLocalCleanupPending({String? ownerUserId}) async {
    markCleanupPendingCalls++;
    pendingOwnerUserId = ownerUserId;
  }

  @override
  Future<void> clearLocalCleanupMarker() async {
    clearCleanupMarkerCalls++;
  }
}

class _FakeAccountLogoutActions extends AccountLogoutActions {
  _FakeAccountLogoutActions({
    this.signOutError,
    this.clearUsageSnapshotError,
    this.practiceCleanupError,
    this.practiceCleanupHangs = false,
    this.authenticated = false,
  });

  final Object? signOutError;
  final Object? clearUsageSnapshotError;
  final Object? practiceCleanupError;

  /// 練習室清理一直不回來（關卡卡住）。
  final bool practiceCleanupHangs;
  bool authenticated;
  var signOutCalls = 0;
  var clearUsageSnapshotCalls = 0;
  var waitForPracticeRoomCleanupCalls = 0;

  @override
  bool get isAuthenticated => authenticated;

  @override
  Future<void> signOut() async {
    signOutCalls++;
    final error = signOutError;
    if (error != null) throw error;
    authenticated = false;
  }

  @override
  Future<void> clearUsageSnapshot() async {
    clearUsageSnapshotCalls++;
    final error = clearUsageSnapshotError;
    if (error != null) throw error;
  }

  @override
  Future<void> waitForPracticeRoomCleanup() async {
    waitForPracticeRoomCleanupCalls++;
    if (practiceCleanupHangs) await Completer<void>().future;
    final error = practiceCleanupError;
    if (error != null) throw error;
  }
}

/// 練習室資料主人的紀錄（記在記憶體）。
class _MemoryPracticeDataOwnerStore implements PracticeDataOwnerStore {
  _MemoryPracticeDataOwnerStore(this.value);

  String? value;

  @override
  String? read() => value;

  @override
  Future<void> write(String owner) async => value = owner;
}

class _RecordingKeyboardPrivacyPurgeService
    extends KeyboardPrivacyPurgeService {
  _RecordingKeyboardPrivacyPurgeService({this.onPurge});

  final void Function(
    KeyboardContextPurgeScope scope,
    String? ownerUserId,
  )? onPurge;
  final purgeScopes = <KeyboardContextPurgeScope>[];
  final ownerUserIds = <String?>[];

  @override
  Future<void> purge(
    KeyboardContextPurgeScope scope, {
    required String? ownerUserId,
    Future<void> Function()? nativeOperation,
  }) async {
    purgeScopes.add(scope);
    ownerUserIds.add(ownerUserId);
    onPurge?.call(scope, ownerUserId);
  }
}

void main() {
  late GoRouter testRouter;
  late AccountDeletionActions accountDeletionActions;
  late AccountLogoutActions accountLogoutActions;
  Widget? settingsOverlay;

  setUp(() {
    accountDeletionActions = const DefaultAccountDeletionActions();
    accountLogoutActions = const DefaultAccountLogoutActions();
    settingsOverlay = null;
    PackageInfo.setMockInitialValues(
      appName: 'VibeSync',
      packageName: 'com.poyutsai.vibesync',
      version: '1.0.0',
      buildNumber: '165',
      buildSignature: '',
    );

    testRouter = GoRouter(
      initialLocation: '/settings',
      routes: [
        GoRoute(
          path: '/settings',
          builder: (context, state) {
            final screen = SettingsScreen(
              accountDeletionActions: accountDeletionActions,
              accountLogoutActions: accountLogoutActions,
            );
            final overlay = settingsOverlay;
            if (overlay == null) return screen;
            return Stack(children: [screen, overlay]);
          },
        ),
        GoRoute(
          path: '/login',
          builder: (context, state) => const Scaffold(
            body: Center(child: Text('Login')),
          ),
        ),
        GoRoute(
          path: '/paywall',
          builder: (context, state) => const Scaffold(
            body: Center(child: Text('Paywall')),
          ),
        ),
        GoRoute(
          path: '/profile/about-me',
          builder: (context, state) => const Scaffold(
            body: Center(child: Text('AboutMe')),
          ),
        ),
      ],
    );
  });

  Future<void> pumpSettings(
    WidgetTester tester, {
    Future<void> Function()? refreshUsage,
    AccountDeletionActions? deletionActions,
    AccountLogoutActions? logoutActions,
    KeyboardPrivacyPurgeService? keyboardPrivacyPurgeService,
    List<Override> extraOverrides = const [],
    Widget? overlay,
  }) async {
    if (deletionActions != null) {
      accountDeletionActions = deletionActions;
    }
    if (logoutActions != null) {
      accountLogoutActions = logoutActions;
    }
    settingsOverlay = overlay;

    await tester.binding.setSurfaceSize(const Size(430, 1400));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          subscriptionScreenRefreshProvider.overrideWithValue(
            refreshUsage ?? () async {},
          ),
          keyboardPrivacyPurgeServiceProvider.overrideWithValue(
            keyboardPrivacyPurgeService ??
                _RecordingKeyboardPrivacyPurgeService(),
          ),
          ...extraOverrides,
        ],
        child: MaterialApp.router(routerConfig: testRouter),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
  }

  group('formatSettingsRenewalDate', () {
    test('shows time instead of a bare date when renewal is today', () {
      final now = DateTime(2026, 6, 7, 12, 43);
      final renewsAt = DateTime(2026, 6, 7, 14, 5);

      expect(
        formatSettingsRenewalDate(renewsAt, now: now),
        '今天 14:05',
      );
    });

    test('shows date for future renewal days', () {
      final now = DateTime(2026, 6, 7, 12, 43);
      final renewsAt = DateTime(2026, 6, 8, 14, 5);

      expect(
        formatSettingsRenewalDate(renewsAt, now: now),
        '2026/6/8',
      );
    });
  });

  group('SettingsScreen', () {
    testWidgets('refreshes subscription usage snapshot on entry',
        (tester) async {
      var refreshCalls = 0;
      await pumpSettings(tester, refreshUsage: () async {
        refreshCalls++;
      });

      expect(refreshCalls, 1);
    });

    testWidgets('shows settings title and quota summary', (tester) async {
      await pumpSettings(tester);

      expect(find.text('設定'), findsOneWidget);
      expect(find.text('目前方案與額度'), findsOneWidget);
      expect(find.text('目前方案：Free'), findsOneWidget);
      expect(find.text('本月剩餘'), findsNWidgets(2));
      expect(find.text('今日剩餘'), findsNWidgets(2));
      // 免費額度照常數算，之後再調也不用改這裡。
      const monthly = AppConstants.freeMonthlyLimit;
      const daily = AppConstants.freeDailyLimit;
      expect(find.text('$monthly/$monthly'), findsNWidgets(2));
      expect(find.text('$daily/$daily'), findsNWidgets(2));
    });

    testWidgets('點「關於我」導去 /profile/about-me', (tester) async {
      await pumpSettings(tester);

      expect(find.text('關於我'), findsOneWidget);
      await tester.tap(find.text('關於我'));
      await tester.pumpAndSettle();

      expect(find.text('AboutMe'), findsOneWidget);
    });

    testWidgets('shows clear plan and account rows', (tester) async {
      await pumpSettings(tester);

      expect(find.text('方案與帳號'), findsOneWidget);
      expect(find.text('目前方案'), findsOneWidget);
      expect(find.text('本月已使用'), findsOneWidget);
      expect(find.text('0/${AppConstants.freeMonthlyLimit}'), findsOneWidget);
      expect(find.text('帳號'), findsOneWidget);
      expect(find.text('尚未登入'), findsOneWidget);
      expect(find.text('管理訂閱'), findsOneWidget);
      expect(find.text('恢復購買'), findsOneWidget);
    });

    testWidgets('diagnostics row hidden when gate is off (release build)',
        (tester) async {
      SubscriptionDiagnosticsGate.debugVisibleOverride = false;
      addTearDown(() {
        SubscriptionDiagnosticsGate.debugVisibleOverride = null;
      });

      await pumpSettings(tester);

      expect(find.text('複製訂閱診斷'), findsNothing);
    });

    testWidgets('diagnostics row visible when gate is on (debug build)',
        (tester) async {
      SubscriptionDiagnosticsGate.debugVisibleOverride = true;
      addTearDown(() {
        SubscriptionDiagnosticsGate.debugVisibleOverride = null;
      });

      await pumpSettings(tester);

      expect(find.text('複製訂閱診斷'), findsOneWidget);
    });

    testWidgets('shows privacy and support rows with launch copy',
        (tester) async {
      await pumpSettings(tester);

      expect(find.text('隱私與資料'), findsOneWidget);
      expect(find.text('刪除帳號'), findsOneWidget);
      expect(find.text('隱私政策'), findsOneWidget);
      expect(find.text('其他'), findsOneWidget);
      expect(find.text('App 版本'), findsOneWidget);
      expect(find.text('1.0.0 (165)'), findsOneWidget);
      expect(find.text('服務條款'), findsOneWidget);
      expect(find.text('客服與支援'), findsOneWidget);
      expect(find.text('登出'), findsOneWidget);
    });

    testWidgets('opens paywall when tapping current plan row', (tester) async {
      await pumpSettings(tester);

      await tester.tap(find.text('目前方案'));
      await tester.pumpAndSettle();

      expect(find.text('Paywall'), findsOneWidget);
    });

    testWidgets('logout success clears practice room state before login',
        (tester) async {
      final actions = _FakeAccountLogoutActions(authenticated: true);

      await pumpSettings(tester, logoutActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.logout));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.logout));
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.signOutCalls, 1);
      expect(actions.clearUsageSnapshotCalls, 1);
      expect(actions.waitForPracticeRoomCleanupCalls, 1);
      expect(find.text('Login'), findsOneWidget);
    });

    testWidgets('logout delegates once to the centralized account action',
        (tester) async {
      final actions = _FakeAccountLogoutActions(authenticated: true);
      final privacyPurge = _RecordingKeyboardPrivacyPurgeService();

      await pumpSettings(
        tester,
        logoutActions: actions,
        keyboardPrivacyPurgeService: privacyPurge,
      );

      await tester.ensureVisible(find.byIcon(Icons.logout));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.logout));
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.signOutCalls, 1);
      expect(privacyPurge.purgeScopes, isEmpty);
      expect(find.text('Login'), findsOneWidget);
    });

    testWidgets('logout failure while still authenticated keeps practice state',
        (tester) async {
      final actions = _FakeAccountLogoutActions(
        signOutError: Exception('network down'),
        authenticated: true,
      );

      await pumpSettings(tester, logoutActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.logout));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.logout));
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.signOutCalls, 1);
      expect(actions.clearUsageSnapshotCalls, 0);
      expect(actions.waitForPracticeRoomCleanupCalls, 0);
      expect(find.text('Login'), findsNothing);
    });

    testWidgets('logout auth-gone fallback still clears practice state',
        (tester) async {
      final actions = _FakeAccountLogoutActions(
        signOutError: Exception('cleanup failed after auth signout'),
        authenticated: false,
      );

      await pumpSettings(tester, logoutActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.logout));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.logout));
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.signOutCalls, 1);
      expect(actions.clearUsageSnapshotCalls, 1);
      expect(actions.waitForPracticeRoomCleanupCalls, 1);
      expect(find.text('Login'), findsOneWidget);
    });

    testWidgets('privacy purge failure stays retryable even if auth expired',
        (tester) async {
      final actions = _FakeAccountLogoutActions(
        signOutError: const KeyboardPrivacyPurgeException(
          nativeError: 'native purge failed',
        ),
        authenticated: false,
      );

      await pumpSettings(tester, logoutActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.logout));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.logout));
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.signOutCalls, 1);
      expect(actions.clearUsageSnapshotCalls, 0);
      expect(actions.waitForPracticeRoomCleanupCalls, 0);
      expect(find.text('Login'), findsNothing);
      expect(find.text('登出前無法清除鍵盤隱私資料，請再試一次。'), findsOneWidget);
    });

    testWidgets(
        'logout auth-gone fallback runs practice cleanup if usage fails',
        (tester) async {
      final actions = _FakeAccountLogoutActions(
        signOutError: Exception('cleanup failed after auth signout'),
        clearUsageSnapshotError: Exception('usage cleanup failed'),
        authenticated: false,
      );

      await pumpSettings(tester, logoutActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.logout));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.logout));
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.signOutCalls, 1);
      expect(actions.clearUsageSnapshotCalls, 1);
      expect(actions.waitForPracticeRoomCleanupCalls, 1);
      expect(find.text('Login'), findsOneWidget);
    });

    testWidgets('練習室資料清不掉：照樣登出，提示本機資料清理未完成（#176 主審第 1 輪）', (tester) async {
      final actions = _FakeAccountLogoutActions(
        practiceCleanupError: const PracticeDataCleanupException(),
        authenticated: true,
      );

      await pumpSettings(tester, logoutActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.logout));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.logout));
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.signOutCalls, 1);
      // 第一次清不掉；已經登出了，就再等一次（關卡會再清一次），還是不行才提示。
      expect(actions.waitForPracticeRoomCleanupCalls, 2);
      expect(find.text('Login'), findsOneWidget);
      expect(find.text('已登出，但本機資料清理未完成，請重新開啟 App。'), findsOneWidget);
    });

    testWidgets('練習室資料一直清不完：最多等 5 秒就登出，提示本機資料清理未完成，不再等第二次（#176 主審第 2 輪第 4 件）',
        (tester) async {
      final actions = _FakeAccountLogoutActions(
        practiceCleanupHangs: true,
        authenticated: true,
      );

      await pumpSettings(tester, logoutActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.logout));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.logout));
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pump(); // 確認登出：登出、開始等練習室清完
      await tester.pump(const Duration(milliseconds: 4900));
      await tester.pump(); // 多畫一格：要是已經逾時，登入頁會在這一格出現
      expect(find.text('Login'), findsNothing, reason: '還沒到 5 秒：還在等練習室清完');

      await tester.pump(const Duration(milliseconds: 100)); // 剛好 5 秒
      await tester.pumpAndSettle();
      expect(actions.signOutCalls, 1);
      expect(actions.waitForPracticeRoomCleanupCalls, 1, reason: '等到逾時就不再等第二次');
      expect(find.text('Login'), findsOneWidget);
      expect(find.text('已登出，但本機資料清理未完成，請重新開啟 App。'), findsOneWidget);
    });

    testWidgets('delete account dialog requires explicit DELETE confirmation',
        (tester) async {
      await pumpSettings(tester);

      await tester.tap(find.text('刪除帳號'));
      await tester.pump();

      expect(find.text('刪除帳號'), findsNWidgets(2));
      expect(find.textContaining('Apple 訂閱管理'), findsOneWidget);
      expect(find.text('輸入 DELETE 以確認'), findsOneWidget);
      expect(find.text('取消'), findsOneWidget);
      expect(find.text('刪除'), findsOneWidget);

      final deleteButton =
          tester.widget<TextButton>(find.widgetWithText(TextButton, '刪除'));
      expect(deleteButton.onPressed, isNull);

      await tester.enterText(find.byType(TextField), 'DELETE');
      await tester.pump();

      final enabledDeleteButton =
          tester.widget<TextButton>(find.widgetWithText(TextButton, '刪除'));
      expect(enabledDeleteButton.onPressed, isNotNull);
    });

    testWidgets(
        'delete account success closes progress overlay after auth redirect',
        (tester) async {
      final clearSessionCompleter = Completer<void>();
      final actions = _FakeAccountDeletionActions(
        onClearLocalSessionAfterDeletion: () {
          testRouter.go('/login');
          return clearSessionCompleter.future;
        },
      );

      await pumpSettings(tester, deletionActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.delete_forever));
      await tester.tap(find.byIcon(Icons.delete_forever));
      await tester.pump();
      await tester.enterText(find.byType(TextField), 'DELETE');
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pump();
      await tester.pump();

      expect(actions.confirmations, ['DELETE']);
      expect(actions.clearLocalStorageCalls, 1);
      expect(actions.clearLocalSessionCalls, 1);
      expect(actions.purgeKeyboardCredentialsCalls, 1);
      // 重放標記（稽核 #7）：遠端刪除成功即落 marker；此刻 session 清理
      // 還在途，marker 必須仍在——這正是強殺要重放的窗口。
      expect(actions.markCleanupPendingCalls, 1);
      expect(actions.clearCleanupMarkerCalls, 0);
      expect(find.text('Login'), findsOneWidget);
      expect(find.byType(CircularProgressIndicator), findsOneWidget);

      clearSessionCompleter.complete();
      await tester.pumpAndSettle();
      // 清理全部完成 → marker 收走。
      expect(actions.clearCleanupMarkerCalls, 1);

      expect(find.text('Login'), findsOneWidget);
      expect(find.byType(CircularProgressIndicator), findsNothing);
    });

    testWidgets(
        'account deletion purges keyboard context before local session clear',
        (tester) async {
      final cleanupEvents = <String>[];
      final actions = _FakeAccountDeletionActions(
        onClearLocalSessionAfterDeletion: () async {
          cleanupEvents.add('session');
        },
      );
      actions.onClearLocalStorage = () async {
        cleanupEvents.add('storage');
      };
      final privacyPurge = _RecordingKeyboardPrivacyPurgeService(
        onPurge: (_, __) => cleanupEvents.add('keyboard-context'),
      );

      await pumpSettings(
        tester,
        deletionActions: actions,
        keyboardPrivacyPurgeService: privacyPurge,
      );

      await tester.ensureVisible(find.byIcon(Icons.delete_forever));
      await tester.tap(find.byIcon(Icons.delete_forever));
      await tester.pump();
      await tester.enterText(find.byType(TextField), 'DELETE');
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.confirmations, ['DELETE']);
      expect(
        privacyPurge.purgeScopes,
        [KeyboardContextPurgeScope.accountDeletion],
      );
      expect(cleanupEvents, ['keyboard-context', 'storage', 'session']);
      expect(find.text('Login'), findsOneWidget);
    });

    testWidgets('delete account failure keeps local cleanup untouched',
        (tester) async {
      final actions = _FakeAccountDeletionActions(
        deleteError: Exception('remote delete failed'),
      );

      await pumpSettings(tester, deletionActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.delete_forever));
      await tester.tap(find.byIcon(Icons.delete_forever));
      await tester.pump();
      await tester.enterText(find.byType(TextField), 'DELETE');
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.confirmations, ['DELETE']);
      expect(actions.clearLocalStorageCalls, 0);
      expect(actions.clearLocalSessionCalls, 0);
      expect(find.text('Login'), findsNothing);
    });

    testWidgets(
        'delete account local cleanup failure blocks login behind a '
        'retry dialog — never routes to login with stale data', (tester) async {
      final actions = _FakeAccountDeletionActions(
        clearLocalStorageError: Exception('local clear failed'),
      );

      await pumpSettings(tester, deletionActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.delete_forever));
      await tester.tap(find.byIcon(Icons.delete_forever));
      await tester.pump();
      await tester.enterText(find.byType(TextField), 'DELETE');
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.confirmations, ['DELETE']);
      expect(actions.clearLocalStorageCalls, 1);
      // 帳號已刪但本機清理未完成：擋在 retry dialog，絕不導去 login
      //（新帳號在同裝置不得看到前用戶資料）。
      expect(find.text('Login'), findsNothing);
      expect(
        find.textContaining('本機資料清理未完成'),
        findsOneWidget,
      );
      expect(find.text('重試清理'), findsOneWidget);
      expect(find.text('帳號已刪除。'), findsNothing);
      // 清理失敗期間 marker 必須留著（強殺後下次啟動要能重放）。
      expect(actions.markCleanupPendingCalls, 1);
      expect(actions.clearCleanupMarkerCalls, 0);

      // 重試成功 → 才放行 login。
      actions.clearLocalStorageError = null;
      await tester.tap(find.text('重試清理'));
      await tester.pumpAndSettle();

      expect(actions.clearLocalStorageCalls, 2);
      expect(actions.clearLocalSessionCalls, 1);
      expect(actions.clearCleanupMarkerCalls, 1);
      expect(find.text('Login'), findsOneWidget);
      expect(find.text('帳號已刪除。'), findsOneWidget);
    });

    testWidgets(
        'delete account session clear failure also blocks behind retry dialog',
        (tester) async {
      final actions = _FakeAccountDeletionActions(
        clearLocalSessionError: Exception('session clear failed'),
      );

      await pumpSettings(tester, deletionActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.delete_forever));
      await tester.tap(find.byIcon(Icons.delete_forever));
      await tester.pump();
      await tester.enterText(find.byType(TextField), 'DELETE');
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.clearLocalStorageCalls, 1);
      expect(actions.clearLocalSessionCalls, 1);
      expect(find.text('Login'), findsNothing);
      expect(find.textContaining('本機資料清理未完成'), findsOneWidget);

      // 重試失敗 → 繼續擋。
      await tester.tap(find.text('重試清理'));
      await tester.pumpAndSettle();
      expect(find.text('Login'), findsNothing);
      expect(find.textContaining('本機資料清理未完成'), findsOneWidget);

      // 修好後重試 → 放行。
      actions.clearLocalSessionError = null;
      await tester.tap(find.text('重試清理'));
      await tester.pumpAndSettle();
      expect(find.text('Login'), findsOneWidget);
      expect(find.text('帳號已刪除。'), findsOneWidget);
    });

    testWidgets(
        'retry keeps the blocking dialog mounted while cleanup is in flight '
        '— no unguarded gap back to Settings', (tester) async {
      final actions = _FakeAccountDeletionActions(
        clearLocalStorageError: Exception('local clear failed'),
      );

      await pumpSettings(tester, deletionActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.delete_forever));
      await tester.tap(find.byIcon(Icons.delete_forever));
      await tester.pump();
      await tester.enterText(find.byType(TextField), 'DELETE');
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();
      expect(find.textContaining('本機資料清理未完成'), findsOneWidget);

      // 卡住第二次清理：重試進行中 dialog 必須還在（Codex R2 async 縫）。
      final gate = Completer<void>();
      actions.onClearLocalStorage = () => gate.future;
      await tester.tap(find.text('重試清理'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));

      expect(find.textContaining('本機資料清理未完成'), findsOneWidget);
      expect(find.text('Login'), findsNothing);

      // 放行且這次成功 → dialog 才收、才導 login。
      actions.clearLocalStorageError = null;
      actions.onClearLocalStorage = null;
      gate.complete();
      await tester.pumpAndSettle();

      // 第二次重試（第一次被卡住的那次仍以失敗收場）。
      if (tester.any(find.text('重試清理'))) {
        await tester.tap(find.text('重試清理'));
        await tester.pumpAndSettle();
      }
      expect(find.text('Login'), findsOneWidget);
    });

    testWidgets('system back cannot dismiss the initial cleanup spinner (F2-5)',
        (tester) async {
      final gate = Completer<void>();
      final actions = _FakeAccountDeletionActions();
      actions.onClearLocalStorage = () => gate.future;

      await pumpSettings(tester, deletionActions: actions);

      await tester.ensureVisible(find.byIcon(Icons.delete_forever));
      await tester.tap(find.byIcon(Icons.delete_forever));
      await tester.pump();
      await tester.enterText(find.byType(TextField), 'DELETE');
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pump();
      await tester.pump();
      expect(find.byType(CircularProgressIndicator), findsOneWidget);

      // 初始清理 await 期間按系統返回：spinner 必須擋住不被 pop。
      await tester.binding.handlePopRoute();
      await tester.pump(const Duration(milliseconds: 500));
      expect(find.byType(CircularProgressIndicator), findsOneWidget);

      gate.complete();
      await tester.pumpAndSettle();
      expect(find.text('Login'), findsOneWidget);
      expect(find.text('帳號已刪除。'), findsOneWidget);
    });

    testWidgets('delete account invalidates live practice room state',
        (tester) async {
      final actions = _FakeAccountDeletionActions();
      final repo = _MemoryPracticeSessionRepository();
      final api = _NoopPracticeChatApi();
      var createdControllers = 0;
      var disposedControllers = 0;

      PracticeChatController makeController() {
        createdControllers++;
        return _DisposablePracticeChatController(
          onDispose: () => disposedControllers++,
          api: api,
          repository: repo,
          sessionId: 'practice-$createdControllers',
          createdAt: DateTime(2026, 6, 28, 10),
        );
      }

      await pumpSettings(
        tester,
        deletionActions: actions,
        extraOverrides: [
          practiceChatControllerProvider.overrideWith(
            (ref) => makeController(),
          ),
        ],
        overlay: Consumer(
          builder: (context, ref, child) {
            ref.watch(practiceChatControllerProvider);
            return const SizedBox.shrink();
          },
        ),
      );
      expect(createdControllers, 1);

      await tester.ensureVisible(find.byIcon(Icons.delete_forever));
      await tester.tap(find.byIcon(Icons.delete_forever));
      await tester.pump();
      await tester.enterText(find.byType(TextField), 'DELETE');
      await tester.pump();
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      expect(actions.clearLocalStorageCalls, 1);
      expect(disposedControllers, greaterThanOrEqualTo(1));
      expect(createdControllers, greaterThanOrEqualTo(2));
    });

    testWidgets(
        'pending downgrade cancel refresh hang times out and restores button',
        (tester) async {
      final stub = _StubSubscriptionNotifier(
        onClearPendingDowngrade: () => Completer<bool>().future,
      );

      await pumpSettings(
        tester,
        extraOverrides: [
          subscriptionProvider.overrideWith((ref) => stub),
        ],
      );
      stub.seedState(
        SubscriptionState(
          tier: 'essential',
          pendingDowngradeToTier: 'starter',
          pendingDowngradeEffectiveAt: DateTime(2027, 1, 1),
        ),
      );
      await tester.pump();

      final refreshLink = find.text('我已取消降級，更新狀態');
      expect(refreshLink, findsOneWidget);
      // 不用 ensureVisible：它的 explicit 對齊會把連結頂到視窗上緣，點擊後
      // 文字變短、卡片縮矮就整張滑出 lazy ListView 的建構範圍。連結在
      // 1400 高的測試面板本來就看得到，直接點。
      await tester.tap(refreshLink, warnIfMissed: false);
      await tester.pump();
      expect(find.text('同步中…'), findsOneWidget);

      await tester.pump(const Duration(seconds: 21));
      await tester.pump();

      expect(find.text('同步中…'), findsNothing);
      expect(find.text('我已取消降級，更新狀態'), findsOneWidget);
      expect(find.textContaining('同步逾時'), findsOneWidget);

      // 讓 snackbar timer 走完，避免測試結尾殘留 pending timer。
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(seconds: 1));
    });

    testWidgets(
        'restore purchases hang times out and dismisses the blocking dialog',
        (tester) async {
      final stub = _StubSubscriptionNotifier(
        onRestore: () => Completer<bool>().future,
      );

      await pumpSettings(
        tester,
        extraOverrides: [
          subscriptionProvider.overrideWith((ref) => stub),
        ],
      );

      final restoreTile = find.text('恢復購買');
      expect(restoreTile, findsOneWidget);
      await tester.ensureVisible(restoreTile);
      await tester.pump();
      await tester.tap(restoreTile, warnIfMissed: false);
      await tester.pump();
      // 確認 dialog 的確認鈕與 tile 同字，dialog 在 overlay 內＝last。
      await tester.tap(find.text('恢復購買').last, warnIfMissed: false);
      await tester.pump();
      expect(find.byType(CircularProgressIndicator), findsOneWidget);

      await tester.pump(const Duration(seconds: 46));
      await tester.pump();

      expect(find.byType(CircularProgressIndicator), findsNothing);
      expect(find.textContaining('恢復購買逾時'), findsOneWidget);

      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(seconds: 1));
    });
  });

  group('設定頁登出等練習室資料關卡清完，不自己再清（#176 主審第 1 輪）', () {
    late StreamController<AuthState> auth;
    late _MemoryPracticeDataOwnerStore owner;
    String? user;
    var clears = 0;
    Object? clearError;

    setUp(() async {
      auth = StreamController<AuthState>.broadcast();
      owner = _MemoryPracticeDataOwnerStore('user-a');
      user = 'user-a';
      clears = 0;
      clearError = null;
      await PracticeDataGate.start(
        authStateChanges: auth.stream,
        currentUserId: () => user,
        ownerStore: owner,
        clear: () async {
          clears++;
          final error = clearError;
          if (error != null) throw error;
        },
      );
      expect(clears, 0);
    });

    tearDown(() async {
      await PracticeDataGate.active?.dispose();
      await auth.close();
    });

    test('登出事件讓關卡去清：設定頁只等它清完；再等一次也不再清', () async {
      user = null;
      auth.add(AuthState(AuthChangeEvent.signedOut, null));

      await const DefaultAccountLogoutActions().waitForPracticeRoomCleanup();
      // 等完時已經清好、記成「誰都不是」；登出事件晚一步到也不再清。
      expect(clears, 1);
      expect(owner.value, '');
      for (var i = 0; i < 5; i++) {
        await Future<void>.delayed(Duration.zero);
      }
      await const DefaultAccountLogoutActions().waitForPracticeRoomCleanup();
      expect(clears, 1);
    });

    test('清不掉：設定頁拿到例外（畫面照舊提示本機資料清理未完成），資料主人記成「不知道是誰的」', () async {
      clearError = StateError('disk');
      user = null;
      auth.add(AuthState(AuthChangeEvent.signedOut, null));

      await expectLater(
        const DefaultAccountLogoutActions().waitForPracticeRoomCleanup(),
        throwsA(isA<PracticeDataCleanupException>()),
      );
      expect(clears, greaterThanOrEqualTo(1));
      expect(owner.value, PracticeDataOwnerStore.unknownOwner);
    });
  });
}
