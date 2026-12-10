// lib/main.dart
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'app/app.dart';
import 'app/routes.dart';
import 'core/config/environment.dart';
import 'core/observability/crash_reporting.dart';
import 'core/services/account_deletion_cleanup.dart';
import 'core/services/app_haptics.dart';
import 'core/services/storage_service.dart';
import 'core/services/revenuecat_service.dart';
import 'core/services/keyboard_token_bridge.dart';
import 'core/services/supabase_service.dart';
import 'features/analysis/data/services/guide_v3_card_refine_sign_out_cleanup.dart';
import 'features/follow_up_notification/data/local_notification_gateway.dart';
import 'features/follow_up_notification/data/providers/follow_up_notification_service.dart';
import 'features/onboarding/data/onboarding_service.dart';
import 'features/practice_chat/data/services/practice_data_gate.dart';

Future<void> main() => CrashReporting.run(_bootstrapApp);

Future<void> _bootstrapApp() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Log environment info
  if (kDebugMode) {
    debugPrint('🚀 Running in ${AppConfig.environmentName} mode');
    debugPrint('📡 Supabase URL: ${AppConfig.supabaseUrl}');
  }

  // Initialize local storage
  await StorageService.initialize();

  // 觸覺回饋開關偏好；讀不到就照預設（開）。
  await AppHaptics.init();

  // Initialize Supabase using environment config
  await SupabaseService.initialize(
    url: AppConfig.supabaseUrl,
    anonKey: AppConfig.supabaseAnonKey,
  );

  // iOS keyboard extension receives access-token metadata through the shared
  // App Group keychain. No refresh token is ever exposed to the extension.
  await KeyboardTokenBridge.initializeDefault();

  // Initialize RevenueCat (iOS/Android only)
  await RevenueCatService.initialize(
    appUserId: SupabaseService.currentUser?.id,
  );

  // 刪帳號的本機清理若被強殺（稽核 #7）：在任何人進入 App 前補完，
  // 前用戶資料不得躺在裝置上等下一個帳號。失敗保留 marker 下次啟動
  // 再試，不擋啟動——遠端 session 已失效，資料要另一個帳號登入才可能
  // 觸及，風險窗有限。
  try {
    await AccountDeletionCleanup.replayIfNeeded();
  } catch (error) {
    debugPrint('Account deletion cleanup replay failed: $error');
  }

  // 任務卡「再調一下」的本機紀錄：登出（任何一條路）就清掉；啟動時沒有人登入也清一次（#128 規格 3.2）。
  await GuideV3CardRefineSignOutCleanup.start(
    authStateChanges: SupabaseService.authStateChanges,
    currentUserId: () => SupabaseService.currentUser?.id,
    clear: StorageService.clearGuideV3CardRefineRecords,
  );

  // 練習室存在手機上的資料（場次、草稿、待重送紀錄）跟帳號對齊（#174；#176 主審第 1 輪 P1-1、P1-2）：手機上記著
  // 「這份資料是誰的」，開 App 與每一次登入狀態變動都比對現在登入的人，對不上就先清、清成功才讓練習室讀；
  // 清不掉練習室顯示［再試一次］。不這樣的話，下一個帳號會接到上一個帳號還沒結束的那一場。
  // 不等比對做完就往下開 App（#176 主審第 2 輪第 4 件）：清理卡住只擋練習室（顯示「正在整理」），不擋啟動。
  await PracticeDataGate.start(
    authStateChanges: SupabaseService.authStateChanges,
    currentUserId: () => SupabaseService.currentUser?.id,
    ownerStore: HivePracticeDataOwnerStore(() => StorageService.settingsBox),
    clear: StorageService.clearPracticeRoomState,
  );

  // Prime onboarding completion into memory before the router evaluates
  // redirects, so a returning user is never misrouted back to onboarding.
  await OnboardingService.load();

  // 48h 跟進提醒本地通知：init plugin，前景/背景點擊時 push 到跟進頁。
  // 冷啟動（app 被通知從終止態喚醒）由 App initState 讀 launchPayload 處理。
  final followUpGateway = LocalNotificationGateway(
    onDidTap: (payload) => router.push(followUpDeepLink(payload)),
  );
  await followUpGateway.init();

  runApp(
    ProviderScope(
      overrides: [
        notificationGatewayProvider.overrideWithValue(followUpGateway),
      ],
      child: const App(),
    ),
  );
}
