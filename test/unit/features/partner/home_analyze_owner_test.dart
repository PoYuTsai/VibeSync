// 首頁「分析聊天」草稿的帳號核對（主審第 1 輪 P1-1）。
//
// - 現在登入的是誰：登入狀態的值去掉空白；Supabase 的目前使用者已經換人、登入狀態
//   還沒跟上時，當作不知道是誰（這段期間什麼都不寫）。
// - 草稿的帳號要跟現在登入的一樣，兩邊都要知道是誰。
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:vibesync/core/services/supabase_service.dart';
import 'package:vibesync/features/partner/domain/entities/partner.dart';
import 'package:vibesync/features/partner/presentation/providers/home_analyze_flow.dart';

User _user(String id) => User(
      id: id,
      appMetadata: const {},
      userMetadata: const {},
      aud: 'authenticated',
      createdAt: '2026-12-21T00:00:00Z',
    );

void main() {
  tearDown(SupabaseService.debugResetForTesting);

  group('homeAnalyzeCurrentOwner', () {
    test('登入狀態的值去掉空白；空的、還在載入都是不知道', () {
      expect(homeAnalyzeCurrentOwner(const AsyncData('u-a')), 'u-a');
      expect(homeAnalyzeCurrentOwner(const AsyncData('  u-a ')), 'u-a');
      expect(homeAnalyzeCurrentOwner(const AsyncData('  ')), isNull);
      expect(homeAnalyzeCurrentOwner(const AsyncData<String?>(null)), isNull);
      expect(homeAnalyzeCurrentOwner(const AsyncLoading<String?>()), isNull);
    });

    test('Supabase 跟登入狀態是同一個人：照用', () {
      SupabaseService.debugCurrentUserOverride = () => _user('u-a');
      expect(homeAnalyzeCurrentOwner(const AsyncData('u-a')), 'u-a');
    });

    test('Supabase 已經換人、登入狀態還沒跟上：當作不知道是誰', () {
      SupabaseService.debugCurrentUserOverride = () => _user('u-b');
      expect(homeAnalyzeCurrentOwner(const AsyncData('u-a')), isNull);
      // 重新整理時還留著上一個值，一樣擋下。
      expect(
        homeAnalyzeCurrentOwner(
          const AsyncLoading<String?>()
              .copyWithPrevious(const AsyncData('u-a')),
        ),
        isNull,
      );
    });
  });

  group('homeDraftOwnedBy', () {
    test('草稿的帳號跟現在登入的一樣才算；兩邊都要知道是誰', () {
      final draft = HomeAnalyzeDraft(name: '小晴');
      expect(homeDraftOwnedBy(draft, null), isFalse);
      expect(homeDraftOwnedBy(draft, 'u-a'), isFalse);

      draft.ownerUserId = 'u-a';
      expect(homeDraftOwnedBy(draft, 'u-a'), isTrue);
      expect(homeDraftOwnedBy(draft, 'u-b'), isFalse);
      expect(homeDraftOwnedBy(draft, null), isFalse);
    });

    test('選既有對象：草稿的帳號就是那張卡的主人', () {
      final draft = HomeAnalyzeDraft.existing(
        Partner(
          id: 'p1',
          name: '小晴',
          createdAt: DateTime(2026, 12, 1),
          updatedAt: DateTime(2026, 12, 1),
          ownerUserId: ' u-a ',
        ),
      );
      expect(draft.ownerUserId, 'u-a');
      expect(homeDraftOwnedBy(draft, 'u-a'), isTrue);
    });
  });
}
