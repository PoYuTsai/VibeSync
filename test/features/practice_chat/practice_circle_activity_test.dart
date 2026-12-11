// 生活圈的活動頁與鈴鐺（規格 8.5 末的 PR-7e 定案、14.1、14.3，PR-8c）。
//
// 這幾條釘的是活動頁「安靜地錯」的形狀：
// - 動態沒帶未讀數時把鈴鐺清成 0（不知道不是 0）；比打開活動頁早送出的讀取晚回來，把標已讀
//   之前的數字蓋回去；換帳號後前一個帳號的數字或已讀蓋到新帳號。
// - 打開活動頁沒帶 `markSeen`、翻頁也帶；server 沒記下已讀（`seen: false`）卻把鈴鐺歸零。
// - 還不知道留言開著（直接打開活動頁的網址）或留言關著時，送了活動的請求、標了已讀；離開活動頁
//   之後才回來的已讀，把之後讀到的新數字清成 0；同一個帳號登出再登入，收下上一次登入的讀取
//   （#162 主審第 1 輪）。
// - 壞掉的一筆讓整頁消失，或整頁壞掉卻顯示少了幾筆的一頁；留言關著時顯示活動頁。
// - 點一筆進錯的串、沒捲到那一則；那一串看不到時當成錯誤要人重試（規格說是正常狀態）。
//
// 只換掉最外層的網路呼叫與登入身分；中間的 provider、notifier、API 對應都是產品程式碼。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart' show SemanticsAction;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'package:vibesync/app/routes.dart' show buildPracticeCircleThreadScreen;
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_activity_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_activity_unread_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_intro_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_activity.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/presentation/circle_navigation.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_activity_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_feed_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_thread_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_activity_bell.dart';

const _postKey = 'c:pb_002:2026-12-05:0';

String _commentKey(int n) => '$_postKey#w0.$n';

/// 分支節點的鍵：`u:{小寫 UUID}`。
String _node(int i) {
  final hex = i.toRadixString(16);
  return 'u:${hex.padLeft(8, '0')}-0000-4000-8000-${hex.padLeft(12, '0')}';
}

Map<String, Object?> _author({String id = 'pb_005', String name = '小魚'}) => {
      'kind': 'passerby',
      'id': id,
      'displayName': name,
      'handle': 'handle_$id',
      // 不帶 assetId：測試不讀打包的圖，退回字加漸層。
      'avatar': {
        'assetId': null,
        'glyph': name.substring(0, 1),
        'a': '#FFD27A',
        'b': '#FF9F43',
      },
      'canDm': false,
      'simulated': true,
    };

String _ago(Duration ago) =>
    DateTime.now().toUtc().subtract(ago).toIso8601String();

/// 活動頁的一筆。回覆的 [i] 是 AI 那一則的編號，你的那一則是 `100 + i`。
Map<String, Object?> _item(
  int i, {
  String kind = 'reply',
  bool unread = false,
  bool withTarget = true,
  bool withPostAuthor = true,
  String? body,
  String name = '小魚',
  String postKey = _postKey,
  // 預設 30 分鐘前：一小時內的標籤不看日曆日，CI 在 UTC 凌晨 0–3 點跑也不會
  // 變成「昨天 HH:mm」（`momentRelativeLabel` 的小時／昨天分界看日曆日）。
  Duration ago = const Duration(minutes: 30),
}) =>
    {
      'key': _node(i),
      'kind': kind,
      'author': _author(name: name),
      'body': kind == 'reply' ? (body ?? 'AI 回你的第 $i 則') : null,
      'postKey': postKey,
      'postAuthor': withPostAuthor ? _author(id: 'pb_002', name: '米米') : null,
      'target': withTarget ? {'key': _node(100 + i), 'body': '我的第 $i 則'} : null,
      'at': _ago(ago),
      'unread': unread,
    };

Map<String, Object?> _activityPage(
  List<Object?> items, {
  String? nextCursor,
  bool? seen,
  bool replies = true,
  bool circle = true,
}) =>
    {
      'items': items,
      'nextCursor': nextCursor,
      if (seen != null) 'seen': seen,
      'features': {
        'circle': circle,
        'likes': true,
        'replies': replies,
        'dmQuote': false,
      },
      'serverNow': DateTime.now().toUtc().toIso8601String(),
    };

Map<String, Object?> _feedPost() => {
      'kind': 'post',
      'key': _postKey,
      'author': _author(id: 'pb_002', name: '米米'),
      'postedAt': _ago(const Duration(hours: 2)),
      'body': '排了四十分鐘的蔥油餅，老闆說今天最後一鍋',
      'imageUrl': null,
      'imageId': null,
      'topicCode': 'D01',
      'topicTag': '美食',
      'counts': {'likes': 41, 'replies': 6},
      'likedByMe': false,
      'thread': const {'status': 'ready', 'preview': [], 'myBranchCount': 0},
    };

/// 動態的第一頁。[unread] 是 `activity.unread`；null＝不帶 `activity`（server 讀不到）。
Map<String, Object?> _feedPage({
  int? unread,
  bool replies = true,
  bool dmQuote = false,
  String? nextCursor,
}) =>
    {
      'items': [_feedPost()],
      'nextCursor': nextCursor,
      'trending': const [],
      'features': {
        'circle': true,
        'likes': false,
        'replies': replies,
        'dmQuote': dmQuote,
      },
      if (unread != null) 'activity': {'unread': unread},
      'serverNow': DateTime.now().toUtc().toIso8601String(),
    };

Map<String, Object?> _threadPost() => {
      ..._feedPost(),
      'canLike': false,
      'canReply': true,
    };

Map<String, Object?> _comment(int n) => {
      'key': _commentKey(n),
      'n': n,
      'parentN': null,
      'author': _author(id: 'pb_0${10 + n}', name: '路人$n'),
      'body': '第 $n 則留言',
      'postedAt': _ago(Duration(minutes: 90 - n)),
      'likes': 0,
      'likedByMe': false,
    };

/// 你的分支裡的一則：[mine] 是你的回覆，不然是 AI 給你的回覆。內文長一點，串才捲得動。
Map<String, Object?> _branchNode(
  int i, {
  required String parentKey,
  required bool mine,
}) =>
    {
      'key': _node(i),
      'parentKey': parentKey,
      'mine': mine,
      'author': mine ? null : _author(),
      'body': '${mine ? '我' : 'AI'}的第 $i 則：'
          '這一則寫長一點，讓整串超過一個畫面的高度，才看得出有沒有捲過去。',
      'postedAt': _ago(Duration(minutes: 60 - i)),
      'likes': 0,
      'likedByMe': false,
      'likedBy': null,
    };

Map<String, Object?> _thread({
  List<Object?> comments = const [],
  List<Object?> myBranch = const [],
  bool dmQuote = false,
}) =>
    {
      'post': _threadPost(),
      'comments': comments,
      'myBranch': myBranch,
      'features': {
        'circle': true,
        'likes': false,
        'replies': true,
        'dmQuote': dmQuote,
      },
      'serverNow': DateTime.now().toUtc().toIso8601String(),
    };

PracticeInvokeResponse _ok(Object? data) =>
    PracticeInvokeResponse(status: 200, data: data);

PracticeInvokeResponse _error(int status, String error) =>
    PracticeInvokeResponse(status: status, data: {'error': error});

typedef _Respond = FutureOr<PracticeInvokeResponse> Function(
  Map<String, dynamic> body,
);

/// 假的 practice-chat：圖鑑、動態、活動頁、串詳情。每一次呼叫都記下來。
class _Server {
  _Server({_Respond? feed, _Respond? activity, _Respond? thread})
      : feed = feed ?? ((_) => _ok(_feedPage(unread: 3))),
        activity = activity ??
            ((_) => _ok(_activityPage([_item(1, unread: true)], seen: true))),
        thread = thread ?? ((_) => _ok(_thread()));

  _Respond feed;
  _Respond activity;
  _Respond thread;
  final List<Map<String, dynamic>> calls = [];

  List<Map<String, dynamic>> callsOf(String mode) =>
      calls.where((c) => c['mode'] == mode).toList();

  List<Map<String, dynamic>> get activityCalls =>
      callsOf('practice_circle_activity');

  Future<PracticeInvokeResponse> invoke(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    calls.add(body);
    switch (body['mode']) {
      case 'practice_collection':
        return _ok({'profileIds': const <String>[]});
      case 'practice_circle_feed':
        return feed(body);
      case 'practice_circle_activity':
        return activity(body);
      case 'practice_circle_thread':
        return thread(body);
    }
    return _error(400, 'invalid_mode');
  }
}

/// 一個個手動放行的回應：驗回來的先後順序。
class _Gate {
  final List<Completer<PracticeInvokeResponse>> pending = [];

  Future<PracticeInvokeResponse> call(Map<String, dynamic> body) {
    final completer = Completer<PracticeInvokeResponse>();
    pending.add(completer);
    return completer.future;
  }
}

/// 測試的起點：第一個登入的帳號已經從動態知道留言開著（直接打開活動頁的測試用）。只放第一次：
/// 換帳號、登出再登入之後照產品程式碼變回不知道，要底下的動態再讀過第一頁才知道（#162 修正的
/// 預審 P3）。不知道的情況另外測（`knowReplies: false`，留言開關照產品程式碼從動態的第一頁來）。
class _RepliesKnownUnread extends PracticeCircleActivityUnreadNotifier {
  /// 放過了沒有：同一個 notifier 換帳號時會再跑一次 build。
  bool _seeded = false;

  @override
  CircleActivityUnreadState build() {
    final state = super.build();
    if (state.owner == null || _seeded) return state;
    _seeded = true;
    return CircleActivityUnreadState(owner: state.owner, replies: true);
  }
}

ProviderContainer _container(
  _Server server, {
  Stream<String?>? owner,
  bool knowReplies = true,
}) {
  final container = ProviderContainer(overrides: [
    practiceCollectionOwnerProvider.overrideWith(
      (ref) => owner ?? Stream<String?>.value('user-1'),
    ),
    practiceChatApiServiceProvider.overrideWithValue(
      PracticeChatApiService(invoker: server.invoke),
    ),
    if (knowReplies)
      practiceCircleActivityUnreadProvider.overrideWith(_RepliesKnownUnread.new),
  ]);
  addTearDown(container.dispose);
  // 有畫面在看（動態的鈴鐺）。
  container.listen(practiceCircleActivityUnreadProvider, (_, __) {});
  return container;
}

int? _unread(ProviderContainer c) =>
    c.read(practiceCircleActivityUnreadProvider).unread;

bool? _replies(ProviderContainer c) =>
    c.read(practiceCircleActivityUnreadProvider).replies;

bool? _dmQuote(ProviderContainer c) =>
    c.read(practiceCircleActivityUnreadProvider).dmQuote;

const _forYou = (tab: CircleFeedTab.forYou, topic: null);
const _following = (tab: CircleFeedTab.following, topic: null);

/// 動態的一個查詢讀完第一頁（有畫面在看）。
Future<void> _loadFeed(ProviderContainer c) async {
  c.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
  await c.read(practiceCircleFeedProvider(_forYou).future);
}

/// 活動頁讀完第一頁（有畫面在看）。
Future<CircleActivityState> _openActivity(ProviderContainer c) async {
  c.listen(practiceCircleActivityProvider, (_, __) {});
  return c.read(practiceCircleActivityProvider.future);
}

/// 串詳情的假畫面：看得到點進來時帶的參數。
Widget _threadStub(GoRouterState state) {
  final q = state.uri.queryParameters;
  return Scaffold(
    appBar: AppBar(),
    body: Text('thread:${q['key']}|${q['focus']}|${q['from']}'),
  );
}

Widget _app(
  _Server server, {
  Widget home = const PracticeCircleFeedScreen(),
  Stream<String?>? owner,
  Widget Function(GoRouterState state)? thread,
  String initialLocation = '/',
  bool knowReplies = true,
}) {
  final router = GoRouter(
    initialLocation: initialLocation,
    routes: [
      GoRoute(path: '/', builder: (_, __) => home),
      GoRoute(
        path: '/practice-moments/activity',
        builder: (_, __) => const PracticeCircleActivityScreen(),
      ),
      GoRoute(
        path: '/practice-moments/thread',
        builder: (_, state) => (thread ?? _threadStub)(state),
      ),
      GoRoute(
        path: '/practice-moments/profile',
        builder: (_, state) => Scaffold(
          appBar: AppBar(),
          body: Text('profile:${state.uri.queryParameters['id']}'),
        ),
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
          seenVersion: kPracticeCircleIntroFullVersion,
        ),
      ),
      if (knowReplies)
        practiceCircleActivityUnreadProvider
            .overrideWith(_RepliesKnownUnread.new),
    ],
    child: MaterialApp.router(routerConfig: router),
  );
}

/// 讓假 server 的回應（microtask）跑完並畫出來。列表底部的轉圈會讓 pumpAndSettle
/// 永遠等不到，所以用固定幾個 frame。
Future<void> _settle(WidgetTester tester, [int frames = 6]) async {
  for (var i = 0; i < frames; i++) {
    await tester.pump(const Duration(milliseconds: 16));
  }
}

Finder _tile(int i) => find.byKey(ValueKey('circle-activity-${_node(i)}'));

void main() {
  group('entity', () {
    test('一筆：回覆有內文、按讚沒有；你的那一則讀不到是 null；時刻轉 UTC；未讀只認 true', () {
      final reply = CircleActivityItem.fromJson(_item(1, unread: true))!;
      expect(reply.key, _node(1));
      expect(reply.kind, CircleActivityKind.reply);
      expect(reply.author.displayName, '小魚');
      expect(reply.body, 'AI 回你的第 1 則');
      expect(reply.postKey, _postKey);
      expect(reply.postAuthor?.displayName, '米米');
      expect([reply.target?.key, reply.target?.body], [_node(101), '我的第 1 則']);
      expect(reply.at.isUtc, isTrue);
      expect(reply.unread, isTrue);
      expect(reply.focusKey, _node(1), reason: '回覆捲到 AI 的那一則');

      final like = CircleActivityItem.fromJson({
        ..._item(2, kind: 'like'),
        'body': '按讚不該有內文',
      })!;
      expect(like.kind, CircleActivityKind.like);
      expect(like.body, isNull);
      expect(like.focusKey, _node(102), reason: '按讚捲到被按讚的你的那一則');

      final noTarget =
          CircleActivityItem.fromJson(_item(3, kind: 'like', withTarget: false))!;
      expect(noTarget.target, isNull);
      expect(noTarget.focusKey, isNull, reason: '讀不到你的那一則就不捲');

      final odd = CircleActivityItem.fromJson({
        ..._item(4, withPostAuthor: false),
        'unread': 'true',
        'target': {'key': _node(104).toUpperCase(), 'body': '我的'},
      })!;
      expect(odd.postAuthor, isNull);
      expect(odd.unread, isFalse);
      expect(odd.target, isNull, reason: '你的那一則的鍵不對就當讀不到，這一筆照樣列');
      expect(
        CircleActivityItem.fromJson({
          ..._item(5),
          'target': {'key': _node(105), 'body': '  '},
        })!.target,
        isNull,
      );
    });

    test('壞掉的一筆回 null：鍵、種類、作者、貼文鍵、時刻要對；回覆一定要有內文', () {
      final broken = <Object?>[
        {..._item(1), 'key': _node(1).toUpperCase()},
        {..._item(1), 'key': '$_postKey#w0.1'},
        {..._item(1), 'kind': 'mention'},
        {..._item(1), 'kind': null},
        {..._item(1), 'author': null},
        {..._item(1), 'author': {'kind': 'passerby', 'id': 'pb_005'}},
        {..._item(1), 'postKey': 'c:pb_002:2026-13-40:0'},
        {..._item(1), 'postKey': null},
        {..._item(1), 'at': 'yesterday'},
        {..._item(1), 'at': null},
        {..._item(1), 'body': '   '},
        {..._item(1), 'body': null},
        'junk',
        null,
      ];
      for (final raw in broken) {
        expect(CircleActivityItem.fromJson(raw), isNull, reason: '$raw');
      }
    });

    test('一頁：items 不是陣列、游標壞掉才整頁失敗；壞的一筆只丟那一筆，重複的鍵留第一筆', () {
      final page = CircleActivityPage.fromJson(_activityPage(
        [
          _item(1, body: '第一次'),
          {..._item(2), 'kind': 'mention'},
          _item(1, body: '重複的鍵'),
          _item(3, kind: 'like'),
        ],
        nextCursor: 'cursor-2',
        seen: true,
      ))!;
      expect(page.items.map((i) => i.key), [_node(1), _node(3)]);
      expect(page.items.first.body, '第一次');
      expect(page.nextCursor, 'cursor-2');
      expect(page.seen, isTrue);
      expect([page.features.circle, page.features.replies], [true, true]);
      expect(() => page.items.add(page.items.first), throwsUnsupportedError);

      expect(CircleActivityPage.fromJson(_activityPage([]))!.seen, isNull,
          reason: '沒帶 markSeen 時 server 不回 seen');
      expect(
        CircleActivityPage.fromJson({..._activityPage([]), 'seen': 'true'})!.seen,
        isNull,
      );
      expect(
        CircleActivityPage.fromJson(_activityPage([], seen: false))!.seen,
        isFalse,
      );

      for (final raw in <Map<String, Object?>>[
        {..._activityPage([]), 'items': null},
        {..._activityPage([]), 'items': 'x'},
        {..._activityPage([]), 'nextCursor': ''},
        {..._activityPage([]), 'nextCursor': '  '},
        {..._activityPage([]), 'nextCursor': 7},
      ]) {
        expect(CircleActivityPage.fromJson(raw), isNull, reason: '$raw');
      }
    });

    test('動態的第一頁讀 activity.unread：沒帶、型別不對、負數都是不知道（null），不是 0', () {
      int? unreadOf(Object? activity, {bool omit = false}) {
        final raw = {..._feedPage()};
        if (!omit) raw['activity'] = activity;
        return CircleFeedPage.fromJson(raw)!.activityUnread;
      }

      expect(unreadOf({'unread': 3}), 3);
      expect(unreadOf({'unread': 0}), 0);
      expect(unreadOf(null, omit: true), isNull);
      expect(unreadOf(null), isNull);
      expect(unreadOf('3'), isNull);
      expect(unreadOf({'unread': -1}), isNull);
      expect(unreadOf({'unread': 3.0}), isNull);
      expect(unreadOf({'unread': '3'}), isNull);
      expect(unreadOf(const {}), isNull);
    });
  });

  group('API', () {
    test('請求：預設只帶 mode；打開時帶 markSeen: true；翻頁帶游標；空的游標不送', () async {
      final server = _Server(activity: (_) => _ok(_activityPage([])));
      final api = PracticeChatApiService(invoker: server.invoke);
      await api.fetchPracticeCircleActivity();
      await api.fetchPracticeCircleActivity(markSeen: true);
      await api.fetchPracticeCircleActivity(cursor: 'c2');
      await api.fetchPracticeCircleActivity(cursor: '', markSeen: false);
      expect(server.activityCalls, [
        {'mode': 'practice_circle_activity'},
        {'mode': 'practice_circle_activity', 'markSeen': true},
        {'mode': 'practice_circle_activity', 'cursor': 'c2'},
        {'mode': 'practice_circle_activity'},
      ]);
    });

    test('沒有活動頁回 null：旗標關或舊 server、404 unavailable、features 沒開留言或生活圈', () async {
      for (final response in <PracticeInvokeResponse>[
        _error(400, 'invalid_mode'),
        _error(404, 'practice_circle_activity_unavailable'),
        _ok(_activityPage([_item(1)], replies: false)),
        _ok(_activityPage([_item(1)], circle: false)),
        _ok({..._activityPage([_item(1)])}..remove('features')),
      ]) {
        final server = _Server(activity: (_) => response);
        final api = PracticeChatApiService(invoker: server.invoke);
        expect(await api.fetchPracticeCircleActivity(), isNull,
            reason: '${response.status} ${response.data}');
      }
    });

    test('其他失敗丟例外（畫面顯示重試），不回少了列的一頁', () async {
      for (final response in <PracticeInvokeResponse>[
        _error(500, 'practice_circle_failed'),
        _error(404, 'post_not_found'),
        _error(429, 'rate_limited'),
        _ok('not a map'),
        _ok({..._activityPage([]), 'items': null}),
        _ok({..._activityPage([]), 'nextCursor': ''}),
      ]) {
        final server = _Server(activity: (_) => response);
        final api = PracticeChatApiService(invoker: server.invoke);
        await expectLater(
          api.fetchPracticeCircleActivity(),
          throwsA(isA<PracticeGenerationFailedException>()),
          reason: '${response.status} ${response.data}',
        );
      }
    });
  });

  group('鈴鐺的未讀數', () {
    test('動態的第一頁帶的數字給鈴鐺；沒帶時照舊（不清成 0），翻頁不動它', () async {
      var unread = 4 as int?;
      final server = _Server(feed: (body) {
        if (body['cursor'] != null) {
          return _ok({..._feedPage(unread: 9), 'items': const []});
        }
        return _ok(_feedPage(unread: unread, nextCursor: 'c2'));
      });
      final c = _container(server);
      expect(_unread(c), isNull, reason: '還沒讀到是不知道');
      await _loadFeed(c);
      expect(_unread(c), 4);

      await c.read(practiceCircleFeedProvider(_forYou).notifier).loadMore();
      expect(server.callsOf('practice_circle_feed').last['cursor'], 'c2');
      expect(_unread(c), 4, reason: '翻頁那一頁帶的不算');

      unread = null;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      expect(_unread(c), 4, reason: '沒帶 activity 是不知道，不是 0');

      unread = 0;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      expect(_unread(c), 0);
    });

    test('打開活動頁、server 記下已讀（seen: true）才歸零；seen: false 或沒帶都照舊', () async {
      for (final (seen, expected) in <(bool?, int)>[
        (true, 0),
        (false, 5),
        (null, 5),
      ]) {
        final server = _Server(
          feed: (_) => _ok(_feedPage(unread: 5)),
          activity: (_) => _ok(_activityPage([_item(1)], seen: seen)),
        );
        final c = _container(server);
        await _loadFeed(c);
        await _openActivity(c);
        expect(_unread(c), expected, reason: 'seen: $seen');
      }
    });

    test('比打開活動頁早送出的動態讀取晚回來：不把標已讀之前的數字蓋回去；之後送出的照收', () async {
      final gate = _Gate();
      var gated = false;
      final server = _Server(
        feed: (body) => gated ? gate(body) : _ok(_feedPage(unread: 2)),
        activity: (_) => _ok(_activityPage([_item(1)], seen: true)),
      );
      final c = _container(server);
      await _loadFeed(c);
      expect(_unread(c), 2);

      gated = true;
      final refresh =
          c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect(gate.pending, hasLength(1), reason: '重整送出了，還沒回來');

      await _openActivity(c);
      expect(_unread(c), 0);

      gate.pending.single.complete(_ok(_feedPage(unread: 7)));
      await refresh;
      expect(_unread(c), 0, reason: '送出時還沒標已讀，那個 7 可能是標之前的');

      gated = false;
      server.feed = (_) => _ok(_feedPage(unread: 1));
      await c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      expect(_unread(c), 1, reason: '標已讀之後才送出的照收（新的回應）');
    });

    test('兩次讀取先後顛倒回來：比較早送出的那一次晚回來時不收（數字一樣也算比較新）', () async {
      final forYou = _Gate();
      final following = _Gate();
      var gated = false;
      final server = _Server(feed: (body) {
        if (!gated) return _ok(_feedPage(unread: 4));
        return body['tab'] == 'following' ? following(body) : forYou(body);
      });
      final c = _container(server);
      await _loadFeed(c);
      expect(_unread(c), 4);

      // 先送為你推薦的重整，再送追蹤中的第一頁。
      gated = true;
      final refresh =
          c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect(forYou.pending, hasLength(1));
      c.listen(practiceCircleFeedProvider(_following), (_, __) {});
      await pumpEventQueue();
      expect(following.pending, hasLength(1));

      // 晚送出的先回來，數字跟現在一樣。
      following.pending.single.complete(_ok(_feedPage(unread: 4)));
      await pumpEventQueue();
      expect(_unread(c), 4);

      forYou.pending.single.complete(_ok(_feedPage(unread: 3)));
      await refresh;
      expect(_unread(c), 4, reason: '為你推薦比較早送出，它的 3 比較舊');
    });

    test('換帳號：數字與留言開關變回不知道；前一個帳號的已讀與讀取不寫進新帳號', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final feedGate = _Gate();
      final activityGate = _Gate();
      var gateFeed = false;
      final server = _Server(
        feed: (body) => gateFeed ? feedGate(body) : _ok(_feedPage(unread: 6)),
        activity: activityGate.call,
      );
      final c = _container(server, owner: owner.stream, knowReplies: false);
      owner.add('user-1');
      await _loadFeed(c);
      expect(c.read(practiceCircleActivityUnreadProvider).owner, 'user-1');
      expect([_unread(c), _replies(c)], [6, true]);

      // user-1 打開活動頁，回來之前換成 user-2（user-2 的動態也還沒回來）。
      c.listen(practiceCircleActivityProvider, (_, __) {});
      await pumpEventQueue();
      expect(activityGate.pending, hasLength(1));
      gateFeed = true;
      owner.add('user-2');
      await pumpEventQueue();
      final state = c.read(practiceCircleActivityUnreadProvider);
      expect([state.owner, state.unread, state.replies], ['user-2', null, null]);
      expect(activityGate.pending, hasLength(1),
          reason: 'user-2 還不知道留言開著，活動頁不讀');

      // user-1 的已讀先回來：不寫進 user-2，也不讓 user-2 已經送出的讀取作廢。
      activityGate.pending.first
          .complete(_ok(_activityPage([_item(1)], seen: true)));
      await pumpEventQueue();
      expect(_unread(c), isNull, reason: 'user-1 的已讀不寫進 user-2');

      feedGate.pending.single.complete(_ok(_feedPage(unread: 8)));
      await pumpEventQueue();
      expect(_unread(c), 8, reason: 'user-2 自己的動態帶的，照收');
      expect(activityGate.pending, hasLength(2),
          reason: '知道 user-2 的留言開著了，開著的活動頁這時才讀');

      final notifier = c.read(practiceCircleActivityUnreadProvider.notifier);
      notifier.observe(
        owner: 'user-1',
        unread: 3,
        replies: false,
        ticket: notifier.beginRead(),
      );
      expect([_unread(c), _replies(c)], [8, true],
          reason: 'user-1 的讀取不寫進 user-2');
      notifier.markSeen(owner: 'user-1', ticket: notifier.beginRead());
      expect(_unread(c), 8);
    });

    test('未登入（含空白的帳號 id）：不記數字，也不歸零', () async {
      final c = _container(_Server(), owner: Stream<String?>.value(null));
      await c.read(practiceCollectionOwnerProvider.future);
      final notifier = c.read(practiceCircleActivityUnreadProvider.notifier);
      for (final owner in [null, '  ']) {
        notifier.observe(
          owner: owner,
          unread: 3,
          replies: true,
          ticket: notifier.beginRead(),
        );
        notifier.markSeen(owner: owner, ticket: notifier.beginRead());
      }
      expect([_unread(c), _replies(c)], [null, null]);
    });
  });

  group('活動頁只在知道留言開著時才讀（#162 主審 P1）', () {
    testWidgets('直接打開活動頁的網址（這次登入還沒讀過動態）：不送請求、不標已讀，顯示休息中；重整也不送',
        (tester) async {
      final server = _Server();
      await tester.pumpWidget(_app(
        server,
        initialLocation: '/practice-moments/activity',
        knowReplies: false,
      ));
      await _settle(tester);
      expect(
        find.byKey(PracticeCircleActivityScreen.unavailableKey),
        findsOneWidget,
      );
      expect(find.byType(PracticeCircleFeedScreen), findsNothing,
          reason: '直接打開的，底下沒有動態');

      final container = ProviderScope.containerOf(
        tester.element(find.byType(PracticeCircleActivityScreen)),
      );
      await container.read(practiceCircleActivityProvider.notifier).refresh();
      await _settle(tester);
      expect(
        find.byKey(PracticeCircleActivityScreen.unavailableKey),
        findsOneWidget,
      );
      expect(server.activityCalls, isEmpty);
      expect(server.calls.where((call) => call['markSeen'] == true), isEmpty);
    });

    test('動態讀到留言關著（含生活圈關著）：活動頁不讀；讀到開著時，開著的活動頁這時才讀', () async {
      var replies = false;
      var circleOff = false;
      final server = _Server(
        feed: (_) => circleOff
            ? _error(400, 'invalid_mode')
            : _ok(_feedPage(unread: 2, replies: replies)),
      );
      final c = _container(server, knowReplies: false);
      expect(_replies(c), isNull, reason: '還沒讀到動態是不知道');
      await _loadFeed(c);
      expect(_replies(c), isFalse);

      expect((await _openActivity(c)).unavailable, isTrue);
      final notifier = c.read(practiceCircleActivityProvider.notifier);
      await notifier.refresh();
      expect(server.activityCalls, isEmpty, reason: '關著：打開、重整都不送');

      replies = true;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect(_replies(c), isTrue);
      expect(server.activityCalls, [
        {'mode': 'practice_circle_activity', 'markSeen': true},
      ]);
      expect(
        c.read(practiceCircleActivityProvider).requireValue.unavailable,
        isFalse,
      );

      // 生活圈整個關掉（動態讀到 invalid_mode）：也算留言沒開。
      circleOff = true;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect(_replies(c), isFalse);
      await c.read(practiceCircleActivityProvider.notifier).refresh();
      expect(server.activityCalls, hasLength(1), reason: '關掉之後重整不再送');
      expect(
        c.read(practiceCircleActivityProvider).requireValue.unavailable,
        isTrue,
      );
    });

    test('留言開關也只收比較新的讀取：比較早送出的那一次晚回來時不收', () async {
      final forYou = _Gate();
      final following = _Gate();
      final server = _Server(
        feed: (body) =>
            body['tab'] == 'following' ? following(body) : forYou(body),
      );
      final c = _container(server, knowReplies: false);
      c.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      await pumpEventQueue();
      c.listen(practiceCircleFeedProvider(_following), (_, __) {});
      await pumpEventQueue();
      expect([forYou.pending.length, following.pending.length], [1, 1]);

      // 晚送出的（追蹤中）先回來：留言關了。
      following.pending.single
          .complete(_ok(_feedPage(unread: 1, replies: false)));
      await pumpEventQueue();
      expect(_replies(c), isFalse);

      forYou.pending.single.complete(_ok(_feedPage(unread: 1)));
      await pumpEventQueue();
      expect(_replies(c), isFalse, reason: '為你推薦比較早送出，它說的開著比較舊');
    });

    test('活動頁的第一頁讀到留言關了：記成沒開，之後重整不再送；動態再讀到開著才又讀（#162 修正的預審 P3）',
        () async {
      var activityOff = false;
      final server = _Server(
        activity: (_) => activityOff
            ? _error(400, 'invalid_mode')
            : _ok(_activityPage([_item(1)], seen: true)),
      );
      final c = _container(server, knowReplies: false);
      await _loadFeed(c);
      expect(_replies(c), isTrue);

      activityOff = true;
      expect((await _openActivity(c)).unavailable, isTrue);
      await pumpEventQueue();
      expect(_replies(c), isFalse, reason: '活動的 API 說留言沒開');
      final notifier = c.read(practiceCircleActivityProvider.notifier);
      await notifier.refresh();
      await notifier.refresh();
      await pumpEventQueue();
      expect(server.activityCalls, hasLength(1), reason: '記成沒開之後重整不再送');
      expect(
        c.read(practiceCircleActivityProvider).requireValue.unavailable,
        isTrue,
      );

      activityOff = false;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect(_replies(c), isTrue);
      expect(server.activityCalls, hasLength(2),
          reason: '動態再讀到開著，開著的活動頁這時才讀');
      expect(
        c.read(practiceCircleActivityProvider).requireValue.unavailable,
        isFalse,
      );
    });

    test('活動頁翻頁讀到留言關了：顯示休息中，一樣記成沒開', () async {
      var activityOff = false;
      final server = _Server(
        activity: (_) => activityOff
            ? _error(404, 'practice_circle_activity_unavailable')
            : _ok(_activityPage([_item(1)], nextCursor: 'c2', seen: true)),
      );
      final c = _container(server, knowReplies: false);
      await _loadFeed(c);
      await _openActivity(c);

      activityOff = true;
      await c.read(practiceCircleActivityProvider.notifier).loadMore();
      await pumpEventQueue();
      expect(server.activityCalls.last['cursor'], 'c2');
      expect(_replies(c), isFalse);
      expect(
        c.read(practiceCircleActivityProvider).requireValue.unavailable,
        isTrue,
      );
      await c.read(practiceCircleActivityProvider.notifier).refresh();
      expect(server.activityCalls, hasLength(2), reason: '之後重整不再送');
    });

    test('動態翻頁讀到生活圈關了：也記成留言沒開，活動頁不讀', () async {
      var circleOff = false;
      final server = _Server(
        feed: (_) => circleOff
            ? _error(400, 'invalid_mode')
            : _ok(_feedPage(unread: 2, nextCursor: 'f2')),
      );
      final c = _container(server, knowReplies: false);
      await _loadFeed(c);
      expect(_replies(c), isTrue);

      circleOff = true;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).loadMore();
      await pumpEventQueue();
      expect(server.callsOf('practice_circle_feed').last['cursor'], 'f2');
      expect(
        c.read(practiceCircleFeedProvider(_forYou)).requireValue.unavailable,
        isTrue,
      );
      expect(_replies(c), isFalse);
      expect(_unread(c), 2, reason: '沒帶未讀數，數字照舊');
      expect((await _openActivity(c)).unavailable, isTrue);
      expect(server.activityCalls, isEmpty);
    });

    test('活動頁說留言沒開，但比它晚送出的動態讀取說開著：照收開著（號碼照送出的先後）', () async {
      final activity = _Gate();
      final feed = _Gate();
      var gateFeed = false;
      final server = _Server(
        feed: (body) => gateFeed ? feed(body) : _ok(_feedPage(unread: 2)),
        activity: activity.call,
      );
      final c = _container(server, knowReplies: false);
      await _loadFeed(c);
      c.listen(practiceCircleActivityProvider, (_, __) {});
      await pumpEventQueue();
      expect(activity.pending, hasLength(1));

      gateFeed = true;
      final refreshing =
          c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect(feed.pending, hasLength(1));
      feed.pending.single.complete(_ok(_feedPage(unread: 2)));
      await refreshing;

      activity.pending.single.complete(_error(400, 'invalid_mode'));
      await pumpEventQueue();
      expect(_replies(c), isTrue, reason: '動態的讀取比較晚送出，它說的開著比較新');
    });
  });

  group('私訊引用的開關（✈︎ 與聊天看的那一份，PR-9c）', () {
    // 翻頁與串詳情也記，以最新送出的那次為準（#173 主審第 1 輪 P2）。
    test('翻到的下一頁也記：說關了就是關了，再翻一頁說開了也照記', () async {
      var laterDmQuote = false;
      final server = _Server(
        feed: (body) => body['cursor'] == null
            ? _ok(_feedPage(dmQuote: true, nextCursor: 'f2'))
            : _ok(_feedPage(dmQuote: laterDmQuote, nextCursor: 'f3')),
      );
      final c = _container(server, knowReplies: false);
      await _loadFeed(c);
      expect(_dmQuote(c), isTrue);
      final feed = c.read(practiceCircleFeedProvider(_forYou).notifier);

      await feed.loadMore(manual: true);
      expect(_dmQuote(c), isFalse, reason: '第二頁說關了');
      expect(
        c.read(practiceCircleFeedProvider(_forYou)).value!.features.dmQuote,
        isTrue,
        reason: '這一份的 features 照舊是第一頁的',
      );

      laterDmQuote = true;
      await feed.loadMore(manual: true);
      expect(_dmQuote(c), isTrue, reason: '再翻一頁說開了');
    });

    test('翻頁也照送出的先後：比它晚送出的另一個分頁先回來，翻頁晚回來時不收', () async {
      final gate = _Gate();
      var gated = false;
      final server = _Server(
        feed: (body) => gated
            ? gate(body)
            : _ok(_feedPage(dmQuote: true, nextCursor: 'f2')),
      );
      final c = _container(server, knowReplies: false);
      await _loadFeed(c);
      gated = true;
      final more =
          c.read(practiceCircleFeedProvider(_forYou).notifier).loadMore();
      await pumpEventQueue();
      c.listen(practiceCircleFeedProvider(_following), (_, __) {});
      await pumpEventQueue();
      expect(gate.pending, hasLength(2));

      gate.pending[1].complete(_ok(_feedPage(dmQuote: true)));
      await pumpEventQueue();
      gate.pending[0].complete(_ok(_feedPage(dmQuote: false, nextCursor: 'f3')));
      await more;
      await pumpEventQueue();
      expect(_dmQuote(c), isTrue, reason: '翻頁比較早送出，它說的關了比較舊');
    });

    test('串詳情也記：說關了就是關了、說開了照記；生活圈關著算關了', () async {
      var threadDmQuote = false;
      var circleOff = false;
      final server = _Server(
        feed: (_) => _ok(_feedPage(dmQuote: true)),
        thread: (_) => circleOff
            ? _error(400, 'invalid_mode')
            : _ok(_thread(dmQuote: threadDmQuote)),
      );
      final c = _container(server, knowReplies: false);
      await _loadFeed(c);
      expect(_dmQuote(c), isTrue);
      c.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      final thread = c.read(practiceCircleThreadProvider(_postKey).notifier);

      await c.read(practiceCircleThreadProvider(_postKey).future);
      expect(_dmQuote(c), isFalse, reason: '串詳情說關了');

      threadDmQuote = true;
      await thread.refresh();
      expect(_dmQuote(c), isTrue);

      circleOff = true;
      await thread.refresh();
      expect(c.read(practiceCircleThreadProvider(_postKey)).value!.unavailable,
          isTrue);
      expect(_dmQuote(c), isFalse, reason: '生活圈關了');
    });

    test('串詳情也照送出的先後：比它晚送出的動態先回來，串詳情晚回來時不收', () async {
      final threadGate = _Gate();
      var feedDmQuote = false;
      final server = _Server(
        feed: (_) => _ok(_feedPage(dmQuote: feedDmQuote)),
        thread: threadGate.call,
      );
      final c = _container(server, knowReplies: false);
      await _loadFeed(c);
      expect(_dmQuote(c), isFalse);
      c.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      await pumpEventQueue();
      expect(threadGate.pending, hasLength(1));

      feedDmQuote = true;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      expect(_dmQuote(c), isTrue);
      threadGate.pending.single.complete(_ok(_thread(dmQuote: false)));
      await pumpEventQueue();
      expect(_dmQuote(c), isTrue, reason: '串詳情比較早送出，它說的關了比較舊');
    });

    test('動態的第一頁記下開著沒有；比較早送出的那一次晚回來時不收', () async {
      final forYou = _Gate();
      final following = _Gate();
      final server = _Server(
        feed: (body) =>
            body['tab'] == 'following' ? following(body) : forYou(body),
      );
      final c = _container(server, knowReplies: false);
      expect(_dmQuote(c), isNull, reason: '還沒讀到動態是不知道');
      c.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      await pumpEventQueue();
      c.listen(practiceCircleFeedProvider(_following), (_, __) {});
      await pumpEventQueue();

      following.pending.single.complete(_ok(_feedPage(dmQuote: true)));
      await pumpEventQueue();
      expect(_dmQuote(c), isTrue);

      forYou.pending.single.complete(_ok(_feedPage(dmQuote: false)));
      await pumpEventQueue();
      expect(_dmQuote(c), isTrue, reason: '為你推薦比較早送出，它說的關著比較舊');
    });

    test('生活圈關著（第一頁或翻頁）記成沒開；已讀不動它；換帳號變回不知道', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      var circleOff = false;
      var gateFeed = false;
      final feedGate = _Gate();
      final server = _Server(
        feed: (body) => gateFeed
            ? feedGate(body)
            : circleOff
                ? _error(400, 'invalid_mode')
                : _ok(_feedPage(unread: 2, dmQuote: true, nextCursor: 'f2')),
        activity: (_) => _ok(_activityPage([_item(1)], seen: true)),
      );
      final c = _container(server, owner: owner.stream);
      owner.add('user-1');
      await _loadFeed(c);
      expect(_dmQuote(c), isTrue);

      await _openActivity(c);
      expect(_unread(c), 0);
      expect(_dmQuote(c), isTrue, reason: '標已讀只動數字');

      circleOff = true;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).loadMore();
      await pumpEventQueue();
      expect(_dmQuote(c), isFalse, reason: '翻頁讀到生活圈關了');

      circleOff = false;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect(_dmQuote(c), isTrue);
      circleOff = true;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect(_dmQuote(c), isFalse, reason: '第一頁讀到生活圈關了');

      circleOff = false;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect(_dmQuote(c), isTrue);
      // user-2 的動態還在路上：還不知道。
      gateFeed = true;
      owner.add('user-2');
      await pumpEventQueue();
      final state = c.read(practiceCircleActivityUnreadProvider);
      expect([state.owner, state.dmQuote], ['user-2', isNull]);
      feedGate.pending.single.complete(_ok(_feedPage(dmQuote: false)));
      await pumpEventQueue();
      expect(_dmQuote(c), isFalse);
    });
  });

  group('標已讀的號碼與登入世代（#162 主審 P2）', () {
    test('離開活動頁之後動態讀到新的未讀數，舊的已讀最後才回來：不清成 0', () async {
      final activityGate = _Gate();
      var feedUnread = 3;
      final server = _Server(
        feed: (_) => _ok(_feedPage(unread: feedUnread)),
        activity: activityGate.call,
      );
      final c = _container(server, knowReplies: false);
      await _loadFeed(c);
      expect(_unread(c), 3);

      // 打開活動頁：標已讀送出了、還沒回來，就離開。
      final page = c.listen(practiceCircleActivityProvider, (_, __) {});
      await pumpEventQueue();
      expect(activityGate.pending, hasLength(1));
      page.close();
      await pumpEventQueue();

      // 回到動態，有人新回了你：重整讀到 1。
      feedUnread = 1;
      await c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      expect(_unread(c), 1);

      activityGate.pending.single
          .complete(_ok(_activityPage([_item(1)], seen: true)));
      await pumpEventQueue();
      expect(_unread(c), 1, reason: '這個 1 是比標已讀晚送出的讀取帶的，比較新');
    });

    test('比標已讀晚送出的動態讀取還在路上、已讀先回來：歸零，那個讀取回來時照收', () async {
      final activityGate = _Gate();
      final feedGate = _Gate();
      var gateFeed = false;
      final server = _Server(
        feed: (body) => gateFeed ? feedGate(body) : _ok(_feedPage(unread: 3)),
        activity: activityGate.call,
      );
      final c = _container(server, knowReplies: false);
      await _loadFeed(c);

      final page = c.listen(practiceCircleActivityProvider, (_, __) {});
      await pumpEventQueue();
      page.close();
      gateFeed = true;
      final refresh =
          c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect([activityGate.pending.length, feedGate.pending.length], [1, 1]);

      activityGate.pending.single
          .complete(_ok(_activityPage([_item(1)], seen: true)));
      await pumpEventQueue();
      expect(_unread(c), 0);

      feedGate.pending.single.complete(_ok(_feedPage(unread: 1)));
      await refresh;
      expect(_unread(c), 1, reason: '那個讀取比標已讀晚送出，不作廢');
    });

    test('很快離開活動頁、之後沒有讀過動態：已讀晚回來照樣歸零', () async {
      final activityGate = _Gate();
      final server = _Server(
        feed: (_) => _ok(_feedPage(unread: 3)),
        activity: activityGate.call,
      );
      final c = _container(server, knowReplies: false);
      await _loadFeed(c);

      final page = c.listen(practiceCircleActivityProvider, (_, __) {});
      await pumpEventQueue();
      page.close();
      await pumpEventQueue();
      activityGate.pending.single
          .complete(_ok(_activityPage([_item(1)], seen: true)));
      await pumpEventQueue();
      expect(_unread(c), 0, reason: 'server 已經記下已讀，之後也沒有比它新的讀取');
    });

    test('同一個帳號登出再登入：上一次登入還在路上的讀取與已讀，回來時都不收', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final feedGate = _Gate();
      final activityGate = _Gate();
      var gateFeed = false;
      int? feedUnread = 4;
      final server = _Server(
        feed: (body) =>
            gateFeed ? feedGate(body) : _ok(_feedPage(unread: feedUnread)),
        activity: activityGate.call,
      );
      final c = _container(server, owner: owner.stream, knowReplies: false);
      owner.add('user-1');
      await _loadFeed(c);
      expect(_unread(c), 4);

      // 上一次登入：動態的重整與活動頁的標已讀都送出了，還沒回來。
      gateFeed = true;
      final refresh =
          c.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      final page = c.listen(practiceCircleActivityProvider, (_, __) {});
      await pumpEventQueue();
      expect([feedGate.pending.length, activityGate.pending.length], [1, 1]);
      page.close();

      // 登出再登入同一個帳號；新登入讀到的動態沒帶未讀數。
      owner.add(null);
      await pumpEventQueue();
      gateFeed = false;
      feedUnread = null;
      owner.add('user-1');
      await pumpEventQueue();
      expect(server.callsOf('practice_circle_feed'), hasLength(3));
      expect([_unread(c), _replies(c)], [null, true]);

      // 上一次登入的讀取與已讀最後才回來：帳號一樣，也不收。
      feedGate.pending.single.complete(_ok(_feedPage(unread: 9)));
      await refresh;
      await pumpEventQueue();
      expect(_unread(c), isNull, reason: '上一次登入的讀取不收');
      activityGate.pending.single
          .complete(_ok(_activityPage([_item(1)], seen: true)));
      await pumpEventQueue();
      expect(_unread(c), isNull, reason: '上一次登入的已讀也不收（不知道不是 0）');
    });

    test('剛換帳號、還沒重建就拿號碼：那個號碼照收（拿號碼時先做完重建，#162 修正的預審 P3）', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final c = _container(_Server(), owner: owner.stream, knowReplies: false);
      owner.add('user-1');
      await pumpEventQueue();
      final notifier = c.read(practiceCircleActivityUnreadProvider.notifier);
      expect(c.read(practiceCircleActivityUnreadProvider).owner, 'user-1');

      owner.add('user-2');
      // 只讓帳號的事件送到（microtask）；鈴鐺那一份的重建 Riverpod 排在下一輪 event loop，還沒做。
      for (var i = 0; i < 20; i++) {
        await Future<void>.microtask(() {});
      }
      expect(c.read(practiceCollectionOwnerProvider).valueOrNull, 'user-2');
      final ticket = notifier.beginRead();
      notifier.observe(owner: 'user-2', unread: 4, replies: true, ticket: ticket);
      expect([_unread(c), _replies(c)], [4, true]);
    });

    test('上一次登入拿的號碼，新登入還沒讀到動態就回來：數字與留言開關都不收', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final c = _container(_Server(), owner: owner.stream, knowReplies: false);
      owner.add('user-1');
      await pumpEventQueue();
      final notifier = c.read(practiceCircleActivityUnreadProvider.notifier);
      final before = notifier.beginRead();

      owner.add(null);
      await pumpEventQueue();
      owner.add('user-1');
      await pumpEventQueue();
      expect(c.read(practiceCircleActivityUnreadProvider).owner, 'user-1');
      notifier.observe(
        owner: 'user-1',
        unread: 5,
        replies: true,
        ticket: before,
      );
      expect([_unread(c), _replies(c)], [null, null]);
    });
  });

  group('活動頁的清單', () {
    test('第一頁帶 markSeen；翻頁照原樣送回游標、不帶 markSeen；重複的不重複列', () async {
      final server = _Server(activity: (body) {
        if (body['cursor'] == 'c2') {
          return _ok(_activityPage([_item(2), _item(3)], nextCursor: 'c3'));
        }
        if (body['cursor'] == 'c3') {
          return _ok(_activityPage([_item(4)]));
        }
        return _ok(_activityPage([_item(1), _item(2)],
            nextCursor: 'c2', seen: true));
      });
      final c = _container(server);
      final first = await _openActivity(c);
      expect(first.items.map((i) => i.key), [_node(1), _node(2)]);
      expect(first.hasMore, isTrue);

      final notifier = c.read(practiceCircleActivityProvider.notifier);
      await notifier.loadMore();
      await notifier.loadMore();
      final state = c.read(practiceCircleActivityProvider).requireValue;
      expect(state.items.map((i) => i.key),
          [_node(1), _node(2), _node(3), _node(4)]);
      expect(state.hasMore, isFalse);
      expect(server.activityCalls, [
        {'mode': 'practice_circle_activity', 'markSeen': true},
        {'mode': 'practice_circle_activity', 'cursor': 'c2'},
        {'mode': 'practice_circle_activity', 'cursor': 'c3'},
      ]);
    });

    test('下拉重整再帶一次 markSeen；翻頁失敗留著已經載到的，底部改成重試', () async {
      var failNext = false;
      final server = _Server(activity: (body) {
        if (body['cursor'] != null) {
          return failNext
              ? _error(500, 'practice_circle_failed')
              : _ok(_activityPage([_item(9)]));
        }
        return _ok(_activityPage([_item(1)], nextCursor: 'c2', seen: true));
      });
      final c = _container(server);
      await _openActivity(c);
      final notifier = c.read(practiceCircleActivityProvider.notifier);

      failNext = true;
      await notifier.loadMore();
      var state = c.read(practiceCircleActivityProvider).requireValue;
      expect(state.items.map((i) => i.key), [_node(1)]);
      expect([state.loadMoreFailed, state.loadingMore], [true, false]);

      await notifier.refresh();
      expect(
        server.activityCalls.where((call) => call['markSeen'] == true),
        hasLength(2),
      );
      state = c.read(practiceCircleActivityProvider).requireValue;
      expect(state.loadMoreFailed, isFalse);
    });

    test('游標繞回讀過的就當作到底；連續幾頁都沒有新的就暫停自動載入', () async {
      final server = _Server(activity: (body) {
        return switch (body['cursor']) {
          null => _ok(_activityPage([_item(1)], nextCursor: 'a', seen: true)),
          'a' => _ok(_activityPage([_item(1)], nextCursor: 'b')),
          'b' => _ok(_activityPage([], nextCursor: 'c')),
          'c' => _ok(_activityPage([_item(1)], nextCursor: 'd')),
          _ => _ok(_activityPage([_item(2)], nextCursor: 'a')),
        };
      });
      final c = _container(server);
      await _openActivity(c);
      final notifier = c.read(practiceCircleActivityProvider.notifier);
      for (var i = 0; i < 3; i++) {
        await notifier.loadMore();
      }
      var state = c.read(practiceCircleActivityProvider).requireValue;
      expect(state.autoLoadPaused, isTrue);
      await notifier.loadMore();
      expect(server.activityCalls, hasLength(4), reason: '暫停時不自動讀');

      await notifier.loadMore(manual: true);
      state = c.read(practiceCircleActivityProvider).requireValue;
      expect(state.items.map((i) => i.key), [_node(1), _node(2)]);
      expect(state.hasMore, isFalse, reason: '游標繞回 a，當作到底');
    });

    test('留言關著（invalid_mode）是休息中；讀不到清單（500）是錯誤', () async {
      final off = _container(
        _Server(activity: (_) => _error(400, 'invalid_mode')),
      );
      expect((await _openActivity(off)).unavailable, isTrue);

      final broken = _container(
        _Server(activity: (_) => _error(500, 'practice_circle_failed')),
      );
      broken.listen(practiceCircleActivityProvider, (_, __) {});
      await expectLater(
        broken.read(practiceCircleActivityProvider.future),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });

    test('401、429 也是活動頁自己的錯誤（重試），不當成額度用完的付費牆', () async {
      for (final (status, error) in [
        (401, 'unauthorized'),
        (429, 'practice_circle_rate_limited'),
      ]) {
        final c = _container(_Server(activity: (_) => _error(status, error)));
        c.listen(practiceCircleActivityProvider, (_, __) {});
        await expectLater(
          c.read(practiceCircleActivityProvider.future),
          throwsA(isA<PracticeGenerationFailedException>()),
          reason: '$status',
        );
      }
    });

    test('翻頁還沒回來就換帳號：前一個帳號的那一頁不接到新帳號的清單', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final more = _Gate();
      var first = [_item(1)];
      final server = _Server(activity: (body) {
        if (body['cursor'] == 'c2') return more(body);
        return _ok(_activityPage(first, nextCursor: 'c2', seen: true));
      });
      // 底下有動態（同產品）：換帳號後動態重新讀到新帳號的留言開著，活動頁才讀新帳號的。
      final c = _container(server, owner: owner.stream, knowReplies: false);
      owner.add('user-1');
      await _loadFeed(c);
      await _openActivity(c);
      final loading = c.read(practiceCircleActivityProvider.notifier).loadMore();
      await pumpEventQueue();
      expect(more.pending, hasLength(1));

      first = [_item(5)];
      owner.add('user-2');
      await pumpEventQueue();
      final fresh = await c.read(practiceCircleActivityProvider.future);
      expect([fresh.owner, ...fresh.items.map((i) => i.key)],
          ['user-2', _node(5)]);

      more.pending.single.complete(_ok(_activityPage([_item(2)])));
      await loading;
      final state = c.read(practiceCircleActivityProvider).requireValue;
      expect([state.owner, ...state.items.map((i) => i.key)],
          ['user-2', _node(5)]);
      expect(state.loadingMore, isFalse);
    });
  });

  group('鈴鐺', () {
    test('數字：0 或不知道不顯示，超過 99 寫 99+；念的字說出幾則', () {
      expect(circleActivityBadgeText(null), isNull);
      expect(circleActivityBadgeText(0), isNull);
      expect(circleActivityBadgeText(7), '7');
      expect(circleActivityBadgeText(99), '99');
      expect(circleActivityBadgeText(100), '99+');
      expect(circleActivityBellLabel(null), '活動');
      expect(circleActivityBellLabel(0), '活動');
      expect(circleActivityBellLabel(7), '活動，7 則未讀');
      expect(circleActivityBellLabel(120), '活動，超過 99 則未讀');
    });

    testWidgets('server 開了留言才有鈴鐺；數字疊在上面，念得出幾則未讀', (tester) async {
      await tester.pumpWidget(_app(_Server(
        feed: (_) => _ok(_feedPage(unread: 3, replies: false)),
      )));
      await _settle(tester);
      expect(find.byKey(CircleActivityBell.buttonKey), findsNothing);

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpWidget(_app(_Server(
        feed: (_) => _ok(_feedPage(unread: 3)),
      )));
      await _settle(tester);
      expect(find.byKey(CircleActivityBell.buttonKey), findsOneWidget);
      expect(find.byTooltip('活動，3 則未讀'), findsOneWidget);
      expect(
        find.descendant(
          of: find.byKey(CircleActivityBell.badgeKey),
          matching: find.text('3'),
        ),
        findsOneWidget,
      );
    });

    testWidgets('動態沒帶未讀數：鈴鐺在、沒有數字', (tester) async {
      await tester.pumpWidget(_app(_Server(
        feed: (_) => _ok(_feedPage(unread: null)),
      )));
      await _settle(tester);
      expect(find.byTooltip('活動'), findsOneWidget);
      final badge = tester.widget<Badge>(find.byKey(CircleActivityBell.badgeKey));
      expect(badge.isLabelVisible, isFalse);
    });

    testWidgets('點鈴鐺進活動頁（帶 markSeen）；回到動態時數字已經歸零', (tester) async {
      final server = _Server(feed: (_) => _ok(_feedPage(unread: 2)));
      // 留言開著是動態的第一頁說的（產品程式碼的路徑），不是測試先放好的。
      await tester.pumpWidget(_app(server, knowReplies: false));
      await _settle(tester);
      expect(find.byTooltip('活動，2 則未讀'), findsOneWidget);

      await tester.tap(find.byKey(CircleActivityBell.buttonKey));
      await _settle(tester, 12);
      expect(find.text('活動'), findsWidgets);
      expect(_tile(1), findsOneWidget);
      expect(server.activityCalls.single,
          {'mode': 'practice_circle_activity', 'markSeen': true});

      await tester.tap(find.byTooltip('返回'));
      await _settle(tester, 12);
      expect(find.byTooltip('活動'), findsOneWidget);
      expect(
        tester.widget<Badge>(find.byKey(CircleActivityBell.badgeKey))
            .isLabelVisible,
        isFalse,
      );
      expect(server.callsOf('practice_circle_feed'), hasLength(1),
          reason: '歸零不用重抓動態');
    });

    testWidgets('切到還沒載過的分頁：鈴鐺不閃；那個分頁載到了就看它自己的', (tester) async {
      final following = _Gate();
      final server = _Server(feed: (body) {
        if (body['tab'] == 'following') return following(body);
        return _ok(_feedPage(unread: 4));
      });
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byTooltip('活動，4 則未讀'), findsOneWidget);

      await tester.tap(find.text('追蹤中'));
      await _settle(tester);
      expect(following.pending, hasLength(1), reason: '追蹤中的第一頁還在讀');
      expect(find.byTooltip('活動，4 則未讀'), findsOneWidget,
          reason: '看已經載到的為你推薦，不閃');

      // server 中途把留言關了：目前分頁新讀到的優先於別的分頁舊的那一份。
      following.pending.single
          .complete(_ok(_feedPage(unread: 4, replies: false)));
      await _settle(tester);
      expect(find.byKey(CircleActivityBell.buttonKey), findsNothing);
    });

    testWidgets('未讀數是別的帳號的（換帳號還沒重建）：不顯示數字', (tester) async {
      final container = _container(
        _Server(feed: (_) => _ok(_feedPage(unread: 5))),
      );
      await _loadFeed(container);
      expect(_unread(container), 5);
      // 讓 Riverpod 排好的重建計時器跑掉（沒有畫面時它用 Timer 排程）。
      await tester.pump(Duration.zero);
      Widget bell(String owner) => UncontrolledProviderScope(
            container: container,
            child: MaterialApp(
              home: Scaffold(
                appBar: AppBar(actions: [CircleActivityBell(owner: owner)]),
              ),
            ),
          );

      await tester.pumpWidget(bell('user-2'));
      expect(find.byTooltip('活動'), findsOneWidget);
      expect(
        tester.widget<Badge>(find.byKey(CircleActivityBell.badgeKey))
            .isLabelVisible,
        isFalse,
      );
      await tester.pumpWidget(bell('user-1'));
      expect(find.byTooltip('活動，5 則未讀'), findsOneWidget);
    });
  });

  group('活動頁', () {
    testWidgets('每一筆：誰做了什麼、時間、你的那一則、AI 回你的話、在誰的貼文；只有未讀的有點',
        (tester) async {
      await tester.pumpWidget(_app(
        _Server(
          activity: (_) => _ok(_activityPage([
            _item(1, unread: true, body: '真的！我剛剛差點融化'),
            _item(2, kind: 'like', name: '阿哲'),
            _item(3, withTarget: false, withPostAuthor: false),
          ], seen: true)),
        ),
        home: const PracticeCircleActivityScreen(),
      ));
      await _settle(tester);

      expect(find.byKey(const ValueKey('moments-ai-disclosure')),
          findsOneWidget);
      expect(find.text('小魚回覆了你'), findsNWidgets(2));
      expect(find.text('真的！我剛剛差點融化'), findsOneWidget);
      expect(find.text('你：我的第 1 則'), findsOneWidget);
      expect(find.text('阿哲按讚了你的留言'), findsOneWidget);
      expect(find.text('你：我的第 2 則'), findsOneWidget);
      expect(find.text('米米的貼文'), findsNWidgets(2));
      expect(find.text('· 30 分鐘前'), findsNWidgets(3));
      expect(find.text('AI 回你的第 3 則'), findsOneWidget);
      expect(find.textContaining('我的第 3 則'), findsNothing,
          reason: '你的那一則讀不到就不顯示');

      expect(
        find.byKey(ValueKey('circle-activity-unread-${_node(1)}')),
        findsOneWidget,
      );
      expect(
        find.byKey(ValueKey('circle-activity-unread-${_node(2)}')),
        findsNothing,
      );
    });

    testWidgets('螢幕閱讀器：一筆一個元素，照畫面順序念，點兩下進那一串', (tester) async {
      final handle = tester.ensureSemantics();
      await tester.pumpWidget(_app(
        _Server(
          activity: (_) => _ok(_activityPage(
            [_item(1, unread: true, body: '真的！我剛剛差點融化')],
            seen: true,
          )),
        ),
        home: const PracticeCircleActivityScreen(),
      ));
      await _settle(tester);
      expect(
        tester.getSemantics(_tile(1)),
        matchesSemantics(
          label: '未讀，小魚回覆了你，30 分鐘前，你：我的第 1 則，真的！我剛剛差點融化，米米的貼文',
          isButton: true,
          hasTapAction: true,
          onTapHint: '看那一串',
        ),
      );

      // 點兩下（螢幕閱讀器的點按動作）真的進那一串。
      final node = tester.getSemantics(_tile(1));
      node.owner!.performAction(node.id, SemanticsAction.tap);
      await tester.pumpAndSettle();
      expect(find.text('thread:$_postKey|${_node(1)}|activity'), findsOneWidget);
      handle.dispose();
    });

    testWidgets('點回覆進那一串、捲到 AI 那一則；點按讚捲到你的那一則；讀不到你的那一則就不帶',
        (tester) async {
      await tester.pumpWidget(_app(
        _Server(
          activity: (_) => _ok(_activityPage([
            _item(1),
            _item(2, kind: 'like'),
            _item(3, kind: 'like', withTarget: false),
          ], seen: true)),
        ),
        home: const PracticeCircleActivityScreen(),
      ));
      await _settle(tester);

      // 這一頁沒有下一頁（底部沒有轉圈），等得到換頁動畫跑完。
      Future<void> openAndBack(int i, String expected) async {
        await tester.tap(_tile(i));
        await tester.pumpAndSettle();
        expect(find.text(expected), findsOneWidget);
        await tester.pageBack();
        await tester.pumpAndSettle();
      }

      await openAndBack(1, 'thread:$_postKey|${_node(1)}|activity');
      await openAndBack(2, 'thread:$_postKey|${_node(102)}|activity');
      await openAndBack(3, 'thread:$_postKey|null|activity');
    });

    testWidgets('空的、讀不到（重試會再讀）、休息中三種狀態', (tester) async {
      final server = _Server(activity: (_) => _ok(_activityPage([], seen: true)));
      await tester.pumpWidget(
        _app(server, home: const PracticeCircleActivityScreen()),
      );
      await _settle(tester);
      expect(find.byKey(PracticeCircleActivityScreen.emptyKey), findsOneWidget);
      expect(find.text(PracticeCircleActivityScreen.emptyTitle), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      var fail = true;
      final flaky = _Server(
        activity: (_) => fail
            ? _error(500, 'practice_circle_failed')
            : _ok(_activityPage([_item(1)], seen: true)),
      );
      await tester.pumpWidget(
        _app(flaky, home: const PracticeCircleActivityScreen()),
      );
      await _settle(tester);
      expect(find.byKey(PracticeCircleActivityScreen.errorKey), findsOneWidget);
      fail = false;
      await tester.tap(find.byKey(PracticeCircleActivityScreen.retryKey));
      await _settle(tester);
      expect(_tile(1), findsOneWidget);
      expect(flaky.activityCalls.every((call) => call['markSeen'] == true),
          isTrue);

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpWidget(_app(
        _Server(activity: (_) => _error(400, 'invalid_mode')),
        home: const PracticeCircleActivityScreen(),
      ));
      await _settle(tester);
      expect(
        find.byKey(PracticeCircleActivityScreen.unavailableKey),
        findsOneWidget,
      );
    });

    testWidgets('換帳號：第一個 frame 就不顯示前一個帳號的活動；底下的動態讀到新帳號的留言開著才讀，讀回來才顯示',
        (tester) async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final feedGate = _Gate();
      final activityGate = _Gate();
      var gated = false;
      final server = _Server(
        feed: (body) => gated ? feedGate(body) : _ok(_feedPage(unread: 3)),
        activity: (body) => gated
            ? activityGate(body)
            : _ok(_activityPage([_item(1, unread: true)], seen: true)),
      );
      // 從動態的鈴鐺進來（同產品）：動態留在底下，換帳號後重新讀第一頁。
      await tester.pumpWidget(
        _app(server, owner: owner.stream, knowReplies: false),
      );
      owner.add('user-1');
      await _settle(tester);
      await tester.tap(find.byKey(CircleActivityBell.buttonKey));
      await _settle(tester, 12);
      expect(_tile(1), findsOneWidget);

      gated = true;
      owner.add('user-2');
      // 第一個 pump 把換帳號的事件送進去（排下一個 frame），第二個畫出換帳號後的第一個 frame
      // （同串詳情的換帳號測試）。
      await tester.pump();
      await tester.pump();
      expect(_tile(1), findsNothing, reason: 'user-1 的活動不給 user-2 看');

      // 還不知道 user-2 的留言開著：不讀，顯示休息中（同直接打開網址）。iOS 登出會回登入頁、
      // 關掉這些畫面，平常走不到這裡。
      await _settle(tester);
      expect(
        find.byKey(PracticeCircleActivityScreen.unavailableKey),
        findsOneWidget,
      );
      expect(server.activityCalls, hasLength(1));

      feedGate.pending.single.complete(_ok(_feedPage(unread: 1)));
      await _settle(tester);
      expect(server.activityCalls, hasLength(2),
          reason: '底下的動態讀到 user-2 的留言開著，這時才讀');
      expect(server.activityCalls.last['markSeen'], isTrue,
          reason: '新帳號的第一頁也要標已讀');

      activityGate.pending.single
          .complete(_ok(_activityPage([_item(2)], seen: true)));
      await _settle(tester);
      expect(_tile(2), findsOneWidget);
      expect(_tile(1), findsNothing);
    });

    testWidgets('活動的請求逾時：顯示讀不到、可以重試；逾時之後才回來的已讀不歸零', (tester) async {
      final gate = _Gate();
      var gated = true;
      final server = _Server(
        feed: (_) => _ok(_feedPage(unread: 2)),
        activity: (body) => gated
            ? gate(body)
            : _ok(_activityPage([_item(1)], seen: true)),
      );
      await tester.pumpWidget(_app(server, knowReplies: false));
      await _settle(tester);
      await tester.tap(find.byKey(CircleActivityBell.buttonKey));
      await _settle(tester, 12);
      expect(
        find.byKey(PracticeCircleActivityScreen.loadingKey),
        findsOneWidget,
      );

      await tester.pump(
        kPracticeCircleFeedRequestTimeout + const Duration(seconds: 1),
      );
      await _settle(tester);
      expect(find.byKey(PracticeCircleActivityScreen.errorKey), findsOneWidget);
      final container = ProviderScope.containerOf(
        tester.element(find.byType(PracticeCircleActivityScreen)),
      );
      gate.pending.single.complete(_ok(_activityPage([_item(1)], seen: true)));
      await _settle(tester);
      expect(container.read(practiceCircleActivityUnreadProvider).unread, 2,
          reason: '這次讀取已經放棄了，回應不看');

      gated = false;
      await tester.tap(find.byKey(PracticeCircleActivityScreen.retryKey));
      await _settle(tester);
      expect(_tile(1), findsOneWidget);
      expect(container.read(practiceCircleActivityUnreadProvider).unread, 0);
    });

    testWidgets('捲到底自動讀下一頁（帶游標）', (tester) async {
      final server = _Server(activity: (body) {
        if (body['cursor'] == 'c2') return _ok(_activityPage([_item(21)]));
        return _ok(_activityPage(
          [for (var i = 1; i <= 20; i++) _item(i)],
          nextCursor: 'c2',
          seen: true,
        ));
      });
      await tester.pumpWidget(
        _app(server, home: const PracticeCircleActivityScreen()),
      );
      await _settle(tester);
      await tester.scrollUntilVisible(
        _tile(21),
        400,
        scrollable: find.descendant(
          of: find.byKey(PracticeCircleActivityScreen.listKey),
          matching: find.byType(Scrollable),
        ),
      );
      await _settle(tester);
      expect(_tile(21), findsOneWidget);
      expect(server.activityCalls.last,
          {'mode': 'practice_circle_activity', 'cursor': 'c2'});
    });
  });

  group('從活動頁點進串詳情', () {
    test('路由：鍵與那一則都 encode，帶 from=activity；動態點進來的照舊只帶鍵', () {
      expect(
        circleThreadLocation(_postKey),
        '/practice-moments/thread?key=c%3Apb_002%3A2026-12-05%3A0',
      );
      final location = circleThreadLocation(
        _postKey,
        focus: _node(1),
        fromActivity: true,
      );
      final uri = Uri.parse(location);
      expect(uri.queryParameters,
          {'key': _postKey, 'focus': _node(1), 'from': 'activity'});
      expect(location, contains('focus=u%3A'));
      expect(
        Uri.parse(circleThreadLocation(_postKey, focus: '')).queryParameters,
        {'key': _postKey},
      );

      final screen = buildPracticeCircleThreadScreen(uri);
      expect(
        [screen.postKey, screen.focusKey, screen.fromActivity],
        [_postKey, _node(1), true],
      );
      final plain =
          buildPracticeCircleThreadScreen(Uri.parse(circleThreadLocation(_postKey)));
      expect([plain.focusKey, plain.fromActivity], [null, false]);
    });

    testWidgets('那一串看不到（404）：說「這一串已經看不到了」，不給重試；動態點進來的照舊',
        (tester) async {
      final server = _Server(thread: (_) => _error(404, 'post_not_found'));
      final location =
          circleThreadLocation(_postKey, focus: _node(1), fromActivity: true);
      await tester.pumpWidget(_app(
        server,
        home: buildPracticeCircleThreadScreen(Uri.parse(location)),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.notFoundKey), findsOneWidget);
      expect(
        find.text(PracticeCircleThreadScreen.activityNotFoundTitle),
        findsOneWidget,
      );
      expect(
        find.text(PracticeCircleThreadScreen.activityNotFoundMessage),
        findsOneWidget,
      );
      expect(find.byKey(PracticeCircleThreadScreen.retryKey), findsNothing);

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpWidget(_app(
        server,
        home: buildPracticeCircleThreadScreen(
          Uri.parse(circleThreadLocation(_postKey)),
        ),
      ));
      await _settle(tester);
      expect(find.text(PracticeCircleThreadScreen.notFoundTitle), findsOneWidget);
      expect(
        find.text(PracticeCircleThreadScreen.activityNotFoundTitle),
        findsNothing,
      );
    });

    // 一串長的分支：你回第 1 則留言，接著你和 AI 一來一往，最後一則在畫面外面。
    final longBranch = <Object?>[
      _branchNode(1, parentKey: _commentKey(1), mine: true),
      for (var i = 2; i <= 24; i++)
        _branchNode(i, parentKey: _node(i - 1), mine: i.isOdd),
    ];
    final lastAi = _node(24);

    Finder nodeOf(String key) => find.byKey(ValueKey('circle-comment-$key'));

    Future<double> openThread(WidgetTester tester, {String? focus}) async {
      final server = _Server(
        thread: (_) => _ok(_thread(
          comments: [for (var n = 1; n <= 3; n++) _comment(n)],
          myBranch: longBranch,
        )),
      );
      await tester.pumpWidget(_app(
        server,
        home: buildPracticeCircleThreadScreen(Uri.parse(
          circleThreadLocation(_postKey, focus: focus, fromActivity: true),
        )),
      ));
      await tester.pumpAndSettle();
      final scrollable = tester.state<ScrollableState>(find.descendant(
        of: find.byKey(PracticeCircleThreadScreen.listKey),
        matching: find.byType(Scrollable),
      ));
      return scrollable.position.pixels;
    }

    testWidgets('第一次載到時捲到那一則', (tester) async {
      final offset = await openThread(tester, focus: lastAi);
      expect(offset, greaterThan(0));
      final viewport = tester.getRect(find.byKey(PracticeCircleThreadScreen.listKey));
      final node = tester.getRect(nodeOf(lastAi));
      expect(viewport.overlaps(node), isTrue, reason: '那一則在畫面上');
    });

    testWidgets('只捲一次：捲回頂端之後重整，不會再捲過去', (tester) async {
      expect(await openThread(tester, focus: lastAi), greaterThan(0));
      final scrollable = tester.state<ScrollableState>(find.descendant(
        of: find.byKey(PracticeCircleThreadScreen.listKey),
        matching: find.byType(Scrollable),
      ));
      scrollable.position.jumpTo(0);
      await tester.pump();

      final container = ProviderScope.containerOf(
        tester.element(find.byKey(PracticeCircleThreadScreen.listKey)),
      );
      await container
          .read(practiceCircleThreadProvider(_postKey).notifier)
          .refresh();
      await tester.pumpAndSettle();
      expect(scrollable.position.pixels, 0);
    });

    testWidgets('沒帶、格式不對、或那一則不在串裡：照樣從頭打開', (tester) async {
      expect(await openThread(tester), 0);
      await tester.pumpWidget(const SizedBox.shrink());
      expect(await openThread(tester, focus: 'not-a-key'), 0);
      await tester.pumpWidget(const SizedBox.shrink());
      // 在串裡、但不是 `u:{uuid}`（最下面那則全域留言）：照樣不捲。
      expect(await openThread(tester, focus: _commentKey(3)), 0);
      await tester.pumpWidget(const SizedBox.shrink());
      expect(await openThread(tester, focus: _node(999)), 0);
    });
  });
}
