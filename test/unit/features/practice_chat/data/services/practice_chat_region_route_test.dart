import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_region_route.dart';

/// practice-chat 指定在資料庫所在的區域執行（「她們的動態」載入優化 S3）。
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
  }) =>
      invokePracticeChatFunction(
        functions,
        'practice-chat',
        body: body,
        headers: headers,
        route: route,
      );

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

    test('不指定（網頁版）：不帶標頭也不帶參數', () async {
      final route = PracticeChatRegionRoute(region: null);

      await send(route, body: const {'mode': 'practice_collection'});

      expectNotPinned(sent.single);
      expect(jsonDecode(sent.single.body), {'mode': 'practice_collection'});
    });

    test('正式的那一份：手機上一開始就指定雪梨，沒給 route 時用它', () async {
      expect(practiceChatRegionRoute.region, sydney);

      await send(null);

      expectPinned(sent.single);
      expect(practiceChatRegionRoute.region, sydney);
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

    test('practice-chat 的兩個正式送法都走指定區域，沒有直接呼叫 functions.invoke', () {
      final source = File(
        'lib/features/practice_chat/data/services/practice_chat_api_service.dart',
      ).readAsStringSync();

      expect(source.contains('functions.invoke('), isFalse);
      expect('invokePracticeChatFunction('.allMatches(source), hasLength(2));
    });
  });
}
