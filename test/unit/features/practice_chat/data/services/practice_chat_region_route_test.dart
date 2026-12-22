import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_region_route.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';

/// 首頁的兩種讀取指定在資料庫所在的區域執行（「她們的動態」載入優化 S3），其他請求跟指定之前一樣。
///
/// 用真的 functions_client（pubspec.lock 鎖 2.5.0）送，只把 HTTP 換成假的，驗證實際送出去的請求，以及
/// 那一區沒有答覆時這次開 App 接下來都不再指定。
void main() {
  const functionsUrl = 'https://example.supabase.co/functions/v1';
  const sydney = kPracticeChatFunctionRegion;

  late List<http.Request> sent;
  late FutureOr<http.Response> Function(http.Request request) respond;
  late FunctionsClient functions;

  http.Response json(Object? body, int status) => http.Response(
        jsonEncode(body),
        status,
        headers: {'content-type': 'application/json'},
      );

  setUp(() {
    sent = [];
    respond = (_) => json({'ok': true}, 200);
    functions = FunctionsClient(
      functionsUrl,
      const {'Authorization': 'Bearer anon'},
      httpClient: MockClient((request) async {
        sent.add(request);
        return respond(request);
      }),
    );
  });

  tearDown(() => functions.dispose());

  Future<FunctionResponse> send(
    PracticeChatRegionRoute? route, {
    Map<String, dynamic> body = const {'mode': 'practice_circle_feed'},
    Map<String, String>? headers,
    bool pinRegion = true,
  }) =>
      invokePracticeChatFunction(
        functions,
        'practice-chat',
        body: body,
        headers: headers,
        route: route,
        pinRegion: pinRegion,
      );

  /// 正式 App 的 API（`_defaultInvoker` 與 `_defaultBackupInvoker` 的做法），只是 functions client 換成上面那一個、
  /// 路由換成 [route]。
  PracticeChatApiService serviceVia(
    PracticeChatRegionRoute route, {
    String Function()? requestIdFactory,
  }) {
    PracticeChatInvoker via({required bool pinRegion}) =>
        (fn, {required body}) async {
          final res = await invokePracticeChatFunction(
            functions,
            fn,
            body: body,
            route: route,
            pinRegion: pinRegion,
          );
          return PracticeInvokeResponse(status: res.status, data: res.data);
        };
    return PracticeChatApiService(
      requestIdFactory: requestIdFactory,
      invoker: via(pinRegion: true),
      backupInvoker: via(pinRegion: false),
    );
  }

  String? modeOf(http.Request request) =>
      (jsonDecode(request.body) as Map<String, dynamic>)['mode'] as String?;

  void expectPinned(http.Request request) {
    expect(request.url.queryParameters, {'forceFunctionRegion': sydney});
    expect(request.headers['x-region'], sydney);
  }

  void expectNotPinned(http.Request request) {
    expect(request.url.hasQuery, isFalse);
    expect(request.headers.containsKey('x-region'), isFalse);
  }

  group('送出的請求', () {
    test('資料庫在雪梨，指定的就是雪梨', () {
      expect(kPracticeChatFunctionRegion, 'ap-southeast-2');
    });

    test('指定時同時帶 x-region 標頭與 forceFunctionRegion 參數，內容與權杖照舊', () async {
      final route = PracticeChatRegionRoute(region: sydney);

      final res = await send(
        route,
        body: const {'mode': 'practice_circle_feed', 'readVersion': 2},
        headers: const {'Authorization': 'Bearer user-token'},
      );

      expect(res.status, 200);
      expect(res.data, {'ok': true});
      final request = sent.single;
      // functions_client 用小寫的方法名稱（`HttpMethod.post.name`），跟這次無關。
      expect(request.method.toUpperCase(), 'POST');
      expect(request.url.path, '/functions/v1/practice-chat');
      expectPinned(request);
      expect(request.headers['Authorization'], 'Bearer user-token');
      expect(
        jsonDecode(request.body),
        {'mode': 'practice_circle_feed', 'readVersion': 2},
      );
      expect(route.region, sydney);
    });

    test('不指定（網頁版）：首頁的讀取也不帶標頭、不帶參數', () async {
      final route = PracticeChatRegionRoute(region: null);

      await send(route, body: const {'mode': 'practice_circle_feed'});

      expectNotPinned(sent.single);
      expect(jsonDecode(sent.single.body), {'mode': 'practice_circle_feed'});
    });

    test('正式的那一份：手機上一開始就指定雪梨，沒給 route 時用它', () async {
      expect(practiceChatRegionRoute.region, sydney);

      await send(null);

      expectPinned(sent.single);
      expect(practiceChatRegionRoute.region, sydney);
    });
  });

  group('只有首頁的兩種讀取指定區域，其他請求跟指定之前一樣（主審第 1 輪 P1）', () {
    test('指定的只有正式開啟與自動補查', () {
      expect(kPracticeChatRegionPinnedModes, {
        'practice_circle_feed',
        'practice_circle_feed_read',
      });
    });

    test('App 送首頁的兩種讀取時指定區域', () async {
      final route = PracticeChatRegionRoute(region: sydney);
      final api = serviceVia(route);
      respond = (_) => json({'error': 'practice_circle_failed'}, 500);

      await expectLater(
        api.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
      await expectLater(
        api.readPracticeCircleFeed(tab: CircleFeedTab.forYou),
        throwsA(isA<PracticeGenerationFailedException>()),
      );

      expect(
        sent.map(modeOf),
        ['practice_circle_feed', 'practice_circle_feed_read'],
      );
      sent.forEach(expectPinned);
      expect(route.region, sydney);
    });

    // App 送 practice-chat 的每一種 mode 都從 API 的原始碼找：之後新增的 mode 也會在這裡被檢查到。
    final source = File(
      'lib/features/practice_chat/data/services/practice_chat_api_service.dart',
    ).readAsStringSync();
    final modes = {
      for (final match in RegExp(r"'mode':\s*'([a-z_]+)'").allMatches(source))
        match.group(1)!,
    };

    test('原始碼裡找得到每一種 mode，包括會扣次的', () {
      expect(
        modes,
        containsAll([
          'chat',
          'hint',
          'debrief',
          'draw_profile',
          ...kPracticeChatRegionPinnedModes,
        ]),
      );
    });

    for (final mode in modes.difference(kPracticeChatRegionPinnedModes)) {
      test('$mode：不指定，平台出錯也不經過路由', () async {
        final route = PracticeChatRegionRoute(region: sydney);
        respond = (_) => json(
              {
                'code': 'NOT_FOUND',
                'message': 'Requested function was not found',
              },
              404,
            );

        await expectLater(
          send(route, body: {'mode': mode}),
          throwsA(isA<FunctionException>()),
        );
        expectNotPinned(sent.single);
        expect(route.region, sydney);
      });
    }

    /// 只有雪梨壞掉：指定雪梨的請求都拿到平台自己的錯誤（不是 practice-chat 回的）。
    http.Response? sydneyOnlyFailure(http.Request request, int status) =>
        request.headers.containsKey('x-region')
            ? json({'code': 'PLATFORM_ERROR', 'message': 'unhealthy'}, status)
            : null;

    const debriefOk = {
      'generationSource': 'model',
      'fallbackUsed': false,
      'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
      'card': {
        'summary': 'solid',
        'strengths': ['hook'],
        'watchouts': ['too fast'],
        'suggestedLine': 'next line',
        'vibe': 'neutral',
      },
      'costDeducted': 0,
    };
    const profile =
        PracticeProfileDto(personaId: 'slow_worker', difficulty: 'normal');
    const turns = [PracticeTurnDto(role: 'user', text: '嗨')];

    // 主審第 1 輪的模擬：拆解卡上一次的回應沒收到（在途的編號還留著），重開 App 又指定雪梨，只有雪梨壞掉，
    // 使用者按重試。
    for (final status in [400, 403, 404, 425, 429, 503]) {
      test('拆解卡：只有雪梨回 $status 時，重試照樣沿用原本的編號', () async {
        final route = PracticeChatRegionRoute(region: sydney);
        var generated = 0;
        final api = serviceVia(
          route,
          requestIdFactory: () => 'debrief-${++generated}',
        );
        var defaultAnswers = 0;
        respond = (request) =>
            sydneyOnlyFailure(request, status) ??
            (++defaultAnswers == 1
                ? http.Response('', 504) // 回應沒收到，伺服器可能已經做完
                : json(debriefOk, 200));

        await expectLater(
          api.requestDebrief(sessionId: 's', profile: profile, turns: turns),
          throwsA(isA<PracticeGenerationFailedException>()),
        );
        final debrief = await api.requestDebrief(
          sessionId: 's',
          profile: profile,
          turns: turns,
        );

        expect(debrief.idempotencyRequestId, 'debrief-1');
        expect(generated, 1);
        expect(
          sent.map((r) => jsonDecode(r.body)['requestId']),
          ['debrief-1', 'debrief-1'],
        );
        sent.forEach(expectNotPinned);
        expect(route.region, sydney, reason: '拆解卡沒有經過路由');

        // 同一個情境裡，雪梨確實是壞的：首頁的讀取碰到就退回。
        await expectLater(
          api.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou),
          throwsA(isA<PracticeGenerationFailedException>()),
        );
        expectPinned(sent.last);
        expect(route.region, isNull);
      });
    }

    test('翻牌：只有雪梨回平台的 429 時，不會當成額度用完', () async {
      final route = PracticeChatRegionRoute(region: sydney);
      final api = serviceVia(route);
      respond = (request) =>
          sydneyOnlyFailure(request, 429) ??
          json({'error': 'practice_draw_failed'}, 500);

      await expectLater(
        api.drawProfile(requestId: 'draw-1'),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
      expect(modeOf(sent.single), 'draw_profile');
      expectNotPinned(sent.single);
      expect(route.region, sydney);
    });
  });

  group('那一區沒有答覆：失敗的那一次不重送，這次開 App 接下來都不指定', () {
    final notAnswered = <String, http.Response Function()>{
      '函式起不來（503，平台的錯誤內容）': () => json(
            {
              'code': 'BOOT_ERROR',
              'message': 'Function failed to start (please check logs)',
            },
            503,
          ),
      '超過資源上限（546）': () => json(
            {'code': 'WORKER_LIMIT', 'message': 'Worker limit exceeded'},
            546,
          ),
      '閘道錯誤（502，網頁內容）': () => http.Response(
            '<html>Bad Gateway</html>',
            502,
            headers: {'content-type': 'text/html'},
          ),
      '閘道逾時（504，沒有內容）': () => http.Response('', 504),
      '那一區找不到這支函式（404，平台的錯誤內容）': () => json(
            {
              'code': 'NOT_FOUND',
              'message': 'Requested function was not found',
            },
            404,
          ),
      '函式丟出沒接住的錯誤（500，執行環境自己的內容）': () =>
          http.Response('Internal Server Error', 500),
      // 平台真的會不會這樣回不確定；不管哪個 4xx，只要不是 practice-chat 的錯誤代碼就退回。
      '平台不接受指定的區域（400，沒有 error 代碼）': () => json(
            {'code': 'BAD_REQUEST', 'message': 'Unsupported region'},
            400,
          ),
      '平台不接受指定的區域（403，沒有 error 代碼）': () =>
          json({'message': 'Forbidden'}, 403),
      '平台的流量限制（429，沒有 error 代碼）': () =>
          json({'code': 'RATE_LIMITED', 'message': 'Too many requests'}, 429),
      // practice-chat 的錯誤代碼都不是空的（主審第 1 輪建議 1）。
      'error 是空字串（500）': () => json({'error': ''}, 500),
      'error 只有空白（400）': () => json({'error': '   '}, 400),
    };

    for (final MapEntry(key: name, value: response) in notAnswered.entries) {
      test(name, () async {
        final route = PracticeChatRegionRoute(region: sydney);
        final expected = response();
        respond = (_) => response();

        await expectLater(
          send(route),
          throwsA(
            isA<FunctionException>()
                .having((e) => e.status, 'status', expected.statusCode),
          ),
        );
        expect(sent, hasLength(1), reason: '不自動重送');
        expectPinned(sent.single);
        expect(route.region, isNull);

        respond = (_) => json({'ok': true}, 200);
        final res = await send(route);
        expect(res.status, 200);
        expectNotPinned(sent.last);
        expect(route.region, isNull);
      });
    }

    final transportFailures = <String, Object Function()>{
      '連線中斷': () => http.ClientException('Connection reset by peer'),
      '找不到主機': () => const SocketException('Failed host lookup'),
    };

    for (final MapEntry(key: name, value: error) in transportFailures.entries) {
      test('連不上：$name', () async {
        final route = PracticeChatRegionRoute(region: sydney);
        final thrown = error();
        respond = (_) => throw thrown;

        await expectLater(send(route), throwsA(same(thrown)));
        expect(sent, hasLength(1), reason: '不自動重送');
        expect(route.region, isNull);

        respond = (_) => json({'ok': true}, 200);
        await send(route);
        expectNotPinned(sent.last);
      });
    }
  });

  group('回得太慢：送出後過了一段時間還沒回，接下來的請求不指定（主審第 1 輪 P1）', () {
    // 計時縮成毫秒（正式是 8 秒）。Dart 的計時照到期的先後跑，先後順序不受機器快慢影響。
    const slowFallback = Duration(milliseconds: 20);
    const afterFallback = Duration(milliseconds: 60);

    PracticeChatRegionRoute slowRoute() =>
        PracticeChatRegionRoute(region: sydney, slowFallback: slowFallback);

    test('首頁畫面放棄之前，路由一定已經退回', () {
      expect(kPracticeChatRegionSlowFallback, const Duration(seconds: 8));
      expect(
        kPracticeChatRegionSlowFallback < kPracticeCircleFeedRequestTimeout,
        isTrue,
      );
    });

    testWidgets('正式的計時：送出後 8 秒還沒回才退回（假時間）', (tester) async {
      final route = PracticeChatRegionRoute(region: sydney);
      unawaited(route.run((_) => Completer<int>().future));

      await tester.pump(const Duration(milliseconds: 7999));
      expect(route.region, sydney);
      await tester.pump(const Duration(milliseconds: 1));
      expect(route.region, isNull);
    });

    test('完全不回：退回，這一次不重送，接下來的請求不指定', () async {
      final route = slowRoute();
      final regions = <String?>[];

      unawaited(
        route.run((region) {
          regions.add(region);
          return Completer<int>().future;
        }),
      );
      expect(route.region, sydney);
      await Future<void>.delayed(afterFallback);

      expect(route.region, isNull);
      expect(regions, [sydney], reason: '不重送');
      await route.run((region) async {
        regions.add(region);
        return 1;
      });
      expect(regions, [sydney, null]);
    });

    test('晚到成功：結果照樣交給呼叫端，不會改回指定', () async {
      final route = slowRoute();
      final late = Completer<int>();
      final future = route.run((_) => late.future);

      await Future<void>.delayed(afterFallback);
      expect(route.region, isNull);
      late.complete(1);
      expect(await future, 1);
      expect(route.region, isNull);
    });

    final lateFailures = <String, Object Function()>{
      'practice-chat 自己回的錯誤': () => const FunctionException(
            status: 500,
            details: {'error': 'practice_circle_failed'},
          ),
      '連線中斷': () => http.ClientException('Connection reset by peer'),
    };

    for (final MapEntry(key: name, value: error) in lateFailures.entries) {
      test('晚到失敗（$name）：照原樣丟回，維持退回', () async {
        final route = slowRoute();
        final late = Completer<int>();
        final future = route.run((_) => late.future);

        await Future<void>.delayed(afterFallback);
        expect(route.region, isNull);
        final thrown = error();
        late.completeError(thrown);
        await expectLater(future, throwsA(same(thrown)));
        expect(route.region, isNull);
      });
    }

    final inTime = <String, Future<int> Function()>{
      '成功': () async => 1,
      'practice-chat 自己回的錯誤': () async => throw const FunctionException(
            status: 500,
            details: {'error': 'practice_circle_failed'},
          ),
    };

    for (final MapEntry(key: name, value: answer) in inTime.entries) {
      test('時間內回（$name）：計時取消，照舊指定', () async {
        final route = slowRoute();

        try {
          await route.run((_) => answer());
        } on FunctionException {
          // practice-chat 自己回的錯誤照原樣丟回，這裡只看路由。
        }
        await Future<void>.delayed(afterFallback);

        expect(route.region, sydney);
      });
    }

    test('首頁以外的請求不計時：聊天、拆解卡回得再慢，首頁也照舊指定', () async {
      final route = slowRoute();
      respond = (_) => Completer<http.Response>().future; // 一直不回

      for (final mode in ['chat', 'debrief']) {
        unawaited(
          send(route, body: {'mode': mode}).then((_) {}, onError: (_) {}),
        );
      }
      while (sent.length < 2) {
        await Future<void>.delayed(const Duration(milliseconds: 5));
      }
      await Future<void>.delayed(afterFallback);

      sent.forEach(expectNotPinned);
      expect(route.region, sydney);
    });

    test('首頁實際的情境：畫面先逾時、雪梨晚到成功，按重試就走預設區域，路由不重送', () async {
      // 縮成毫秒：路由 20 毫秒退回、畫面等 120 毫秒（正式是 8 秒與 16 秒）、雪梨 300 毫秒才回。
      final route = slowRoute();
      final api = serviceVia(route);
      final sydneyAnswered = Completer<void>();
      respond = (request) async {
        if (!request.headers.containsKey('x-region')) {
          return json({'error': 'practice_circle_failed'}, 500);
        }
        await Future<void>.delayed(const Duration(milliseconds: 300));
        sydneyAnswered.complete();
        return json({'ok': true}, 200);
      };

      // 畫面自己的逾時照舊（這裡是呼叫端的 timeout，不是路由丟的）。
      await expectLater(
        api
            .fetchPracticeCircleFeed(tab: CircleFeedTab.forYou)
            .timeout(const Duration(milliseconds: 120)),
        throwsA(isA<TimeoutException>()),
      );
      expect(route.region, isNull, reason: '畫面放棄之前，路由已經退回');

      // 使用者按重試：走預設區域。
      await expectLater(
        api.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou),
        throwsA(isA<PracticeGenerationFailedException>()),
      );

      // 雪梨晚到的成功：不改回指定，也沒有多送。
      await sydneyAnswered.future;
      await Future<void>.delayed(afterFallback);
      expect(route.region, isNull);
      expect(sent, hasLength(2), reason: '路由不重送');
      expect(
        sent.where((r) => r.headers.containsKey('x-region')),
        hasLength(1),
      );
      sent.where((r) => r.headers.containsKey('x-region')).forEach(expectPinned);
      sent
          .where((r) => !r.headers.containsKey('x-region'))
          .forEach(expectNotPinned);
    });
  });

  group('首頁的備援讀取（pinRegion: false）：不指定區域，也不經過路由', () {
    const pureRead = {'mode': 'practice_circle_feed_read', 'readVersion': 2};

    test('路由還指定著雪梨也不指定；它成功、失敗都不改路由', () async {
      final route = PracticeChatRegionRoute(region: sydney);

      await send(route, body: pureRead, pinRegion: false);
      expectNotPinned(sent.single);
      expect(jsonDecode(sent.single.body), pureRead);
      expect(route.region, sydney);

      respond = (_) => throw http.ClientException('Connection reset by peer');
      await expectLater(
        send(route, body: pureRead, pinRegion: false),
        throwsA(isA<http.ClientException>()),
      );
      expect(route.region, sydney, reason: '不是雪梨的問題');

      respond = (_) => json({'ok': true}, 200);
      await send(route);
      expectPinned(sent.last);
    });

    // functions_client 用真的 isolate 轉 JSON，假時間裡不會跑：用真的時間，只把等待縮短。
    test('首頁實際的情境：雪梨卡住，另外純讀一次、走預設區域，讀到就畫；卡住的那一次照樣計時，之後不再指定雪梨', () async {
      final route = PracticeChatRegionRoute(
        region: sydney,
        slowFallback: const Duration(milliseconds: 100),
      );
      respond = (request) {
        if (request.headers.containsKey('x-region')) {
          return Completer<http.Response>().future;
        }
        return json(
          {
            'items': [
              {
                'kind': 'post',
                'key': 'c:pb_002:2026-11-27:0',
                'author': {
                  'kind': 'passerby',
                  'id': 'pb_002',
                  'displayName': '咪咪',
                  'handle': 'mimi_bakes03',
                  'avatar': {
                    'assetId': 'pb_002',
                    'glyph': '咪',
                    'a': '#000000',
                    'b': '#FFFFFF',
                  },
                  'canDm': false,
                  'simulated': true,
                },
                'postedAt': '2026-11-27T04:12:00.000Z',
                'body': '排了四十分鐘的蔥油餅',
                'counts': {'likes': 41, 'replies': 6},
                'thread': {
                  'status': 'ready',
                  'preview': <Object?>[],
                  'myBranchCount': 0,
                },
              },
            ],
            'nextCursor': null,
            'trending': <Object?>[],
            'features': {'circle': true},
            'readVersion': 2,
          },
          200,
        );
      };
      final container = ProviderContainer(overrides: [
        practiceCollectionOwnerProvider
            .overrideWith((ref) => Stream<String?>.value('user-1')),
        practiceChatApiServiceProvider.overrideWithValue(serviceVia(route)),
        practiceCircleFeedSnapshotStoreProvider.overrideWithValue(
          InMemoryPracticeCircleFeedSnapshotStore(),
        ),
        practiceCircleBackupReadTimingProvider.overrideWithValue((
          slowAfter: const Duration(milliseconds: 20),
          failurePause: Duration.zero,
        )),
      ]);
      addTearDown(container.dispose);
      final feed = practiceCircleFeedProvider(kCircleHomeFeedQuery);
      container.listen(feed, (_, __) {});

      final state = await container.read(feed.future);
      expect(state.items.single.key, 'c:pb_002:2026-11-27:0');
      expect(sent.map(modeOf), [
        'practice_circle_feed',
        'practice_circle_feed_read',
      ]);
      expectPinned(sent.first);
      expectNotPinned(sent.last);

      await Future<void>.delayed(const Duration(milliseconds: 200));
      expect(route.region, isNull);
      expect(sent, hasLength(2), reason: '正式開啟與備援都只送一次');
    });
  });

  group('practice-chat 自己回的錯誤或請求本身的問題：區域沒問題，照舊指定', () {
    final answered = <String, http.Response Function()>{
      '還沒準備好（503）': () => json({'error': 'practice_hint_not_ready'}, 503),
      '生活圈讀取失敗（500）': () => json({'error': 'practice_circle_failed'}, 500),
      '找不到貼文（404）': () => json({'error': 'post_not_found'}, 404),
      '額度用完（429）': () => json({'error': 'Daily limit exceeded'}, 429),
      '翻牌要先確認（409）': () => json(
            {
              'error': 'practice_draw_confirm_required',
              'message': '這一次會扣額度，請先確認。',
            },
            409,
          ),
      '年齡驗證（403）': () => json(
            {'error': 'AGE_GATE_REQUIRED', 'message': '請先完成年齡確認。'},
            403,
          ),
      '模式不認得（400）': () => json({'error': 'invalid_mode'}, 400),
      '權杖過期（401，平台的錯誤內容）': () =>
          json({'code': 401, 'message': 'Invalid JWT'}, 401),
      '權杖過期（401，沒有內容）': () => http.Response('', 401),
    };

    for (final MapEntry(key: name, value: response) in answered.entries) {
      test(name, () async {
        final route = PracticeChatRegionRoute(region: sydney);
        final expected = response();
        respond = (_) => response();

        await expectLater(
          send(route),
          throwsA(
            isA<FunctionException>()
                .having((e) => e.status, 'status', expected.statusCode),
          ),
        );
        expect(route.region, sydney);

        respond = (_) => json({'ok': true}, 200);
        await send(route);
        expect(sent, hasLength(2));
        expectPinned(sent.last);
      });
    }
  });

  group('其他', () {
    test('不指定時，失敗也不會改成指定', () async {
      final route = PracticeChatRegionRoute(region: null);
      respond = (_) => http.Response('', 504);

      await expectLater(send(route), throwsA(isA<FunctionException>()));
      expect(route.region, isNull);
    });

    test('程式錯誤（不是 Exception）不算那一區沒有答覆', () async {
      final route = PracticeChatRegionRoute(region: sydney);

      await expectLater(
        route.run<int>((_) async => throw StateError('bug')),
        throwsA(isA<StateError>()),
      );
      expect(route.region, sydney);
    });

    test('同時在路上的請求：一個沒有答覆就退回，晚到的成功不會改回指定', () async {
      final route = PracticeChatRegionRoute(region: sydney);
      final regions = <String?>[];
      final slow = Completer<int>();

      final first = route.run((region) {
        regions.add(region);
        return slow.future;
      });
      final second = route.run<int>((region) async {
        regions.add(region);
        throw http.ClientException('Connection reset by peer');
      });

      await expectLater(second, throwsA(isA<http.ClientException>()));
      expect(route.region, isNull);
      slow.complete(1);
      expect(await first, 1);
      expect(route.region, isNull);
      expect(regions, [sydney, sydney]);

      await route.run((region) async {
        regions.add(region);
        return 2;
      });
      expect(regions.last, isNull);
    });

    test('送出前沒有 await：呼叫 run 的當下就已經呼叫 send', () async {
      for (final region in [sydney, null]) {
        final route = PracticeChatRegionRoute(region: region);
        var called = false;
        String? seen;

        final future = route.run((value) {
          called = true;
          seen = value;
          return Future.value(1);
        });

        expect(called, isTrue);
        expect(seen, region);
        expect(await future, 1);
      }
    });

    test(
        'practice-chat 的三個正式送法（一般的、明確帶權杖的、首頁備援的）都經過 invokePracticeChatFunction，沒有直接呼叫 '
        'functions.invoke；只有備援不指定區域', () {
      final source = File(
        'lib/features/practice_chat/data/services/practice_chat_api_service.dart',
      ).readAsStringSync();

      expect(source.contains('functions.invoke('), isFalse);
      expect('invokePracticeChatFunction('.allMatches(source), hasLength(3));
      expect('pinRegion: false'.allMatches(source), hasLength(1));
    });
  });
}
