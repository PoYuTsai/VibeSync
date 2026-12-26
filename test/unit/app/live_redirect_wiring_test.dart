// 正式路由的接線：liveAppRedirect 讀的是 SupabaseService 目前的使用者與 onboarding
// 旗標，不是測試自己組的 GoRouter。換成常數或讀錯來源，這裡會失敗。
//
// 年齡確認頁已拿掉：帳號有沒有年齡紀錄、記成什麼，都不影響導頁。
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:vibesync/app/routes.dart';
import 'package:vibesync/core/services/supabase_service.dart';
import 'package:vibesync/features/onboarding/data/onboarding_service.dart';

const _at = '2026-10-30T08:00:00.000Z';

User _user(Map<String, dynamic> appMetadata) => User(
      id: 'u1',
      appMetadata: appMetadata,
      userMetadata: const {},
      aud: 'authenticated',
      createdAt: _at,
    );

void main() {
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await OnboardingService.markCompleted();
  });

  tearDown(() async {
    SupabaseService.debugResetForTesting();
    await OnboardingService.reset();
  });

  for (final (label, metadata) in <(String, Map<String, dynamic>)>[
    ('沒有年齡紀錄', const {'provider': 'apple'}),
    (
      '舊版記成未成年',
      const {
        'age_gate': {'result': 'minor', 'policy': 1, 'at': _at},
      },
    ),
    (
      '舊版記成成年',
      const {
        'age_gate': {'result': 'adult', 'policy': 1, 'at': _at},
      },
    ),
  ]) {
    test('登入後（$label）：直接進首頁，其他頁照常', () {
      final user = _user(metadata);
      SupabaseService.debugCurrentUserOverride = () => user;

      expect(liveAppRedirect('/login'), '/');
      expect(liveAppRedirect('/'), isNull);
      expect(liveAppRedirect('/settings/keyboard'), isNull);
    });
  }

  test('沒登入：去登入頁', () {
    SupabaseService.debugCurrentUserOverride = () => null;

    expect(liveAppRedirect('/'), '/login');
  });

  test('登入了但 onboarding 還沒看完：先看 onboarding', () async {
    await OnboardingService.reset();
    final user = _user(const {});
    SupabaseService.debugCurrentUserOverride = () => user;

    expect(liveAppRedirect('/'), '/onboarding');
  });
}
