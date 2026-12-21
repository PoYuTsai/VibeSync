// 生活圈的按讚（規格 7.1、14.3，PR-8a）。
//
// 這幾條釘的是按讚「安靜地錯」的形狀：
// - 按讚的 429 被當成付費牆、上限被當成成功、server 沒開按讚時還出現愛心。
// - 快速連點時兩個請求同時在路上（server 先讀再寫、取消直接寫，順序可能顛倒）。
// - 沒按成功卻停在按過的樣子；換帳號後前一個帳號的請求寫進新帳號。
// - 沒按成功（回應掉了，server 其實寫了）之後，新的讀取沒有校正共用的那一份：留著舊資料的
//   畫面跟新畫面相反，兩邊按送出相反的方向（#153 主審 P2）。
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
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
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

  /// 現在登入的是誰（換帳號的測試接上）：每一次呼叫記下送出時是誰（[callAccounts]，#243）。
  String? Function()? signedIn;
  final List<String?> callAccounts = [];

  List<Map<String, dynamic>> get likeCalls =>
      calls.where((c) => c['mode'] == 'practice_circle_like').toList();

  /// 每一次按讚送出時登入的是誰（同 [likeCalls] 的順序）。
  List<String?> get likeAccounts => [
        for (var i = 0; i < calls.length; i++)
          if (calls[i]['mode'] == 'practice_circle_like') callAccounts[i],
      ];

  Future<PracticeInvokeResponse> invoke(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    calls.add(body);
    callAccounts.add(signedIn?.call());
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

/// 換帳號的測試（#243）：登入者的 stream，連同現在登入的是誰；接上 [server] 之後，假 server 記下每一次
/// 呼叫送出時是誰登入的。一開始是 user-1。
class _Accounts {
  _Accounts(_Server server) {
    server.signedIn = () => current;
    _owner.add(current);
  }

  final _owner = StreamController<String?>();
  String? current = 'user-1';

  Stream<String?> get stream => _owner.stream;

  void signIn(String? owner) {
    current = owner;
    _owner.add(owner);
  }

  Future<void> close() => _owner.close();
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
    test('每次讀取送出前拿一個新的鐘值：比之前的都大、每次不同；讀取在路上時結束的一輪比它新（預審 P2、#153 主審 P2）',
        () async {
      Completer<PracticeInvokeResponse>? reply;
      final server = _Server(
          read: (_) => (reply = Completer<PracticeInvokeResponse>()).future);
      final api = PracticeChatApiService(invoker: server.invoke);
      final sent = <int>[];
      Future<T> read<T>(Future<T> request, Map<String, Object?> data) async {
        await pumpEventQueue();
        sent.add(CircleLikesClock.now); // 請求已經送出：這次讀取拿到的值
        CircleLikesClock.tick(); // 讀取在路上時，一輪按讚結束
        reply!.complete(_ok(data));
        return request;
      }

      // 從不是 0 開始：沒帶到（預設 0）的才分得出來。
      CircleLikesClock.tick();
      final before = CircleLikesClock.now;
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
      expect(page.items.single.likesReadAt, sent[0]);
      expect(page.items.single.preview.single.likesReadAt, sent[0]);

      final detail = (await read(
        api.fetchPracticeCircleThread(_postKey),
        {
          'post': _post(),
          'comments': [_comment()],
          'features': _likesOn
        },
      ))!;
      expect(detail.post.likesReadAt, sent[1]);
      expect(detail.comments.single.likesReadAt, sent[1]);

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
      expect(posts.posts.single.likesReadAt, sent[2]);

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
      expect(replies.replies.single.comment.likesReadAt, sent[3]);

      // 每次都拿新的值：比送出前的大，而且照送出的先後一次比一次大（中間結束的那一輪也算）。
      expect(sent.first, greaterThan(before));
      for (var i = 1; i < sent.length; i++) {
        expect(sent[i], greaterThan(sent[i - 1] + 1));
      }
      expect(CircleLikesClock.now, greaterThan(sent.last));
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
          owner: null,
        ),
        isNull,
      );
      expect(server.likeCalls, isEmpty);
      expect(c.read(practiceCircleLikesProvider).entries, isEmpty);
    });

    test('畫面上的資料不是現在登入的帳號讀的（按下去之後換了帳號）：不改、不送，回 null（#243）', () async {
      final server = _Server();
      final c = _container(server);
      final notifier = await _ready(c);
      for (final owner in ['user-2', null]) {
        expect(
          await notifier.toggle(
            targetKey: _postKey,
            kind: CircleLikeTargetKind.post,
            serverLiked: false,
            readAt: _old,
            owner: owner,
          ),
          isNull,
          reason: '$owner',
        );
      }
      expect(server.likeCalls, isEmpty);
      expect(c.read(practiceCircleLikesProvider).entries, isEmpty);

      // 對照：畫面上的資料是 user-1 讀的，照常送。
      expect(
        await notifier.toggle(
          targetKey: _postKey,
          kind: CircleLikeTargetKind.post,
          serverLiked: false,
          readAt: _old,
          owner: 'user-1',
        ),
        isNull,
      );
      expect(server.likeCalls.single['targetKey'], _postKey);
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
        owner: 'user-1',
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
        owner: 'user-1',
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
          owner: 'user-1',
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
          owner: 'user-1',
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
            owner: 'user-1',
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
        owner: 'user-1',
      );
      await notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
        owner: 'user-1',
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
        owner: 'user-1',
      );
      // 排隊：送的期間又按（收回）。
      await notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
        owner: 'user-1',
      );
      final comment = notifier.toggle(
        targetKey: _commentKey,
        kind: CircleLikeTargetKind.comment,
        serverLiked: false,
        readAt: _old,
        owner: 'user-1',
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
        owner: 'user-1',
      );
      // 排隊：送的期間又按（收回）。
      await notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
        owner: 'user-1',
      );
      final comment = notifier.toggle(
        targetKey: _commentKey,
        kind: CircleLikeTargetKind.comment,
        serverLiked: false,
        readAt: _old,
        owner: 'user-1',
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
        owner: 'user-1',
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
            owner: 'user-2',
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
        owner: 'user-1',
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
        owner: 'user-1',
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
            owner: 'user-1',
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
            owner: 'user-1',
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

  group('讀取校正沒按成功的那幾筆（#153 主審 P2）', () {
    const failed = PracticeInvokeResponse(
        status: 500, data: {'error': 'practice_circle_failed'});

    CircleLikeRead read(bool liked, int readAt, {String key = _postKey}) =>
        (key: key, liked: liked, readAt: readAt);

    /// 按讚但沒按成功：共用的那一筆回滾成沒按，server 的狀態不確定。
    Future<void> failTap(
      PracticeCircleLikesNotifier notifier, {
      String key = _postKey,
      CircleLikeTargetKind kind = CircleLikeTargetKind.post,
      String owner = 'user-1',
    }) async {
      expect(
        await notifier.toggle(
          targetKey: key,
          kind: kind,
          serverLiked: false,
          readAt: _old,
          owner: owner,
        ),
        isNotNull,
      );
    }

    bool likedOnOldScreen(ProviderContainer c, [String key = _postKey]) => c
        .read(practiceCircleLikesProvider)
        .likedFor(key, serverLiked: false, readAt: _old);

    test('逾時（server 其實寫進去了）：之後才送出的讀取校正共用的那一份，留著舊資料的畫面跟著變，下一次按送對的方向', () async {
      final server =
          _Server(like: (_) => Completer<PracticeInvokeResponse>().future);
      final c = _container(server, timeout: const Duration(milliseconds: 30));
      final notifier = await _ready(c);
      CircleLikesState state() => c.read(practiceCircleLikesProvider);
      // 動態的資料（沒按、41）是先讀的；按讚逾時，回滾成沒按。
      final feed = CircleLikesClock.tick();
      expect(
        await notifier.toggle(
          targetKey: _postKey,
          kind: CircleLikeTargetKind.post,
          serverLiked: false,
          readAt: feed,
          owner: 'user-1',
        ),
        CircleLikeFeedback.failed,
      );
      expect(state().likedFor(_postKey, serverLiked: false, readAt: feed),
          isFalse);

      // 打開串詳情：之後才送出的讀取說按過了（42）。
      final thread = CircleLikesClock.tick();
      notifier.syncFromRead(owner: 'user-1', reads: [read(true, thread)]);

      // 回到動態：跟串詳情一樣是按過、42。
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

      // 在動態再按：收回，兩個畫面都跟著變。
      server.like = (body) => _liked(body['liked'] as bool);
      expect(
        await notifier.toggle(
          targetKey: _postKey,
          kind: CircleLikeTargetKind.post,
          serverLiked: false,
          readAt: feed,
          owner: 'user-1',
        ),
        isNull,
      );
      expect(server.likeCalls.map((call) => call['liked']), [true, false]);
      expect(state().likedFor(_postKey, serverLiked: false, readAt: feed),
          isFalse);
      expect(state().likedFor(_postKey, serverLiked: true, readAt: thread),
          isFalse);
    });

    test('比較舊、或時間一樣的讀取不校正；回來的順序顛倒時，舊的蓋不掉新的', () async {
      final c = _container(_Server(like: (_) => failed));
      final notifier = await _ready(c);
      final before = CircleLikesClock.tick(); // 按之前就送出的讀取
      await failTap(notifier);
      notifier.syncFromRead(owner: 'user-1', reads: [read(true, before)]);
      expect(likedOnOldScreen(c), isFalse, reason: '按之前送出的讀取不知道這一輪');

      final first = CircleLikesClock.tick();
      final second = CircleLikesClock.tick();
      notifier.syncFromRead(owner: 'user-1', reads: [read(true, second)]);
      expect(likedOnOldScreen(c), isTrue);
      notifier.syncFromRead(owner: 'user-1', reads: [read(false, first)]);
      expect(likedOnOldScreen(c), isTrue, reason: '比較早送出、比較晚回來的不蓋掉');
      notifier.syncFromRead(owner: 'user-1', reads: [read(false, second)]);
      expect(likedOnOldScreen(c), isTrue, reason: '讀取時間跟它一樣的不算比較新');
    });

    test('校正過的還能被更新的讀取再校正（逾時的請求沒有取消，可能比讀取晚寫進 server）', () async {
      final c = _container(_Server(like: (_) => failed));
      final notifier = await _ready(c);
      await failTap(notifier);
      notifier.syncFromRead(
          owner: 'user-1', reads: [read(false, CircleLikesClock.tick())]);
      expect(likedOnOldScreen(c), isFalse);
      notifier.syncFromRead(
          owner: 'user-1', reads: [read(true, CircleLikesClock.tick())]);
      expect(likedOnOldScreen(c), isTrue);
    });

    test('正在送的不被讀取校正；送的期間送出的讀取，那一輪結束後也不算', () async {
      final gate = _Gate();
      final server = _Server(like: (_) => failed);
      final c = _container(server);
      final notifier = await _ready(c);
      await failTap(notifier); // 不確定的那一筆：沒按
      server.like = gate.call;
      final round = notifier.toggle(
        targetKey: _postKey,
        kind: CircleLikeTargetKind.post,
        serverLiked: false,
        readAt: _old,
        owner: 'user-1',
      ); // 再按讚
      final during = CircleLikesClock.tick();
      notifier.syncFromRead(owner: 'user-1', reads: [read(false, during)]);
      expect(likedOnOldScreen(c), isTrue, reason: '送的期間照我們按的');
      gate.pending.single.complete(failed);
      expect(await round, CircleLikeFeedback.failed);
      expect(likedOnOldScreen(c), isFalse);
      notifier.syncFromRead(owner: 'user-1', reads: [read(true, during)]);
      expect(likedOnOldScreen(c), isFalse, reason: '送的期間送出的讀取不一定含這一輪');
      notifier.syncFromRead(
          owner: 'user-1', reads: [read(true, CircleLikesClock.tick())]);
      expect(likedOnOldScreen(c), isTrue);
    });

    test('按成功的不被讀取改：server 讀太慢或讀不到時回的「沒按」不擴散到別的畫面（Bruce 選定）', () async {
      final c = _container(_Server());
      final notifier = await _ready(c);
      expect(
        await notifier.toggle(
          targetKey: _postKey,
          kind: CircleLikeTargetKind.post,
          serverLiked: false,
          readAt: _old,
          owner: 'user-1',
        ),
        isNull,
      );
      notifier.syncFromRead(
          owner: 'user-1', reads: [read(false, CircleLikesClock.tick())]);
      expect(likedOnOldScreen(c), isTrue);
    });

    test('各種沒按成功（今天用完、太快、看不到了、失敗、server 說的不一樣）都可以被之後的讀取校正', () async {
      final cases = <FutureOr<PracticeInvokeResponse> Function()>[
        () => _liked(false, capped: true),
        () => const PracticeInvokeResponse(
            status: 429, data: {'code': 'MODEL_RATE_LIMITED'}),
        () => const PracticeInvokeResponse(
            status: 404, data: {'error': 'target_not_found'}),
        () => failed,
        () => _liked(false),
      ];
      for (final respond in cases) {
        final c = _container(_Server(like: (_) => respond()));
        final notifier = await _ready(c);
        await failTap(notifier);
        notifier.syncFromRead(
            owner: 'user-1', reads: [read(true, CircleLikesClock.tick())]);
        expect(likedOnOldScreen(c), isTrue);
      }
    });

    test('別的帳號、沒有帳號的讀取不校正；換帳號後，前一個帳號的讀取晚回來也不碰新帳號', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final c = _container(_Server(like: (_) => failed), owner: owner.stream);
      owner.add('user-1');
      final notifier = await _ready(c);
      await failTap(notifier);
      for (final other in ['user-2', null]) {
        notifier.syncFromRead(
            owner: other, reads: [read(true, CircleLikesClock.tick())]);
        expect(likedOnOldScreen(c), isFalse, reason: '$other');
      }

      final late = CircleLikesClock.tick(); // user-1 送出的讀取，還在路上
      owner.add('user-2');
      await pumpEventQueue();
      await failTap(notifier, owner: 'user-2'); // user-2 自己也有一筆沒按成功的
      notifier.syncFromRead(owner: 'user-1', reads: [
        read(true, late),
        read(true, CircleLikesClock.tick()),
      ]);
      expect(likedOnOldScreen(c), isFalse);
      expect(c.read(practiceCircleLikesProvider).owner, 'user-2');
    });

    test('沒按過的對象不多建一筆（每個畫面照舊用自己的資料），也不換一份新的狀態', () async {
      final c = _container(_Server(like: (_) => failed));
      final notifier = await _ready(c);
      await failTap(notifier);
      final before = c.read(practiceCircleLikesProvider);
      notifier.syncFromRead(owner: 'user-1', reads: [
        read(true, CircleLikesClock.tick(), key: _commentKey),
      ]);
      final after = c.read(practiceCircleLikesProvider);
      expect(identical(after, before), isTrue);
      expect(after.entries.keys, [_postKey]);
    });
  });

  group('讀取回來時交給共用的按讚狀態（#153 主審 P2）', () {
    const failed = PracticeInvokeResponse(
        status: 500, data: {'error': 'practice_circle_failed'});
    const otherKey = 'c:pb_002:2026-12-02:1';

    Future<void> failTap(
      PracticeCircleLikesNotifier notifier,
      String key, [
      CircleLikeTargetKind kind = CircleLikeTargetKind.post,
    ]) async {
      expect(
        await notifier.toggle(
            targetKey: key,
            kind: kind,
            serverLiked: false,
            readAt: _old,
            owner: 'user-1'),
        CircleLikeFeedback.failed,
      );
    }

    bool likedOnOldScreen(ProviderContainer c, String key) => c
        .read(practiceCircleLikesProvider)
        .likedFor(key, serverLiked: false, readAt: _old);

    Map<String, Object?> feedPage(
            List<Map<String, Object?>> items, String? next) =>
        {..._feed(items, _likesOn), 'nextCursor': next};

    Map<String, Object?> profilePage(
            String tab, List<Map<String, Object?>> items, String? next) =>
        {
          'profile': {'author': _author()},
          'tab': tab,
          'items': items,
          'nextCursor': next,
        };

    test('動態：第一頁與載入更多', () async {
      final server = _Server(
        read: (body) => _ok(body['cursor'] == null
            ? feedPage([_post(likedByMe: true, likes: 42)], 'c1')
            : feedPage([_post(key: otherKey, likedByMe: true)], null)),
        like: (_) => failed,
      );
      final c = _container(server);
      final notifier = await _ready(c);
      await failTap(notifier, _postKey);
      await failTap(notifier, otherKey);
      const query = (tab: CircleFeedTab.forYou, topic: null);
      c.listen(practiceCircleFeedProvider(query), (_, __) {});
      await c.read(practiceCircleFeedProvider(query).future);
      expect(likedOnOldScreen(c, _postKey), isTrue);
      expect(likedOnOldScreen(c, otherKey), isFalse);
      await c.read(practiceCircleFeedProvider(query).notifier).loadMore();
      expect(likedOnOldScreen(c, otherKey), isTrue);
    });

    test('動態：貼文底下預覽的留言也校正（server 也標了預覽的按讚）', () async {
      final server = _Server(
        read: (_) => _ok(feedPage([
          {
            ..._post(likes: 42),
            'thread': {
              'status': 'ready',
              'preview': [_comment(likedByMe: true, likes: 4)],
              'myBranchCount': 0,
            },
          },
        ], null)),
        like: (_) => failed,
      );
      final c = _container(server);
      final notifier = await _ready(c);
      await failTap(notifier, _commentKey, CircleLikeTargetKind.comment);
      expect(likedOnOldScreen(c, _commentKey), isFalse);
      const query = (tab: CircleFeedTab.forYou, topic: null);
      c.listen(practiceCircleFeedProvider(query), (_, __) {});
      await c.read(practiceCircleFeedProvider(query).future);
      expect(likedOnOldScreen(c, _commentKey), isTrue);
    });

    test('串詳情：貼文與留言', () async {
      final server = _Server(
        read: (_) => _ok({
          'post': _post(likedByMe: true, likes: 42),
          'comments': [_comment(likedByMe: true, likes: 4)],
          'features': _likesOn,
        }),
        like: (_) => failed,
      );
      final c = _container(server);
      final notifier = await _ready(c);
      await failTap(notifier, _postKey);
      await failTap(notifier, _commentKey, CircleLikeTargetKind.comment);
      c.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      await c.read(practiceCircleThreadProvider(_postKey).future);
      expect(likedOnOldScreen(c, _postKey), isTrue);
      expect(likedOnOldScreen(c, _commentKey), isTrue);
    });

    test('個人頁：貼文分頁的第一頁與載入更多、回覆分頁的留言', () async {
      final server = _Server(
        read: (body) => _ok(switch ((body['tab'], body['cursor'])) {
          ('posts', null) =>
            profilePage('posts', [_post(likedByMe: true, likes: 42)], 'c1'),
          ('posts', _) =>
            profilePage('posts', [_post(key: otherKey, likedByMe: true)], null),
          _ => profilePage(
              'replies',
              [
                {..._reply(), 'comment': _comment(likedByMe: true, likes: 4)}
              ],
              null),
        }),
        like: (_) => failed,
      );
      final c = _container(server);
      final notifier = await _ready(c);
      await failTap(notifier, _postKey);
      await failTap(notifier, otherKey);
      await failTap(notifier, _commentKey, CircleLikeTargetKind.comment);
      const posts = (authorId: 'pb_002', tab: CircleProfileTab.posts);
      const replies = (authorId: 'pb_002', tab: CircleProfileTab.replies);
      c.listen(practiceCircleProfileProvider(posts), (_, __) {});
      await c.read(practiceCircleProfileProvider(posts).future);
      expect(likedOnOldScreen(c, _postKey), isTrue);
      expect(likedOnOldScreen(c, otherKey), isFalse);
      await c.read(practiceCircleProfileProvider(posts).notifier).loadMore();
      expect(likedOnOldScreen(c, otherKey), isTrue);
      expect(likedOnOldScreen(c, _commentKey), isFalse);
      // 回覆分頁開始聽才會讀。
      c.listen(practiceCircleProfileProvider(replies), (_, __) {});
      await c.read(practiceCircleProfileProvider(replies).future);
      expect(likedOnOldScreen(c, _commentKey), isTrue);
    });
  });

  group('畫面', () {
    Widget app(
      _Server server, {
      required String location,
      Duration? timeout,
      Stream<String?>? owner,
    }) {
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
            (ref) => owner ?? Stream<String?>.value('user-1'),
          ),
          practiceChatApiServiceProvider.overrideWithValue(
            PracticeChatApiService(invoker: server.invoke),
          ),
          practiceCircleIntroStoreProvider.overrideWithValue(
            InMemoryPracticeCircleIntroStore(
                seenVersion: kPracticeCircleIntroFullVersion),
          ),
          if (timeout != null)
            circleLikeRequestTimeoutProvider.overrideWithValue(timeout),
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
            owner: 'user-1',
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
                      owner: 'user-1',
                    ),
                    CircleCommentTree(
                      comments: parseCircleComments(
                        [_comment(likedByMe: liked, likes: liked ? 4 : 3)],
                        likesReadAt: readAt,
                      ),
                      now: now,
                      onAuthorTap: (_) {},
                      likeable: true,
                      owner: 'user-1',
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
                    owner: 'user-1',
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

    testWidgets('留著舊資料的動態、串詳情用新的讀取校正、回到動態：愛心、讚數、下一次送出的方向都跟串詳情一樣（#153 主審 P2）',
        (tester) async {
      var likeCalls = 0;
      final server = _Server(
        read: (body) => _ok(body['mode'] == 'practice_circle_thread'
            ? {
                'post': _post(likedByMe: true, likes: 42),
                'comments': const <Object?>[],
                'features': _likesOn,
              }
            : _feed([_post()], _likesOn)),
        // 第一次按讚：server 寫進去了，回應卻沒回來（逾時）。之後照常回。
        like: (body) => likeCalls++ == 0
            ? Completer<PracticeInvokeResponse>().future
            : _liked(body['liked'] as bool),
      );
      await tester.pumpWidget(app(server,
          location: '/', timeout: const Duration(milliseconds: 30)));
      await settle(tester);
      await tester.tap(find.byKey(like));
      await tester.pump(const Duration(milliseconds: 50));
      await settle(tester);
      expect(find.text('沒按成功'), findsOneWidget);
      expect(find.text('41'), findsOneWidget);
      expect(find.byIcon(Icons.favorite_rounded), findsNothing);

      // 打開串詳情：新的讀取說按過了。
      await tester.tap(find.text('排了四十分鐘的蔥油餅，老闆說今天最後一鍋'));
      await settle(tester, 40);
      expect(find.text('42'), findsOneWidget);
      expect(find.byIcon(Icons.favorite_rounded), findsOneWidget);

      // 回到還留著舊資料的動態（沒有重讀）：跟串詳情一樣。
      await tester.tap(find.byTooltip('返回'));
      await settle(tester, 40);
      expect(
        server.calls.where((call) => call['mode'] == 'practice_circle_feed'),
        hasLength(1),
      );
      expect(find.text('42'), findsOneWidget);
      expect(find.byIcon(Icons.favorite_rounded), findsOneWidget);

      // 在動態再按一下：收回，跟在串詳情按會送的一樣。
      await tester.tap(find.byKey(like));
      await settle(tester);
      expect(server.likeCalls.map((call) => call['liked']), [true, false]);
      expect(find.text('41'), findsOneWidget);
      expect(find.byIcon(Icons.favorite_rounded), findsNothing);
    });

    // ── 換帳號（#243）：畫面上的資料是 user-1 讀的；按下去之後、畫面重畫之前換成 user-2 就不送 ──

    /// 動態、串詳情、個人頁：同一則貼文，各自那一頁的回應。
    final surfaces = <(String, String, Map<String, Object?>)>[
      ('動態', '/', _feed([_post()], _likesOn)),
      (
        '串詳情',
        '/practice-moments/thread?key=${Uri.encodeComponent(_postKey)}',
        {
          'post': _post(),
          'comments': [_comment()],
          'features': _likesOn,
        },
      ),
      (
        '個人頁',
        '/practice-moments/profile?id=pb_002',
        {
          'profile': {'author': _author(), 'bio': '早餐店常客', 'followers': 120},
          'tab': 'posts',
          'items': [_post()],
          'nextCursor': null,
        },
      ),
    ];

    /// 打開 [location]，登入者從 user-1 開始。
    Future<_Accounts> pumpAs(
      WidgetTester tester,
      _Server server,
      String location,
    ) async {
      final accounts = _Accounts(server);
      addTearDown(accounts.close);
      await tester.pumpWidget(
        app(server, location: location, owner: accounts.stream),
      );
      await settle(tester);
      return accounts;
    }

    /// 按住 [target]、依序換成 [to] 裡的帳號（只把換帳號的事件送進去，不畫 frame）、再放開：放開時按到的還是
    /// user-1 那一份上的按鈕（同 #242 的測試）。
    Future<void> pressSwitchRelease(
      WidgetTester tester,
      Finder target,
      _Accounts accounts,
      List<String> to,
    ) async {
      final gesture = await tester.startGesture(tester.getCenter(target));
      for (final account in to) {
        accounts.signIn(account);
        await tester.idle();
      }
      await gesture.up();
      await settle(tester);
    }

    for (final (name, location, body) in surfaces) {
      testWidgets('$name的愛心：按下去之後、畫面重畫之前換了帳號，不送、不提示；沒換照常送（#243）',
          (tester) async {
        final server = _Server(read: (_) => _ok(body));
        final accounts = await pumpAs(tester, server, location);
        expect(find.byKey(like), findsOneWidget);

        await pressSwitchRelease(
            tester, find.byKey(like), accounts, ['user-2']);
        expect(server.likeCalls, isEmpty);
        expect(find.byType(SnackBar), findsNothing);
        expect(
          find.descendant(
            of: find.byKey(like),
            matching: find.byIcon(Icons.favorite_border_rounded),
          ),
          findsOneWidget,
          reason: 'user-2 讀的那一份照 server 的',
        );

        // 對照：重畫之後畫面上是 user-2 讀的，照常送；送的是那一則、送出時登入的是 user-2。
        await tester.tap(find.byKey(like));
        await settle(tester);
        expect(server.likeCalls.single, {
          'mode': 'practice_circle_like',
          'targetKey': _postKey,
          'targetKind': 'post',
          'liked': true,
        });
        expect(server.likeAccounts, ['user-2']);
      });
    }

    testWidgets('串詳情的留言：愛心與螢幕閱讀器的「按讚」，換了帳號、畫面重畫之前都不送（#243）', (tester) async {
      final server = _Server(read: (_) => _ok(surfaces[1].$3));
      final accounts = await pumpAs(tester, server, surfaces[1].$2);
      const commentLike = ValueKey('circle-like-$_commentKey');
      const commentNode = ValueKey('circle-comment-$_commentKey');

      await pressSwitchRelease(
        tester,
        find.byKey(commentLike),
        accounts,
        ['user-2'],
      );
      expect(server.likeCalls, isEmpty);

      accounts.signIn('user-1');
      await settle(tester);
      final semantics = tester.ensureSemantics();
      await tester.pump();
      final action = _customActions(tester, find.byKey(commentNode))['按讚']!;
      final node = tester.getSemantics(find.byKey(commentNode));
      accounts.signIn('user-2');
      await tester.idle();
      node.owner!.performAction(node.id, SemanticsAction.customAction, action);
      await settle(tester);
      semantics.dispose();
      expect(server.likeCalls, isEmpty);
      expect(find.byType(SnackBar), findsNothing);

      // 對照：換回 user-1、重畫之後照常送；送的是那則留言、送出時登入的是 user-1。
      accounts.signIn('user-1');
      await settle(tester);
      await tester.tap(find.byKey(commentLike));
      await settle(tester);
      expect(server.likeCalls.single['targetKey'], _commentKey);
      expect(server.likeCalls.single['targetKind'], 'comment');
      expect(server.likeAccounts, ['user-1']);
    });

    testWidgets('按下去之後換成別的帳號又換回來：照常送（看的是帳號，不是第幾次登入，#243）', (tester) async {
      final server = _Server(read: (_) => _ok(_feed([_post()], _likesOn)));
      final accounts = await pumpAs(tester, server, '/');

      await pressSwitchRelease(
        tester,
        find.byKey(like),
        accounts,
        ['user-2', 'user-1'],
      );
      expect(server.likeCalls.single['targetKey'], _postKey);
      expect(server.likeAccounts, ['user-1']);
    });
  });
}
