import 'package:flutter_test/flutter_test.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:vibesync/core/services/keyboard_token_bridge.dart';

class _MemoryKeyboardStore implements KeyboardCredentialStore {
  final values = <String, String>{};
  final operations = <String>[];

  @override
  Future<String?> read(String key) async {
    operations.add('read:$key');
    return values[key];
  }

  @override
  Future<void> delete(String key) async {
    operations.add('delete:$key');
    values.remove(key);
  }

  @override
  Future<void> deleteAll() async {
    operations.add('deleteAll');
    values.clear();
  }

  @override
  Future<void> write(String key, String value) async {
    operations.add('write:$key');
    values[key] = value;
  }
}

void main() {
  test('sync publishes owner and expiry before access token', () async {
    final store = _MemoryKeyboardStore();
    final bridge = KeyboardTokenBridge(store: store);

    await bridge.sync(
      const KeyboardSessionPayload(
        accessToken: 'token',
        userId: 'owner-1',
        expiresAtSeconds: 1900000000,
      ),
    );

    expect(store.values[KeyboardTokenBridge.accessTokenKey], 'token');
    expect(store.values[KeyboardTokenBridge.userIdKey], 'owner-1');
    expect(store.operations, [
      'write:${KeyboardTokenBridge.userIdKey}',
      'write:${KeyboardTokenBridge.expiresAtKey}',
      'write:${KeyboardTokenBridge.accessTokenKey}',
    ]);
  });

  test('ordinary clear preserves pending replay metadata', () async {
    final store = _MemoryKeyboardStore()
      ..values[KeyboardTokenBridge.accessTokenKey] = 'token'
      ..values['pending_fingerprint'] = 'opaque';
    final bridge = KeyboardTokenBridge(store: store);

    await bridge.clear();

    expect(store.operations, [
      'delete:${KeyboardTokenBridge.accessTokenKey}',
      'delete:${KeyboardTokenBridge.userIdKey}',
      'delete:${KeyboardTokenBridge.expiresAtKey}',
      'delete:${KeyboardTokenBridge.quotaExceededKey}',
    ]);
    expect(store.values, {'pending_fingerprint': 'opaque'});
  });

  test('quota signal is consumed only once', () async {
    final store = _MemoryKeyboardStore()
      ..values[KeyboardTokenBridge.quotaExceededKey] = 'owner-1';
    final bridge = KeyboardTokenBridge(store: store);

    expect(
      await bridge.consumeQuotaExceededSignalForTesting('owner-1'),
      isTrue,
    );
    expect(
      await bridge.consumeQuotaExceededSignalForTesting('owner-1'),
      isFalse,
    );
    expect(store.values, isEmpty);
  });

  test('quota signal from another account is ignored and consumed', () async {
    final store = _MemoryKeyboardStore()
      ..values[KeyboardTokenBridge.quotaExceededKey] = 'owner-1';
    final bridge = KeyboardTokenBridge(store: store);

    expect(
      await bridge.consumeQuotaExceededSignalForTesting('owner-2'),
      isFalse,
    );
    expect(store.values, isEmpty);
  });

  group('auth events', () {
    const at = '2026-10-30T08:00:00.000Z';
    Session session({
      Map<String, dynamic> appMetadata = const {'provider': 'apple'},
      int? expiresAt,
    }) =>
        Session(
          accessToken: 'token',
          tokenType: 'bearer',
          user: User(
            id: 'owner-1',
            appMetadata: appMetadata,
            userMetadata: const {},
            aud: 'authenticated',
            createdAt: at,
          ),
        )..expiresAt = expiresAt ?? 1900000000;
    _MemoryKeyboardStore withToken() => _MemoryKeyboardStore()
      ..values[KeyboardTokenBridge.accessTokenKey] = 'old-token'
      ..values[KeyboardTokenBridge.userIdKey] = 'owner-1';

    // 年齡確認頁已拿掉：帳號有沒有年齡紀錄、記成什麼，鍵盤都照常同步。
    for (final (label, metadata) in <(String, Map<String, dynamic>)>[
      ('no age record', const {'provider': 'apple'}),
      (
        'recorded as a minor by an older version',
        const {
          'age_gate': {'result': 'minor', 'policy': 1, 'at': at},
        },
      ),
    ]) {
      test('signed in, $label: token synced', () async {
        final store = withToken();
        await KeyboardTokenBridge(store: store).handleAuthState(
          AuthState(
            AuthChangeEvent.signedIn,
            session(appMetadata: metadata),
          ),
        );

        expect(store.values[KeyboardTokenBridge.accessTokenKey], 'token');
        expect(store.values[KeyboardTokenBridge.userIdKey], 'owner-1');
      });
    }

    test('signed out: cleared', () async {
      final store = withToken();
      await KeyboardTokenBridge(store: store)
          .handleAuthState(const AuthState(AuthChangeEvent.signedOut, null));

      expect(store.values[KeyboardTokenBridge.accessTokenKey], isNull);
    });

    test('startup or foreground: synced with a usable session, else cleared',
        () async {
      final signedIn = withToken();
      await KeyboardTokenBridge(store: signedIn).applyCurrentSession(session());
      expect(signedIn.values[KeyboardTokenBridge.accessTokenKey], 'token');

      for (final current in [session(expiresAt: 1000000000), null]) {
        final store = withToken();
        await KeyboardTokenBridge(store: store).applyCurrentSession(current);
        expect(store.values[KeyboardTokenBridge.accessTokenKey], isNull);
      }
    });

    test('no session or an expired one: left as it was', () async {
      final store = withToken();
      final bridge = KeyboardTokenBridge(store: store);
      await bridge.handleAuthState(
        const AuthState(AuthChangeEvent.initialSession, null),
      );
      await bridge.handleAuthState(
        AuthState(
          AuthChangeEvent.tokenRefreshed,
          session(expiresAt: 1000000000),
        ),
      );

      expect(store.operations, isEmpty);
      expect(store.values[KeyboardTokenBridge.accessTokenKey], 'old-token');
    });
  });
}
