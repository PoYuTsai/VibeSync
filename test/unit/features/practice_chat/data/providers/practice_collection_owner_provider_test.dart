// 登入狀態的串流出錯時，練習室照樣認得現在登入的帳號（2026-12-22：動態載好了又變成「連不上」，按重試也沒有送出請求）。
//
// 權杖更新連不上時，gotrue 會把錯誤送進登入狀態的串流，人其實還登入著。這裡用真的 gotrue（只把 HTTP 換成假的）
// 跑整段：權杖更新失敗 → 帳號 → 「她們的動態」。
import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';

const _postKey = 'c:pb_002:2026-11-27:1';

Map<String, Object?> _feedPage() => {
      'items': [
        {
          'kind': 'post',
          'key': _postKey,
          'author': {
            'kind': 'passerby',
            'id': 'pb_002',
            'displayName': '米米',
            'handle': 'mimi_bakes03',
            'avatar': {
              'assetId': 'pb_002',
              'glyph': '米',
              'a': '#FFD27A',
              'b': '#FF9F43',
            },
            'canDm': false,
            'simulated': true,
          },
          'postedAt': '2026-11-27T04:12:00.000Z',
          'body': '排了四十分鐘的蔥油餅',
          'counts': {'likes': 41, 'replies': 6},
          'thread': {'status': 'ready', 'preview': [], 'myBranchCount': 0},
        },
      ],
      'nextCursor': null,
      'trending': [],
      'features': {'circle': true, 'replies': false, 'dmQuote': false},
      'serverNow': '2026-11-27T05:00:00.000Z',
    };

Map<String, Object?> _user(String id) => {
      'id': id,
      'aud': 'authenticated',
      'app_metadata': <String, dynamic>{},
      'user_metadata': <String, dynamic>{},
      'created_at': '2026-10-30T08:00:00.000Z',
    };

/// 一份還有 [validFor] 才過期的登入狀態（過期時間看權杖裡的 `exp`）。
String _sessionJson({required Duration validFor, String userId = 'user-1'}) {
  final exp = DateTime.now().add(validFor).millisecondsSinceEpoch ~/ 1000;
  String part(Object value) =>
      base64Url.encode(utf8.encode(jsonEncode(value))).replaceAll('=', '');
  return jsonEncode({
    'access_token': '${part({'alg': 'HS256', 'typ': 'JWT'})}.${part({
          'exp': exp,
          'sub': userId
        })}.sig',
    'expires_in': validFor.inSeconds,
    'refresh_token': 'refresh',
    'token_type': 'bearer',
    'user': _user(userId),
  });
}

AuthState _signedInAs(String id) => AuthState(
      AuthChangeEvent.signedIn,
      Session(
        accessToken: 'token-$id',
        tokenType: 'bearer',
        user: User.fromJson(_user(id))!,
      ),
    );

/// 真的 gotrue；連不連得上由 [online] 決定。
class _Auth {
  _Auth() {
    client = GoTrueClient(
      url: 'https://example.supabase.co/auth/v1',
      headers: const {},
      autoRefreshToken: false,
      flowType: AuthFlowType.implicit,
      httpClient: MockClient((request) async {
        if (!online) throw http.ClientException('Connection reset by peer');
        return http.Response(
          _sessionJson(validFor: const Duration(hours: 1)),
          200,
          headers: {'content-type': 'application/json'},
        );
      }),
    );
  }

  late final GoTrueClient client;
  bool online = false;

  /// 同正式的 [practiceCollectionOwnerProvider]，只換掉登入狀態的來源。
  Stream<String?> ownerChanges(Ref ref) => practiceOwnerChanges(
        currentUserId: () => client.currentUser?.id,
        authStateChanges: () => client.onAuthStateChange,
        recoveries: ref.read(practiceAuthRecoveriesProvider.notifier),
      );

  /// 更新權杖，連不上就一直試到 gotrue 自己放棄（約 10 秒內）。
  Future<Object?> refreshToken(WidgetTester tester) async {
    Object? error;
    unawaited(
      client.refreshSession().then<void>((_) {}, onError: (Object e) {
        error = e;
      }),
    );
    for (var i = 0; i < 30; i++) {
      await tester.pump(const Duration(seconds: 1));
    }
    return error;
  }
}

void main() {
  group('權杖更新連不上（真的 gotrue）', () {
    late _Auth auth;
    late List<Map<String, dynamic>> feedCalls;
    late bool feedOnline;
    late ProviderContainer container;

    AsyncValue<CircleFeedState> feed() =>
        container.read(practiceCircleFeedProvider(kCircleHomeFeedQuery));

    Future<void> openFeed(WidgetTester tester) async {
      container.listen(
        practiceCircleFeedProvider(kCircleHomeFeedQuery),
        (_, __) {},
      );
      await tester.pump();
      await tester.pump();
    }

    setUp(() async {
      auth = _Auth();
      await auth.client.setInitialSession(
        _sessionJson(validFor: const Duration(seconds: 20)),
      );
      feedCalls = [];
      feedOnline = true;
      container = ProviderContainer(overrides: [
        practiceCollectionOwnerProvider.overrideWith(auth.ownerChanges),
        practiceChatApiServiceProvider.overrideWithValue(
          PracticeChatApiService(
            invoker: (_, {required body}) async {
              // 第一頁太慢或失敗時另外純讀的那一次（#262）不算在內。
              if (body['mode'] == 'practice_circle_feed') feedCalls.add(body);
              if (!feedOnline) throw http.ClientException('no network');
              return PracticeInvokeResponse(status: 200, data: _feedPage());
            },
          ),
        ),
        practiceCircleFeedSnapshotStoreProvider.overrideWithValue(
          InMemoryPracticeCircleFeedSnapshotStore(),
        ),
      ]);
    });

    tearDown(() {
      container.dispose();
      auth.client.dispose();
    });

    testWidgets('動態載好之後才失敗：內容照樣留著，下拉重整照樣送出請求', (tester) async {
      await openFeed(tester);
      expect(feed().value!.items.single.key, _postKey);

      expect(
          await auth.refreshToken(tester), isA<AuthRetryableFetchException>());
      expect(auth.client.currentUser?.id, 'user-1', reason: '人還登入著');

      expect(container.read(practiceCollectionOwnerProvider).hasError, isFalse);
      expect(feed().hasError, isFalse);
      expect(feed().value!.items.single.key, _postKey);
      expect(feedCalls, hasLength(1), reason: '帳號沒變，不重讀');

      await container
          .read(practiceCircleFeedProvider(kCircleHomeFeedQuery).notifier)
          .refresh();
      expect(feedCalls, hasLength(2));
      expect(feed().hasError, isFalse);
    });

    testWidgets('還沒打開動態就失敗了（例如剛開 App）：打開照樣讀得到', (tester) async {
      expect(
          await auth.refreshToken(tester), isA<AuthRetryableFetchException>());

      await openFeed(tester);
      expect(feed().hasError, isFalse);
      expect(feed().value!.items.single.key, _postKey);
      expect(feedCalls, hasLength(1));
    });

    testWidgets('之後權杖更新成功（同一個帳號）：不重讀', (tester) async {
      await openFeed(tester);
      await auth.refreshToken(tester);
      auth.online = true;
      expect(await auth.refreshToken(tester), isNull);

      expect(feed().value!.items.single.key, _postKey);
      expect(feedCalls, hasLength(1));
    });

    testWidgets('斷網時第一次打開就讀不到：權杖更新成功後自動重試一次，之後不再重讀（#261 主審第 1 輪 P2）',
        (tester) async {
      // 練習室已經在聽帳號（例如先開過圖鑑），這時斷網。
      container.listen(practiceCollectionOwnerProvider, (_, __) {});
      await tester.pump();
      feedOnline = false;
      await auth.refreshToken(tester);
      await openFeed(tester);
      // 不一定馬上變成錯誤：#262 會停 1 秒、另外純讀一次。
      await tester.pump(const Duration(seconds: 2));
      expect(feed().hasError, isTrue);
      expect(feedCalls, hasLength(1));

      auth.online = feedOnline = true;
      expect(await auth.refreshToken(tester), isNull);
      expect(feed().hasError, isFalse);
      expect(feed().value!.items.single.key, _postKey);
      expect(feedCalls, hasLength(2));

      expect(await auth.refreshToken(tester), isNull);
      expect(feedCalls, hasLength(2));
    });
  });

  group('practiceOwnerChanges', () {
    test('先給現在登入的帳號；出錯時帳號不變，之後換帳號、登出照樣收得到', () async {
      final auth = StreamController<AuthState>.broadcast();
      addTearDown(auth.close);
      final seen = <Object?>[];
      final subscription = practiceOwnerChanges(
        currentUserId: () => 'user-1',
        authStateChanges: () => auth.stream,
        recoveries: StateController(0),
      ).listen(seen.add, onError: (Object e) => seen.add('error: $e'));
      addTearDown(subscription.cancel);
      await pumpEventQueue();
      expect(seen, ['user-1']);

      auth.addError(AuthRetryableFetchException());
      await pumpEventQueue();
      expect(seen, ['user-1']);

      auth.add(_signedInAs('user-2'));
      await pumpEventQueue();
      auth.addError(AuthRetryableFetchException());
      auth.add(const AuthState(AuthChangeEvent.signedOut, null));
      await pumpEventQueue();
      expect(seen, ['user-1', 'user-2', null]);
    });

    test('出錯之後同一個帳號恢復，算一次；沒出過錯、換了帳號、登出都不算', () async {
      final auth = StreamController<AuthState>.broadcast();
      addTearDown(auth.close);
      final recoveries = StateController(0);
      final subscription = practiceOwnerChanges(
        currentUserId: () => 'user-1',
        authStateChanges: () => auth.stream,
        recoveries: recoveries,
      ).listen((_) {});
      addTearDown(subscription.cancel);
      await pumpEventQueue();

      Future<int> after(List<AuthState?> events) async {
        for (final event in events) {
          event == null
              ? auth.addError(AuthRetryableFetchException())
              : auth.add(event);
        }
        await pumpEventQueue();
        return recoveries.state;
      }

      const signedOut = AuthState(AuthChangeEvent.signedOut, null);
      expect(await after([_signedInAs('user-1')]), 0, reason: '沒出過錯');
      expect(await after([null, null]), 0, reason: '還沒恢復');
      expect(await after([_signedInAs('user-1')]), 1);
      expect(await after([_signedInAs('user-1')]), 1, reason: '只算一次');
      expect(await after([null, _signedInAs('user-2')]), 1, reason: '換了帳號');
      expect(await after([_signedInAs('user-2')]), 1, reason: '換帳號時就結束了');
      expect(await after([null, signedOut]), 1, reason: '登出');
      expect(await after([null, signedOut]), 1, reason: '沒有人登入');
    });

    test('空白的 id 當成沒有登入', () async {
      final auth = StreamController<AuthState>.broadcast();
      addTearDown(auth.close);
      final seen = <String?>[];
      final subscription = practiceOwnerChanges(
        currentUserId: () => ' ',
        authStateChanges: () => auth.stream,
        recoveries: StateController(0),
      ).listen(seen.add);
      addTearDown(subscription.cancel);
      await pumpEventQueue();
      auth.add(_signedInAs(''));
      await pumpEventQueue();
      expect(seen, [null, null]);
    });
  });
}
