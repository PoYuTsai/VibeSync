// 生活圈 feed 畫面（規格 14、16 的 App 列）：
// - 私訊按鈕只給 server 說可以、而且在圖鑑裡的她；路人與城市帳號永遠沒有。
// - 頭像：路人讀打包的圖，讀不到退回字加漸層；她有細環；城市帳號是字加漸層。
// - 分頁、話題篩選、載入更多與到底提示、三種狀態與 AI 揭露。
// - 舊 server（新 mode 回 400 invalid_mode）或 features.circle 關：退回舊的動態畫面。
// - 第一次進來跳說明卡，看過的版本記下來；讀寫記錄失敗不擋 feed。
// - 點貼文進串詳情、點頭像或名字進個人頁（鍵經過 encode 原樣帶過去）。螢幕閱讀器：一則
//   貼文一個元素、名字先念，進個人頁是自訂動作；水波紋畫在品牌背景上面。
// - 換帳號的第一個 frame 就不顯示前一個帳號的內容；同一個帳號下拉重整時內容留著；
//   空白的帳號 id 不會卡在載入中。
//
// 只換掉最外層的網路呼叫與登入身分，中間的 provider、notifier、API 對應都是產品程式碼。
import 'dart:async';
import 'dart:typed_data';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/foundation.dart' show defaultTargetPlatform;
import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart' show LogicalKeyboardKey;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hive_ce/hive_ce.dart' show Box;
import 'package:http/http.dart' as http;
import 'package:skeletonizer/skeletonizer.dart';
import 'package:supabase_flutter/supabase_flutter.dart'
    show FunctionException, FunctionResponse, FunctionsClient, HttpMethod;

import 'package:vibesync/core/config/environment.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_activity_unread_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_intro_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_region_route.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_circle_backup_read.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_feed_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_moments_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_feed_skeleton.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_post_tile.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_girl_photo.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_moment_tile.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/domain/services/subscription_tier_helper.dart';
import 'package:vibesync/shared/widgets/brand/brand_kit.dart';

const _her = 'practice_girl_001';

Map<String, Object?> _passerbyAuthor({
  String id = 'pb_002',
  String displayName = '米米',
  String? assetId = 'pb_002',
  bool canDm = false,
}) =>
    {
      'kind': 'passerby',
      'id': id,
      'displayName': displayName,
      'handle': 'mimi_bakes03',
      'avatar': {
        'assetId': assetId,
        'glyph': displayName.characters.first,
        'a': '#FFD27A',
        'b': '#FF9F43',
      },
      'canDm': canDm,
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

int _seq = 0;

Map<String, Object?> _post({
  String? key,
  Map<String, Object?>? author,
  String body = '排了四十分鐘的蔥油餅，老闆說今天最後一鍋',
  Duration ago = const Duration(minutes: 32),
  String? topicTag = '美食',
  String? imageId,
  String? imageUrl,
  List<Object?> preview = const [],
}) {
  final who = author ?? _passerbyAuthor();
  return {
    'kind': 'post',
    'key': key ??
        '${who['kind'] == 'her' ? 'g' : 'c'}:${who['id']}:2026-11-${10 + (_seq++ % 18)}:${_seq % 2}',
    'author': who,
    'postedAt': DateTime.now().toUtc().subtract(ago).toIso8601String(),
    'body': body,
    'imageUrl': imageUrl,
    'imageId': imageId,
    'topicCode': topicTag == null ? null : 'D01',
    'topicTag': who['kind'] == 'her' ? null : topicTag,
    'eventId': null,
    'counts': {'likes': 41, 'replies': 6},
    'likedByMe': false,
    'thread': {'status': 'ready', 'preview': preview, 'myBranchCount': 0},
  };
}

Map<String, Object?> _page(
  List<Object?> items, {
  String? nextCursor,
  List<Object?> trending = const [],
  bool circle = true,
  bool replies = false,
  bool dmQuote = false,
  int? readVersion,
  int? refreshAfterMs,
}) =>
    {
      'items': items,
      'nextCursor': nextCursor,
      'trending': trending,
      'features': {'circle': circle, 'replies': replies, 'dmQuote': dmQuote},
      'serverNow': DateTime.now().toUtc().toIso8601String(),
      // 新版讀取（載入優化 PR-4）：確認了版本才帶；有排背景補文時再帶補查的等待。
      if (readVersion != null) 'readVersion': readVersion,
      if (refreshAfterMs != null) 'refreshAfterMs': refreshAfterMs,
    };

PracticeInvokeResponse _ok(Object? data) =>
    PracticeInvokeResponse(status: 200, data: data);

const _invalidMode = PracticeInvokeResponse(
  status: 400,
  data: {'error': 'invalid_mode'},
);

/// 假的 practice-chat：生活圈、舊的動態、圖鑑三個 mode。每一次呼叫都記下來。
class _FakeServer {
  _FakeServer(this.circle, {Set<String>? collection})
      : collection = collection ?? {_her};

  FutureOr<PracticeInvokeResponse> Function(Map<String, dynamic> body) circle;
  final Set<String> collection;
  final List<Map<String, dynamic>> calls = [];

  /// 免費試玩的場次（PR-9c 私訊引用按 ✈︎ 時先查）；沒給就像舊 server 一樣不認得。
  FutureOr<PracticeInvokeResponse> Function()? trial;

  /// 首頁的純讀取（載入優化規格 4.1）；沒給就像新版讀取的開關關著一樣回 400 invalid_mode。
  FutureOr<PracticeInvokeResponse> Function(Map<String, dynamic> body)? pureRead;

  /// 第一頁太慢或失敗時的備援讀取（不指定區域的那一種送法）；沒給就是備援也連不上。另外記。
  FutureOr<PracticeInvokeResponse> Function(Map<String, dynamic> body)? backup;
  final List<Map<String, dynamic>> backupCalls = [];

  Future<PracticeInvokeResponse> invokeBackup(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    backupCalls.add(body);
    final backup = this.backup;
    if (backup == null) throw StateError('backup offline');
    return backup(body);
  }

  Future<PracticeInvokeResponse> invoke(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    calls.add(body);
    switch (body['mode']) {
      case 'practice_collection':
        return _ok({'profileIds': collection.toList()});
      case 'practice_moments':
        return _ok({'posts': const []});
      case 'practice_circle_feed':
        return circle(body);
      case 'practice_free_trial_status':
        final trial = this.trial;
        if (trial != null) return trial();
      case 'practice_circle_feed_read':
        final pureRead = this.pureRead;
        if (pureRead != null) return pureRead(body);
    }
    return _invalidMode;
  }

  List<Map<String, dynamic>> get pureReadCalls =>
      calls.where((c) => c['mode'] == 'practice_circle_feed_read').toList();

  int get trialCalls =>
      calls.where((c) => c['mode'] == 'practice_free_trial_status').length;

  List<Map<String, dynamic>> get circleCalls =>
      calls.where((c) => c['mode'] == 'practice_circle_feed').toList();

  int get momentsCalls =>
      calls.where((c) => c['mode'] == 'practice_moments').length;
}

/// 分區的假 Supabase functions：記下每一次指定的區域（null＝預設區域），回什麼由 [answer] 決定。
class _RegionalFunctions extends Fake implements FunctionsClient {
  _RegionalFunctions(this.answer);

  final Future<Object?> Function(Map<String, dynamic> body, String? region)
      answer;
  final List<(Object? mode, Object? cursor, String? region)> sent = [];

  @override
  Future<FunctionResponse> invoke(
    String functionName, {
    Map<String, String>? headers,
    Object? body,
    Iterable<http.MultipartFile>? files,
    Map<String, dynamic>? queryParameters,
    HttpMethod method = HttpMethod.post,
    String? region,
  }) async {
    final request = body! as Map<String, dynamic>;
    sent.add((request['mode'], request['cursor'], region));
    return FunctionResponse(status: 200, data: await answer(request, region));
  }
}

const _sydney = kPracticeChatFunctionRegion;

/// 送法同正式 App（[invokePracticeChatFunction] 與路由：雪梨沒有答覆，或 8 秒沒回，之後的請求才不指定）。
_FakeServer _regionalServer(_RegionalFunctions functions) {
  final route = PracticeChatRegionRoute(region: _sydney);
  Future<PracticeInvokeResponse> send(
    Map<String, dynamic> body, {
    bool pinRegion = true,
  }) async {
    final response = await invokePracticeChatFunction(
      functions,
      'practice-chat',
      body: body,
      route: route,
      pinRegion: pinRegion,
    );
    return PracticeInvokeResponse(status: response.status, data: response.data);
  }

  return _FakeServer(send)
    ..pureRead = send
    ..backup = (body) => send(body, pinRegion: false);
}

/// 一區的時間表（毫秒）：第一頁、下一頁各要多久才回，null＝一直不回。[moreFails]：下一頁回的是平台的 503（那一區沒有
/// 答覆）。
typedef _RegionPlan = ({int? first, int? more, bool moreFails});

/// 照兩區的時間表走一遍的結果：下一頁的貼文或翻頁重試在第幾毫秒出現，以及送出的每一次讀取（第幾毫秒、哪一種、哪一區）。
typedef _Timeline = ({
  int? shown,
  int? retry,
  List<(int at, String what, String? region)> sent,
});

/// 讀或寫說明卡記錄會失敗的 store（#138 主審留下的殘餘測試）。
class _FailingIntroStore implements PracticeCircleIntroStore {
  _FailingIntroStore({this.readFails = false, this.writeFails = false});

  final bool readFails;
  final bool writeFails;
  int writes = 0;

  @override
  Future<int> seenVersion() async {
    if (readFails) throw StateError('read failed');
    return 0;
  }

  @override
  Future<void> markSeen(int version) async {
    writes++;
    if (writeFails) throw StateError('write failed');
  }
}

class _SeededSubscriptionNotifier extends SubscriptionNotifier {
  _SeededSubscriptionNotifier(SubscriptionState seed) {
    state = seed;
  }
}

class _UnusedPracticeSessionBox extends Fake implements Box<PracticeSession> {}

/// 練習場次只放在記憶體（驗「跟她還有沒聊完的一場」）。
class _MemoryPracticeSessionRepository extends PracticeSessionRepository {
  _MemoryPracticeSessionRepository(this._sessions)
      : super(_UnusedPracticeSessionBox());

  final List<PracticeSession> _sessions;

  @override
  List<PracticeSession> recentSessions() => _sessions;
}

/// 可以離開再進來的殼（同一個 ProviderScope），驗「生活圈開關的短期記憶」。
class _EnterLeaveHost extends StatefulWidget {
  const _EnterLeaveHost();

  @override
  State<_EnterLeaveHost> createState() => _EnterLeaveHostState();
}

class _EnterLeaveHostState extends State<_EnterLeaveHost> {
  bool _showing = true;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Row(
          children: [
            TextButton(
              key: const ValueKey('leave'),
              onPressed: () => setState(() => _showing = false),
              child: const Text('離開'),
            ),
            TextButton(
              key: const ValueKey('enter'),
              onPressed: () => setState(() => _showing = true),
              child: const Text('進入'),
            ),
          ],
        ),
        Expanded(
          child: _showing
              ? const PracticeCircleFeedScreen()
              : const SizedBox.shrink(),
        ),
      ],
    );
  }
}

Widget _app(
  _FakeServer server, {
  PracticeCircleIntroStore? intro,
  Widget home = const PracticeCircleFeedScreen(),
  Stream<String?>? owner,
  String? tier,
  List<PracticeSession>? sessions,
  PracticeCircleFeedSnapshotStore? snapshots,
  List<Override> overrides = const [],
}) {
  final router = GoRouter(
    routes: [
      GoRoute(path: '/', builder: (_, __) => home),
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
                  'extra:${extra is PracticeChatQuote ? '${extra.postKey}|${extra.body}' : extra}',
                ),
              ],
            ),
          );
        },
      ),
      GoRoute(
        path: '/paywall',
        builder: (_, state) => Scaffold(body: Text('paywall:${state.extra}')),
      ),
      GoRoute(
        path: '/practice-moments/thread',
        builder: (_, state) => Scaffold(
          appBar: AppBar(),
          body: Text('thread:${state.uri.queryParameters['key']}'),
        ),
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
        PracticeChatApiService(
          invoker: server.invoke,
          backupInvoker: server.invokeBackup,
        ),
      ),
      // 正式開啟失敗之後馬上送備援（不等那 1 秒）。
      practiceCircleBackupReadTimingProvider.overrideWithValue((
        slowAfter: kCircleBackupReadTiming.slowAfter,
        failurePause: Duration.zero,
      )),
      practiceCircleIntroStoreProvider.overrideWithValue(
        intro ??
            InMemoryPracticeCircleIntroStore(
              seenVersion: kPracticeCircleIntroFullVersion,
            ),
      ),
      if (tier != null)
        subscriptionProvider.overrideWith(
          (ref) => _SeededSubscriptionNotifier(
            SubscriptionState(tier: tier, monthlyLimit: 100, dailyLimit: 30),
          ),
        ),
      if (sessions != null)
        practiceSessionRepositoryProvider.overrideWithValue(
          _MemoryPracticeSessionRepository(sessions),
        ),
      // 首頁的手機快照（載入優化 PR-10b）：有給才換成記憶體版；沒給時照產品程式碼（測試裡沒開盒子，讀不到）。
      if (snapshots != null)
        practiceCircleFeedSnapshotStoreProvider.overrideWithValue(snapshots),
      ...overrides,
    ],
    child: MaterialApp.router(routerConfig: router),
  );
}

/// 知道是誰登入之後才打開動態（同 App 從圖鑑點進來；載入優化 PR-10b 的快照要先知道是誰才畫）。
class _OwnerReadyHost extends ConsumerWidget {
  const _OwnerReadyHost();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return ref.watch(practiceCollectionOwnerProvider).hasValue
        ? const PracticeCircleFeedScreen()
        : const SizedBox.shrink();
  }
}

/// 練習室資料關卡：狀態由測試改，改了就發出去（畫面聽 [practiceDataAccessProvider]，#242 主審第 1 輪開開關之前
/// 第 2 項）。
class _SwitchableDataGate implements PracticeDataGateHandle {
  _SwitchableDataGate(this._access);

  PracticeDataAccess _access;
  final _changes = StreamController<PracticeDataAccess>.broadcast();

  @override
  PracticeDataAccess get access => _access;

  set access(PracticeDataAccess next) {
    _access = next;
    _changes.add(next);
  }

  @override
  Stream<PracticeDataAccess> get changes => _changes.stream;

  @override
  String? currentUserId() => _access.ownerId;

  @override
  Future<void> retry() async {}

  @override
  Future<void> waitUntilSettled() async {}

  Future<void> close() => _changes.close();
}

/// 讓假 server 的回應（microtask）跑完並畫出來。列表底部的轉圈會讓 pumpAndSettle
/// 永遠等不到，所以用固定幾個 frame。
Future<void> _settle(WidgetTester tester, [int frames = 6]) async {
  for (var i = 0; i < frames; i++) {
    await tester.pump(const Duration(milliseconds: 16));
  }
}

const _disclosure = ValueKey('moments-ai-disclosure');

/// `Skeletonizer.zone` 建出來的是私有子類別，`find.byType` 找不到，用型別判斷。
final _skeletonizer = find.byWidgetPredicate((w) => w is Skeletonizer);

void main() {
  group('列表與私訊', () {
    testWidgets('預設是為你推薦：貼文、熱門話題、到底提示與 AI 揭露都在', (tester) async {
      final server = _FakeServer((_) => _ok(_page(
            [
              _post(body: '捷運上有人外放影片，全車廂被迫一起追劇'),
              _post(author: _herAuthor(), body: '剪到第三小時，該睡了'),
              _post(author: _cityAuthor(), body: '週末大稻埕有市集', topicTag: '在地'),
            ],
            trending: [
              {'topic': 'D01', 'label': '美食'},
              {'topic': 'D05', 'label': '通勤'},
            ],
          )));
      await tester.pumpWidget(_app(server));
      await _settle(tester);

      expect(server.circleCalls.single['tab'], 'for_you');
      expect(find.text('捷運上有人外放影片，全車廂被迫一起追劇'), findsOneWidget);
      expect(find.text('剪到第三小時，該睡了'), findsOneWidget);
      expect(find.text('週末大稻埕有市集'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.trendingKey), findsOneWidget);
      expect(find.text('#美食'), findsOneWidget);
      expect(find.text('#通勤'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.endKey), findsOneWidget);
      expect(find.text(PracticeCircleFeedScreen.endText), findsOneWidget);
      expect(find.byKey(_disclosure), findsOneWidget);
      // 她的名字旁有「已抽到」，路人沒有。
      expect(find.text('已抽到'), findsOneWidget);
    });

    testWidgets('私訊：只有在圖鑑裡、server 說可以的她有；按下去進練習聊天', (tester) async {
      final server = _FakeServer(
        (_) => _ok(_page([
          _post(key: 'g:$_her:2026-11-27:0', author: _herAuthor()),
          _post(
            key: 'g:practice_girl_002:2026-11-27:0',
            author: _herAuthor(id: 'practice_girl_002'),
          ),
          _post(
            key: 'g:practice_girl_003:2026-11-27:0',
            author: _herAuthor(id: 'practice_girl_003', canDm: false),
          ),
          _post(
            key: 'c:pb_002:2026-11-27:0',
            author: _passerbyAuthor(canDm: true),
          ),
        ])),
        collection: {_her, 'practice_girl_003', 'pb_002'},
      );
      await tester.pumpWidget(_app(server));
      await _settle(tester);

      expect(find.byKey(const ValueKey('circle-dm-g:$_her:2026-11-27:0')),
          findsOneWidget);
      expect(
        find.byKey(const ValueKey('circle-dm-g:practice_girl_002:2026-11-27:0')),
        findsNothing,
        reason: '不在圖鑑裡',
      );
      expect(
        find.byKey(const ValueKey('circle-dm-g:practice_girl_003:2026-11-27:0')),
        findsNothing,
        reason: 'server 說不行',
      );
      expect(find.byKey(const ValueKey('circle-dm-c:pb_002:2026-11-27:0')),
          findsNothing,
          reason: '路人永遠沒有私訊');

      await tester.tap(find.byKey(const ValueKey('circle-dm-g:$_her:2026-11-27:0')));
      await tester.pumpAndSettle();
      expect(find.text('chat:$_her'), findsOneWidget);
    });

    testWidgets('點貼文進串詳情；點名字或頭像進個人頁（鍵原樣帶過去）', (tester) async {
      const key = 'c:pb_002:2026-11-27:1';
      final server = _FakeServer((_) => _ok(_page([
            _post(key: key, body: '點我看留言'),
          ])));
      await tester.pumpWidget(_app(server));
      await _settle(tester);

      await tester.tap(find.text('點我看留言'));
      await tester.pumpAndSettle();
      expect(find.text('thread:$key'), findsOneWidget);

      await tester.pageBack();
      await tester.pumpAndSettle();
      await tester.tap(find.text('米米'));
      await tester.pumpAndSettle();
      expect(find.text('profile:pb_002'), findsOneWidget);

      await tester.pageBack();
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('circle-author-$key')));
      await tester.pumpAndSettle();
      expect(find.text('profile:pb_002'), findsOneWidget);
    });

    testWidgets('螢幕閱讀器：一則貼文一個元素，名字先念；點兩下進串詳情，自訂動作進個人頁',
        (tester) async {
      final handle = tester.ensureSemantics();
      const key = 'g:$_her:2026-11-27:0';
      final server = _FakeServer((_) => _ok(_page([
            _post(key: key, author: _herAuthor(), body: '剪到第三小時，該睡了'),
          ])));
      await tester.pumpWidget(_app(server));
      await _settle(tester);

      final node = tester.getSemantics(find.byKey(const ValueKey('circle-post-$key')));
      final data = node.getSemanticsData();
      expect(data.label.indexOf('她本人'), lessThan(data.label.indexOf('剪到第三小時')));
      expect(data.label, contains('已抽到'));
      expect(data.hasAction(SemanticsAction.tap), isTrue);
      final actions = [
        for (final id in data.customSemanticsActionIds ?? const <int>[])
          CustomSemanticsAction.getAction(id)!,
      ];
      expect(
        actions.where((a) => a.action == SemanticsAction.tap).single.hint,
        '看這則貼文的留言',
      );
      final profile = actions.where((a) => a.label != null).single;
      expect(profile.label, '看她本人的個人頁');
      expect(find.bySemanticsLabel('看她本人的個人頁'), findsNothing,
          reason: '頭像與名字不再各自是元素，不會念兩次');
      expect(find.bySemanticsLabel('看這則貼文的留言'), findsNothing,
          reason: '動作說明是提示，不是內容');

      // 私訊是自己的按鈕，而且真的點得到（不靠模擬點擊座標）。
      final dm = tester.getSemantics(find.byKey(const ValueKey('circle-dm-$key')));
      expect(dm.getSemanticsData().label, '私訊她');
      expect(dm.getSemanticsData().hasAction(SemanticsAction.tap), isTrue);

      // 水波紋畫在品牌背景上面那層 Material（不然會被漸層蓋住）。
      final material = find
          .ancestor(
            of: find.byKey(const ValueKey('circle-post-$key')),
            matching: find.byType(Material),
          )
          .first;
      expect(
        find.descendant(of: find.byType(BrandPageBackground), matching: material),
        findsOneWidget,
      );

      node.owner!.performAction(
        node.id,
        SemanticsAction.customAction,
        CustomSemanticsAction.getIdentifier(profile),
      );
      await tester.pumpAndSettle();
      expect(find.text('profile:$_her'), findsOneWidget);
      handle.dispose();
    });

    testWidgets('點私訊不會順便進串詳情', (tester) async {
      final server = _FakeServer((_) => _ok(_page([
            _post(key: 'g:$_her:2026-11-27:0', author: _herAuthor()),
          ])));
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      await tester.tap(find.byKey(const ValueKey('circle-dm-g:$_her:2026-11-27:0')));
      await tester.pumpAndSettle();
      expect(find.text('chat:$_her'), findsOneWidget);
      expect(find.textContaining('thread:'), findsNothing);
    });

    testWidgets('串預覽最多兩則，名字與內容都畫出來', (tester) async {
      Map<String, Object?> comment(String key, String body) => {
            'key': key,
            'n': 1,
            'parentN': null,
            'author': _passerbyAuthor(id: 'pb_003', displayName: '阿凱'),
            'body': body,
            'postedAt': DateTime.now().toUtc().toIso8601String(),
            'likes': 2,
            'likedByMe': false,
          };
      final server = _FakeServer((_) => _ok(_page([
            _post(preview: [
              comment('k#w0.1', '值得排，但四十分鐘我會先餓昏'),
              comment('k#w0.2', '下次帶椅子'),
              comment('k#w0.3', '第三則不該出現'),
            ]),
          ])));
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.textContaining('值得排，但四十分鐘我會先餓昏'), findsOneWidget);
      expect(find.textContaining('下次帶椅子'), findsOneWidget);
      expect(find.textContaining('第三則不該出現'), findsNothing);
    });
  });

  // 從她的貼文按 ✈︎ 帶著那則進聊天（生活圈規格 9.2 第 1 點，PR-9c）。
  group('私訊引用（PR-9c）', () {
    const herKey = 'g:$_her:2026-11-27:0';
    const herBody = '剪到第三小時，該睡了';
    final dm = find.byKey(const ValueKey('circle-dm-$herKey'));
    const sheet = ValueKey('practice-trial-used-up-sheet');

    _FakeServer herFeed({bool dmQuote = true, String key = herKey}) =>
        _FakeServer(
          (_) => _ok(_page(
            [_post(key: key, author: _herAuthor(), body: herBody)],
            dmQuote: dmQuote,
          )),
        );

    PracticeInvokeResponse trial(int remaining, int today) => _ok({
          'enforced': true,
          'remaining': remaining,
          'remainingToday': today,
          'nextResetAt': DateTime.now()
              .toUtc()
              .add(const Duration(hours: 6))
              .toIso8601String(),
        });

    PracticeSession openSessionWithHer() => PracticeSession(
          id: 'open-1',
          createdAt: DateTime(2026, 11, 27, 12),
          aiReplyCount: 1,
          profileId: _her,
          messages: const [
            PracticeMessage(role: 'user', text: '嗨'),
            PracticeMessage(role: 'ai', text: '嗯？'),
          ],
        );

    testWidgets('引用開著：✈︎ 帶著那則進聊天（網址帶鍵，貼文走 extra）', (tester) async {
      final server = herFeed()..trial = () => trial(4, 2);
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pumpAndSettle();
      expect(find.text('chat:$_her'), findsOneWidget);
      expect(find.text('quote:$herKey'), findsOneWidget);
      expect(find.text('extra:$herKey|$herBody'), findsOneWidget);
      expect(server.trialCalls, 1);
    });

    testWidgets('引用關著：照舊進聊天，不帶引用、不先查場次', (tester) async {
      final server = herFeed(dmQuote: false)..trial = () => trial(0, 0);
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pumpAndSettle();
      expect(find.text('chat:$_her'), findsOneWidget);
      expect(find.text('quote:null'), findsOneWidget);
      expect(find.text('extra:null'), findsOneWidget);
      expect(server.trialCalls, 0);
    });

    testWidgets('貼文鍵不是這位她的：照舊進聊天，不帶引用、不先查場次', (tester) async {
      const otherKey = 'g:practice_girl_002:2026-11-27:0';
      final server = herFeed(key: otherKey)..trial = () => trial(0, 0);
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(find.byKey(const ValueKey('circle-dm-$otherKey')));
      await tester.pumpAndSettle();
      expect(find.text('chat:$_her'), findsOneWidget);
      expect(find.text('quote:null'), findsOneWidget);
      expect(server.trialCalls, 0);
    });

    testWidgets('今天的試玩用完、跟她沒有能接回的那一場：跳說明、不進聊天', (tester) async {
      final server = herFeed()..trial = () => trial(3, 0);
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pumpAndSettle();
      expect(find.byKey(sheet), findsOneWidget);
      expect(
        find.text('今天的 3 場試玩用完了，每天早上 8 點恢復，升級就能現在繼續。'),
        findsOneWidget,
      );
      expect(find.textContaining('chat:'), findsNothing);
      // 動態頁沒有記著的場次，這次才查的說用完就擋，不再重查。
      expect(server.trialCalls, 1);

      await tester.tap(find.byKey(const ValueKey('practice-trial-used-up-ok')));
      await tester.pumpAndSettle();
      expect(find.byKey(sheet), findsNothing);
      expect(find.text(herBody), findsOneWidget);
      expect(find.textContaining('chat:'), findsNothing);
    });

    testWidgets('場次不是整數（今天剩 0.5）：當作查不到，照常進聊天（#173 主審第 2 輪）',
        (tester) async {
      final server = herFeed()
        ..trial = () => _ok({
              'enforced': true,
              'remaining': 3,
              'remainingToday': 0.5,
              'nextResetAt': DateTime.now()
                  .toUtc()
                  .add(const Duration(hours: 6))
                  .toIso8601String(),
            });
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pumpAndSettle();
      expect(find.byKey(sheet), findsNothing);
      expect(find.text('quote:$herKey'), findsOneWidget);
      expect(server.trialCalls, 1);
    });

    testWidgets('免費試玩用完：查看方案進付費頁（總數的入口）', (tester) async {
      final server = herFeed()..trial = () => trial(0, 0);
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pumpAndSettle();
      expect(
        find.text('免費試玩用完了，升級後她會記得你，每天中午還有新的她。'),
        findsOneWidget,
      );
      await tester
          .tap(find.byKey(const ValueKey('practice-trial-used-up-plans')));
      await tester.pumpAndSettle();
      expect(find.text('paywall:PaywallEntry.practiceTrialTotalUsed'),
          findsOneWidget);
    });

    testWidgets('跟她還有沒聊完的一場：接回那場不算新的一場，不查場次直接進聊天', (tester) async {
      final server = herFeed()..trial = () => trial(0, 0);
      await tester.pumpWidget(_app(
        server,
        tier: SubscriptionTierHelper.free,
        sessions: [openSessionWithHer()],
      ));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pumpAndSettle();
      expect(find.text('quote:$herKey'), findsOneWidget);
      expect(find.byKey(sheet), findsNothing);
      expect(server.trialCalls, 0);
    });

    testWidgets('跟她的那場已經結束或還沒送出過：照樣先查場次', (tester) async {
      final server = herFeed()..trial = () => trial(0, 0);
      await tester.pumpWidget(_app(
        server,
        tier: SubscriptionTierHelper.free,
        sessions: [
          openSessionWithHer().copyWith(debriefSummary: '整體不錯'),
          PracticeSession(
            id: 'empty-1',
            createdAt: DateTime(2026, 11, 27, 13),
            profileId: _her,
          ),
          PracticeSession(
            id: 'other-1',
            createdAt: DateTime(2026, 11, 27, 14),
            profileId: 'practice_girl_002',
            aiReplyCount: 1,
            messages: const [PracticeMessage(role: 'user', text: '嗨')],
          ),
        ],
      ));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pumpAndSettle();
      expect(find.byKey(sheet), findsOneWidget);
      expect(find.textContaining('chat:'), findsNothing);
    });

    testWidgets('付費用戶：不查場次，直接進聊天', (tester) async {
      final server = herFeed()..trial = () => trial(0, 0);
      await tester.pumpWidget(
        _app(server, tier: SubscriptionTierHelper.starter),
      );
      await _settle(tester);

      await tester.tap(dm);
      await tester.pumpAndSettle();
      expect(find.text('quote:$herKey'), findsOneWidget);
      expect(server.trialCalls, 0);
    });

    testWidgets('查場次時連點兩下：只進一次', (tester) async {
      final gate = Completer<PracticeInvokeResponse>();
      final server = herFeed()..trial = () => gate.future;
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pump();
      await tester.tap(dm);
      await tester.pump();
      gate.complete(trial(4, 2));
      await tester.pumpAndSettle();

      expect(find.text('chat:$_her', skipOffstage: false), findsOneWidget);
      expect(server.trialCalls, 1);
    });

    testWidgets('查場次的時候點了別的地方：不替他跳進聊天', (tester) async {
      final gate = Completer<PracticeInvokeResponse>();
      final server = herFeed()..trial = () => gate.future;
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pump();
      await tester.tap(find.text(herBody));
      await tester.pumpAndSettle();
      expect(find.text('thread:$herKey'), findsOneWidget);

      gate.complete(trial(4, 2));
      await tester.pumpAndSettle();
      expect(find.textContaining('chat:', skipOffstage: false), findsNothing);
      expect(find.text('thread:$herKey'), findsOneWidget);
    });

    testWidgets('查場次慢一點才回來（2 秒內）、用完了：照樣擋下', (tester) async {
      final gate = Completer<PracticeInvokeResponse>();
      final server = herFeed()..trial = () => gate.future;
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pump(const Duration(milliseconds: 500));
      gate.complete(trial(0, 0));
      await tester.pumpAndSettle();
      expect(find.byKey(sheet), findsOneWidget);
      expect(find.textContaining('chat:', skipOffstage: false), findsNothing);
    });

    testWidgets('查場次超過 2 秒：照舊進聊天（帶著引用，伺服器才是真的擋）', (tester) async {
      final server = herFeed()
        ..trial = () => Completer<PracticeInvokeResponse>().future;
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pump(const Duration(seconds: 3));
      await tester.pumpAndSettle();
      expect(find.text('quote:$herKey'), findsOneWidget);
    });

    // 「試玩用完」只看欄位齊全、還沒過恢復時間的結果（#173 主審第 1 輪 P2）。
    testWidgets('場次查詢少了今天剩幾場：當作查不到，照舊進聊天（不補成 0 擋人）', (tester) async {
      final server = herFeed()
        ..trial = () => _ok({
              'enforced': true,
              'remaining': 3,
              'nextResetAt': DateTime.now()
                  .toUtc()
                  .add(const Duration(hours: 6))
                  .toIso8601String(),
            });
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pumpAndSettle();
      expect(find.byKey(sheet), findsNothing);
      expect(find.text('quote:$herKey'), findsOneWidget);
    });

    testWidgets('早上 8 點前查的「今天用完」8 點後才回來：已經恢復了，照舊進聊天', (tester) async {
      final server = herFeed()
        ..trial = () => _ok({
              'enforced': true,
              'remaining': 3,
              'remainingToday': 0,
              'nextResetAt': DateTime.now()
                  .toUtc()
                  .subtract(const Duration(minutes: 1))
                  .toIso8601String(),
            });
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pumpAndSettle();
      expect(find.byKey(sheet), findsNothing);
      expect(find.text('quote:$herKey'), findsOneWidget);
    });

    // 最新收到的讀取說關了就是關了（#173 主審第 1 輪 P2）。
    testWidgets('第一頁說引用開著、翻到的下一頁說關了：第二頁貼文的 ✈︎ 照舊進聊天，不帶引用、不先查場次',
        (tester) async {
      const laterKey = 'g:$_her:2026-11-26:0';
      final server = _FakeServer((body) => body['cursor'] == null
          ? _ok(_page(
              [_post(key: herKey, author: _herAuthor(), body: herBody)],
              dmQuote: true,
              nextCursor: 'c1',
            ))
          : _ok(_page(
              [_post(key: laterKey, author: _herAuthor(), body: '第二頁的她')],
              dmQuote: false,
            )))
        ..trial = () => trial(0, 0);
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester, 10);
      expect(server.circleCalls.map((c) => c['cursor']), [null, 'c1']);

      await tester.tap(find.byKey(const ValueKey('circle-dm-$laterKey')));
      await tester.pumpAndSettle();
      expect(find.text('chat:$_her'), findsOneWidget);
      expect(find.text('quote:null'), findsOneWidget);
      expect(find.text('extra:null'), findsOneWidget);
      expect(server.trialCalls, 0);
    });

    testWidgets('按 ✈︎ 查場次的時候收到私訊引用關了：照舊進聊天，不跳說明、不帶引用', (tester) async {
      final gate = Completer<PracticeInvokeResponse>();
      final server = herFeed()..trial = () => gate.future;
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pump();
      // 這時候別的讀取（例如另一個分頁或串詳情）回來說關了。
      final container = ProviderScope.containerOf(
        tester.element(find.byType(PracticeCircleFeedScreen)),
      );
      final activity =
          container.read(practiceCircleActivityUnreadProvider.notifier);
      activity.observe(
        owner: 'user-1',
        unread: null,
        replies: null,
        dmQuote: false,
        ticket: activity.beginRead(),
      );
      gate.complete(trial(0, 0));
      await tester.pumpAndSettle();

      expect(find.byKey(sheet), findsNothing);
      expect(find.text('chat:$_her'), findsOneWidget);
      expect(find.text('quote:null'), findsOneWidget);
      expect(find.text('extra:null'), findsOneWidget);
    });

    testWidgets('總數用完不會恢復：過了 8 點照樣擋', (tester) async {
      final server = herFeed()
        ..trial = () => _ok({
              'enforced': true,
              'remaining': 0,
              'remainingToday': 0,
              'nextResetAt': DateTime.now()
                  .toUtc()
                  .subtract(const Duration(minutes: 1))
                  .toIso8601String(),
            });
      await tester.pumpWidget(_app(server, tier: SubscriptionTierHelper.free));
      await _settle(tester);

      await tester.tap(dm);
      await tester.pumpAndSettle();
      expect(
        find.text('免費試玩用完了，升級後她會記得你，每天中午還有新的她。'),
        findsOneWidget,
      );
      expect(find.textContaining('chat:'), findsNothing);
    });

    // ── 換帳號（#243）：按 ✈︎ 時畫面上的動態是 user-1 讀的 ──

    for (final (remaining, today) in [(4, 2), (0, 0)]) {
      testWidgets(
          '等場次的期間換了帳號（查到還剩 $remaining 場、今天 $today 場）：查完不進聊天、不跳說明，不把上一個帳號的那則帶給新帳號（#243）',
          (tester) async {
        final owner = StreamController<String?>()..add('user-1');
        addTearDown(owner.close);
        final gate = Completer<PracticeInvokeResponse>();
        final server = herFeed()..trial = () => gate.future;
        await tester.pumpWidget(_app(
          server,
          owner: owner.stream,
          tier: SubscriptionTierHelper.free,
        ));
        await _settle(tester);

        await tester.tap(dm);
        await tester.pump();
        expect(server.trialCalls, 1);
        // 等的期間換成 user-2、畫面重畫成他讀的動態（私訊引用照樣開著）。
        owner.add('user-2');
        await _settle(tester);
        expect(find.text(herBody), findsOneWidget);

        gate.complete(trial(remaining, today));
        await tester.pumpAndSettle();
        expect(find.textContaining('chat:', skipOffstage: false), findsNothing);
        expect(find.byKey(sheet), findsNothing);
        expect(find.text(herBody), findsOneWidget, reason: '留在 user-2 讀的動態');
      });
    }

    for (final dmQuote in [true, false]) {
      testWidgets(
          '✈︎ 按下去之後、畫面重畫之前換了帳號（私訊引用${dmQuote ? '開' : '關'}著）：不查場次、不進聊天；重畫之後新帳號照常進去（#243）',
          (tester) async {
        final owner = StreamController<String?>()..add('user-1');
        addTearDown(owner.close);
        final server = herFeed(dmQuote: dmQuote)..trial = () => trial(4, 2);
        await tester.pumpWidget(_app(
          server,
          owner: owner.stream,
          tier: SubscriptionTierHelper.free,
        ));
        await _settle(tester);

        final gesture = await tester.startGesture(tester.getCenter(dm));
        owner.add('user-2');
        // 只把換帳號的事件送進去、不畫 frame：放開時按到的還是 user-1 那一份上的 ✈︎（同 #242 的測試）。
        await tester.idle();
        await gesture.up();
        await tester.pumpAndSettle();
        expect(find.textContaining('chat:', skipOffstage: false), findsNothing);
        expect(find.byKey(sheet), findsNothing);
        expect(server.trialCalls, 0);

        // 對照：重畫之後畫面上是 user-2 讀的動態，他按的照常進去（引用開著就帶著那則）。
        await tester.tap(dm);
        await tester.pumpAndSettle();
        expect(find.text('chat:$_her'), findsOneWidget);
        expect(
          find.text(dmQuote ? 'quote:$herKey' : 'quote:null'),
          findsOneWidget,
        );
        expect(server.trialCalls, dmQuote ? 1 : 0);
      });
    }
  });

  group('頭像', () {
    testWidgets('路人讀打包的圖；形狀不對或檔案不在就退回字加漸層；城市帳號是字；她有環',
        (tester) async {
      final server = _FakeServer((_) => _ok(_page([
            _post(author: _passerbyAuthor()),
            _post(
              author: _passerbyAuthor(
                id: 'pb_050',
                displayName: '小安',
                assetId: '../pb_050',
              ),
            ),
            _post(
              author: _passerbyAuthor(
                id: 'pb_999',
                displayName: '阿九',
                assetId: 'pb_999',
              ),
            ),
            _post(author: _cityAuthor()),
            _post(author: _herAuthor()),
          ])));
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      // 讀檔是真的 I/O：讓讀不到的那張走到 errorBuilder。
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 300)),
      );
      await _settle(tester);

      expect(find.byKey(const ValueKey('circle-avatar-image-pb_002')),
          findsOneWidget);
      expect(find.byKey(const ValueKey('circle-avatar-glyph-pb_002')),
          findsNothing,
          reason: '圖在，不該退回字');
      expect(find.byKey(const ValueKey('circle-avatar-image-pb_050')),
          findsNothing,
          reason: '形狀不對的 assetId 不拿去組路徑');
      expect(find.byKey(const ValueKey('circle-avatar-glyph-pb_050')),
          findsOneWidget);
      expect(find.byKey(const ValueKey('circle-avatar-glyph-pb_999')),
          findsOneWidget,
          reason: '檔案不在：errorBuilder 退回字加漸層');
      expect(find.byKey(const ValueKey('circle-avatar-glyph-city_taipei')),
          findsOneWidget);
      expect(find.byKey(const ValueKey('circle-avatar-her-$_her')),
          findsOneWidget);
      expect(find.byType(PracticeGirlPhoto), findsOneWidget);
    });
  });

  group('分頁與話題', () {
    testWidgets('切到追蹤中打 following；切回為你推薦沿用已經載到的，不重打', (tester) async {
      final server = _FakeServer((body) => _ok(_page([
            _post(
              author: _herAuthor(),
              body: body['tab'] == 'following' ? '追蹤中的貼文' : '為你推薦的貼文',
            ),
          ])));
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.text('為你推薦的貼文'), findsOneWidget);

      await tester.tap(find.text('追蹤中'));
      await _settle(tester);
      expect(server.circleCalls.last['tab'], 'following');
      expect(find.text('追蹤中的貼文'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.trendingKey), findsNothing);

      await tester.tap(find.text('為你推薦'));
      await _settle(tester);
      expect(find.text('為你推薦的貼文'), findsOneWidget);
      expect(server.circleCalls, hasLength(2));
    });

    testWidgets('點話題只看那個話題；再點一次回到全部（不重打）', (tester) async {
      // 跟 server 一樣：篩了話題的那一頁，熱門只剩那個話題。
      final server = _FakeServer((body) => _ok(_page(
            [
              _post(body: body['topic'] == 'D05' ? '只有通勤' : '全部的貼文'),
            ],
            trending: body['topic'] == 'D05'
                ? [
                    {'topic': 'D05', 'label': '通勤'},
                  ]
                : [
                    {'topic': 'D01', 'label': '美食'},
                    {'topic': 'D05', 'label': '通勤'},
                  ],
          )));
      await tester.pumpWidget(_app(server));
      await _settle(tester);

      await tester.tap(find.byKey(const ValueKey('circle-topic-D05')));
      await _settle(tester);
      expect(server.circleCalls.last['topic'], 'D05');
      expect(find.text('只有通勤'), findsOneWidget);
      // 熱門列照舊是不篩話題那一頁的熱門：別的話題也還點得到，也點得回全部。
      expect(find.byKey(const ValueKey('circle-topic-D05')), findsOneWidget);
      expect(find.byKey(const ValueKey('circle-topic-D01')), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('circle-topic-D05')));
      await _settle(tester);
      expect(find.text('全部的貼文'), findsOneWidget);
      expect(server.circleCalls, hasLength(2));
    });

    testWidgets('篩選中的話題掉出熱門（例如換帳號後重抓）：chip 照樣在、照樣點得回全部',
        (tester) async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      var trending = <Object?>[
        {'topic': 'D01', 'label': '美食'},
        {'topic': 'D05', 'label': '通勤'},
      ];
      final server = _FakeServer((body) => _ok(_page(
            [_post(body: body['topic'] == 'D05' ? '只有通勤' : '全部的貼文')],
            trending: body['topic'] == 'D05'
                ? [
                    {'topic': 'D05', 'label': '通勤'},
                  ]
                : trending,
          )));
      await tester.pumpWidget(_app(server, owner: owner.stream));
      owner.add('user-1');
      await _settle(tester);
      await tester.tap(find.byKey(const ValueKey('circle-topic-D05')));
      await _settle(tester);
      expect(find.text('只有通勤'), findsOneWidget);

      trending = [
        {'topic': 'D01', 'label': '美食'},
      ];
      owner.add('user-2');
      await _settle(tester);
      expect(find.byKey(const ValueKey('circle-topic-D05')), findsOneWidget);
      expect(find.text('#通勤'), findsOneWidget, reason: '標籤照舊，不會變成代碼');

      await tester.tap(find.byKey(const ValueKey('circle-topic-D05')));
      await _settle(tester);
      expect(find.text('全部的貼文'), findsOneWidget);
      expect(find.byKey(const ValueKey('circle-topic-D05')), findsNothing);
    });
  });

  group('載入更多', () {
    testWidgets('捲到底自動載下一頁，接在後面；最後顯示到底提示', (tester) async {
      final server = _FakeServer((body) => body['cursor'] == null
          ? _ok(_page([_post(body: '第一頁')], nextCursor: 'c1'))
          : _ok(_page([_post(body: '第二頁')])));
      await tester.pumpWidget(_app(server));
      await _settle(tester, 10);

      expect(server.circleCalls.map((c) => c['cursor']), [null, 'c1']);
      expect(find.text('第一頁'), findsOneWidget);
      expect(find.text('第二頁'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.endKey), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.loadMoreKey), findsNothing);
    });

    testWidgets('載入更多失敗：留著已經載到的，點一下重試', (tester) async {
      var failed = false;
      final server = _FakeServer((body) {
        if (body['cursor'] == null) {
          return _ok(_page([_post(body: '第一頁')], nextCursor: 'c1'));
        }
        if (!failed) {
          failed = true;
          return const PracticeInvokeResponse(status: 500, data: {});
        }
        return _ok(_page([_post(body: '第二頁')]));
      });
      await tester.pumpWidget(_app(server));
      await _settle(tester, 10);

      expect(find.text('第一頁'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.loadMoreRetryKey),
          findsOneWidget);
      expect(server.circleCalls, hasLength(2), reason: '失敗後不自動重打');

      await tester.tap(find.byKey(PracticeCircleFeedScreen.loadMoreRetryKey));
      await _settle(tester, 10);
      expect(find.text('第二頁'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.endKey), findsOneWidget);
    });

    testWidgets('第一頁全被過濾掉但還有下一頁：不說沒有動態，自動往下讀', (tester) async {
      final server = _FakeServer((body) => body['cursor'] == null
          ? _ok(_page(const [], nextCursor: 'c1'))
          : _ok(_page([_post(body: '第二頁才有的貼文')])));
      await tester.pumpWidget(_app(server));
      await _settle(tester, 10);
      expect(server.circleCalls.map((c) => c['cursor']), [null, 'c1']);
      expect(find.text('第二頁才有的貼文'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.emptyKey), findsNothing);
    });

    testWidgets('載入更多時 server 把生活圈關了：畫面退回舊的動態畫面', (tester) async {
      final server = _FakeServer((body) => body['cursor'] == null
          ? _ok(_page([_post(body: '第一頁')], nextCursor: 'c1'))
          : _invalidMode);
      await tester.pumpWidget(_app(server));
      await _settle(tester, 10);
      expect(find.byType(PracticeMomentsScreen), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.tabsKey), findsNothing);
    });

    // 主審的時間表：雪梨的正式第一頁要 10 秒、下一頁一直不回；預設區域都是 2 秒。
    for (final MapEntry(key: name, value: first) in <String, List<Object?>>{
      '沒有貼文、還有下一頁': const [],
      '只有一則、不滿一屏': [_post(body: '第一頁的貼文')],
    }.entries) {
      testWidgets('雪梨卡住、備援先讀到第一頁（$name）：自動往下翻不跟著卡在雪梨（#262 主審第 1 輪 P2）',
          (tester) async {
        final functions = _RegionalFunctions((body, region) async {
          final next = body['cursor'] != null;
          if (next && region == _sydney) return Completer<Object?>().future;
          await Future<void>.delayed(
            Duration(seconds: region == _sydney ? 10 : 2),
          );
          return next
              ? _page([_post(body: '往下翻到的貼文')])
              : _page(first, nextCursor: 'c1', readVersion: 2);
        });
        await tester.pumpWidget(_app(_regionalServer(functions)));
        await _settle(tester);
        await tester.pump(const Duration(seconds: 4));
        await tester.pump(const Duration(seconds: 2));
        await _settle(tester);
        expect(functions.sent, [
          ('practice_circle_feed', null, _sydney),
          ('practice_circle_feed_read', null, null),
          ('practice_circle_feed', 'c1', null),
        ]);

        await tester.pump(const Duration(seconds: 2));
        await _settle(tester);
        expect(find.text('往下翻到的貼文'), findsOneWidget, reason: '第 8 秒');

        // 正式開啟第 10 秒晚到、翻頁的 16 秒也過了：畫面照舊，不多送。
        await tester.pump(const Duration(seconds: 16));
        await _settle(tester);
        expect(find.text('往下翻到的貼文'), findsOneWidget);
        expect(find.text('第一頁的貼文'), findsNWidgets(first.length));
        expect(
          find.byKey(PracticeCircleFeedScreen.loadMoreRetryKey),
          findsNothing,
        );
        expect(functions.sent, hasLength(3));
      });
    }

    /// 打開動態（第一頁是空的、還有下一頁，所以馬上自動往下翻），一步 [step] 毫秒走到下一頁或翻頁重試出現。
    Future<_Timeline> play(
      WidgetTester tester, {
      required _RegionPlan sydney,
      required _RegionPlan fallback,
      int step = 100,
    }) async {
      var now = 0;
      final sent = <(int, String, String?)>[];
      final functions = _RegionalFunctions((body, region) async {
        final next = body['cursor'] != null;
        final pure = body['mode'] == 'practice_circle_feed_read';
        sent.add((
          now,
          '${pure ? '純讀' : '正式'}${next ? '下一頁' : '第一頁'}',
          region,
        ));
        final plan = region == _sydney ? sydney : fallback;
        final wait = next ? plan.more : plan.first;
        if (wait == null) return Completer<Object?>().future;
        await Future<void>.delayed(Duration(milliseconds: wait));
        if (!next) return _page(const [], nextCursor: 'c1', readVersion: 2);
        if (plan.moreFails) {
          throw const FunctionException(status: 503, details: '');
        }
        return _page([_post(body: '往下翻到的貼文')], readVersion: 2);
      });
      await tester.pumpWidget(_app(
        _regionalServer(functions),
        overrides: [
          practiceCircleBackupReadTimingProvider
              .overrideWithValue(kCircleBackupReadTiming),
        ],
      ));
      await _settle(tester);
      int? shown;
      int? retry;
      while (shown == null && retry == null && now < 40000) {
        now += step;
        await tester.pump(Duration(milliseconds: step));
        await tester.pump();
        if (find.text('往下翻到的貼文').evaluate().isNotEmpty) shown = now;
        if (find
            .byKey(PracticeCircleFeedScreen.loadMoreRetryKey)
            .evaluate()
            .isNotEmpty) {
          retry = now;
        }
      }
      // 還在路上的都等到逾時：不多送，也不改結果。
      final count = sent.length;
      await tester.pump(kPracticeCircleFeedRequestTimeout);
      await _settle(tester);
      expect(sent, hasLength(count));
      expect(find.text('往下翻到的貼文'), findsNWidgets(shown == null ? 0 : 1));
      expect(
        find.byKey(PracticeCircleFeedScreen.loadMoreRetryKey),
        findsNWidgets(retry == null ? 0 : 1),
      );
      return (shown: shown, retry: retry, sent: sent);
    }

    // 下一頁送去哪一區都可能剛好不行：另外純讀一次，走另一條路。時間表是歷次主審的，加上最平常的兩種。
    const slowFirst = [
      (0, '正式第一頁', _sydney),
      (4000, '純讀第一頁', null),
      (6000, '正式下一頁', null),
    ];
    for (final (name, sydney, fallback, expected) in <(
      String,
      _RegionPlan,
      _RegionPlan,
      _Timeline
    )>[
      (
        '雪梨只是慢、預設區域的下一頁失敗（#262 主審第 2 輪 P2-2）：第 7.7 秒看到',
        (first: 7000, more: 500, moreFails: false),
        (first: 2000, more: 200, moreFails: true),
        (
          shown: 7700,
          retry: null,
          sent: [...slowFirst, (7200, '純讀下一頁', _sydney)],
        ),
      ),
      (
        '雪梨第一頁慢、下一頁卡住（#265 主審第 1 輪 P2-1）：第 8 秒看到',
        (first: 7000, more: null, moreFails: false),
        (first: 2000, more: 2000, moreFails: false),
        (shown: 8000, retry: null, sent: slowFirst),
      ),
      (
        '第一頁正常，雪梨的下一頁卡住：第 8 秒看到，不用等滿 16 秒再自己按重試',
        (first: 2000, more: null, moreFails: false),
        (first: 2000, more: 2000, moreFails: false),
        (
          shown: 8000,
          retry: null,
          sent: [
            (0, '正式第一頁', _sydney),
            (2000, '正式下一頁', _sydney),
            (6000, '純讀下一頁', null),
          ],
        ),
      ),
      (
        '第一頁正常，雪梨的下一頁失敗：停 1 秒再讀，第 3.7 秒看到',
        (first: 2000, more: 200, moreFails: true),
        (first: 2000, more: 500, moreFails: false),
        (
          shown: 3700,
          retry: null,
          sent: [
            (0, '正式第一頁', _sydney),
            (2000, '正式下一頁', _sydney),
            (3200, '純讀下一頁', null),
          ],
        ),
      ),
      (
        '雪梨整個卡住、預設區域的下一頁失敗：失敗後第 5 秒出現重試，不等滿 16 秒',
        (first: null, more: null, moreFails: false),
        (first: 2000, more: 200, moreFails: true),
        (
          shown: null,
          retry: 11200,
          sent: [...slowFirst, (7200, '純讀下一頁', _sydney)],
        ),
      ),
    ]) {
      testWidgets('下一頁太慢或失敗，另外純讀一次：$name', (tester) async {
        final timeline =
            await play(tester, sydney: sydney, fallback: fallback);
        expect(timeline.sent, expected.sent);
        expect(timeline.shown, expected.shown);
        expect(timeline.retry, expected.retry);
      });
    }

    // 兩區的下一頁各是快、慢、卡住、失敗，第一頁是雪梨先回、雪梨慢、雪梨卡住（#265 主審第 1 輪建議 4）。
    for (final (name, first) in const [
      ('雪梨先回', 1000),
      ('雪梨慢，備援先讀到', 7000),
      ('雪梨卡住，備援先讀到', null),
    ]) {
      testWidgets('兩區快慢與失敗的交叉（第一頁$name）：不比只送正式的那一次晚看到；正式的只送一次；都不行時失敗後 5 秒內出現重試',
          (tester) async {
        const mores = <(int?, bool)>[
          (500, false),
          (5000, false),
          (null, false),
          (500, true),
          (5000, true),
        ];
        var rescued = 0;
        for (final (sydneyMore, sydneyFails) in mores) {
          for (final (fallbackMore, fallbackFails) in mores) {
            final sydney =
                (first: first, more: sydneyMore, moreFails: sydneyFails);
            final fallback =
                (first: 2000, more: fallbackMore, moreFails: fallbackFails);
            final reason = '雪梨 $sydney、預設區域 $fallback';
            final timeline = await play(
              tester,
              sydney: sydney,
              fallback: fallback,
              step: 500,
            );

            /// 那一次讀取第幾毫秒回來、讀到了沒有；一直不回是 null。
            ({int at, bool ok})? answer(String what) {
              final sent = timeline.sent.where((sent) => sent.$2 == what);
              expect(sent.length, lessThanOrEqualTo(1), reason: reason);
              if (sent.isEmpty) return null;
              final (at, _, region) = sent.single;
              final plan = region == _sydney ? sydney : fallback;
              final more = plan.more;
              return more == null
                  ? null
                  : (at: at + more, ok: !plan.moreFails);
            }

            final sentAt = timeline.sent
                .singleWhere((sent) => sent.$2 == '正式下一頁')
                .$1;
            final formal = answer('正式下一頁');
            final backup = answer('純讀下一頁');
            final answers = [
              for (final read in [formal, backup])
                if (read != null && read.ok) read.at,
            ]..sort();
            final failed = formal != null && !formal.ok ? formal.at : null;
            // 正式的失敗了：最多再等 5 秒。一直沒回：最多等 16 秒。
            final deadline = failed == null
                ? sentAt + kPracticeCircleFeedRequestTimeout.inMilliseconds
                : failed + kCircleLoadMoreFailureWait.inMilliseconds;
            if (answers.isNotEmpty && answers.first <= deadline) {
              expect(timeline.shown, answers.first, reason: reason);
              if (formal == null || !formal.ok) rescued++;
            } else {
              expect(timeline.retry, isNotNull, reason: reason);
              expect(timeline.retry, lessThanOrEqualTo(deadline),
                  reason: reason);
            }
            await tester.pumpWidget(const SizedBox());
          }
        }
        expect(rescued, greaterThan(0), reason: '真的有靠備援讀到的');
      });
    }

    // 又讀了一次第一頁、上一次的還卡在路上：新的下一頁送去的那一區剛好不行，也會走另一條路讀到，不用按重試（#262 主審第 2 輪
    // P2-1 與建議 4）。
    for (final (name, regions) in const [
      ('換帳號', [_sydney, null, _sydney, null, _sydney]),
      ('重整', [_sydney, null, _sydney, null, _sydney]),
      ('重試還沒回來又重整', [_sydney, _sydney, _sydney, null, _sydney]),
      ('滿 16 秒連不上之後重試', [_sydney, null, null, null, null]),
    ]) {
      testWidgets('$name：上一次的第一頁還卡著，新的下一頁第一次送就失敗，也會自己讀到', (tester) async {
        var opens = 0;
        final expired = name == '重試還沒回來又重整';
        final offline = name == '滿 16 秒連不上之後重試';
        final functions = _RegionalFunctions((body, region) async {
          final pure = body['mode'] == 'practice_circle_feed_read';
          if (body['cursor'] != null) {
            expect(body['cursor'], '新的');
            if (!pure) throw const FunctionException(status: 503, details: '');
            return _page([_post(body: '往下翻到的貼文')], readVersion: 2);
          }
          if (pure) {
            if (offline) {
              throw const FunctionException(status: 503, details: '');
            }
            return _page([_post(body: '上一次的第一頁')], readVersion: 2);
          }
          opens++;
          if (expired && opens == 1) {
            throw const FunctionException(status: 401, details: '');
          }
          if (opens == (expired ? 2 : 1)) return Completer<Object?>().future;
          return _page([_post(body: '新的第一頁')], nextCursor: '新的');
        });
        final owner = StreamController<String?>()..add('user-1');
        addTearDown(owner.close);
        await tester.pumpWidget(
          _app(_regionalServer(functions), owner: owner.stream),
        );
        await _settle(tester);
        if (offline) {
          await tester.pump(kPracticeCircleFeedRequestTimeout);
        } else if (!expired) {
          await tester.pump(const Duration(seconds: 5));
          await _settle(tester);
          expect(find.text('上一次的第一頁'), findsOneWidget);
        }
        if (expired || offline) {
          await tester.tap(find.byKey(PracticeCircleFeedScreen.retryKey));
          await _settle(tester);
        }
        if (name == '換帳號') {
          owner.add('user-b');
        } else if (!offline) {
          final container = ProviderScope.containerOf(
            tester.element(find.byType(PracticeCircleFeedScreen)),
          );
          unawaited(container
              .read(practiceCircleFeedProvider(kCircleHomeFeedQuery).notifier)
              .refresh());
        }
        await _settle(tester);

        expect(find.text('新的第一頁'), findsOneWidget);
        expect(find.text('往下翻到的貼文'), findsOneWidget);
        expect(find.byKey(PracticeCircleFeedScreen.loadMoreRetryKey),
            findsNothing);
        expect([for (final (_, _, region) in functions.sent) region], regions);
        await tester.pump(kPracticeCircleFeedRequestTimeout);
        expect(functions.sent, hasLength(regions.length), reason: '不多送');
      });
    }
  });

  group('換帳號（#138 主審第 1 輪 P1）', () {
    testWidgets('換成 B、B 的 feed 與圖鑑都還沒回來：A 的貼文與私訊按鈕馬上不見', (tester) async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final bFeed = Completer<PracticeInvokeResponse>();
      final bCollection = Completer<PracticeInvokeResponse>();
      var feedCalls = 0;
      var collectionCalls = 0;
      final server = _FakeServer((_) {
        feedCalls++;
        return feedCalls == 1
            ? _ok(_page([
                _post(
                  key: 'g:$_her:2026-11-27:0',
                  author: _herAuthor(),
                  body: 'A 看到的她的貼文',
                ),
              ]))
            : bFeed.future;
      });
      final collectionInvoke = server.invoke;
      final app = ProviderScope(
        overrides: [
          practiceCollectionOwnerProvider.overrideWith((ref) => owner.stream),
          practiceChatApiServiceProvider.overrideWithValue(
            PracticeChatApiService(
              invoker: (fn, {required body}) {
                if (body['mode'] == 'practice_collection') {
                  collectionCalls++;
                  if (collectionCalls > 1) return bCollection.future;
                }
                return collectionInvoke(fn, body: body);
              },
            ),
          ),
          practiceCircleIntroStoreProvider.overrideWithValue(
            InMemoryPracticeCircleIntroStore(
              seenVersion: kPracticeCircleIntroFullVersion,
            ),
          ),
        ],
        child: MaterialApp.router(
          routerConfig: GoRouter(routes: [
            GoRoute(
              path: '/',
              builder: (_, __) => const PracticeCircleFeedScreen(),
            ),
          ]),
        ),
      );
      await tester.pumpWidget(app);
      owner.add('user-a');
      await _settle(tester);
      expect(find.text('A 看到的她的貼文'), findsOneWidget);
      expect(find.byKey(const ValueKey('circle-dm-g:$_her:2026-11-27:0')),
          findsOneWidget);

      owner.add('user-b');
      // 第一個 pump 把換帳號的事件送進去（排下一個 frame），第二個畫出換帳號後的第一個
      // frame：那一個 frame 就不能有 A 的貼文（#138 主審留下的殘餘測試）。
      await tester.pump();
      await tester.pump();
      expect(find.text('A 看到的她的貼文'), findsNothing,
          reason: 'B 的請求還沒回來，A 的貼文不能留在畫面上');
      expect(find.byKey(const ValueKey('circle-dm-g:$_her:2026-11-27:0')),
          findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsOneWidget);

      bFeed.complete(_ok(_page([
        _post(
          key: 'g:$_her:2026-11-28:0',
          author: _herAuthor(),
          body: 'B 看到的她的貼文',
        ),
      ])));
      await _settle(tester);
      expect(find.text('B 看到的她的貼文'), findsOneWidget);
      expect(find.byKey(const ValueKey('circle-dm-g:$_her:2026-11-28:0')),
          findsNothing,
          reason: 'B 的圖鑑還沒載好，私訊按鈕先不顯示');

      bCollection.complete(_ok({'profileIds': [_her]}));
      await _settle(tester);
      expect(find.byKey(const ValueKey('circle-dm-g:$_her:2026-11-28:0')),
          findsOneWidget);
    });

    // #242 主審第 1 輪 P1-1：換了帳號、畫面還沒重畫（下一個 frame 才重畫）就快速點了底部的重試。按下手指時告訴清單
    // 「滑過了」，不能先把清單重建、替新帳號讀第一頁（它馬上失敗的話，Riverpod 的錯誤狀態留著上一個帳號的那一份）；
    // 放開時的翻頁也不能拿上一個帳號的游標。為你推薦在 main 就有這條路（PR-10b 只告訴首頁），追蹤中是 PR-10c 加的。
    for (final following in [false, true]) {
      testWidgets(
          '換了帳號、畫面還沒重畫就點了${following ? '追蹤中' : '為你推薦'}底部的重試：按下時不先替新帳號讀第一頁，放開時不拿上一個帳號的游標翻頁（#242 主審第 1 輪 P1-1）',
          (tester) async {
        final owner = StreamController<String?>();
        addTearDown(owner.close);
        var loggedIn = 'user-a';
        // 每一次讀取送出時：誰登入、哪個清單、哪個游標。
        final sent = <({String account, Object? tab, Object? cursor})>[];
        final server = _FakeServer((body) {
          sent.add(
              (account: loggedIn, tab: body['tab'], cursor: body['cursor']));
          // A 的第一頁還有下一頁、翻下一頁失敗（底部是重試）；B 的讀取馬上失敗（主審的情境）。
          if (loggedIn == 'user-b' || body['cursor'] != null) {
            return const PracticeInvokeResponse(status: 500, data: {});
          }
          return _ok(_page([_post(body: 'A 的第一頁')], nextCursor: 'cursor-a'));
        });
        await tester.pumpWidget(_app(server, owner: owner.stream));
        owner.add('user-a');
        await _settle(tester, 10);
        if (following) {
          await tester.tap(find.text('追蹤中'));
          await _settle(tester, 10);
          // 等分頁的動畫跑完：之後沒有排著的 frame。
          await tester.pump(const Duration(seconds: 1));
        }
        expect(find.text('A 的第一頁'), findsOneWidget);
        final retry = find.byKey(PracticeCircleFeedScreen.loadMoreRetryKey);
        expect(retry, findsOneWidget);
        expect(sent.where((s) => s.cursor == 'cursor-a'), isNotEmpty,
            reason: 'A 自己翻過一次（失敗了）');
        expect(tester.binding.hasScheduledFrame, isFalse);

        final before = sent.length;
        owner.add('user-b');
        loggedIn = 'user-b';
        // 只把換帳號的事件送進去：Riverpod 已經是 B，畫面要到下一個 frame 才重畫，底部還是 A 的重試。
        await tester.pump();
        expect(retry, findsOneWidget);
        expect(sent, hasLength(before), reason: '還沒替 B 讀');

        // 快速的一點：按下與放開之間沒有 frame，只讓請求與回應跑完。
        final gesture = await tester.startGesture(tester.getCenter(retry));
        await tester.idle();
        final sentOnDown = sent.length;
        await gesture.up();
        await tester.idle();

        expect(
          sent.skip(before).where((s) => s.cursor != null),
          isEmpty,
          reason: '登入的是 B，不拿 A 的游標翻頁',
        );
        expect(sentOnDown, before, reason: '按下手指時不先替 B 讀第一頁');

        await _settle(tester);
        expect(find.text('A 的第一頁'), findsNothing);
        expect(find.byKey(PracticeCircleFeedScreen.errorKey), findsOneWidget,
            reason: 'B 的第一頁讀不到');
        expect(sent.skip(before).map((s) => s.account).toSet(), {'user-b'});
        expect(sent.skip(before).where((s) => s.cursor != null), isEmpty);
      });
    }

    // #242 主審第 2 輪的建議（殘餘風險第 1 項）：為你推薦、一個話題、追蹤中都看過（三個清單畫面都還聽著），換了帳號、
    // 畫面還沒重畫就點了正在看的那個清單底部的重試。分按下、放開、下一幀三段記下送出的讀取：每個清單只替新帳號讀一次
    // 第一頁，都不帶上一個帳號的游標。這一輪實際的順序：按下時一筆都沒有；放開時正在重試的那個清單先讀；下一幀另外兩個
    // 清單照看過的先後各讀一次。#242 之前是按下時先讀首頁（PR-10b 只告訴首頁）。順序變了不一定是錯，但共用的未讀數與
    // 功能開關照送出的先後決定採用哪一份回應，要重看一次。記憶體那一份（PR-10c）開著、關著都一樣。
    for (final cache in [false, true]) {
      for (final (name, retrying) in [
        ('為你推薦', 'forYou'),
        ('話題', 'topic'),
        ('追蹤中', 'following'),
      ]) {
        testWidgets(
            '看過為你推薦、話題、追蹤中，換了帳號、畫面還沒重畫就點了$name底部的重試：按下時不讀，放開時$name先讀，下一幀另外兩個清單各讀一次，都不帶上一個帳號的游標（#242 主審第 2 輪建議，記憶體那一份${cache ? '開著' : '關著'}）',
            (tester) async {
          const lists = ['forYou', 'topic', 'following'];
          const labels = {
            'forYou': '為你推薦',
            'topic': '話題',
            'following': '追蹤中',
          };
          const cacheOn = {
            'circle': true,
            'likes': true,
            'replies': false,
            'reports': true,
            'dmQuote': false,
            'feedCache': true,
          };
          final owner = StreamController<String?>();
          addTearDown(owner.close);
          var loggedIn = 'user-a';
          String listOf(Map<String, dynamic> body) => body['tab'] == 'following'
              ? 'following'
              : body['topic'] == 'D05'
                  ? 'topic'
                  : 'forYou';
          // 每一次讀取送出時：誰登入、哪個清單、哪個游標。
          final sent = <({String account, String list, Object? cursor})>[];
          final server = _FakeServer((body) {
            final list = listOf(body);
            sent.add((account: loggedIn, list: list, cursor: body['cursor']));
            // A 每個清單的第一頁都還有下一頁、翻下一頁失敗（底部是重試）；B 的讀取馬上失敗（第 1 輪 P1-1 的情境）。
            if (loggedIn == 'user-b' || body['cursor'] != null) {
              return const PracticeInvokeResponse(status: 500, data: {});
            }
            final page = _page(
              [_post(body: 'A 的${labels[list]}')],
              nextCursor: 'cursor-a-$list',
              trending: const [
                {'topic': 'D05', 'label': '通勤'},
              ],
              readVersion: cache ? 2 : null,
            );
            return _ok(cache ? {...page, 'features': cacheOn} : page);
          });
          // 純讀取（空首頁的自動補查）也記下來：這個情境一次都不該有。
          server.pureRead = (body) {
            sent.add((
              account: loggedIn,
              list: 'pure-read:${listOf(body)}',
              cursor: body['cursor'],
            ));
            return _invalidMode;
          };
          await tester.pumpWidget(_app(server, owner: owner.stream));
          owner.add('user-a');
          await _settle(tester, 10);
          expect(find.text('A 的為你推薦'), findsOneWidget);
          await tester.tap(find.byKey(const ValueKey('circle-topic-D05')));
          await _settle(tester, 10);
          expect(find.text('A 的話題'), findsOneWidget);
          await tester.tap(find.text('追蹤中'));
          await _settle(tester, 10);
          expect(find.text('A 的追蹤中'), findsOneWidget);
          // 回到要點重試的那個清單：為你推薦記得篩著的話題，再點一次話題回到全部。
          if (retrying != 'following') {
            await tester.tap(find.text('為你推薦'));
            await _settle(tester, 10);
          }
          if (retrying == 'forYou') {
            await tester.tap(find.byKey(const ValueKey('circle-topic-D05')));
            await _settle(tester, 10);
          }
          // 等分頁的動畫跑完：之後沒有排著的 frame。
          await tester.pump(const Duration(seconds: 1));
          expect(find.text('A 的${labels[retrying]}'), findsOneWidget);
          final retry = find.byKey(PracticeCircleFeedScreen.loadMoreRetryKey);
          expect(retry, findsOneWidget);
          expect(
            sent,
            [
              for (final list in lists) ...[
                (account: 'user-a', list: list, cursor: null),
                (account: 'user-a', list: list, cursor: 'cursor-a-$list'),
              ],
            ],
            reason: 'A 每個清單讀了第一頁、各自翻過一次（失敗了）；回到看過的清單不重讀',
          );
          expect(tester.binding.hasScheduledFrame, isFalse);

          final before = sent.length;
          owner.add('user-b');
          loggedIn = 'user-b';
          // 只把換帳號的事件送進去：Riverpod 已經是 B，畫面要到下一個 frame 才重畫，底部還是 A 的重試。
          await tester.pump();
          expect(retry, findsOneWidget);
          expect(sent, hasLength(before), reason: '還沒替 B 讀');

          // 快速的一點：按下與放開之間沒有 frame，只讓請求與回應跑完。三段各記下送出的讀取。
          final gesture = await tester.startGesture(tester.getCenter(retry));
          await tester.idle();
          final onDown = sent.sublist(before);
          await gesture.up();
          await tester.idle();
          final onUp = sent.sublist(before + onDown.length);
          await tester.pump();
          final onNextFrame =
              sent.sublist(before + onDown.length + onUp.length);

          expect(onDown, isEmpty, reason: '按下手指時不替 B 讀（#242 之前會先讀首頁）');
          expect(
            onUp,
            [(account: 'user-b', list: retrying, cursor: null)],
            reason: '放開時正在重試的$name先替 B 讀第一頁，不拿 A 的游標翻頁',
          );
          expect(
            onNextFrame,
            [
              for (final list in lists)
                if (list != retrying)
                  (account: 'user-b', list: list, cursor: null),
            ],
            reason: '下一幀另外兩個清單照看過的先後各替 B 讀一次第一頁',
          );

          await _settle(tester, 10);
          expect(sent, hasLength(before + lists.length),
              reason: '之後沒有再讀：每個清單只替 B 讀一次');
          expect(find.text('A 的${labels[retrying]}'), findsNothing);
          expect(find.byKey(PracticeCircleFeedScreen.errorKey), findsOneWidget,
              reason: 'B 的第一頁讀不到');
        });
      }
    }

    testWidgets('同一個帳號下拉重整：重抓的那段時間內容留著，不閃成載入中', (tester) async {
      final second = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final server = _FakeServer((_) {
        calls++;
        return calls == 1
            ? _ok(_page([_post(body: '重整前的貼文')]))
            : second.future;
      });
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.text('重整前的貼文'), findsOneWidget);

      final container = ProviderScope.containerOf(
        tester.element(find.byType(PracticeCircleFeedScreen)),
      );
      final refreshing = container
          .read(practiceCircleFeedProvider(
            (tab: CircleFeedTab.forYou, topic: null),
          ).notifier)
          .refresh();
      await _settle(tester);
      expect(server.circleCalls, hasLength(2));
      expect(find.text('重整前的貼文'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsNothing);

      second.complete(_ok(_page([_post(body: '重整後的貼文')])));
      await refreshing;
      await _settle(tester);
      expect(find.text('重整後的貼文'), findsOneWidget);
      expect(find.text('重整前的貼文'), findsNothing);
    });

    testWidgets('空白的帳號 id：當成沒登入，顯示空的，不卡在載入中（#138 主審第 2 輪 P3）',
        (tester) async {
      final server = _FakeServer((_) => _ok(_page([_post()])));
      await tester.pumpWidget(_app(server, owner: Stream<String?>.value(' ')));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.emptyKey), findsOneWidget);
      expect(server.circleCalls, isEmpty);
    });
  });

  group('自動載入的上限與壞掉的游標（#138 主審第 1 輪 P2）', () {
    testWidgets('一直回空頁：自動載入停在第 3 次，改成「點一下繼續載入」', (tester) async {
      var page = 0;
      final server = _FakeServer((body) {
        if (body['cursor'] == null) {
          return _ok(_page([_post(body: '第一頁')], nextCursor: 'c0'));
        }
        page++;
        return _ok(_page(const [], nextCursor: 'c$page'));
      });
      await tester.pumpWidget(_app(server));
      await _settle(tester, 20);
      expect(server.circleCalls, hasLength(1 + 3));
      expect(find.byKey(PracticeCircleFeedScreen.loadMoreContinueKey),
          findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.loadMoreKey), findsNothing);

      await tester.tap(find.byKey(PracticeCircleFeedScreen.loadMoreContinueKey));
      await _settle(tester, 10);
      expect(server.circleCalls, hasLength(1 + 4), reason: '點一下只多讀一頁');
    });

    testWidgets('nextCursor 型別不對：顯示錯誤與重試，不說沒有動態、也不說看完了', (tester) async {
      final server = _FakeServer(
        (_) => _ok({..._page([_post()]), 'nextCursor': 42}),
      );
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.errorKey), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.emptyKey), findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.endKey), findsNothing);
    });
  });

  group('三種狀態', () {
    testWidgets('載入中：顯示載入狀態與揭露；逾時落到錯誤畫面，不會永遠轉圈', (tester) async {
      final server =
          _FakeServer((_) => Completer<PracticeInvokeResponse>().future);
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsOneWidget);
      expect(find.byKey(_disclosure), findsOneWidget);

      await tester.pump(const Duration(seconds: 17));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.errorKey), findsOneWidget);
      expect(find.byKey(_disclosure), findsOneWidget);
    });

    testWidgets(
        '載入中：畫貼文輪廓，不放沙漏、不說「她們正在寫」；讀屏只念一句（首頁載入優化 v2 第 4.4 節）',
        (tester) async {
      final semantics = tester.ensureSemantics();
      final server =
          _FakeServer((_) => Completer<PracticeInvokeResponse>().future);
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsOneWidget);
      expect(find.byType(CircleFeedSkeleton), findsOneWidget);
      expect(find.byWidgetPredicate((w) => w is Bone), findsWidgets);
      expect(find.byIcon(Icons.hourglass_empty_rounded), findsNothing);
      expect(find.textContaining('她們正在寫'), findsNothing);
      expect(
        find.bySemanticsLabel(CircleFeedSkeleton.semanticsLabel),
        findsOneWidget,
      );
      final effect =
          tester.widget<Skeletonizer>(_skeletonizer).effect;
      expect(effect, isA<ShimmerEffect>());

      // 逾時讓計時器走完（同上一個測試），不留著到測試結束。
      await tester.pump(const Duration(seconds: 17));
      await _settle(tester);
      expect(find.byType(CircleFeedSkeleton), findsNothing);
      semantics.dispose();
    });

    testWidgets('載入中：輪廓不擋手勢，下拉重整拉得動（同沙漏時期）', (tester) async {
      final server =
          _FakeServer((_) => Completer<PracticeInvokeResponse>().future);
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsOneWidget);

      expect(server.circleCalls, hasLength(1));

      await tester.drag(
        find.byKey(PracticeCircleFeedScreen.loadingKey),
        const Offset(0, 300),
      );
      await tester.pump();
      expect(find.byType(RefreshProgressIndicator), findsOneWidget);
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      // 第一次讀取還沒回來時，下拉重整等的是同一次讀取，不重複送（現有行為，沙漏時期也一樣）。
      expect(server.circleCalls, hasLength(1));

      await tester.pump(const Duration(seconds: 17));
      await _settle(tester);
    });

    testWidgets('載入中：降低動態效果開著時，輪廓不閃（靜止的色塊）', (tester) async {
      tester.platformDispatcher.accessibilityFeaturesTestValue =
          const FakeAccessibilityFeatures(disableAnimations: true);
      addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
      final server =
          _FakeServer((_) => Completer<PracticeInvokeResponse>().future);
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      final effect =
          tester.widget<Skeletonizer>(_skeletonizer).effect;
      expect(effect, isA<SolidColorEffect>());

      await tester.pump(const Duration(seconds: 17));
      await _settle(tester);
    });

    testWidgets('錯誤：可以重試，成功後換成列表', (tester) async {
      var fail = true;
      final server = _FakeServer((_) {
        if (fail) {
          fail = false;
          return const PracticeInvokeResponse(status: 500, data: {});
        }
        return _ok(_page([_post(body: '重試成功')]));
      });
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.errorKey), findsOneWidget);
      expect(find.byKey(_disclosure), findsOneWidget);

      await tester.tap(find.byKey(PracticeCircleFeedScreen.retryKey));
      await _settle(tester);
      expect(find.text('重試成功'), findsOneWidget);
    });

    testWidgets('空的：兩個分頁各自的說法，不塞假貼文', (tester) async {
      final server = _FakeServer((_) => _ok(_page(const [])));
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.emptyKey), findsOneWidget);
      expect(find.text('最近 7 天還沒有動態'), findsOneWidget);
      expect(find.byKey(_disclosure), findsOneWidget);

      await tester.tap(find.text('追蹤中'));
      await _settle(tester);
      expect(find.text('追蹤中還沒有動態'), findsOneWidget);
    });
  });

  // ── 打開先畫手機上存的首頁（「她們的動態」載入優化規格 v2 第 4.1 節，PR-10b）──────────────
  group('打開先畫快照（載入優化 PR-10b）', () {
    const keyA = 'c:pb_002:2026-11-27:1';
    const keyB = 'c:pb_003:2026-11-26:0';
    const keyN = 'c:pb_004:2026-11-28:0';
    const cacheOn = {
      'circle': true,
      'likes': true,
      'replies': false,
      'reports': true,
      'dmQuote': false,
      'feedCache': true,
    };

    /// server 開著 feedCache、按讚、回報與靜音的新版讀取。
    Map<String, Object?> fresh(List<Object?> items, {String? nextCursor}) => {
          ..._page(items, nextCursor: nextCursor, readVersion: 2),
          'features': cacheOn,
        };

    Map<String, Object?> post(String key, String body, {int likes = 41}) => {
          ..._post(key: key, body: body),
          'counts': {'likes': likes, 'replies': 6},
          'canLike': true,
        };

    /// 手機上存的那一份（user-1 剛存的；存的時候開著回報與靜音）。
    InMemoryPracticeCircleFeedSnapshotStore stored(
      List<Map<String, Object?>> posts, {
      String? nextCursor,
    }) =>
        InMemoryPracticeCircleFeedSnapshotStore(
          encodePracticeCircleFeedSnapshot(PracticeCircleFeedSnapshot(
            owner: 'user-1',
            savedAt: DateTime.now(),
            items: [for (final json in posts) CirclePost.fromJson(json)!],
            nextCursor: nextCursor,
            features: CircleFeatures.fromJson(cacheOn),
          )),
        );

    Finder homeList() => find.descendant(
          of: find
              .byKey(const PageStorageKey<String>('circle-list-for_you-all')),
          matching: find.byType(Scrollable),
        );

    int likeCalls(_FakeServer server) =>
        server.calls.where((c) => '${c['mode']}'.contains('like')).length;

    testWidgets('一打開就畫出上次的首頁（不是骨架），頂端「更新中」；按讚先停用，點了跳一行提示、不送出', (tester) async {
      final answer = Completer<PracticeInvokeResponse>();
      final server = _FakeServer((_) => answer.future);
      await tester.pumpWidget(_app(
        server,
        home: const _OwnerReadyHost(),
        snapshots: stored([post(keyA, '上次存的第一則'), post(keyB, '上次存的第二則')]),
      ));
      await tester.pump();
      await tester.pump();

      expect(find.text('上次存的第一則'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
          findsOneWidget);
      expect(server.circleCalls, hasLength(1), reason: '照樣送一次正式開啟');

      await tester.tap(
        find.byKey(const ValueKey('circle-like-$keyA')),
        warnIfMissed: false,
      );
      await tester.pump();
      expect(find.text(PracticeCircleFeedScreen.lockedUpdatingText),
          findsOneWidget);
      expect(likeCalls(server), 0);

      answer.complete(_ok(fresh([post(keyA, '上次存的第一則')])));
      await _settle(tester);
    });

    testWidgets('3 秒內新的一頁回來、還沒滑也沒點：原地換成新的，「更新中」不見', (tester) async {
      final answer = Completer<PracticeInvokeResponse>();
      final server = _FakeServer((_) => answer.future);
      await tester.pumpWidget(_app(
        server,
        home: const _OwnerReadyHost(),
        snapshots: stored([post(keyA, '上次存的第一則')]),
      ));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));

      answer.complete(_ok(fresh([
        post(keyN, '剛剛的新貼文'),
        post(keyA, '上次存的第一則'),
      ])));
      await _settle(tester);
      expect(find.text('剛剛的新貼文'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
          findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsNothing);
    });

    testWidgets('滑過之後才回來、有新貼文：浮出「有新動態」，新的那則先不插進來；點了換成新的、捲回最上面', (tester) async {
      final answer = Completer<PracticeInvokeResponse>();
      final server = _FakeServer((_) => answer.future);
      final old = [
        for (var i = 0; i < 8; i++)
          post('c:pb_00${i + 2}:2026-11-2$i:0', '舊的第 $i 則'),
      ];
      await tester.pumpWidget(_app(
        server,
        home: const _OwnerReadyHost(),
        snapshots: stored(old),
      ));
      await tester.pump();
      await tester.pump();

      await tester.drag(homeList(), const Offset(0, -300));
      await tester.pump();
      final scrolled =
          tester.state<ScrollableState>(homeList()).position.pixels;
      expect(scrolled, greaterThan(0));

      answer.complete(_ok(fresh([
        post(keyN, '剛剛的新貼文'),
        for (final json in old.take(7)) json,
      ])));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsOneWidget);
      expect(find.text('有新動態'), findsOneWidget);
      expect(find.text('剛剛的新貼文'), findsNothing, reason: '點了才換');
      expect(
        tester.state<ScrollableState>(homeList()).position.pixels,
        scrolled,
        reason: '畫面不跳',
      );

      await tester.tap(find.byKey(PracticeCircleFeedScreen.newerKey));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsNothing);
      expect(find.text('剛剛的新貼文'), findsOneWidget);
      expect(tester.state<ScrollableState>(homeList()).position.pixels, 0);
    });

    testWidgets('iPhone 點狀態列：首頁回到最上面（手機上沒有快照、開關關著時就碰得到；#238 主審第 1 輪 P2）',
        (tester) async {
      tester.view.padding = const FakeViewPadding(top: 141);
      addTearDown(tester.view.resetPadding);
      final server = _FakeServer((_) => _ok(_page([
            for (var i = 0; i < 8; i++)
              _post(key: 'c:pb_00${i + 2}:2026-11-2$i:0', body: '第 $i 則'),
          ])));
      await tester.pumpWidget(_app(server));
      await _settle(tester);

      await tester.drag(homeList(), const Offset(0, -300));
      await tester.pumpAndSettle();
      expect(tester.state<ScrollableState>(homeList()).position.pixels,
          greaterThan(0));

      tester.simulateStatusBarTap();
      await tester.pumpAndSettle();
      expect(tester.state<ScrollableState>(homeList()).position.pixels, 0);
    }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));

    testWidgets(
        '點「有新動態」捲回最上面，用的是路由的主要捲動控制器（不分平台）；iPhone 之後點狀態列也回得去（#238 主審第 1 輪 P2）',
        (tester) async {
      tester.view.padding = const FakeViewPadding(top: 141);
      addTearDown(tester.view.resetPadding);
      final answer = Completer<PracticeInvokeResponse>();
      final server = _FakeServer((_) => answer.future);
      final old = [
        for (var i = 0; i < 8; i++)
          post('c:pb_00${i + 2}:2026-11-2$i:0', '舊的第 $i 則'),
      ];
      await tester.pumpWidget(_app(
        server,
        home: const _OwnerReadyHost(),
        snapshots: stored(old),
      ));
      await tester.pump();
      await tester.pump();

      final primary = PrimaryScrollController.of(
          tester.element(find.byType(PracticeCircleFeedScreen)));
      expect(
        primary.positions,
        contains(tester.state<ScrollableState>(homeList()).position),
      );

      await tester.drag(homeList(), const Offset(0, -300));
      await tester.pump();
      expect(tester.state<ScrollableState>(homeList()).position.pixels,
          greaterThan(0));
      answer.complete(_ok(fresh([
        post(keyN, '剛剛的新貼文'),
        for (final json in old.take(7)) json,
      ])));
      await _settle(tester);
      await tester.tap(find.byKey(PracticeCircleFeedScreen.newerKey));
      await _settle(tester);
      expect(find.text('剛剛的新貼文'), findsOneWidget);
      expect(tester.state<ScrollableState>(homeList()).position.pixels, 0);

      if (defaultTargetPlatform != TargetPlatform.iOS) return;
      await tester.drag(homeList(), const Offset(0, -300));
      await tester.pumpAndSettle();
      expect(tester.state<ScrollableState>(homeList()).position.pixels,
          greaterThan(0));
      tester.simulateStatusBarTap();
      await tester.pumpAndSettle();
      expect(tester.state<ScrollableState>(homeList()).position.pixels, 0);
    },
        variant:
            TargetPlatformVariant({TargetPlatform.iOS, TargetPlatform.linux}));

    group('停用的按讚、私訊、「⋯」（#238 主審第 1 輪 P1）', () {
      const keyH = 'g:$_her:2026-11-27:0';
      final like = find.byKey(const ValueKey('circle-like-$keyH'));
      final dm = find.byKey(const ValueKey('circle-dm-$keyH'));
      final more = find.byKey(const ValueKey('circle-post-more-$keyH'));
      Map<String, Object?> herPost() => {
            ..._post(key: keyH, author: _herAuthor(), body: '她上次的那則'),
            'canLike': true,
          };

      /// 畫著快照（更新中，按鈕停用）。
      Future<(_FakeServer, Completer<PracticeInvokeResponse>)> showSnapshot(
          WidgetTester tester) async {
        final answer = Completer<PracticeInvokeResponse>();
        final server = _FakeServer((_) => answer.future);
        await tester.pumpWidget(_app(
          server,
          home: const _OwnerReadyHost(),
          snapshots: stored([herPost()]),
        ));
        await tester.pump();
        await tester.pump();
        expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
            findsOneWidget);
        for (final button in [like, dm, more]) {
          expect(button, findsOneWidget);
        }
        return (server, answer);
      }

      /// 現在的焦點在不在 [button] 裡面。
      bool focusInside(WidgetTester tester, Finder button) {
        final focused = FocusManager.instance.primaryFocus?.context;
        if (focused == null) return false;
        final target = tester.element(button);
        var inside = identical(focused, target);
        if (!inside) {
          focused.visitAncestorElements((element) {
            inside = identical(element, target);
            return !inside;
          });
        }
        return inside;
      }

      /// [button] 裡面那一顆真的按鈕的焦點。
      FocusNode innerFocus(WidgetTester tester, Finder button) =>
          Focus.of(tester.element(
              find.descendant(of: button, matching: find.byType(Icon)).first));

      void expectNothingSent(_FakeServer server) {
        expect(likeCalls(server), 0, reason: '沒有送出按讚');
        expect(server.trialCalls, 0, reason: '沒有走私訊的流程');
        expect(find.textContaining('chat:'), findsNothing, reason: '沒有進私訊');
        expect(
            find.byKey(const ValueKey('circle-moderation-menu')), findsNothing,
            reason: '沒有打開「⋯」');
      }

      testWidgets(
          '鍵盤（網頁版）：一路按 Tab 移不進去，直接要焦點也要不到，按 Enter、空白鍵不送出、不開選單；換成新的一頁之後照常',
          (tester) async {
        final (server, answer) = await showSnapshot(tester);

        // 主審建議的兩層各自都要在：裡面那一顆真的按鈕沒有動作，整個子樹也排除在焦點之外（任一層就擋得住鍵盤）。
        expect(tester.widget<InkWell>(like).onTap, isNull);
        expect(tester.widget<InkWell>(dm).onTap, isNull);
        expect(
          tester
              .widget<IconButton>(
                  find.descendant(of: more, matching: find.byType(IconButton)))
              .onPressed,
          isNull,
        );
        for (final button in [like, dm, more]) {
          expect(
            innerFocus(tester, button)
                .ancestors
                .any((node) => !node.descendantsAreFocusable),
            isTrue,
          );
        }

        for (var i = 0; i < 40; i++) {
          await tester.sendKeyEvent(LogicalKeyboardKey.tab);
          await tester.pump();
          for (final button in [like, dm, more]) {
            expect(focusInside(tester, button), isFalse,
                reason: '第 ${i + 1} 次 Tab');
          }
        }
        for (final button in [like, dm, more]) {
          final node = innerFocus(tester, button);
          node.requestFocus();
          await tester.pump();
          expect(node.hasFocus, isFalse);
          await tester.sendKeyEvent(LogicalKeyboardKey.enter);
          await tester.sendKeyEvent(LogicalKeyboardKey.space);
          await tester.pump();
        }
        expectNothingSent(server);

        // 對照：3 秒內新的一頁回來、整頁換掉之後不再停用。同樣按 Tab 移得到這三顆，按 Enter 就送出按讚。
        answer.complete(_ok(fresh([herPost()])));
        await _settle(tester);
        expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
            findsNothing);
        final reached = <Finder>{};
        for (var i = 0; i < 40; i++) {
          await tester.sendKeyEvent(LogicalKeyboardKey.tab);
          await tester.pump();
          for (final button in [like, dm, more]) {
            if (focusInside(tester, button)) reached.add(button);
          }
        }
        expect(reached, {like, dm, more});
        innerFocus(tester, like).requestFocus();
        await tester.pump();
        await tester.sendKeyEvent(LogicalKeyboardKey.enter);
        await tester.pump();
        expect(likeCalls(server), 1);
      });

      testWidgets('螢幕閱讀器：每一顆只有停用的那一個節點，點了只跳提示，不送出、不開選單', (tester) async {
        final semantics = tester.ensureSemantics();
        final (server, answer) = await showSnapshot(tester);

        for (final (button, label) in [
          (like, '讚，41 個'),
          (dm, '私訊她'),
          (more, '更多'),
        ]) {
          expect(find.semantics.byLabel(label), findsOne,
              reason: '裡面那一顆真的按鈕不在語意樹上');
          final node = tester.getSemantics(button);
          final data = node.getSemanticsData();
          expect(data.label, label);
          expect(data.hint, '正在更新，暫時不能按');
          expect(data.hasAction(SemanticsAction.tap), isTrue);

          // 上一顆的提示先拿掉（不讓時間往前走：正式開啟還在等，一直是「更新中」）。
          ScaffoldMessenger.of(tester.element(button)).removeCurrentSnackBar();
          await tester.pump();
          node.owner!.performAction(node.id, SemanticsAction.tap);
          await tester.pump();
          expect(find.text(PracticeCircleFeedScreen.lockedUpdatingText),
              findsOneWidget,
              reason: label);
        }
        expectNothingSent(server);

        answer.complete(_ok(fresh([herPost()])));
        await _settle(tester);
        semantics.dispose();
      });
    });

    testWidgets('新的一頁裡沒有的舊貼文：先留著、按鈕停用，點了說要點「有新動態」', (tester) async {
      final answer = Completer<PracticeInvokeResponse>();
      final server = _FakeServer((_) => answer.future);
      await tester.pumpWidget(_app(
        server,
        home: const _OwnerReadyHost(),
        snapshots: stored([post(keyA, '還在的那則'), post(keyB, '不在新一頁的那則')]),
      ));
      await tester.pump();
      await tester.pump(const Duration(seconds: 4));

      answer.complete(_ok(fresh([post(keyA, '還在的那則', likes: 99)])));
      await _settle(tester);
      expect(find.text('不在新一頁的那則'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsOneWidget);
      expect(find.text('99'), findsOneWidget, reason: '還在的那則原地換新');

      await tester.tap(
        find.byKey(const ValueKey('circle-like-$keyB')),
        warnIfMissed: false,
      );
      await tester.pump();
      expect(
          find.text(PracticeCircleFeedScreen.lockedNewerText), findsOneWidget);
      expect(likeCalls(server), 0);
    });

    testWidgets('過了 3 秒才回來、貼文一樣只有數字變：不出「有新動態」，數字直接更新、可以按讚', (tester) async {
      final answer = Completer<PracticeInvokeResponse>();
      final server = _FakeServer((_) => answer.future);
      await tester.pumpWidget(_app(
        server,
        home: const _OwnerReadyHost(),
        snapshots: stored([post(keyA, '同一則')]),
      ));
      await tester.pump();
      await tester.pump(const Duration(seconds: 4));

      answer.complete(_ok(fresh([post(keyA, '同一則', likes: 99)])));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
          findsNothing);
      expect(find.text('99'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('circle-like-$keyA')));
      await _settle(tester);
      expect(likeCalls(server), 1, reason: '按讚不再停用，真的送出');
      expect(
          find.text(PracticeCircleFeedScreen.lockedUpdatingText), findsNothing);
    });

    testWidgets('更新失敗：快照照樣留著，頂端「更新失敗，點一下重試」；點了重試成功就換成新的', (tester) async {
      var fail = true;
      final server = _FakeServer((_) {
        if (fail) {
          fail = false;
          return const PracticeInvokeResponse(status: 500, data: {});
        }
        return _ok(fresh([post(keyN, '重試讀到的新貼文')]));
      });
      await tester.pumpWidget(_app(
        server,
        home: const _OwnerReadyHost(),
        snapshots: stored([post(keyA, '上次存的第一則')]),
      ));
      await _settle(tester);
      expect(find.text('上次存的第一則'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.errorKey), findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey),
          findsOneWidget);
      expect(find.text('更新失敗，點一下重試'), findsOneWidget);

      await tester.tap(
        find.byKey(const ValueKey('circle-like-$keyA')),
        warnIfMissed: false,
      );
      await tester.pump();
      expect(
          find.text(PracticeCircleFeedScreen.lockedFailedText), findsOneWidget);

      await tester.tap(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey));
      await _settle(tester);
      expect(find.text('重試讀到的新貼文'), findsOneWidget);
      expect(find.text('上次存的第一則'), findsNothing);
      expect(
          find.byKey(PracticeCircleFeedScreen.snapshotFailedKey), findsNothing);
      expect(server.circleCalls, hasLength(2));
    });

    // ── #238 主審列的開開關之前要修 ──────────────────────────────────────────

    /// 首頁的正式開啟先失敗（頂端「更新失敗，點一下重試」），重試卡在 [retry]；追蹤中回 [following]。
    _FakeServer retryServer(
      Completer<PracticeInvokeResponse> retry,
      FutureOr<PracticeInvokeResponse> following,
    ) {
      var homeCalls = 0;
      return _FakeServer((body) {
        if (body['tab'] == 'following') return following;
        homeCalls++;
        if (homeCalls == 1) {
          return const PracticeInvokeResponse(status: 500, data: {});
        }
        return retry.future;
      });
    }

    int homeCalls(_FakeServer server) =>
        server.circleCalls.where((c) => c['tab'] != 'following').length;

    testWidgets(
        '出「有新動態」之後下拉：還沒回來時頂端不放「有新動態」，點停用的按鈕說正在更新；回來整頁換成下拉讀到的（#238 主審，開開關之前要修第 1 項）',
        (tester) async {
      const keyP = 'c:pb_005:2026-11-29:0';
      final answers = <Completer<PracticeInvokeResponse>>[];
      final server = _FakeServer((_) {
        final answer = Completer<PracticeInvokeResponse>();
        answers.add(answer);
        return answer.future;
      });
      await tester.pumpWidget(_app(
        server,
        home: const _OwnerReadyHost(),
        snapshots: stored([post(keyA, '還在的那則'), post(keyB, '不在新一頁的那則')]),
      ));
      await tester.pump();
      await tester.pump(const Duration(seconds: 4));
      answers.single.complete(_ok(fresh([
        post(keyN, '剛剛的新貼文'),
        post(keyA, '還在的那則'),
      ])));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsOneWidget);

      await tester.drag(homeList(), const Offset(0, 300));
      await tester.pump();
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(server.circleCalls, hasLength(2), reason: '下拉送出去了');
      expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsNothing,
          reason: '下拉的期間不放（點了會把下拉的結果丟掉）');
      expect(find.text('不在新一頁的那則'), findsOneWidget, reason: '畫面照舊');

      await tester.tap(
        find.byKey(const ValueKey('circle-like-$keyB')),
        warnIfMissed: false,
      );
      await tester.pump();
      expect(find.text(PracticeCircleFeedScreen.lockedUpdatingText),
          findsOneWidget);
      expect(find.text(PracticeCircleFeedScreen.lockedNewerText), findsNothing);
      expect(likeCalls(server), 0);

      answers.last.complete(_ok(fresh([
        post(keyP, '下拉讀到的'),
        post(keyN, '剛剛的新貼文'),
      ])));
      await _settle(tester);
      expect(find.text('下拉讀到的'), findsOneWidget);
      expect(find.text('剛剛的新貼文'), findsOneWidget);
      expect(find.text('不在新一頁的那則'), findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsNothing);
      expect(server.circleCalls, hasLength(2));
    });

    testWidgets(
        '點了重試、還沒回來就切到追蹤中往下捲：重試晚回來成功，追蹤中不會被捲回最上面；切回首頁是新的一頁（#238 主審第 2 輪，開開關之前要修）',
        (tester) async {
      final retry = Completer<PracticeInvokeResponse>();
      final server = retryServer(
        retry,
        _ok(_page([
          for (var i = 0; i < 8; i++)
            _post(key: 'c:pb_01$i:2026-11-1$i:0', body: '追蹤中第 $i 則'),
        ])),
      );
      await tester.pumpWidget(_app(
        server,
        home: const _OwnerReadyHost(),
        snapshots: stored([post(keyA, '上次存的第一則')]),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey),
          findsOneWidget);

      await tester.tap(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey));
      await tester.pump();
      expect(homeCalls(server), 2);
      await tester.tap(find.text('追蹤中'));
      await _settle(tester);
      final following = find.descendant(
        of: find
            .byKey(const PageStorageKey<String>('circle-list-following-all')),
        matching: find.byType(Scrollable),
      );
      await tester.drag(following, const Offset(0, -300));
      await tester.pump();
      final scrolled = tester.state<ScrollableState>(following).position.pixels;
      expect(scrolled, greaterThan(0));

      retry.complete(_ok(fresh([post(keyN, '重試讀到的新貼文')])));
      await _settle(tester);
      expect(
        tester.state<ScrollableState>(following).position.pixels,
        scrolled,
        reason: '捲的不是正在看的清單',
      );

      await tester.tap(find.text('為你推薦'));
      await _settle(tester);
      expect(find.text('重試讀到的新貼文'), findsOneWidget);
      expect(homeCalls(server), 2);
    });

    testWidgets('點了重試、還沒回來就換了帳號：前一個帳號的重試晚回來，不會把新帳號往下捲過的首頁捲回最上面（#238 主審第 2 輪）',
        (tester) async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final retry = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final server = _FakeServer((_) {
        calls++;
        return switch (calls) {
          1 => const PracticeInvokeResponse(status: 500, data: {}),
          2 => retry.future,
          _ => _ok(_page([
              for (var i = 0; i < 8; i++)
                _post(key: 'c:pb_01$i:2026-11-1$i:0', body: 'B 的第 $i 則'),
            ])),
        };
      });
      await tester.pumpWidget(_app(
        server,
        owner: owner.stream,
        home: const _OwnerReadyHost(),
        snapshots: stored([post(keyA, '上次存的第一則')]),
      ));
      owner.add('user-1');
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey),
          findsOneWidget);

      await tester.tap(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey));
      await tester.pump();
      owner.add('user-2');
      await _settle(tester);
      expect(find.text('B 的第 0 則'), findsOneWidget);
      await tester.drag(homeList(), const Offset(0, -300));
      await tester.pump();
      final scrolled =
          tester.state<ScrollableState>(homeList()).position.pixels;
      expect(scrolled, greaterThan(0));

      retry.complete(_ok(fresh([post(keyN, 'A 重試讀到的')])));
      await _settle(tester);
      expect(find.text('A 重試讀到的'), findsNothing);
      expect(
        tester.state<ScrollableState>(homeList()).position.pixels,
        scrolled,
        reason: '不是同一個帳號的首頁',
      );
    });

    for (final backToHome in [false, true]) {
      testWidgets(
          '點了重試、還沒回來就${backToHome ? '看了追蹤中又切回首頁' : '切到追蹤中'}，追蹤中說生活圈不可用：退回舊畫面之後重試回來，不再讀首頁、不多送一次（#238 主審，開開關之前要修第 2 項）',
          (tester) async {
        final retry = Completer<PracticeInvokeResponse>();
        final following = Completer<PracticeInvokeResponse>();
        final server = retryServer(retry, following.future);
        await tester.pumpWidget(_app(
          server,
          home: const _OwnerReadyHost(),
          snapshots: stored([post(keyA, '上次存的第一則')]),
        ));
        await _settle(tester);
        await tester
            .tap(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey));
        await tester.pump();
        await tester.tap(find.text('追蹤中'));
        await _settle(tester);
        if (backToHome) {
          // 首頁還在畫面上：只看「是不是首頁」擋不住，要看有沒有退回舊畫面。
          await tester.tap(find.text('為你推薦'));
          await _settle(tester);
          expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
              findsOneWidget);
        }
        following.complete(_invalidMode);
        await _settle(tester);
        expect(find.byType(PracticeMomentsScreen), findsOneWidget);

        // 重試等的期間點進了別的畫面：動態頁重建一次（舊畫面不看首頁），首頁的 provider 沒人看了、丟掉。
        GoRouter.of(tester.element(find.byType(PracticeMomentsScreen)))
            .push('/practice-moments/thread?key=x');
        await _settle(tester);
        expect(find.text('thread:x'), findsOneWidget);

        retry.complete(_ok(fresh([post(keyN, '重試讀到的新貼文')])));
        await _settle(tester);
        expect(homeCalls(server), 2, reason: '只有正式開啟與那一次重試，重試回來不再讀首頁');
      });
    }

    for (final (input, scroll)
        in <(String, Future<void> Function(WidgetTester))>[
      (
        '網頁版的滑鼠滾輪',
        (tester) async {
          final mouse = TestPointer(1, PointerDeviceKind.mouse);
          mouse.hover(tester.getCenter(homeList()));
          await tester.sendEventToBinding(mouse.scroll(const Offset(0, 300)));
        },
      ),
      (
        '鍵盤（Page Down）',
        (tester) => tester.sendKeyEvent(LogicalKeyboardKey.pageDown),
      ),
    ]) {
      testWidgets('用$input捲過也算滑過：之後才回來、有新貼文，出「有新動態」，不整頁換（#238 主審，開開關之前要修第 3 項）',
          (tester) async {
        final answer = Completer<PracticeInvokeResponse>();
        final server = _FakeServer((_) => answer.future);
        final old = [
          for (var i = 0; i < 8; i++)
            post('c:pb_00${i + 2}:2026-11-2$i:0', '舊的第 $i 則'),
        ];
        await tester.pumpWidget(_app(
          server,
          home: const _OwnerReadyHost(),
          snapshots: stored(old),
        ));
        await tester.pump();
        await tester.pump();

        await scroll(tester);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 200));
        expect(tester.state<ScrollableState>(homeList()).position.pixels,
            greaterThan(0));

        answer.complete(_ok(fresh([
          post(keyN, '剛剛的新貼文'),
          for (final json in old.take(7)) json,
        ])));
        await _settle(tester);
        expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsOneWidget);
        expect(find.text('剛剛的新貼文'), findsNothing, reason: '點了才換');
      });
    }
  });

  // ── 各清單的第一頁記在記憶體裡（「她們的動態」載入優化 PR-10c）────────────────────
  group('記憶體裡的清單（載入優化 PR-10c）', () {
    const keyA = 'c:pb_002:2026-11-27:1';
    const keyB = 'c:pb_003:2026-11-26:0';
    const keyN = 'c:pb_004:2026-11-28:0';
    const cacheOn = {
      'circle': true,
      'likes': true,
      'replies': false,
      'reports': true,
      'dmQuote': false,
      'feedCache': true,
    };

    /// server 開著 feedCache、按讚、回報與靜音的新版讀取（[features] 可以換）。
    Map<String, Object?> fresh(
      List<Object?> items, {
      Map<String, Object?> features = cacheOn,
    }) =>
        {
          ..._page(items, readVersion: 2),
          'features': features,
        };

    Map<String, Object?> post(String key, String body) => {
          ..._post(key: key, body: body),
          'counts': {'likes': 41, 'replies': 6},
          'canLike': true,
        };

    List<Map<String, Object?>> posts(String label) => [
          for (var i = 0; i < 8; i++)
            post('c:pb_01$i:2026-11-1$i:0', '$label第 $i 則'),
        ];

    Finder followingList() => find.descendant(
          of: find
              .byKey(const PageStorageKey<String>('circle-list-following-all')),
          matching: find.byType(Scrollable),
        );

    int likeCalls(_FakeServer server) =>
        server.calls.where((c) => '${c['mode']}'.contains('like')).length;

    /// 首頁一律馬上回 [home]；追蹤中第 n 次的正式開啟回 [following] 的第 n 個（沒排的就一直卡著）。
    _FakeServer server(
      List<FutureOr<PracticeInvokeResponse>> following, {
      Map<String, Object?>? home,
    }) {
      var calls = 0;
      return _FakeServer((body) {
        if (body['tab'] != 'following') {
          return _ok(home ?? fresh([post(keyB, '首頁那則')]));
        }
        calls++;
        return calls <= following.length
            ? following[calls - 1]
            : Completer<PracticeInvokeResponse>().future;
      });
    }

    int followingCalls(_FakeServer server) =>
        server.circleCalls.where((c) => c['tab'] == 'following').length;

    /// 測試最後：還卡著的正式開啟等到逾時（不留下計時器）。
    Future<void> timeOutPending(WidgetTester tester) async {
      await tester.pump(kPracticeCircleFeedRequestTimeout);
      await _settle(tester);
    }

    /// 打開動態、看過追蹤中（第一次的正式開啟讀完），離開，再回來並點追蹤中（停在剛畫好的那一刻）。
    Future<void> visitLeaveReturn(WidgetTester tester, _FakeServer server,
        {Stream<String?>? owner, List<Override> overrides = const []}) async {
      await tester.pumpWidget(_app(server,
          home: const _EnterLeaveHost(), owner: owner, overrides: overrides));
      await _settle(tester);
      await tester.tap(find.text('追蹤中'));
      await _settle(tester);
      await tester.tap(find.byKey(const ValueKey('leave')));
      await _settle(tester);
      expect(find.byType(PracticeCircleFeedScreen), findsNothing);
      await tester.tap(find.byKey(const ValueKey('enter')));
      await tester.pump();
      await tester.tap(find.text('追蹤中'));
      await tester.pump();
    }

    testWidgets('看過追蹤中、離開再回來：一點追蹤中就畫出上次的（不是骨架），頂端「更新中」；新的一頁 3 秒內回來就換上',
        (tester) async {
      final again = Completer<PracticeInvokeResponse>();
      final fake = server([
        _ok(fresh([post(keyA, '追蹤中上次的')])),
        again.future,
      ]);
      await visitLeaveReturn(tester, fake);

      expect(find.text('追蹤中上次的'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
          findsOneWidget);
      expect(followingCalls(fake), 2, reason: '回來照樣送一次正式開啟（同 main）');

      again.complete(_ok(fresh([
        post(keyN, '追蹤中新的'),
        post(keyA, '追蹤中上次的'),
      ])));
      await _settle(tester);
      expect(find.text('追蹤中新的'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
          findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsNothing);
    });

    // ── 記憶體裡的那一份跟手機快照一樣先停用按讚、私訊、「⋯」（#242 主審第 1 輪 P1-2、P1-3，Bruce 2026-12-20 改選）──
    // 共用的按讚、回報、靜音與私訊引用，換帳號那一瞬間會由新帳號送出（main 本來就有，另開 issue）；先畫的那一份不能按，
    // 就不會從它開始。她的貼文、server 開著私訊引用（私訊前要先查場次，最多等 2 秒）與回報、靜音。
    const keyH = 'g:$_her:2026-11-27:0';
    final dmOn = {...cacheOn, 'dmQuote': true};
    Map<String, Object?> herPost(String body) => {
          ..._post(key: keyH, author: _herAuthor(), body: body),
          'canLike': true,
        };
    final likeH = find.byKey(const ValueKey('circle-like-$keyH'));
    final dmH = find.byKey(const ValueKey('circle-dm-$keyH'));
    final moreH = find.byKey(const ValueKey('circle-post-more-$keyH'));

    /// 按讚、回報與靜音、私訊前查場次：一筆都沒有，也沒進私訊、沒開「⋯」。
    void expectNothingStarted(_FakeServer server) {
      expect(
        server.calls.where((c) => const {
              'practice_circle_like',
              'practice_circle_report',
              'practice_free_trial_status',
            }.contains(c['mode'])),
        isEmpty,
        reason: '沒有送出按讚、回報、靜音，也沒有查場次',
      );
      expect(find.textContaining('chat:'), findsNothing, reason: '沒有進私訊');
      expect(find.byKey(const ValueKey('circle-moderation-menu')), findsNothing,
          reason: '沒有打開「⋯」');
    }

    testWidgets('記憶體裡的那一份更新中：按讚、私訊、「⋯」跟手機快照一樣先停用，點了只跳「正在更新」，不送出、不查場次、不進私訊、不開選單',
        (tester) async {
      final fake = server(
        [
          _ok(fresh([herPost('她上次的那則')], features: dmOn))
        ],
        home: fresh([post(keyB, '首頁那則')], features: dmOn),
      );
      await visitLeaveReturn(tester, fake);
      expect(find.text('她上次的那則'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
          findsOneWidget);

      for (final button in [likeH, dmH, moreH]) {
        expect(button, findsOneWidget);
        ScaffoldMessenger.of(tester.element(button)).removeCurrentSnackBar();
        await tester.pump();
        await tester.tap(button, warnIfMissed: false);
        await tester.pump();
        expect(find.text(PracticeCircleFeedScreen.lockedUpdatingText),
            findsOneWidget);
      }
      await _settle(tester);
      expectNothingStarted(fake);
      await timeOutPending(tester);
    });

    for (final (name, button) in [('讚', likeH), ('私訊', dmH), ('「⋯」', moreH)]) {
      testWidgets('A 在記憶體那一份按著$name、還沒放開就換成 B：放開也不送出、不查場次、不進私訊、不開選單',
          (tester) async {
        final owner = StreamController<String?>()..add('user-a');
        addTearDown(owner.close);
        final fake = server(
          [
            _ok(fresh([herPost('A 上次看到的她')], features: dmOn))
          ],
          home: fresh([post(keyB, '首頁那則')], features: dmOn),
        );
        await visitLeaveReturn(tester, fake, owner: owner.stream);
        expect(find.text('A 上次看到的她'), findsOneWidget);

        final gesture = await tester.startGesture(tester.getCenter(button));
        owner.add('user-b');
        // 只把換帳號的事件送進去、不畫 frame：放開時按到的還是 A 那一份上的按鈕。
        await tester.idle();
        await gesture.up();
        await tester.idle();
        expectNothingStarted(fake);

        await _settle(tester);
        expect(find.text('A 上次看到的她'), findsNothing);
        expectNothingStarted(fake);
        await timeOutPending(tester);
      });
    }

    testWidgets('開關關著：離開再回來，追蹤中照舊先畫骨架、等正式開啟（同 main）', (tester) async {
      final cacheOff = {...cacheOn, 'feedCache': false};
      final fake = server(
        [
          _ok(fresh([post(keyA, '追蹤中上次的')], features: cacheOff))
        ],
        home: fresh([post(keyB, '首頁那則')], features: cacheOff),
      );
      await visitLeaveReturn(tester, fake);

      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsOneWidget);
      expect(find.text('追蹤中上次的'), findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
          findsNothing);
      await timeOutPending(tester);
    });

    testWidgets('滑過之後新的一頁才回來、有新貼文：追蹤中也出「有新動態」，點了換成新的、捲回最上面', (tester) async {
      final again = Completer<PracticeInvokeResponse>();
      final old = posts('追蹤中上次的');
      final fake = server([_ok(fresh(old)), again.future]);
      await visitLeaveReturn(tester, fake);

      await tester.drag(followingList(), const Offset(0, -300));
      await tester.pump();
      final scrolled =
          tester.state<ScrollableState>(followingList()).position.pixels;
      expect(scrolled, greaterThan(0));

      again.complete(_ok(fresh([
        post(keyN, '追蹤中新的'),
        for (final json in old.take(7)) json,
      ])));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsOneWidget);
      expect(find.text('追蹤中新的'), findsNothing, reason: '點了才換');
      expect(tester.state<ScrollableState>(followingList()).position.pixels,
          scrolled);

      await tester.tap(find.byKey(PracticeCircleFeedScreen.newerKey));
      await _settle(tester);
      expect(find.text('追蹤中新的'), findsOneWidget);
      expect(tester.state<ScrollableState>(followingList()).position.pixels, 0);
    });

    testWidgets('追蹤中先畫的那一份更新失敗：頂端「更新失敗，點一下重試」，按讚跟手機快照一樣先停用；重試讀到了就換上、捲回最上面，按讚照常',
        (tester) async {
      final retry = Completer<PracticeInvokeResponse>();
      final fake = server([
        _ok(fresh(posts('追蹤中上次的'))),
        const PracticeInvokeResponse(status: 500, data: {}),
        retry.future,
      ]);
      await visitLeaveReturn(tester, fake);
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey),
          findsOneWidget);
      expect(find.text('追蹤中上次的第 0 則'), findsOneWidget);
      const like = ValueKey('circle-like-c:pb_010:2026-11-10:0');
      await tester.tap(find.byKey(like), warnIfMissed: false);
      await tester.pump();
      expect(
          find.text(PracticeCircleFeedScreen.lockedFailedText), findsOneWidget);
      await _settle(tester);
      expect(likeCalls(fake), 0, reason: '更新失敗也先停用（#242 主審第 1 輪 P1-2）');

      await tester.drag(followingList(), const Offset(0, -300));
      await tester.pump();
      expect(tester.state<ScrollableState>(followingList()).position.pixels,
          greaterThan(0));

      await tester.tap(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey));
      await tester.pump();
      expect(followingCalls(fake), 3);
      retry.complete(_ok(fresh(posts('重試讀到的'))));
      await _settle(tester);
      expect(find.text('重試讀到的第 0 則'), findsOneWidget);
      expect(tester.state<ScrollableState>(followingList()).position.pixels, 0);

      await tester.tap(find.byKey(like));
      await _settle(tester);
      expect(likeCalls(fake), 1, reason: '換成新的一頁之後照常能按');
    });

    // ── 先畫的那一份過期了就不畫（#242 主審第 1 輪開開關之前第 2 項，Bruce 2026-12-21 選定只修先畫的那一份）────────
    const ready1 = PracticeDataAccess(
      status: PracticeDataStatus.ready,
      ownerId: 'user-1',
      generation: 1,
    );

    testWidgets('同一個帳號很快地登出又登入：新登入的第一頁回來之前畫骨架，不沿用登入之前畫的那一份', (tester) async {
      final owner = StreamController<String?>()..add('user-1');
      addTearDown(owner.close);
      final gate = _SwitchableDataGate(ready1);
      addTearDown(gate.close);
      final relogin = Completer<PracticeInvokeResponse>();
      final fake = server([
        _ok(fresh([post(keyA, '追蹤中上次的')])),
        Completer<PracticeInvokeResponse>().future,
        relogin.future,
      ]);
      await visitLeaveReturn(tester, fake, owner: owner.stream, overrides: [
        practiceDataGateProvider.overrideWithValue(gate),
      ]);
      expect(find.text('追蹤中上次的'), findsOneWidget);

      // 登出：資料關卡先整理（換世代）；馬上又登入同一個帳號，關卡整理完放行。
      gate.access = const PracticeDataAccess(
        status: PracticeDataStatus.syncing,
        generation: 2,
      );
      owner
        ..add(null)
        ..add('user-1');
      gate.access = const PracticeDataAccess(
        status: PracticeDataStatus.ready,
        ownerId: 'user-1',
        generation: 3,
      );
      await _settle(tester);
      expect(followingCalls(fake), 3, reason: '新登入照樣送正式開啟');
      expect(find.text('追蹤中上次的'), findsNothing, reason: '登入之前畫的那一份過期了');
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
          findsNothing);

      relogin.complete(_ok(fresh([post(keyN, '新登入讀到的')])));
      await _settle(tester);
      expect(find.text('新登入讀到的'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsNothing);
      await timeOutPending(tester);
    });

    testWidgets('資料關卡換過狀態（例如清過練習室資料）：已經畫出來的那一份馬上不畫；新的一頁回來整頁換，不出「有新動態」',
        (tester) async {
      final gate = _SwitchableDataGate(ready1);
      addTearDown(gate.close);
      final again = Completer<PracticeInvokeResponse>();
      final old = posts('追蹤中上次的');
      final fake = server([_ok(fresh(old)), again.future]);
      await visitLeaveReturn(tester, fake, overrides: [
        practiceDataGateProvider.overrideWithValue(gate),
      ]);
      expect(find.text('追蹤中上次的第 0 則'), findsOneWidget);
      await tester.drag(followingList(), const Offset(0, -300));
      await tester.pump();

      gate.access = const PracticeDataAccess(
        status: PracticeDataStatus.syncing,
        generation: 2,
      );
      await _settle(tester);
      expect(find.text('追蹤中上次的第 0 則'), findsNothing, reason: '馬上不畫');
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsOneWidget);

      gate.access = const PracticeDataAccess(
        status: PracticeDataStatus.ready,
        ownerId: 'user-1',
        generation: 3,
      );
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsOneWidget,
          reason: '關卡又放行了，過期的那一份照樣不畫');

      again.complete(_ok(fresh([
        post(keyN, '追蹤中新的'),
        for (final json in old.take(7)) json,
      ])));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsNothing);
      // 清單照 main 留著捲過的位置（同換帳號之後重讀），回到最上面看第一則。
      tester.state<ScrollableState>(followingList()).position.jumpTo(0);
      await tester.pump();
      expect(find.text('追蹤中新的'), findsOneWidget, reason: '整頁換成新的一頁');
      expect(followingCalls(fake), 2, reason: '只是重畫，沒有多讀');
    });

    // ── 先畫的那一份過期之後讀取失敗（#255 主審第 1 輪開開關之前第 2 項，Bruce 2026-12-22 選定一張 PR 修好）─────
    /// 資料關卡整理一次又放行（例如清過練習室資料）：先畫的那一份過期。
    void expireDrawn(_SwitchableDataGate gate) {
      gate.access = const PracticeDataAccess(
        status: PracticeDataStatus.syncing,
        generation: 2,
      );
      gate.access = const PracticeDataAccess(
        status: PracticeDataStatus.ready,
        ownerId: 'user-1',
        generation: 3,
      );
    }

    /// 錯誤提示與重試在，不是只剩骨架，也沒有「更新失敗」。
    void expectErrorWithRetry() {
      expect(find.byKey(PracticeCircleFeedScreen.errorKey), findsOneWidget,
          reason: '錯誤提示');
      expect(find.byKey(PracticeCircleFeedScreen.retryKey), findsOneWidget,
          reason: '重試按鈕');
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsNothing,
          reason: '不是只剩骨架');
      expect(
          find.byKey(PracticeCircleFeedScreen.snapshotFailedKey), findsNothing);
    }

    testWidgets('更新中清過練習室資料、新的一頁接著讀不到：出錯誤提示與重試，不是只剩骨架；點重試讀到就換上',
        (tester) async {
      final gate = _SwitchableDataGate(ready1);
      addTearDown(gate.close);
      final again = Completer<PracticeInvokeResponse>();
      final retry = Completer<PracticeInvokeResponse>();
      final fake = server([
        _ok(fresh([post(keyA, '追蹤中上次的')])),
        again.future,
        retry.future,
      ]);
      await visitLeaveReturn(tester, fake, overrides: [
        practiceDataGateProvider.overrideWithValue(gate),
      ]);
      expect(find.text('追蹤中上次的'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
          findsOneWidget);

      expireDrawn(gate);
      await _settle(tester);
      expect(find.text('追蹤中上次的'), findsNothing, reason: '過期了，馬上不畫');
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsOneWidget,
          reason: '新的一頁還在路上：骨架');

      again.complete(const PracticeInvokeResponse(status: 500, data: {}));
      await _settle(tester);
      expectErrorWithRetry();

      await tester.tap(find.byKey(PracticeCircleFeedScreen.retryKey));
      await tester.pump();
      expect(followingCalls(fake), 3, reason: '點重試讀一次');
      retry.complete(_ok(fresh([post(keyN, '重試讀到的')])));
      await _settle(tester);
      expect(find.text('重試讀到的'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.errorKey), findsNothing);
    });

    testWidgets('更新失敗、點重試還沒回來時清過練習室資料，重試又讀不到：出錯誤提示與重試，不是只剩骨架', (tester) async {
      final gate = _SwitchableDataGate(ready1);
      addTearDown(gate.close);
      final retry = Completer<PracticeInvokeResponse>();
      final last = Completer<PracticeInvokeResponse>();
      final fake = server([
        _ok(fresh([post(keyA, '追蹤中上次的')])),
        const PracticeInvokeResponse(status: 500, data: {}),
        retry.future,
        last.future,
      ]);
      await visitLeaveReturn(tester, fake, overrides: [
        practiceDataGateProvider.overrideWithValue(gate),
      ]);
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey),
          findsOneWidget);

      await tester.tap(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey));
      await tester.pump();
      expect(followingCalls(fake), 3);
      expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
          findsOneWidget,
          reason: '重試的期間照樣畫著（更新中）');

      expireDrawn(gate);
      await _settle(tester);
      expect(find.text('追蹤中上次的'), findsNothing, reason: '過期了，馬上不畫');

      retry.complete(const PracticeInvokeResponse(status: 500, data: {}));
      await _settle(tester);
      expectErrorWithRetry();

      await tester.tap(find.byKey(PracticeCircleFeedScreen.retryKey));
      await tester.pump();
      expect(followingCalls(fake), 4, reason: '點重試讀一次');
      last.complete(_ok(fresh([post(keyN, '重試讀到的')])));
      await _settle(tester);
      expect(find.text('重試讀到的'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.errorKey), findsNothing);
    });
  });

  // ── 空首頁的自動補查（「她們的動態」載入優化第 5 節、C04；PR-4）────────────────────
  group('空首頁的自動補查（載入優化第 5 節）', () {
    const checking = PracticeCircleFeedScreen.checkingKey;
    const empty = PracticeCircleFeedScreen.emptyKey;

    /// 第一頁確實是空的，server 排了補文：帶 7 秒的等待。
    _FakeServer waitingServer({
      FutureOr<PracticeInvokeResponse> Function(Map<String, dynamic> body)?
          pureRead,
    }) {
      final server = _FakeServer((body) => body['tab'] == 'following'
          ? _ok(_page([_post(body: '追蹤中的貼文')], readVersion: 2))
          : _ok(_page(const [], readVersion: 2, refreshAfterMs: 7000)));
      server.pureRead = pureRead ??
          (_) => _ok(_page([_post(body: '補查到的貼文')], readVersion: 2));
      return server;
    }

    /// App 的生命週期一步一步走（AppLifecycleListener 只收相鄰的轉換）。
    void lifecycle(WidgetTester tester, List<AppLifecycleState> states) {
      for (final state in states) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
    }

    testWidgets('C04：說「正在確認」；時間到了對同一個首頁純讀一次，有了就換成列表；之後不再讀',
        (tester) async {
      final server = waitingServer();
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(checking), findsOneWidget);
      expect(find.text('正在確認有沒有新動態…'), findsOneWidget);
      expect(find.byKey(empty), findsNothing);
      expect(find.byKey(_disclosure), findsOneWidget);

      await tester.pump(const Duration(milliseconds: 6800));
      expect(server.pureReadCalls, isEmpty, reason: '時間還沒到');
      await tester.pump(const Duration(milliseconds: 400));
      await _settle(tester);
      expect(server.pureReadCalls.single, {
        'mode': 'practice_circle_feed_read',
        'readVersion': 2,
        'tab': 'for_you',
      });
      expect(find.text('補查到的貼文'), findsOneWidget);
      expect(find.byKey(checking), findsNothing);

      await tester.pump(const Duration(seconds: 30));
      await _settle(tester);
      expect(server.pureReadCalls, hasLength(1), reason: '這次進來只補查一次');
      expect(server.circleCalls, hasLength(1));
    });

    testWidgets('C04：補查回來還是空的：回到一般的空畫面，不再等、不輪詢', (tester) async {
      final server = waitingServer(
        pureRead: (_) => _ok(_page(const [], readVersion: 2)),
      );
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      await tester.pump(const Duration(seconds: 8));
      await _settle(tester);
      expect(find.byKey(empty), findsOneWidget);
      expect(find.byKey(checking), findsNothing);
      await tester.pump(const Duration(seconds: 30));
      await _settle(tester);
      expect(server.pureReadCalls, hasLength(1));
    });

    testWidgets('C04：真正空白（沒帶等待）、舊版回應帶了等待、有游標：都不補查', (tester) async {
      for (final page in <Map<String, Object?>>[
        _page(const [], readVersion: 2),
        _page(const [], refreshAfterMs: 7000),
        _page(const [], nextCursor: 'c1', readVersion: 2, refreshAfterMs: 7000),
      ]) {
        final server = _FakeServer((body) => body['cursor'] == null
            ? _ok(page)
            : _ok(_page([_post(body: '下一頁的貼文')], readVersion: 2)));
        server.pureRead = (_) => _ok(_page([_post()], readVersion: 2));
        await tester.pumpWidget(_app(server));
        await _settle(tester);
        expect(find.byKey(checking), findsNothing, reason: '$page');
        await tester.pump(const Duration(seconds: 15));
        await _settle(tester);
        expect(server.pureReadCalls, isEmpty, reason: '$page');
        await tester.pumpWidget(const SizedBox.shrink());
      }
    });

    testWidgets('等的期間切分頁：取消；切回來是一般的空畫面，之後也不補查', (tester) async {
      final server = waitingServer();
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(checking), findsOneWidget);

      await tester.tap(find.text('追蹤中'));
      await _settle(tester);
      expect(find.text('追蹤中的貼文'), findsOneWidget);
      await tester.pump(const Duration(seconds: 15));
      await _settle(tester);
      expect(server.pureReadCalls, isEmpty);

      await tester.tap(find.text('為你推薦'));
      await _settle(tester);
      expect(find.byKey(empty), findsOneWidget);
      expect(find.byKey(checking), findsNothing);
      await tester.pump(const Duration(seconds: 15));
      await _settle(tester);
      expect(server.pureReadCalls, isEmpty);
    });

    testWidgets('等的期間下拉重整：取消，只有正式開啟；重整回來又帶等待也不再補查', (tester) async {
      final server = waitingServer();
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(checking), findsOneWidget);

      // 下拉重整走的就是這個（RefreshIndicator 的 onRefresh）。
      await tester
          .widget<RefreshIndicator>(find.byKey(const ValueKey('circle-refresh')))
          .onRefresh();
      await _settle(tester);
      expect(server.circleCalls, hasLength(2));
      expect(find.byKey(empty), findsOneWidget);
      await tester.pump(const Duration(seconds: 15));
      await _settle(tester);
      expect(server.pureReadCalls, isEmpty);
    });

    testWidgets('時間到了這一頁被蓋住（點進了串詳情）：不讀；回來是一般的空畫面', (tester) async {
      final server = waitingServer();
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(checking), findsOneWidget);

      GoRouter.of(tester.element(find.byType(PracticeCircleFeedScreen)))
          .push('/practice-moments/thread?key=x');
      await _settle(tester, 40);
      expect(find.text('thread:x'), findsOneWidget);
      await tester.pump(const Duration(seconds: 8));
      await _settle(tester);
      expect(server.pureReadCalls, isEmpty);

      GoRouter.of(tester.element(find.text('thread:x'))).pop();
      await _settle(tester, 40);
      expect(find.byKey(empty), findsOneWidget);
      expect(find.byKey(checking), findsNothing);
      await tester.pump(const Duration(seconds: 15));
      await _settle(tester);
      expect(server.pureReadCalls, isEmpty);
    });

    testWidgets('App 進背景：取消；回到前景也不補查', (tester) async {
      final server = waitingServer();
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(checking), findsOneWidget);

      lifecycle(tester, const [
        AppLifecycleState.inactive,
        AppLifecycleState.hidden,
      ]);
      await _settle(tester);
      lifecycle(tester, const [
        AppLifecycleState.inactive,
        AppLifecycleState.resumed,
      ]);
      await _settle(tester);
      expect(find.byKey(empty), findsOneWidget);
      await tester.pump(const Duration(seconds: 15));
      await _settle(tester);
      expect(server.pureReadCalls, isEmpty);
    });

    testWidgets('時間到了 App 不在前景（例如拉下通知中心）：不讀', (tester) async {
      final server = waitingServer();
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      lifecycle(tester, const [AppLifecycleState.inactive]);
      await tester.pump(const Duration(seconds: 8));
      await _settle(tester);
      expect(server.pureReadCalls, isEmpty);
      lifecycle(tester, const [AppLifecycleState.resumed]);
      await _settle(tester);
      expect(find.byKey(empty), findsOneWidget);
    });

    testWidgets('B06：補查遇到不支援：留在生活圈，不退回舊的動態、不記「生活圈不可用」', (tester) async {
      final server = waitingServer(pureRead: (_) => _invalidMode);
      await tester.pumpWidget(_app(server, home: const _EnterLeaveHost()));
      await _settle(tester);
      await tester.pump(const Duration(seconds: 8));
      await _settle(tester);
      expect(server.pureReadCalls, hasLength(1));
      expect(find.byType(PracticeMomentsScreen), findsNothing);
      expect(find.byKey(empty), findsOneWidget);
      expect(server.momentsCalls, 0);

      // 離開再進來：照樣走生活圈（沒有記下不可用），重新正式開啟。
      await tester.tap(find.byKey(const ValueKey('leave')));
      await _settle(tester);
      await tester.tap(find.byKey(const ValueKey('enter')));
      await _settle(tester);
      expect(find.byType(PracticeMomentsScreen), findsNothing);
      expect(server.circleCalls, hasLength(2));
      expect(server.momentsCalls, 0);
    });

    testWidgets('補查讀不到（500）：回到一般的空畫面，不跳錯誤', (tester) async {
      final server = waitingServer(
        pureRead: (_) =>
            const PracticeInvokeResponse(status: 500, data: {'error': 'x'}),
      );
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      await tester.pump(const Duration(seconds: 8));
      await _settle(tester);
      expect(server.pureReadCalls, hasLength(1));
      expect(find.byKey(empty), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.errorKey), findsNothing);
    });

    testWidgets('等的期間別的分頁晚回「沒有生活圈」、退回舊畫面：補查跟著停掉，時間到了什麼都不讀（#217 主審第 1 輪）',
        (tester) async {
      final forYou = Completer<PracticeInvokeResponse>();
      final following = Completer<PracticeInvokeResponse>();
      final server = _FakeServer(
        (body) => body['tab'] == 'following' ? following.future : forYou.future,
      );
      server.pureRead =
          (_) => _ok(_page([_post(body: '補查到的貼文')], readVersion: 2));
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      // 為你推薦還在路上就切到追蹤中又切回來：兩個分頁都在等。
      await tester.tap(find.text('追蹤中'));
      await _settle(tester);
      await tester.tap(find.text('為你推薦'));
      await _settle(tester);
      expect(server.circleCalls, hasLength(2));

      forYou.complete(
        _ok(_page(const [], readVersion: 2, refreshAfterMs: 7000)),
      );
      await _settle(tester);
      expect(find.byKey(checking), findsOneWidget);

      following.complete(_invalidMode);
      await _settle(tester);
      expect(find.byType(PracticeMomentsScreen), findsOneWidget);

      await tester.pump(const Duration(seconds: 15));
      await _settle(tester);
      expect(server.pureReadCalls, isEmpty);
      expect(server.circleCalls, hasLength(2));
    });
  });

  group('舊 server 相容（14.5）', () {
    testWidgets('新 mode 回 400 invalid_mode：退回舊的動態畫面；10 分鐘內再進來直接走舊畫面',
        (tester) async {
      final server = _FakeServer((_) => _invalidMode);
      await tester.pumpWidget(_app(server, home: const _EnterLeaveHost()));
      await _settle(tester);

      expect(find.byType(PracticeMomentsScreen), findsOneWidget);
      expect(server.momentsCalls, 1);
      expect(find.byKey(_disclosure), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.tabsKey), findsNothing);

      await tester.tap(find.byKey(const ValueKey('leave')));
      await _settle(tester);
      await tester.tap(find.byKey(const ValueKey('enter')));
      await _settle(tester);
      expect(find.byType(PracticeMomentsScreen), findsOneWidget);
      expect(server.circleCalls, hasLength(1), reason: '剛確認過沒有，不再多問一次');
      expect(server.momentsCalls, 2);
    });

    testWidgets('features.circle 不是 true：同樣退回舊畫面', (tester) async {
      final server =
          _FakeServer((_) => _ok(_page([_post()], circle: false)));
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byType(PracticeMomentsScreen), findsOneWidget);
      expect(find.text('排了四十分鐘的蔥油餅，老闆說今天最後一鍋'), findsNothing);
    });

    testWidgets('切到另一個分頁才遇到舊 server：同樣退回舊畫面', (tester) async {
      final server = _FakeServer((body) => body['tab'] == 'following'
          ? _invalidMode
          : _ok(_page([_post(body: '為你推薦的貼文')])));
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.text('為你推薦的貼文'), findsOneWidget);

      await tester.tap(find.text('追蹤中'));
      await _settle(tester);
      expect(find.byType(PracticeMomentsScreen), findsOneWidget);
      expect(find.text('為你推薦的貼文'), findsNothing);
    });
  });

  group('說明卡（3.5）', () {
    testWidgets('第一次進來跳說明卡（唯讀版的字）；按知道了記下版本，下次不再跳', (tester) async {
      final intro = InMemoryPracticeCircleIntroStore();
      final server = _FakeServer((_) => _ok(_page([_post()])));
      await tester.pumpWidget(_app(server, intro: intro, home: const _EnterLeaveHost()));
      await _settle(tester);
      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('circle-intro-sheet')), findsOneWidget);
      expect(find.text(kPracticeCircleIntroReadOnlyText), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('circle-intro-ok')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('circle-intro-sheet')), findsNothing);
      expect(await intro.seenVersion(), kPracticeCircleIntroReadOnlyVersion);

      await tester.tap(find.byKey(const ValueKey('leave')));
      await _settle(tester);
      await tester.tap(find.byKey(const ValueKey('enter')));
      await _settle(tester);
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('circle-intro-sheet')), findsNothing);
    });

    testWidgets('server 開了留言：用完整的字（第 2 版）；看過第 1 版的人會再看到一次（PR-8b）',
        (tester) async {
      final intro = InMemoryPracticeCircleIntroStore(
        seenVersion: kPracticeCircleIntroReadOnlyVersion,
      );
      final server = _FakeServer((_) => _ok(_page([_post()], replies: true)));
      await tester.pumpWidget(_app(server, intro: intro));
      await _settle(tester);
      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('circle-intro-sheet')), findsOneWidget);
      expect(find.text(kPracticeCircleIntroFullText), findsOneWidget);
      expect(find.text(kPracticeCircleIntroReadOnlyText), findsNothing);
      await tester.tap(find.byKey(const ValueKey('circle-intro-ok')));
      await tester.pumpAndSettle();
      expect(await intro.seenVersion(), kPracticeCircleIntroFullVersion);
    });

    testWidgets('看過該看的那一版就不跳：第 1 版＋留言沒開、第 2 版＋留言開或沒開', (tester) async {
      for (final (seen, replies) in [
        (kPracticeCircleIntroReadOnlyVersion, false),
        (kPracticeCircleIntroFullVersion, true),
        (kPracticeCircleIntroFullVersion, false),
      ]) {
        final intro = InMemoryPracticeCircleIntroStore(seenVersion: seen);
        final server =
            _FakeServer((_) => _ok(_page([_post()], replies: replies)));
        await tester.pumpWidget(_app(server, intro: intro));
        await _settle(tester);
        await tester.pumpAndSettle();
        expect(
          find.byKey(const ValueKey('circle-intro-sheet')),
          findsNothing,
          reason: '看過第 $seen 版、留言${replies ? '開了' : '沒開'}',
        );
        expect(await intro.seenVersion(), seen);
        await tester.pumpWidget(const SizedBox());
      }
    });

    testWidgets('滑掉也算看過', (tester) async {
      final intro = InMemoryPracticeCircleIntroStore();
      final server = _FakeServer((_) => _ok(_page([_post()])));
      await tester.pumpWidget(_app(server, intro: intro));
      await _settle(tester);
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('circle-intro-sheet')), findsOneWidget);

      await tester.tapAt(const Offset(10, 10));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('circle-intro-sheet')), findsNothing);
      expect(await intro.seenVersion(), kPracticeCircleIntroReadOnlyVersion);
    });

    testWidgets('退回舊畫面時不跳生活圈的說明卡', (tester) async {
      final intro = InMemoryPracticeCircleIntroStore();
      final server = _FakeServer((_) => _invalidMode);
      await tester.pumpWidget(_app(server, intro: intro));
      await _settle(tester);
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('circle-intro-sheet')), findsNothing);
      expect(await intro.seenVersion(), 0);
    });

    testWidgets('讀不到說明卡的記錄：這次先不跳，feed 照常', (tester) async {
      final intro = _FailingIntroStore(readFails: true);
      final server = _FakeServer((_) => _ok(_page([_post(body: '照常顯示')])));
      await tester.pumpWidget(_app(server, intro: intro));
      await _settle(tester);
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('circle-intro-sheet')), findsNothing);
      expect(find.text('照常顯示'), findsOneWidget);
      expect(intro.writes, 0);
      expect(tester.takeException(), isNull);
    });

    testWidgets('寫不進說明卡的記錄：卡片照樣關得掉，feed 照常（頂多下次再跳）', (tester) async {
      final intro = _FailingIntroStore(writeFails: true);
      final server = _FakeServer((_) => _ok(_page([_post(body: '照常顯示')])));
      await tester.pumpWidget(_app(server, intro: intro));
      await _settle(tester);
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('circle-intro-sheet')), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('circle-intro-ok')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('circle-intro-sheet')), findsNothing);
      expect(intro.writes, 1);
      expect(find.text('照常顯示'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });

  group('配圖', () {
    final viralUrl =
        '${AppConfig.supabaseUrl}/storage/v1/object/public/practice-moment-images/stock/v1/viral_01.webp';

    Widget tile(Map<String, Object?> json) => MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: CirclePostTile(
                post: CirclePost.fromJson(json)!,
                now: DateTime.now(),
                owner: 'user-1',
              ),
            ),
          ),
        );

    testWidgets('爆文的梗圖：載入中佔住 3:2；3:2 的框不包在圖片元件外面', (tester) async {
      await tester.pumpWidget(tile(_post(
        imageId: 'viral_01',
        imageUrl: viralUrl,
      )));
      expect(find.byType(CircleViralImage), findsOneWidget);
      final ratio = tester.widget<AspectRatio>(
        find.descendant(
          of: find.byType(CircleViralImage),
          matching: find.byType(AspectRatio),
        ),
      );
      expect(ratio.aspectRatio, 1.5, reason: '載入中的佔位是 3:2');
      // 包在最外層的話，載不出時會留下一塊空白（預審 P2）。
      expect(
        find.ancestor(
          of: find.byType(CachedNetworkImage),
          matching: find.byType(AspectRatio),
        ),
        findsNothing,
      );
    });

    testWidgets('爆文的梗圖載不出：整塊收掉（連上方間距），降級成純文字', (tester) async {
      await tester.pumpWidget(tile(_post(
        imageId: 'viral_01',
        imageUrl: viralUrl,
      )));
      final image = tester.widget<CachedNetworkImage>(
        find.byType(CachedNetworkImage),
      );
      final context = tester.element(find.byType(CachedNetworkImage));
      final error = image.errorWidget!(context, viralUrl, Exception('404'));
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.topLeft,
            child: SizedBox(width: 300, child: error),
          ),
        ),
      ));
      expect(tester.getSize(find.byWidget(error)).height, 0);
    });

    testWidgets('爆文的梗圖載好：3:2、整張顯示不裁切，點開看大圖', (tester) async {
      await tester.pumpWidget(tile(_post(
        imageId: 'viral_01',
        imageUrl: viralUrl,
      )));
      final image = tester.widget<CachedNetworkImage>(
        find.byType(CachedNetworkImage),
      );
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => image.imageBuilder!(
              context,
              MemoryImage(Uint8List.fromList(_transparentPng)),
            ),
          ),
        ),
      ));
      final ratio = tester.widget<AspectRatio>(find.byType(AspectRatio));
      expect(ratio.aspectRatio, 1.5);
      final picture = tester.widget<Image>(find.byType(Image));
      expect(picture.fit, BoxFit.contain, reason: '圖上有對白，不能裁切');

      await tester.tap(find.byKey(const ValueKey('circle-viral-image-loaded')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.byKey(const ValueKey('circle-image-viewer')), findsOneWidget);
    });

    testWidgets('爆文的梗圖依框寬解碼（載入優化 PR-11）：解碼寬＝框寬×裝置像素比、只給寬；點開大圖用原圖',
        (tester) async {
      addTearDown(tester.view.reset);
      tester.view.devicePixelRatio = 3;
      tester.view.physicalSize = const Size(393 * 3, 852 * 3);
      await tester.pumpWidget(tile(_post(
        imageId: 'viral_01',
        imageUrl: viralUrl,
      )));
      final image = tester.widget<CachedNetworkImage>(
        find.byType(CachedNetworkImage),
      );
      final frameWidth = tester
          .getSize(find.descendant(
            of: find.byType(CircleViralImage),
            matching: find.byType(AspectRatio),
          ))
          .width;
      expect(frameWidth, greaterThan(200), reason: '框是文字欄全寬');
      expect(image.memCacheWidth, (frameWidth * 3).round());
      expect(image.memCacheHeight, isNull, reason: '只給寬，高照原圖比例，不會變形');

      // 看大圖可以放大到 3 倍：用原圖，不照列表的框寬解碼。
      await tester.pumpWidget(MaterialApp(
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () => showCircleImageViewer(context, viralUrl),
            child: const Text('看大圖'),
          ),
        ),
      ));
      await tester.tap(find.text('看大圖'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      final viewer = tester.widget<CachedNetworkImage>(
        find.descendant(
          of: find.byKey(const ValueKey('circle-image-viewer')),
          matching: find.byType(CachedNetworkImage),
        ),
      );
      expect(viewer.memCacheWidth, isNull);
      expect(viewer.memCacheHeight, isNull);
    });

    testWidgets('不是本 app 的圖片網址：整張不畫（降級成純文字）', (tester) async {
      await tester.pumpWidget(tile(_post(
        imageId: 'viral_01',
        imageUrl: 'https://evil.example.com/viral_01.webp',
      )));
      expect(find.byType(CircleViralImage), findsNothing);
      expect(find.byType(CachedNetworkImage), findsNothing);
    });

    testWidgets('她的貼文照舊的規則：圖鑑照片配圖用 PracticeMomentImage', (tester) async {
      await tester.pumpWidget(tile(_post(
        author: _herAuthor(),
        imageId: 'moment_self_portrait',
      )));
      expect(find.byType(PracticeMomentImage), findsOneWidget);
      expect(find.byType(CircleViralImage), findsNothing);
      // 頭像 1 ＋ 配圖 1。
      expect(find.byType(PracticeGirlPhoto), findsNWidgets(2));
    });

    testWidgets('路人貼文沒有圖網址時，不拿 imageId 去畫圖鑑照片', (tester) async {
      await tester.pumpWidget(tile(_post(imageId: 'moment_self_portrait')));
      expect(find.byType(PracticeMomentImage), findsNothing);
      expect(find.byType(PracticeGirlPhoto), findsNothing);
    });
  });

  group('窄螢幕與放大字級', () {
    // 測試環境的字型每個字都是一個全形寬（數字也是），寬度比真機悲觀：這裡只驗
    // 「不會擠爆」與「名字優先」，真機的樣子看 visual_proof 的截圖。
    Future<({double name, double tag})> layout(
      WidgetTester tester, {
      required double width,
      required double scale,
    }) async {
      await tester.binding.setSurfaceSize(Size(width, 640));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(MaterialApp(
        home: MediaQuery(
          data: MediaQueryData(
            size: Size(width, 640),
            textScaler: TextScaler.linear(scale),
          ),
          child: Scaffold(
            body: SingleChildScrollView(
              child: CirclePostTile(
                post: CirclePost.fromJson(_post(
                  author: _passerbyAuthor(displayName: '荒謬廢文王'),
                  topicTag: '公共議題與生活政治',
                  ago: const Duration(hours: 20),
                ))!,
                now: DateTime.now(),
                owner: 'user-1',
              ),
            ),
          ),
        ),
      ));
      expect(tester.takeException(), isNull, reason: '不能 overflow');
      return (
        name: tester.getSize(find.text('荒謬廢文王')).width,
        tag: tester.getSize(find.text('公共議題與生活政治')).width,
      );
    }

    testWidgets('320 pt 寬、1.4 倍字：長的話題名不會擠爆，先截斷的是標籤不是名字',
        (tester) async {
      final widths = await layout(tester, width: 320, scale: 1.4);
      expect(widths.name, greaterThan(widths.tag));
    });

    testWidgets('一般手機寬度：名字完整顯示，標籤截斷', (tester) async {
      final widths = await layout(tester, width: 375, scale: 1);
      // 測試字型一個字 15 pt：五個字的名字完整放得下。
      expect(widths.name, greaterThanOrEqualTo(5 * 15));
      expect(widths.tag, lessThan(9 * 12), reason: '九個字的標籤被截斷');
    });
  });
}

/// 1×1 透明 PNG（只拿來餵 imageBuilder，不在乎畫出什麼）。
const List<int> _transparentPng = [
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00,
  0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];
