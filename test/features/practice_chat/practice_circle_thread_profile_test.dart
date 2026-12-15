// 生活圈的串詳情與個人頁：資料層（entity、API 對應、綁登入者、分頁）與留言樹的攤平。
//
// 釘的是「安靜地錯」的形狀：壞留言讓整串的回覆接錯人、404 被當成連不上而一直重試、
// 換帳號時前一個帳號的晚回應蓋掉新的、載入更多接到新的第一頁後面、空白的帳號 id 讓
// 畫面卡在載入中。畫面測試在 practice_circle_thread_profile_screen_test.dart。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_comment_tree.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_post_tile.dart';

const _postKey = 'c:pb_002:2026-11-27:1';

Map<String, Object?> _passerby({
  String id = 'pb_002',
  String displayName = '米米',
  String handle = 'mimi_bakes03',
}) =>
    {
      'kind': 'passerby',
      'id': id,
      'displayName': displayName,
      'handle': handle,
      'avatar': {
        'assetId': id,
        'glyph': displayName.substring(0, 1),
        'a': '#FFD27A',
        'b': '#FF9F43',
      },
      'canDm': false,
      'simulated': true,
    };

Map<String, Object?> _her({String id = 'practice_girl_001', bool canDm = true}) =>
    {
      'kind': 'her',
      'id': id,
      'displayName': '她',
      'handle': 'should_not_show',
      'avatar': null,
      'canDm': canDm,
      'simulated': true,
    };

Map<String, Object?> _post({String key = _postKey, Object? author}) => {
      'kind': 'post',
      'key': key,
      'author': author ?? _passerby(),
      'postedAt': '2026-11-27T04:12:00.000Z',
      'body': '排了四十分鐘的蔥油餅，老闆說今天最後一鍋',
      'imageUrl': null,
      'imageId': null,
      'topicCode': 'D01',
      'topicTag': '美食',
      'eventId': null,
      'counts': {'likes': 41, 'replies': 6},
      'likedByMe': false,
      'thread': {'status': 'ready', 'preview': [], 'myBranchCount': 0},
    };

Map<String, Object?> _comment(
  int n, {
  int? parentN,
  String? key,
  Object? author,
  Object? body,
}) =>
    {
      'key': key ?? '$_postKey#w0.$n',
      'n': n,
      'parentN': parentN,
      'author': author ?? _passerby(id: 'pb_0${10 + n}', displayName: '路人$n'),
      'body': body ?? '第 $n 則',
      'postedAt': '2026-11-27T04:${10 + n}:00.000Z',
      'likes': n,
      'likedByMe': false,
    };

Map<String, Object?> _thread({
  Object? post,
  Object? comments = const [],
  Object? features = const {'circle': true, 'replies': false, 'dmQuote': false},
}) =>
    {
      'post': post ?? _post(),
      'comments': comments,
      'features': features,
      'serverNow': '2026-11-27T05:00:00.000Z',
    };

Map<String, Object?> _card({Object? author, Object? bio = '台北人，喜歡烤吐司'}) => {
      'author': author ?? _passerby(),
      'bio': bio,
      'followers': 1280,
    };

Map<String, Object?> _reply(String commentKey, {String postKey = _postKey}) => {
      'kind': 'reply',
      'comment': _comment(2, key: commentKey, author: _passerby()),
      'post': {
        'key': postKey,
        'author': _passerby(id: 'pb_031', displayName: '阿凱'),
        'body': '今天的捷運也太擠',
        'postedAt': '2026-11-27T03:00:00.000Z',
      },
    };

Map<String, Object?> _profile({
  Object? card,
  String tab = 'posts',
  List<Object?> items = const [],
  Object? nextCursor,
}) =>
    {
      'profile': card ?? _card(),
      'tab': tab,
      'items': items,
      'nextCursor': nextCursor,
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

PracticeInvokeResponse _ok(Object? data) =>
    PracticeInvokeResponse(status: 200, data: data);

const _invalidMode = PracticeInvokeResponse(
  status: 400,
  data: {'error': 'invalid_mode'},
);

const _notFound = PracticeInvokeResponse(
  status: 404,
  data: {'error': 'post_not_found'},
);

ProviderContainer _container(_FakeInvoker invoker, {Stream<String?>? owner}) {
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

const CircleProfileQuery _posts = (authorId: 'pb_002', tab: CircleProfileTab.posts);
const CircleProfileQuery _replies =
    (authorId: 'pb_002', tab: CircleProfileTab.replies);

Future<CircleThreadView> _openThread(
  ProviderContainer container, [
  String key = _postKey,
]) async {
  container.listen(practiceCircleThreadProvider(key), (_, __) {});
  return container.read(practiceCircleThreadProvider(key).future);
}

Future<CircleProfileState> _openProfile(
  ProviderContainer container, [
  CircleProfileQuery query = _posts,
]) async {
  container.listen(practiceCircleProfileProvider(query), (_, __) {});
  return container.read(practiceCircleProfileProvider(query).future);
}

CircleComment _c(int n, {int? parentN, String name = ''}) => CircleComment(
      key: '$_postKey#w0.$n',
      n: n,
      parentN: parentN,
      author: CircleAuthor(
        kind: CircleAuthorKind.passerby,
        id: 'pb_0${10 + n}',
        displayName: name.isEmpty ? '路人$n' : name,
      ),
      body: '第 $n 則',
      postedAt: DateTime.utc(2026, 11, 27, 4, n),
    );

void main() {
  group('留言的解析', () {
    test('編號與回覆對象：n 要是 ≥1 的整數，parentN 是 null 或 ≥1 的整數', () {
      expect(CircleComment.fromJson(_comment(1))!.n, 1);
      expect(CircleComment.fromJson(_comment(3, parentN: 1))!.parentN, 1);
      for (final bad in <Map<String, Object?>>[
        {..._comment(1), 'n': 0},
        {..._comment(1), 'n': '1'},
        {..._comment(1), 'n': 1.5},
        {..._comment(1), 'n': null},
        {..._comment(2), 'parentN': 0},
        {..._comment(2), 'parentN': '1'},
      ]) {
        expect(CircleComment.fromJson(bad), isNull, reason: '$bad');
      }
    });

    test('壞掉的一則連同它底下的回覆一起略過；編號重複只留第一則', () {
      final comments = parseCircleComments([
        _comment(1),
        _comment(2, body: ''), // 壞掉
        _comment(3, parentN: 2), // 回覆壞掉的那則：接不上
        _comment(4, parentN: 3), // 再往下也接不上
        _comment(5, parentN: 1),
        _comment(5, key: 'dup', parentN: 1), // 編號重複
        _comment(6, parentN: 9), // 回覆對象不在這串裡
        _comment(7, parentN: 7), // 回覆自己
        'not-a-map',
      ]);
      expect(comments.map((c) => c.n), [1, 5]);
      expect(comments.last.key, '$_postKey#w0.5');
    });
  });

  group('串詳情的解析', () {
    test('完整的一串：貼文、留言、功能都讀得到', () {
      final detail = CircleThreadDetail.fromJson(_thread(comments: [
        _comment(1),
        _comment(2, parentN: 1),
      ]))!;
      expect(detail.post.key, _postKey);
      expect(detail.comments.map((c) => c.n), [1, 2]);
      expect(detail.features.circle, isTrue);
    });

    test('貼文壞掉、或 comments 不是陣列：整份壞掉，回 null', () {
      expect(CircleThreadDetail.fromJson(_thread(post: {'kind': 'post'})), isNull);
      expect(CircleThreadDetail.fromJson(_thread(comments: null)), isNull);
      expect(CircleThreadDetail.fromJson(_thread(comments: 'x')), isNull);
    });

    test('沒帶 features：生活圈當成關的', () {
      final detail = CircleThreadDetail.fromJson(_thread(features: null))!;
      expect(detail.features.circle, isFalse);
    });
  });

  group('個人頁的解析', () {
    test('貼文分頁：卡片、貼文、游標；重複的鍵只留第一則', () {
      final page = CircleProfilePage.fromJson(
        _profile(
          items: [_post(), _post(), _post(key: 'c:pb_002:2026-11-26:0')],
          nextCursor: 'c1',
        ),
        CircleProfileTab.posts,
      )!;
      expect(page.card.author.id, 'pb_002');
      expect(page.card.author.handle, 'mimi_bakes03');
      expect(page.card.bio, '台北人，喜歡烤吐司');
      expect(page.card.followers, 1280);
      expect(page.posts.map((p) => p.key), [_postKey, 'c:pb_002:2026-11-26:0']);
      expect(page.replies, isEmpty);
      expect(page.nextCursor, 'c1');
    });

    test('回覆分頁：只收 kind=reply、欄位齊全的；重複的留言鍵只留第一則', () {
      final page = CircleProfilePage.fromJson(
        _profile(tab: 'replies', items: [
          _reply('k1'),
          _reply('k1'),
          {..._reply('k2'), 'kind': 'post'},
          {..._reply('k3'), 'post': {'key': _postKey}},
          {..._reply('k4'), 'comment': null},
          _reply('k5', postKey: 'g:practice_girl_001:2026-11-27:0'),
        ]),
        CircleProfileTab.replies,
      )!;
      expect(page.replies.map((r) => r.comment.key), ['k1', 'k5']);
      expect(page.replies.first.postAuthor.displayName, '阿凱');
      expect(page.replies.first.postBody, '今天的捷運也太擠');
      expect(page.replies.last.postKey, 'g:practice_girl_001:2026-11-27:0');
      expect(page.posts, isEmpty);
    });

    test('卡片壞掉、items 不是陣列、游標型別不對：整份壞掉，回 null', () {
      expect(
        CircleProfilePage.fromJson(
          _profile(card: {'bio': 'x'}),
          CircleProfileTab.posts,
        ),
        isNull,
      );
      expect(
        CircleProfilePage.fromJson(
          {..._profile(), 'items': null},
          CircleProfileTab.posts,
        ),
        isNull,
      );
      for (final cursor in <Object?>[42, '', '  ', true]) {
        expect(
          CircleProfilePage.fromJson(
            _profile(nextCursor: cursor),
            CircleProfileTab.posts,
          ),
          isNull,
          reason: '$cursor',
        );
      }
    });

    test('她的卡片：不收帳號名；追蹤數缺了或負數當 0；空的自介當沒有', () {
      final page = CircleProfilePage.fromJson(
        _profile(card: {'author': _her(), 'bio': '  ', 'followers': -3}),
        CircleProfileTab.posts,
      )!;
      expect(page.card.author.isHer, isTrue);
      expect(page.card.author.handle, isNull);
      expect(page.card.bio, isNull);
      expect(page.card.followers, 0);
    });
  });

  group('fetchPracticeCircleThread', () {
    test('送出 mode、讀取版本與貼文鍵', () async {
      final invoker = _FakeInvoker((_) => _ok(_thread()));
      final api = PracticeChatApiService(invoker: invoker.call);
      final detail = await api.fetchPracticeCircleThread(_postKey);
      expect(detail!.post.key, _postKey);
      expect(invoker.calls.single, {
        'mode': 'practice_circle_thread',
        'readVersion': 2,
        'postKey': _postKey,
      });
    });

    test('404 與壞掉的鍵（400 invalid_post_key）：看不到了，不是連不上', () async {
      for (final response in [
        _notFound,
        const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_post_key'},
        ),
      ]) {
        final api = PracticeChatApiService(
          invoker: _FakeInvoker((_) => response).call,
        );
        await expectLater(
          api.fetchPracticeCircleThread(_postKey),
          throwsA(isA<PracticeCircleNotFoundException>()),
          reason: '${response.status} ${response.data}',
        );
      }
    });

    test('沒有生活圈（400 invalid_mode、features.circle 不是 true）：回 null', () async {
      for (final response in [
        _invalidMode,
        _ok(_thread(features: {'circle': false})),
        _ok(_thread(features: null)),
      ]) {
        final api = PracticeChatApiService(
          invoker: _FakeInvoker((_) => response).call,
        );
        expect(await api.fetchPracticeCircleThread(_postKey), isNull);
      }
    });

    test('其他失敗都丟例外，畫面顯示重試', () async {
      for (final response in <PracticeInvokeResponse>[
        const PracticeInvokeResponse(status: 500, data: {'error': 'x'}),
        const PracticeInvokeResponse(status: 400, data: {'error': 'other'}),
        const PracticeInvokeResponse(status: 401, data: {'error': 'unauthorized'}),
        const PracticeInvokeResponse(status: 200, data: 'not-a-map'),
        _ok(_thread(comments: 'x')),
      ]) {
        final api = PracticeChatApiService(
          invoker: _FakeInvoker((_) => response).call,
        );
        await expectLater(
          api.fetchPracticeCircleThread(_postKey),
          throwsA(isA<PracticeGenerationFailedException>()),
          reason: '${response.status} ${response.data}',
        );
      }
    });
  });

  group('fetchPracticeCircleProfile', () {
    test('送出 mode、帳號、分頁與游標；空的游標不送', () async {
      final invoker = _FakeInvoker((_) => _ok(_profile()));
      final api = PracticeChatApiService(invoker: invoker.call);
      await api.fetchPracticeCircleProfile(
        authorId: 'pb_002',
        tab: CircleProfileTab.replies,
        cursor: 'c1',
      );
      await api.fetchPracticeCircleProfile(
        authorId: 'pb_002',
        tab: CircleProfileTab.posts,
        cursor: '',
      );
      expect(invoker.calls[0], {
        'mode': 'practice_circle_profile',
        'authorId': 'pb_002',
        'tab': 'replies',
        'cursor': 'c1',
      });
      expect(invoker.calls[1], {
        'mode': 'practice_circle_profile',
        'authorId': 'pb_002',
        'tab': 'posts',
      });
    });

    test('404：看不到了；invalid_mode：回 null；其他失敗丟例外', () async {
      Future<CircleProfilePage?> fetch(PracticeInvokeResponse response) =>
          PracticeChatApiService(invoker: _FakeInvoker((_) => response).call)
              .fetchPracticeCircleProfile(
            authorId: 'pb_002',
            tab: CircleProfileTab.posts,
          );
      await expectLater(
        fetch(const PracticeInvokeResponse(
          status: 404,
          data: {'error': 'author_not_found'},
        )),
        throwsA(isA<PracticeCircleNotFoundException>()),
      );
      expect(await fetch(_invalidMode), isNull);
      for (final response in <PracticeInvokeResponse>[
        const PracticeInvokeResponse(status: 500, data: {'error': 'x'}),
        const PracticeInvokeResponse(status: 200, data: 'not-a-map'),
        _ok(_profile(card: {'bio': 'x'})),
      ]) {
        await expectLater(
          fetch(response),
          throwsA(isA<PracticeGenerationFailedException>()),
          reason: '${response.status} ${response.data}',
        );
      }
    });
  });

  group('空白的帳號 id 當成沒登入（#138 主審第 2 輪 P3）', () {
    test('practiceOwnerId：null、空字串、只有空白都是 null；其他原樣', () {
      expect(practiceOwnerId(null), isNull);
      expect(practiceOwnerId(''), isNull);
      expect(practiceOwnerId('   '), isNull);
      expect(practiceOwnerId('user-1'), 'user-1');
    });

    test('feed、串詳情、個人頁拿到空白 id：回沒登入的空內容（owner 是 null）、不打 API',
        () async {
      for (final blank in ['', '  ']) {
        final invoker = _FakeInvoker((_) => _ok(_thread()));
        final container =
            _container(invoker, owner: Stream<String?>.value(blank));
        const query = (tab: CircleFeedTab.forYou, topic: null);
        container.listen(practiceCircleFeedProvider(query), (_, __) {});
        final feed =
            await container.read(practiceCircleFeedProvider(query).future);
        final thread = await _openThread(container);
        final profile = await _openProfile(container);
        expect(feed.owner, isNull, reason: 'feed「$blank」');
        expect(feed.items, isEmpty);
        expect(thread.owner, isNull, reason: 'thread「$blank」');
        expect(thread.detail, isNull);
        expect(profile.owner, isNull, reason: 'profile「$blank」');
        expect(profile.card, isNull);
        expect(invoker.calls, isEmpty);
      }
    });
  });

  group('PracticeCircleThreadNotifier', () {
    test('讀到：帶著是哪個帳號載的；沒登入時回空、不打 API', () async {
      final invoker = _FakeInvoker((_) => _ok(_thread(comments: [_comment(1)])));
      final view = await _openThread(_container(invoker));
      expect(view.owner, 'user-1');
      expect(view.detail!.comments, hasLength(1));
      expect(view.notFound, isFalse);
      expect(view.unavailable, isFalse);

      final anonymous = _FakeInvoker((_) => _ok(_thread()));
      final empty = await _openThread(
        _container(anonymous, owner: Stream<String?>.value(null)),
      );
      expect(empty.owner, isNull);
      expect(empty.detail, isNull);
      expect(anonymous.calls, isEmpty);
    });

    test('404：notFound；沒有生活圈：unavailable；其他失敗：錯誤（畫面給重試）', () async {
      final missing = await _openThread(_container(_FakeInvoker((_) => _notFound)));
      expect(missing.notFound, isTrue);
      expect(missing.detail, isNull);

      final off = await _openThread(_container(_FakeInvoker((_) => _invalidMode)));
      expect(off.unavailable, isTrue);

      final container = _container(_FakeInvoker(
        (_) => const PracticeInvokeResponse(status: 500, data: {'error': 'x'}),
      ));
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      await expectLater(
        container.read(practiceCircleThreadProvider(_postKey).future),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });

    test('下拉重整：重抓同一串；失敗後再試一次成功', () async {
      var fail = true;
      final invoker = _FakeInvoker((_) => fail
          ? const PracticeInvokeResponse(status: 500, data: {'error': 'x'})
          : _ok(_thread(comments: [_comment(1), _comment(2, parentN: 1)])));
      final container = _container(invoker);
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      await expectLater(
        container.read(practiceCircleThreadProvider(_postKey).future),
        throwsA(anything),
      );
      fail = false;
      await container.read(practiceCircleThreadProvider(_postKey).notifier).refresh();
      final view = container.read(practiceCircleThreadProvider(_postKey)).value!;
      expect(view.detail!.comments, hasLength(2));
      expect(invoker.calls, hasLength(2));
    });

    test('A 的下拉重整還沒回來、換成 B 而且 B 先載完：A 最後回來也蓋不掉 B', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final late = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        if (calls == 2) return late.future; // A 的下拉重整
        return _ok(_thread(comments: [
          _comment(1, body: calls == 1 ? 'A 看到的' : 'B 看到的'),
        ]));
      });
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleThreadProvider(_postKey).future);

      final refresh =
          container.read(practiceCircleThreadProvider(_postKey).notifier).refresh();
      await pumpEventQueue();
      owner.add('user-b');
      await pumpEventQueue();
      final b = await container.read(practiceCircleThreadProvider(_postKey).future);
      expect(b.owner, 'user-b');
      expect(b.detail!.comments.single.body, 'B 看到的');

      late.complete(_ok(_thread(comments: [_comment(1, body: 'A 看到的')])));
      await refresh;
      await pumpEventQueue();
      final after = container.read(practiceCircleThreadProvider(_postKey)).value!;
      expect(after.owner, 'user-b');
      expect(after.detail!.comments.single.body, 'B 看到的');
    });

    test('同一個帳號的 token 更新：不重抓；換人才重抓', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final invoker = _FakeInvoker((_) => _ok(_thread()));
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      owner.add('user-1');
      await container.read(practiceCircleThreadProvider(_postKey).future);
      owner.add('user-1');
      await pumpEventQueue();
      expect(invoker.calls, hasLength(1));
      owner.add('user-2');
      await pumpEventQueue();
      final view = await container.read(practiceCircleThreadProvider(_postKey).future);
      expect(view.owner, 'user-2');
      expect(invoker.calls, hasLength(2));
    });
  });

  group('PracticeCircleProfileNotifier', () {
    test('第一頁：卡片與貼文；回覆分頁送 tab=replies、讀回覆', () async {
      final invoker = _FakeInvoker((body) => body['tab'] == 'replies'
          ? _ok(_profile(tab: 'replies', items: [_reply('k1')]))
          : _ok(_profile(items: [_post()], nextCursor: 'c1')));
      final container = _container(invoker);
      final posts = await _openProfile(container);
      expect(posts.owner, 'user-1');
      expect(posts.card!.author.id, 'pb_002');
      expect(posts.posts, hasLength(1));
      expect(posts.hasMore, isTrue);

      final replies = await _openProfile(container, _replies);
      expect(replies.replies.single.comment.key, 'k1');
      expect(replies.hasMore, isFalse);
      expect(invoker.calls.map((c) => c['tab']), ['posts', 'replies']);
    });

    test('404：notFound；沒有生活圈：unavailable；沒登入：空的、不打 API', () async {
      final missing = await _openProfile(_container(_FakeInvoker(
        (_) => const PracticeInvokeResponse(
          status: 404,
          data: {'error': 'author_not_found'},
        ),
      )));
      expect(missing.notFound, isTrue);
      expect(missing.card, isNull);

      final off =
          await _openProfile(_container(_FakeInvoker((_) => _invalidMode)));
      expect(off.unavailable, isTrue);

      final anonymous = _FakeInvoker((_) => _ok(_profile()));
      final empty = await _openProfile(
        _container(anonymous, owner: Stream<String?>.value(null)),
      );
      expect(empty.card, isNull);
      expect(anonymous.calls, isEmpty);
    });

    test('載入更多：接在後面、去掉重複、游標往前；到底後不再打', () async {
      final invoker = _FakeInvoker((body) {
        switch (body['cursor']) {
          case null:
            return _ok(_profile(items: [_post()], nextCursor: 'c1'));
          case 'c1':
            return _ok(_profile(
              items: [_post(), _post(key: 'c:pb_002:2026-11-26:0')],
              nextCursor: 'c2',
            ));
          default:
            return _ok(_profile(items: [_post(key: 'c:pb_002:2026-11-25:0')]));
        }
      });
      final container = _container(invoker);
      await _openProfile(container);
      final notifier = container.read(practiceCircleProfileProvider(_posts).notifier);
      await notifier.loadMore();
      await notifier.loadMore();
      await notifier.loadMore();
      final state = container.read(practiceCircleProfileProvider(_posts)).value!;
      expect(state.posts.map((p) => p.key), [
        _postKey,
        'c:pb_002:2026-11-26:0',
        'c:pb_002:2026-11-25:0',
      ]);
      expect(state.hasMore, isFalse);
      expect(invoker.calls.map((c) => c['cursor']), [null, 'c1', 'c2']);
      expect(state.card!.author.id, 'pb_002', reason: '卡片留著第一頁的');
    });

    test('載入更多失敗：已經載到的留著、標記失敗；再試一次成功', () async {
      var fail = true;
      final invoker = _FakeInvoker((body) {
        if (body['cursor'] == null) {
          return _ok(_profile(items: [_post()], nextCursor: 'c1'));
        }
        return fail
            ? const PracticeInvokeResponse(status: 500, data: {'error': 'x'})
            : _ok(_profile(items: [_post(key: 'c:pb_002:2026-11-26:0')]));
      });
      final container = _container(invoker);
      await _openProfile(container);
      final notifier = container.read(practiceCircleProfileProvider(_posts).notifier);
      await notifier.loadMore();
      var state = container.read(practiceCircleProfileProvider(_posts)).value!;
      expect(state.posts, hasLength(1));
      expect(state.loadMoreFailed, isTrue);
      expect(state.loadingMore, isFalse);
      expect(state.nextCursor, 'c1');

      fail = false;
      await notifier.loadMore(manual: true);
      state = container.read(practiceCircleProfileProvider(_posts)).value!;
      expect(state.posts, hasLength(2));
      expect(state.loadMoreFailed, isFalse);
    });

    test('載入更多時帳號看不到了（404）或生活圈關了：照實轉成 notFound／unavailable',
        () async {
      for (final (response, notFound) in [
        (
          const PracticeInvokeResponse(
            status: 404,
            data: {'error': 'author_not_found'},
          ),
          true,
        ),
        (_invalidMode, false),
      ]) {
        final invoker = _FakeInvoker((body) => body['cursor'] == null
            ? _ok(_profile(items: [_post()], nextCursor: 'c1'))
            : response);
        final container = _container(invoker);
        await _openProfile(container);
        await container.read(practiceCircleProfileProvider(_posts).notifier).loadMore();
        final state = container.read(practiceCircleProfileProvider(_posts)).value!;
        expect(state.notFound, notFound);
        expect(state.unavailable, !notFound);
        expect(state.owner, 'user-1');
        expect(state.posts, isEmpty);
      }
    });

    test('下拉重整時還在路上的「載入更多」回來就丟掉，不接到新的第一頁後面', () async {
      final slow = Completer<PracticeInvokeResponse>();
      final invoker = _FakeInvoker((body) => body['cursor'] == null
          ? _ok(_profile(items: [_post()], nextCursor: 'c1'))
          : slow.future);
      final container = _container(invoker);
      await _openProfile(container);
      final notifier = container.read(practiceCircleProfileProvider(_posts).notifier);
      final loading = notifier.loadMore();
      await pumpEventQueue();
      await notifier.refresh();
      slow.complete(_ok(_profile(items: [_post(key: 'c:pb_002:2026-11-20:0')])));
      await loading;
      final state = container.read(practiceCircleProfileProvider(_posts)).value!;
      expect(state.posts.map((p) => p.key), [_postKey]);
      expect(state.nextCursor, 'c1');
    });

    test('連續 3 次沒有新的：暫停自動載入，點一下才再讀；游標繞回當作到底', () async {
      final invoker = _FakeInvoker((body) {
        switch (body['cursor']) {
          case null:
            return _ok(_profile(items: [_post()], nextCursor: 'c1'));
          case 'c1':
            return _ok(_profile(items: [_post()], nextCursor: 'c2'));
          case 'c2':
            return _ok(_profile(items: const [], nextCursor: 'c3'));
          case 'c3':
            return _ok(_profile(items: const [], nextCursor: 'c4'));
          default:
            return _ok(_profile(items: const [], nextCursor: 'c1'));
        }
      });
      final container = _container(invoker);
      await _openProfile(container);
      final notifier = container.read(practiceCircleProfileProvider(_posts).notifier);
      for (var i = 0; i < 4; i++) {
        await notifier.loadMore();
      }
      var state = container.read(practiceCircleProfileProvider(_posts)).value!;
      expect(state.autoLoadPaused, isTrue);
      expect(invoker.calls.map((c) => c['cursor']), [null, 'c1', 'c2', 'c3']);

      await notifier.loadMore(manual: true);
      state = container.read(practiceCircleProfileProvider(_posts)).value!;
      expect(invoker.calls.last['cursor'], 'c4');
      expect(state.hasMore, isFalse, reason: 'c4 回到讀過的 c1：當作到底');
    });

    test('換帳號時還在路上的「載入更多」回來就丟掉，不接到 B 的第一頁後面', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final slow = Completer<PracticeInvokeResponse>();
      final invoker = _FakeInvoker((body) => body['cursor'] == 'a1'
          ? slow.future
          : _ok(_profile(
              items: [_post(key: 'c:pb_002:2026-11-27:0')],
              nextCursor: 'a1',
            )));
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleProfileProvider(_posts), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleProfileProvider(_posts).future);
      final loading =
          container.read(practiceCircleProfileProvider(_posts).notifier).loadMore();
      await pumpEventQueue();

      owner.add('user-b');
      await pumpEventQueue();
      final b = await container.read(practiceCircleProfileProvider(_posts).future);
      expect(b.owner, 'user-b');

      slow.complete(_ok(_profile(items: [_post(key: 'c:pb_002:2026-11-01:0')])));
      await loading;
      await pumpEventQueue();
      final after = container.read(practiceCircleProfileProvider(_posts)).value!;
      expect(after.owner, 'user-b');
      expect(after.posts.map((p) => p.key), ['c:pb_002:2026-11-27:0']);
      expect(after.loadingMore, isFalse);
      expect(after.nextCursor, 'a1');
    });

    test('換帳號：A 的晚回應蓋不掉 B，B 讀自己的第一頁', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final late = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        if (calls == 2) return late.future;
        return _ok(_profile(items: [
          _post(key: calls == 1 ? 'c:pb_002:2026-11-27:0' : 'c:pb_002:2026-11-26:0'),
        ]));
      });
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleProfileProvider(_posts), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleProfileProvider(_posts).future);
      final refresh =
          container.read(practiceCircleProfileProvider(_posts).notifier).refresh();
      await pumpEventQueue();
      owner.add('user-b');
      await pumpEventQueue();
      final b = await container.read(practiceCircleProfileProvider(_posts).future);
      expect(b.owner, 'user-b');

      late.complete(_ok(_profile(items: [_post(key: 'c:pb_002:2026-11-01:0')])));
      await refresh;
      await pumpEventQueue();
      final after = container.read(practiceCircleProfileProvider(_posts)).value!;
      expect(after.owner, 'user-b');
      expect(after.posts.map((p) => p.key), ['c:pb_002:2026-11-26:0']);
    });
  });

  group('第一次載入還沒回來就重整（#141 主審 P2）', () {
    test('串詳情：不另外打一次，等它回來；它失敗就是錯誤，之後重試才打第二次', () async {
      final first = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        return calls == 1
            ? first.future
            : _ok(_thread(comments: [_comment(1, body: '第二次')]));
      });
      final container = _container(invoker);
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      await pumpEventQueue();
      expect(invoker.calls, hasLength(1));

      final notifier = container.read(practiceCircleThreadProvider(_postKey).notifier);
      final refreshing = notifier.refresh();
      await pumpEventQueue();
      expect(invoker.calls, hasLength(1), reason: '第一次還在路上：不另外打一次');

      first.complete(
        const PracticeInvokeResponse(status: 500, data: {'error': 'x'}),
      );
      await refreshing;
      expect(container.read(practiceCircleThreadProvider(_postKey)).hasError, isTrue);
      expect(invoker.calls, hasLength(1));

      await notifier.refresh();
      expect(invoker.calls, hasLength(2));
      expect(
        container.read(practiceCircleThreadProvider(_postKey)).value!.detail!.comments.single.body,
        '第二次',
      );
    });

    test('換帳號時兩次載入都還在路上：舊的那次先回來，重整照樣等新的那次', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final a = Completer<PracticeInvokeResponse>();
      final b = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        if (calls == 1) return a.future;
        if (calls == 2) return b.future;
        return _ok(_thread(comments: [_comment(1, body: '多打的一次')]));
      });
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      owner.add('user-a');
      await pumpEventQueue();
      owner.add('user-b');
      await pumpEventQueue();
      expect(invoker.calls, hasLength(2));

      // 舊帳號那次晚回來：Riverpod 已經不理它，但不能讓「載入中」的標記跟著被清掉。
      a.complete(_ok(_thread(comments: [_comment(1, body: 'A 看到的')])));
      await pumpEventQueue();
      final refreshing =
          container.read(practiceCircleThreadProvider(_postKey).notifier).refresh();
      await pumpEventQueue();
      expect(invoker.calls, hasLength(2), reason: '新帳號那次還在路上：不另外打一次');

      b.complete(_ok(_thread(comments: [_comment(1, body: 'B 看到的')])));
      await refreshing;
      final view = container.read(practiceCircleThreadProvider(_postKey)).value!;
      expect(view.owner, 'user-b');
      expect(view.detail!.comments.single.body, 'B 看到的');
    });

    test('同一個 frame 裡剛換帳號、還沒重建就重整：先跑完重建，不另外打一次（預審 P3）', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final invoker = _FakeInvoker((_) => _ok(_thread()));
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleThreadProvider(_postKey).future);
      // 畫面拿的是 build 時的 notifier.refresh：換帳號之前就拿到了。
      final notifier = container.read(practiceCircleThreadProvider(_postKey).notifier);

      owner.add('user-b');
      // 只跑 microtask：換帳號的事件送到了、provider 已經過期，但重建排在下一輪事件迴圈。
      for (var i = 0; i < 5; i++) {
        await Future<void>.microtask(() {});
      }
      expect(invoker.calls, hasLength(1), reason: '還沒重建');

      await notifier.refresh();
      expect(invoker.calls, hasLength(2), reason: '只有新帳號的那一次，重整不另外打');
      expect(
        container.read(practiceCircleThreadProvider(_postKey)).value!.owner,
        'user-b',
      );
    });

    test('重整在等第一次載入時離開畫面：重整照樣結束，不會一直轉', () async {
      final first = Completer<PracticeInvokeResponse>();
      final invoker = _FakeInvoker((_) => first.future);
      final container = _container(invoker);
      final sub = container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      await pumpEventQueue();
      final refreshing =
          container.read(practiceCircleThreadProvider(_postKey).notifier).refresh();
      sub.close(); // 最後一個監聽者離開：autoDispose 會把它丟掉
      await pumpEventQueue();
      first.complete(_ok(_thread()));
      await refreshing.timeout(const Duration(seconds: 2));
      expect(invoker.calls, hasLength(1));
    });

    test('個人頁：不另外打一次，等它回來；它成功就顯示它', () async {
      final first = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        return calls == 1
            ? first.future
            : _ok(_profile(items: [_post(key: 'c:pb_002:2026-11-28:0')]));
      });
      final container = _container(invoker);
      container.listen(practiceCircleProfileProvider(_posts), (_, __) {});
      await pumpEventQueue();

      final notifier = container.read(practiceCircleProfileProvider(_posts).notifier);
      final refreshing = notifier.refresh();
      await pumpEventQueue();
      expect(invoker.calls, hasLength(1), reason: '第一次還在路上：不另外打一次');

      first.complete(_ok(_profile(items: [_post(key: 'c:pb_002:2026-11-27:1')])));
      await refreshing;
      expect(
        container.read(practiceCircleProfileProvider(_posts)).value!.posts.map((p) => p.key),
        ['c:pb_002:2026-11-27:1'],
      );

      await notifier.refresh();
      expect(invoker.calls, hasLength(2));
      expect(
        container.read(practiceCircleProfileProvider(_posts)).value!.posts.map((p) => p.key),
        ['c:pb_002:2026-11-28:0'],
      );
    });
  });

  group('網址參數的格式（#141 主審 P3）', () {
    test('貼文鍵：同 server 的格式，日期要是真的日期', () {
      for (final key in [
        'c:pb_002:2026-11-27:1',
        'g:practice_girl_001:2026-11-27:0',
        'c:city_food:2024-02-29:1',
      ]) {
        expect(isCirclePostKey(key), isTrue, reason: key);
      }
      for (final key in [
        'bogus',
        '',
        'c:pb_002:2026-02-30:1', // 沒有 2 月 30 日
        'c:pb_002:2026-13-01:1',
        'c:pb_002:2026-11-27:2', // 一天只有 0、1 兩格
        'x:pb_002:2026-11-27:1',
        'c:PB_002:2026-11-27:1',
        'c:pb 002:2026-11-27:1',
        'c:pb_002:2026-11-27:1#w0.1', // 留言鍵不是貼文鍵
        'c:../bad:2026-11-27:1',
        ' c:pb_002:2026-11-27:1',
      ]) {
        expect(isCirclePostKey(key), isFalse, reason: key);
      }
    });

    test('帳號 id：路人 pb_…、城市帳號 city_…、她 practice_girl_…；不限位數', () {
      for (final id in [
        'pb_002',
        'pb_1024', // 名冊以後多到四位數也打得開（預審 P3）
        'city_food',
        'city_weather',
        'practice_girl_001',
      ]) {
        expect(isCircleAuthorId(id), isTrue, reason: id);
      }
      for (final id in [
        'bogus',
        '',
        '../bad',
        'pb_',
        'pb_x1',
        'PB_002',
        'city_',
        'city_../x',
        'practice_girl_',
        'pb_002&tab=replies',
      ]) {
        expect(isCircleAuthorId(id), isFalse, reason: id);
      }
    });
  });

  group('留言樹的攤平', () {
    test('第一層照編號；底下照深度優先；第三層以後攤平並標回覆對象；接不上的不顯示', () {
      final groups = circleCommentGroups([
        _c(6, parentN: 1),
        _c(2),
        _c(1, name: '阿凱'),
        _c(3, parentN: 1, name: '米米'),
        _c(4, parentN: 3, name: '小魚'),
        _c(5, parentN: 4),
        _c(7, parentN: 99),
      ]);
      expect(groups.map((g) => g.root.comment!.n), [1, 2]);
      final rows = groups.first.replies;
      expect(rows.map((r) => r.entry.comment!.n), [3, 4, 5, 6]);
      expect(rows.every((r) => r.depth == 1), isTrue);
      expect(rows[0].replyToName, isNull, reason: '第二層縮排一次就讀得出在回誰');
      expect(rows[1].replyToName, '米米');
      expect(rows[2].replyToName, '小魚');
      expect(rows[3].replyToName, isNull);
      expect(groups.last.replies, isEmpty);
      expect(groups.any((g) => g.hasBranch), isFalse);
    });

    test('編號重複或繞圈的壞資料：每個編號只放一次，不會無限遞迴', () {
      final groups = circleCommentGroups([
        _c(1),
        _c(2, parentN: 1),
        _c(1, parentN: 2), // 跟第一層同號、又回覆第二層
        _c(3, parentN: 3), // 回覆自己
      ]);
      expect(groups.map((g) => g.root.comment!.n), [1]);
      expect(groups.single.replies.map((r) => r.entry.comment!.n), [2]);
    });
  });

  group('私訊按鈕（個人頁的「私訊她」與貼文的 ✈︎ 共用）', () {
    test('只有 server 說可以、而且在圖鑑裡的她', () {
      CircleAuthor author(CircleAuthorKind kind, {bool canDm = true}) =>
          CircleAuthor(
            kind: kind,
            id: 'practice_girl_001',
            displayName: '她',
            canDm: canDm,
          );
      const ids = {'practice_girl_001'};
      expect(circleAuthorShowsDm(author(CircleAuthorKind.her), ids), isTrue);
      expect(
        circleAuthorShowsDm(author(CircleAuthorKind.her), const {}),
        isFalse,
      );
      expect(
        circleAuthorShowsDm(author(CircleAuthorKind.her, canDm: false), ids),
        isFalse,
      );
      expect(
        circleAuthorShowsDm(author(CircleAuthorKind.passerby), ids),
        isFalse,
      );
    });
  });

  // ── 新版讀取（「她們的動態」載入優化 PR-4：B06、B07、B09 的 App 部分，第 5 節的補查）────────
  group('串詳情的新版讀取、補查與重試（載入優化 PR-4）', () {
    /// 新版讀取的回應：最外層帶 `readVersion`，還在等第一波留言時再帶 `refreshAfterMs`。
    Map<String, Object?> v2(
      Map<String, Object?> body, {
      Object? refreshAfterMs,
      Object? readVersion = 2,
    }) =>
        {
          ...body,
          if (readVersion != null) 'readVersion': readVersion,
          if (refreshAfterMs != null) 'refreshAfterMs': refreshAfterMs,
        };

    Map<String, Object?> pendingPost() => {
          ..._post(),
          'thread': {'status': 'pending', 'preview': [], 'myBranchCount': 0},
        };

    const formalMode = 'practice_circle_thread';
    const pureMode = 'practice_circle_thread_read';
    const fail = PracticeInvokeResponse(status: 500, data: {'error': 'x'});

    /// 正式開啟依序回 [formal]（用完就一直失敗），純讀取回 [pure]。
    _FakeInvoker server({
      List<FutureOr<PracticeInvokeResponse> Function()> formal = const [],
      FutureOr<PracticeInvokeResponse> Function()? pure,
    }) {
      final queue = [...formal];
      return _FakeInvoker((body) {
        if (body['mode'] == pureMode) {
          return pure == null ? _invalidMode : pure();
        }
        return queue.isEmpty ? fail : queue.removeAt(0)();
      });
    }

    List<Object?> modesOf(_FakeInvoker invoker) =>
        invoker.calls.map((c) => c['mode']).toList();

    AsyncValue<CircleThreadView> threadOf(ProviderContainer container) =>
        container.read(practiceCircleThreadProvider(_postKey));

    PracticeCircleThreadNotifier notifierOf(ProviderContainer container) =>
        container.read(practiceCircleThreadProvider(_postKey).notifier);

    test('B07：等待的範圍與版本同動態', () {
      expect(
        CircleThreadDetail.fromJson(v2(_thread(), refreshAfterMs: 4300))!
            .refreshAfterMs,
        4300,
      );
      for (final bad in <Object>[0, 2999, 12001, 4600.5, '4600']) {
        final detail =
            CircleThreadDetail.fromJson(v2(_thread(), refreshAfterMs: bad))!;
        expect(detail.readVersion, 2, reason: '$bad');
        expect(detail.refreshAfterMs, isNull, reason: '$bad');
      }
      for (final version in <Object?>[null, '2', 3]) {
        final detail = CircleThreadDetail.fromJson(
          v2(_thread(), readVersion: version, refreshAfterMs: 4300),
        )!;
        expect(detail.readVersion, isNull, reason: '$version');
        expect(detail.refreshAfterMs, isNull, reason: '$version');
      }
    });

    test('純讀取：送 practice_circle_thread_read、readVersion 2 與貼文鍵', () async {
      final invoker = _FakeInvoker((_) => _ok(v2(_thread())));
      final api = PracticeChatApiService(invoker: invoker.call);
      final read = await api.readPracticeCircleThread(_postKey);
      expect(invoker.calls.single, {
        'mode': pureMode,
        'readVersion': 2,
        'postKey': _postKey,
      });
      expect(
        (read as CirclePureReadOk<CircleThreadDetail>).value.post.key,
        _postKey,
      );
    });

    test('B06：純讀取不支援（invalid_mode、invalid_read_version、沒確認版本、生活圈不是 true）回「不支援」，不是 null',
        () async {
      for (final response in <PracticeInvokeResponse>[
        _invalidMode,
        const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_read_version'},
        ),
        _ok(_thread()),
        _ok(v2(_thread(features: {'circle': false}))),
        _ok(v2(_thread(features: null))),
      ]) {
        final api = PracticeChatApiService(
          invoker: _FakeInvoker((_) => response).call,
        );
        expect(
          await api.readPracticeCircleThread(_postKey),
          isA<CirclePureReadUnsupported<CircleThreadDetail>>(),
          reason: '${response.status} ${response.data}',
        );
      }
    });

    test('純讀取：404 與壞掉的鍵是看不到了；其他失敗丟例外', () async {
      for (final response in [
        _notFound,
        const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_post_key'},
        ),
      ]) {
        await expectLater(
          PracticeChatApiService(invoker: _FakeInvoker((_) => response).call)
              .readPracticeCircleThread(_postKey),
          throwsA(isA<PracticeCircleNotFoundException>()),
          reason: '${response.status} ${response.data}',
        );
      }
      for (final response in <PracticeInvokeResponse>[
        fail,
        const PracticeInvokeResponse(status: 400, data: {'error': 'other'}),
        const PracticeInvokeResponse(status: 200, data: 'not-a-map'),
        _ok(v2(_thread(comments: 'x'))),
      ]) {
        await expectLater(
          PracticeChatApiService(invoker: _FakeInvoker((_) => response).call)
              .readPracticeCircleThread(_postKey),
          throwsA(isA<PracticeGenerationFailedException>()),
          reason: '${response.status} ${response.data}',
        );
      }
    });

    test('B09：正式開啟成功之前的重試都送正式模式；成功之後的重試送純讀取', () async {
      // 第一次開啟逾時、重試又逾時、再重試成功；之後下拉重整失敗，再按錯誤畫面的重試。
      final invoker = server(
        formal: [
          () => throw TimeoutException('slow'),
          () => throw TimeoutException('slow'),
          () => _ok(v2(_thread())),
          () => fail,
        ],
        pure: () => _ok(v2(_thread(comments: [_comment(1)]))),
      );
      final container = _container(invoker);
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      await expectLater(
        container.read(practiceCircleThreadProvider(_postKey).future),
        throwsA(anything),
      );
      await notifierOf(container).retry();
      expect(threadOf(container).hasError, isTrue);
      await notifierOf(container).retry();
      expect(threadOf(container).value!.detail, isNotNull);
      await notifierOf(container).refresh();
      expect(threadOf(container).hasError, isTrue);
      await notifierOf(container).retry();
      expect(threadOf(container).hasError, isFalse);
      expect(threadOf(container).value!.detail!.comments.single.n, 1);
      expect(modesOf(invoker), [
        formalMode,
        formalMode,
        formalMode,
        formalMode,
        pureMode,
      ]);
    });

    test('B09：正式開啟收到舊版回應（沒確認版本）：之後的重試照樣送正式模式', () async {
      final invoker = server(
        formal: [() => _ok(_thread()), () => fail, () => _ok(_thread())],
        pure: () => _ok(v2(_thread())),
      );
      final container = _container(invoker);
      await _openThread(container);
      await notifierOf(container).refresh();
      await notifierOf(container).retry();
      expect(threadOf(container).value!.detail, isNotNull);
      expect(modesOf(invoker), [formalMode, formalMode, formalMode]);
    });

    test('B06：成功之後的重試遇到不支援：這一次改送正式開啟；它是舊版回應，之後就一直送正式模式', () async {
      final invoker = server(
        formal: [
          () => _ok(v2(_thread())),
          () => fail,
          () => _ok(_thread(comments: [_comment(1)])),
          () => fail,
          () => _ok(_thread()),
        ],
        pure: () => _invalidMode,
      );
      final container = _container(invoker);
      await _openThread(container);
      await notifierOf(container).refresh();
      await notifierOf(container).retry();
      final view = threadOf(container);
      expect(view.hasError, isFalse);
      expect(view.value!.unavailable, isFalse, reason: '純讀取不支援不是生活圈關了');
      expect(view.value!.detail!.comments.single.n, 1);
      await notifierOf(container).refresh();
      await notifierOf(container).retry();
      expect(modesOf(invoker), [
        formalMode,
        formalMode,
        pureMode,
        formalMode,
        formalMode,
        formalMode,
      ]);
    });

    test('成功之後的重試說看不到了（404）：照實說看不到', () async {
      final invoker = server(
        formal: [() => _ok(v2(_thread())), () => fail],
        pure: () => _notFound,
      );
      final container = _container(invoker);
      await _openThread(container);
      await notifierOf(container).refresh();
      await notifierOf(container).retry();
      expect(threadOf(container).value!.notFound, isTrue);
      expect(threadOf(container).value!.detail, isNull);
    });

    test('換了帳號：新帳號還沒確認過新版讀取，重試照正式模式', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final invoker = server(
        formal: [
          () => _ok(v2(_thread())),
          () => fail,
          () => _ok(v2(_thread())),
        ],
        pure: () => _ok(v2(_thread())),
      );
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleThreadProvider(_postKey).future);
      owner.add('user-b');
      await pumpEventQueue();
      expect(threadOf(container).hasError, isTrue);

      await notifierOf(container).retry();
      expect(threadOf(container).value!.owner, 'user-b');
      expect(modesOf(invoker), [formalMode, formalMode, formalMode]);
    });

    test('pending、帶了等待：收下；補查純讀一次、換成新的內容，之後不再補查', () async {
      final invoker = server(
        formal: [
          () => _ok(v2(_thread(post: pendingPost()), refreshAfterMs: 4300)),
          () => _ok(v2(_thread(post: pendingPost()), refreshAfterMs: 4300)),
        ],
        pure: () => _ok(v2(_thread(comments: [_comment(1)]))),
      );
      final container = _container(invoker);
      final first = await _openThread(container);
      expect(first.refreshAfterMs, 4300);

      await notifierOf(container).autoRefresh(owner: 'user-1');
      final next = threadOf(container).value!;
      expect(next.detail!.comments.single.n, 1);
      expect(next.refreshAfterMs, isNull);
      expect(invoker.calls.last, {
        'mode': pureMode,
        'readVersion': 2,
        'postKey': _postKey,
      });

      await notifierOf(container).autoRefresh(owner: 'user-1');
      await notifierOf(container).refresh();
      expect(threadOf(container).value!.refreshAfterMs, isNull,
          reason: '下拉重整回來還是 pending、帶等待，這次進入也不再收');
      expect(modesOf(invoker), [formalMode, pureMode, formalMode]);
    });

    test('不是 pending、或舊版回應：不收等待，也不補查', () async {
      for (final body in <Map<String, Object?>>[
        v2(_thread(), refreshAfterMs: 4300),
        {..._thread(post: pendingPost()), 'refreshAfterMs': 4300},
      ]) {
        final invoker = server(
          formal: [() => _ok(body)],
          pure: () => _ok(v2(_thread())),
        );
        final container = _container(invoker);
        final view = await _openThread(container);
        expect(view.refreshAfterMs, isNull, reason: '$body');
        await notifierOf(container).autoRefresh(owner: 'user-1');
        expect(modesOf(invoker), [formalMode], reason: '$body');
      }
    });

    test('補查讀不到、說看不到了、不支援：畫面上的內容照舊，只是不再等', () async {
      for (final failure in <FutureOr<PracticeInvokeResponse> Function()>[
        () => fail,
        () => throw TimeoutException('slow'),
        () => _notFound,
        () => _invalidMode,
      ]) {
        final invoker = server(
          formal: [
            () => _ok(v2(
                  _thread(post: pendingPost(), comments: [_comment(1)]),
                  refreshAfterMs: 4300,
                )),
          ],
          pure: failure,
        );
        final container = _container(invoker);
        await _openThread(container);
        await notifierOf(container).autoRefresh(owner: 'user-1');
        final view = threadOf(container);
        expect(view.hasError, isFalse);
        expect(view.value!.notFound, isFalse);
        expect(view.value!.unavailable, isFalse);
        expect(view.value!.detail!.comments.single.n, 1);
        expect(view.value!.refreshAfterMs, isNull);
      }
    });

    test('補查遇到不支援之後：錯誤畫面的重試回到正式模式', () async {
      final invoker = server(
        formal: [
          () => _ok(v2(_thread(post: pendingPost()), refreshAfterMs: 4300)),
          () => fail,
          () => _ok(_thread()),
        ],
        pure: () => _invalidMode,
      );
      final container = _container(invoker);
      await _openThread(container);
      await notifierOf(container).autoRefresh(owner: 'user-1');
      await notifierOf(container).refresh();
      await notifierOf(container).retry();
      expect(modesOf(invoker), [formalMode, pureMode, formalMode, formalMode]);
    });

    test('取消（進背景、被蓋住、下拉重整）：拿掉等待，之後不補查', () async {
      final invoker = server(
        formal: [
          () => _ok(v2(_thread(post: pendingPost()), refreshAfterMs: 4300)),
        ],
        pure: () => _ok(v2(_thread())),
      );
      final container = _container(invoker);
      await _openThread(container);
      notifierOf(container).cancelAutoRefresh();
      expect(threadOf(container).value!.refreshAfterMs, isNull);
      await notifierOf(container).autoRefresh(owner: 'user-1');
      expect(modesOf(invoker), [formalMode]);
    });

    test('等的期間下拉重整：晚回來的補查結果丟掉', () async {
      final late = Completer<PracticeInvokeResponse>();
      final invoker = server(
        formal: [
          () => _ok(v2(_thread(post: pendingPost()), refreshAfterMs: 4300)),
          () => _ok(v2(_thread(comments: [_comment(2)]))),
        ],
        pure: () => late.future,
      );
      final container = _container(invoker);
      await _openThread(container);
      final auto = notifierOf(container).autoRefresh(owner: 'user-1');
      await notifierOf(container).refresh();
      late.complete(_ok(v2(_thread(comments: [_comment(1)]))));
      await auto;
      expect(threadOf(container).value!.detail!.comments.single.n, 2);
    });

    test('重試的純讀取還在路上就換了帳號、晚回不支援：不替新帳號多送正式開啟，也不清新帳號的確認（#217 主審第 1 輪 P1）',
        () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final late = Completer<PracticeInvokeResponse>();
      var pureCalls = 0;
      final invoker = server(
        formal: [
          () => _ok(v2(_thread())), // A 開啟：確認新版讀取
          () => fail, // A 下拉重整失敗
          () => _ok(v2(_thread(comments: [_comment(2)]))), // 換到 B：重建時的正式開啟
          () => fail, // B 下拉重整失敗
        ],
        pure: () {
          pureCalls++;
          if (pureCalls == 1) return late.future; // A 的重試
          return _ok(v2(_thread(comments: [_comment(3)]))); // B 的重試
        },
      );
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleThreadProvider(_postKey).future);
      await notifierOf(container).refresh();
      expect(threadOf(container).hasError, isTrue);

      final retry = notifierOf(container).retry();
      await pumpEventQueue();
      expect(modesOf(invoker), [formalMode, formalMode, pureMode]);
      owner.add('user-b');
      await pumpEventQueue();
      expect(threadOf(container).value!.owner, 'user-b');

      late.complete(_invalidMode);
      await retry;
      await pumpEventQueue();
      expect(
        modesOf(invoker),
        [formalMode, formalMode, pureMode, formalMode],
        reason: 'B 只收到重建時的那一次正式開啟',
      );
      expect(threadOf(container).value!.owner, 'user-b');
      expect(threadOf(container).value!.detail!.comments.single.n, 2);

      // A 晚回的不支援沒有清掉 B 的確認：B 之後的重試照樣只純讀。
      await notifierOf(container).refresh();
      await notifierOf(container).retry();
      expect(modesOf(invoker).sublist(4), [formalMode, pureMode]);
      expect(threadOf(container).value!.detail!.comments.single.n, 3);
    });

    test('重試的純讀取還在路上又下拉重整、晚回不支援：不再多送一次正式開啟（#217 主審第 1 輪 P1）', () async {
      final late = Completer<PracticeInvokeResponse>();
      final invoker = server(
        formal: [
          () => _ok(v2(_thread())),
          () => fail,
          () => _ok(v2(_thread(comments: [_comment(2)]))),
        ],
        pure: () => late.future,
      );
      final container = _container(invoker);
      await _openThread(container);
      await notifierOf(container).refresh();
      final retry = notifierOf(container).retry();
      await pumpEventQueue();
      await notifierOf(container).refresh();
      late.complete(_invalidMode);
      await retry;
      await pumpEventQueue();
      expect(modesOf(invoker), [formalMode, formalMode, pureMode, formalMode]);
      expect(threadOf(container).value!.detail!.comments.single.n, 2);
    });

    test('登出再登入同一個帳號、這次的正式開啟失敗：重試照正式模式，不沿用上一次登入的確認（#217 主審第 1 輪）',
        () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final invoker = server(
        formal: [
          () => _ok(v2(_thread())),
          () => fail,
          () => _ok(v2(_thread())),
        ],
        pure: () => _ok(v2(_thread())),
      );
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleThreadProvider(_postKey).future);
      owner.add(null);
      await pumpEventQueue();
      owner.add('user-a');
      await pumpEventQueue();
      expect(threadOf(container).hasError, isTrue);

      await notifierOf(container).retry();
      expect(threadOf(container).hasError, isFalse);
      expect(modesOf(invoker), [formalMode, formalMode, formalMode]);
    });

    test('上一次登入的正式開啟晚回來、確認了新版：不算這一次登入的確認（#217 主審第 1 輪）', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final late = Completer<PracticeInvokeResponse>();
      final invoker = server(
        formal: [
          () => _ok(_thread()), // 第一次開啟：舊版回應
          () => late.future, // 下拉重整：還在路上
          () => fail, // 登出再登入之後的正式開啟失敗
          () => _ok(v2(_thread())), // 重試
        ],
        pure: () => _ok(v2(_thread())),
      );
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleThreadProvider(_postKey).future);
      final refresh = notifierOf(container).refresh();
      await pumpEventQueue();
      owner.add(null);
      await pumpEventQueue();
      owner.add('user-a');
      await pumpEventQueue();
      expect(threadOf(container).hasError, isTrue);

      late.complete(_ok(v2(_thread())));
      await refresh;
      await notifierOf(container).retry();
      expect(threadOf(container).hasError, isFalse);
      expect(
        modesOf(invoker),
        [formalMode, formalMode, formalMode, formalMode],
      );
    });

    test('補查還在路上時換了帳號、這一頁也同時關了：晚回的失敗不會把丟掉的 provider 重建起來、替新帳號送正式開啟（#217 主審第 1 輪 P1）',
        () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final late = Completer<PracticeInvokeResponse>();
      final invoker = server(
        formal: [
          () => _ok(v2(_thread(post: pendingPost()), refreshAfterMs: 4300)),
        ],
        pure: () => late.future,
      );
      final container = _container(invoker, owner: owner.stream);
      final sub = container.listen(
        practiceCircleThreadProvider(_postKey),
        (_, __) {},
      );
      owner.add('user-a');
      await container.read(practiceCircleThreadProvider(_postKey).future);
      final auto = notifierOf(container).autoRefresh(owner: 'user-a');
      await pumpEventQueue();
      expect(modesOf(invoker), [formalMode, pureMode]);

      // 換帳號的同一刻這一頁也關了：provider 還沒重建就被丟掉。
      owner.add('user-b');
      sub.close();
      await pumpEventQueue();

      late.complete(fail);
      await auto;
      await pumpEventQueue();
      expect(modesOf(invoker), [formalMode, pureMode]);
    });
  });
}
