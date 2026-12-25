// 首局引導的請求跟登入權杖換新：用真的 supabase／gotrue，只把最底層的 HTTP 換成假的，看實際送出去的 Authorization。
//
// 權杖該換新時，請求等換新的結果：換好了帶新的送，換不到就不送。看的不是手機時鐘算出來的「過期」：假伺服器只認自己
// 的時鐘（[_Backend.deviceAhead] 是手機快多少）。#277 合併後補的修正；場景照 #277 主審第 2 輪點名的：已過期、
// 剩 30–40 秒、換成功、換被拒，再加上手機時間不準。
import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_guide_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_guide_repository.dart';
import 'package:vibesync/features/practice_chat/domain/practice_guide_policy.dart';

import '../../../../../helpers/fake_practice_guide.dart';

const _user = 'user-a';

enum _Refresh {
  /// 發新的權杖。
  ok,

  /// 更新權杖失效了：SDK 會把人登出。
  rejected,

  /// 連不上：SDK 重試幾次後放棄，人還登入著。
  down,
}

/// 假的 Supabase：換權杖（`/auth/v1/token`）和 `practice-chat` 函式，只看自己的時鐘。
class _Backend {
  /// 手機時鐘比這裡快幾秒。
  int deviceAhead = 0;

  _Refresh refresh = _Refresh.ok;

  /// 有的話，換權杖的回應卡到它完成。
  Completer<void>? holdRefresh;

  /// 這個登入被作廢了：權杖還沒過期也被拒絕。
  bool revoked = false;

  /// 收到幾次換權杖。
  int refreshes = 0;

  /// 函式收到的請求，照順序：`動作 權杖:狀態碼`，權杖是發的第幾個（一開始那個是 T0）。
  final List<String> calls = [];

  int _issued = 0;
  String _setupStep = 'setup';

  int get _now => DateTime.now().millisecondsSinceEpoch ~/ 1000 - deviceAhead;

  /// 名叫 [tag]、照這裡的時鐘再 [validFor] 秒過期的登入狀態。
  String session(String tag, {required int validFor}) {
    String part(Object value) =>
        base64Url.encode(utf8.encode(jsonEncode(value))).replaceAll('=', '');
    final claims = {'exp': _now + validFor, 'sub': _user, 'tag': tag};
    return jsonEncode({
      'access_token': '${part({'alg': 'HS256'})}.${part(claims)}.sig',
      'token_type': 'bearer',
      'expires_in': validFor,
      'refresh_token': 'refresh-$tag',
      'user': {
        'id': _user,
        'aud': 'authenticated',
        'created_at': '2026-01-01T00:00:00Z',
        'app_metadata': <String, dynamic>{},
        'user_metadata': <String, dynamic>{},
      },
    });
  }

  Future<http.Response> handle(http.Request request) async {
    const json = {'content-type': 'application/json'};
    if (request.url.path.endsWith('/token')) {
      refreshes++;
      await holdRefresh?.future;
      switch (refresh) {
        case _Refresh.ok:
          return http.Response(
            session('T${++_issued}', validFor: 3600),
            200,
            headers: json,
          );
        case _Refresh.rejected:
          return http.Response(
            jsonEncode({
              'code': 400,
              'error_code': 'refresh_token_not_found',
              'msg': 'Invalid Refresh Token: Refresh Token Not Found',
            }),
            400,
            headers: json,
          );
        case _Refresh.down:
          throw http.ClientException('Connection reset by peer');
      }
    }
    if (request.url.path.endsWith('/practice-chat')) {
      final body = jsonDecode(request.body) as Map<String, dynamic>;
      final claims = _claims(request.headers['Authorization'] ?? '');
      final accepted =
          !revoked && claims != null && (claims['exp'] as int) > _now;
      final action = [body['action'], if (body['step'] != null) body['step']];
      calls.add(
        '${action.join(' ')} ${claims?['tag']}:${accepted ? 200 : 401}',
      );
      if (!accepted) {
        return http.Response(
          jsonEncode({'error': 'unauthorized'}),
          401,
          headers: json,
        );
      }
      if (body['action'] == 'advance') _setupStep = body['step'] as String;
      return http.Response(
        jsonEncode({
          'guideVersion': kPracticeGuideVersion,
          'revision': 1,
          'cohort': 'new',
          'setupStep': _setupStep,
          'hasSuccessfulChat': false,
          'hasUsedHint': false,
          'avatarSeen': false,
          'temperatureSeen': false,
          'hintSeen': false,
        }),
        200,
        headers: json,
      );
    }
    return http.Response('', 404);
  }

  static Map<String, dynamic>? _claims(String authorization) {
    final parts = authorization.replaceFirst('Bearer ', '').split('.');
    if (parts.length != 3) return null;
    return jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(
      parts[1],
    )))) as Map<String, dynamic>;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late _Backend backend;
  late GoTrueClient auth;
  late FakePracticeDataGate gate;
  late ProviderContainer container;
  StreamSubscription<AuthState>? loginEvents;

  setUpAll(() async {
    SharedPreferences.setMockInitialValues({});
    await Supabase.initialize(
      url: 'http://localhost',
      anonKey: 'anon',
      authOptions: const FlutterAuthClientOptions(
        authFlowType: AuthFlowType.implicit,
        detectSessionInUri: false,
      ),
      httpClient: MockClient((request) => backend.handle(request)),
    );
    auth = Supabase.instance.client.auth;
    // SDK 的定時檢查先停掉：什麼時候換由每一題自己決定（[signIn] 的 sdkRenewing、冷啟動的 recoverSession，或請求
    // 自己去換）。
    auth.stopAutoRefresh();
  });

  setUp(() {
    backend = _Backend();
    gate = FakePracticeDataGate(owner: _user);
    // 登入狀態、送出方式、引導的 repository 都用正式的；只有資料關卡和手機上的存放處是假的。
    container = ProviderContainer(overrides: [
      practiceDataGateProvider.overrideWithValue(gate),
      practiceGuideStoreProvider
          .overrideWithValue(InMemoryPracticeGuideStore()),
    ]);
  });

  tearDown(() async {
    await loginEvents?.cancel();
    loginEvents = null;
    auth.stopAutoRefresh();
    container.dispose();
    await gate.close();
    // 還卡著的換權杖放掉、等 SDK 那一次結束：不留到下一題。
    final hold = backend.holdRefresh;
    if (hold != null && !hold.isCompleted) hold.complete();
    await pumpEventQueue();
  });

  /// 手機上留著一份再 [validFor] 秒過期（照伺服器的時鐘）的登入狀態，權杖是 T0。[sdkRenewing]＝SDK 自己的定時檢查
  /// 也開著（正式 App 一直開著）：權杖剩不到 40 秒它就會自己開始換。
  Future<void> signIn({
    required int validFor,
    bool sdkRenewing = false,
  }) async {
    await auth.setInitialSession(backend.session('T0', validFor: validFor));
    if (sdkRenewing) {
      auth.startAutoRefresh();
      await pumpEventQueue();
    }
  }

  /// 打開 App：開始聽引導進度（建立的當下就問一次），之後登入狀態一變就補問，跟 `App._askGuideProgress` 一樣。
  PracticeGuideNotifier openApp() {
    container.listen(practiceGuideProvider, (_, __) {});
    loginEvents = auth.onAuthStateChange.listen((_) {
      if (auth.currentSession == null) return;
      container.read(practiceGuideProvider.notifier).askIfUnanswered();
    });
    return container.read(practiceGuideProvider.notifier);
  }

  /// 等正在路上的問完（問到、沒問到、沒送出去都算），連它引起的補問、補送一起。
  Future<void> settled(PracticeGuideNotifier guide) async {
    for (var quiet = 0; quiet < 2;) {
      await pumpEventQueue();
      final asking = guide.asking;
      if (asking == null) {
        quiet++;
      } else {
        quiet = 0;
        await asking;
      }
    }
  }

  test('權杖還久：不換，當下就帶手上的送', () async {
    await signIn(validFor: 3600, sdkRenewing: true);
    final guide = openApp();
    await settled(guide);
    expect(backend.calls, ['sync T0:200']);
    expect(backend.refreshes, 0);
    expect(guide.account, isA<PracticeGuideAccountReady>());
  });

  test('已經過期、SDK 正在換、換得到：等它換好，只送一個請求，帶新的權杖', () async {
    backend.holdRefresh = Completer<void>();
    await signIn(validFor: -100, sdkRenewing: true);
    expect(backend.refreshes, 1, reason: 'SDK 自己開始換了');

    final guide = openApp();
    await pumpEventQueue();
    expect(backend.calls, isEmpty, reason: '還在換：不拿舊的送');

    backend.holdRefresh!.complete();
    await settled(guide);
    expect(backend.calls, ['sync T1:200']);
    expect(backend.refreshes, 1, reason: '共用 SDK 那一次，不多換');
    expect(guide.account, isA<PracticeGuideAccountReady>());
  });

  // 冷啟動：supabase_flutter 先把手機上存的登入狀態放上去（setInitialSession），再叫 recoverSession，過期的由它去換；
  // App 的第一次問可能在它之前、也可能在它之後。
  for (final appAsksFirst in [false, true]) {
    final order = appAsksFirst ? 'App 先問' : 'SDK 先開始換';
    test('冷啟動、存著的權杖已經過期（$order）：共用同一次換新，只送一個請求，帶新的權杖', () async {
      backend.holdRefresh = Completer<void>();
      final stored = backend.session('T0', validFor: -100);
      await auth.setInitialSession(stored);

      final PracticeGuideNotifier guide;
      final Future<AuthResponse> recovering;
      if (appAsksFirst) {
        guide = openApp();
        await pumpEventQueue();
        recovering = auth.recoverSession(stored);
      } else {
        recovering = auth.recoverSession(stored);
        await pumpEventQueue();
        guide = openApp();
      }
      await pumpEventQueue();
      expect(backend.refreshes, 1);
      expect(backend.calls, isEmpty, reason: '還在換：不拿舊的送');

      backend.holdRefresh!.complete();
      await recovering;
      await settled(guide);
      expect(backend.calls, ['sync T1:200']);
      expect(backend.refreshes, 1, reason: '兩邊共用同一次，不多換');
      expect(guide.account, isA<PracticeGuideAccountReady>());
    });
  }

  test('已經過期、換被拒絕（被登出）：一個都不送', () async {
    backend
      ..refresh = _Refresh.rejected
      ..revoked = true
      ..holdRefresh = Completer<void>();
    await signIn(validFor: -100, sdkRenewing: true);
    final guide = openApp();
    await pumpEventQueue();

    backend.holdRefresh!.complete();
    await settled(guide);
    expect(auth.currentSession, isNull, reason: 'SDK 把人登出了');
    expect(backend.calls, isEmpty);
  });

  // #277 主審第 2 輪剩下的那個邊界：SDK 剩不到 40 秒就開始換，它自己的「過期」卻要剩不到 30 秒才算。
  test('剩 30–40 秒、SDK 已經在換、換得到：等它換好才送，不拿舊的送', () async {
    backend.holdRefresh = Completer<void>();
    await signIn(validFor: 35, sdkRenewing: true);
    expect(backend.refreshes, 1, reason: 'SDK 自己開始換了');
    expect(auth.currentSession!.isExpired, isFalse, reason: 'SDK 還不算它過期');

    final guide = openApp();
    await pumpEventQueue();
    expect(backend.calls, isEmpty);

    backend.holdRefresh!.complete();
    await settled(guide);
    expect(backend.calls, ['sync T1:200']);
    expect(backend.refreshes, 1);
  });

  test('剩 30–40 秒、SDK 已經在換、換被拒絕（被登出）：一個都不送', () async {
    backend
      ..refresh = _Refresh.rejected
      ..revoked = true
      ..holdRefresh = Completer<void>();
    await signIn(validFor: 35, sdkRenewing: true);
    final guide = openApp();
    await pumpEventQueue();

    backend.holdRefresh!.complete();
    await settled(guide);
    expect(auth.currentSession, isNull);
    expect(backend.calls, isEmpty);
  });

  test('剩 40–60 秒、SDK 還沒開始換：請求自己先換，帶新的送；超過 60 秒就不換', () async {
    await signIn(validFor: 50, sdkRenewing: true);
    expect(backend.refreshes, 0, reason: 'SDK 要剩不到 40 秒才換');
    final guide = openApp();
    await settled(guide);
    expect(backend.calls, ['sync T1:200']);
    expect(backend.refreshes, 1);

    await auth.setInitialSession(backend.session('T0', validFor: 70));
    guide.refresh();
    await settled(guide);
    expect(backend.calls, ['sync T1:200', 'sync T0:200']);
    expect(backend.refreshes, 1);
  });

  // #277 合併的版本用手機時鐘算出來的「過期」決定送不送：這種手機一個引導請求都送不出去。
  test('手機快兩小時（剛換到的權杖在手機上也算過期）：照樣問得到、點卡拿得到進度、補送得出去', () async {
    backend.deviceAhead = 7200;
    await signIn(validFor: 3000);
    expect(auth.currentSession!.isExpired, isTrue, reason: '手機覺得過期了');

    final guide = openApp();
    await settled(guide);
    expect(backend.calls, ['sync T1:200'], reason: '先換過再送，伺服器照自己的時鐘收下');
    expect(auth.currentSession!.isExpired, isTrue, reason: '換了還是覺得過期');
    expect(guide.account, isA<PracticeGuideAccountReady>());

    expect(
      await guide.prepareNewConversation(),
      isA<PracticeGuideAccountReady>(),
    );
    await settled(guide);
    guide.advanceSetup(PracticeGuideSetupStep.start);
    await settled(guide);
    await pumpEventQueue();
    // 每一個都是先換過再送，伺服器都收：沒有一個帶一開始那個 T0。
    expect(
      backend.calls.map((call) => call.split(' T').first),
      ['sync', 'sync', 'advance start'],
    );
    expect(backend.calls.every((call) => call.endsWith(':200')), isTrue);
    expect(backend.calls.any((call) => call.contains(' T0:')), isFalse);
  });

  // gotrue 連不上會自己重試十幾秒，這裡最多等 10 秒：用假的時間跑，不用真的等。
  testWidgets('已經過期、SDK 在換但連不上（人還登入著）：不送；之後換到了，登入事件補問一次', (tester) async {
    backend.refresh = _Refresh.down;
    await signIn(validFor: -100);
    auth.startAutoRefresh();
    await tester.pump(const Duration(milliseconds: 1));
    expect(backend.refreshes, 1, reason: 'SDK 自己開始換了');

    final guide = openApp();
    await tester.pump(kPracticeGuideTokenRenewalWait);
    expect(guide.asking, isNull, reason: '等了 10 秒，這一次當沒送出去');
    expect(backend.calls, isEmpty);
    expect(auth.currentSession, isNotNull);

    // 網路回來了：SDK 再試的那一次換到了，登入事件叫它補問。
    backend.refresh = _Refresh.ok;
    for (var i = 0; i < 30 && auth.currentSession!.isExpired; i++) {
      await tester.pump(const Duration(seconds: 1));
    }
    expect(auth.currentSession!.isExpired, isFalse, reason: 'SDK 換到了');
    auth.stopAutoRefresh();
    // 函式請求的 JSON 在另一個 isolate 編碼、解碼，要真的等它。
    for (var i = 0; i < 300 && guide.asking != null; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 10)),
      );
      await tester.pump();
    }
    expect(backend.calls, ['sync T1:200']);
    expect(guide.account, isA<PracticeGuideAccountReady>());
  });
}
