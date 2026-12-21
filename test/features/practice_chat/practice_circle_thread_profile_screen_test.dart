// 生活圈的串詳情與個人頁（規格 14.1、16 的 App 列）：
// - 串詳情：貼文本身不重複畫串預覽；留言樹最多兩層縮排，更深的攤平成「回覆 @名字」；
//   回覆多時收起來，點了展開；看不到了／連不上／生活圈關了／留言還沒到各有說法。
// - 個人頁：卡片（帳號名、自介、追蹤數）；路人有「AI 模擬帳號」、沒有私訊；已抽到的她
//   有「已抽到」與「私訊她」（不在圖鑑就沒有）；兩個分頁，切分頁時卡片不閃掉。
// - 點貼文、點回覆進串詳情；點頭像或名字進個人頁；鍵與 id 經過 encode 原樣到 server。
// - 兩頁都有 AI 揭露；換帳號時前一個帳號的內容馬上不見；空白的帳號 id 不會卡在載入中。
// - 下拉重整：等待時內容留著；失敗時顯示錯誤，不留著舊內容。
// - 螢幕閱讀器：每則留言、每則貼文、每則回覆各是一個元素，念得出誰說了什麼；點貼文、
//   回覆的水波紋畫在品牌背景上面；放大字級與窄螢幕不會擠爆。
//
// 只換掉最外層的網路呼叫與登入身分；路由用正式的 builder（routes.dart）。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'package:vibesync/app/routes.dart'
    show
        buildPracticeChatScreen,
        buildPracticeCircleProfileScreen,
        buildPracticeCircleThreadScreen;
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_activity_unread_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/presentation/circle_navigation.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_profile_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_thread_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_author_avatar.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_comment_tree.dart'
    show CircleCommentTree, kCircleCommentAvatarSize, kCircleThreadLineWidth;
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_load_more_footer.dart';
import 'package:vibesync/shared/widgets/brand/brand_kit.dart';

const _her = 'practice_girl_001';
const _postKey = 'c:pb_002:2026-11-27:1';
const _herPostKey = 'g:$_her:2026-11-27:0';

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
      // 不帶 assetId：測試不讀打包的圖，退回字加漸層。
      'avatar': {
        'assetId': null,
        'glyph': displayName.substring(0, 1),
        'a': '#FFD27A',
        'b': '#FF9F43',
      },
      'canDm': false,
      'simulated': true,
    };

Map<String, Object?> _cityAuthor() => {
      'kind': 'city',
      'id': 'city_taipei',
      'displayName': '台北日常',
      'handle': 'taipei_daily',
      'avatar': {'assetId': null, 'glyph': '北', 'a': '#9FC7E8', 'b': '#4F86C6'},
      'canDm': false,
      'simulated': true,
    };

Map<String, Object?> _herAuthor({String id = _her, bool canDm = true}) => {
      'kind': 'her',
      'id': id,
      'displayName': '她本人',
      'handle': null,
      'avatar': null,
      'canDm': canDm,
      'simulated': true,
    };

Map<String, Object?> _comment(
  int n, {
  int? parentN,
  String? name,
  String? body,
  String postKey = _postKey,
}) =>
    {
      'key': '$postKey#w0.$n',
      'n': n,
      'parentN': parentN,
      'author': _passerby(id: 'pb_0${10 + n}', displayName: name ?? '路人$n'),
      'body': body ?? '第 $n 則留言',
      'postedAt': DateTime.now().toUtc().toIso8601String(),
      'likes': n,
      'likedByMe': false,
    };

Map<String, Object?> _post({
  String key = _postKey,
  Map<String, Object?>? author,
  String body = '排了四十分鐘的蔥油餅，老闆說今天最後一鍋',
  String status = 'ready',
  List<Object?> preview = const [],
}) =>
    {
      'kind': 'post',
      'key': key,
      'author': author ?? _passerby(),
      'postedAt': DateTime.now()
          .toUtc()
          .subtract(const Duration(minutes: 32))
          .toIso8601String(),
      'body': body,
      'imageUrl': null,
      'imageId': null,
      'topicCode': 'D01',
      'topicTag': author?['kind'] == 'her' ? null : '美食',
      'eventId': null,
      'counts': {'likes': 41, 'replies': 6},
      'likedByMe': false,
      'thread': {'status': status, 'preview': preview, 'myBranchCount': 0},
    };

Map<String, Object?> _thread({
  Map<String, Object?>? post,
  List<Object?> comments = const [],
  bool dmQuote = false,
}) =>
    {
      'post': post ?? _post(),
      'comments': comments,
      'features': {'circle': true, 'replies': false, 'dmQuote': dmQuote},
      'serverNow': DateTime.now().toUtc().toIso8601String(),
    };

Map<String, Object?> _profile({
  Map<String, Object?>? author,
  String? bio = '台北人，喜歡烤吐司',
  int followers = 1280,
  String tab = 'posts',
  List<Object?> items = const [],
  String? nextCursor,
}) =>
    {
      'profile': {
        'author': author ?? _passerby(),
        'bio': bio,
        'followers': followers,
      },
      'tab': tab,
      'items': items,
      'nextCursor': nextCursor,
      'serverNow': DateTime.now().toUtc().toIso8601String(),
    };

Map<String, Object?> _reply({
  String commentKey = 'c:pb_031:2026-11-27:0#w0.2',
  String postKey = 'c:pb_031:2026-11-27:0',
  String body = '我每天都在那班車上',
}) =>
    {
      'kind': 'reply',
      'comment': {
        ..._comment(2, body: body, postKey: postKey),
        'key': commentKey,
        'author': _passerby(),
      },
      'post': {
        'key': postKey,
        'author': _passerby(id: 'pb_031', displayName: '阿凱'),
        'body': '今天的捷運也太擠',
        'postedAt': DateTime.now().toUtc().toIso8601String(),
      },
    };

PracticeInvokeResponse _ok(Object? data) =>
    PracticeInvokeResponse(status: 200, data: data);

const _invalidMode = PracticeInvokeResponse(
  status: 400,
  data: {'error': 'invalid_mode'},
);

const _serverError = PracticeInvokeResponse(status: 500, data: {'error': 'x'});

typedef _Respond = FutureOr<PracticeInvokeResponse> Function(
  Map<String, dynamic> body,
);

/// 假的 practice-chat：串詳情、個人頁、圖鑑三個 mode。每一次呼叫都記下來。
class _FakeServer {
  _FakeServer({
    _Respond? thread,
    _Respond? profile,
    Set<String>? collection,
    this.pure,
  })  : thread = thread ?? ((_) => _ok(_thread())),
        profile = profile ?? ((_) => _ok(_profile())),
        collection = collection ?? {_her};

  _Respond thread;
  _Respond profile;
  final Set<String> collection;
  final List<Map<String, dynamic>> calls = [];

  /// 這一篇的純讀取（載入優化規格 4.1）；沒給就像新版讀取的開關關著一樣回 400 invalid_mode。
  _Respond? pure;

  Future<PracticeInvokeResponse> invoke(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    calls.add(body);
    switch (body['mode']) {
      case 'practice_collection':
        return _ok({'profileIds': collection.toList()});
      case 'practice_circle_thread':
        return thread(body);
      case 'practice_circle_profile':
        return profile(body);
      case 'practice_circle_thread_read':
        final pure = this.pure;
        if (pure != null) return pure(body);
    }
    return _invalidMode;
  }

  List<Map<String, dynamic>> callsOf(String mode) =>
      calls.where((c) => c['mode'] == mode).toList();
}

Widget _app(
  _FakeServer server, {
  required String location,
  Stream<String?>? owner,
}) {
  final router = GoRouter(
    initialLocation: location,
    routes: [
      GoRoute(
        path: '/practice-moments',
        builder: (_, __) => const Scaffold(body: Text('feed')),
      ),
      GoRoute(
        path: '/practice-moments/thread',
        builder: (_, state) => buildPracticeCircleThreadScreen(state.uri),
      ),
      GoRoute(
        path: '/practice-moments/profile',
        builder: (_, state) => buildPracticeCircleProfileScreen(state.uri),
      ),
      GoRoute(
        path: '/practice-chat',
        builder: (_, state) {
          final extra = state.extra;
          return Scaffold(
            body: Column(
              children: [
                Text('chat:${state.uri.queryParameters['profileId']}'),
                // 私訊引用（PR-9c）：網址帶鍵，貼文走 extra。
                Text('quote:${state.uri.queryParameters['quote']}'),
                Text(
                  'extra:${extra is PracticeChatQuote ? extra.postKey : extra}',
                ),
              ],
            ),
          );
        },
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

/// 換頁的轉場（約 300ms）跑完。
Future<void> _navigate(WidgetTester tester) => _settle(tester, 40);

const _disclosure = ValueKey('moments-ai-disclosure');

/// 一個元素的語意資料（標籤、動作、提示）。
SemanticsData _semantics(WidgetTester tester, Finder finder) =>
    tester.getSemantics(finder).getSemanticsData();

List<CustomSemanticsAction> _actionsOf(SemanticsData data) => [
      for (final id in data.customSemanticsActionIds ?? const <int>[])
        CustomSemanticsAction.getAction(id)!,
    ];

/// 這個元素的自訂動作（例如「看米米的個人頁」）。點擊的提示也存成一個「覆寫」動作，
/// 它沒有 label，這裡不算。
List<String> _customActions(SemanticsData data) => [
      for (final action in _actionsOf(data))
        if (action.label != null) action.label!,
    ];

/// 點兩下的提示（Semantics 的 onTapHint）。
String? _tapHint(SemanticsData data) {
  for (final action in _actionsOf(data)) {
    if (action.action == SemanticsAction.tap) return action.hint;
  }
  return null;
}

/// 點擊的水波紋畫在哪一層 Material：要在品牌背景上面，不然會被漸層蓋住。
void _expectRippleAboveBackground(WidgetTester tester, Finder tappable) {
  final material = find
      .ancestor(of: tappable, matching: find.byType(Material))
      .first;
  expect(
    find.descendant(of: find.byType(BrandPageBackground), matching: material),
    findsOneWidget,
  );
}

/// 拿到畫面上的 ProviderContainer，直接呼叫 notifier（等同下拉重整）。
ProviderContainer _containerOf(WidgetTester tester, Type screen) =>
    ProviderScope.containerOf(tester.element(find.byType(screen)));

void main() {
  group('串詳情', () {
    testWidgets('貼文在上（不重複畫串預覽）；留言樹兩層縮排，更深的攤平並標「回覆 @名字」',
        (tester) async {
      final server = _FakeServer(
        thread: (_) => _ok(_thread(
          post: _post(preview: [_comment(1, name: '阿凱')]),
          comments: [
            _comment(1, name: '阿凱'),
            _comment(2),
            _comment(3, parentN: 1, name: '米米'),
            _comment(4, parentN: 3, name: '小魚'),
          ],
        )),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
      ));
      await _settle(tester);

      expect(server.callsOf('practice_circle_thread').single['postKey'], _postKey);
      expect(find.text('排了四十分鐘的蔥油餅，老闆說今天最後一鍋'), findsOneWidget);
      expect(find.textContaining('第 1 則留言'), findsOneWidget,
          reason: '串預覽關掉：整串就在下面，不畫兩次');
      expect(find.byKey(_disclosure), findsOneWidget);

      final root = tester.getTopLeft(find.textContaining('第 1 則留言')).dx;
      final otherRoot = tester.getTopLeft(find.textContaining('第 2 則留言')).dx;
      final second = tester.getTopLeft(find.textContaining('第 3 則留言')).dx;
      final third = tester.getTopLeft(find.textContaining('第 4 則留言')).dx;
      expect(otherRoot, root);
      expect(second - root, greaterThanOrEqualTo(kCircleCommentAvatarSize),
          reason: '第二層縮排一次，至少一個頭像寬，一眼看得出是回覆');
      expect(third, second, reason: '第三層攤平在第二層，不再往右縮');
      expect(find.text('回覆 @米米  第 4 則留言'), findsOneWidget);
      expect(find.textContaining('回覆 @阿凱'), findsNothing,
          reason: '第二層讀得出在回誰，不標');

      // 連接線：落在第一層頭像的中線上，相鄰的回覆連成一條（中間沒有斷開）。
      Finder line(int n) => find
          .descendant(
            of: find.byKey(ValueKey('circle-comment-$_postKey#w0.$n')),
            matching: find.byType(DecoratedBox),
          )
          .first;
      final rootAvatar = find.descendant(
        of: find.byKey(const ValueKey('circle-comment-$_postKey#w0.1')),
        matching: find.byType(CircleAuthorAvatar),
      );
      expect(
        tester.getTopLeft(line(3)).dx + kCircleThreadLineWidth / 2,
        moreOrLessEquals(tester.getCenter(rootAvatar).dx, epsilon: 0.5),
      );
      expect(tester.getBottomLeft(line(3)).dy, tester.getTopLeft(line(4)).dy);
    });

    testWidgets('同一則底下超過 3 則回覆：先收起來，點「查看另外 N 則回覆」展開', (tester) async {
      final server = _FakeServer(
        thread: (_) => _ok(_thread(comments: [
          _comment(1),
          for (var n = 2; n <= 6; n++) _comment(n, parentN: 1),
        ])),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
      ));
      await _settle(tester);

      expect(find.textContaining('第 4 則留言'), findsOneWidget);
      expect(find.textContaining('第 5 則留言'), findsNothing);
      expect(find.textContaining('第 6 則留言'), findsNothing);
      await tester.tap(find.text('查看另外 2 則回覆'));
      await _settle(tester);
      expect(find.textContaining('第 5 則留言'), findsOneWidget);
      expect(find.textContaining('第 6 則留言'), findsOneWidget);
      expect(find.textContaining('查看另外'), findsNothing);
    });

    testWidgets('私訊：只有在圖鑑裡、server 說可以的她；路人沒有', (tester) async {
      final server = _FakeServer(
        thread: (body) => _ok(_thread(
          post: body['postKey'] == _herPostKey
              ? _post(key: _herPostKey, author: _herAuthor())
              : _post(),
        )),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_herPostKey),
      ));
      await _settle(tester);
      await tester.tap(find.byKey(const ValueKey('circle-dm-$_herPostKey')));
      await _navigate(tester);
      expect(find.text('chat:$_her'), findsOneWidget);

      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
      ));
      await _settle(tester);
      expect(find.byKey(const ValueKey('circle-dm-$_postKey')), findsNothing);
    });

    for (final dmQuote in [true, false]) {
      testWidgets(
          dmQuote
              ? '私訊引用開著：串詳情的 ✈︎ 帶著這則進聊天（PR-9c）'
              : '私訊引用關著：串詳情的 ✈︎ 照舊進聊天，不帶引用（PR-9c）', (tester) async {
        final server = _FakeServer(
          thread: (_) => _ok(_thread(
            post: _post(key: _herPostKey, author: _herAuthor()),
            dmQuote: dmQuote,
          )),
        );
        await tester.pumpWidget(_app(
          server,
          location: circleThreadLocation(_herPostKey),
        ));
        await _settle(tester);
        await tester.tap(find.byKey(const ValueKey('circle-dm-$_herPostKey')));
        await _navigate(tester);
        expect(find.text('chat:$_her'), findsOneWidget);
        expect(
          find.text(dmQuote ? 'quote:$_herPostKey' : 'quote:null'),
          findsOneWidget,
        );
        expect(
          find.text(dmQuote ? 'extra:$_herPostKey' : 'extra:null'),
          findsOneWidget,
        );
        // 開著時按下去先查免費試玩的場次；關著照舊直接進去、不查。
        expect(
          server.callsOf('practice_free_trial_status'),
          hasLength(dmQuote ? 1 : 0),
        );
      });
    }

    testWidgets('串詳情說私訊引用開著、之後別的讀取說關了：✈︎ 照舊進聊天，不帶引用（#173 主審第 1 輪 P2）',
        (tester) async {
      final server = _FakeServer(
        thread: (_) => _ok(_thread(
          post: _post(key: _herPostKey, author: _herAuthor()),
          dmQuote: true,
        )),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_herPostKey),
      ));
      await _settle(tester);
      final container = _containerOf(tester, PracticeCircleThreadScreen);
      expect(container.read(practiceCircleActivityUnreadProvider).dmQuote,
          isTrue,
          reason: '串詳情的讀取也記進共用的那一份');

      final activity =
          container.read(practiceCircleActivityUnreadProvider.notifier);
      activity.observe(
        owner: 'user-1',
        unread: null,
        replies: null,
        dmQuote: false,
        ticket: activity.beginRead(),
      );
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('circle-dm-$_herPostKey')));
      await _navigate(tester);
      expect(find.text('chat:$_her'), findsOneWidget);
      expect(find.text('quote:null'), findsOneWidget);
      expect(find.text('extra:null'), findsOneWidget);
      expect(
        server.callsOf('practice_free_trial_status'),
        isEmpty,
        reason: '✈︎ 看共用的那一份：說關了就不帶引用，也不先查場次',
      );
    });

    testWidgets('她不在這個帳號的圖鑑、或 server 說不行：串詳情也沒有私訊', (tester) async {
      for (final (author, collection) in [
        (_herAuthor(), <String>{}),
        (_herAuthor(canDm: false), {_her}),
      ]) {
        final server = _FakeServer(
          thread: (_) => _ok(_thread(
            post: _post(key: _herPostKey, author: author),
          )),
          collection: collection,
        );
        await tester.pumpWidget(_app(
          server,
          location: circleThreadLocation(_herPostKey),
        ));
        await _settle(tester);
        expect(find.byKey(PracticeCircleThreadScreen.listKey), findsOneWidget);
        expect(find.byKey(const ValueKey('circle-dm-$_herPostKey')), findsNothing,
            reason: '$collection ${author['canDm']}');
      }
    });

    testWidgets('點貼文作者或留言者進個人頁（帳號 id 原樣送到 server）', (tester) async {
      final server = _FakeServer(
        thread: (_) => _ok(_thread(comments: [_comment(1, name: '阿凱')])),
        profile: (body) => _ok(_profile(
          author: _passerby(id: body['authorId'] as String, displayName: '某人'),
        )),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
      ));
      await _settle(tester);

      await tester.tap(find.text('阿凱'));
      await _navigate(tester);
      expect(find.byKey(PracticeCircleProfileScreen.headerKey), findsOneWidget);
      expect(server.callsOf('practice_circle_profile').last['authorId'], 'pb_011');

      await tester.tap(find.byTooltip('返回'));
      await _navigate(tester);
      await tester.tap(find.byKey(const ValueKey('circle-author-$_postKey')));
      await _navigate(tester);
      expect(server.callsOf('practice_circle_profile').last['authorId'], 'pb_002');
    });

    testWidgets('看不到了（404）：說看不到，不給重試', (tester) async {
      final server = _FakeServer(
        thread: (_) => const PracticeInvokeResponse(
          status: 404,
          data: {'error': 'post_not_found'},
        ),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.notFoundKey), findsOneWidget);
      expect(find.text(PracticeCircleThreadScreen.notFoundTitle), findsOneWidget);
      expect(find.byKey(PracticeCircleThreadScreen.retryKey), findsNothing);
      expect(find.byKey(_disclosure), findsOneWidget);
    });

    testWidgets('網址沒有帶鍵：直接說看不到，不打 API', (tester) async {
      final server = _FakeServer();
      await tester.pumpWidget(_app(server, location: '/practice-moments/thread'));
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.notFoundKey), findsOneWidget);
      expect(server.callsOf('practice_circle_thread'), isEmpty);
    });

    testWidgets('鍵不是空的、但格式不對：一樣直接說看不到，不打 API（#141 主審 P3）',
        (tester) async {
      for (final key in ['bogus', 'c:pb_002:2026-02-30:1', '../../etc']) {
        final server = _FakeServer();
        await tester.pumpWidget(_app(
          server,
          location: circleThreadLocation(key),
        ));
        await _settle(tester);
        expect(find.byKey(PracticeCircleThreadScreen.notFoundKey), findsOneWidget,
            reason: key);
        expect(server.callsOf('practice_circle_thread'), isEmpty, reason: key);
      }
    });

    testWidgets('連不上：錯誤與重試；重試成功換成內容', (tester) async {
      var fail = true;
      final server = _FakeServer(
        thread: (_) => fail ? _serverError : _ok(_thread()),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.errorKey), findsOneWidget);

      fail = false;
      await tester.tap(find.byKey(PracticeCircleThreadScreen.retryKey));
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.listKey), findsOneWidget);
      expect(find.text('排了四十分鐘的蔥油餅，老闆說今天最後一鍋'), findsOneWidget);
    });

    testWidgets('生活圈關了（invalid_mode）：顯示休息中，不顯示錯誤', (tester) async {
      final server = _FakeServer(thread: (_) => _invalidMode);
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.unavailableKey), findsOneWidget);
      expect(find.byKey(PracticeCircleThreadScreen.errorKey), findsNothing);
    });

    testWidgets('還沒有留言：串還在長就說還在路上，長完了就說還沒有人留言', (tester) async {
      final server = _FakeServer(
        thread: (body) => _ok(_thread(
          post: _post(
            key: body['postKey'] as String,
            status: body['postKey'] == _postKey ? 'pending' : 'ready',
          ),
        )),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
      ));
      await _settle(tester);
      expect(find.text('留言還在路上，晚點再來看看。'), findsOneWidget);

      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation('c:pb_002:2026-11-26:0'),
      ));
      await _settle(tester);
      expect(find.text('還沒有人留言。'), findsOneWidget);
    });

    testWidgets('換帳號：B 的還沒回來，A 的串在下一個 frame 就不見', (tester) async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final bThread = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final server = _FakeServer(thread: (_) {
        calls++;
        return calls == 1
            ? _ok(_thread(comments: [_comment(1, body: 'A 看到的留言')]))
            : bThread.future;
      });
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
        owner: owner.stream,
      ));
      owner.add('user-a');
      await _settle(tester);
      expect(find.textContaining('A 看到的留言'), findsOneWidget);

      owner.add('user-b');
      // 第一個 pump 把換帳號的事件送進去（排下一個 frame），第二個畫出換帳號後的第一個 frame。
      await tester.pump();
      await tester.pump();
      expect(find.textContaining('A 看到的留言'), findsNothing);
      expect(find.byKey(PracticeCircleThreadScreen.loadingKey), findsOneWidget);

      bThread.complete(_ok(_thread(comments: [_comment(1, body: 'B 看到的留言')])));
      await _settle(tester);
      expect(find.textContaining('B 看到的留言'), findsOneWidget);
    });

    testWidgets('空白的帳號 id：不卡在載入中（#138 主審第 2 輪 P3）', (tester) async {
      final server = _FakeServer();
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
        owner: Stream<String?>.value('  '),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.loadingKey), findsNothing);
      expect(find.byKey(PracticeCircleThreadScreen.notFoundKey), findsOneWidget);
      expect(server.callsOf('practice_circle_thread'), isEmpty);
    });

    testWidgets('螢幕閱讀器：每則留言一個元素，念得出誰、回誰、說什麼；點兩下進作者的個人頁',
        (tester) async {
      final handle = tester.ensureSemantics();
      final server = _FakeServer(
        thread: (_) => _ok(_thread(comments: [
          _comment(1, name: '阿凱'),
          _comment(3, parentN: 1, name: '米米'),
          _comment(4, parentN: 3, name: '小魚'),
        ])),
        profile: (body) => _ok(_profile(
          author: _passerby(id: body['authorId'] as String, displayName: '小魚'),
        )),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
      ));
      await _settle(tester);

      const flattenedKey = ValueKey('circle-comment-$_postKey#w0.4');
      final flattened = _semantics(tester, find.byKey(flattenedKey));
      expect(flattened.label, startsWith('小魚，'));
      expect(flattened.label, contains('回覆 米米：第 4 則留言'));
      expect(flattened.label, endsWith('4 個讚'));
      expect(flattened.label, isNot(contains('第 1 則留言')));
      expect(flattened.label, isNot(contains('第 3 則留言')));
      expect(flattened.hasAction(SemanticsAction.tap), isTrue);
      expect(_tapHint(flattened), '看小魚的個人頁');

      final root = _semantics(
        tester,
        find.byKey(const ValueKey('circle-comment-$_postKey#w0.1')),
      );
      expect(root.label, startsWith('阿凱，'));
      expect(root.label, contains('第 1 則留言'));
      expect(root.label, isNot(contains('回覆')));
      expect(find.bySemanticsLabel('看阿凱的個人頁'), findsNothing,
          reason: '頭像與名字不再各自是元素');

      // 最上面的貼文：名字先念、內文在後；不能再點，進個人頁是自訂動作。
      final post = _semantics(
        tester,
        find.byKey(const ValueKey('circle-post-$_postKey')),
      );
      expect(post.label, startsWith('米米'), reason: '頭像上的「米」不念，先念名字');
      expect(post.label.indexOf('米米'), lessThan(post.label.indexOf('排了四十分鐘')));
      expect(post.hasAction(SemanticsAction.tap), isFalse);
      expect(_customActions(post), ['看米米的個人頁']);

      final node = tester.getSemantics(find.byKey(flattenedKey));
      node.owner!.performAction(node.id, SemanticsAction.tap);
      await _navigate(tester);
      expect(server.callsOf('practice_circle_profile').last['authorId'], 'pb_014');
      handle.dispose();
    });

    testWidgets('第一次載入還沒回來就下拉重整：不另外打一次，回來就顯示（#141 主審 P2）',
        (tester) async {
      final first = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final server = _FakeServer(thread: (_) {
        calls++;
        return calls == 1
            ? first.future
            : _ok(_thread(comments: [_comment(1, body: '第二次的留言')]));
      });
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.loadingKey), findsOneWidget);

      // 載入中的那一屏可以捲：真的拉下去觸發重整。
      await tester.fling(
        find.byKey(PracticeCircleThreadScreen.loadingKey),
        const Offset(0, 400),
        1000,
      );
      await _settle(tester, 30);
      expect(find.byType(RefreshProgressIndicator), findsOneWidget,
          reason: '重整真的開始了');
      expect(server.callsOf('practice_circle_thread'), hasLength(1),
          reason: '第一次還在路上：不另外打一次');

      first.complete(_ok(_thread(comments: [_comment(1, body: '第一次的留言')])));
      await _settle(tester, 40);
      expect(find.textContaining('第一次的留言'), findsOneWidget);
      expect(find.byType(RefreshProgressIndicator), findsNothing);
      expect(server.callsOf('practice_circle_thread'), hasLength(1));
    });

    testWidgets('下拉重整：等待時留言留著；失敗就顯示錯誤，不留著舊的串', (tester) async {
      final second = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final server = _FakeServer(thread: (_) {
        calls++;
        return calls == 1
            ? _ok(_thread(comments: [_comment(1, body: '重整前的留言')]))
            : second.future;
      });
      await tester.pumpWidget(_app(
        server,
        location: circleThreadLocation(_postKey),
      ));
      await _settle(tester);
      expect(find.textContaining('重整前的留言'), findsOneWidget);

      final refreshing = _containerOf(tester, PracticeCircleThreadScreen)
          .read(practiceCircleThreadProvider(_postKey).notifier)
          .refresh();
      await _settle(tester);
      expect(server.callsOf('practice_circle_thread'), hasLength(2));
      expect(find.textContaining('重整前的留言'), findsOneWidget);
      expect(find.byKey(PracticeCircleThreadScreen.loadingKey), findsNothing);

      second.complete(_serverError);
      await refreshing;
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.errorKey), findsOneWidget);
      expect(find.textContaining('重整前的留言'), findsNothing);
    });
  });

  // ── 留言還在路上的自動補查與錯誤畫面的重試（「她們的動態」載入優化 PR-4）────────────────
  group('串詳情的自動補查與重試（載入優化 PR-4）', () {
    const pureMode = 'practice_circle_thread_read';
    const pending = '留言還在路上，晚點再來看看。';

    /// 新版讀取的回應：最外層帶 `readVersion`，還在等第一波留言時再帶 `refreshAfterMs`。
    Map<String, Object?> v2(Map<String, Object?> body, {int? refreshAfterMs}) =>
        {
          ...body,
          'readVersion': 2,
          if (refreshAfterMs != null) 'refreshAfterMs': refreshAfterMs,
        };

    /// 還在等第一波留言，server 排了補串：帶 4.3 秒的等待。
    _FakeServer waitingServer({required _Respond pure}) => _FakeServer(
          thread: (_) => _ok(v2(
            _thread(post: _post(status: 'pending')),
            refreshAfterMs: 4300,
          )),
          pure: pure,
        );

    testWidgets('pending、帶了等待：時間到了對這一篇純讀一次，留言長出來；之後不再讀', (tester) async {
      final server = waitingServer(
        pure: (_) => _ok(v2(_thread(comments: [_comment(1, body: '補查到的留言')]))),
      );
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postKey)),
      );
      await _settle(tester);
      expect(find.text(pending), findsOneWidget);

      await tester.pump(const Duration(milliseconds: 4100));
      expect(server.callsOf(pureMode), isEmpty, reason: '時間還沒到');
      await tester.pump(const Duration(milliseconds: 400));
      await _settle(tester);
      expect(server.callsOf(pureMode).single, {
        'mode': pureMode,
        'readVersion': 2,
        'postKey': _postKey,
      });
      expect(find.textContaining('補查到的留言'), findsOneWidget);
      expect(find.text(pending), findsNothing);

      await tester.pump(const Duration(seconds: 30));
      await _settle(tester);
      expect(server.callsOf(pureMode), hasLength(1), reason: '這次進來只補查一次');
      expect(server.callsOf('practice_circle_thread'), hasLength(1));
    });

    testWidgets('補查讀不到、說看不到了、不支援：貼文照舊、還是說留言還在路上，不跳錯誤也不說看不到',
        (tester) async {
      for (final failure in <PracticeInvokeResponse>[
        _serverError,
        const PracticeInvokeResponse(
          status: 404,
          data: {'error': 'post_not_found'},
        ),
        _invalidMode,
      ]) {
        final server = waitingServer(pure: (_) => failure);
        await tester.pumpWidget(
          _app(server, location: circleThreadLocation(_postKey)),
        );
        await _settle(tester);
        await tester.pump(const Duration(seconds: 5));
        await _settle(tester);
        final reason = '${failure.status} ${failure.data}';
        expect(server.callsOf(pureMode), hasLength(1), reason: reason);
        expect(find.textContaining('排了四十分鐘的蔥油餅'), findsOneWidget,
            reason: reason);
        expect(find.text(pending), findsOneWidget, reason: reason);
        expect(find.byKey(PracticeCircleThreadScreen.errorKey), findsNothing,
            reason: reason);
        expect(find.byKey(PracticeCircleThreadScreen.notFoundKey), findsNothing,
            reason: reason);
        await tester.pumpWidget(const SizedBox.shrink());
      }
    });

    testWidgets('時間到了這一頁被蓋住（點進了個人頁）：不讀；回來也不再補查', (tester) async {
      final server = waitingServer(pure: (_) => _ok(v2(_thread())));
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postKey)),
      );
      await _settle(tester);
      GoRouter.of(tester.element(find.byType(PracticeCircleThreadScreen)))
          .push(circleProfileLocation('pb_002'));
      await _navigate(tester);
      expect(find.byType(PracticeCircleProfileScreen), findsOneWidget);
      await tester.pump(const Duration(seconds: 5));
      await _settle(tester);
      expect(server.callsOf(pureMode), isEmpty);

      GoRouter.of(tester.element(find.byType(PracticeCircleProfileScreen)))
          .pop();
      await _navigate(tester);
      await tester.pump(const Duration(seconds: 15));
      await _settle(tester);
      expect(server.callsOf(pureMode), isEmpty);
      expect(find.text(pending), findsOneWidget);
    });

    testWidgets('B09：錯誤畫面的重試：正式開啟成功之前送正式模式；成功之後送純讀取', (tester) async {
      var formal = 0;
      final server = _FakeServer(
        thread: (_) {
          formal++;
          // 第一次開啟失敗、重試成功；之後的下拉重整失敗。
          return formal == 2 ? _ok(v2(_thread())) : _serverError;
        },
        pure: (_) => _ok(v2(_thread(comments: [_comment(1, body: '純讀到的留言')]))),
      );
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postKey)),
      );
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.errorKey), findsOneWidget);

      await tester.tap(find.byKey(PracticeCircleThreadScreen.retryKey));
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.errorKey), findsNothing);
      expect(server.callsOf('practice_circle_thread'), hasLength(2));
      expect(server.callsOf(pureMode), isEmpty, reason: '成功之前的重試送正式模式');

      // 下拉重整走的就是這個（RefreshIndicator 的 onRefresh）：失敗，回到錯誤畫面。
      await tester
          .widget<RefreshIndicator>(
            find.byKey(const ValueKey('circle-thread-refresh')),
          )
          .onRefresh();
      await _settle(tester);
      expect(find.byKey(PracticeCircleThreadScreen.errorKey), findsOneWidget);

      await tester.tap(find.byKey(PracticeCircleThreadScreen.retryKey));
      await _settle(tester);
      expect(find.textContaining('純讀到的留言'), findsOneWidget);
      expect(server.callsOf(pureMode), hasLength(1), reason: '成功之後的重試送純讀取');
      expect(server.callsOf('practice_circle_thread'), hasLength(3));
    });
  });

  group('個人頁', () {
    testWidgets('路人：帳號名、自介、追蹤數、「AI 模擬帳號」；沒有私訊；點貼文進串詳情',
        (tester) async {
      final server = _FakeServer(
        profile: (_) => _ok(_profile(items: [_post()])),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('pb_002'),
      ));
      await _settle(tester);

      final header = find.byKey(PracticeCircleProfileScreen.headerKey);
      Finder inHeader(Finder f) => find.descendant(of: header, matching: f);
      expect(inHeader(find.text('米米')), findsOneWidget);
      expect(inHeader(find.text('@mimi_bakes03')), findsOneWidget);
      expect(inHeader(find.text('台北人，喜歡烤吐司')), findsOneWidget);
      expect(inHeader(find.text('1,280 位追蹤者')), findsOneWidget);
      expect(find.byKey(PracticeCircleProfileScreen.aiTagKey), findsOneWidget);
      expect(find.text(PracticeCircleProfileScreen.aiTagText), findsOneWidget);
      expect(find.byKey(PracticeCircleProfileScreen.dmKey), findsNothing);
      expect(find.byKey(_disclosure), findsOneWidget);
      expect(server.callsOf('practice_circle_profile').single, {
        'mode': 'practice_circle_profile',
        'authorId': 'pb_002',
        'tab': 'posts',
      });

      await tester.tap(find.text('排了四十分鐘的蔥油餅，老闆說今天最後一鍋'));
      await _navigate(tester);
      expect(find.byKey(PracticeCircleThreadScreen.listKey), findsOneWidget);
      expect(server.callsOf('practice_circle_thread').single['postKey'], _postKey);
    });

    testWidgets('城市帳號也標「AI 模擬帳號」', (tester) async {
      final server = _FakeServer(
        profile: (_) => _ok(_profile(author: _cityAuthor(), bio: null)),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('city_taipei'),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleProfileScreen.aiTagKey), findsOneWidget);
      expect(find.text('@taipei_daily'), findsOneWidget);
    });

    testWidgets('已抽到的她：「已抽到」與「私訊她」，按下去進練習聊天；沒有「AI 模擬帳號」',
        (tester) async {
      final server = _FakeServer(
        profile: (_) => _ok(_profile(author: _herAuthor(), bio: '喜歡剪片')),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation(_her),
      ));
      await _settle(tester);

      final header = find.byKey(PracticeCircleProfileScreen.headerKey);
      expect(
        find.descendant(of: header, matching: find.text('已抽到')),
        findsOneWidget,
      );
      expect(find.byKey(PracticeCircleProfileScreen.aiTagKey), findsNothing);
      await tester.tap(find.byKey(PracticeCircleProfileScreen.dmKey));
      await _navigate(tester);
      expect(find.text('chat:$_her'), findsOneWidget);
    });

    testWidgets('個人頁貼文的 ✈︎ 看動態記下的私訊引用開關；頁首「私訊她」不帶引用（PR-9c）', (tester) async {
      final server = _FakeServer(
        profile: (_) => _ok(_profile(
          author: _herAuthor(),
          items: [_post(key: _herPostKey, author: _herAuthor())],
        )),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation(_her),
      ));
      await _settle(tester);
      final postDm = find.byKey(const ValueKey('circle-dm-$_herPostKey'));

      Future<void> backFromChat() async {
        Navigator.of(tester.element(find.text('chat:$_her'))).pop();
        await _navigate(tester);
      }

      // 還不知道開著沒有（沒看過動態）：照舊，不帶引用。
      await tester.tap(postDm);
      await _navigate(tester);
      expect(find.text('quote:null'), findsOneWidget);
      await backFromChat();

      // 動態記下開著。
      final container = ProviderScope.containerOf(
        tester.element(find.byKey(PracticeCircleProfileScreen.headerKey)),
      );
      final unread =
          container.read(practiceCircleActivityUnreadProvider.notifier);
      unread.observe(
        owner: 'user-1',
        unread: null,
        replies: null,
        dmQuote: true,
        ticket: unread.beginRead(),
      );
      expect(
          container.read(practiceCircleActivityUnreadProvider).dmQuote, isTrue);

      await tester.tap(postDm);
      await _navigate(tester);
      expect(find.text('quote:$_herPostKey'), findsOneWidget);
      expect(find.text('extra:$_herPostKey'), findsOneWidget);
      await backFromChat();

      // 頁首沒有貼文：不帶引用。
      await tester.tap(find.byKey(PracticeCircleProfileScreen.dmKey));
      await _navigate(tester);
      expect(find.text('chat:$_her'), findsOneWidget);
      expect(find.text('quote:null'), findsOneWidget);
    });

    testWidgets('她不在這個帳號的圖鑑、或 server 說不行：沒有「私訊她」', (tester) async {
      for (final (author, collection) in [
        (_herAuthor(), <String>{}),
        (_herAuthor(canDm: false), {_her}),
      ]) {
        final server = _FakeServer(
          profile: (_) => _ok(_profile(author: author)),
          collection: collection,
        );
        await tester.pumpWidget(_app(
          server,
          location: circleProfileLocation(_her),
        ));
        await _settle(tester);
        expect(find.byKey(PracticeCircleProfileScreen.headerKey), findsOneWidget);
        expect(find.byKey(PracticeCircleProfileScreen.dmKey), findsNothing);
      }
    });

    testWidgets('切到回覆：載入時卡片留著；回覆帶著原貼文，點了進那則貼文的串', (tester) async {
      final replies = Completer<PracticeInvokeResponse>();
      final server = _FakeServer(
        profile: (body) => body['tab'] == 'replies'
            ? replies.future
            : _ok(_profile(items: [_post()])),
        thread: (body) => _ok(_thread(
          post: _post(
            key: body['postKey'] as String,
            author: _passerby(id: 'pb_031', displayName: '阿凱'),
            body: '今天的捷運也太擠',
          ),
        )),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('pb_002'),
      ));
      await _settle(tester);

      await tester.tap(find.descendant(
        of: find.byKey(PracticeCircleProfileScreen.tabsKey),
        matching: find.text('回覆'),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleProfileScreen.headerKey), findsOneWidget,
          reason: '回覆分頁還沒回來，卡片借貼文分頁的，不閃掉');
      expect(find.byKey(PracticeCircleProfileScreen.tabLoadingKey), findsOneWidget);
      expect(server.callsOf('practice_circle_profile').last['tab'], 'replies');

      replies.complete(_ok(_profile(tab: 'replies', items: [_reply()])));
      await _settle(tester);
      expect(find.text('回覆 阿凱'), findsOneWidget);
      expect(find.text('今天的捷運也太擠'), findsOneWidget);
      expect(find.text('我每天都在那班車上'), findsOneWidget);

      await tester.tap(find.text('我每天都在那班車上'));
      await _navigate(tester);
      expect(
        server.callsOf('practice_circle_thread').single['postKey'],
        'c:pb_031:2026-11-27:0',
      );
    });

    testWidgets('兩個分頁都空：各自的說法，不說看完了', (tester) async {
      final server = _FakeServer(
        profile: (body) => _ok(_profile(tab: body['tab'] as String)),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('pb_002'),
      ));
      await _settle(tester);
      expect(find.text('最近 7 天還沒有貼文'), findsOneWidget);
      expect(find.byKey(CircleEndOfList.endKey), findsNothing);

      await tester.tap(find.descendant(
        of: find.byKey(PracticeCircleProfileScreen.tabsKey),
        matching: find.text('回覆'),
      ));
      await _settle(tester);
      expect(find.text('最近 7 天還沒有回覆'), findsOneWidget);
    });

    testWidgets('捲到底自動載下一頁，接在後面；最後顯示到底提示', (tester) async {
      final server = _FakeServer(
        profile: (body) => body['cursor'] == null
            ? _ok(_profile(items: [_post()], nextCursor: 'c1'))
            : _ok(_profile(items: [
                _post(key: 'c:pb_002:2026-11-26:0', body: '第二頁的貼文'),
              ])),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('pb_002'),
      ));
      await _settle(tester, 12);
      expect(server.callsOf('practice_circle_profile').map((c) => c['cursor']),
          [null, 'c1']);
      expect(find.text('第二頁的貼文'), findsOneWidget);
      expect(find.byKey(CircleEndOfList.endKey), findsOneWidget);
    });

    testWidgets('第一頁全被過濾掉但還有下一頁：不說沒有貼文，自動往下讀', (tester) async {
      final server = _FakeServer(
        profile: (body) => body['cursor'] == null
            ? _ok(_profile(nextCursor: 'c1'))
            : _ok(_profile(items: [_post(body: '第二頁才有的貼文')])),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('pb_002'),
      ));
      await _settle(tester, 12);
      expect(find.text('最近 7 天還沒有貼文'), findsNothing);
      expect(find.text('第二頁才有的貼文'), findsOneWidget);
    });

    testWidgets('看不到（沒抽到的她、不認得的帳號）：說看不到；生活圈關了：休息中', (tester) async {
      final missing = _FakeServer(
        profile: (_) => const PracticeInvokeResponse(
          status: 404,
          data: {'error': 'author_not_found'},
        ),
      );
      await tester.pumpWidget(_app(
        missing,
        location: circleProfileLocation('practice_girl_009'),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleProfileScreen.notFoundKey), findsOneWidget);
      expect(find.text(PracticeCircleProfileScreen.notFoundTitle), findsOneWidget);
      expect(find.byKey(PracticeCircleProfileScreen.retryKey), findsNothing);

      final off = _FakeServer(profile: (_) => _invalidMode);
      await tester.pumpWidget(_app(
        off,
        location: circleProfileLocation('pb_002'),
      ));
      await _settle(tester);
      expect(
        find.byKey(PracticeCircleProfileScreen.unavailableKey),
        findsOneWidget,
      );
    });

    testWidgets('網址沒有帶 id：直接說看不到，不打 API', (tester) async {
      final server = _FakeServer();
      await tester.pumpWidget(_app(server, location: '/practice-moments/profile'));
      await _settle(tester);
      expect(find.byKey(PracticeCircleProfileScreen.notFoundKey), findsOneWidget);
      expect(server.callsOf('practice_circle_profile'), isEmpty);
    });

    testWidgets('id 不是空的、但格式不對：一樣直接說看不到，不打 API（#141 主審 P3）',
        (tester) async {
      for (final id in ['bogus', '../bad', 'pb_002&tab=replies']) {
        final server = _FakeServer();
        await tester.pumpWidget(_app(
          server,
          location: circleProfileLocation(id),
        ));
        await _settle(tester);
        expect(find.byKey(PracticeCircleProfileScreen.notFoundKey), findsOneWidget,
            reason: id);
        expect(server.callsOf('practice_circle_profile'), isEmpty, reason: id);
      }
    });

    testWidgets('第一次就連不上：整頁錯誤與重試；重試成功換成卡片', (tester) async {
      var fail = true;
      final server = _FakeServer(
        profile: (_) => fail ? _serverError : _ok(_profile()),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('pb_002'),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleProfileScreen.errorKey), findsOneWidget);

      fail = false;
      await tester.tap(find.byKey(PracticeCircleProfileScreen.retryKey));
      await _settle(tester);
      expect(find.byKey(PracticeCircleProfileScreen.headerKey), findsOneWidget);
    });

    testWidgets('另一個分頁連不上：卡片留著，只有分頁內容換成錯誤與重試', (tester) async {
      var failReplies = true;
      final server = _FakeServer(
        profile: (body) => body['tab'] == 'replies'
            ? (failReplies
                ? _serverError
                : _ok(_profile(tab: 'replies', items: [_reply()])))
            : _ok(_profile(items: [_post()])),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('pb_002'),
      ));
      await _settle(tester);
      await tester.tap(find.descendant(
        of: find.byKey(PracticeCircleProfileScreen.tabsKey),
        matching: find.text('回覆'),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleProfileScreen.headerKey), findsOneWidget);
      expect(find.byKey(PracticeCircleProfileScreen.tabErrorKey), findsOneWidget);

      failReplies = false;
      await tester.tap(find.byKey(PracticeCircleProfileScreen.tabRetryKey));
      await _settle(tester);
      expect(find.text('我每天都在那班車上'), findsOneWidget);
    });

    testWidgets('換帳號：B 的還沒回來，A 的卡片與貼文在下一個 frame 就不見', (tester) async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final bProfile = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final server = _FakeServer(profile: (_) {
        calls++;
        return calls == 1
            ? _ok(_profile(items: [_post(body: 'A 看到的貼文')]))
            : bProfile.future;
      });
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('pb_002'),
        owner: owner.stream,
      ));
      owner.add('user-a');
      await _settle(tester);
      expect(find.text('A 看到的貼文'), findsOneWidget);

      owner.add('user-b');
      // 第一個 pump 把換帳號的事件送進去（排下一個 frame），第二個畫出換帳號後的第一個 frame。
      await tester.pump();
      await tester.pump();
      expect(find.text('A 看到的貼文'), findsNothing);
      expect(find.byKey(PracticeCircleProfileScreen.headerKey), findsNothing);
      expect(find.byKey(PracticeCircleProfileScreen.loadingKey), findsOneWidget);

      bProfile.complete(_ok(_profile(items: [_post(body: 'B 看到的貼文')])));
      await _settle(tester);
      expect(find.text('B 看到的貼文'), findsOneWidget);
    });

    testWidgets('空白的帳號 id：不卡在載入中（#138 主審第 2 輪 P3）', (tester) async {
      final server = _FakeServer();
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('pb_002'),
        owner: Stream<String?>.value(''),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleProfileScreen.loadingKey), findsNothing);
      expect(find.byKey(PracticeCircleProfileScreen.notFoundKey), findsOneWidget);
      expect(server.callsOf('practice_circle_profile'), isEmpty);
    });

    testWidgets('螢幕閱讀器：回覆一則一個元素，先念回誰、原貼文，再念回覆；點貼文、回覆有水波紋',
        (tester) async {
      final handle = tester.ensureSemantics();
      final server = _FakeServer(
        profile: (body) => body['tab'] == 'replies'
            ? _ok(_profile(tab: 'replies', items: [_reply()]))
            : _ok(_profile(items: [_post()])),
      );
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('pb_002'),
      ));
      await _settle(tester);
      _expectRippleAboveBackground(
        tester,
        find.byKey(const ValueKey('circle-post-$_postKey')),
      );
      final post = _semantics(
        tester,
        find.byKey(const ValueKey('circle-post-$_postKey')),
      );
      expect(post.hasAction(SemanticsAction.tap), isTrue);
      expect(_tapHint(post), '看這則貼文的留言');
      expect(_customActions(post), isEmpty, reason: '已經在這位的個人頁');

      await tester.tap(find.descendant(
        of: find.byKey(PracticeCircleProfileScreen.tabsKey),
        matching: find.text('回覆'),
      ));
      await _settle(tester);
      const replyKey = ValueKey('circle-profile-reply-c:pb_031:2026-11-27:0#w0.2');
      _expectRippleAboveBackground(tester, find.byKey(replyKey));
      final reply = _semantics(tester, find.byKey(replyKey));
      expect(reply.label.indexOf('回覆 阿凱'), greaterThanOrEqualTo(0));
      expect(
        reply.label.indexOf('今天的捷運也太擠'),
        lessThan(reply.label.indexOf('我每天都在那班車上')),
      );
      expect(reply.hasAction(SemanticsAction.tap), isTrue);
      expect(_tapHint(reply), '看這則回覆所在的貼文');
      expect(find.bySemanticsLabel('看這則回覆所在的貼文'), findsNothing,
          reason: '動作說明是提示，不是內容');
      handle.dispose();
    });

    testWidgets('下拉重整失敗：卡片留著，貼文換成錯誤與重試，不留著舊的貼文', (tester) async {
      final second = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final server = _FakeServer(profile: (_) {
        calls++;
        return calls == 1
            ? _ok(_profile(items: [_post(body: '重整前的貼文')]))
            : second.future;
      });
      await tester.pumpWidget(_app(
        server,
        location: circleProfileLocation('pb_002'),
      ));
      await _settle(tester);

      final refreshing = _containerOf(tester, PracticeCircleProfileScreen)
          .read(practiceCircleProfileProvider(
            (authorId: 'pb_002', tab: CircleProfileTab.posts),
          ).notifier)
          .refresh();
      await _settle(tester);
      expect(find.text('重整前的貼文'), findsOneWidget, reason: '等待時內容留著');
      expect(find.byKey(PracticeCircleProfileScreen.tabLoadingKey), findsNothing);

      second.complete(_serverError);
      await refreshing;
      await _settle(tester);
      expect(find.byKey(PracticeCircleProfileScreen.headerKey), findsOneWidget);
      expect(find.byKey(PracticeCircleProfileScreen.tabErrorKey), findsOneWidget);
      expect(find.text('重整前的貼文'), findsNothing);
    });
  });

  group('窄螢幕與放大字級', () {
    // 測試環境的字型每個字都是一個全形寬（數字也是），寬度比真機悲觀：這裡只驗「不會擠爆」。
    const sizes = [(320.0, 1.4), (320.0, 2.0), (375.0, 3.0)];

    Future<void> pumpSized(
      WidgetTester tester,
      Widget child, {
      required double width,
      required double scale,
    }) async {
      await tester.binding.setSurfaceSize(Size(width, 1200));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      // 個人頁的回覆讀三個畫面共用的按讚狀態（PR-8a），要有 ProviderScope。
      await tester.pumpWidget(ProviderScope(
        overrides: [
          practiceCollectionOwnerProvider
              .overrideWith((ref) => Stream<String?>.value('user-1')),
        ],
        child: MaterialApp(
          home: MediaQuery(
            data: MediaQueryData(
              size: Size(width, 1200),
              textScaler: TextScaler.linear(scale),
            ),
            child: Scaffold(body: SingleChildScrollView(child: child)),
          ),
        ),
      ));
      expect(tester.takeException(), isNull, reason: '$width pt、$scale 倍字');
    }

    CircleComment comment(int n, {int? parentN, CircleAuthor? author}) =>
        CircleComment(
          key: '$_postKey#w0.$n',
          n: n,
          parentN: parentN,
          author: author ??
              CircleAuthor(
                kind: CircleAuthorKind.passerby,
                id: 'pb_0${10 + n}',
                displayName: '荒謬廢文王第$n號',
              ),
          body: '第 $n 則留言',
          postedAt: DateTime.now()
              .toUtc()
              .subtract(const Duration(hours: 20)),
          likes: 12345,
        );

    testWidgets('留言樹：她攤平上來的回覆、長名字都不擠爆', (tester) async {
      const her = CircleAuthor(
        kind: CircleAuthorKind.her,
        id: _her,
        displayName: '她本人的名字也很長',
        canDm: true,
      );
      for (final (width, scale) in sizes) {
        await pumpSized(
          tester,
          CircleCommentTree(
            comments: [
              comment(1),
              comment(2, parentN: 1),
              comment(3, parentN: 2, author: her),
            ],
            now: DateTime.now(),
            onAuthorTap: (_) {},
            owner: 'user-1',
          ),
          width: width,
          scale: scale,
        );
      }
    });

    testWidgets('個人頁的回覆：回誰、時間那一行不擠爆', (tester) async {
      for (final (width, scale) in sizes) {
        await pumpSized(
          tester,
          CircleProfileReplyTile(
            reply: CircleProfileReply(
              comment: comment(2),
              postKey: 'c:pb_031:2026-11-27:0',
              postAuthor: const CircleAuthor(
                kind: CircleAuthorKind.passerby,
                id: 'pb_031',
                displayName: '理性勸架仔的分身帳號',
              ),
              postBody: '今天的捷運也太擠',
            ),
            now: DateTime.now(),
            onTap: () {},
          ),
          width: width,
          scale: scale,
        );
      }
    });
  });

  group('路由與 encode', () {
    test('鍵含 `:` 與 `#`、id 含特殊字元：encode 後經過路由原樣拿回來', () {
      const commentKey = 'c:pb_002:2026-11-27:1#w0.3';
      final thread = Uri.parse(circleThreadLocation(commentKey));
      expect(thread.path, '/practice-moments/thread');
      expect(thread.fragment, isEmpty, reason: '# 沒有被當成網址的錨點');
      expect(buildPracticeCircleThreadScreen(thread).postKey, commentKey);

      const odd = 'pb_002&tab=replies';
      final profile = Uri.parse(circleProfileLocation(odd));
      expect(profile.path, '/practice-moments/profile');
      expect(buildPracticeCircleProfileScreen(profile).authorId, odd);
    });

    test('沒帶參數：拿到空字串（畫面直接說看不到）', () {
      expect(
        buildPracticeCircleThreadScreen(Uri.parse('/practice-moments/thread'))
            .postKey,
        '',
      );
      expect(
        buildPracticeCircleProfileScreen(Uri.parse('/practice-moments/profile'))
            .authorId,
        '',
      );
    });

    test('練習聊天：引用的鍵 encode 後原樣拿回來；網址與 extra 對得上才帶引用（PR-9c）', () {
      final quote = PracticeChatQuote(
        postKey: _herPostKey,
        profileId: _her,
        body: '剪到第三小時，該睡了',
        postedAt: DateTime.utc(2026, 11, 27, 10),
      );
      final uri = Uri.parse(practiceChatLocation(_her, quoteKey: _herPostKey));
      expect(uri.path, '/practice-chat');
      expect(uri.queryParameters['profileId'], _her);
      expect(uri.queryParameters['quote'], _herPostKey);
      expect(uri.query, isNot(contains(':')), reason: '鍵的 `:` 有 encode');
      final screen = buildPracticeChatScreen(uri, quote);
      expect(screen.startProfileId, _her);
      expect(screen.quote, same(quote));

      // 只有鍵（extra 不見了，例如路由重建）、extra 不是引用：照舊進聊天，不帶引用。
      expect(buildPracticeChatScreen(uri, null).quote, isNull);
      expect(buildPracticeChatScreen(uri, _herPostKey).quote, isNull);
      // 網址沒帶鍵、鍵或她跟 extra 對不上：不帶。
      expect(
        buildPracticeChatScreen(Uri.parse(practiceChatLocation(_her)), quote)
            .quote,
        isNull,
      );
      expect(
        buildPracticeChatScreen(
          Uri.parse(practiceChatLocation(
            'practice_girl_002',
            quoteKey: _herPostKey,
          )),
          quote,
        ).quote,
        isNull,
      );
      expect(
        buildPracticeChatScreen(
          Uri.parse(practiceChatLocation(
            _her,
            quoteKey: 'g:$_her:2026-11-28:1',
          )),
          quote,
        ).quote,
        isNull,
      );
      // 引用自己的她跟鍵裡的她對不上（不該發生）：不帶。
      final forged = PracticeChatQuote(
        postKey: 'g:practice_girl_002:2026-11-27:0',
        profileId: _her,
        body: '剪到第三小時，該睡了',
        postedAt: DateTime.utc(2026, 11, 27, 10),
      );
      expect(
        practiceChatQuoteFromRoute(
          profileId: _her,
          quoteKey: forged.postKey,
          extra: forged,
        ),
        isNull,
      );
      // 鍵是她的，但帶過來的貼文說是別位她的（不該發生）：也不帶。
      final otherOwner = PracticeChatQuote(
        postKey: _herPostKey,
        profileId: 'practice_girl_002',
        body: '剪到第三小時，該睡了',
        postedAt: DateTime.utc(2026, 11, 27, 10),
      );
      expect(
        practiceChatQuoteFromRoute(
          profileId: _her,
          quoteKey: _herPostKey,
          extra: otherOwner,
        ),
        isNull,
      );
      expect(
        practiceChatQuoteFromRoute(
          profileId: null,
          quoteKey: _herPostKey,
          extra: quote,
        ),
        isNull,
      );
    });

    test('練習聊天：圖鑑點卡只帶 profileId，跟以前一樣', () {
      expect(practiceChatLocation(_her), '/practice-chat?profileId=$_her');
      expect(
        practiceChatLocation(_her, quoteKey: ''),
        '/practice-chat?profileId=$_her',
      );
      final screen = buildPracticeChatScreen(
        Uri.parse('/practice-chat?profileId=$_her'),
        null,
      );
      expect(screen.startProfileId, _her);
      expect(screen.quote, isNull);
    });
  });
}
