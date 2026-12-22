// 生活圈的回報與靜音（規格 8.5 末的 PR-7d、PR-7f 定案；App 在 PR-8d）。
//
// 這幾條釘的是回報與靜音「安靜地錯」的形狀：
// - server 沒開（旗標關著、舊 server）卻出現「⋯」或「已靜音」；回報或靜音的 429 當成付費牆；
//   回應少一個欄位卻當成成功；只有 PR-7d 的 server 回的 400 `invalid_report_request` 讓「已靜音」
//   頁一直要人重試。
// - 選「頭像像真實人物」卻回報那一則（應該回報帳號）；靜音沒先確認；按了取消也送出。
// - 靜音失敗卻把那一則拿掉；成功了卻還留在動態、串詳情、個人頁或活動頁；靜音的話題還在熱門裡。
// - 等的期間換了帳號：前一個帳號的結果寫進新帳號，或跳出提示。
// - 「已靜音」頁取消失敗卻把那一列拿掉；換帳號時顯示前一個帳號的清單。
//
// 只換掉最外層的網路呼叫與登入身分；中間的 provider、notifier、API 對應都是產品程式碼。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:vibesync/app/routes.dart'
    show buildPracticeCircleProfileScreen, buildPracticeCircleThreadScreen;
import 'package:vibesync/core/theme/app_theme.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_activity_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_activity_unread_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_moderation_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_intro_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_circle_backup_read.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_activity.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/presentation/circle_navigation.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_activity_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_feed_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_muted_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_profile_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_thread_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_activity_bell.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_moderation_menu.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_reply_composer.dart'
    show CircleReplyClosedBar, CircleReplyComposer;
import 'package:vibesync/shared/widgets/ai_data_sharing_consent.dart';

const _her = 'practice_girl_001';
const _postA = 'c:pb_002:2026-12-05:0';
const _postB = 'c:pb_003:2026-12-05:0';
const _postC = 'c:pb_004:2026-12-05:0';
const _herPost = 'g:$_her:2026-12-05:0';

String _ago(Duration ago) =>
    DateTime.now().toUtc().subtract(ago).toIso8601String();

String _now() => DateTime.now().toUtc().toIso8601String();

/// 分支節點的鍵：`u:{小寫 UUID}`。
String _node(int i) {
  final hex = i.toRadixString(16);
  return 'u:${hex.padLeft(8, '0')}-0000-4000-8000-${hex.padLeft(12, '0')}';
}

Map<String, Object?> _passerby(String id, String name) => {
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

Map<String, Object?> _mimi() => _passerby('pb_002', '米米');
Map<String, Object?> _kai() => _passerby('pb_003', '阿凱');
Map<String, Object?> _fish() => _passerby('pb_004', '小魚');

Map<String, Object?> _herAuthor() => {
      'kind': 'her',
      'id': _her,
      'displayName': '她本人',
      'handle': null,
      'avatar': null,
      'canDm': true,
      'simulated': true,
    };

Map<String, Object?> _comment(
  String postKey,
  int n,
  Map<String, Object?> author, {
  int? parentN,
}) =>
    {
      'key': '$postKey#w0.$n',
      'n': n,
      'parentN': parentN,
      'author': author,
      'body': '${author['displayName']}的第 $n 則留言',
      'postedAt': _ago(Duration(minutes: 90 - n)),
      'likes': 0,
      'likedByMe': false,
    };

Map<String, Object?> _post(
  String key,
  Map<String, Object?> author, {
  String? topicCode = 'D01',
  String? topicTag = '美食',
  List<Object?> preview = const [],
  bool canReply = false,
}) =>
    {
      'kind': 'post',
      'key': key,
      'author': author,
      'postedAt': _ago(const Duration(hours: 2)),
      'body': '${author['displayName']}的貼文',
      'imageUrl': null,
      'imageId': null,
      'topicCode': topicCode,
      'topicTag': topicTag,
      'counts': {'likes': 3, 'replies': preview.length},
      'likedByMe': false,
      'canLike': false,
      'canReply': canReply,
      'thread': {'status': 'ready', 'preview': preview, 'myBranchCount': 0},
    };

Map<String, Object?> _features({bool reports = true, bool replies = false}) => {
      'circle': true,
      'likes': false,
      'replies': replies,
      'reports': reports,
      'dmQuote': false,
    };

/// 動態的預設三則：米米（美食，預覽有阿凱的留言）、阿凱（美食）、小魚（運動）。
List<Object?> _feedItems() => [
      _post(_postA, _mimi(), preview: [_comment(_postA, 1, _kai())]),
      _post(_postB, _kai()),
      _post(_postC, _fish(), topicCode: 'D12', topicTag: '運動'),
    ];

const _trending = [
  {'topic': 'D01', 'label': '美食'},
  {'topic': 'D12', 'label': '運動'},
];

Map<String, Object?> _feedPage({
  List<Object?>? items,
  List<Object?> trending = _trending,
  bool reports = true,
}) =>
    {
      'items': items ?? _feedItems(),
      'nextCursor': null,
      'trending': trending,
      'features': _features(reports: reports),
      'serverNow': _now(),
    };

/// 你的分支裡的一則：[mine] 是你的回覆，不然是 AI 給你的回覆。
Map<String, Object?> _branchNode(
  int i, {
  required String parentKey,
  required bool mine,
  Map<String, Object?>? author,
  Map<String, Object?>? likedBy,
}) =>
    {
      'key': _node(i),
      'parentKey': parentKey,
      'mine': mine,
      'author': mine ? null : (author ?? _fish()),
      'body': mine ? '我的第 $i 則' : 'AI 的第 $i 則',
      'postedAt': _ago(Duration(minutes: 60 - i)),
      'likes': likedBy == null ? 0 : 1,
      'likedByMe': false,
      'likedBy': likedBy,
    };

Map<String, Object?> _threadBody({
  Map<String, Object?>? post,
  List<Object?>? comments,
  List<Object?> myBranch = const [],
  bool reports = true,
  bool replies = true,
}) =>
    {
      'post': post ?? _post(_postA, _mimi(), canReply: true),
      'comments': comments ??
          [
            _comment(_postA, 1, _kai()),
            _comment(_postA, 2, _fish(), parentN: 1),
            _comment(_postA, 3, _fish()),
          ],
      'myBranch': myBranch,
      'features': _features(reports: reports, replies: replies),
      'serverNow': _now(),
    };

/// 個人頁的一頁。[muted] 是 null 時不帶（回報與靜音的旗標關著）。
Map<String, Object?> _profileBody({
  Map<String, Object?>? author,
  bool? muted = false,
  String tab = 'posts',
  List<Object?>? items,
}) =>
    {
      'profile': {
        'author': author ?? _mimi(),
        'bio': '台北人，喜歡烤吐司',
        'followers': 12,
        if (muted != null) 'muted': muted,
      },
      'tab': tab,
      'items': items ??
          (tab == 'posts'
              ? [
                  _post(_postA, author ?? _mimi(),
                      preview: [_comment(_postA, 1, _kai())]),
                ]
              : const []),
      'nextCursor': null,
      'serverNow': _now(),
    };

/// 回覆分頁的一則：[commentAuthor] 留在 [postAuthor] 的貼文底下。
Map<String, Object?> _profileReply(
  String postKey,
  int n,
  Map<String, Object?> commentAuthor,
  Map<String, Object?> postAuthor,
) =>
    {
      'kind': 'reply',
      'comment': _comment(postKey, n, commentAuthor),
      'post': {
        'key': postKey,
        'author': postAuthor,
        'body': '${postAuthor['displayName']}的貼文',
        'postedAt': _ago(const Duration(hours: 1)),
      },
    };

/// 活動頁的一筆：[author] 回了你。
Map<String, Object?> _activityItem(int i, Map<String, Object?> author) => {
      'key': _node(i),
      'kind': 'reply',
      'author': author,
      'body': '${author['displayName']}回你的第 $i 則',
      'postKey': _postA,
      'postAuthor': _mimi(),
      'target': {'key': _node(100 + i), 'body': '我的第 $i 則'},
      'at': _ago(Duration(hours: i)),
      'unread': false,
    };

Map<String, Object?> _activityPage(List<Object?> items) => {
      'items': items,
      'nextCursor': null,
      'seen': true,
      'features': _features(replies: true),
      'serverNow': _now(),
    };

Map<String, Object?> _muteList({
  List<Object?>? authors,
  List<Object?>? topics,
}) =>
    {
      'authors': authors ?? [_mimi(), _kai()],
      'topics': topics ??
          const [
            {'topic': 'D12', 'label': '運動'},
          ],
    };

PracticeInvokeResponse _ok(Object? data) =>
    PracticeInvokeResponse(status: 200, data: data);

PracticeInvokeResponse _error(int status, String error) =>
    PracticeInvokeResponse(status: status, data: {'error': error});

const _reported = {'reported': true, 'duplicate': false, 'capped': false};

/// 留言送出了（PR-7b 的回應）。
PracticeInvokeResponse _posted(Map<String, dynamic> body) => _ok({
      'posted': true,
      'capped': false,
      'replyKey': 'u:${body['replyId']}',
      'quota': {
        'used': 1,
        'limit': 10,
        'resetsAt':
            DateTime.now().toUtc().add(const Duration(hours: 6)).toIso8601String(),
      },
    });

typedef _Respond = FutureOr<PracticeInvokeResponse> Function(
  Map<String, dynamic> body,
);

/// 假的 practice-chat：圖鑑、動態、串詳情、個人頁、活動頁、回報與靜音。每一次呼叫都記下來。
class _Server {
  _Server({
    _Respond? feed,
    _Respond? thread,
    _Respond? profile,
    _Respond? activity,
    _Respond? report,
    _Respond? mute,
    _Respond? listMutes,
    _Respond? reply,
    Set<String>? collection,
  })  : feed = feed ?? ((_) => _ok(_feedPage())),
        thread = thread ?? ((_) => _ok(_threadBody())),
        profile = profile ?? ((_) => _ok(_profileBody())),
        activity = activity ?? ((_) => _ok(_activityPage(const []))),
        report = report ?? ((_) => _ok(_reported)),
        mute = mute ??
            ((body) =>
                _ok({'muted': body['muted'], 'changed': true, 'capped': false})),
        listMutes = listMutes ?? ((_) => _ok(_muteList())),
        reply = reply ?? _posted,
        collection = collection ?? const <String>{};

  _Respond feed;
  _Respond thread;
  _Respond profile;
  _Respond activity;
  _Respond report;
  _Respond mute;
  _Respond listMutes;
  _Respond reply;
  final Set<String> collection;
  final List<Map<String, dynamic>> calls = [];

  /// 現在登入的是誰（換帳號的測試接上 [_Accounts]）：每一次呼叫記下送出時是誰（[callAccounts]，#243）。
  String? Function()? signedIn;
  final List<String?> callAccounts = [];

  /// 首頁太慢或失敗時的備援讀取：這裡一律連不上。
  Future<PracticeInvokeResponse> invokeBackup(
    String functionName, {
    required Map<String, dynamic> body,
  }) async =>
      throw StateError('backup offline');

  List<Map<String, dynamic>> callsOf(String mode) =>
      calls.where((c) => c['mode'] == mode).toList();

  List<Map<String, dynamic>> get replyCalls => callsOf('practice_circle_reply');

  /// `practice_circle_report` 的某一個動作。
  List<Map<String, dynamic>> actionCalls(String action) => calls
      .where((c) =>
          c['mode'] == 'practice_circle_report' && c['action'] == action)
      .toList();

  /// `practice_circle_report` 的某一個動作，每一次送出時登入的是誰（同 [actionCalls] 的順序）。
  List<String?> actionAccounts(String action) => [
        for (var i = 0; i < calls.length; i++)
          if (calls[i]['mode'] == 'practice_circle_report' &&
              calls[i]['action'] == action)
            callAccounts[i],
      ];

  Future<PracticeInvokeResponse> invoke(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    calls.add(body);
    callAccounts.add(signedIn?.call());
    switch (body['mode']) {
      case 'practice_collection':
        return _ok({'profileIds': collection.toList()});
      case 'practice_circle_feed':
        return feed(body);
      case 'practice_circle_thread':
        return thread(body);
      case 'practice_circle_profile':
        return profile(body);
      case 'practice_circle_activity':
        return activity(body);
      case 'practice_circle_reply':
        return reply(body);
      case 'practice_circle_report':
        switch (body['action']) {
          case 'report':
            return report(body);
          case 'mute':
            return mute(body);
          case 'list_mutes':
            return listMutes(body);
        }
        return _error(400, 'invalid_report_request');
    }
    return _error(400, 'invalid_mode');
  }
}

/// 一個個手動放行的回應：驗等待中的狀態與回來的先後。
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

/// [owner]（預設 user-1）剛讀到的首頁：有咪咪的一則，存的時候開著回報與靜音。
PracticeCircleFeedSnapshot _mimiSnapshot({String owner = 'user-1'}) =>
    PracticeCircleFeedSnapshot(
      owner: owner,
      savedAt: DateTime.now(),
      items: [_postOf(_post(_postA, _mimi()))],
      features: const CircleFeatures(
        circle: true,
        reports: true,
        feedCache: true,
      ),
    );

/// 「她們的動態」首頁的手機快照（PR-10b 之二）：一開始存著 user-1 剛存的一份（[_mimiSnapshot]；[empty] 是 true 時
/// 什麼都沒存）。數要求了幾次清除，與靜音之後記了幾次「下次開 App 先整盒清」；[hang] 是 true 時，存、刪與記的那一步
/// 都一直不回來（手機儲存卡住）。
class _SnapshotStore extends InMemoryPracticeCircleFeedSnapshotStore {
  _SnapshotStore({this.hang = false, bool empty = false})
      : super(empty ? null : encodePracticeCircleFeedSnapshot(_mimiSnapshot()));

  final bool hang;
  int clears = 0;
  int notes = 0;

  /// user-1 現在讀得到那一份。
  bool get usable => read(owner: 'user-1', now: DateTime.now()) != null;

  @override
  Future<void> clear() {
    clears++;
    return super.clear();
  }

  @override
  Future<void> putRaw(String key, Object value) async {
    if (hang) await Completer<void>().future;
    await super.putRaw(key, value);
  }

  @override
  Future<void> deleteRaw(String key) async {
    if (hang) await Completer<void>().future;
    await super.deleteRaw(key);
  }

  @override
  Future<void>? noteClearOnNextOpen() {
    notes++;
    return hang ? Completer<void>().future : null;
  }
}

/// 這次登入已經從動態的第一頁知道留言、回報與靜音都開著（直接打開「已靜音」頁的測試用；動態的
/// 第一頁讀回來照樣蓋過去）。只放第一個登入的帳號：換帳號之後照產品程式碼變回不知道（同活動頁的
/// 測試）。
class _FeaturesKnownUnread extends PracticeCircleActivityUnreadNotifier {
  /// 放過了沒有：同一個 notifier 換帳號時會再跑一次 build。
  bool _seeded = false;

  @override
  CircleActivityUnreadState build() {
    final state = super.build();
    if (state.owner == null || _seeded) return state;
    _seeded = true;
    return CircleActivityUnreadState(
      owner: state.owner,
      replies: true,
      reports: true,
    );
  }
}

/// 每個登入的帳號一登入就知道留言、回報與靜音都開著（測換帳號之後馬上讀新帳號的「已靜音」清單，#243）。
class _FeaturesKnownForEveryone extends PracticeCircleActivityUnreadNotifier {
  @override
  CircleActivityUnreadState build() {
    final state = super.build();
    if (state.owner == null) return state;
    return CircleActivityUnreadState(
      owner: state.owner,
      replies: true,
      reports: true,
    );
  }
}

/// 首頁的正式開啟失敗之後馬上送備援（不等那 1 秒）。
const CircleBackupReadTiming _noFailurePause = (
  slowAfter: Duration(seconds: 4),
  failurePause: Duration.zero,
);

ProviderContainer _container(
  _Server server, {
  Stream<String?>? owner,
  Duration? timeout,
  bool knowFeatures = true,
  PracticeCircleFeedSnapshotStore? snapshots,
}) {
  final container = ProviderContainer(overrides: [
    practiceCollectionOwnerProvider.overrideWith(
      (ref) => owner ?? Stream<String?>.value('user-1'),
    ),
    practiceChatApiServiceProvider.overrideWithValue(
      PracticeChatApiService(
        invoker: server.invoke,
        backupInvoker: server.invokeBackup,
      ),
    ),
    practiceCircleBackupReadTimingProvider.overrideWithValue(_noFailurePause),
    // 首頁的手機快照：一律用記憶體版，不碰 Hive（同動態的測試）。
    practiceCircleFeedSnapshotStoreProvider.overrideWithValue(
      snapshots ?? InMemoryPracticeCircleFeedSnapshotStore(),
    ),
    if (timeout != null)
      circleModerationRequestTimeoutProvider.overrideWithValue(timeout),
    if (knowFeatures)
      practiceCircleActivityUnreadProvider
          .overrideWith(_FeaturesKnownUnread.new),
  ]);
  addTearDown(container.dispose);
  return container;
}

/// 共用的靜音狀態，等登入者讀到（有畫面在看）。
Future<PracticeCircleModerationNotifier> _moderation(
  ProviderContainer c, {
  String? owner = 'user-1',
}) async {
  c.listen(practiceCircleModerationProvider, (_, __) {});
  await c.read(practiceCollectionOwnerProvider.future);
  await pumpEventQueue();
  expect(c.read(practiceCircleModerationProvider).owner, owner);
  return c.read(practiceCircleModerationProvider.notifier);
}

CircleModerationState _state(ProviderContainer c) =>
    c.read(practiceCircleModerationProvider);

const _mimiTarget = CircleMuteTarget.author('pb_002');
const _kaiTarget = CircleMuteTarget.author('pb_003');
const _sportTarget = CircleMuteTarget.topic('D12');

CircleAuthor _authorOf(Map<String, Object?> raw) => CircleAuthor.fromJson(raw)!;

CirclePost _postOf(Map<String, Object?> raw) => CirclePost.fromJson(raw)!;

/// 這次靜音了 [targets] 的狀態（測過濾用）。
CircleModerationState _muting(Iterable<CircleMuteTarget> targets) =>
    CircleModerationState(
      owner: 'user-1',
      overrides: {for (final target in targets) target: true},
    );

Widget _app(
  _Server server, {
  String location = '/',
  Stream<String?>? owner,
  bool knowFeatures = true,
  PracticeCircleFeedSnapshotStore? snapshots,
}) {
  final router = GoRouter(
    initialLocation: location,
    routes: [
      GoRoute(
        path: '/',
        // 給了首頁的手機快照：知道是誰登入之後才打開動態（[_OwnerReadyFeed]）。
        builder: (_, __) => snapshots == null
            ? const PracticeCircleFeedScreen()
            : const _OwnerReadyFeed(),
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
        path: circleActivityLocation,
        builder: (_, __) => const PracticeCircleActivityScreen(),
      ),
      GoRoute(
        path: circleMutedLocation,
        builder: (_, __) => const PracticeCircleMutedScreen(),
      ),
      GoRoute(
        path: '/practice-chat',
        builder: (_, state) => Scaffold(
          body: Text('chat:${state.uri.queryParameters['profileId']}'),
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
      practiceCircleBackupReadTimingProvider.overrideWithValue(_noFailurePause),
      practiceCircleFeedSnapshotStoreProvider.overrideWithValue(
        snapshots ?? InMemoryPracticeCircleFeedSnapshotStore(),
      ),
      practiceCircleIntroStoreProvider.overrideWithValue(
        InMemoryPracticeCircleIntroStore(
          seenVersion: kPracticeCircleIntroFullVersion,
        ),
      ),
      if (knowFeatures)
        practiceCircleActivityUnreadProvider
            .overrideWith(_FeaturesKnownUnread.new),
    ],
    child: MaterialApp.router(routerConfig: router),
  );
}

/// 知道是誰登入之後才打開動態（同 App 從圖鑑點進來；首頁的手機快照要先知道是誰才畫，載入優化 PR-10b）。
class _OwnerReadyFeed extends ConsumerWidget {
  const _OwnerReadyFeed();

  @override
  Widget build(BuildContext context, WidgetRef ref) =>
      ref.watch(practiceCollectionOwnerProvider).hasValue
          ? const PracticeCircleFeedScreen()
          : const SizedBox.shrink();
}

/// 高一點的畫面：動態的三則與選單一次放得下。
void _tallScreen(WidgetTester tester) {
  tester.view.physicalSize = const Size(800, 1600);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
}

/// 只放一個打開「⋯」選單的按鈕，用 App 的深色主題：量選單本身放不放得下。
Widget _menuHost(_Server server, CircleModerationSubject subject) {
  return ProviderScope(
    overrides: [
      practiceCollectionOwnerProvider.overrideWith(
        (ref) => Stream<String?>.value('user-1'),
      ),
      practiceChatApiServiceProvider.overrideWithValue(
        PracticeChatApiService(invoker: server.invoke),
      ),
      practiceCircleFeedSnapshotStoreProvider.overrideWithValue(
        InMemoryPracticeCircleFeedSnapshotStore(),
      ),
    ],
    child: MaterialApp(
      theme: AppTheme.darkTheme,
      home: Scaffold(
        body: Consumer(
          builder: (context, ref, _) {
            // 同畫面：一直看著共用的靜音狀態。
            ref.watch(practiceCircleModerationProvider);
            return Center(
              child: TextButton(
                key: const ValueKey('open-menu'),
                onPressed: () =>
                    showCircleModerationMenu(context, ref, subject),
                child: const Text('⋯'),
              ),
            );
          },
        ),
      ),
    ),
  );
}

/// 生活圈留言的同意（規格 12.1）：[granted] 是 false 時第一次送出會先問。
void _consent({required bool granted}) {
  AiDataSharingConsent.debugUserIdOverride = () => 'user-1';
  addTearDown(() => AiDataSharingConsent.debugUserIdOverride = null);
  SharedPreferences.setMockInitialValues({
    if (granted) '${AiDataSharingConsent.circleReplyConsentKey}::user-1': true,
  });
}

/// 回覆框裡的字。
String _draft(WidgetTester tester) => tester
    .widget<TextField>(find.byKey(CircleReplyComposer.fieldKey))
    .controller!
    .text;

/// 點那一則的「回覆」，在回覆框打字。
Future<void> _replyTo(WidgetTester tester, String entryKey, String text) async {
  final reply = _key('circle-reply-to-$entryKey');
  await tester.ensureVisible(reply);
  await tester.pump();
  await tester.tap(reply);
  await _settle(tester);
  expect(find.byKey(CircleReplyComposer.targetKey), findsOneWidget);
  await tester.enterText(find.byKey(CircleReplyComposer.fieldKey), text);
  await tester.pump();
}

/// 收起畫面下方的提示：它蓋在回覆框上面，按不到送出。
Future<void> _dismissSnack(WidgetTester tester) async {
  ScaffoldMessenger.of(tester.element(find.byType(CircleReplyComposer)))
      .removeCurrentSnackBar();
  await _settle(tester);
}

/// 讓假 server 的回應（microtask）跑完、選單與確認窗的動畫跑完。
Future<void> _settle(WidgetTester tester, [int frames = 12]) async {
  for (var i = 0; i < frames; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

ProviderContainer _containerOf(WidgetTester tester) =>
    ProviderScope.containerOf(tester.element(find.byType(Scaffold).first));

Finder _key(String value) => find.byKey(ValueKey(value));

const _menuKey = ValueKey('circle-moderation-menu');
const _reportItem = ValueKey('circle-moderation-report');
const _muteItem = ValueKey('circle-moderation-mute');
const _unmuteItem = ValueKey('circle-moderation-unmute');
const _muteTopicItem = ValueKey('circle-moderation-mute-topic');
const _confirmKey = ValueKey('circle-mute-confirm');
const _confirmOk = ValueKey('circle-mute-ok');
const _confirmCancel = ValueKey('circle-mute-cancel');

/// 點「⋯」，等選單打開。
Future<void> _openMenu(WidgetTester tester, Finder more) async {
  await tester.ensureVisible(more);
  await tester.tap(more);
  await _settle(tester);
  expect(find.byKey(_menuKey), findsOneWidget);
}

/// 選單上那一列的字。
String _itemLabel(WidgetTester tester, ValueKey<String> key) => tester
    .widget<Text>(find.descendant(
      of: find.byKey(key),
      matching: find.byType(Text),
    ))
    .data!;

bool _itemEnabled(WidgetTester tester, ValueKey<String> key) => tester
    .widget<ListTile>(find.descendant(
      of: find.byKey(key),
      matching: find.byType(ListTile),
    ))
    .enabled;

/// 畫面下方跳出的那一句。
Finder _snack(String text) =>
    find.descendant(of: find.byType(SnackBar), matching: find.text(text));

Future<void> _tapKey(WidgetTester tester, ValueKey<String> key) async {
  await tester.tap(find.byKey(key));
  await _settle(tester);
}

/// 從選單選「回報」，再選原因。
Future<void> _report(
  WidgetTester tester,
  Finder more,
  CircleReportReason reason,
) async {
  await _openMenu(tester, more);
  await _tapKey(tester, _reportItem);
  expect(find.byKey(const ValueKey('circle-report-reasons')), findsOneWidget);
  await _tapKey(
    tester,
    ValueKey('circle-report-reason-${reason.wireName}'),
  );
}

void main() {
  group('entity', () {
    test('features.reports 只認 true；沒帶、字串都是 false', () {
      expect(CircleFeatures.fromJson(_features()).reports, isTrue);
      expect(CircleFeatures.fromJson(_features(reports: false)).reports, isFalse);
      expect(
        CircleFeatures.fromJson({..._features(), 'reports': 'true'}).reports,
        isFalse,
      );
      final without = Map<String, Object?>.of(_features())..remove('reports');
      expect(CircleFeatures.fromJson(without).reports, isFalse);
      expect(CircleFeatures.fromJson(null).reports, isFalse);
    });

    test('個人頁的 muted：bool 照收；沒帶或不是 bool 是 null（不知道）', () {
      CircleProfileCard card(Object? muted, {bool include = true}) =>
          CircleProfileCard.fromJson({
            'author': _mimi(),
            'bio': null,
            'followers': 1,
            if (include) 'muted': muted,
          })!;
      expect(card(true).muted, isTrue);
      expect(card(false).muted, isFalse);
      expect(card(null, include: false).muted, isNull);
      expect(card('true').muted, isNull);
      expect(card(1).muted, isNull);
    });

    test('已靜音清單：照 server 的順序；壞的一筆只丟那一筆，重複的留第一筆', () {
      final list = CircleMuteList.fromJson({
        'authors': [
          _kai(),
          {'kind': 'passerby', 'id': 'pb_009'},
          _mimi(),
          {..._kai(), 'displayName': '阿凱二號'},
          'junk',
          _herAuthor(),
        ],
        'topics': [
          {'topic': 'D12', 'label': '運動'},
          {'topic': 'D01'},
          {'topic': 'D01', 'label': '美食'},
          {'topic': 'D12', 'label': '運動二號'},
          null,
        ],
      })!;
      expect(list.authors.map((a) => a.id), ['pb_003', 'pb_002', _her]);
      expect(list.authors.first.displayName, '阿凱', reason: '重複的留第一筆');
      expect(list.topics.map((t) => t.topic), ['D12', 'D01']);
      expect(list.topics.first.label, '運動');
      expect(list.isEmpty, isFalse);

      final withoutKai = list.withoutAuthor('pb_003');
      expect(withoutKai.authors.map((a) => a.id), ['pb_002', _her]);
      expect(withoutKai.topics, same(list.topics));
      final withoutSport = list.withoutTopic('D12');
      expect(withoutSport.topics.map((t) => t.topic), ['D01']);
      expect(withoutSport.authors, same(list.authors));
      expect(
        withoutKai
            .withoutAuthor('pb_002')
            .withoutAuthor(_her)
            .withoutTopic('D12')
            .withoutTopic('D01')
            .isEmpty,
        isTrue,
      );
    });

    test('已靜音清單：authors 或 topics 不是陣列就整份壞掉', () {
      expect(CircleMuteList.fromJson({'authors': [], 'topics': []})!.isEmpty,
          isTrue);
      for (final raw in <Map<Object?, Object?>>[
        {'authors': null, 'topics': []},
        {'authors': [], 'topics': null},
        {'authors': {}, 'topics': []},
        {'topics': []},
        {'authors': []},
      ]) {
        expect(CircleMuteList.fromJson(raw), isNull, reason: '$raw');
      }
    });

    test('靜音對象：帳號與話題就算值一樣也不同；同一個當成同一把鑰匙', () {
      const author = CircleMuteTarget.author('D01');
      const topic = CircleMuteTarget.topic('D01');
      expect(author == topic, isFalse);
      expect(const CircleMuteTarget.author('pb_002'), _mimiTarget);
      expect(
        {_mimiTarget: true}[const CircleMuteTarget.author('pb_002')],
        isTrue,
      );
      final targets = <CircleMuteTarget>{author, topic}
        ..add(const CircleMuteTarget.topic('D01'));
      expect(targets, hasLength(2));
    });

    test('回報的原因：五個，送出的值照 M2 的 CHECK', () {
      expect(
        CircleReportReason.values.map((r) => r.wireName),
        [
          'offensive',
          'sexual_or_harassment',
          'avatar_real_person',
          'misinformation',
          'other',
        ],
      );
      expect(
        CircleReportReason.values.map((r) => r.label),
        ['不舒服或冒犯', '色情或騷擾', '頭像像真實人物', '假消息或誤導', '其他'],
      );
    });

    test('回報的鍵：「頭像像真實人物」與帳號本身回報帳號 id，其他回報那一則', () {
      final mimi = _authorOf(_mimi());
      final subject = CircleModerationSubject(
        author: mimi,
        kind: CircleReportTargetKind.post,
        targetKey: _postA,
        owner: 'user-1',
      );
      for (final reason in CircleReportReason.values) {
        expect(
          subject.reportKeyFor(reason),
          reason == CircleReportReason.avatarRealPerson ? 'pb_002' : _postA,
          reason: reason.wireName,
        );
      }
      final account = CircleModerationSubject(
        author: mimi,
        kind: CircleReportTargetKind.account,
        owner: 'user-1',
      );
      expect(
        CircleReportReason.values.map(account.reportKeyFor).toSet(),
        {'pb_002'},
      );
    });

    test('確認窗的字：她說私訊不受影響，路人不說；都講去哪裡取消', () {
      final her = circleMuteAuthorMessage(_authorOf(_herAuthor()));
      final mimi = circleMuteAuthorMessage(_authorOf(_mimi()));
      expect(her, contains('私訊不受影響'));
      expect(mimi, isNot(contains('私訊')));
      for (final message in [her, mimi, kCircleMuteTopicMessage]) {
        expect(message, endsWith(kCircleMuteUndoHint));
      }
      expect(kCircleMuteUndoHint, contains('已靜音'));
    });
  });

  group('API', () {
    late List<Map<String, dynamic>> sent;

    PracticeChatApiService api(Object Function() respond) {
      sent = [];
      return PracticeChatApiService(
        invoker: (name, {required body}) async {
          sent.add(body);
          final value = respond();
          if (value is Exception) throw value;
          return value as PracticeInvokeResponse;
        },
      );
    }

    test('回報：送 mode、action、鍵與原因的值', () async {
      final status = await api(() => _ok(_reported)).reportPracticeCircleTarget(
        targetKey: _postA,
        reason: CircleReportReason.sexualOrHarassment,
      );
      expect(status, CircleReportStatus.reported);
      expect(sent.single, {
        'mode': 'practice_circle_report',
        'action': 'report',
        'targetKey': _postA,
        'reason': 'sexual_or_harassment',
      });
    });

    test('回報的回應：欄位要齊；429 是太快不是付費牆；沒開、看不到、其他各歸各的', () async {
      final cases = <(Object, CircleReportStatus)>[
        (_ok(_reported), CircleReportStatus.reported),
        (
          _ok({'reported': true, 'duplicate': true, 'capped': false}),
          CircleReportStatus.reported,
        ),
        (
          _ok({'reported': false, 'duplicate': false, 'capped': true}),
          CircleReportStatus.capped,
        ),
        (
          _ok({'reported': false, 'duplicate': false, 'capped': false}),
          CircleReportStatus.failed,
        ),
        (
          _ok({'reported': true, 'duplicate': false, 'capped': true}),
          CircleReportStatus.failed,
        ),
        (_ok({'reported': true, 'capped': false}), CircleReportStatus.failed),
        (
          _ok({'reported': 'true', 'duplicate': false, 'capped': false}),
          CircleReportStatus.failed,
        ),
        (_ok('ok'), CircleReportStatus.failed),
        (_error(429, 'MODEL_RATE_LIMITED'), CircleReportStatus.rateLimited),
        (_error(400, 'invalid_mode'), CircleReportStatus.unavailable),
        (
          _error(404, 'practice_circle_reports_unavailable'),
          CircleReportStatus.unavailable,
        ),
        (_error(404, 'target_not_found'), CircleReportStatus.notFound),
        (_error(400, 'invalid_report_request'), CircleReportStatus.failed),
        (_error(500, 'practice_circle_failed'), CircleReportStatus.failed),
        (Exception('offline'), CircleReportStatus.failed),
      ];
      for (final (response, expected) in cases) {
        final status = await api(() => response).reportPracticeCircleTarget(
          targetKey: _postA,
          reason: CircleReportReason.other,
        );
        expect(status, expected, reason: '$response');
      }
    });

    test('靜音：帳號送 authorId、話題送 topic，只送一個；muted 原樣送', () async {
      final service = api(
          () => _ok({'muted': true, 'changed': true, 'capped': false}));
      await service.setPracticeCircleMute(target: _mimiTarget, muted: true);
      await service.setPracticeCircleMute(target: _sportTarget, muted: false);
      expect(sent, [
        {
          'mode': 'practice_circle_report',
          'action': 'mute',
          'authorId': 'pb_002',
          'muted': true,
        },
        {
          'mode': 'practice_circle_report',
          'action': 'mute',
          'topic': 'D12',
          'muted': false,
        },
      ]);
    });

    test(
        '靜音的回應：照 server 說的現況；滿了、太快、沒開、看不到、寫入之前就擋下的 4xx 明確拒絕（還沒寫入，#239 主審第 1 輪開開關之前第 2 項；只認這幾種，#241 主審第 1 輪開開關之前要修）、其他不知道成功了沒有，各歸各的',
        () async {
      final cases = <(Object, CircleMuteStatus, bool)>[
        (
          _ok({'muted': true, 'changed': true, 'capped': false}),
          CircleMuteStatus.ok,
          true,
        ),
        (
          _ok({'muted': false, 'changed': false, 'capped': false}),
          CircleMuteStatus.ok,
          false,
        ),
        (
          _ok({'muted': false, 'changed': false, 'capped': true}),
          CircleMuteStatus.capped,
          false,
        ),
        (_ok({'muted': true, 'capped': false}), CircleMuteStatus.failed, false),
        (
          _ok({'muted': 1, 'changed': true, 'capped': false}),
          CircleMuteStatus.failed,
          false,
        ),
        (_ok(null), CircleMuteStatus.failed, false),
        (_error(429, 'MODEL_RATE_LIMITED'), CircleMuteStatus.rateLimited, false),
        (_error(400, 'invalid_mode'), CircleMuteStatus.unavailable, false),
        (
          _error(404, 'practice_circle_reports_unavailable'),
          CircleMuteStatus.unavailable,
          false,
        ),
        (_error(404, 'target_not_found'), CircleMuteStatus.notFound, false),
        (
          _error(400, 'invalid_report_request'),
          CircleMuteStatus.rejected,
          false,
        ),
        (_error(400, 'invalid_request_body'), CircleMuteStatus.rejected, false),
        (_error(401, 'unauthorized'), CircleMuteStatus.rejected, false),
        (_error(403, 'AGE_GATE_REQUIRED'), CircleMuteStatus.rejected, false),
        (_error(403, 'AGE_GATE_BLOCKED'), CircleMuteStatus.rejected, false),
        (
          _error(413, 'request_body_too_large'),
          CircleMuteStatus.rejected,
          false,
        ),
        // 平台在進到 function 之前擋下的（回應的形狀不是 practice-chat 的）：還沒寫入。
        (
          const PracticeInvokeResponse(
            status: 401,
            data: {'code': 401, 'message': 'Invalid JWT'},
          ),
          CircleMuteStatus.rejected,
          false,
        ),
        (
          const PracticeInvokeResponse(status: 413, data: 'Payload Too Large'),
          CircleMuteStatus.rejected,
          false,
        ),
        // 認不得的 4xx：確認不了還沒寫入，算不知道成功了沒有（#241 主審第 1 輪：注入 408 時不能留著快照）。
        (_error(408, 'request_timeout'), CircleMuteStatus.failed, false),
        (
          const PracticeInvokeResponse(status: 499, data: null),
          CircleMuteStatus.failed,
          false,
        ),
        (_error(400, 'invalid_payload'), CircleMuteStatus.failed, false),
        (
          const PracticeInvokeResponse(status: 400, data: 'Bad Request'),
          CircleMuteStatus.failed,
          false,
        ),
        (_error(409, 'conflict'), CircleMuteStatus.failed, false),
        (_error(422, 'unprocessable'), CircleMuteStatus.failed, false),
        (_error(500, 'practice_circle_failed'), CircleMuteStatus.failed, false),
        (_error(503, 'unavailable'), CircleMuteStatus.failed, false),
        (Exception('offline'), CircleMuteStatus.failed, false),
      ];
      for (final (response, status, muted) in cases) {
        final result = await api(() => response)
            .setPracticeCircleMute(target: _mimiTarget, muted: true);
        expect([result.status, result.muted], [status, muted],
            reason: '$response');
      }
    });

    test('已靜音清單：只送 mode 與 action；回來的照 server 的順序', () async {
      final list =
          await api(() => _ok(_muteList())).fetchPracticeCircleMutes();
      expect(sent.single,
          {'mode': 'practice_circle_report', 'action': 'list_mutes'});
      expect(list!.authors.map((a) => a.id), ['pb_002', 'pb_003']);
      expect(list.topics.single.label, '運動');
    });

    test('已靜音清單：沒開與只有 PR-7d 的 server 回 null；其他失敗丟例外，不回少了幾筆的清單',
        () async {
      for (final response in [
        _error(400, 'invalid_mode'),
        _error(404, 'practice_circle_reports_unavailable'),
        _error(400, 'invalid_report_request'),
      ]) {
        expect(await api(() => response).fetchPracticeCircleMutes(), isNull,
            reason: '${response.data}');
      }
      for (final response in [
        _error(500, 'practice_circle_failed'),
        _error(400, 'something_else'),
        _error(404, 'target_not_found'),
        _ok({'authors': [], 'topics': null}),
        _ok('nope'),
        const PracticeInvokeResponse(status: 400, data: 'invalid_report_request'),
      ]) {
        await expectLater(
          api(() => response).fetchPracticeCircleMutes(),
          throwsA(isA<PracticeGenerationFailedException>()),
          reason: '${response.status} ${response.data}',
        );
      }
    });
  });

  group('共用的靜音狀態', () {
    test('靜音：送的期間算正在送、不重送；成功才記下來；取消之後就不篩了', () async {
      final gate = _Gate();
      final server = _Server(mute: gate.call);
      final c = _container(server);
      final notifier = await _moderation(c);

      final first =
          notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1');
      expect(_state(c).isPending(_mimiTarget), isTrue);
      expect(_state(c).authorMuted('pb_002'), isFalse, reason: '不樂觀');
      expect(_state(c).hidesAnything, isFalse);
      expect(await notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1'),
          isNull,
          reason: '同一個對象還在送');
      await pumpEventQueue();
      expect(server.actionCalls('mute'), hasLength(1));

      gate.pending.single
          .complete(_ok({'muted': true, 'changed': true, 'capped': false}));
      expect(await first, CircleMuteFeedback.muted);
      expect(_state(c).isPending(_mimiTarget), isFalse);
      expect(_state(c).authorMuted('pb_002'), isTrue);
      expect(_state(c).hidesAnything, isTrue);

      final undo =
          notifier.setMuted(_mimiTarget, muted: false, owner: 'user-1');
      await pumpEventQueue();
      gate.pending.last
          .complete(_ok({'muted': false, 'changed': true, 'capped': false}));
      expect(await undo, CircleMuteFeedback.unmuted);
      expect(_state(c).authorMuted('pb_002'), isFalse);
      expect(_state(c).authorMuted('pb_002', server: true), isFalse,
          reason: '這次取消過的蓋過 server 先前說的');
      expect(_state(c).hidesAnything, isFalse);
    });

    test('靜音話題：跟帳號分開記；不同對象可以同時送', () async {
      final gate = _Gate();
      final c = _container(_Server(mute: gate.call));
      final notifier = await _moderation(c);
      final topic =
          notifier.setMuted(_sportTarget, muted: true, owner: 'user-1');
      final author =
          notifier.setMuted(_kaiTarget, muted: true, owner: 'user-1');
      expect(_state(c).pending, {_sportTarget, _kaiTarget});
      await pumpEventQueue();
      for (final pending in gate.pending) {
        pending.complete(_ok({'muted': true, 'changed': true, 'capped': false}));
      }
      expect(await topic, CircleMuteFeedback.muted);
      expect(await author, CircleMuteFeedback.muted);
      final state = _state(c);
      expect(state.topicMuted('D12'), isTrue);
      expect(state.topicMuted('D01'), isFalse);
      expect(state.topicMuted(null), isFalse);
      expect(state.authorMuted('pb_003'), isTrue);
      expect(state.authorMuted('D12'), isFalse, reason: '話題不是帳號');
    });

    test('失敗各給各的提示，什麼都不記；server 說的跟要的不一樣時照 server 記、說沒改成功',
        () async {
      final cases = <(PracticeInvokeResponse, CircleMuteFeedback)>[
        (
          _ok({'muted': false, 'changed': false, 'capped': true}),
          CircleMuteFeedback.capped,
        ),
        (_error(404, 'target_not_found'), CircleMuteFeedback.notFound),
        (_error(429, 'MODEL_RATE_LIMITED'), CircleMuteFeedback.rateLimited),
        (_error(400, 'invalid_mode'), CircleMuteFeedback.unavailable),
        (_error(400, 'invalid_report_request'), CircleMuteFeedback.failed),
        (_error(401, 'unauthorized'), CircleMuteFeedback.failed),
        (_error(500, 'practice_circle_failed'), CircleMuteFeedback.failed),
      ];
      for (final (response, feedback) in cases) {
        final c = _container(_Server(mute: (_) => response));
        final notifier = await _moderation(c);
        expect(
            await notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1'),
            feedback,
            reason: '${response.data}');
        expect(feedback.succeeded, isFalse);
        expect(_state(c).overrides, isEmpty);
        expect(_state(c).pending, isEmpty);
      }

      final c = _container(_Server(
        mute: (_) => _ok({'muted': false, 'changed': false, 'capped': false}),
      ));
      final notifier = await _moderation(c);
      expect(await notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1'),
          CircleMuteFeedback.failed);
      expect(_state(c).overrides, {_mimiTarget: false});
      expect(_state(c).hidesAnything, isFalse);
    });

    test('等太久當成失敗：不再算正在送，可以再按', () async {
      final gate = _Gate();
      final c = _container(
        _Server(mute: gate.call, report: gate.call),
        timeout: const Duration(milliseconds: 20),
      );
      final notifier = await _moderation(c);
      expect(await notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1'),
          CircleMuteFeedback.failed);
      expect(_state(c).pending, isEmpty);
      expect(_state(c).overrides, isEmpty);
      expect(
        await notifier.report(
          targetKey: _postA,
          reason: CircleReportReason.offensive,
          owner: 'user-1',
        ),
        CircleReportFeedback.failed,
      );

      // 太晚回來的那一筆不改任何東西。
      gate.pending.first
          .complete(_ok({'muted': true, 'changed': true, 'capped': false}));
      await pumpEventQueue();
      expect(_state(c).overrides, isEmpty);
    });

    test('等的期間換帳號：結果不寫進新帳號、不給提示；新帳號從空的開始', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final gate = _Gate();
      final server = _Server(mute: gate.call, report: gate.call);
      final c = _container(server, owner: owner.stream);
      c.listen(practiceCircleModerationProvider, (_, __) {});
      owner.add('user-1');
      await pumpEventQueue();
      final notifier = c.read(practiceCircleModerationProvider.notifier);
      expect(_state(c).owner, 'user-1');

      final mute = notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1');
      final report = notifier.report(
        targetKey: _postA,
        reason: CircleReportReason.offensive,
        owner: 'user-1',
      );
      await pumpEventQueue();
      owner.add('user-2');
      await pumpEventQueue();
      expect(_state(c).owner, 'user-2');
      expect(_state(c).pending, isEmpty, reason: '前一個帳號正在送的不算');

      for (final pending in gate.pending) {
        pending.complete(pending == gate.pending.first
            ? _ok({'muted': true, 'changed': true, 'capped': false})
            : _ok(_reported));
      }
      expect(await mute, isNull);
      expect(await report, isNull);
      expect(_state(c).overrides, isEmpty);

      // 換回 user-1 也一樣從空的開始（記在 server，下次讀取會拿掉）。
      owner.add('user-1');
      await pumpEventQueue();
      expect([_state(c).owner, _state(c).overrides], ['user-1', isEmpty]);
    });

    test('沒有登入：不送，回 null', () async {
      final server = _Server();
      final c = _container(server, owner: Stream<String?>.value(null));
      final notifier = await _moderation(c, owner: null);
      expect(await notifier.setMuted(_mimiTarget, muted: true, owner: null),
          isNull);
      expect(
        await notifier.report(
          targetKey: _postA,
          reason: CircleReportReason.offensive,
          owner: null,
        ),
        isNull,
      );
      expect(server.callsOf('practice_circle_report'), isEmpty);
    });

    test('畫面上的資料不是現在登入的帳號讀的（選單、確認窗開著時換了帳號）：不送、不記成送出中，回 null（#243）', () async {
      final server = _Server();
      final c = _container(server);
      final notifier = await _moderation(c);
      expect(
        await notifier.setMuted(_mimiTarget, muted: true, owner: 'user-2'),
        isNull,
      );
      expect(
        await notifier.report(
          targetKey: _postA,
          reason: CircleReportReason.offensive,
          owner: 'user-2',
        ),
        isNull,
      );
      expect(server.callsOf('practice_circle_report'), isEmpty);
      expect([_state(c).pending, _state(c).overrides], [isEmpty, isEmpty]);

      // 對照：畫面上的資料是 user-1 讀的，照常送。
      expect(
        await notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1'),
        CircleMuteFeedback.muted,
      );
      expect(
        await notifier.report(
          targetKey: _postA,
          reason: CircleReportReason.offensive,
          owner: 'user-1',
        ),
        CircleReportFeedback.reported,
      );
      expect(server.actionCalls('mute').single['authorId'], 'pb_002');
      expect(server.actionCalls('report').single['targetKey'], _postA);
    });

    test('server 先前說的（個人頁的 muted）：沒改過照它；改過照改過的', () {
      const empty = CircleModerationState(owner: 'user-1');
      expect(empty.authorMuted('pb_002', server: true), isTrue);
      expect(empty.authorMuted('pb_002'), isFalse);
      expect(empty.hidesAnything, isFalse);
      final unmuted = CircleModerationState(
        owner: 'user-1',
        overrides: {_mimiTarget: false},
      );
      expect(unmuted.authorMuted('pb_002', server: true), isFalse);
      expect(unmuted.hidesAnything, isFalse);
    });

    test('回報：送出的提示照結果；不改靜音的狀態', () async {
      final cases = <(PracticeInvokeResponse, CircleReportFeedback)>[
        (_ok(_reported), CircleReportFeedback.reported),
        (
          _ok({'reported': false, 'duplicate': false, 'capped': true}),
          CircleReportFeedback.capped,
        ),
        (_error(404, 'target_not_found'), CircleReportFeedback.notFound),
        (_error(429, 'MODEL_RATE_LIMITED'), CircleReportFeedback.rateLimited),
        (_error(400, 'invalid_mode'), CircleReportFeedback.unavailable),
        (_error(500, 'practice_circle_failed'), CircleReportFeedback.failed),
      ];
      for (final (response, feedback) in cases) {
        final server = _Server(report: (_) => response);
        final c = _container(server);
        final notifier = await _moderation(c);
        expect(
          await notifier.report(
            targetKey: _node(7),
            reason: CircleReportReason.misinformation,
            owner: 'user-1',
          ),
          feedback,
          reason: '${response.data}',
        );
        expect(server.actionCalls('report').single['targetKey'], _node(7));
        expect(_state(c).overrides, isEmpty);
      }
    });
  });

  group('靜音之後首頁的手機快照（PR-10b 之二，Bruce 2026-12-19 選定「背景清快照＋記『下次先清』」）', () {
    test('靜音帳號或話題成功：一回來首頁快照就讀不到、在背景刪掉；手機上有那一份時記一次「下次開 App 先整盒清」', () async {
      for (final target in [_mimiTarget, _sportTarget]) {
        final store = _SnapshotStore();
        final c = _container(_Server(), snapshots: store);
        final notifier = await _moderation(c);
        expect(store.usable, isTrue);
        expect(await notifier.setMuted(target, muted: true, owner: 'user-1'),
            CircleMuteFeedback.muted);
        expect(store.usable, isFalse, reason: '$target');
        expect(store.notes, 1, reason: '$target');
        await pumpEventQueue();
        expect(store.encoded, isNull, reason: '$target');
        expect(store.clearPending, isFalse, reason: '$target');
      }
    });

    test('送出之前不等手機儲存（#233 主審第 2 輪的第 1 個問題）：存、刪與記那一筆都卡住，靜音照樣送出、照樣回提示', () async {
      final store = _SnapshotStore(hang: true);
      final server = _Server();
      final c = _container(server, snapshots: store);
      final notifier = await _moderation(c);
      final muting =
          notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1');
      await pumpEventQueue();
      expect(server.actionCalls('mute'), hasLength(1));
      expect(
        await muting.timeout(const Duration(seconds: 1)),
        CircleMuteFeedback.muted,
      );
      expect(_state(c).authorMuted('pb_002'), isTrue);
      expect(store.usable, isFalse, reason: '還沒刪掉也讀不到');
      expect(store.notes, 1);
    });

    test(
        '要靜音卻不知道成功了沒有（逾時、連不上、回應看不懂、server 出錯、認不得的 4xx；server 可能已經記了）：照樣清、記；server 可能晚一點才記好，這次開 App 首頁快照都不存、不畫（#241 主審第 1 輪開開關之前要修，Bruce 2026-12-21 選定「不確定就擋到這次 App 關掉」）',
        () async {
      final cases = <String, _Respond>{
        '逾時': (_) => Completer<PracticeInvokeResponse>().future,
        '連不上': (_) => throw StateError('offline'),
        '回應看不懂': (_) => _ok({'muted': true}),
        'server 出錯': (_) => _error(500, 'practice_circle_failed'),
        '408': (_) => _error(408, 'request_timeout'),
        '499': (_) => const PracticeInvokeResponse(status: 499, data: null),
        '認不得的 400': (_) => _error(400, 'invalid_payload'),
      };
      for (final MapEntry(key: name, value: respond) in cases.entries) {
        final store = _SnapshotStore();
        final c = _container(
          _Server(mute: respond),
          snapshots: store,
          timeout: const Duration(milliseconds: 20),
        );
        final notifier = await _moderation(c);
        expect(
            await notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1'),
            CircleMuteFeedback.failed,
            reason: name);
        expect(store.usable, isFalse, reason: name);
        expect(store.notes, 1, reason: name);
        expect(_state(c).overrides, isEmpty, reason: '$name：畫面照樣不改');

        // 清除確認之後，之後讀到的首頁（server 可能還沒記好靜音，還有咪咪）照樣不存，手機上的也不畫。
        await pumpEventQueue();
        expect(store.clearPending, isFalse, reason: name);
        for (var i = 0; i < 2; i++) {
          await store.write(_mimiSnapshot());
          await pumpEventQueue();
          expect(store.encoded, isNull, reason: '$name：這次開 App 都不存');
          expect(store.usable, isFalse, reason: name);
        }
        expect(store.clears, 1, reason: name);
      }
    });

    test(
        '取消靜音（server 說還是靜音的、逾時、認不得的 4xx 也一樣），或 server 明確說沒有靜音（滿了、找不到、太快、沒開、寫入之前就擋下的 4xx、說沒改成；#239 主審第 1 輪開開關之前第 2 項、#241 主審第 1 輪）：快照照樣讀得到，不清、不記、不擋寫入',
        () async {
      final cases = <(String, _Respond?, bool)>[
        ('取消靜音', null, false),
        ('取消靜音失敗', (_) => _error(500, 'practice_circle_failed'), false),
        ('取消靜音、認不得的 4xx', (_) => _error(408, 'request_timeout'), false),
        (
          '取消靜音、server 卻說還是靜音的',
          (_) => _ok({'muted': true, 'changed': false, 'capped': false}),
          false,
        ),
        (
          '取消靜音逾時',
          (_) => Completer<PracticeInvokeResponse>().future,
          false,
        ),
        (
          '滿了',
          (_) => _ok({'muted': false, 'changed': false, 'capped': true}),
          true,
        ),
        ('找不到', (_) => _error(404, 'target_not_found'), true),
        ('太快', (_) => _error(429, 'MODEL_RATE_LIMITED'), true),
        ('沒開', (_) => _error(400, 'invalid_mode'), true),
        ('格式不對', (_) => _error(400, 'invalid_report_request'), true),
        ('讀不懂請求本文', (_) => _error(400, 'invalid_request_body'), true),
        ('沒登入', (_) => _error(401, 'unauthorized'), true),
        ('不准', (_) => _error(403, 'AGE_GATE_REQUIRED'), true),
        ('太大', (_) => _error(413, 'request_body_too_large'), true),
        (
          'server 說沒改成',
          (_) => _ok({'muted': false, 'changed': false, 'capped': false}),
          true,
        ),
      ];
      for (final (name, respond, muted) in cases) {
        final store = _SnapshotStore();
        final c = _container(
          _Server(mute: respond),
          snapshots: store,
          timeout: const Duration(milliseconds: 20),
        );
        final notifier = await _moderation(c);
        await notifier.setMuted(_mimiTarget, muted: muted, owner: 'user-1');
        await pumpEventQueue();
        expect(store.usable, isTrue, reason: name);
        expect(store.generation, 0, reason: '$name：沒有清除、沒有擋寫入');
        expect([store.clears, store.notes], [0, 0], reason: name);
      }
    });

    test(
        '要靜音卻逾時，那一次後來才回來（成功、server 出錯、連線斷掉、明確沒有靜音都一樣）：不放開、不再清，這次開 App 首頁快照都不存、不畫（App 這邊的請求結束了，server 可能還沒做完；#241 主審第 1 輪開開關之前要修，Bruce 2026-12-21 選定「不確定就擋到這次 App 關掉」，取代 #239 主審第 1 輪開開關之前第 1 項的「等那次的結果回來」）',
        () async {
      final cases = <(String, Object)>[
        ('成功', _ok({'muted': true, 'changed': true, 'capped': false})),
        ('server 出錯', _error(500, 'practice_circle_failed')),
        ('回應看不懂', _ok({'muted': true})),
        ('連線斷掉', StateError('connection reset')),
        ('太快', _error(429, 'MODEL_RATE_LIMITED')),
        ('不准', _error(403, 'AGE_GATE_REQUIRED')),
        (
          'server 說沒改成',
          _ok({'muted': false, 'changed': false, 'capped': false})
        ),
      ];
      for (final (name, late) in cases) {
        final gate = _Gate();
        final store = _SnapshotStore();
        final c = _container(
          _Server(mute: gate.call),
          snapshots: store,
          timeout: const Duration(milliseconds: 20),
        );
        final notifier = await _moderation(c);
        expect(
            await notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1'),
            CircleMuteFeedback.failed,
            reason: name);
        await pumpEventQueue();
        expect([store.clears, store.notes], [1, 1], reason: name);
        expect(store.encoded, isNull, reason: '$name：靜音之前那一份清掉了');

        // 等的期間讀到的首頁（server 可能還沒記好靜音，還有咪咪）不存。
        await store.write(_mimiSnapshot());
        await pumpEventQueue();
        expect(store.encoded, isNull, reason: '$name：等的期間不存');

        final request = gate.pending.single;
        if (late is PracticeInvokeResponse) {
          request.complete(late);
        } else {
          request.completeError(late);
        }
        await pumpEventQueue();
        expect([store.clears, store.notes], [1, 1], reason: '$name：不再清、不再記');
        expect(store.clearPending, isFalse, reason: name);
        expect(_state(c).overrides, isEmpty, reason: '$name：太晚回來，畫面不改');

        // 回來之後也不放開：這次開 App 之後讀到的首頁都不存，也不畫。
        for (var i = 0; i < 2; i++) {
          await store.write(_mimiSnapshot());
          await pumpEventQueue();
          expect(store.encoded, isNull, reason: '$name：回來之後照樣不存');
          expect(store.usable, isFalse, reason: name);
        }
      }
    });

    test('要靜音卻逾時、那一次一直沒回來：這次開 App 首頁快照都不存（只少了快照）', () async {
      final store = _SnapshotStore();
      final c = _container(
        _Server(mute: (_) => Completer<PracticeInvokeResponse>().future),
        snapshots: store,
        timeout: const Duration(milliseconds: 20),
      );
      final notifier = await _moderation(c);
      expect(await notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1'),
          CircleMuteFeedback.failed);
      for (var i = 0; i < 3; i++) {
        await store.write(_mimiSnapshot());
        await pumpEventQueue();
        expect(store.encoded, isNull);
        expect(store.usable, isFalse);
      }
      expect(store.clears, 1);
    });

    test(
        '要靜音卻不知道成功了沒有，等的期間或之後換了帳號、登出又登入：之後誰的首頁快照都不存、不畫，那一次回來也不放開、不再清；拿到結果時還是送出時那個帳號才清（換帳號時練習室資料關卡清過）',
        () async {
      for (final when in [
        '逾時之後換帳號',
        '逾時之前換帳號',
        '逾時之後登出又登入',
        '換帳號之後才回來說 server 出錯',
      ]) {
        final owner = StreamController<String?>();
        addTearDown(owner.close);
        final gate = _Gate();
        final store = _SnapshotStore();
        final switchesFirst =
            when == '逾時之前換帳號' || when == '換帳號之後才回來說 server 出錯';
        final c = _container(
          _Server(mute: gate.call),
          owner: owner.stream,
          snapshots: store,
          // 先換帳號的：留足時間，換帳號一定先做完。
          timeout: Duration(milliseconds: switchesFirst ? 1000 : 20),
        );
        c.listen(practiceCircleModerationProvider, (_, __) {});
        owner.add('user-1');
        await pumpEventQueue();
        final notifier = c.read(practiceCircleModerationProvider.notifier);
        final mute =
            notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1');
        await pumpEventQueue();
        expect(gate.pending, hasLength(1), reason: when);
        if (switchesFirst) {
          owner.add('user-2');
          await pumpEventQueue();
          if (when == '換帳號之後才回來說 server 出錯') {
            gate.pending.single.complete(_error(500, 'practice_circle_failed'));
          }
          expect(await mute, isNull, reason: when);
          expect(store.clears, 0, reason: '$when：拿到結果的時候不是送出時那個帳號，不清');
        } else {
          expect(await mute, CircleMuteFeedback.failed, reason: when);
          expect(store.clears, 1, reason: when);
          if (when == '逾時之後換帳號') {
            owner.add('user-2');
          } else {
            owner.add(null);
            await pumpEventQueue();
            owner.add('user-1');
          }
          await pumpEventQueue();
        }

        // 之後讀到的首頁不存（不管現在是誰），手機上的也不畫（先換帳號的那兩種，user-1 那一份沒清，還在手機上）。
        final other = when == '逾時之後登出又登入' ? 'user-1' : 'user-2';
        await store.write(_mimiSnapshot(owner: other));
        await pumpEventQueue();
        expect(decodePracticeCircleFeedSnapshot(store.encoded)?.owner,
            isNot(other),
            reason: '$when：不存');
        expect(store.usable, isFalse, reason: '$when：不畫');

        // 還在路上的那一次後來回來：不放開、不再清。
        final before = store.clears;
        final request = gate.pending.single;
        if (!request.isCompleted) {
          request
              .complete(_ok({'muted': true, 'changed': true, 'capped': false}));
        }
        await pumpEventQueue();
        expect(store.clears, before, reason: '$when：不再清');
        expect(_state(c).overrides, isEmpty, reason: when);

        await store.write(_mimiSnapshot(owner: other));
        await pumpEventQueue();
        expect(decodePracticeCircleFeedSnapshot(store.encoded)?.owner,
            isNot(other),
            reason: '$when：回來之後照樣不存');
        expect(store.usable, isFalse, reason: '$when：回來之後照樣不畫');
      }
    });

    test(
        '等的期間換了帳號：不清（換帳號時練習室資料關卡清過）；等的期間登出又登入同一個帳號：照樣清（重新登入之後讀到的那一頁，可能是靜音記好之前讀的）',
        () async {
      for (final relogin in [false, true]) {
        final owner = StreamController<String?>();
        addTearDown(owner.close);
        final gate = _Gate();
        final store = _SnapshotStore();
        final c = _container(
          _Server(mute: gate.call),
          owner: owner.stream,
          snapshots: store,
        );
        c.listen(practiceCircleModerationProvider, (_, __) {});
        owner.add('user-1');
        await pumpEventQueue();
        final notifier = c.read(practiceCircleModerationProvider.notifier);
        final mute =
            notifier.setMuted(_mimiTarget, muted: true, owner: 'user-1');
        await pumpEventQueue();
        if (relogin) {
          owner.add(null);
          await pumpEventQueue();
          owner.add('user-1');
        } else {
          owner.add('user-2');
        }
        await pumpEventQueue();
        gate.pending.single
            .complete(_ok({'muted': true, 'changed': true, 'capped': false}));
        expect(await mute, isNull, reason: '不是送出時那一次登入：不給提示');
        expect(_state(c).overrides, isEmpty);
        expect(store.generation, relogin ? 1 : 0, reason: 'relogin: $relogin');
        expect(store.notes, relogin ? 1 : 0, reason: 'relogin: $relogin');
      }
    });

    for (final homeFails in [true, false]) {
      testWidgets(
          '首頁先畫了手機快照（有米米那一則）、正式開啟還在路上，切到追蹤中靜音米米收到 408（不知道成功了沒有），再切回首頁：已經畫出來的照現在，只管之後再畫的（Bruce 2026-12-21，Eric 2026-12-22 確認）。${homeFails ? '首頁讀取失敗：米米那一則照樣留著、「⋯」停用，頂端「更新失敗」；點重試讀到的沒有她' : '首頁 3 秒之後才讀到沒有米米的一頁：米米那一則照樣留著、「⋯」停用，頂端「有新動態」，點了換成沒有她的一頁'}；之後再讀到的首頁都不寫回手機（#254 主審第 1 輪建議第 3 項）',
          (tester) async {
        _tallScreen(tester);
        // 首頁的正式開啟一次一個、由測試放行；追蹤中馬上回有米米與阿凱的一頁。
        final homeAnswers = <Completer<PracticeInvokeResponse>>[];
        final server = _Server(
          feed: (body) {
            if (body['tab'] == 'following') {
              return _ok(_feedPage(items: [
                _post(_postA, _mimi()),
                _post(_postB, _kai()),
              ]));
            }
            final answer = Completer<PracticeInvokeResponse>();
            homeAnswers.add(answer);
            return answer.future;
          },
          mute: (_) => _error(408, 'request_timeout'),
        );
        // server 開著首頁快照時讀到的首頁：沒有米米。
        final withoutMimi = {
          ..._feedPage(items: [
            _post(_postB, _kai()),
            _post(_postC, _fish(), topicCode: 'D12', topicTag: '運動'),
          ]),
          'features': {..._features(), 'feedCache': true},
        };
        final store = _SnapshotStore();
        final mimi = _key('circle-post-$_postA');
        final mimiMore = _key('circle-post-more-$_postA');

        await tester.pumpWidget(_app(server, snapshots: store));
        await tester.pump();
        await tester.pump();
        expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
            findsOneWidget);
        expect(mimi, findsOneWidget, reason: '先畫手機快照裡的米米那一則');
        expect(homeAnswers, hasLength(1), reason: '首頁的正式開啟在路上');

        // 切到追蹤中靜音米米：server 回 408（認不得的 4xx，不知道記了沒有）。
        await tester.tap(find.text('追蹤中'));
        await _settle(tester);
        expect(_key('circle-post-$_postB'), findsOneWidget);
        await _openMenu(tester, mimiMore);
        await _tapKey(tester, _muteItem);
        await _tapKey(tester, _confirmOk);
        expect(server.actionCalls('mute'), hasLength(1));
        expect(_snack(CircleMuteFeedback.failed.message), findsOneWidget);
        expect(mimi, findsOneWidget, reason: '沒改成功：追蹤中照樣有她');
        expect([store.clears, store.notes], [1, 1],
            reason: '不知道成功了沒有：清掉手機上那一份、記下次開 App 先清');
        expect(store.encoded, isNull);

        // 切回首頁：已經畫出來的那一份照現在，米米那一則還在，按鈕照樣停用。
        await tester.tap(find.text('為你推薦'));
        await _settle(tester);
        expect(find.byKey(PracticeCircleFeedScreen.snapshotUpdatingKey),
            findsOneWidget);
        expect(mimi, findsOneWidget, reason: '已經畫出來的照現在');
        expect(homeAnswers, hasLength(1), reason: '切回來不重讀');

        if (homeFails) {
          homeAnswers.single.complete(_error(500, 'internal_error'));
          await _settle(tester);
          expect(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey),
              findsOneWidget);
        } else {
          // 3 秒之後才回來（之前也點過分頁）：不原地整頁換，改出「有新動態」。
          await tester.pump(const Duration(seconds: 4));
          homeAnswers.single.complete(_ok(withoutMimi));
          await _settle(tester);
          expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsOneWidget);
          expect(_key('circle-post-$_postC'), findsNothing, reason: '新的一頁還沒換上');
        }
        expect(mimi, findsOneWidget, reason: '米米那一則照樣留著');
        expect(tester.widget<CircleMoreButton>(mimiMore).onPressed, isNull,
            reason: '「⋯」停用');
        await tester.tap(mimiMore, warnIfMissed: false);
        await _settle(tester);
        expect(find.byKey(_menuKey), findsNothing, reason: '點了不打開選單');
        expect(
          find.text(homeFails
              ? PracticeCircleFeedScreen.lockedFailedText
              : PracticeCircleFeedScreen.lockedNewerText),
          findsOneWidget,
        );
        expect(server.actionCalls('mute'), hasLength(1), reason: '沒有再送靜音');
        expect(store.encoded, isNull, reason: '靜音之前送出的首頁不寫回手機');

        if (homeFails) {
          // 點重試：靜音之後才送出的首頁讀取，讀到的沒有她，整頁換上。
          await tester
              .tap(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey));
          await tester.pump();
          expect(homeAnswers, hasLength(2));
          homeAnswers.last.complete(_ok(withoutMimi));
          await _settle(tester);
        } else {
          // 點「有新動態」：換成沒有她的一頁。
          await tester.tap(find.byKey(PracticeCircleFeedScreen.newerKey));
          await _settle(tester);
          expect(mimi, findsNothing);
          expect(_key('circle-post-$_postC'), findsOneWidget);
          // 再下拉重整：靜音之後才送出的首頁讀取。畫面高，拉的距離要夠（RefreshIndicator 看清單高度的比例）。
          await tester.drag(
            find.descendant(
              of: find.byKey(
                  const PageStorageKey<String>('circle-list-for_you-all')),
              matching: find.byType(Scrollable),
            ),
            const Offset(0, 600),
          );
          await tester.pump();
          for (var i = 0; i < 10; i++) {
            await tester.pump(const Duration(milliseconds: 100));
          }
          expect(homeAnswers, hasLength(2), reason: '下拉送出去了');
          homeAnswers.last.complete(_ok(withoutMimi));
          await _settle(tester);
        }
        expect(mimi, findsNothing);
        expect(_key('circle-post-$_postC'), findsOneWidget);
        expect(find.byKey(PracticeCircleFeedScreen.snapshotFailedKey),
            findsNothing);
        expect(find.byKey(PracticeCircleFeedScreen.newerKey), findsNothing);
        expect(store.encoded, isNull,
            reason: '靜音之後才送出的首頁讀取也不寫回手機（這次開 App 都擋著）');
        expect(store.usable, isFalse);
      });
    }
  });

  group(
      '靜音的結果晚回來、等的期間登出又登入同一個帳號：新登入記在記憶體裡的清單（#242 主審第 1 輪開開關之前第 4 項，Bruce 2026-12-21 選定「登出又登入過才清記憶體」）',
      () {
    const CircleFeedQuery following =
        (tab: CircleFeedTab.following, topic: null);
    void mutedOk(Completer<PracticeInvokeResponse> reply) =>
        reply.complete(_ok({'muted': true, 'changed': true, 'capped': false}));

    for (final (name, during, muted, settle, cleared) in <(
      String,
      String,
      bool,
      void Function(Completer<PracticeInvokeResponse>),
      bool,
    )>[
      ('靜音成功', '登出又登入', true, mutedOk, true),
      (
        'server 出錯（不知道成功了沒有）',
        '登出又登入',
        true,
        (reply) => reply.complete(_error(500, 'practice_circle_failed')),
        true,
      ),
      (
        '連不上（不知道成功了沒有）',
        '登出又登入',
        true,
        (reply) => reply.completeError(StateError('offline')),
        true,
      ),
      (
        'server 說沒有靜音',
        '登出又登入',
        true,
        (reply) => reply
            .complete(_ok({'muted': false, 'changed': false, 'capped': false})),
        false,
      ),
      (
        '滿了',
        '登出又登入',
        true,
        (reply) => reply
            .complete(_ok({'muted': false, 'changed': false, 'capped': true})),
        false,
      ),
      (
        '不准',
        '登出又登入',
        true,
        (reply) => reply.complete(_error(403, 'AGE_GATE_REQUIRED')),
        false,
      ),
      (
        '取消靜音',
        '登出又登入',
        false,
        (reply) => reply
            .complete(_ok({'muted': false, 'changed': true, 'capped': false})),
        false,
      ),
      ('靜音成功', '換成另一個帳號', true, mutedOk, false),
      ('靜音成功', '沒有登出（同一次登入）', true, mutedOk, false),
    ]) {
      test(
          '$during，$name：${cleared ? '現在這次登入記在記憶體裡的清單整份清掉，再進來等新的一頁、不先畫她' : '記憶體不清'}',
          () async {
        final gate = _Gate();
        final server = _Server(
          mute: gate.call,
          // 新登入讀到的追蹤中：有米米（靜音記好之前讀的），server 開著 feedCache。
          feed: (_) => _ok({
            ..._feedPage(),
            'features': {..._features(), 'feedCache': true},
          }),
        );
        final accounts = _Accounts(server);
        addTearDown(accounts.close);
        final c = _container(server, owner: accounts.stream);
        final notifier = await _moderation(c);
        final before = c.read(practiceCircleFeedMemoryProvider);
        final mute =
            notifier.setMuted(_mimiTarget, muted: muted, owner: 'user-1');
        await pumpEventQueue();
        expect(server.actionCalls('mute'), hasLength(1));
        switch (during) {
          case '登出又登入':
            accounts.signIn(null);
            await pumpEventQueue();
            accounts.signIn('user-1');
          case '換成另一個帳號':
            accounts.signIn('user-2');
        }
        await pumpEventQueue();
        final memory = c.read(practiceCircleFeedMemoryProvider);
        expect(identical(memory, before), during == '沒有登出（同一次登入）',
            reason: '登入換過，記憶體就是新的一份');

        // 現在這次登入看過追蹤中（記下有米米的第一頁），離開。
        final watching =
            c.listen(practiceCircleFeedProvider(following), (_, __) {});
        await c.read(practiceCircleFeedProvider(following).future);
        await pumpEventQueue();
        watching.close();
        await pumpEventQueue();
        expect(c.exists(practiceCircleFeedProvider(following)), isFalse);

        settle(gate.pending.single);
        await mute;
        await pumpEventQueue();
        expect(identical(c.read(practiceCircleFeedMemoryProvider), memory),
            isTrue);
        expect(memory.generation, cleared ? 1 : 0, reason: '清了幾次');
        if (during == '沒有登出（同一次登入）') {
          expect(_state(c).authorMuted('pb_002'), isTrue,
              reason: '同一次登入：這一層馬上拿掉她（同 main）');
        } else {
          expect(_state(c).overrides, isEmpty, reason: '不是送出時那一次登入：這一層照舊不改');
        }

        // 再進來追蹤中。
        c.listen(practiceCircleFeedProvider(following), (_, __) {});
        final shown = c.read(practiceCircleFeedProvider(following));
        if (cleared) {
          expect(shown.isLoading, isTrue, reason: '等新的一頁（畫面是骨架）');
          expect(shown.hasValue, isFalse, reason: '不先畫記著她的那一份');
        } else {
          expect(shown.valueOrNull?.snapshotFromMemory, isTrue,
              reason: '記憶體那一份照舊先畫');
        }
      });
    }
  });

  group('靜音之後就地拿掉', () {
    final mimi = _authorOf(_mimi());

    test('沒有靜音任何東西：原樣回傳（同一個物件）', () {
      const none = CircleModerationState(owner: 'user-1');
      final unmuted = CircleModerationState(
        owner: 'user-1',
        overrides: {_mimiTarget: false, _sportTarget: false},
      );
      final comments = parseCircleComments([_comment(_postA, 1, _mimi())]);
      final posts = [_postOf(_post(_postA, _mimi()))];
      for (final moderation in [none, unmuted]) {
        expect(circleVisibleComments(comments, moderation), same(comments));
        expect(circleVisibleFeedPosts(posts, moderation), same(posts));
        expect(circleVisibleProfilePosts(posts, moderation), same(posts));
      }
      // 有靜音、但這串沒有那位：也是原樣。
      expect(
        circleVisibleComments(comments, _muting([_kaiTarget])),
        same(comments),
      );
      expect(mimi.id, 'pb_002');
    });

    test('留言：拿掉被靜音帳號的留言，連同接在底下的（再往下也拿掉）', () {
      final comments = parseCircleComments([
        _comment(_postA, 1, _kai()),
        _comment(_postA, 2, _fish(), parentN: 1),
        _comment(_postA, 3, _mimi(), parentN: 2),
        _comment(_postA, 4, _fish()),
        _comment(_postA, 5, _mimi(), parentN: 4),
        _comment(_postA, 6, _kai(), parentN: 4),
      ]);
      expect(
        circleVisibleComments(comments, _muting([_kaiTarget])).map((c) => c.n),
        [4, 5],
      );
      expect(
        circleVisibleComments(comments, _muting([_mimiTarget])).map((c) => c.n),
        [1, 2, 4, 6],
      );
    });

    test('動態：拿掉被靜音帳號與話題的貼文；她的貼文只看作者；留下的預覽拿掉被靜音帳號的留言', () {
      final posts = [
        _postOf(_post(_postA, _mimi(), preview: [
          _comment(_postA, 1, _kai()),
          _comment(_postA, 2, _fish()),
        ])),
        _postOf(_post(_postB, _kai())),
        _postOf(_post(_postC, _fish(), topicCode: 'D12', topicTag: '運動')),
        _postOf(_post(_herPost, _herAuthor(), topicCode: null, topicTag: null)),
      ];
      final visible =
          circleVisibleFeedPosts(posts, _muting([_kaiTarget, _sportTarget]));
      expect(visible.map((p) => p.key), [_postA, _herPost]);
      expect(visible.first.preview.map((c) => c.n), [2]);
      expect(
        circleVisibleFeedPosts(
          posts,
          _muting([const CircleMuteTarget.author(_her)]),
        ).map((p) => p.key),
        [_postA, _postB, _postC],
      );
    });

    test('個人頁：貼文分頁照常列（話題靜音只管動態），預覽拿掉；回覆分頁拿掉他的與在他貼文底下的',
        () {
      final posts = [
        _postOf(_post(_postA, _mimi(), preview: [_comment(_postA, 1, _kai())])),
        _postOf(_post(_postC, _mimi(), topicCode: 'D12', topicTag: '運動')),
      ];
      final shown = circleVisibleProfilePosts(
        posts,
        _muting([_mimiTarget, _kaiTarget, _sportTarget]),
      );
      expect(shown.map((p) => p.key), [_postA, _postC]);
      expect(shown.first.preview, isEmpty);

      final replies = [
        CircleProfileReply.fromJson(_profileReply(_postB, 1, _mimi(), _kai()))!,
        CircleProfileReply.fromJson(_profileReply(_postC, 2, _mimi(), _fish()))!,
        CircleProfileReply.fromJson(_profileReply(_postA, 3, _kai(), _mimi()))!,
      ];
      expect(
        circleVisibleProfileReplies(replies, _muting([_kaiTarget]))
            .map((r) => r.comment.n),
        [2],
      );
    });

    test('你的分支：拿掉被靜音帳號給你的回覆，被靜音帳號按的讚也拿掉', () {
      final branch = parseCircleBranch(
        [
          _branchNode(1, parentKey: _postA, mine: true, likedBy: _kai()),
          _branchNode(2, parentKey: _node(1), mine: false, author: _kai()),
          _branchNode(3, parentKey: _postA, mine: true, likedBy: _fish()),
          _branchNode(4, parentKey: _node(3), mine: false, author: _fish()),
        ],
        postKey: _postA,
        commentKeys: const {},
      );
      expect(branch, hasLength(4));
      final visible = circleVisibleBranch(branch, _muting([_kaiTarget]));
      expect(visible.map((n) => n.key), [_node(1), _node(3), _node(4)]);
      expect([visible[0].likedBy, visible[0].likes], [isNull, 0]);
      expect(visible[1].likedBy?.id, 'pb_004');
      expect(visible[1].likes, 1);
    });

    test('活動頁與熱門話題', () {
      final items = [
        CircleActivityItem.fromJson(_activityItem(1, _kai()))!,
        CircleActivityItem.fromJson(_activityItem(2, _fish()))!,
      ];
      expect(
        circleVisibleActivity(items, _muting([_kaiTarget])).map((i) => i.key),
        [_node(2)],
      );
      final topics = [
        for (final raw in _trending) CircleTrendingTopic.fromJson(raw)!,
      ];
      expect(
        circleVisibleTrending(topics, _muting([_sportTarget]))
            .map((t) => t.topic),
        ['D01'],
      );
      expect(
        circleVisibleTrending(topics, _muting([_kaiTarget])),
        hasLength(2),
      );
    });
  });

  group('已靜音清單的狀態', () {
    Future<CircleMuteListState> open(ProviderContainer c) {
      c.listen(practiceCircleMuteListProvider, (_, __) {});
      c.listen(practiceCircleModerationProvider, (_, __) {});
      return c.read(practiceCircleMuteListProvider.future);
    }

    const forYou = (tab: CircleFeedTab.forYou, topic: null);

    /// 動態的「為你推薦」讀完第一頁（有畫面在看），讓「已靜音」頁跟著重建完。
    Future<void> loadFeed(ProviderContainer c) async {
      c.listen(practiceCircleFeedProvider(forYou), (_, __) {});
      await c.read(practiceCircleFeedProvider(forYou).future);
      await pumpEventQueue();
    }

    List<String> authorIds(ProviderContainer c) => c
        .read(practiceCircleMuteListProvider)
        .requireValue
        .list
        .authors
        .map((a) => a.id)
        .toList();

    test('讀到的清單綁登入者；沒開或只有 PR-7d 的 server 是休息中；其他失敗是錯誤', () async {
      final ok = await open(_container(_Server()));
      expect([ok.owner, ok.unavailable], ['user-1', isFalse]);
      expect(ok.list.authors.map((a) => a.id), ['pb_002', 'pb_003']);

      for (final response in [
        _error(400, 'invalid_mode'),
        _error(400, 'invalid_report_request'),
      ]) {
        final state =
            await open(_container(_Server(listMutes: (_) => response)));
        expect([state.owner, state.unavailable], ['user-1', isTrue]);
      }

      final c = _container(
        _Server(listMutes: (_) => _error(500, 'practice_circle_failed')),
      );
      c.listen(practiceCircleMuteListProvider, (_, __) {});
      await expectLater(
        c.read(practiceCircleMuteListProvider.future),
        throwsA(isA<PracticeGenerationFailedException>()),
      );

      final signedOut = await open(
        _container(_Server(), owner: Stream<String?>.value(null)),
      );
      expect([signedOut.owner, signedOut.unavailable], [null, isFalse]);
      expect(signedOut.list.isEmpty, isTrue);
    });

    test('取消成功就從清單拿掉（不重新讀）；失敗留著、回提示', () async {
      var muteResponse = _ok({'muted': false, 'changed': true, 'capped': false});
      final server = _Server(mute: (_) => muteResponse);
      final c = _container(server);
      await open(c);
      final notifier = c.read(practiceCircleMuteListProvider.notifier);

      expect(await notifier.unmute(_mimiTarget, owner: 'user-1'),
          CircleMuteFeedback.unmuted);
      expect(await notifier.unmute(_sportTarget, owner: 'user-1'),
          CircleMuteFeedback.unmuted);
      var list = c.read(practiceCircleMuteListProvider).requireValue.list;
      expect(list.authors.map((a) => a.id), ['pb_003']);
      expect(list.topics, isEmpty);
      expect(server.actionCalls('list_mutes'), hasLength(1));
      expect(server.actionCalls('mute').map((b) => b['muted']), [false, false]);
      expect(_state(c).overrides,
          {_mimiTarget: false, _sportTarget: false},
          reason: '其他畫面也不再拿掉');

      muteResponse = _error(500, 'practice_circle_failed');
      expect(await notifier.unmute(_kaiTarget, owner: 'user-1'),
          CircleMuteFeedback.failed);
      list = c.read(practiceCircleMuteListProvider).requireValue.list;
      expect(list.authors.map((a) => a.id), ['pb_003']);
    });

    test('休息中或還沒讀到：不送', () async {
      final server =
          _Server(listMutes: (_) => _error(400, 'invalid_mode'));
      final c = _container(server);
      await open(c);
      expect(
        await c
            .read(practiceCircleMuteListProvider.notifier)
            .unmute(_mimiTarget, owner: 'user-1'),
        isNull,
      );
      expect(server.actionCalls('mute'), isEmpty);

      final gate = _Gate();
      final loading = _Server(listMutes: gate.call);
      final c2 = _container(loading);
      c2.listen(practiceCircleMuteListProvider, (_, __) {});
      await pumpEventQueue();
      expect(
        await c2
            .read(practiceCircleMuteListProvider.notifier)
            .unmute(_mimiTarget, owner: 'user-1'),
        isNull,
      );
      expect(loading.actionCalls('mute'), isEmpty);
    });

    test('取消的期間重新讀過：照最新的那份拿掉', () async {
      final gate = _Gate();
      var list = _muteList();
      final server =
          _Server(mute: gate.call, listMutes: (_) => _ok(list));
      final c = _container(server);
      await open(c);
      final notifier = c.read(practiceCircleMuteListProvider.notifier);

      final unmute = notifier.unmute(_mimiTarget, owner: 'user-1');
      await pumpEventQueue();
      list = _muteList(authors: [_fish(), _mimi(), _kai()]);
      await notifier.refresh();
      gate.pending.single
          .complete(_ok({'muted': false, 'changed': true, 'capped': false}));
      expect(await unmute, CircleMuteFeedback.unmuted);
      expect(
        c
            .read(practiceCircleMuteListProvider)
            .requireValue
            .list
            .authors
            .map((a) => a.id),
        ['pb_004', 'pb_003'],
      );
    });

    test('畫面上的清單不是送來的帳號的：不送；換帳號之後新的那一份還沒讀到時，Riverpod 留著的前一份也不算（#243）',
        () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final listGate = _Gate();
      var gated = false;
      final server = _Server(
        listMutes: (body) => gated ? listGate.call(body) : _ok(_muteList()),
      );
      // 每個帳號一登入就知道回報與靜音開著：換成 user-2 之後馬上去讀他的清單。
      final c = ProviderContainer(overrides: [
        practiceCollectionOwnerProvider.overrideWith((ref) => owner.stream),
        practiceChatApiServiceProvider.overrideWithValue(
          PracticeChatApiService(invoker: server.invoke),
        ),
        practiceCircleFeedSnapshotStoreProvider.overrideWithValue(
          InMemoryPracticeCircleFeedSnapshotStore(),
        ),
        practiceCircleActivityUnreadProvider
            .overrideWith(_FeaturesKnownForEveryone.new),
      ]);
      addTearDown(c.dispose);
      owner.add('user-1');
      await open(c);
      final notifier = c.read(practiceCircleMuteListProvider.notifier);
      expect(await notifier.unmute(_mimiTarget, owner: 'user-2'), isNull,
          reason: '這份清單是 user-1 的');
      expect(await notifier.unmute(_mimiTarget, owner: null), isNull);

      gated = true;
      owner.add('user-2');
      await pumpEventQueue();
      expect(listGate.pending, hasLength(1), reason: 'user-2 的清單還在讀');
      expect(
          c.read(practiceCircleMuteListProvider).valueOrNull?.owner, 'user-1',
          reason: 'Riverpod 留著前一份');
      expect(_state(c).owner, 'user-2');
      expect(await notifier.unmute(_mimiTarget, owner: 'user-2'), isNull);
      expect(server.actionCalls('mute'), isEmpty);

      // 讀到 user-2 的清單之後照常取消。
      listGate.pending.single.complete(_ok(_muteList()));
      await pumpEventQueue();
      expect(
        c.read(practiceCircleMuteListProvider).requireValue.owner,
        'user-2',
      );
      expect(await notifier.unmute(_mimiTarget, owner: 'user-2'),
          CircleMuteFeedback.unmuted);
      expect(server.actionCalls('mute').single['authorId'], 'pb_002');
    });

    test('取消的期間換帳號：新帳號的清單不動', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final gate = _Gate();
      final server = _Server(
        mute: gate.call,
        listMutes: (_) => _ok(_muteList()),
      );
      final c = _container(server, owner: owner.stream);
      owner.add('user-1');
      await open(c);
      final unmute = c
          .read(practiceCircleMuteListProvider.notifier)
          .unmute(_mimiTarget, owner: 'user-1');
      await pumpEventQueue();

      owner.add('user-2');
      await pumpEventQueue();
      // 新帳號要等動態的第一頁說回報與靜音開著才讀（同直接打開網址）。
      await loadFeed(c);
      final next = await c.read(practiceCircleMuteListProvider.future);
      expect([next.owner, next.unavailable], ['user-2', isFalse]);

      gate.pending.single
          .complete(_ok({'muted': false, 'changed': true, 'capped': false}));
      expect(await unmute, isNull);
      expect(authorIds(c), ['pb_002', 'pb_003']);
    });
    test('這次登入還不知道回報與靜音開著（直接打開網址）：不送、休息中，重整也不送；動態的第一頁讀到開著才讀',
        () async {
      final server = _Server();
      final c = _container(server, knowFeatures: false);
      final state = await open(c);
      expect([state.owner, state.unavailable], ['user-1', isTrue]);
      await c.read(practiceCircleMuteListProvider.notifier).refresh();
      expect(c.read(practiceCircleMuteListProvider).requireValue.unavailable,
          isTrue);
      expect(server.actionCalls('list_mutes'), isEmpty);

      await loadFeed(c);
      final loaded = await c.read(practiceCircleMuteListProvider.future);
      expect(loaded.unavailable, isFalse);
      expect(authorIds(c), ['pb_002', 'pb_003']);
      expect(server.actionCalls('list_mutes'), hasLength(1));
    });

    test('動態的第一頁說回報與靜音關著（或生活圈關著）：不送、休息中', () async {
      for (final page in [
        _ok(_feedPage(reports: false)),
        _error(400, 'invalid_mode'),
      ]) {
        final server = _Server(feed: (_) => page);
        final c = _container(server);
        await open(c);
        expect(server.actionCalls('list_mutes'), hasLength(1),
            reason: '測試的起點知道開著');
        await loadFeed(c);
        expect(c.read(practiceCircleActivityUnreadProvider).reports, isFalse);
        final state = await c.read(practiceCircleMuteListProvider.future);
        expect(state.unavailable, isTrue);
        await c.read(practiceCircleMuteListProvider.notifier).refresh();
        expect(server.actionCalls('list_mutes'), hasLength(1));
      }
    });

    test('server 說沒開（400）：記成沒開，重整也不再送；動態的第一頁再讀到開著才又讀', () async {
      var listResponse = _error(400, 'invalid_mode');
      final server = _Server(listMutes: (_) => listResponse);
      final c = _container(server);
      expect((await open(c)).unavailable, isTrue);
      await pumpEventQueue();
      expect(c.read(practiceCircleActivityUnreadProvider).reports, isFalse);
      expect(c.read(practiceCircleActivityUnreadProvider).replies, isTrue,
          reason: '「已靜音」頁的讀取不說留言開著沒有：不動它');
      await c.read(practiceCircleMuteListProvider.notifier).refresh();
      await pumpEventQueue();
      expect(c.read(practiceCircleMuteListProvider).requireValue.unavailable,
          isTrue);
      expect(server.actionCalls('list_mutes'), hasLength(1));

      listResponse = _ok(_muteList());
      await loadFeed(c);
      final reopened = await c.read(practiceCircleMuteListProvider.future);
      expect(reopened.unavailable, isFalse);
      expect(server.actionCalls('list_mutes'), hasLength(2));
    });

    test('活動頁的讀取說留言沒開：只記留言沒開，回報與靜音照舊開著，「已靜音」頁照樣讀', () async {
      final server = _Server(
        activity: (_) => _error(404, 'practice_circle_activity_unavailable'),
      );
      final c = _container(server);
      c.listen(practiceCircleActivityProvider, (_, __) {});
      expect((await c.read(practiceCircleActivityProvider.future)).unavailable,
          isTrue);
      await pumpEventQueue();
      final known = c.read(practiceCircleActivityUnreadProvider);
      expect(known.replies, isFalse);
      expect(known.reports, isTrue, reason: '活動頁的讀取不說回報與靜音開著沒有：不動它');
      expect((await open(c)).unavailable, isFalse);
      expect(server.actionCalls('list_mutes'), hasLength(1));
    });

    test('動態翻頁讀到生活圈關了：也記成回報與靜音沒開，「已靜音」頁不讀', () async {
      var circleOff = false;
      final server = _Server(
        feed: (_) => circleOff
            ? _error(400, 'invalid_mode')
            : _ok({..._feedPage(), 'nextCursor': 'f2'}),
      );
      final c = _container(server, knowFeatures: false);
      await loadFeed(c);
      expect(c.read(practiceCircleActivityUnreadProvider).reports, isTrue);

      circleOff = true;
      await c.read(practiceCircleFeedProvider(forYou).notifier).loadMore();
      await pumpEventQueue();
      expect(server.callsOf('practice_circle_feed').last['cursor'], 'f2');
      expect(c.read(practiceCircleActivityUnreadProvider).reports, isFalse);
      expect((await open(c)).unavailable, isTrue);
      expect(server.actionCalls('list_mutes'), isEmpty);
    });

    test('「已靜音」頁的讀取比動態早送出、晚回來說沒開：照比較晚送出的動態（號碼照送出的先後）',
        () async {
      final listGate = _Gate();
      final feedGate = _Gate();
      final server = _Server(listMutes: listGate.call, feed: feedGate.call);
      final c = _container(server);
      c.listen(practiceCircleMuteListProvider, (_, __) {});
      await pumpEventQueue();
      expect(listGate.pending, hasLength(1));
      c.listen(practiceCircleFeedProvider(forYou), (_, __) {});
      await pumpEventQueue();
      expect(feedGate.pending, hasLength(1));

      feedGate.pending.single.complete(_ok(_feedPage()));
      await pumpEventQueue();
      listGate.pending.single.complete(_error(400, 'invalid_mode'));
      await pumpEventQueue();
      expect(c.read(practiceCircleActivityUnreadProvider).reports, isTrue,
          reason: '比較早送出的那一次不蓋過比較晚送出的');
    });

    test('活動頁的讀取說留言沒開之後，比它早送出的動態才回來說回報與靜音關著：照動態的記成關著（第 2 輪預審 P3）',
        () async {
      final feedGate = _Gate();
      final server = _Server(
        feed: feedGate.call,
        activity: (_) => _error(404, 'practice_circle_activity_unavailable'),
      );
      final c = _container(server);
      c.listen(practiceCircleFeedProvider(forYou), (_, __) {});
      await pumpEventQueue();
      expect(feedGate.pending, hasLength(1));
      c.listen(practiceCircleActivityProvider, (_, __) {});
      expect((await c.read(practiceCircleActivityProvider.future)).unavailable,
          isTrue);
      await pumpEventQueue();
      expect(c.read(practiceCircleActivityUnreadProvider).replies, isFalse);

      feedGate.pending.single.complete(_ok(_feedPage(reports: false)));
      await pumpEventQueue();
      final known = c.read(practiceCircleActivityUnreadProvider);
      expect(known.reports, isFalse,
          reason: '活動頁的讀取沒說回報與靜音開著沒有，不擋比它早送出的動態');
      expect(known.replies, isFalse, reason: '留言照比較晚送出的活動頁');
      expect((await open(c)).unavailable, isTrue);
      expect(server.actionCalls('list_mutes'), isEmpty);
    });

    test('「已靜音」頁的讀取說沒開之後，比它早送出的動態才回來說留言關著：照動態的記成關著（第 2 輪預審 P3）',
        () async {
      final feedGate = _Gate();
      final server = _Server(
        feed: feedGate.call,
        listMutes: (_) => _error(400, 'invalid_mode'),
      );
      final c = _container(server);
      c.listen(practiceCircleFeedProvider(forYou), (_, __) {});
      await pumpEventQueue();
      expect(feedGate.pending, hasLength(1));
      expect((await open(c)).unavailable, isTrue);
      await pumpEventQueue();
      expect(c.read(practiceCircleActivityUnreadProvider).reports, isFalse);

      // 這一頁的留言沒開、回報與靜音開著。
      feedGate.pending.single.complete(_ok(_feedPage()));
      await pumpEventQueue();
      final known = c.read(practiceCircleActivityUnreadProvider);
      expect(known.replies, isFalse,
          reason: '「已靜音」頁的讀取沒說留言開著沒有，不擋比它早送出的動態');
      expect(known.reports, isFalse, reason: '回報與靜音照比較晚送出的「已靜音」頁');
      c.listen(practiceCircleActivityProvider, (_, __) {});
      expect((await c.read(practiceCircleActivityProvider.future)).unavailable,
          isTrue);
      expect(server.callsOf('practice_circle_activity'), isEmpty);
    });

    test('同一個帳號登出再登入：上一次登入還在路上的動態讀取，回來時不收回報與靜音的開關', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final feedGate = _Gate();
      var gateFeed = false;
      final server = _Server(
        feed: (body) => gateFeed ? feedGate(body) : _ok(_feedPage()),
      );
      final c = _container(server, owner: owner.stream, knowFeatures: false);
      owner.add('user-1');
      await loadFeed(c);
      expect(c.read(practiceCircleActivityUnreadProvider).reports, isTrue);

      // 上一次登入：動態的重整送出了，還沒回來。
      gateFeed = true;
      final refresh =
          c.read(practiceCircleFeedProvider(forYou).notifier).refresh();
      await pumpEventQueue();
      expect(feedGate.pending, hasLength(1));

      // 登出再登入同一個帳號；新登入的動態也還沒回來。
      owner.add(null);
      await pumpEventQueue();
      owner.add('user-1');
      await pumpEventQueue();
      expect(feedGate.pending, hasLength(2));
      expect(c.read(practiceCircleActivityUnreadProvider).reports, isNull);

      // 上一次登入的讀取先回來：帳號一樣，也不收。
      feedGate.pending.first.complete(_ok(_feedPage()));
      await refresh;
      await pumpEventQueue();
      expect(c.read(practiceCircleActivityUnreadProvider).reports, isNull,
          reason: '上一次登入的讀取不收');
      expect((await open(c)).unavailable, isTrue);
      expect(server.actionCalls('list_mutes'), isEmpty);

      // 新登入的讀取回來，才知道開著、才讀。
      feedGate.pending.last.complete(_ok(_feedPage()));
      await pumpEventQueue();
      expect(c.read(practiceCircleActivityUnreadProvider).reports, isTrue);
      expect((await c.read(practiceCircleMuteListProvider.future)).unavailable,
          isFalse);
      expect(server.actionCalls('list_mutes'), hasLength(1));
    });

    test('重新讀的期間取消成功、重新讀的比較晚回來：取消的那一筆照樣不列；之後才開始的讀取照 server 的（預審 P3）',
        () async {
      final listGate = _Gate();
      var gated = false;
      final server = _Server(
        listMutes: (body) => gated ? listGate(body) : _ok(_muteList()),
      );
      final c = _container(server);
      await open(c);
      final notifier = c.read(practiceCircleMuteListProvider.notifier);

      gated = true;
      final refresh = notifier.refresh();
      await pumpEventQueue();
      expect(listGate.pending, hasLength(1));
      expect(await notifier.unmute(_mimiTarget, owner: 'user-1'),
          CircleMuteFeedback.unmuted);
      expect(authorIds(c), ['pb_003']);

      // server 在取消之前就讀好了：那一份還有米米。
      listGate.pending.single.complete(_ok(_muteList()));
      await refresh;
      expect(authorIds(c), ['pb_003']);
      expect(
        c.read(practiceCircleMuteListProvider).requireValue.list.topics,
        hasLength(1),
        reason: '只拿掉取消的那一筆',
      );

      gated = false;
      await notifier.refresh();
      expect(authorIds(c), ['pb_002', 'pb_003'],
          reason: '取消之後才開始讀：server 還列著就照列（例如在別的裝置又靜音了）');
    });
  });

  group('選單的大小', () {
    // 3.5 倍是 iOS 最大的輔助字級：整個螢幕也放不下，走「可以捲」那一條（第 2 輪預審 P3）。
    for (final scale in [1.3, 2.0, 3.5]) {
      testWidgets('375×667、字放大 $scale 倍：選單與回報原因放不下時可以捲，「其他」點得到（預審 P2）',
          (tester) async {
        tester.view.physicalSize = const Size(375, 667);
        tester.view.devicePixelRatio = 1;
        tester.platformDispatcher.textScaleFactorTestValue = scale;
        addTearDown(tester.view.reset);
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        final server = _Server();
        await tester.pumpWidget(_menuHost(
          server,
          CircleModerationSubject(
            author: _authorOf(_kai()),
            kind: CircleReportTargetKind.post,
            targetKey: _postB,
            topicCode: 'D01',
            topicLabel: '美食',
            owner: 'user-1',
          ),
        ));
        await _settle(tester);

        await tester.tap(find.byKey(const ValueKey('open-menu')));
        await _settle(tester);
        expect(find.byKey(_menuKey), findsOneWidget);
        expect(tester.takeException(), isNull, reason: '沒有超出邊界');
        await tester.ensureVisible(find.byKey(_muteTopicItem));
        await _settle(tester);
        expect(find.byKey(_muteTopicItem).hitTestable(), findsOneWidget);

        await _tapKey(tester, _reportItem);
        expect(
          find.byKey(const ValueKey('circle-report-reasons')),
          findsOneWidget,
        );
        expect(tester.takeException(), isNull, reason: '沒有超出邊界');
        final reasons = tester.state<ScrollableState>(find.descendant(
          of: find.byKey(const ValueKey('circle-report-reasons')),
          matching: find.byType(Scrollable),
        ));
        if (scale <= 2.0) {
          // 比螢幕的 9/16 高也不截：底部選單跟著長高，五個原因不用捲就都看得到。
          expect(reasons.position.maxScrollExtent, 0, reason: '整份放得下，不用捲');
        } else {
          expect(reasons.position.maxScrollExtent, greaterThan(0),
              reason: '整個螢幕也放不下：可以捲');
        }
        const other = ValueKey('circle-report-reason-other');
        await tester.ensureVisible(find.byKey(other));
        await _settle(tester);
        expect(find.byKey(other).hitTestable(), findsOneWidget);
        await _tapKey(tester, other);
        expect(server.actionCalls('report').single, {
          'mode': 'practice_circle_report',
          'action': 'report',
          'targetKey': _postB,
          'reason': 'other',
        });
        expect(tester.takeException(), isNull);
      });
    }
  });

  group('動態', () {
    testWidgets('回報與靜音沒開：貼文沒有「⋯」，右上角也沒有「已靜音」', (tester) async {
      _tallScreen(tester);
      await tester.pumpWidget(
        _app(_Server(feed: (_) => _ok(_feedPage(reports: false)))),
      );
      await _settle(tester);
      expect(_key('circle-post-$_postA'), findsOneWidget);
      expect(find.byType(CircleMoreButton), findsNothing);
      expect(find.byKey(PracticeCircleFeedScreen.moreKey), findsNothing);
    });

    testWidgets('還沒讀到動態（第一次載入中、讀取失敗）：不知道回報與靜音開不開，右上角沒有「⋯」',
        (tester) async {
      _tallScreen(tester);
      final gate = _Gate();
      await tester.pumpWidget(_app(_Server(feed: gate.call)));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.moreKey), findsNothing);

      gate.pending.single.complete(_error(500, 'internal_error'));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.errorKey), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.moreKey), findsNothing);
    });

    testWidgets('貼文的「⋯」→ 靜音作者：先確認，按取消不送；確認了才送，成功就地拿掉、跳提示',
        (tester) async {
      _tallScreen(tester);
      final server = _Server();
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.moreKey), findsOneWidget);

      await _openMenu(tester, _key('circle-post-more-$_postB'));
      expect(_itemLabel(tester, _reportItem), '回報這則貼文');
      expect(_itemLabel(tester, _muteItem), '靜音阿凱');
      expect(_itemLabel(tester, _muteTopicItem), '不想看「美食」');
      await _tapKey(tester, _muteItem);
      expect(find.byKey(_confirmKey), findsOneWidget);
      expect(find.text('靜音阿凱？'), findsOneWidget);
      expect(
        find.text(circleMuteAuthorMessage(_authorOf(_kai()))),
        findsOneWidget,
      );
      await _tapKey(tester, _confirmCancel);
      expect(find.byKey(_confirmKey), findsNothing);
      expect(server.actionCalls('mute'), isEmpty);
      expect(_key('circle-post-$_postB'), findsOneWidget);

      await _openMenu(tester, _key('circle-post-more-$_postB'));
      await _tapKey(tester, _muteItem);
      await _tapKey(tester, _confirmOk);
      expect(server.actionCalls('mute').single, {
        'mode': 'practice_circle_report',
        'action': 'mute',
        'authorId': 'pb_003',
        'muted': true,
      });
      expect(_key('circle-post-$_postB'), findsNothing);
      expect(_key('circle-comment-$_postA#w0.1'), findsNothing,
          reason: '米米的貼文預覽裡阿凱的留言也拿掉');
      expect(_key('circle-post-$_postA'), findsOneWidget);
      expect(_key('circle-post-$_postC'), findsOneWidget);
      expect(_snack('已靜音'), findsOneWidget);
      expect(server.callsOf('practice_circle_feed'), hasLength(1),
          reason: '就地拿掉，不重新讀');
    });

    testWidgets('不想看話題：那個話題的貼文與熱門的那一格一起拿掉；正在篩那個話題時回到全部',
        (tester) async {
      _tallScreen(tester);
      final server = _Server(
        feed: (body) => body['topic'] == 'D12'
            ? _ok(_feedPage(items: [
                _post(_postC, _fish(), topicCode: 'D12', topicTag: '運動'),
              ]))
            : _ok(_feedPage()),
      );
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      await tester.tap(_key('circle-topic-D12'));
      await _settle(tester);
      expect(_key('circle-post-$_postA'), findsNothing);
      expect(_key('circle-post-$_postC'), findsOneWidget);

      await _openMenu(tester, _key('circle-post-more-$_postC'));
      expect(_itemLabel(tester, _muteTopicItem), '不想看「運動」');
      await _tapKey(tester, _muteTopicItem);
      expect(find.text('不想看「運動」？'), findsOneWidget);
      expect(find.text(kCircleMuteTopicMessage), findsOneWidget);
      await _tapKey(tester, _confirmOk);

      expect(server.actionCalls('mute').single, {
        'mode': 'practice_circle_report',
        'action': 'mute',
        'topic': 'D12',
        'muted': true,
      });
      expect(_key('circle-topic-D12'), findsNothing);
      expect(_key('circle-topic-D01'), findsOneWidget);
      expect(_key('circle-post-$_postA'), findsOneWidget, reason: '回到全部');
      expect(_key('circle-post-$_postB'), findsOneWidget);
      expect(_key('circle-post-$_postC'), findsNothing);
      expect(_snack('已靜音'), findsOneWidget);
    });

    testWidgets('回報：先選原因；「頭像像真實人物」回報帳號，其他回報那一則；不改畫面，結果跳提示',
        (tester) async {
      _tallScreen(tester);
      final server = _Server();
      await tester.pumpWidget(_app(server));
      await _settle(tester);

      await _report(
        tester,
        _key('circle-post-more-$_postA'),
        CircleReportReason.offensive,
      );
      expect(server.actionCalls('report').single, {
        'mode': 'practice_circle_report',
        'action': 'report',
        'targetKey': _postA,
        'reason': 'offensive',
      });
      expect(_snack('已收到回報，謝謝你'), findsOneWidget);
      expect(_key('circle-post-$_postA'), findsOneWidget);

      await _report(
        tester,
        _key('circle-post-more-$_postA'),
        CircleReportReason.avatarRealPerson,
      );
      expect(server.actionCalls('report').last['targetKey'], 'pb_002');
      expect(server.actionCalls('report').last['reason'], 'avatar_real_person');

      server.report =
          (_) => _ok({'reported': false, 'duplicate': false, 'capped': true});
      await _report(
        tester,
        _key('circle-post-more-$_postB'),
        CircleReportReason.other,
      );
      expect(server.actionCalls('report').last['targetKey'], _postB);
      expect(_snack('今天回報太多次了，明天再試'), findsOneWidget);
      expect(server.actionCalls('mute'), isEmpty);
      expect(_key('circle-post-$_postB'), findsOneWidget);
    });

    testWidgets('靜音失敗：那一則留著，跳「沒有改成功」；送的期間選單裡的靜音停用', (tester) async {
      _tallScreen(tester);
      final gate = _Gate();
      final server = _Server(mute: gate.call);
      await tester.pumpWidget(_app(server));
      await _settle(tester);

      await _openMenu(tester, _key('circle-post-more-$_postB'));
      await _tapKey(tester, _muteItem);
      await _tapKey(tester, _confirmOk);
      expect(gate.pending, hasLength(1));
      expect(_key('circle-post-$_postB'), findsOneWidget, reason: '不樂觀');

      await _openMenu(tester, _key('circle-post-more-$_postB'));
      expect(_itemEnabled(tester, _muteItem), isFalse);
      expect(_itemEnabled(tester, _reportItem), isTrue);
      expect(_itemEnabled(tester, _muteTopicItem), isTrue);
      await tester.tap(find.byKey(_muteItem), warnIfMissed: false);
      await _settle(tester);
      expect(find.byKey(_confirmKey), findsNothing);
      await tester.tapAt(const Offset(400, 20));
      await _settle(tester);
      expect(find.byKey(_menuKey), findsNothing);

      gate.pending.single.complete(_error(500, 'practice_circle_failed'));
      await _settle(tester);
      expect(_key('circle-post-$_postB'), findsOneWidget);
      expect(_snack('沒有改成功，再試一次'), findsOneWidget);
      expect(server.actionCalls('mute'), hasLength(1));
    });

    testWidgets('選單開著的期間送完了：那一項不用重開就能再按（照最新的狀態畫，預審 P3）',
        (tester) async {
      _tallScreen(tester);
      final gate = _Gate();
      final server = _Server(mute: gate.call);
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      await _openMenu(tester, _key('circle-post-more-$_postB'));
      await _tapKey(tester, _muteItem);
      await _tapKey(tester, _confirmOk);
      await _openMenu(tester, _key('circle-post-more-$_postB'));
      expect(_itemEnabled(tester, _muteItem), isFalse);

      gate.pending.single.complete(_error(500, 'practice_circle_failed'));
      await _settle(tester);
      expect(find.byKey(_menuKey), findsOneWidget);
      expect(_itemEnabled(tester, _muteItem), isTrue);
    });

    testWidgets('貼文的「⋯」：點得到的範圍是 44×44，螢幕閱讀器念「回報或靜音」（預審 P3）',
        (tester) async {
      _tallScreen(tester);
      await tester.pumpWidget(_app(_Server()));
      await _settle(tester);
      final more = _key('circle-post-more-$_postB');
      expect(kCircleMoreButtonSize, 44);
      expect(tester.getSize(more), const Size(44, 44));

      final semantics = tester.ensureSemantics();
      await tester.pump();
      expect(
        tester.getSemantics(more),
        isSemantics(
          tooltip: CircleMoreButton.label,
          isButton: true,
          hasTapAction: true,
        ),
      );
      semantics.dispose();
    });

    testWidgets('第一頁全被這次的靜音拿掉、還有下一頁：不說沒有動態，照樣往下讀（預審 P3）',
        (tester) async {
      _tallScreen(tester);
      final firstPage = _Gate();
      final server = _Server(
        feed: (body) => body['cursor'] == null
            ? firstPage(body)
            : _ok(_feedPage(items: [
                _post(_postC, _fish(), topicCode: 'D12', topicTag: '運動'),
              ])),
      );
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      // 第一頁回來之前，這次已經靜音了阿凱。
      final mute = _containerOf(tester)
          .read(practiceCircleModerationProvider.notifier)
          .setMuted(_kaiTarget, muted: true, owner: 'user-1');
      await _settle(tester);
      expect(await mute, CircleMuteFeedback.muted);

      firstPage.pending.single.complete(_ok({
        ..._feedPage(items: [_post(_postB, _kai())]),
        'nextCursor': 'cursor-2',
      }));
      await _settle(tester);
      expect(find.byKey(PracticeCircleFeedScreen.emptyKey), findsNothing);
      final feeds = server.callsOf('practice_circle_feed');
      expect(feeds, hasLength(2), reason: '底部自動讀下一頁');
      expect(feeds.last['cursor'], 'cursor-2');
      expect(_key('circle-post-$_postB'), findsNothing);
      expect(_key('circle-post-$_postC'), findsOneWidget);
    });

    testWidgets('右上角的「⋯」→「已靜音」：打開已靜音頁，讀 server 的清單（開著沒有看動態的第一頁）',
        (tester) async {
      _tallScreen(tester);
      final server = _Server();
      await tester.pumpWidget(_app(server, knowFeatures: false));
      await _settle(tester);
      await tester.tap(find.byKey(PracticeCircleFeedScreen.moreKey));
      await _settle(tester);
      await tester.tap(find.byKey(PracticeCircleFeedScreen.mutedEntryKey));
      await _settle(tester);
      expect(find.byKey(PracticeCircleMutedScreen.listKey), findsOneWidget);
      expect(_key('circle-muted-author-pb_002'), findsOneWidget);
      expect(server.actionCalls('list_mutes'), hasLength(1));
    });
  });

  group('串詳情', () {
    testWidgets('留言的「⋯」→ 靜音：那位的留言連同接在底下的就地拿掉；選單沒有話題那一項',
        (tester) async {
      _tallScreen(tester);
      final server = _Server();
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postA)),
      );
      await _settle(tester);
      expect(_key('circle-comment-$_postA#w0.1'), findsOneWidget);
      expect(_key('circle-comment-$_postA#w0.2'), findsOneWidget);

      await _openMenu(tester, _key('circle-comment-more-$_postA#w0.1'));
      expect(_itemLabel(tester, _reportItem), '回報這則留言');
      expect(_itemLabel(tester, _muteItem), '靜音阿凱');
      expect(find.byKey(_muteTopicItem), findsNothing);
      await _tapKey(tester, _muteItem);
      await _tapKey(tester, _confirmOk);

      expect(server.actionCalls('mute').single['authorId'], 'pb_003');
      expect(_key('circle-comment-$_postA#w0.1'), findsNothing);
      expect(_key('circle-comment-$_postA#w0.2'), findsNothing,
          reason: '接在阿凱底下的也拿掉');
      expect(_key('circle-comment-$_postA#w0.3'), findsOneWidget);
      expect(find.byKey(CircleReplyClosedBar.barKey), findsNothing,
          reason: '貼文的作者不是阿凱，照樣能留言');
      expect(_snack('已靜音'), findsOneWidget);
    });

    testWidgets('AI 給你的回覆的「⋯」：回報這則回覆送 u: 鍵；你自己的回覆沒有「⋯」',
        (tester) async {
      _tallScreen(tester);
      final server = _Server(
        thread: (_) => _ok(_threadBody(
          comments: const [],
          myBranch: [
            _branchNode(1, parentKey: _postA, mine: true),
            _branchNode(2, parentKey: _node(1), mine: false, author: _fish()),
          ],
        )),
      );
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postA)),
      );
      await _settle(tester);
      expect(_key('circle-comment-${_node(2)}'), findsOneWidget);
      expect(_key('circle-comment-more-${_node(1)}'), findsNothing);

      await _openMenu(tester, _key('circle-comment-more-${_node(2)}'));
      expect(_itemLabel(tester, _reportItem), '回報這則回覆');
      expect(_itemLabel(tester, _muteItem), '靜音小魚');
      await _tapKey(tester, _reportItem);
      await _tapKey(
        tester,
        const ValueKey('circle-report-reason-misinformation'),
      );
      expect(server.actionCalls('report').single, {
        'mode': 'practice_circle_report',
        'action': 'report',
        'targetKey': _node(2),
        'reason': 'misinformation',
      });
      expect(_snack('已收到回報，謝謝你'), findsOneWidget);
    });

    testWidgets('AI 給你的回覆的作者被靜音：那一則就地拿掉，你的回覆上的「{名字}按了讚」也拿掉',
        (tester) async {
      _tallScreen(tester);
      final server = _Server(
        thread: (_) => _ok(_threadBody(
          comments: const [],
          myBranch: [
            _branchNode(1, parentKey: _postA, mine: true, likedBy: _fish()),
            _branchNode(2, parentKey: _node(1), mine: false, author: _fish()),
            _branchNode(3, parentKey: _postA, mine: true, likedBy: _kai()),
          ],
        )),
      );
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postA)),
      );
      await _settle(tester);
      expect(_key('circle-comment-${_node(2)}'), findsOneWidget);
      expect(find.text('小魚按了讚'), findsOneWidget);
      expect(find.text('阿凱按了讚'), findsOneWidget);

      await _openMenu(tester, _key('circle-comment-more-${_node(2)}'));
      await _tapKey(tester, _muteItem);
      await _tapKey(tester, _confirmOk);
      expect(server.actionCalls('mute').single['authorId'], 'pb_004');
      expect(_key('circle-comment-${_node(2)}'), findsNothing);
      expect(_key('circle-comment-${_node(1)}'), findsOneWidget,
          reason: '你自己的回覆照樣在');
      expect(find.text('小魚按了讚'), findsNothing);
      expect(find.text('阿凱按了讚'), findsOneWidget);
    });

    testWidgets('留言的「⋯」也是整則的自訂動作「回報或靜音」：從那裡打開同一個選單（預審 P3）',
        (tester) async {
      _tallScreen(tester);
      await tester.pumpWidget(
        _app(_Server(), location: circleThreadLocation(_postA)),
      );
      await _settle(tester);
      final semantics = tester.ensureSemantics();
      await tester.pump();
      final node = tester.getSemantics(_key('circle-comment-$_postA#w0.1'));
      final actions = {
        for (final id
            in node.getSemanticsData().customSemanticsActionIds ?? const [])
          CustomSemanticsAction.getAction(id)!.label: id,
      };
      expect(actions.keys, contains(CircleMoreButton.label));

      node.owner!.performAction(
        node.id,
        SemanticsAction.customAction,
        actions[CircleMoreButton.label],
      );
      await _settle(tester);
      expect(find.byKey(_menuKey), findsOneWidget);
      expect(_itemLabel(tester, _muteItem), '靜音阿凱');
      semantics.dispose();
    });

    testWidgets('貼文的「⋯」→ 靜音作者：貼文照樣顯示，回覆框換成一行字；選單換成取消靜音',
        (tester) async {
      _tallScreen(tester);
      final server = _Server();
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postA)),
      );
      await _settle(tester);
      expect(find.byKey(CircleReplyClosedBar.barKey), findsNothing);
      expect(_key('circle-reply-to-$_postA#w0.1'), findsOneWidget);
      expect(_key('circle-reply-to-$_postA#w0.3'), findsOneWidget);

      await _openMenu(tester, _key('circle-post-more-$_postA'));
      await _tapKey(tester, _muteItem);
      await _tapKey(tester, _confirmOk);
      expect(server.actionCalls('mute').single['authorId'], 'pb_002');
      expect(_key('circle-post-$_postA'), findsOneWidget);
      expect(find.byKey(CircleReplyClosedBar.barKey), findsOneWidget);
      expect(_key('circle-reply-to-$_postA#w0.1'), findsNothing,
          reason: '留言底下的「回覆」也拿掉（server 一樣回 409 author_muted）');
      expect(_key('circle-reply-to-$_postA#w0.3'), findsNothing);

      await _openMenu(tester, _key('circle-post-more-$_postA'));
      expect(_itemLabel(tester, _unmuteItem), '取消靜音米米');
      expect(find.byKey(_muteItem), findsNothing);
      await _tapKey(tester, _unmuteItem);
      expect(find.byKey(_confirmKey), findsNothing, reason: '取消靜音不用確認');
      expect(server.actionCalls('mute').last['muted'], isFalse);
      expect(find.byKey(CircleReplyClosedBar.barKey), findsNothing);
      expect(_key('circle-reply-to-$_postA#w0.3'), findsOneWidget);
      expect(_snack('已取消靜音'), findsOneWidget);
    });

    testWidgets('貼文的「⋯」→ 不想看話題：串詳情照樣顯示、照樣能留言；之後選單不再列這個話題',
        (tester) async {
      _tallScreen(tester);
      final server = _Server();
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postA)),
      );
      await _settle(tester);

      await _openMenu(tester, _key('circle-post-more-$_postA'));
      expect(_itemLabel(tester, _muteTopicItem), '不想看「美食」');
      await _tapKey(tester, _muteTopicItem);
      await _tapKey(tester, _confirmOk);
      expect(server.actionCalls('mute').single, {
        'mode': 'practice_circle_report',
        'action': 'mute',
        'topic': 'D01',
        'muted': true,
      });
      expect(_key('circle-post-$_postA'), findsOneWidget,
          reason: '話題靜音只管動態');
      expect(_key('circle-comment-$_postA#w0.1'), findsOneWidget);
      expect(find.byKey(CircleReplyClosedBar.barKey), findsNothing);
      expect(_snack('已靜音'), findsOneWidget);

      await _openMenu(tester, _key('circle-post-more-$_postA'));
      expect(find.byKey(_muteTopicItem), findsNothing,
          reason: '已經不想看的話題不再列');
      expect(_itemLabel(tester, _reportItem), '回報這則貼文');
      expect(_itemLabel(tester, _muteItem), '靜音米米');
    });

    // 預審 P2-1：回的那一則被拿掉之後，送出的回覆接不上、看不到，字也清掉了。
    testWidgets('回覆框正在回的那一則被拿掉（它回的那一則的作者被靜音）：不再回它、字留著；再送是回貼文',
        (tester) async {
      _tallScreen(tester);
      _consent(granted: true);
      final server = _Server();
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postA)),
      );
      await _settle(tester);
      await _replyTo(tester, '$_postA#w0.2', '我也覺得');

      // 靜音阿凱：小魚回阿凱的那一則跟著拿掉。
      await _openMenu(tester, _key('circle-comment-more-$_postA#w0.1'));
      await _tapKey(tester, _muteItem);
      await _tapKey(tester, _confirmOk);
      expect(_key('circle-comment-$_postA#w0.2'), findsNothing);
      expect(find.byKey(CircleReplyComposer.targetKey), findsNothing);
      expect(_draft(tester), '我也覺得');

      await _dismissSnack(tester);
      await tester.tap(find.byKey(CircleReplyComposer.sendKey));
      await _settle(tester);
      expect(server.replyCalls.single['parentKey'], _postA);
      expect(server.replyCalls.single['body'], '我也覺得');
    });

    testWidgets('問同意的期間回的那一則被拿掉：不送、字留著，回覆框不再顯示回誰', (tester) async {
      _tallScreen(tester);
      _consent(granted: false);
      final gate = _Gate();
      final server = _Server(mute: gate.call);
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postA)),
      );
      await _settle(tester);
      await _replyTo(tester, '$_postA#w0.1', '真的嗎');

      // 靜音阿凱送出去了，還沒回來：那一則還在、回覆框照樣回他。
      await _openMenu(tester, _key('circle-comment-more-$_postA#w0.1'));
      await _tapKey(tester, _muteItem);
      await _tapKey(tester, _confirmOk);
      expect(gate.pending, hasLength(1));
      expect(find.byKey(CircleReplyComposer.targetKey), findsOneWidget);

      // 按送出：第一次留言先問同意；問的期間靜音成功了。
      await tester.tap(find.byKey(CircleReplyComposer.sendKey));
      await _settle(tester);
      expect(find.text('資料使用說明'), findsOneWidget);
      gate.pending.single.complete(
        _ok({'muted': true, 'changed': true, 'capped': false}),
      );
      await _settle(tester);
      await tester.ensureVisible(find.byType(CheckboxListTile));
      await tester.tap(find.byType(CheckboxListTile));
      await _settle(tester);
      await tester.ensureVisible(find.text('同意並繼續'));
      await tester.tap(find.text('同意並繼續'));
      await _settle(tester);
      expect(find.text('資料使用說明'), findsNothing);

      expect(server.replyCalls, isEmpty);
      expect(_key('circle-comment-$_postA#w0.1'), findsNothing);
      expect(find.byKey(CircleReplyComposer.targetKey), findsNothing);
      expect(_draft(tester), '真的嗎');

      // 再按一次就是回貼文（同意過了，不再問）。
      await _dismissSnack(tester);
      await tester.tap(find.byKey(CircleReplyComposer.sendKey));
      await _settle(tester);
      expect(server.replyCalls.single['parentKey'], _postA);
    });

    // 預審 P3-4：你的回覆接在被拿掉的留言底下時，留言區空著卻沒有「還沒有人留言」。
    testWidgets('留言都被拿掉、只剩接不上的你的回覆：照樣寫「還沒有人留言」', (tester) async {
      _tallScreen(tester);
      final server = _Server(
        thread: (_) => _ok(_threadBody(
          comments: [_comment(_postA, 1, _kai())],
          myBranch: [_branchNode(1, parentKey: '$_postA#w0.1', mine: true)],
        )),
      );
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postA)),
      );
      await _settle(tester);
      expect(_key('circle-comment-${_node(1)}'), findsOneWidget);
      expect(find.byKey(PracticeCircleThreadScreen.noCommentsKey), findsNothing);

      await _openMenu(tester, _key('circle-comment-more-$_postA#w0.1'));
      await _tapKey(tester, _muteItem);
      await _tapKey(tester, _confirmOk);
      expect(_key('circle-comment-$_postA#w0.1'), findsNothing);
      expect(_key('circle-comment-${_node(1)}'), findsNothing);
      expect(
        find.byKey(PracticeCircleThreadScreen.noCommentsKey),
        findsOneWidget,
      );
    });

    testWidgets('回報與靜音沒開：串詳情沒有「⋯」', (tester) async {
      _tallScreen(tester);
      await tester.pumpWidget(_app(
        _Server(thread: (_) => _ok(_threadBody(reports: false))),
        location: circleThreadLocation(_postA),
      ));
      await _settle(tester);
      expect(_key('circle-comment-$_postA#w0.1'), findsOneWidget);
      expect(find.byType(CircleMoreButton), findsNothing);
    });
  });

  group('個人頁', () {
    _Respond profileServer({
      Map<String, Object?>? author,
      bool? muted = false,
      List<Object?> replies = const [],
    }) =>
        (body) => _ok(body['tab'] == 'replies'
            ? _profileBody(
                author: author,
                muted: muted,
                tab: 'replies',
                items: replies,
              )
            : _profileBody(author: author, muted: muted));

    testWidgets('沒帶 muted（旗標關著）：卡片與貼文都沒有「⋯」，也沒有已靜音的那一塊',
        (tester) async {
      _tallScreen(tester);
      await tester.pumpWidget(_app(
        _Server(profile: profileServer(muted: null)),
        location: circleProfileLocation('pb_002'),
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleProfileScreen.headerKey), findsOneWidget);
      expect(_key('circle-post-$_postA'), findsOneWidget);
      expect(find.byType(CircleMoreButton), findsNothing);
      expect(find.byKey(PracticeCircleProfileScreen.mutedKey), findsNothing);
    });

    testWidgets('卡片的「⋯」→ 靜音：確認後出現已靜音的說明；貼文照樣列；「取消靜音」不用確認',
        (tester) async {
      _tallScreen(tester);
      final server = _Server(profile: profileServer());
      await tester.pumpWidget(
        _app(server, location: circleProfileLocation('pb_002')),
      );
      await _settle(tester);
      expect(find.byKey(PracticeCircleProfileScreen.mutedKey), findsNothing);

      await _openMenu(tester, find.byKey(PracticeCircleProfileScreen.moreKey));
      expect(_itemLabel(tester, _reportItem), '回報這個帳號');
      expect(_itemLabel(tester, _muteItem), '靜音米米');
      expect(find.byKey(_muteTopicItem), findsNothing);
      await _tapKey(tester, _muteItem);
      expect(find.text('靜音米米？'), findsOneWidget);
      await _tapKey(tester, _confirmOk);

      expect(server.actionCalls('mute').single['authorId'], 'pb_002');
      expect(find.byKey(PracticeCircleProfileScreen.mutedKey), findsOneWidget);
      expect(
        find.text(PracticeCircleProfileScreen.mutedText(_authorOf(_mimi()))),
        findsOneWidget,
      );
      expect(_key('circle-post-$_postA'), findsOneWidget,
          reason: '貼文分頁照常列（同 server）');
      expect(_key('circle-comment-$_postA#w0.1'), findsOneWidget,
          reason: '預覽裡阿凱的留言不受影響');

      await _tapKey(tester, PracticeCircleProfileScreen.unmuteKey);
      expect(find.byKey(_confirmKey), findsNothing);
      expect(server.actionCalls('mute').last, {
        'mode': 'practice_circle_report',
        'action': 'mute',
        'authorId': 'pb_002',
        'muted': false,
      });
      expect(find.byKey(PracticeCircleProfileScreen.mutedKey), findsNothing);
      expect(_snack('已取消靜音'), findsOneWidget);
    });

    testWidgets('回報帳號：選哪個原因都送帳號 id', (tester) async {
      _tallScreen(tester);
      final server = _Server(profile: profileServer());
      await tester.pumpWidget(
        _app(server, location: circleProfileLocation('pb_002')),
      );
      await _settle(tester);
      await _report(
        tester,
        find.byKey(PracticeCircleProfileScreen.moreKey),
        CircleReportReason.offensive,
      );
      expect(server.actionCalls('report').single['targetKey'], 'pb_002');
      expect(_snack('已收到回報，謝謝你'), findsOneWidget);
    });

    testWidgets('server 說已靜音：一進來就有說明；她的說明講私訊不受影響、私訊照常；選單與貼文的「⋯」是取消靜音',
        (tester) async {
      _tallScreen(tester);
      final server = _Server(
        profile: (_) => _ok(_profileBody(
          author: _herAuthor(),
          muted: true,
          items: [_post(_herPost, _herAuthor(), topicCode: null, topicTag: null)],
        )),
        collection: {_her},
      );
      await tester.pumpWidget(
        _app(server, location: circleProfileLocation(_her)),
      );
      await _settle(tester);
      final text =
          PracticeCircleProfileScreen.mutedText(_authorOf(_herAuthor()));
      expect(text, contains('私訊不受影響'));
      expect(find.text(text), findsOneWidget);
      expect(find.byKey(PracticeCircleProfileScreen.dmKey), findsOneWidget);

      await _openMenu(tester, find.byKey(PracticeCircleProfileScreen.moreKey));
      expect(_itemLabel(tester, _unmuteItem), '取消靜音她本人');
      expect(find.byKey(_muteItem), findsNothing);
      await tester.tapAt(const Offset(400, 20));
      await _settle(tester);

      await _openMenu(tester, _key('circle-post-more-$_herPost'));
      expect(_itemLabel(tester, _unmuteItem), '取消靜音她本人');
      expect(find.byKey(_muteTopicItem), findsNothing, reason: '她的貼文沒有話題');
      await tester.tapAt(const Offset(400, 20));
      await _settle(tester);

      await _tapKey(tester, PracticeCircleProfileScreen.unmuteKey);
      expect(server.actionCalls('mute').single['muted'], isFalse);
      expect(find.byKey(PracticeCircleProfileScreen.mutedKey), findsNothing,
          reason: '這次取消的蓋過 server 先前說的');
      expect(find.byKey(PracticeCircleProfileScreen.dmKey), findsOneWidget);
    });

    testWidgets('回覆分頁：拿掉這次靜音的帳號的回覆與在他貼文底下的', (tester) async {
      _tallScreen(tester);
      final server = _Server(
        profile: profileServer(replies: [
          _profileReply(_postB, 1, _mimi(), _kai()),
          _profileReply(_postC, 2, _mimi(), _fish()),
        ]),
      );
      await tester.pumpWidget(
        _app(server, location: circleProfileLocation('pb_002')),
      );
      await _settle(tester);
      await tester.tap(find.descendant(
        of: find.byKey(PracticeCircleProfileScreen.tabsKey),
        matching: find.text('回覆'),
      ));
      await _settle(tester);
      expect(_key('circle-profile-reply-$_postB#w0.1'), findsOneWidget);
      expect(_key('circle-profile-reply-$_postC#w0.2'), findsOneWidget);

      final mute = _containerOf(tester)
          .read(practiceCircleModerationProvider.notifier)
          .setMuted(_kaiTarget, muted: true, owner: 'user-1');
      await _settle(tester);
      expect(await mute, CircleMuteFeedback.muted);
      await _settle(tester);
      expect(_key('circle-profile-reply-$_postB#w0.1'), findsNothing);
      expect(_key('circle-profile-reply-$_postC#w0.2'), findsOneWidget);

      // 靜音這位本人：回覆都是他的，分頁變成空的。
      await _openMenu(tester, find.byKey(PracticeCircleProfileScreen.moreKey));
      await _tapKey(tester, _muteItem);
      await _tapKey(tester, _confirmOk);
      expect(_key('circle-profile-reply-$_postC#w0.2'), findsNothing);
      expect(find.byKey(PracticeCircleProfileScreen.emptyKey), findsOneWidget);
    });
  });

  group('已靜音頁', () {
    testWidgets('列出帳號與話題（最近靜音的在前）；取消一筆就從清單拿掉、跳提示，不重新讀',
        (tester) async {
      _tallScreen(tester);
      final server = _Server();
      await tester.pumpWidget(_app(server, location: circleMutedLocation));
      await _settle(tester);
      expect(find.byKey(PracticeCircleMutedScreen.listKey), findsOneWidget);
      expect(find.text('帳號'), findsOneWidget);
      expect(find.text('話題'), findsOneWidget);
      expect(find.text('@handle_pb_002'), findsOneWidget);
      expect(find.text('運動'), findsOneWidget);
      expect(
        tester.getTopLeft(_key('circle-muted-author-pb_002')).dy,
        lessThan(tester.getTopLeft(_key('circle-muted-author-pb_003')).dy),
      );

      await _tapKey(
        tester,
        const ValueKey('circle-muted-unmute-author-pb_002'),
      );
      expect(server.actionCalls('mute').single, {
        'mode': 'practice_circle_report',
        'action': 'mute',
        'authorId': 'pb_002',
        'muted': false,
      });
      expect(_key('circle-muted-author-pb_002'), findsNothing);
      expect(_key('circle-muted-author-pb_003'), findsOneWidget);
      expect(_snack('已取消靜音'), findsOneWidget);

      await _tapKey(tester, const ValueKey('circle-muted-unmute-topic-D12'));
      expect(server.actionCalls('mute').last, {
        'mode': 'practice_circle_report',
        'action': 'mute',
        'topic': 'D12',
        'muted': false,
      });
      expect(_key('circle-muted-topic-D12'), findsNothing);
      expect(find.text('話題'), findsNothing);

      await _tapKey(
        tester,
        const ValueKey('circle-muted-unmute-author-pb_003'),
      );
      expect(find.byKey(PracticeCircleMutedScreen.emptyKey), findsOneWidget);
      expect(server.actionCalls('list_mutes'), hasLength(1));
    });

    testWidgets('取消失敗：那一列留著、跳提示；送的期間那一列的按鈕停用', (tester) async {
      _tallScreen(tester);
      final gate = _Gate();
      final server = _Server(mute: gate.call);
      await tester.pumpWidget(_app(server, location: circleMutedLocation));
      await _settle(tester);
      const button = ValueKey('circle-muted-unmute-author-pb_003');
      const other = ValueKey('circle-muted-unmute-author-pb_002');
      await _tapKey(tester, button);
      expect(tester.widget<OutlinedButton>(find.byKey(button)).onPressed,
          isNull);
      expect(tester.widget<OutlinedButton>(find.byKey(other)).onPressed,
          isNotNull);

      gate.pending.single.complete(_error(500, 'practice_circle_failed'));
      await _settle(tester);
      expect(_key('circle-muted-author-pb_003'), findsOneWidget);
      expect(_snack('沒有改成功，再試一次'), findsOneWidget);
      expect(tester.widget<OutlinedButton>(find.byKey(button)).onPressed,
          isNotNull);
    });

    testWidgets('什麼都沒靜音：說去哪裡靜音', (tester) async {
      _tallScreen(tester);
      await tester.pumpWidget(_app(
        _Server(
          listMutes: (_) => _ok(_muteList(authors: const [], topics: const [])),
        ),
        location: circleMutedLocation,
      ));
      await _settle(tester);
      expect(find.byKey(PracticeCircleMutedScreen.emptyKey), findsOneWidget);
      expect(find.text(PracticeCircleMutedScreen.emptyTitle), findsOneWidget);
      expect(find.text(PracticeCircleMutedScreen.emptyMessage), findsOneWidget);
    });

    for (final error in ['invalid_mode', 'invalid_report_request']) {
      testWidgets('server 沒有這份清單（400 $error）：休息中，不給重試', (tester) async {
        _tallScreen(tester);
        await tester.pumpWidget(_app(
          _Server(listMutes: (_) => _error(400, error)),
          location: circleMutedLocation,
        ));
        await _settle(tester);
        expect(
          find.byKey(PracticeCircleMutedScreen.unavailableKey),
          findsOneWidget,
        );
        expect(find.byKey(PracticeCircleMutedScreen.retryKey), findsNothing);
      });
    }

    testWidgets('讀取中；連不上時給重試，重試讀到就列出來', (tester) async {
      _tallScreen(tester);
      final gate = _Gate();
      final server = _Server(listMutes: gate.call);
      await tester.pumpWidget(_app(server, location: circleMutedLocation));
      await _settle(tester);
      expect(find.byKey(PracticeCircleMutedScreen.loadingKey), findsOneWidget);

      gate.pending.single.complete(_error(500, 'practice_circle_failed'));
      await _settle(tester);
      expect(find.byKey(PracticeCircleMutedScreen.errorKey), findsOneWidget);

      server.listMutes = (_) => _ok(_muteList());
      await _tapKey(tester, PracticeCircleMutedScreen.retryKey);
      expect(find.byKey(PracticeCircleMutedScreen.listKey), findsOneWidget);
      expect(server.actionCalls('list_mutes'), hasLength(2));
    });

    testWidgets('換帳號：第一個 frame 就不顯示前一個帳號的清單；底下的動態讀到新帳號的回報與靜音開著才讀',
        (tester) async {
      _tallScreen(tester);
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final feedGate = _Gate();
      final listGate = _Gate();
      var gated = false;
      final server = _Server(
        feed: (body) => gated ? feedGate(body) : _ok(_feedPage()),
        listMutes: (body) => gated ? listGate(body) : _ok(_muteList()),
      );
      // 從動態右上角的「⋯」進來（同產品）：動態留在底下，換帳號後重新讀第一頁。
      await tester.pumpWidget(
        _app(server, owner: owner.stream, knowFeatures: false),
      );
      owner.add('user-1');
      await _settle(tester);
      await tester.tap(find.byKey(PracticeCircleFeedScreen.moreKey));
      await _settle(tester);
      await tester.tap(find.byKey(PracticeCircleFeedScreen.mutedEntryKey));
      await _settle(tester);
      expect(_key('circle-muted-author-pb_002'), findsOneWidget);

      gated = true;
      owner.add('user-2');
      // 第一個 pump 把換帳號的事件送進去，第二個畫出換帳號後的第一個 frame（同活動頁）。
      await tester.pump();
      await tester.pump();
      expect(_key('circle-muted-author-pb_002'), findsNothing,
          reason: 'user-1 的清單不給 user-2 看');

      // 還不知道 user-2 的回報與靜音開著：不讀，顯示休息中（同直接打開網址）。iOS 登出會回登入頁、
      // 關掉這些畫面，平常走不到這裡。
      await _settle(tester);
      expect(
        find.byKey(PracticeCircleMutedScreen.unavailableKey),
        findsOneWidget,
      );
      expect(server.actionCalls('list_mutes'), hasLength(1));

      feedGate.pending.single.complete(_ok(_feedPage()));
      await _settle(tester);
      expect(server.actionCalls('list_mutes'), hasLength(2),
          reason: '底下的動態讀到 user-2 的回報與靜音開著，這時才讀');

      listGate.pending.single.complete(
        _ok(_muteList(authors: [_fish()], topics: const [])),
      );
      await _settle(tester);
      expect(_key('circle-muted-author-pb_004'), findsOneWidget);
      expect(_key('circle-muted-author-pb_002'), findsNothing);
    });

    testWidgets('直接打開網址、這次登入還沒讀過動態：休息中，不送；下拉重整也不送', (tester) async {
      _tallScreen(tester);
      final server = _Server();
      await tester.pumpWidget(
        _app(server, location: circleMutedLocation, knowFeatures: false),
      );
      await _settle(tester);
      expect(
        find.byKey(PracticeCircleMutedScreen.unavailableKey),
        findsOneWidget,
      );
      expect(find.byKey(PracticeCircleMutedScreen.retryKey), findsNothing);

      // 下拉重整走的就是這個（RefreshIndicator 的 onRefresh）。
      await _containerOf(tester)
          .read(practiceCircleMuteListProvider.notifier)
          .refresh();
      await _settle(tester);
      expect(
        find.byKey(PracticeCircleMutedScreen.unavailableKey),
        findsOneWidget,
      );
      expect(server.actionCalls('list_mutes'), isEmpty);
    });
  });

  group('活動頁', () {
    testWidgets('這次靜音的帳號的那幾筆就地拿掉', (tester) async {
      _tallScreen(tester);
      final server = _Server(
        // 留言開著：動態上有鈴鐺；活動頁要先從動態知道開著才讀（#162 主審 P1）。
        feed: (_) => _ok({..._feedPage(), 'features': _features(replies: true)}),
        activity: (_) => _ok(_activityPage([
          _activityItem(1, _kai()),
          _activityItem(2, _fish()),
        ])),
      );
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      await tester.tap(find.byKey(CircleActivityBell.buttonKey));
      await _settle(tester);
      expect(_key('circle-activity-${_node(1)}'), findsOneWidget);
      expect(_key('circle-activity-${_node(2)}'), findsOneWidget);

      final mute = _containerOf(tester)
          .read(practiceCircleModerationProvider.notifier)
          .setMuted(_kaiTarget, muted: true, owner: 'user-1');
      await _settle(tester);
      expect(await mute, CircleMuteFeedback.muted);
      await _settle(tester);
      expect(_key('circle-activity-${_node(1)}'), findsNothing);
      expect(_key('circle-activity-${_node(2)}'), findsOneWidget);
    });

    testWidgets('翻過頁之後才靜音：前面那頁的那幾筆照樣就地拿掉（翻頁不改回報與靜音開著沒有，第 2 輪預審 P3）',
        (tester) async {
      _tallScreen(tester);
      final server = _Server(
        feed: (_) => _ok({..._feedPage(), 'features': _features(replies: true)}),
        activity: (body) => _ok(body['cursor'] == null
            ? {
                ..._activityPage([_activityItem(1, _kai())]),
                'nextCursor': 'a2',
              }
            : _activityPage([_activityItem(2, _fish())])),
      );
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      await tester.tap(find.byKey(CircleActivityBell.buttonKey));
      await _settle(tester);
      expect(server.callsOf('practice_circle_activity').last['cursor'], 'a2',
          reason: '底部自己讀了下一頁');
      expect(_key('circle-activity-${_node(1)}'), findsOneWidget);
      expect(_key('circle-activity-${_node(2)}'), findsOneWidget);

      final mute = _containerOf(tester)
          .read(practiceCircleModerationProvider.notifier)
          .setMuted(_kaiTarget, muted: true, owner: 'user-1');
      await _settle(tester);
      expect(await mute, CircleMuteFeedback.muted);
      await _settle(tester);
      expect(_key('circle-activity-${_node(1)}'), findsNothing);
      expect(_key('circle-activity-${_node(2)}'), findsOneWidget);
    });
  });

  // 預審 P3：旗標中途關掉之後 server 不再篩靜音，這次在 App 裡靜音的也不再拿掉（那時沒有「⋯」、
  // 也沒有「已靜音」頁可以取消）。
  group('回報與靜音中途關掉', () {
    /// 這次在 App 裡靜音 [target]（直接叫共用的狀態，server 回 ok）。
    Future<void> muteNow(WidgetTester tester, CircleMuteTarget target) async {
      final mute = _containerOf(tester)
          .read(practiceCircleModerationProvider.notifier)
          .setMuted(target, muted: true, owner: 'user-1');
      await _settle(tester);
      expect(await mute, CircleMuteFeedback.muted);
      await _settle(tester);
    }

    testWidgets('動態：重新讀到旗標關著的那一頁，靜音的帳號的貼文與預覽照 server 的回來',
        (tester) async {
      _tallScreen(tester);
      final server = _Server();
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      await muteNow(tester, _kaiTarget);
      expect(_key('circle-post-$_postB'), findsNothing);
      expect(_key('circle-comment-$_postA#w0.1'), findsNothing);

      server.feed = (_) => _ok(_feedPage(reports: false));
      final refresh = _containerOf(tester)
          .read(practiceCircleFeedProvider(
            (tab: CircleFeedTab.forYou, topic: null),
          ).notifier)
          .refresh();
      await _settle(tester);
      await refresh;
      await _settle(tester);
      expect(_key('circle-post-$_postB'), findsOneWidget);
      expect(_key('circle-comment-$_postA#w0.1'), findsOneWidget);
      expect(find.byKey(PracticeCircleFeedScreen.moreKey), findsNothing);
      expect(_key('circle-post-more-$_postB'), findsNothing);
    });

    testWidgets('串詳情：旗標關著時，這次靜音的帳號的留言照樣顯示，貼文的作者被靜音也照樣能留言',
        (tester) async {
      _tallScreen(tester);
      final server = _Server(thread: (_) => _ok(_threadBody(reports: false)));
      await tester.pumpWidget(
        _app(server, location: circleThreadLocation(_postA)),
      );
      await _settle(tester);
      await muteNow(tester, _kaiTarget);
      await muteNow(tester, _mimiTarget);
      expect(_key('circle-comment-$_postA#w0.1'), findsOneWidget);
      expect(_key('circle-comment-$_postA#w0.2'), findsOneWidget);
      expect(find.byKey(CircleReplyClosedBar.barKey), findsNothing);
      expect(_key('circle-comment-more-$_postA#w0.1'), findsNothing);
    });

    testWidgets('個人頁：沒帶 muted（旗標關著）時，回覆分頁不拿掉這次靜音的帳號的', (tester) async {
      _tallScreen(tester);
      final server = _Server(
        profile: (body) => _ok(body['tab'] == 'replies'
            ? _profileBody(
                muted: null,
                tab: 'replies',
                items: [_profileReply(_postB, 1, _mimi(), _kai())],
              )
            : _profileBody(muted: null)),
      );
      await tester.pumpWidget(
        _app(server, location: circleProfileLocation('pb_002')),
      );
      await _settle(tester);
      await tester.tap(find.descendant(
        of: find.byKey(PracticeCircleProfileScreen.tabsKey),
        matching: find.text('回覆'),
      ));
      await _settle(tester);
      await muteNow(tester, _kaiTarget);
      await muteNow(tester, _mimiTarget);
      expect(_key('circle-profile-reply-$_postB#w0.1'), findsOneWidget);
      expect(find.byKey(PracticeCircleProfileScreen.mutedKey), findsNothing);
    });

    testWidgets('活動頁：那一頁說旗標關著時，這次靜音的帳號的那幾筆照樣列', (tester) async {
      _tallScreen(tester);
      final server = _Server(
        feed: (_) => _ok({..._feedPage(), 'features': _features(replies: true)}),
        activity: (_) => _ok({
          ..._activityPage([_activityItem(1, _kai())]),
          'features': _features(replies: true, reports: false),
        }),
      );
      await tester.pumpWidget(_app(server));
      await _settle(tester);
      await tester.tap(find.byKey(CircleActivityBell.buttonKey));
      await _settle(tester);
      expect(_key('circle-activity-${_node(1)}'), findsOneWidget);
      await muteNow(tester, _kaiTarget);
      expect(_key('circle-activity-${_node(1)}'), findsOneWidget);
    });
  });

  group('換帳號（#243）', () {
    // 畫面上的資料是 user-1 讀的。按下去、選單、原因或確認窗開著的期間換成 user-2：不往下一步、不送、
    // 不提示。送出的那幾次核對送出時登入的是誰、送的是哪一則。

    const reasons = ValueKey('circle-report-reasons');

    /// 按住 [target]、換成 [to]（只把換帳號的事件送進去，不畫 frame）、再放開：放開時按到的還是前一個帳號
    /// 那一份上的按鈕（同 #242 的測試）。
    Future<void> pressSwitchRelease(
      WidgetTester tester,
      Finder target,
      _Accounts accounts,
      String? to,
    ) async {
      await tester.ensureVisible(target);
      await _settle(tester);
      final gesture = await tester.startGesture(tester.getCenter(target));
      accounts.signIn(to);
      await tester.idle();
      await gesture.up();
      await _settle(tester);
    }

    /// 換成 [to]，畫面重畫完（選單、原因或確認窗照樣開著）。
    Future<void> switchTo(
      WidgetTester tester,
      _Accounts accounts,
      String? to,
    ) async {
      accounts.signIn(to);
      await _settle(tester);
    }

    Future<_Accounts> pumpApp(
      WidgetTester tester,
      _Server server, {
      String location = '/',
    }) async {
      _tallScreen(tester);
      final accounts = _Accounts(server);
      addTearDown(accounts.close);
      await tester.pumpWidget(
        _app(server, location: location, owner: accounts.stream),
      );
      await _settle(tester);
      return accounts;
    }

    testWidgets('沒換帳號：回報與靜音照常送，送出時登入的是畫面上那份資料的帳號、送的是那一則', (tester) async {
      final server = _Server();
      await pumpApp(tester, server);

      await _report(
        tester,
        _key('circle-post-more-$_postA'),
        CircleReportReason.offensive,
      );
      expect(server.actionCalls('report').single['targetKey'], _postA);
      expect(server.actionAccounts('report'), ['user-1']);

      await _openMenu(tester, _key('circle-post-more-$_postB'));
      await _tapKey(tester, _muteItem);
      await _tapKey(tester, _confirmOk);
      expect(server.actionCalls('mute').single['authorId'], 'pb_003');
      expect(server.actionAccounts('mute'), ['user-1']);
    });

    testWidgets('動態的「⋯」按下去之後、畫面重畫之前換了帳號：不打開選單；重畫之後新帳號照常回報', (tester) async {
      final server = _Server();
      final accounts = await pumpApp(tester, server);
      final more = _key('circle-post-more-$_postA');

      await pressSwitchRelease(tester, more, accounts, 'user-2');
      expect(find.byKey(_menuKey), findsNothing);

      // 重畫之後畫面上是 user-2 讀的動態：他按的照常打開、送出。
      await _report(tester, more, CircleReportReason.offensive);
      expect(server.actionCalls('report').single['targetKey'], _postA);
      expect(server.actionAccounts('report'), ['user-2']);
    });

    testWidgets('選單開著的期間換了帳號：選回報不出現原因、選靜音或不想看話題不出現確認窗，都不送', (tester) async {
      final server = _Server();
      final accounts = await pumpApp(tester, server);

      for (final item in [_reportItem, _muteItem, _muteTopicItem]) {
        await _openMenu(tester, _key('circle-post-more-$_postB'));
        await switchTo(tester, accounts, 'user-2');
        expect(find.byKey(_menuKey), findsOneWidget, reason: '選單還開著');
        await _tapKey(tester, item);
        expect(find.byKey(_menuKey), findsNothing);
        expect(find.byKey(reasons), findsNothing, reason: '$item');
        expect(find.byKey(_confirmKey), findsNothing, reason: '$item');
        // 換回 user-1、重畫：下一輪從他讀的動態打開。
        await switchTo(tester, accounts, 'user-1');
      }
      expect(server.callsOf('practice_circle_report'), isEmpty);
      expect(find.byType(SnackBar), findsNothing);
      expect(_key('circle-post-$_postB'), findsOneWidget);
    });

    testWidgets('選原因的期間換了帳號：選了原因也不送、不提示', (tester) async {
      final server = _Server();
      final accounts = await pumpApp(tester, server);

      await _openMenu(tester, _key('circle-post-more-$_postA'));
      await _tapKey(tester, _reportItem);
      expect(find.byKey(reasons), findsOneWidget);
      await switchTo(tester, accounts, 'user-2');
      await _tapKey(tester, const ValueKey('circle-report-reason-offensive'));
      expect(find.byKey(reasons), findsNothing);
      expect(server.actionCalls('report'), isEmpty);
      expect(find.byType(SnackBar), findsNothing);
    });

    testWidgets('確認窗開著的期間換了帳號：按「靜音」也不送；那一則不拿掉、不提示', (tester) async {
      final server = _Server();
      final accounts = await pumpApp(tester, server);

      await _openMenu(tester, _key('circle-post-more-$_postB'));
      await _tapKey(tester, _muteItem);
      expect(find.byKey(_confirmKey), findsOneWidget);
      await switchTo(tester, accounts, 'user-2');
      await _tapKey(tester, _confirmOk);
      expect(find.byKey(_confirmKey), findsNothing);
      expect(server.actionCalls('mute'), isEmpty);
      expect(_state(_containerOf(tester)).overrides, isEmpty);
      expect(_key('circle-post-$_postB'), findsOneWidget);
      expect(find.byType(SnackBar), findsNothing);
    });

    testWidgets('選單開著的期間換成別的帳號又換回來：照常往下、送出（看的是帳號，不是第幾次登入）', (tester) async {
      final server = _Server();
      final accounts = await pumpApp(tester, server);

      await _openMenu(tester, _key('circle-post-more-$_postA'));
      await switchTo(tester, accounts, 'user-2');
      await switchTo(tester, accounts, 'user-1');
      await _tapKey(tester, _reportItem);
      expect(find.byKey(reasons), findsOneWidget);
      await _tapKey(tester, const ValueKey('circle-report-reason-offensive'));
      expect(server.actionCalls('report').single, {
        'mode': 'practice_circle_report',
        'action': 'report',
        'targetKey': _postA,
        'reason': 'offensive',
      });
      expect(server.actionAccounts('report'), ['user-1']);
      expect(_snack('已收到回報，謝謝你'), findsOneWidget);
    });

    testWidgets('串詳情：貼文與留言的「⋯」、留言的自訂動作「回報或靜音」，換了帳號、畫面重畫之前都不打開選單',
        (tester) async {
      final server = _Server();
      final accounts =
          await pumpApp(tester, server, location: circleThreadLocation(_postA));

      for (final more in [
        _key('circle-post-more-$_postA'),
        _key('circle-comment-more-$_postA#w0.1'),
      ]) {
        await pressSwitchRelease(tester, more, accounts, 'user-2');
        expect(find.byKey(_menuKey), findsNothing, reason: '$more');
        await switchTo(tester, accounts, 'user-1');
      }

      final semantics = tester.ensureSemantics();
      await tester.pump();
      final node = tester.getSemantics(_key('circle-comment-$_postA#w0.1'));
      final actions = {
        for (final id
            in node.getSemanticsData().customSemanticsActionIds ?? const [])
          CustomSemanticsAction.getAction(id)!.label: id,
      };
      accounts.signIn('user-2');
      await tester.idle();
      node.owner!.performAction(
        node.id,
        SemanticsAction.customAction,
        actions[CircleMoreButton.label],
      );
      await _settle(tester);
      expect(find.byKey(_menuKey), findsNothing);
      semantics.dispose();
      expect(server.callsOf('practice_circle_report'), isEmpty);
    });

    testWidgets('個人頁：卡片與貼文的「⋯」、「取消靜音」，換了帳號、畫面重畫之前都不打開、不送', (tester) async {
      final server = _Server(profile: (_) => _ok(_profileBody(muted: true)));
      final accounts = await pumpApp(
        tester,
        server,
        location: circleProfileLocation('pb_002'),
      );
      expect(find.byKey(PracticeCircleProfileScreen.mutedKey), findsOneWidget);

      for (final more in [
        find.byKey(PracticeCircleProfileScreen.moreKey),
        _key('circle-post-more-$_postA'),
      ]) {
        await pressSwitchRelease(tester, more, accounts, 'user-2');
        expect(find.byKey(_menuKey), findsNothing, reason: '$more');
        await switchTo(tester, accounts, 'user-1');
      }

      await pressSwitchRelease(
        tester,
        find.byKey(PracticeCircleProfileScreen.unmuteKey),
        accounts,
        'user-2',
      );
      expect(server.actionCalls('mute'), isEmpty);
      expect(find.byType(SnackBar), findsNothing);
      expect(find.byKey(PracticeCircleProfileScreen.mutedKey), findsOneWidget,
          reason: 'user-2 讀的個人頁 server 也說靜音了');

      // 對照：沒換帳號就照常送，送出時登入的是 user-2、取消的是米米。
      await _tapKey(tester, PracticeCircleProfileScreen.unmuteKey);
      expect(server.actionCalls('mute').single['authorId'], 'pb_002');
      expect(server.actionAccounts('mute'), ['user-2']);
    });

    testWidgets('已靜音頁：「取消靜音」按下去之後、畫面重畫之前換了帳號：不送、不提示', (tester) async {
      final server = _Server();
      final accounts =
          await pumpApp(tester, server, location: circleMutedLocation);

      // 對照：沒換帳號就照常送，送出時登入的是 user-1、取消的是阿凱。
      await _tapKey(
        tester,
        const ValueKey('circle-muted-unmute-author-pb_003'),
      );
      expect(server.actionCalls('mute').single['authorId'], 'pb_003');
      expect(server.actionAccounts('mute'), ['user-1']);
      ScaffoldMessenger.of(
        tester.element(find.byKey(PracticeCircleMutedScreen.listKey)),
      ).removeCurrentSnackBar();
      await _settle(tester);

      await pressSwitchRelease(
        tester,
        _key('circle-muted-unmute-author-pb_002'),
        accounts,
        'user-2',
      );
      expect(server.actionCalls('mute'), hasLength(1));
      expect(find.byType(SnackBar), findsNothing);
    });
  });
}
