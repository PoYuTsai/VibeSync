// 生活圈的按讚（規格 7.1、14.3，PR-8a）。
//
// 這幾條釘的是按讚「安靜地錯」的形狀：
// - 按讚的 429 被當成付費牆、上限被當成成功、server 沒開按讚時還出現愛心。
// - 快速連點時兩個請求同時在路上（server 先讀再寫、取消直接寫，順序可能顛倒）。
// - 沒按成功卻停在按過的樣子；換帳號後前一個帳號的請求寫進新帳號。
// - server 開了按讚、這則也收按讚才出現愛心；其他時候讚數照舊只顯示。
//
// 只換掉最外層的網路呼叫與登入身分，中間的 provider、notifier、API 對應都是產品程式碼。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:supabase_flutter/supabase_flutter.dart' show FunctionException;

import 'package:vibesync/core/theme/app_colors.dart';
import 'package:vibesync/app/routes.dart'
    show buildPracticeCircleProfileScreen, buildPracticeCircleThreadScreen;
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_likes_provider.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_intro_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_profile_screen.dart'
    show CircleProfileReplyTile;
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_feed_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_comment_tree.dart'
    show CircleCommentTree;
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_post_tile.dart';

const _postKey = 'c:pb_002:2026-12-02:0';
const _commentKey = '$_postKey#w0.1';

Map<String, Object?> _author({String id = 'pb_002', String name = '米米'}) => {
      'kind': 'passerby',
      'id': id,
      'displayName': name,
      'handle': 'mimi_bakes03',
      // 不帶 assetId：測試不讀打包的圖，退回字加漸層。
      'avatar': const {
        'assetId': null,
        'glyph': '米',
        'a': '#FFD27A',
        'b': '#FF9F43'
      },
      'canDm': false,
      'simulated': true,
    };

Map<String, Object?> _post({
  String key = _postKey,
  int likes = 41,
  Object? likedByMe = false,
  Object? canLike,
  bool includeCanLike = true,
}) =>
    {
      'kind': 'post',
      'key': key,
      'author': _author(),
      'postedAt': '2026-12-02T04:12:00.000Z',
      'body': '排了四十分鐘的蔥油餅，老闆說今天最後一鍋',
      'imageUrl': null,
      'imageId': null,
      'topicCode': 'D01',
      'topicTag': '美食',
      'counts': {'likes': likes, 'replies': 1},
      'likedByMe': likedByMe,
      if (includeCanLike) 'canLike': canLike ?? true,
      'thread': const {'status': 'ready', 'preview': [], 'myBranchCount': 0},
    };

Map<String, Object?> _comment({int likes = 3, bool likedByMe = false}) => {
      'key': _commentKey,
      'n': 1,
      'parentN': null,
      'author': _author(id: 'pb_003', name: '阿凱'),
      'body': '最後一鍋最好吃',
      'postedAt': '2026-12-02T04:30:00.000Z',
      'likes': likes,
      'likedByMe': likedByMe,
    };

Map<String, Object?> _reply() => {
      'kind': 'reply',
      'comment': _comment(),
      'post': {
        'key': _postKey,
        'author': _author(),
        'body': '排了四十分鐘的蔥油餅',
        'postedAt': '2026-12-02T04:12:00.000Z',
      },
    };

/// 畫面的資料是在任何一輪按讚結束之前讀的（0＝很舊）；比它新的用 [CircleLikesClock.now]。
const _old = 0;

const _likesOn = {
  'circle': true,
  'likes': true,
  'replies': false,
  'dmQuote': false
};
const _likesOff = {'circle': true, 'replies': false, 'dmQuote': false};

Map<String, Object?> _feed(
        List<Map<String, Object?>> items, Object? features) =>
    {
      'items': items,
      'nextCursor': null,
      'trending': const [],
      'features': features,
      'serverNow': '2026-12-02T05:00:00.000Z',
    };

PracticeInvokeResponse _ok(Map<String, Object?> data) =>
    PracticeInvokeResponse(status: 200, data: data);

PracticeInvokeResponse _liked(bool liked, {bool capped = false}) =>
    _ok({'liked': liked, 'changed': !capped, 'capped': capped});

/// 假的 practice-chat：讀取照 [read] 回，按讚照 [like] 回；每一次呼叫都記下來。
class _Server {
  _Server({this.read, this.like});

  FutureOr<PracticeInvokeResponse> Function(Map<String, dynamic> body)? read;
  FutureOr<PracticeInvokeResponse> Function(Map<String, dynamic> body)? like;
  final List<Map<String, dynamic>> calls = [];

  List<Map<String, dynamic>> get likeCalls =>
      calls.where((c) => c['mode'] == 'practice_circle_like').toList();

  Future<PracticeInvokeResponse> invoke(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    calls.add(body);
    if (body['mode'] == 'practice_circle_like') {
      return (like ?? (_) => _liked(body['liked'] as bool))(body);
    }
    return read!(body);
  }
}

/// 一個個手動放行的按讚回應：看得到同時在路上的請求有幾個。
class _Gate {
  final List<Completer<PracticeInvokeResponse>> pending = [];

  Future<PracticeInvokeResponse> call(Map<String, dynamic> body) {
    final completer = Completer<PracticeInvokeResponse>();
    pending.add(completer);
    return completer.future;
  }
}

ProviderContainer _container(
  _Server server, {
  Stream<String?>? owner,
  Duration? timeout,
  bool listen = true,
}) {
  final container = ProviderContainer(overrides: [
    practiceCollectionOwnerProvider.overrideWith(
      (ref) => owner ?? Stream<String?>.value('user-1'),
    ),
    practiceChatApiServiceProvider.overrideWithValue(
      PracticeChatApiService(invoker: server.invoke),
    ),
    if (timeout != null)
      circleLikeRequestTimeoutProvider.overrideWithValue(timeout),
  ]);
  addTearDown(container.dispose);
  // 有畫面在看（按讚按鈕）。沒有畫面在看時 Riverpod 的重建更晚，另外測。
  if (listen) container.listen(practiceCircleLikesProvider, (_, __) {});
  return container;
}

/// 這個元素有標籤的自訂動作（點兩下的提示也存成一個沒有標籤的動作，這裡不算）。
Map<String, int> _customActions(WidgetTester tester, Finder finder) {
  final data = tester.getSemantics(finder).getSemanticsData();
  return {
    for (final id in data.customSemanticsActionIds ?? const <int>[])
      if (CustomSemanticsAction.getAction(id)?.label case final String label)
        label: id,
  };
}

Future<PracticeCircleLikesNotifier> _ready(ProviderContainer c) async {
  await c.read(practiceCollectionOwnerProvider.future);
  await pumpEventQueue();
  return c.read(practiceCircleLikesProvider.notifier);
}

void main() {
  group('entity', () {
    test('貼文與留言讀 likedByMe、canLike；features 讀 likes；沒有或型別不對都當 false', () {
      final post = CirclePost.fromJson(_post(likedByMe: true, canLike: true))!;
      expect([post.likedByMe, post.canLike, post.likes], [true, true, 41]);
      final old =
          CirclePost.fromJson(_post(includeCanLike: false, likedByMe: null))!;
      expect([old.likedByMe, old.canLike], [false, false]);
      final junk = CirclePost.fromJson(_post(likedByMe: 'yes', canLike: 1))!;
      expect([junk.likedByMe, junk.canLike], [false, false]);
      expect(
          CircleComment.fromJson(_comment(likedByMe: true))!.likedByMe, isTrue);
      expect(CircleFeatures.fromJson(_likesOn).likes, isTrue);
      expect(CircleFeatures.fromJson(_likesOff).likes, isFalse);
      expect(CircleFeatures.fromJson({'likes': 'true'}).likes, isFalse);
    });
  });

  group('API：setPracticeCircleLike', () {
    Future<CircleLikeResult> send(
        FutureOr<PracticeInvokeResponse> Function() respond) {
      final server = _Server(like: (_) => respond());
      return PracticeChatApiService(invoker: server.invoke)
          .setPracticeCircleLike(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        liked: true,
      );
    }

    test('送的欄位照規格 7.1', () async {
      final server = _Server();
      await PracticeChatApiService(invoker: server.invoke)
          .setPracticeCircleLike(
        targetKey: _commentKey,
        kind: CircleLikeTargetKind.comment,
        liked: false,
      );
      expect(server.likeCalls.single, {
        'mode': 'practice_circle_like',
        'targetKey': _commentKey,
        'targetKind': 'comment',
        'liked': false,
      });
    });

    test('各種回應對到結果；429 不管 code 是什麼都是太快，絕不丟付費牆的例外', () async {
      final cases =
          <(PracticeInvokeResponse Function(), CircleLikeStatus, bool)>[
        (() => _liked(true), CircleLikeStatus.ok, true),
        (() => _liked(false), CircleLikeStatus.ok, false),
        (() => _liked(false, capped: true), CircleLikeStatus.capped, false),
        (
          () => _ok({'liked': true, 'capped': false}),
          CircleLikeStatus.failed,
          false
        ),
        (
          () => const PracticeInvokeResponse(
                status: 429,
                data: {'code': 'MODEL_RATE_LIMITED', 'message': '太快了'},
              ),
          CircleLikeStatus.rateLimited,
          false,
        ),
        (
          () => const PracticeInvokeResponse(
                status: 429,
                data: {'code': 'DAILY_LIMIT', 'used': 5, 'limit': 5},
              ),
          CircleLikeStatus.rateLimited,
          false,
        ),
        (
          () => const PracticeInvokeResponse(
              status: 404, data: {'error': 'target_not_found'}),
          CircleLikeStatus.notFound,
          false,
        ),
        (
          () => const PracticeInvokeResponse(
              status: 400, data: {'error': 'invalid_mode'}),
          CircleLikeStatus.unavailable,
          false,
        ),
        (
          () => const PracticeInvokeResponse(
              status: 400, data: {'error': 'invalid_like_request'}),
          CircleLikeStatus.failed,
          false,
        ),
        (
          () => const PracticeInvokeResponse(
              status: 500, data: {'error': 'practice_circle_failed'}),
          CircleLikeStatus.failed,
          false,
        ),
        (() => throw StateError('offline'), CircleLikeStatus.failed, false),
        (
          () => throw FunctionException(
              status: 429, details: {'code': 'MODEL_RATE_LIMITED'}),
          CircleLikeStatus.rateLimited,
          false,
        ),
      ];
      for (final (respond, status, liked) in cases) {
        final result = await send(respond);
        expect([result.status, result.liked], [status, liked]);
      }
    });
  });

  group('API：讀取記下按讚的時鐘', () {
    test('記的是送出請求那一刻的值：讀取在路上時結束的一輪不算在裡面（預審 P2）', () async {
      Completer<PracticeInvokeResponse>? reply;
      final server = _Server(
          read: (_) => (reply = Completer<PracticeInvokeResponse>()).future);
      final api = PracticeChatApiService(invoker: server.invoke);
      Future<T> read<T>(Future<T> request, Map<String, Object?> data) async {
        await pumpEventQueue();
        CircleLikesClock.tick(); // 讀取在路上時，一輪按讚結束
        reply!.complete(_ok(data));
        return request;
      }

      // 從不是 0 開始：沒帶到（預設 0）的才分得出來。
      CircleLikesClock.tick();
      final feedAt = CircleLikesClock.now;
      final page = (await read(
        api.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou),
        _feed([
          {
            ..._post(),
            'thread': {
              'status': 'ready',
              'preview': [_comment()],
              'myBranchCount': 0,
            },
          },
        ], _likesOn),
      ))!;
      expect(page.items.single.likesReadAt, feedAt);
      expect(page.items.single.preview.single.likesReadAt, feedAt);

      final threadAt = CircleLikesClock.now;
      final detail = (await read(
        api.fetchPracticeCircleThread(_postKey),
        {
          'post': _post(),
          'comments': [_comment()],
          'features': _likesOn
        },
      ))!;
      expect(detail.post.likesReadAt, threadAt);
      expect(detail.comments.single.likesReadAt, threadAt);

      final postsAt = CircleLikesClock.now;
      final posts = (await read(
        api.fetchPracticeCircleProfile(
            authorId: 'pb_002', tab: CircleProfileTab.posts),
        {
          'profile': {'author': _author()},
          'tab': 'posts',
          'items': [_post()],
          'nextCursor': null,
        },
      ))!;
      expect(posts.posts.single.likesReadAt, postsAt);

      final repliesAt = CircleLikesClock.now;
      final replies = (await read(
        api.fetchPracticeCircleProfile(
            authorId: 'pb_002', tab: CircleProfileTab.replies),
        {
          'profile': {'author': _author()},
          'tab': 'replies',
          'items': [_reply()],
          'nextCursor': null,
        },
      ))!;
      expect(replies.replies.single.comment.likesReadAt, repliesAt);
      expect(CircleLikesClock.now, greaterThan(repliesAt));
    });
  });

  group('按讚的狀態', () {
    test('未登入不送、不變', () async {
      final server = _Server();
      final c = _container(server, owner: Stream<String?>.value(null));
      final notifier = await _ready(c);
      expect(
        await notifier.toggle(
          targetKey: _postKey,
          kind: CircleLikeTargetKind.post,
          serverLiked: false,
          readAt: _old,
        ),
        isNull,
      );
      expect(server.likeCalls, isEmpty);
      expect(c.read(practiceCircleLikesProvider).entries, isEmpty);
    });

    test('樂觀更新：一按就變、讚數加上他那一個；server 確認後留著，收回讚也一樣', () async {
      final gate = _Gate();
      final server = _Server(like: gate.call);
      final c = _container(server);
      final notifier = await _ready(c);
      CircleLikesState state() => c.read(practiceCircleLikesProvider);

      final done = notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
      );
      expect(
          state().likedFor(_postKey, serverLiked: false, readAt: _old), isTrue);
      expect(
          state().likesFor(_postKey,
              serverLiked: false, serverLikes: 41, readAt: _old),
          42);
      expect(server.likeCalls.single['liked'], isTrue);
      gate.pending.single.complete(_liked(true));
      expect(await done, isNull);
      expect(state().entries[_postKey]!.pending, isFalse);
      expect(
          state().likedFor(_postKey, serverLiked: false, readAt: _old), isTrue,
          reason: '畫面的資料還沒重整');

      // server 原本就說他按過（讚數已經含他那一個），收回讚：減一。
      final undo = notifier.toggle(
        targetKey: _commentKey,
        kind: CircleLikeTargetKind.comment,
        serverLiked: true,
        readAt: _old,
      );
      expect(
          state().likesFor(_commentKey,
              serverLiked: true, serverLikes: 4, readAt: _old),
          3);
      gate.pending.last.complete(_liked(false));
      expect(await undo, isNull);
      expect(state().likedFor(_commentKey, serverLiked: true, readAt: _old),
          isFalse);
    });

    test('沒按成功就回滾到 server 最後確認的狀態，並給對的提示（Bruce 選的短字）', () async {
      final cases =
          <(FutureOr<PracticeInvokeResponse> Function(), CircleLikeFeedback)>[
        (() => _liked(false, capped: true), CircleLikeFeedback.capped),
        (
          () => const PracticeInvokeResponse(
              status: 429, data: {'code': 'MODEL_RATE_LIMITED'}),
          CircleLikeFeedback.rateLimited,
        ),
        (
          () => const PracticeInvokeResponse(
              status: 404, data: {'error': 'target_not_found'}),
          CircleLikeFeedback.notFound,
        ),
        (
          () => const PracticeInvokeResponse(
              status: 400, data: {'error': 'invalid_mode'}),
          CircleLikeFeedback.failed,
        ),
        (
          () => const PracticeInvokeResponse(
              status: 500, data: {'error': 'practice_circle_failed'}),
          CircleLikeFeedback.failed,
        ),
        // server 說的跟要的不一樣（不該發生）：以 server 為準，也不再重送。
        (() => _liked(false), CircleLikeFeedback.failed),
      ];
      for (final (respond, feedback) in cases) {
        final server = _Server(like: (_) => respond());
        final c = _container(server);
        final notifier = await _ready(c);
        final result = await notifier.toggle(
          targetKey: _postKey,
          kind: CircleLikeTargetKind.post,
          serverLiked: false,
          readAt: _old,
        );
        expect(result, feedback);
        final state = c.read(practiceCircleLikesProvider);
        expect(state.likedFor(_postKey, serverLiked: false, readAt: _old),
            isFalse);
        expect(
            state.likesFor(_postKey,
                serverLiked: false, serverLikes: 41, readAt: _old),
            41);
        expect(server.likeCalls, hasLength(1), reason: '回滾之後不再重送');
      }
      expect(
        CircleLikeFeedback.values.map((f) => f.message).toList(),
        ['今天的讚用完了', '太快了，稍等一下', '看不到了', '沒按成功'],
      );
    });

    test('逾時當成沒按成功', () async {
      final server =
          _Server(like: (_) => Completer<PracticeInvokeResponse>().future);
      final c = _container(server, timeout: const Duration(milliseconds: 30));
      final notifier = await _ready(c);
      expect(
        await notifier.toggle(
          targetKey: _postKey,
          kind: CircleLikeTargetKind.post,
          serverLiked: false,
          readAt: _old,
        ),
        CircleLikeFeedback.failed,
      );
      final state = c.read(practiceCircleLikesProvider);
      expect(
          state.likedFor(_postKey, serverLiked: false, readAt: _old), isFalse);
      // server 其實寫進去了：之後才送出的讀取說按過了，就以 server 為準（不卡在沒按的樣子）。
      final refreshed = CircleLikesClock.now;
      expect(state.likedFor(_postKey, serverLiked: true, readAt: refreshed),
          isTrue);
      expect(
        state.likesFor(_postKey,
            serverLiked: true, serverLikes: 42, readAt: refreshed),
        42,
      );
    });

    test('快速連點：一次只有一個請求在路上，前一個回來才送最後想要的；來回抵銷就不送', () async {
      final gate = _Gate();
      final server = _Server(like: gate.call);
      final c = _container(server);
      final notifier = await _ready(c);
      bool liked() => c
          .read(practiceCircleLikesProvider)
          .likedFor(_postKey, serverLiked: false, readAt: _old);
      Future<CircleLikeFeedback?> tap() => notifier.toggle(
            targetKey: _postKey,
            kind: CircleLikeTargetKind.post,
            serverLiked: false,
            readAt: _old,
          );

      final first = tap(); // 想要按讚
      expect(await tap(), isNull); // 又按：想要收回，第一個還在路上
      expect(liked(), isFalse);
      expect(gate.pending, hasLength(1), reason: '不同時送兩個');
      gate.pending[0].complete(_liked(true));
      await pumpEventQueue();
      expect(gate.pending, hasLength(2), reason: '前一個回來才送收回');
      expect(server.likeCalls[1]['liked'], isFalse);
      gate.pending[1].complete(_liked(false));
      expect(await first, isNull);
      expect(liked(), isFalse);

      // 按、收回、又按：第一個回來時已經是想要的狀態，不必再送。
      final second = tap();
      await tap();
      await tap();
      expect(gate.pending, hasLength(3));
      gate.pending[2].complete(_liked(true));
      expect(await second, isNull);
      expect(gate.pending, hasLength(3));
      expect(liked(), isTrue);
    });

    test('排隊中前一個失敗：回滾到 server 最後確認的，後面按的也不送', () async {
      final gate = _Gate();
      final server = _Server(like: gate.call);
      final c = _container(server);
      final notifier = await _ready(c);
      final first = notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
      );
      await notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
      );
      gate.pending.single.complete(
        const PracticeInvokeResponse(
            status: 500, data: {'error': 'practice_circle_failed'}),
      );
      expect(await first, CircleLikeFeedback.failed);
      expect(gate.pending, hasLength(1));
      expect(
        c
            .read(practiceCircleLikesProvider)
            .likedFor(_postKey, serverLiked: false, readAt: _old),
        isFalse,
      );
    });

    test('換帳號後還沒重建（沒有畫面在看）就回來：不寫進新帳號、不提示、不送排隊的（預審 P2）', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final gate = _Gate();
      final server = _Server(like: gate.call);
      final c = _container(server, owner: owner.stream, listen: false);
      owner.add('user-1');
      final notifier = await _ready(c);
      final post = notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
      );
      // 排隊：送的期間又按（收回）。
      await notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
      );
      final comment = notifier.toggle(
        targetKey: _commentKey,
        kind: CircleLikeTargetKind.comment,
        serverLiked: false,
        readAt: _old,
      );
      // 登出換帳號：按讚按鈕都不在了，Riverpod 不會馬上重建這份狀態。
      owner.add('user-2');
      await pumpEventQueue();
      gate.pending[0].complete(_liked(true));
      gate.pending[1].complete(
        const PracticeInvokeResponse(
            status: 500, data: {'error': 'practice_circle_failed'}),
      );
      expect(await post, isNull);
      expect(await comment, isNull, reason: '前一個帳號沒按成功，不在新帳號跳提示');
      await pumpEventQueue();
      expect(server.likeCalls, hasLength(2), reason: '排隊的收回不在新帳號送出');
      final state = c.read(practiceCircleLikesProvider);
      expect(state.owner, 'user-2');
      expect(state.entries, isEmpty);
    });

    test('登出又登入同一個帳號：前一輪回來也不寫、不提示、不送排隊的、不出錯', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final gate = _Gate();
      final server = _Server(like: gate.call);
      final c = _container(server, owner: owner.stream);
      owner.add('user-1');
      final notifier = await _ready(c);
      final post = notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
      );
      // 排隊：送的期間又按（收回）。
      await notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
      );
      final comment = notifier.toggle(
        targetKey: _commentKey,
        kind: CircleLikeTargetKind.comment,
        serverLiked: false,
        readAt: _old,
      );
      // 帳號一樣，但已經是新的一份狀態：看世代，不能只看登入者。
      owner.add(null);
      await pumpEventQueue();
      owner.add('user-1');
      await pumpEventQueue();
      gate.pending[0].complete(_liked(true));
      gate.pending[1].complete(
        const PracticeInvokeResponse(
            status: 500, data: {'error': 'practice_circle_failed'}),
      );
      expect(await post, isNull);
      expect(await comment, isNull);
      await pumpEventQueue();
      expect(server.likeCalls, hasLength(2), reason: '排隊的收回不送');
      final state = c.read(practiceCircleLikesProvider);
      expect(state.owner, 'user-1');
      expect(state.entries, isEmpty);
    });

    test('換帳號：清空，路上的請求回來不寫進新帳號；新帳號自己按會另外送', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final gate = _Gate();
      final server = _Server(like: gate.call);
      final c = _container(server, owner: owner.stream);
      owner.add('user-1');
      final notifier = await _ready(c);
      final pending = notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
      );
      owner.add('user-2');
      await pumpEventQueue();
      expect(c.read(practiceCircleLikesProvider).owner, 'user-2');
      expect(c.read(practiceCircleLikesProvider).entries, isEmpty);
      Future<CircleLikeFeedback?> tap() => notifier.toggle(
            targetKey: _postKey,
            kind: CircleLikeTargetKind.post,
            serverLiked: false,
            readAt: _old,
          );
      bool liked() => c
          .read(practiceCircleLikesProvider)
          .likedFor(_postKey, serverLiked: false, readAt: _old);

      final mine = tap();
      expect(gate.pending, hasLength(2), reason: '前一個帳號的請求不擋新帳號');
      // 前一個帳號的請求這時才回來：不寫進新帳號，也不清掉新帳號正在送的標記。
      gate.pending[0].complete(_liked(false));
      expect(await pending, isNull);
      expect(liked(), isTrue, reason: '新帳號樂觀的按讚還在');
      expect(await tap(), isNull);
      expect(gate.pending, hasLength(2), reason: '新帳號又按：併進正在送的那一輪，不同時送兩個');
      gate.pending[1].complete(_liked(true));
      await pumpEventQueue();
      expect(gate.pending, hasLength(3));
      expect(server.likeCalls.last['liked'], isFalse);
      gate.pending[2].complete(_liked(false));
      expect(await mine, isNull);
      expect(liked(), isFalse);
    });

    test('資料新舊看讀取的時間：一輪結束之後才讀的以 server 為準，之前讀的照我們按的', () async {
      final server = _Server();
      final c = _container(server);
      final notifier = await _ready(c);
      CircleLikesState state() => c.read(practiceCircleLikesProvider);
      await notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
      );
      // 之前讀的（還沒按）：照我們按的。
      expect(
          state().likedFor(_postKey, serverLiked: false, readAt: _old), isTrue);
      expect(
          state().likesFor(_postKey,
              serverLiked: false, serverLikes: 41, readAt: _old),
          42);
      // 之後才讀的（按過了，讚數含他那一個）：以 server 為準，不重複加。
      final refreshed = CircleLikesClock.now;
      expect(state().likedFor(_postKey, serverLiked: true, readAt: refreshed),
          isTrue);
      expect(
        state().likesFor(_postKey,
            serverLiked: true, serverLikes: 42, readAt: refreshed),
        42,
      );
      // 在重整過的畫面再按一次：收回。
      await notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: true,
        readAt: refreshed,
      );
      expect(server.likeCalls.map((call) => call['liked']), [true, false]);
      expect(state().likedFor(_postKey, serverLiked: true, readAt: refreshed),
          isFalse);
      expect(state().likedFor(_postKey, serverLiked: false, readAt: _old),
          isFalse);
      // 收回之後才讀的：以 server 為準。
      expect(
        state().likedFor(_postKey,
            serverLiked: false, readAt: CircleLikesClock.now),
        isFalse,
      );
    });

    test('別的畫面留著的舊資料，不會蓋掉後來在新畫面按的（預審 P2）', () async {
      final server = _Server();
      final c = _container(server);
      final notifier = await _ready(c);
      CircleLikesState state() => c.read(practiceCircleLikesProvider);
      Future<void> tap({required bool serverLiked, required int readAt}) =>
          notifier.toggle(
            targetKey: _postKey,
            kind: CircleLikeTargetKind.post,
            serverLiked: serverLiked,
            readAt: readAt,
          );

      // 動態（舊資料：沒按過、41）按讚；之後打開串詳情（新資料：按過了、42），收回再按回來。
      final feed = CircleLikesClock.now;
      await tap(serverLiked: false, readAt: feed);
      final thread = CircleLikesClock.now;
      await tap(serverLiked: true, readAt: thread);
      await tap(serverLiked: true, readAt: thread);
      expect(
          server.likeCalls.map((call) => call['liked']), [true, false, true]);
      // 回到動態：還是按過、42，跟 server 和串詳情一致。
      expect(
          state().likedFor(_postKey, serverLiked: false, readAt: feed), isTrue);
      expect(
          state().likesFor(_postKey,
              serverLiked: false, serverLikes: 41, readAt: feed),
          42);
      expect(state().likedFor(_postKey, serverLiked: true, readAt: thread),
          isTrue);
      expect(
          state().likesFor(_postKey,
              serverLiked: true, serverLikes: 42, readAt: thread),
          42);

      // 反過來：串詳情收回、按回來、再收回，回到動態是沒按。
      final thread2 = CircleLikesClock.now;
      await tap(serverLiked: true, readAt: thread2);
      expect(state().likedFor(_postKey, serverLiked: false, readAt: feed),
          isFalse);
      expect(
          state().likesFor(_postKey,
              serverLiked: false, serverLikes: 41, readAt: feed),
          41);
    });

    test('一輪排隊送的途中讀到的資料，不會蓋掉這一輪最後的結果', () async {
      final gate = _Gate();
      final server = _Server(like: gate.call);
      final c = _container(server);
      final notifier = await _ready(c);
      Future<CircleLikeFeedback?> tap() => notifier.toggle(
            targetKey: _postKey,
            kind: CircleLikeTargetKind.post,
            serverLiked: false,
            readAt: _old,
          );
      final round = tap(); // 按讚
      await tap(); // 送的期間收回
      gate.pending[0].complete(_liked(true));
      await pumpEventQueue();
      // 這時畫面剛好重整：server 那時是按過的。
      final midRound = CircleLikesClock.now;
      gate.pending[1].complete(_liked(false));
      expect(await round, isNull);
      // 這一輪最後是收回：途中讀到的「按過了」不算數。
      expect(
        c
            .read(practiceCircleLikesProvider)
            .likedFor(_postKey, serverLiked: true, readAt: midRound),
        isFalse,
      );
    });
  });

  group('畫面', () {
    Widget app(_Server server, {required String location}) {
      final router = GoRouter(
        initialLocation: location,
        routes: [
          GoRoute(
              path: '/', builder: (_, __) => const PracticeCircleFeedScreen()),
          GoRoute(
            path: '/practice-moments/thread',
            builder: (_, state) => buildPracticeCircleThreadScreen(state.uri),
          ),
          GoRoute(
            path: '/practice-moments/profile',
            builder: (_, state) => buildPracticeCircleProfileScreen(state.uri),
          ),
        ],
      );
      return ProviderScope(
        overrides: [
          practiceCollectionOwnerProvider.overrideWith(
            (ref) => Stream<String?>.value('user-1'),
          ),
          practiceChatApiServiceProvider.overrideWithValue(
            PracticeChatApiService(invoker: server.invoke),
          ),
          practiceCircleIntroStoreProvider.overrideWithValue(
            InMemoryPracticeCircleIntroStore(
                seenVersion: kPracticeCircleIntroVersion),
          ),
        ],
        child: MaterialApp.router(routerConfig: router),
      );
    }

    Future<void> settle(WidgetTester tester, [int frames = 8]) async {
      for (var i = 0; i < frames; i++) {
        await tester.pump(const Duration(milliseconds: 16));
      }
    }

    const like = ValueKey('circle-like-$_postKey');

    testWidgets('動態：server 開了按讚、這則也收按讚才有愛心；其他時候讚數照舊只顯示', (tester) async {
      final cases = <(Object?, Map<String, Object?>, bool)>[
        (_likesOn, _post(), true),
        (_likesOff, _post(), false),
        (_likesOn, _post(canLike: false), false),
        (_likesOn, _post(includeCanLike: false), false),
      ];
      for (final (features, post, shown) in cases) {
        final server = _Server(read: (_) => _ok(_feed([post], features)));
        await tester.pumpWidget(app(server, location: '/'));
        await settle(tester);
        expect(find.byKey(like), shown ? findsOneWidget : findsNothing);
        expect(find.text('41'), findsOneWidget);
        await tester.pumpWidget(const SizedBox.shrink());
      }
    });

    testWidgets('按讚：愛心變實心、讚數加一、輕輕震一下；沒按成功就跳回原本的樣子並提示', (tester) async {
      final haptics = <String?>[];
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'HapticFeedback.vibrate') {
            haptics.add(call.arguments as String?);
          }
          return null;
        },
      );
      addTearDown(() => tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null));
      final gate = _Gate();
      final server = _Server(
          read: (_) => _ok(_feed([_post()], _likesOn)), like: gate.call);
      await tester.pumpWidget(app(server, location: '/'));
      await settle(tester);

      final semantics = tester.ensureSemantics();
      expect(
        tester.getSemantics(find.byKey(like)),
        isSemantics(
          label: '讚，41 個',
          isButton: true,
          hasToggledState: true,
          isToggled: false,
          onTapHint: '按讚',
        ),
      );
      await tester.tap(find.byKey(like));
      await tester.pump();
      final heart = find.descendant(
        of: find.byKey(like),
        matching: find.byIcon(Icons.favorite_rounded),
      );
      expect(heart, findsOneWidget);
      // 按過讚的愛心用品牌橘（DESIGN.md §1：橘色是動作與焦點；粉紅留給 AI 推薦）。
      expect(tester.widget<Icon>(heart).color, AppColors.ctaStart);
      expect(find.text('42'), findsOneWidget);
      expect(
        tester.getSemantics(find.byKey(like)),
        isSemantics(label: '讚，42 個', isToggled: true, onTapHint: '收回讚'),
      );
      expect(haptics, ['HapticFeedbackType.lightImpact']);
      expect(server.likeCalls.single, {
        'mode': 'practice_circle_like',
        'targetKey': _postKey,
        'targetKind': 'post',
        'liked': true,
      });

      gate.pending.single.complete(
        const PracticeInvokeResponse(
            status: 429, data: {'code': 'MODEL_RATE_LIMITED'}),
      );
      await settle(tester);
      expect(find.text('太快了，稍等一下'), findsOneWidget);
      expect(
        find.descendant(
            of: find.byKey(like),
            matching: find.byIcon(Icons.favorite_border_rounded)),
        findsOneWidget,
      );
      expect(find.text('41'), findsOneWidget);
      expect(find.text('付費'), findsNothing);
      expect(
        server.calls.where((call) => call['mode'] == 'practice_circle_thread'),
        isEmpty,
        reason: '點愛心不會順便進串詳情',
      );
      semantics.dispose();
    });

    testWidgets('串詳情：貼文與留言都可以按；留言的螢幕閱讀器念讚數，按讚是自訂動作', (tester) async {
      final semantics = tester.ensureSemantics();
      final server = _Server(
        read: (_) => _ok({
          'post': _post(),
          'comments': [_comment()],
          'features': _likesOn,
        }),
      );
      await tester.pumpWidget(app(
        server,
        location:
            '/practice-moments/thread?key=${Uri.encodeComponent(_postKey)}',
      ));
      await settle(tester);
      expect(find.byKey(like), findsOneWidget);
      const commentLike = ValueKey('circle-like-$_commentKey');
      expect(find.byKey(commentLike), findsOneWidget);
      const commentNode = ValueKey('circle-comment-$_commentKey');
      expect(
          tester.getSemantics(find.byKey(commentNode)).label, endsWith('3 個讚'));
      expect(
          _customActions(tester, find.byKey(commentNode)).keys, contains('按讚'));

      await tester.tap(find.byKey(commentLike));
      await settle(tester);
      expect(server.likeCalls.single['targetKind'], 'comment');
      expect(server.likeCalls.single['targetKey'], _commentKey);
      expect(tester.getSemantics(find.byKey(commentNode)).label,
          endsWith('4 個讚，你按過讚'));

      // 螢幕閱讀器用自訂動作收回讚：跟點愛心走同一條路。
      final undo = _customActions(tester, find.byKey(commentNode))['收回讚']!;
      final node = tester.getSemantics(find.byKey(commentNode));
      node.owner!.performAction(node.id, SemanticsAction.customAction, undo);
      await settle(tester);
      expect(server.likeCalls.map((call) => call['liked']), [true, false]);
      expect(
          tester.getSemantics(find.byKey(commentNode)).label, endsWith('3 個讚'));
      semantics.dispose();
    });

    testWidgets('串詳情：server 沒開按讚或這則不收按讚時，貼文與留言都沒有愛心，留言也沒有按讚的自訂動作',
        (tester) async {
      final semantics = tester.ensureSemantics();
      final cases = <(Object?, Map<String, Object?>)>[
        (_likesOff, _post(includeCanLike: false)),
        (_likesOff, _post()),
        (_likesOn, _post(canLike: false)),
      ];
      for (final (features, post) in cases) {
        final server = _Server(
          read: (_) => _ok({
            'post': post,
            'comments': [_comment()],
            'features': features,
          }),
        );
        await tester.pumpWidget(app(
          server,
          location:
              '/practice-moments/thread?key=${Uri.encodeComponent(_postKey)}',
        ));
        await settle(tester);
        expect(find.byKey(like), findsNothing);
        expect(find.byKey(const ValueKey('circle-like-$_commentKey')),
            findsNothing);
        final actions = _customActions(
          tester,
          find.byKey(const ValueKey('circle-comment-$_commentKey')),
        );
        expect(actions.keys, isNot(contains('按讚')));
        expect(actions.keys, isNot(contains('收回讚')));
        await tester.pumpWidget(const SizedBox.shrink());
      }
      semantics.dispose();
    });

    testWidgets('個人頁：回應沒有 features，貼文帶 canLike 就可以按；沒帶就只顯示', (tester) async {
      for (final (post, shown) in [
        (_post(), true),
        (_post(includeCanLike: false), false)
      ]) {
        final server = _Server(
          read: (_) => _ok({
            'profile': {'author': _author(), 'bio': '早餐店常客', 'followers': 120},
            'tab': 'posts',
            'items': [post],
            'nextCursor': null,
          }),
        );
        await tester.pumpWidget(
            app(server, location: '/practice-moments/profile?id=pb_002'));
        await settle(tester);
        expect(find.byKey(like), shown ? findsOneWidget : findsNothing);
        await tester.pumpWidget(const SizedBox.shrink());
      }
    });

    testWidgets('個人頁回覆分頁：只顯示；讚數與愛心跟著共用的按讚狀態（預審 P3）', (tester) async {
      final server = _Server();
      final reply = CircleProfileReply.fromJson(_reply())!;
      await tester.pumpWidget(ProviderScope(
        overrides: [
          practiceCollectionOwnerProvider
              .overrideWith((ref) => Stream<String?>.value('user-1')),
          practiceChatApiServiceProvider.overrideWithValue(
            PracticeChatApiService(invoker: server.invoke),
          ),
        ],
        child: MaterialApp(
          home: Scaffold(
            body: CircleProfileReplyTile(
              reply: reply,
              now: DateTime.utc(2026, 12, 2, 5),
              onTap: () {},
            ),
          ),
        ),
      ));
      await tester.pump();
      expect(find.text('3'), findsOneWidget);
      expect(find.byIcon(Icons.favorite_border_rounded), findsOneWidget);
      final label =
          tester.getSemantics(find.byType(CircleProfileReplyTile)).label;
      expect(label, contains('3 個讚'));
      expect(label, isNot(contains('你按過讚')));
      expect(
          find.byKey(const ValueKey('circle-like-$_commentKey')), findsNothing,
          reason: '不能按');

      // 在串詳情按了這則留言的讚：回到個人頁也一致。
      final c = ProviderScope.containerOf(
          tester.element(find.byType(CircleProfileReplyTile)));
      unawaited(c.read(practiceCircleLikesProvider.notifier).toggle(
            targetKey: _commentKey,
            kind: CircleLikeTargetKind.comment,
            serverLiked: false,
            readAt: reply.comment.likesReadAt,
          ));
      await tester.pump();
      expect(find.text('4'), findsOneWidget);
      // 送完以後：這份回覆是按讚之前讀的，照樣顯示按過的。
      await settle(tester);
      expect(server.likeCalls, hasLength(1));
      expect(find.text('4'), findsOneWidget);
      final heart = find.byIcon(Icons.favorite_rounded);
      expect(heart, findsOneWidget);
      expect(tester.widget<Icon>(heart).color, AppColors.ctaStart);
      expect(tester.getSemantics(find.byType(CircleProfileReplyTile)).label,
          contains('4 個讚，你按過讚'));
    });

    testWidgets('畫面用自己那份資料的讀取時間：逾時跳回沒按；之後才讀的資料說按過就顯示按過，再按是收回（預審 P2）',
        (tester) async {
      final semantics = tester.ensureSemantics();
      final gate = _Gate();
      final server = _Server(like: gate.call);
      final now = DateTime.utc(2026, 12, 2, 5);
      Widget app({required int readAt, required bool liked}) => ProviderScope(
            overrides: [
              practiceCollectionOwnerProvider
                  .overrideWith((ref) => Stream<String?>.value('user-1')),
              practiceChatApiServiceProvider.overrideWithValue(
                PracticeChatApiService(invoker: server.invoke),
              ),
              circleLikeRequestTimeoutProvider
                  .overrideWithValue(const Duration(milliseconds: 30)),
            ],
            child: MaterialApp(
              home: Scaffold(
                body: Column(
                  children: [
                    CirclePostTile(
                      post: CirclePost.fromJson(
                        _post(likedByMe: liked, likes: liked ? 42 : 41),
                        likesReadAt: readAt,
                      )!,
                      now: now,
                      likeable: true,
                    ),
                    CircleCommentTree(
                      comments: parseCircleComments(
                        [_comment(likedByMe: liked, likes: liked ? 4 : 3)],
                        likesReadAt: readAt,
                      ),
                      now: now,
                      onAuthorTap: (_) {},
                      likeable: true,
                    ),
                  ],
                ),
              ),
            ),
          );
      const commentLike = ValueKey('circle-like-$_commentKey');
      const commentNode = ValueKey('circle-comment-$_commentKey');

      await tester.pumpWidget(app(readAt: _old, liked: false));
      await tester.pump();
      // 貼文與留言都按讚，都逾時：跳回沒按（server 其實寫進去了）。
      await tester.tap(find.byKey(like));
      await tester.tap(find.byKey(commentLike));
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump();
      expect(gate.pending, hasLength(2));
      expect(find.text('41'), findsOneWidget);
      expect(find.text('3'), findsOneWidget);

      // 重整：之後才讀的資料說按過了，就照 server 顯示按過。
      await tester.pumpWidget(app(readAt: CircleLikesClock.now, liked: true));
      await tester.pump();
      expect(find.text('42'), findsOneWidget);
      expect(find.text('4'), findsOneWidget);
      expect(find.byIcon(Icons.favorite_rounded), findsNWidgets(2));
      expect(tester.getSemantics(find.byKey(commentNode)).label,
          endsWith('4 個讚，你按過讚'));

      // 再按是收回：貼文點愛心，留言用螢幕閱讀器的自訂動作。
      await tester.tap(find.byKey(like));
      final undo = _customActions(tester, find.byKey(commentNode))['收回讚']!;
      final node = tester.getSemantics(find.byKey(commentNode));
      node.owner!.performAction(node.id, SemanticsAction.customAction, undo);
      await tester.pump();
      expect(server.likeCalls.map((call) => call['liked']),
          [true, true, false, false]);
      gate.pending[2].complete(_liked(false));
      gate.pending[3].complete(_liked(false));
      await tester.pump();
      await tester.pump();
      expect(find.text('41'), findsOneWidget);
      expect(find.text('3'), findsOneWidget);
      semantics.dispose();
    });

    testWidgets('同一則在不同畫面共用一份按讚狀態', (tester) async {
      final server = _Server(read: (_) => _ok(_feed([_post()], _likesOn)));
      await tester.pumpWidget(ProviderScope(
        overrides: [
          practiceCollectionOwnerProvider
              .overrideWith((ref) => Stream<String?>.value('user-1')),
          practiceChatApiServiceProvider.overrideWithValue(
            PracticeChatApiService(invoker: server.invoke),
          ),
        ],
        child: MaterialApp(
          home: Scaffold(
            body: Column(
              children: [
                for (var i = 0; i < 2; i++)
                  CirclePostTile(
                    key: ValueKey('tile-$i'),
                    post: CirclePost.fromJson(_post())!,
                    now: DateTime.utc(2026, 12, 2, 5),
                    likeable: true,
                  ),
              ],
            ),
          ),
        ),
      ));
      await tester.pump();
      await tester.tap(find.byKey(like).first);
      await settle(tester);
      expect(find.text('42'), findsNWidgets(2));
    });
  });
}
