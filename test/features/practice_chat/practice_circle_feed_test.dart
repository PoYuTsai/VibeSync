// 生活圈 feed 的資料層：entity 解析、API 對應、分頁狀態、生活圈開關的短期記憶。
//
// 這幾條釘的都是「安靜地錯」的形狀：壞資料讓整頁消失、舊 server 被當成錯誤畫面、
// 載入更多接到新的第一頁後面、游標不前進時底部一直重打。畫面測試在
// practice_circle_feed_screen_test.dart。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_intro_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_post_tile.dart';

Map<String, Object?> _passerby({
  String id = 'pb_002',
  String displayName = '米米',
  Object? avatar = const {
    'assetId': 'pb_002',
    'glyph': '米',
    'a': '#FFD27A',
    'b': '#FF9F43',
  },
  Object? canDm = false,
}) =>
    {
      'kind': 'passerby',
      'id': id,
      'displayName': displayName,
      'handle': 'mimi_bakes03',
      'avatar': avatar,
      'canDm': canDm,
      'simulated': true,
    };

Map<String, Object?> _her({String id = 'practice_girl_001'}) => {
      'kind': 'her',
      'id': id,
      'displayName': '她',
      'handle': 'should_not_show',
      'avatar': const {'assetId': 'pb_001', 'glyph': '她', 'a': '#000000', 'b': '#FFFFFF'},
      'canDm': true,
      'simulated': true,
    };

Map<String, Object?> _post({
  String key = 'c:pb_002:2026-11-27:1',
  Object? author,
  Object? postedAt = '2026-11-27T04:12:00.000Z',
  Object? body = '排了四十分鐘的蔥油餅，老闆說今天最後一鍋',
  String? imageUrl,
  String? imageId,
  Object? counts = const {'likes': 41, 'replies': 6},
  Object? thread = const {'status': 'ready', 'preview': [], 'myBranchCount': 0},
  Object? kind = 'post',
}) =>
    {
      'kind': kind,
      'key': key,
      'author': author ?? _passerby(),
      'postedAt': postedAt,
      'body': body,
      'imageUrl': imageUrl,
      'imageId': imageId,
      'topicCode': 'D01',
      'topicTag': '美食',
      'eventId': null,
      'counts': counts,
      'likedByMe': false,
      'thread': thread,
    };

Map<String, Object?> _comment({
  String key = 'c:pb_002:2026-11-27:1#w0.1',
  Object? body = '值得排，但四十分鐘我會先餓昏',
}) =>
    {
      'key': key,
      'n': 1,
      'parentN': null,
      'author': _passerby(id: 'pb_003', displayName: '阿凱'),
      'body': body,
      'postedAt': '2026-11-27T04:30:00.000Z',
      'likes': 3,
      'likedByMe': false,
    };

Map<String, Object?> _page({
  List<Object?> items = const [],
  String? nextCursor,
  List<Object?> trending = const [],
  Object? features = const {'circle': true, 'replies': false, 'dmQuote': false},
}) =>
    {
      'items': items,
      'nextCursor': nextCursor,
      'trending': trending,
      'features': features,
      'serverNow': '2026-11-27T05:00:00.000Z',
    };

/// 依請求回應的假 practice-chat。每一次呼叫都記下來。
class _FakeInvoker {
  _FakeInvoker(this.respond);

  final FutureOr<PracticeInvokeResponse> Function(Map<String, dynamic> body)
      respond;
  final List<Map<String, dynamic>> calls = [];

  Future<PracticeInvokeResponse> call(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    calls.add(body);
    return respond(body);
  }
}

PracticeInvokeResponse _ok(Map<String, Object?> data) =>
    PracticeInvokeResponse(status: 200, data: data);

ProviderContainer _container(
  _FakeInvoker invoker, {
  Stream<String?>? owner,
}) {
  final container = ProviderContainer(overrides: [
    practiceCollectionOwnerProvider.overrideWith(
      (ref) => owner ?? Stream<String?>.value('user-1'),
    ),
    practiceChatApiServiceProvider.overrideWithValue(
      PracticeChatApiService(invoker: invoker.call),
    ),
  ]);
  addTearDown(container.dispose);
  return container;
}

const CircleFeedQuery _forYou = (tab: CircleFeedTab.forYou, topic: null);

/// 讓 autoDispose 的 family 在測試期間保持活著，並等第一頁載完。
Future<CircleFeedState> _firstPage(
  ProviderContainer container, [
  CircleFeedQuery query = _forYou,
]) async {
  container.listen(practiceCircleFeedProvider(query), (_, __) {});
  return container.read(practiceCircleFeedProvider(query).future);
}

void main() {
  group('entity 解析', () {
    test('完整的一頁：貼文、游標、熱門、功能都讀得到', () {
      final page = CircleFeedPage.fromJson(_page(
        items: [
          _post(thread: {
            'status': 'ready',
            'preview': [_comment()],
          }),
        ],
        nextCursor: 'cursor-1',
        trending: [
          {'topic': 'D01', 'label': '美食'},
        ],
      ))!;
      expect(page.items, hasLength(1));
      final post = page.items.single;
      expect(post.key, 'c:pb_002:2026-11-27:1');
      expect(post.author.kind, CircleAuthorKind.passerby);
      expect(post.author.avatar!.assetId, 'pb_002');
      expect(post.author.avatar!.colorA, 0xFFFFD27A);
      expect(post.author.avatar!.colorB, 0xFFFF9F43);
      expect(post.postedAt, DateTime.utc(2026, 11, 27, 4, 12));
      expect(post.topicTag, '美食');
      expect(post.likes, 41);
      expect(post.replies, 6);
      expect(post.preview.single.author.displayName, '阿凱');
      expect(page.nextCursor, 'cursor-1');
      expect(page.trending.single.topic, 'D01');
      expect(page.features.circle, isTrue);
      expect(page.features.replies, isFalse);
    });

    test('壞掉的一則只丟那一則；同一頁重複的鍵只留第一則', () {
      final page = CircleFeedPage.fromJson(_page(items: [
        _post(key: 'c:pb_002:2026-11-27:0'),
        _post(key: 'c:pb_002:2026-11-27:1', body: '  '),
        _post(key: 'c:pb_002:2026-11-26:0', postedAt: 'not-a-date'),
        _post(key: 'c:pb_002:2026-11-26:1', kind: 'ad'),
        _post(
          key: 'c:pb_003:2026-11-26:0',
          author: {..._passerby(), 'kind': 'robot'},
        ),
        'garbage',
        _post(key: 'c:pb_002:2026-11-27:0', body: '重複的鍵'),
        _post(key: 'c:pb_004:2026-11-25:0'),
      ]))!;
      expect(page.items.map((p) => p.key), [
        'c:pb_002:2026-11-27:0',
        'c:pb_004:2026-11-25:0',
      ]);
      expect(page.items.first.body, isNot('重複的鍵'));
    });

    test('items 不是陣列＝整份壞掉，回 null（由呼叫端當成讀取失敗）', () {
      expect(CircleFeedPage.fromJson({'items': 'nope'}), isNull);
      expect(CircleFeedPage.fromJson({}), isNull);
    });

    test('只有她能私訊：路人帶 canDm true 也不認；她不帶帳號名與頭像規格', () {
      final passerby = CircleAuthor.fromJson(_passerby(canDm: true))!;
      expect(passerby.canDm, isFalse);
      final her = CircleAuthor.fromJson(_her())!;
      expect(her.isHer, isTrue);
      expect(her.canDm, isTrue);
      expect(her.handle, isNull);
      expect(her.avatar, isNull);
      final herNoDm = CircleAuthor.fromJson({..._her(), 'canDm': 'yes'})!;
      expect(herNoDm.canDm, isFalse);
    });

    test('頭像：assetId 形狀不對就丟掉（退回字加漸層），顏色壞了整個頭像規格不收', () {
      for (final bad in ['../secrets', 'pb_1000', 'PB_001', 'pb_01', 'city_x']) {
        final author = CircleAuthor.fromJson(_passerby(avatar: {
          'assetId': bad,
          'glyph': '米',
          'a': '#FFD27A',
          'b': '#FF9F43',
        }))!;
        expect(author.avatar, isNotNull, reason: bad);
        expect(author.avatar!.assetId, isNull, reason: bad);
        expect(author.avatar!.glyph, '米');
      }
      final badColor = CircleAuthor.fromJson(_passerby(avatar: {
        'assetId': 'pb_002',
        'glyph': '米',
        'a': 'red',
        'b': '#FF9F43',
      }))!;
      expect(badColor.avatar, isNull);
    });

    test('路人頭像路徑只認 pb_NNN', () {
      expect(
        circlePasserbyAvatarAsset('pb_042'),
        'assets/images/practice_passersby/pb_042.jpg',
      );
      expect(circlePasserbyAvatarAsset('pb_42'), isNull);
      expect(circlePasserbyAvatarAsset('../pb_042'), isNull);
      expect(circlePasserbyAvatarAsset(null), isNull);
    });

    test('串預覽最多 2 則、壞留言跳過；數字缺了或負數當 0；pending 照讀', () {
      final post = CirclePost.fromJson(_post(
        counts: {'likes': -3},
        thread: {
          'status': 'pending',
          'preview': [
            _comment(key: 'k1'),
            _comment(key: 'k2', body: ''),
            _comment(key: 'k3'),
            _comment(key: 'k4'),
          ],
        },
      ))!;
      expect(post.preview.map((c) => c.key), ['k1', 'k3']);
      expect(post.likes, 0);
      expect(post.replies, 0);
      expect(post.threadStatus, CircleThreadStatus.pending);
      final unknown = CirclePost.fromJson(_post(thread: {'status': 'weird'}))!;
      expect(unknown.threadStatus, CircleThreadStatus.ready);
    });

    test('爆文的梗圖只認 viral_NN', () {
      expect(CirclePost.fromJson(_post(imageId: 'viral_07'))!.hasViralImage,
          isTrue);
      expect(CirclePost.fromJson(_post(imageId: 'stock_07'))!.hasViralImage,
          isFalse);
      expect(CirclePost.fromJson(_post())!.hasViralImage, isFalse);
    });
  });

  group('fetchPracticeCircleFeed', () {
    test('送出 mode、分頁、游標與話題；空的游標與話題不送', () async {
      final invoker = _FakeInvoker((_) => _ok(_page()));
      final api = PracticeChatApiService(invoker: invoker.call);
      await api.fetchPracticeCircleFeed(
        tab: CircleFeedTab.forYou,
        cursor: 'cur',
        topic: 'D01',
      );
      await api.fetchPracticeCircleFeed(
        tab: CircleFeedTab.following,
        cursor: '',
        topic: '',
      );
      expect(invoker.calls[0], {
        'mode': 'practice_circle_feed',
        'tab': 'for_you',
        'cursor': 'cur',
        'topic': 'D01',
      });
      expect(invoker.calls[1], {
        'mode': 'practice_circle_feed',
        'tab': 'following',
      });
    });

    test('舊 server（400 invalid_mode）與 features.circle 不是 true：回 null，不是錯誤',
        () async {
      final oldServer = PracticeChatApiService(
        invoker: _FakeInvoker((_) => const PracticeInvokeResponse(
              status: 400,
              data: {'error': 'invalid_mode'},
            )).call,
      );
      expect(
        await oldServer.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou),
        isNull,
      );
      final circleOff = PracticeChatApiService(
        invoker: _FakeInvoker((_) => _ok(_page(features: {'circle': false})))
            .call,
      );
      expect(
        await circleOff.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou),
        isNull,
      );
      final noFeatures = PracticeChatApiService(
        invoker: _FakeInvoker((_) => _ok(_page(features: null))).call,
      );
      expect(
        await noFeatures.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou),
        isNull,
      );
    });

    test('其他失敗都丟例外（不假裝沒有動態）', () async {
      final responses = <PracticeInvokeResponse>[
        const PracticeInvokeResponse(status: 500, data: {'error': 'x'}),
        const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_post_key'},
        ),
        const PracticeInvokeResponse(status: 401, data: {'error': 'unauthorized'}),
        const PracticeInvokeResponse(status: 200, data: 'not-a-map'),
        _ok({'items': 'nope', 'features': {'circle': true}}),
      ];
      for (final response in responses) {
        final api = PracticeChatApiService(
          invoker: _FakeInvoker((_) => response).call,
        );
        await expectLater(
          api.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou),
          throwsA(isA<PracticeGenerationFailedException>()),
          reason: '${response.status} ${response.data}',
        );
      }
    });
  });

  group('PracticeCircleFeedNotifier', () {
    test('第一頁：綁登入者；沒登入時回空、不打 API', () async {
      final invoker = _FakeInvoker((_) => _ok(_page(items: [_post()])));
      final signedIn = await _firstPage(_container(invoker));
      expect(signedIn.items, hasLength(1));
      expect(invoker.calls, hasLength(1));

      final anonymous = _FakeInvoker((_) => _ok(_page(items: [_post()])));
      final state = await _firstPage(
        _container(anonymous, owner: Stream<String?>.value(null)),
      );
      expect(state.items, isEmpty);
      expect(state.unavailable, isFalse);
      expect(anonymous.calls, isEmpty);
    });

    test('載入更多：接在後面、去掉重複、游標往前；到底後不再打', () async {
      final invoker = _FakeInvoker((body) {
        if (body['cursor'] == null) {
          return _ok(_page(
            items: [_post(key: 'c:pb_002:2026-11-27:1')],
            nextCursor: 'c1',
          ));
        }
        return _ok(_page(items: [
          _post(key: 'c:pb_002:2026-11-27:1'),
          _post(key: 'c:pb_003:2026-11-26:0'),
        ]));
      });
      final container = _container(invoker);
      await _firstPage(container);
      final notifier = container.read(practiceCircleFeedProvider(_forYou).notifier);
      await notifier.loadMore();
      final state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.items.map((p) => p.key), [
        'c:pb_002:2026-11-27:1',
        'c:pb_003:2026-11-26:0',
      ]);
      expect(state.hasMore, isFalse);
      expect(invoker.calls[1]['cursor'], 'c1');
      await notifier.loadMore();
      expect(invoker.calls, hasLength(2));
    });

    test('載入更多失敗：已經載到的留著、標記失敗；再試一次成功', () async {
      var failNext = true;
      final invoker = _FakeInvoker((body) {
        if (body['cursor'] == null) {
          return _ok(_page(items: [_post()], nextCursor: 'c1'));
        }
        if (failNext) {
          failNext = false;
          return const PracticeInvokeResponse(status: 500, data: {});
        }
        return _ok(_page(items: [_post(key: 'c:pb_003:2026-11-26:0')]));
      });
      final container = _container(invoker);
      await _firstPage(container);
      final notifier = container.read(practiceCircleFeedProvider(_forYou).notifier);
      await notifier.loadMore();
      var state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.items, hasLength(1));
      expect(state.loadMoreFailed, isTrue);
      expect(state.loadingMore, isFalse);
      expect(state.hasMore, isTrue);
      await notifier.loadMore();
      state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.items, hasLength(2));
      expect(state.loadMoreFailed, isFalse);
    });

    test('游標沒有往前走：當作到底，底部不會對同一頁一直重打', () async {
      final invoker = _FakeInvoker((body) => _ok(_page(
            items: [
              _post(
                key: body['cursor'] == null
                    ? 'c:pb_002:2026-11-27:1'
                    : 'c:pb_003:2026-11-26:0',
              ),
            ],
            nextCursor: 'same',
          )));
      final container = _container(invoker);
      await _firstPage(container);
      final notifier = container.read(practiceCircleFeedProvider(_forYou).notifier);
      await notifier.loadMore();
      final state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.hasMore, isFalse);
      await notifier.loadMore();
      expect(invoker.calls, hasLength(2));
    });

    test('下拉重整時還在路上的「載入更多」回來就丟掉，不接到新的第一頁後面', () async {
      final slowMore = Completer<PracticeInvokeResponse>();
      var firstPages = 0;
      final invoker = _FakeInvoker((body) {
        if (body['cursor'] == null) {
          firstPages++;
          return _ok(_page(
            items: [_post(key: 'c:pb_00$firstPages:2026-11-27:1')],
            nextCursor: 'c1',
          ));
        }
        return slowMore.future;
      });
      final container = _container(invoker);
      await _firstPage(container);
      final notifier = container.read(practiceCircleFeedProvider(_forYou).notifier);
      final pendingMore = notifier.loadMore();
      await notifier.refresh();
      slowMore.complete(_ok(_page(items: [_post(key: 'c:pb_099:2026-11-20:0')])));
      await pendingMore;
      final state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.items.map((p) => p.key), ['c:pb_002:2026-11-27:1']);
      expect(state.loadingMore, isFalse);
    });

    test('server 沒有生活圈：狀態標成 unavailable 並記住；有生活圈時清掉記憶', () async {
      var circleOn = false;
      final invoker = _FakeInvoker((_) => circleOn
          ? _ok(_page(items: [_post()]))
          : const PracticeInvokeResponse(
              status: 400,
              data: {'error': 'invalid_mode'},
            ));
      final container = _container(invoker);
      final state = await _firstPage(container);
      expect(state.unavailable, isTrue);
      final memo = container.read(practiceCircleAvailabilityMemoProvider);
      expect(memo.recentlyUnavailable(DateTime.now()), isTrue);

      circleOn = true;
      await container.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      expect(
        container.read(practiceCircleFeedProvider(_forYou)).value!.unavailable,
        isFalse,
      );
      expect(memo.recentlyUnavailable(DateTime.now()), isFalse);
    });

    test('載入更多時 server 把生活圈關了：照實轉成 unavailable', () async {
      final invoker = _FakeInvoker((body) => body['cursor'] == null
          ? _ok(_page(items: [_post()], nextCursor: 'c1'))
          : const PracticeInvokeResponse(
              status: 400,
              data: {'error': 'invalid_mode'},
            ));
      final container = _container(invoker);
      await _firstPage(container);
      await container.read(practiceCircleFeedProvider(_forYou).notifier).loadMore();
      expect(
        container.read(practiceCircleFeedProvider(_forYou)).value!.unavailable,
        isTrue,
      );
    });

    test('換帳號：第一頁重抓、生活圈開關的記憶清空', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      // 第二個帳號的第一頁先卡住：才看得到「記憶已經清空、還沒重新問到」的那一刻。
      final secondAnswer = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        return calls == 1
            ? const PracticeInvokeResponse(
                status: 400,
                data: {'error': 'invalid_mode'},
              )
            : secondAnswer.future;
      });
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      container.listen(practiceCircleAvailabilityMemoProvider, (_, __) {});
      owner.add('user-1');
      await container.read(practiceCircleFeedProvider(_forYou).future);
      final memo = container.read(practiceCircleAvailabilityMemoProvider);
      expect(memo.recentlyUnavailable(DateTime.now()), isTrue);

      owner.add('user-2');
      await pumpEventQueue();
      final next = container.read(practiceCircleAvailabilityMemoProvider);
      expect(identical(next, memo), isFalse);
      expect(next.recentlyUnavailable(DateTime.now()), isFalse);
      expect(invoker.calls, hasLength(2), reason: '換帳號要重抓第一頁');

      secondAnswer.complete(_ok(_page(items: [_post()])));
      final state =
          await container.read(practiceCircleFeedProvider(_forYou).future);
      expect(state.unavailable, isFalse);
      expect(state.items, hasLength(1));
    });

    test('同一個帳號的 token 更新（owner 再送一次同一個 id）：不打回第一頁，已載到的留著',
        () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final invoker = _FakeInvoker((body) => body['cursor'] == null
          ? _ok(_page(
              items: [_post(key: 'c:pb_002:2026-11-27:1')],
              nextCursor: 'c1',
            ))
          : _ok(_page(items: [_post(key: 'c:pb_003:2026-11-26:0')])));
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      owner.add('user-1');
      await container.read(practiceCircleFeedProvider(_forYou).future);
      await container.read(practiceCircleFeedProvider(_forYou).notifier).loadMore();

      owner.add('user-1');
      await pumpEventQueue();
      final state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.items.map((p) => p.key), [
        'c:pb_002:2026-11-27:1',
        'c:pb_003:2026-11-26:0',
      ]);
      expect(invoker.calls.where((c) => c['cursor'] == null), hasLength(1));

      // 換人才重抓。
      owner.add('user-2');
      await pumpEventQueue();
      await container.read(practiceCircleFeedProvider(_forYou).future);
      expect(invoker.calls.where((c) => c['cursor'] == null), hasLength(2));
      expect(
        container.read(practiceCircleFeedProvider(_forYou)).value!.items,
        hasLength(1),
      );
    });
  });

  group('PracticeCircleAvailabilityMemo', () {
    test('10 分鐘內算「剛確認過沒有」，過期或時鐘往回調就重新問', () {
      final memo = PracticeCircleAvailabilityMemo();
      final at = DateTime(2026, 11, 30, 12);
      expect(memo.recentlyUnavailable(at), isFalse);
      memo.markUnavailable(at);
      expect(memo.recentlyUnavailable(at), isTrue);
      expect(
        memo.recentlyUnavailable(at.add(const Duration(minutes: 9, seconds: 59))),
        isTrue,
      );
      expect(memo.recentlyUnavailable(at.add(const Duration(minutes: 10))),
          isFalse);
      expect(memo.recentlyUnavailable(at.subtract(const Duration(minutes: 1))),
          isFalse);
      memo.markAvailable();
      expect(memo.recentlyUnavailable(at), isFalse);
    });
  });

  group('畫面用的純函式', () {
    test('讚數與留言數的短標籤', () {
      expect(circleCountLabel(0), '0');
      expect(circleCountLabel(41), '41');
      expect(circleCountLabel(999), '999');
      expect(circleCountLabel(1000), '1,000');
      expect(circleCountLabel(8213), '8,213');
      expect(circleCountLabel(9999), '9,999');
      expect(circleCountLabel(10000), '1萬');
      expect(circleCountLabel(12345), '1.2萬');
      expect(circleCountLabel(30000), '3萬');
      expect(circleCountLabel(125000), '12.5萬');
      expect(circleCountLabel(-5), '0');
    });

    test('私訊按鈕：只有 server 說可以、而且在圖鑑裡的她', () {
      final her = CirclePost.fromJson(_post(
        key: 'g:practice_girl_001:2026-11-27:0',
        author: _her(),
      ))!;
      final herNoDm = CirclePost.fromJson(_post(
        key: 'g:practice_girl_001:2026-11-27:1',
        author: {..._her(), 'canDm': false},
      ))!;
      final passerby = CirclePost.fromJson(_post(author: _passerby(canDm: true)))!;
      const unlocked = {'practice_girl_001', 'pb_002'};
      expect(circlePostShowsDm(her, unlocked), isTrue);
      expect(circlePostShowsDm(her, const {}), isFalse);
      expect(circlePostShowsDm(herNoDm, unlocked), isFalse);
      expect(circlePostShowsDm(passerby, unlocked), isFalse);
    });
  });

  group('說明卡的版本記錄', () {
    test('記憶體版：記下看過的最新版，不會往回降', () async {
      final store = InMemoryPracticeCircleIntroStore();
      expect(await store.seenVersion(), 0);
      await store.markSeen(kPracticeCircleIntroVersion);
      expect(await store.seenVersion(), kPracticeCircleIntroVersion);
      await store.markSeen(0);
      expect(await store.seenVersion(), kPracticeCircleIntroVersion);
    });

    test('SharedPreferences 版：同樣只往上記', () async {
      SharedPreferences.setMockInitialValues({});
      final store = SharedPrefsPracticeCircleIntroStore();
      expect(await store.seenVersion(), 0);
      await store.markSeen(1);
      expect(await store.seenVersion(), 1);
      await store.markSeen(0);
      expect(await store.seenVersion(), 1);
    });

    test('第 1 版是唯讀版的字（Bruce 2026-11-30 選定）', () {
      expect(kPracticeCircleIntroVersion, 1);
      expect(kPracticeCircleIntroText, '這是練習用的模擬生活圈。路人和她們都是 AI。');
      expect(kPracticeCircleIntroText.contains('留言'), isFalse,
          reason: '按讚、留言上線前不提，上線時改第 2 版並補上後半句');
    });
  });
}
