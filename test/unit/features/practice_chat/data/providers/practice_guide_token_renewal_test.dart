// 首局引導的請求跟登入權杖：用真的 supabase／gotrue，只把最底層的 HTTP 換成假的，看實際送出去的 Authorization。
//
// 引導不碰登入狀態：不自己換權杖，也不照手機時鐘決定送不送（#278 主審第 1 輪）。帶當下的權杖送，被伺服器拒絕就照
// 沒問到；換權杖是 SDK 自己的事，換好了登入事件會叫 `App` 補問。假伺服器只認自己的時鐘（[_Backend.deviceAhead]
// 是手機快多少）。場景照 #277 主審第 2 輪點名的：已過期、剩 30–40 秒、換成功、換被拒，再加上手機時間不準。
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

  PracticeGuideNotifier guide() =>
      container.read(practiceGuideProvider.notifier);

  /// 打開 App，跟 `App._askGuideProgress` 一樣：有登入、SDK 不算權杖過期才提早問（建立的當下就問一次），之後登入狀態
  /// 一變就再看一次。
  void openApp() {
    void ask() {
      final session = auth.currentSession;
      if (session == null || session.isExpired) return;
      container.listen(practiceGuideProvider, (_, __) {});
      guide().askIfUnanswered();
    }

    loginEvents = auth.onAuthStateChange.listen((_) => ask());
    ask();
  }

  /// 進練習室：聊天控制器建立時讀引導進度（這時才第一次建立的話，建立的當下就問），再在背景更新一次。
  PracticeGuideNotifier enterPracticeRoom() {
    container.listen(practiceGuideProvider, (_, __) {});
    return guide()..refresh();
  }

  /// 等正在路上的問完（問到、沒問到、沒送出去都算），連它引起的補問、補送一起。
  Future<void> settled() async {
    for (var quiet = 0; quiet < 2;) {
      await pumpEventQueue();
      final asking =
          container.exists(practiceGuideProvider) ? guide().asking : null;
      if (asking == null) {
        quiet++;
      } else {
        quiet = 0;
        await asking;
      }
    }
  }

  test('權杖還久：當下就帶手上的送，不碰換權杖', () async {
    await signIn(validFor: 3600, sdkRenewing: true);
    openApp();
    await settled();
    expect(backend.calls, ['sync T0:200']);
    expect(backend.refreshes, 0);
    expect(guide().account, isA<PracticeGuideAccountReady>());
  });

  test('已經過期、SDK 正在換、換得到：App 等登入事件才問，只送一個請求，帶新的權杖', () async {
    backend.holdRefresh = Completer<void>();
    await signIn(validFor: -100, sdkRenewing: true);
    expect(backend.refreshes, 1, reason: 'SDK 自己開始換了');

    openApp();
    await pumpEventQueue();
    expect(backend.calls, isEmpty);

    backend.holdRefresh!.complete();
    await settled();
    expect(backend.calls, ['sync T1:200']);
    expect(backend.refreshes, 1, reason: '引導沒有自己去換');
    expect(guide().account, isA<PracticeGuideAccountReady>());
  });

  // 冷啟動：supabase_flutter 先把手機上存的登入狀態放上去（setInitialSession），再叫 recoverSession，過期的由它去換。
  test('冷啟動、存著的權杖已經過期：SDK 還原時換好才問，只送一個請求，帶新的權杖', () async {
    backend.holdRefresh = Completer<void>();
    final stored = backend.session('T0', validFor: -100);
    await auth.setInitialSession(stored);
    openApp();
    final recovering = auth.recoverSession(stored);
    await pumpEventQueue();
    expect(backend.refreshes, 1);
    expect(backend.calls, isEmpty);

    backend.holdRefresh!.complete();
    await recovering;
    await settled();
    expect(backend.calls, ['sync T1:200']);
    expect(backend.refreshes, 1);
  });

  test('已經過期、換被拒絕（被登出）：App 一個都不問', () async {
    backend
      ..refresh = _Refresh.rejected
      ..revoked = true
      ..holdRefresh = Completer<void>();
    await signIn(validFor: -100, sdkRenewing: true);
    openApp();
    await pumpEventQueue();

    backend.holdRefresh!.complete();
    await settled();
    expect(auth.currentSession, isNull, reason: 'SDK 把人登出了');
    expect(backend.calls, isEmpty);
  });

  test('已經過期、SDK 在換但連不上（人還登入著）：先不問；SDK 換到了，登入事件補問一次', () async {
    backend.refresh = _Refresh.down;
    await signIn(validFor: -100, sdkRenewing: true);
    expect(backend.refreshes, greaterThanOrEqualTo(1));
    openApp();
    await pumpEventQueue();
    expect(backend.calls, isEmpty);

    // 網路回來了：SDK 自己重試的那一次換到了。
    backend.refresh = _Refresh.ok;
    for (var i = 0; i < 300 && auth.currentSession!.isExpired; i++) {
      await Future<void>.delayed(const Duration(milliseconds: 10));
    }
    expect(auth.currentSession!.isExpired, isFalse, reason: 'SDK 換到了');
    await settled();
    expect(backend.calls, ['sync T1:200']);
  });

  // 接受的殘餘風險（#276、#277 第 1 輪 P2-1）：權杖過期、SDK 還在換的那一下進練習室，這一次帶的是舊權杖；換好的
  // 登入事件到的時候它還在路上，補問併進它。之後點卡會重問。
  test('已經過期、SDK 正在換時進練習室：這一次帶舊權杖被拒絕；點卡時重問，帶新的問到', () async {
    backend.holdRefresh = Completer<void>();
    await signIn(validFor: -100, sdkRenewing: true);
    openApp();
    final guide = enterPracticeRoom();
    await pumpEventQueue();
    expect(backend.calls, isEmpty, reason: '底層等 SDK 換完才送');

    backend.holdRefresh!.complete();
    await settled();
    expect(backend.calls, ['sync T0:401']);
    expect(backend.refreshes, 1);

    // 這個帳號沒問到過：點卡不等，照沒有引導開，同時在背景重問；第一則送出前問到了會補成第一局。
    await guide.prepareNewConversation();
    await settled();
    expect(backend.calls, ['sync T0:401', 'sync T1:200']);
    expect(guide.account, isA<PracticeGuideAccountReady>());
  });

  // 同一類殘餘風險：換被拒絕、人被登出之後，已經在路上的那一個還是會送出去，伺服器拒絕。
  test('已經過期、SDK 正在換、換被拒絕時進練習室：最多送出一個被伺服器拒絕的請求', () async {
    backend
      ..refresh = _Refresh.rejected
      ..revoked = true
      ..holdRefresh = Completer<void>();
    await signIn(validFor: -100, sdkRenewing: true);
    openApp();
    enterPracticeRoom();
    await pumpEventQueue();
    expect(backend.calls, isEmpty);

    backend.holdRefresh!.complete();
    await settled();
    await pumpEventQueue();
    expect(auth.currentSession, isNull);
    expect(backend.calls, ['sync T0:401']);
  });

  // SDK 剩不到 40 秒就開始換，它自己的「過期」要剩不到 30 秒才算：這段時間引導照樣帶手上的送，不等、不擋。
  test('剩 30–40 秒、SDK 已經在換：帶手上還有效的權杖送，不等它', () async {
    backend.holdRefresh = Completer<void>();
    await signIn(validFor: 35, sdkRenewing: true);
    expect(backend.refreshes, 1, reason: 'SDK 自己開始換了');

    openApp();
    await settled();
    expect(backend.calls, ['sync T0:200']);

    backend.holdRefresh!.complete();
    await settled();
    expect(backend.calls, ['sync T0:200'], reason: '問到了，換好也不多問');
    expect(backend.refreshes, 1);
  });

  // 接受的殘餘風險（#276、#277）：登入剛失效時可能多送一個請求，伺服器會拒絕；沒有資料或額度的影響。
  test('剩 30–40 秒、SDK 已經在換、換被拒絕：最多送出一個被伺服器拒絕的請求，之後不再問', () async {
    backend
      ..refresh = _Refresh.rejected
      ..revoked = true
      ..holdRefresh = Completer<void>();
    await signIn(validFor: 35, sdkRenewing: true);
    openApp();
    await settled();
    expect(backend.calls, ['sync T0:401']);

    backend.holdRefresh!.complete();
    await settled();
    expect(auth.currentSession, isNull);
    expect(backend.calls, ['sync T0:401']);
  });

  test('剩 40–60 秒：照樣帶手上的送，引導不提早換權杖', () async {
    await signIn(validFor: 50, sdkRenewing: true);
    openApp();
    await settled();
    expect(backend.calls, ['sync T0:200']);
    expect(backend.refreshes, 0);
  });

  // #277 合併的版本用手機時鐘算出來的「過期」擋引導請求：這種手機一個都送不出去。現在 App 一打開的那次還是先不問
  //（它只決定要不要提早問），進練習室、點卡、補送都照送，伺服器照自己的時鐘收下。
  test('手機快兩小時（剛換到的權杖在手機上也算過期）：進練習室問得到、點卡拿得到進度、補送得出去', () async {
    backend.deviceAhead = 7200;
    await signIn(validFor: 3000);
    expect(auth.currentSession!.isExpired, isTrue, reason: '手機覺得過期了');

    openApp();
    await settled();
    expect(backend.calls, isEmpty, reason: 'App 一打開的那次先不問');

    final guide = enterPracticeRoom();
    await settled();
    expect(backend.calls, hasLength(1));
    expect(guide.account, isA<PracticeGuideAccountReady>());
    expect(auth.currentSession!.isExpired, isTrue, reason: 'SDK 換過了還是覺得過期');

    expect(
      await guide.prepareNewConversation(),
      isA<PracticeGuideAccountReady>(),
    );
    await settled();
    guide.advanceSetup(PracticeGuideSetupStep.start);
    await settled();
    await pumpEventQueue();
    expect(
      backend.calls.map((call) => call.split(' T').first),
      ['sync', 'sync', 'advance start'],
    );
    expect(backend.calls.every((call) => call.endsWith(':200')), isTrue);
  });
}
