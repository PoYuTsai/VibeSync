// 生活圈 feed 的資料層：entity 解析、API 對應、分頁狀態、生活圈開關的短期記憶。
//
// 這幾條釘的都是「安靜地錯」的形狀：壞資料讓整頁消失、舊 server 被當成錯誤畫面、
// 載入更多接到新的第一頁後面、游標不前進時底部一直重打。畫面測試在
// practice_circle_feed_screen_test.dart。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart' show FunctionException;

import 'package:vibesync/core/config/environment.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_activity_unread_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_moderation_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_intro_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_circle_backup_read.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_moment_post.dart';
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
  _FakeInvoker(this.respond, {this.backup});

  final FutureOr<PracticeInvokeResponse> Function(Map<String, dynamic> body)
      respond;
  final List<Map<String, dynamic>> calls = [];

  /// 第一頁太慢或失敗時的備援讀取（不指定區域的那一種送法）；沒給就是備援也連不上。另外記。
  final FutureOr<PracticeInvokeResponse> Function(Map<String, dynamic> body)?
      backup;
  final List<Map<String, dynamic>> backupCalls = [];

  Future<PracticeInvokeResponse> callBackup(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    backupCalls.add(body);
    final backup = this.backup;
    if (backup == null) throw StateError('backup offline');
    return backup(body);
  }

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

/// 正式開啟失敗之後馬上送備援（不等那 1 秒）。
const CircleBackupReadTiming _noFailurePause = (
  slowAfter: Duration(seconds: 4),
  failurePause: Duration.zero,
);

ProviderContainer _container(
  _FakeInvoker invoker, {
  Stream<String?>? owner,
  PracticeCircleFeedSnapshotStore? snapshots,
  List<Override> overrides = const [],
}) {
  final container = ProviderContainer(overrides: [
    practiceCollectionOwnerProvider.overrideWith(
      (ref) => owner ?? Stream<String?>.value('user-1'),
    ),
    practiceChatApiServiceProvider.overrideWithValue(
      PracticeChatApiService(
        invoker: invoker.call,
        backupInvoker: invoker.callBackup,
      ),
    ),
    practiceCircleBackupReadTimingProvider.overrideWithValue(_noFailurePause),
    // 首頁的手機快照（載入優化 PR-10a）：一律用記憶體版，不碰 Hive。
    practiceCircleFeedSnapshotStoreProvider.overrideWithValue(
      snapshots ?? InMemoryPracticeCircleFeedSnapshotStore(),
    ),
    ...overrides,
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

/// 練習室資料關卡：狀態由測試直接改。
class _FakeDataGate implements PracticeDataGateHandle {
  _FakeDataGate(this.access);

  @override
  PracticeDataAccess access;

  @override
  Stream<PracticeDataAccess> get changes => const Stream.empty();

  @override
  String? currentUserId() => access.ownerId;

  @override
  Future<void> retry() async {}

  @override
  Future<void> waitUntilSettled() async {}
}

/// 手機儲存壞掉：讀、寫、刪、整盒清都丟錯。
class _BrokenSnapshotStore extends PracticeCircleFeedSnapshotStore {
  @override
  Object? readRaw(String key) => throw StateError('storage broken');

  @override
  Future<void> putRaw(String key, Object value) async =>
      throw StateError('storage broken');

  @override
  Future<void> deleteRaw(String key) async =>
      throw StateError('storage broken');

  @override
  Future<void> clearAllRaw() async => throw StateError('storage broken');

  @override
  Future<bool> storesNothing() async => throw StateError('storage broken');
}

/// 依清單排好回應的假 practice-chat（載入優化 PR-10c）：每次讀取（正式開啟、翻頁、純讀取都算）拿走那個清單排在最前面
/// 的一個；沒排的就一直卡著（還在路上）。
class _QueuedServer {
  final Map<CircleFeedQuery, List<FutureOr<PracticeInvokeResponse>>> _queued =
      {};

  late final _FakeInvoker invoker = _FakeInvoker((body) {
    final CircleFeedQuery query = (
      tab:
          CircleFeedTab.values.firstWhere((tab) => tab.wireName == body['tab']),
      topic: body['topic'] as String?,
    );
    final queued = _queued[query];
    if (queued == null || queued.isEmpty) {
      return Completer<PracticeInvokeResponse>().future;
    }
    return queued.removeAt(0);
  });

  void reply(
          CircleFeedQuery query, FutureOr<PracticeInvokeResponse> response) =>
      (_queued[query] ??= []).add(response);

  List<Map<String, dynamic>> get calls => invoker.calls;
}

/// 刪快照照 Hive 的做法：記憶體先拿掉，[fail] 回 true 時寫檔失敗、還原。
class _FlakyDeleteStore extends InMemoryPracticeCircleFeedSnapshotStore {
  _FlakyDeleteStore(this.fail);

  final bool Function() fail;

  @override
  Future<void> deleteRaw(String key) async {
    if (key != kPracticeCircleFeedSnapshotKey) return super.deleteRaw(key);
    final before = encoded;
    encoded = null;
    await Future<void>.delayed(Duration.zero);
    if (fail()) {
      encoded = before;
      throw StateError('disk write failed');
    }
  }
}

/// 快照寫進手機要等 [written] 才做完。
class _SlowPutStore extends InMemoryPracticeCircleFeedSnapshotStore {
  final Completer<void> written = Completer<void>();

  @override
  Future<void> putRaw(String key, Object value) async {
    if (key == kPracticeCircleFeedSnapshotKey) await written.future;
    return super.putRaw(key, value);
  }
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
    test('送出 mode、讀取版本、分頁、游標與話題；空的游標與話題不送', () async {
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
        'readVersion': 2,
        'tab': 'for_you',
        'cursor': 'cur',
        'topic': 'D01',
      });
      expect(invoker.calls[1], {
        'mode': 'practice_circle_feed',
        'readVersion': 2,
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

  group('備援讀取用得到的兩件事', () {
    test('備援走自己的送法（不指定區域）；平常的純讀取與正式開啟照舊', () async {
      final page = {..._page(items: [_post()]), 'readVersion': 2};
      final invoker = _FakeInvoker((_) => _ok(page), backup: (_) => _ok(page));
      final api = PracticeChatApiService(
        invoker: invoker.call,
        backupInvoker: invoker.callBackup,
      );
      await api.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou);
      await api.readPracticeCircleFeed(tab: CircleFeedTab.forYou);
      expect(invoker.calls, hasLength(2));
      expect(invoker.backupCalls, isEmpty);

      final read = await api.readPracticeCircleFeed(
        tab: CircleFeedTab.following,
        topic: 'D01',
        backup: true,
      );
      expect(read, isA<CirclePureReadOk<CircleFeedPage>>());
      expect(invoker.calls, hasLength(2));
      expect(invoker.backupCalls, [
        {
          'mode': 'practice_circle_feed_read',
          'readVersion': 2,
          'tab': 'following',
          'topic': 'D01',
        },
      ]);
    });

    test('正式開啟的失敗分兩種：server 已經明確回答的（再讀也一樣），與再讀一次可能就好的', () async {
      Future<Object> failure(PracticeInvokeResponse response) async {
        final api = PracticeChatApiService(
          invoker: _FakeInvoker((_) => response).call,
        );
        try {
          await api.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou);
        } catch (error) {
          return error;
        }
        return fail('應該要失敗：${response.status} ${response.data}');
      }

      for (final answered in <PracticeInvokeResponse>[
        const PracticeInvokeResponse(
          status: 401,
          data: {'code': 401, 'message': 'Invalid JWT'},
        ),
        const PracticeInvokeResponse(
          status: 403,
          data: {'error': 'AGE_GATE_REQUIRED'},
        ),
        const PracticeInvokeResponse(status: 400, data: {'error': 'other'}),
        const PracticeInvokeResponse(status: 200, data: 'not-a-map'),
        _ok({'items': 'nope', 'features': {'circle': true}}),
      ]) {
        expect(
          await failure(answered),
          isA<PracticeCircleFeedRejectedException>(),
          reason: '${answered.status} ${answered.data}',
        );
      }
      for (final maybeBetter in <PracticeInvokeResponse>[
        const PracticeInvokeResponse(
          status: 500,
          data: {'error': 'practice_circle_failed'},
        ),
        const PracticeInvokeResponse(status: 503, data: ''),
        // 平台自己回的，不是 practice-chat：例如那一區找不到這支函式。
        const PracticeInvokeResponse(
          status: 404,
          data: {'code': 'NOT_FOUND', 'message': 'Function not found'},
        ),
      ]) {
        expect(
          await failure(maybeBetter),
          allOf(
            isA<PracticeGenerationFailedException>(),
            isNot(isA<PracticeCircleFeedRejectedException>()),
          ),
          reason: '${maybeBetter.status} ${maybeBetter.data}',
        );
      }
    });
  });

  group('分頁欄位壞掉不能當成看完（#138 主審第 1 輪 P2）', () {
    test('nextCursor 不是字串、或是空字串：整頁當成讀取失敗', () async {
      for (final cursor in <Object?>[42, {'k': 'v'}, <Object?>[], '', '   ', true]) {
        final api = PracticeChatApiService(
          invoker: _FakeInvoker(
            (_) => _ok({..._page(items: [_post()]), 'nextCursor': cursor}),
          ).call,
        );
        await expectLater(
          api.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou),
          throwsA(isA<PracticeGenerationFailedException>()),
          reason: '$cursor',
        );
      }
    });

    test('nextCursor 是 null 或正常字串照收', () {
      expect(CircleFeedPage.fromJson(_page(items: [_post()]))!.nextCursor,
          isNull);
      expect(
        CircleFeedPage.fromJson(_page(items: [_post()], nextCursor: 'c1'))!
            .nextCursor,
        'c1',
      );
    });
  });

  test('functions_client 對 400 invalid_mode 丟的例外：照樣當成沒有生活圈（回 null）', () async {
    final api = PracticeChatApiService(
      invoker: (_, {required body}) async => throw const FunctionException(
        status: 400,
        details: {'error': 'invalid_mode'},
      ),
    );
    expect(await api.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou), isNull);
    final other = PracticeChatApiService(
      invoker: (_, {required body}) async => throw const FunctionException(
        status: 401,
        details: {'error': 'unauthorized'},
      ),
    );
    await expectLater(
      other.fetchPracticeCircleFeed(tab: CircleFeedTab.forYou),
      throwsA(isA<PracticeGenerationFailedException>()),
    );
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

  group('第一次載入還沒回來就重整（#141 主審 P2）', () {
    test('不另外打一次，等它回來；回來之後再重整才真的打', () async {
      final first = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        return calls == 1
            ? first.future
            : _ok(_page(items: [_post(key: 'c:pb_002:2026-11-28:0')]));
      });
      final container = _container(invoker);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      await pumpEventQueue();
      expect(invoker.calls, hasLength(1));

      final refreshing =
          container.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect(invoker.calls, hasLength(1), reason: '第一次還在路上：不另外打一次');

      first.complete(_ok(_page(items: [_post(key: 'c:pb_002:2026-11-27:1')])));
      await refreshing;
      expect(
        container.read(practiceCircleFeedProvider(_forYou)).value!.items.map((p) => p.key),
        ['c:pb_002:2026-11-27:1'],
      );

      await container.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      expect(invoker.calls, hasLength(2));
      expect(
        container.read(practiceCircleFeedProvider(_forYou)).value!.items.map((p) => p.key),
        ['c:pb_002:2026-11-28:0'],
      );
    });

    test('它失敗：顯示錯誤，不會被晚到的結果蓋回；之後重試才打第二次', () async {
      final first = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        return calls == 1 ? first.future : _ok(_page(items: [_post()]));
      });
      final container = _container(invoker);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      await pumpEventQueue();

      final refreshing =
          container.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      first.complete(
        const PracticeInvokeResponse(status: 500, data: {'error': 'x'}),
      );
      await refreshing;
      expect(container.read(practiceCircleFeedProvider(_forYou)).hasError, isTrue);
      expect(invoker.calls, hasLength(1));

      await container.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      expect(invoker.calls, hasLength(2));
      expect(
        container.read(practiceCircleFeedProvider(_forYou)).value!.items,
        hasLength(1),
      );
    });
  });

  group('換帳號的隔離（#138 主審第 1 輪 P1）', () {
    test('A 的下拉重整還沒回來、換成 B 而且 B 先載完：A 最後回來也蓋不掉 B', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final slowRefresh = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        if (calls == 1) return _ok(_page(items: [_post(key: 'c:pb_001:2026-11-27:0')]));
        if (calls == 2) return slowRefresh.future; // A 的重整
        return _ok(_page(items: [_post(key: 'c:pb_002:2026-11-27:0')])); // B
      });
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      owner.add('user-a');
      final a = await container.read(practiceCircleFeedProvider(_forYou).future);
      expect(a.owner, 'user-a');

      final pendingRefresh =
          container.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      owner.add('user-b');
      await pumpEventQueue();
      final b = await container.read(practiceCircleFeedProvider(_forYou).future);
      expect(b.owner, 'user-b');

      slowRefresh.complete(
        _ok(_page(items: [_post(key: 'c:pb_009:2026-11-27:0')])),
      );
      await pendingRefresh;
      final state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.owner, 'user-b');
      expect(state.items.map((p) => p.key), ['c:pb_002:2026-11-27:0']);
    });

    test(
        '換成 B、B 的第一頁失敗：錯誤狀態留著 A 的那一份（含 A 的游標），手動、自動翻頁都不拿它送出（#242 主審第 1 輪 P1-1）',
        () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      var loggedIn = 'user-a';
      final invoker = _FakeInvoker((body) {
        // A 的第一頁還有下一頁、翻下一頁失敗；B 的讀取一律失敗。
        if (loggedIn == 'user-b' || body['cursor'] != null) {
          return const PracticeInvokeResponse(status: 500, data: {});
        }
        return _ok(_page(items: [_post()], nextCursor: 'cursor-a'));
      });
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleFeedProvider(_forYou).future);
      final notifier =
          container.read(practiceCircleFeedProvider(_forYou).notifier);
      await notifier.loadMore();
      expect(
        container
            .read(practiceCircleFeedProvider(_forYou))
            .value!
            .loadMoreFailed,
        isTrue,
      );

      final before = invoker.calls.length;
      owner.add('user-b');
      loggedIn = 'user-b';
      await pumpEventQueue();
      final shown = container.read(practiceCircleFeedProvider(_forYou));
      expect(shown.hasError, isTrue, reason: 'B 的第一頁讀不到');
      expect(shown.valueOrNull?.owner, 'user-a',
          reason: 'Riverpod 的錯誤狀態留著 A 的那一份');
      expect(shown.valueOrNull?.nextCursor, 'cursor-a');
      expect(invoker.calls, hasLength(before + 1), reason: '只讀了 B 的第一頁');

      await notifier.loadMore(manual: true);
      await notifier.loadMore();
      expect(invoker.calls, hasLength(before + 1), reason: '登入的是 B，不拿 A 的游標翻頁');
      expect(invoker.calls.skip(before).where((c) => c['cursor'] != null),
          isEmpty);
    });

    test('A 的下拉重整還沒回來就登出：回來也不會把 A 的貼文放回去', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final slowRefresh = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        return calls == 1
            ? _ok(_page(items: [_post()]))
            : slowRefresh.future;
      });
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleFeedProvider(_forYou).future);
      final pendingRefresh =
          container.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      owner.add(null);
      await pumpEventQueue();
      final signedOut =
          await container.read(practiceCircleFeedProvider(_forYou).future);
      expect(signedOut.owner, isNull);
      expect(signedOut.items, isEmpty);

      slowRefresh.complete(_ok(_page(items: [_post(key: 'c:pb_009:2026-11-27:0')])));
      await pendingRefresh;
      final state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.owner, isNull);
      expect(state.items, isEmpty);
    });

    test('私訊用的圖鑑：載入中或讀取失敗（會留著前一個帳號的值）一律當成空的', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final secondCollection = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((body) {
        if (body['mode'] != 'practice_collection') return _ok(_page());
        calls++;
        return calls == 1
            ? _ok({'profileIds': ['practice_girl_001']})
            : secondCollection.future;
      });
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceCircleDmProfileIdsProvider, (_, __) {});
      owner.add('user-a');
      await container.read(practiceCollectionProvider.future);
      expect(container.read(practiceCircleDmProfileIdsProvider),
          {'practice_girl_001'});

      owner.add('user-b');
      await pumpEventQueue();
      expect(container.read(practiceCircleDmProfileIdsProvider), isEmpty,
          reason: '換帳號重抓中不能沿用 A 的圖鑑');
      secondCollection.complete(
        const PracticeInvokeResponse(status: 500, data: {}),
      );
      await pumpEventQueue();
      expect(container.read(practiceCollectionProvider).hasError, isTrue);
      expect(container.read(practiceCircleDmProfileIdsProvider), isEmpty,
          reason: '讀取失敗時 Riverpod 留著 A 的值，也不能用');
    });

    test('舊的動態也一樣：A 的下拉重整晚回來蓋不掉 B', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final slowRefresh = Completer<PracticeInvokeResponse>();
      Map<String, Object?> moment(String profileId) => {
            'profileId': profileId,
            'postDate': '2026-11-27',
            'slot': 0,
            'dayPart': 'evening',
            'postedAt': '2026-11-27T12:00:00.000Z',
            'body': '$profileId 的貼文',
          };
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        if (calls == 1) return _ok({'posts': [moment('practice_girl_001')]});
        if (calls == 2) return slowRefresh.future;
        return _ok({'posts': [moment('practice_girl_002')]});
      });
      final container = _container(invoker, owner: owner.stream);
      container.listen(practiceMomentsProvider, (_, __) {});
      owner.add('user-a');
      await container.read(practiceMomentsProvider.future);
      final pendingRefresh =
          container.read(practiceMomentsProvider.notifier).refresh();
      await pumpEventQueue();
      owner.add('user-b');
      await pumpEventQueue();
      await container.read(practiceMomentsProvider.future);
      slowRefresh.complete(_ok({'posts': [moment('practice_girl_009')]}));
      await pendingRefresh;
      final posts = container.read(practiceMomentsProvider).value!;
      expect(posts.map((PracticeMomentPost p) => p.profileId),
          ['practice_girl_002']);
    });
  });

  group('自動載入的上限（#138 主審第 1 輪 P2）', () {
    test('連續 3 次都沒有新的貼文（空頁）：暫停自動載入，點一下才再讀一頁', () async {
      var page = 0;
      final invoker = _FakeInvoker((body) {
        if (body['cursor'] == null) {
          return _ok(_page(items: [_post()], nextCursor: 'c0'));
        }
        page++;
        return _ok(_page(nextCursor: 'c$page'));
      });
      final container = _container(invoker);
      await _firstPage(container);
      final notifier =
          container.read(practiceCircleFeedProvider(_forYou).notifier);
      for (var i = 0; i < 5; i++) {
        await notifier.loadMore();
      }
      var state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(invoker.calls, hasLength(1 + kCircleAutoLoadStallLimit));
      expect(state.autoLoadPaused, isTrue);
      expect(state.hasMore, isTrue, reason: '還有下一頁，只是先停下來');

      await notifier.loadMore(manual: true);
      expect(invoker.calls, hasLength(2 + kCircleAutoLoadStallLimit));
      state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.autoLoadPaused, isTrue);
    });

    test('全部跟已經載到的重複也算沒有新的；有新的就重新計數', () async {
      var page = 0;
      final invoker = _FakeInvoker((body) {
        if (body['cursor'] == null) {
          return _ok(_page(items: [_post()], nextCursor: 'c0'));
        }
        page++;
        return _ok(_page(
          items: [
            page == 2
                ? _post(key: 'c:pb_003:2026-11-26:0')
                : _post(), // 跟第一頁重複
          ],
          nextCursor: 'c$page',
        ));
      });
      final container = _container(invoker);
      await _firstPage(container);
      final notifier =
          container.read(practiceCircleFeedProvider(_forYou).notifier);
      await notifier.loadMore();
      expect(
        container.read(practiceCircleFeedProvider(_forYou)).value!.stalledLoads,
        1,
      );
      await notifier.loadMore();
      final state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.stalledLoads, 0, reason: '第二頁有新的貼文');
      expect(state.items, hasLength(2));
    });

    test('游標繞回讀過的（A、B、A）：當作到底，不會一直打轉', () async {
      final invoker = _FakeInvoker((body) {
        final cursor = body['cursor'];
        if (cursor == null) return _ok(_page(items: [_post()], nextCursor: 'A'));
        return _ok(_page(
          items: [_post(key: 'c:pb_00${cursor == 'A' ? 3 : 4}:2026-11-26:0')],
          nextCursor: cursor == 'A' ? 'B' : 'A',
        ));
      });
      final container = _container(invoker);
      await _firstPage(container);
      final notifier =
          container.read(practiceCircleFeedProvider(_forYou).notifier);
      await notifier.loadMore(); // 讀 A，下一個是 B
      await notifier.loadMore(); // 讀 B，下一個又是 A
      final state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.hasMore, isFalse);
      await notifier.loadMore();
      expect(invoker.calls.map((c) => c['cursor']), [null, 'A', 'B']);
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
      await store.markSeen(kPracticeCircleIntroFullVersion);
      expect(await store.seenVersion(), kPracticeCircleIntroFullVersion);
      await store.markSeen(kPracticeCircleIntroReadOnlyVersion);
      expect(await store.seenVersion(), kPracticeCircleIntroFullVersion);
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

    test('第 1 版是唯讀版的字（Bruce 2026-11-30 選定）；第 2 版是完整的字（3.5，PR-8b）', () {
      expect(kPracticeCircleIntroReadOnlyVersion, 1);
      expect(kPracticeCircleIntroReadOnlyText, '這是練習用的模擬生活圈。路人和她們都是 AI。');
      expect(kPracticeCircleIntroReadOnlyText.contains('留言'), isFalse,
          reason: '留言上線前不提');
      expect(kPracticeCircleIntroFullVersion, 2);
      expect(
        kPracticeCircleIntroFullText,
        '這是練習用的模擬生活圈。路人和她們都是 AI，你的留言和按讚只有你自己看得到。',
      );
    });

    test('server 開了留言才用第 2 版，不然第 1 版', () {
      final full = practiceCircleIntroFor(replies: true);
      expect(full.version, kPracticeCircleIntroFullVersion);
      expect(full.text, kPracticeCircleIntroFullText);
      final readOnly = practiceCircleIntroFor(replies: false);
      expect(readOnly.version, kPracticeCircleIntroReadOnlyVersion);
      expect(readOnly.text, kPracticeCircleIntroReadOnlyText);
    });
  });

  // ── 新版讀取（「她們的動態」載入優化 PR-4：B06、B07 的 App 部分，C04）──────────────
  group('新版讀取與空首頁的補查（載入優化 PR-4）', () {
    /// 新版讀取的回應：最外層帶 `readVersion`，有排背景補文時再帶 `refreshAfterMs`。
    Map<String, Object?> v2(
      Map<String, Object?> page, {
      Object? refreshAfterMs,
      Object? readVersion = 2,
    }) =>
        {
          ...page,
          if (readVersion != null) 'readVersion': readVersion,
          if (refreshAfterMs != null) 'refreshAfterMs': refreshAfterMs,
        };

    const pureMode = 'practice_circle_feed_read';

    test('B07：等待只收 3000–12000 的整數，而且要先確認了新版讀取', () {
      for (final ms in [3000, 7000, 12000]) {
        final page = CircleFeedPage.fromJson(v2(_page(), refreshAfterMs: ms))!;
        expect(page.readVersion, 2);
        expect(page.refreshAfterMs, ms, reason: '$ms');
      }
      for (final bad in <Object>[0, 2999, 12001, -1, 4600.5, '4600', true]) {
        final page = CircleFeedPage.fromJson(v2(_page(), refreshAfterMs: bad))!;
        expect(page.readVersion, 2, reason: '$bad');
        expect(page.refreshAfterMs, isNull, reason: '$bad');
      }
      // 沒確認版本（舊 server、開關關著、別的值）：等待一律不收。
      for (final version in <Object?>[null, '2', 3, 1, 2.5]) {
        final page = CircleFeedPage.fromJson(
          v2(_page(), readVersion: version, refreshAfterMs: 7000),
        )!;
        expect(page.readVersion, isNull, reason: '$version');
        expect(page.refreshAfterMs, isNull, reason: '$version');
      }
    });

    test('純讀取：送 practice_circle_feed_read、readVersion 2、分頁與話題；不帶游標，空的話題不送',
        () async {
      final invoker = _FakeInvoker((_) => _ok(v2(_page(items: [_post()]))));
      final api = PracticeChatApiService(invoker: invoker.call);
      final read = await api.readPracticeCircleFeed(
        tab: CircleFeedTab.forYou,
        topic: 'D01',
      );
      await api.readPracticeCircleFeed(tab: CircleFeedTab.following, topic: '');
      expect(invoker.calls[0], {
        'mode': pureMode,
        'readVersion': 2,
        'tab': 'for_you',
        'topic': 'D01',
      });
      expect(invoker.calls[1], {
        'mode': pureMode,
        'readVersion': 2,
        'tab': 'following',
      });
      expect(
        (read as CirclePureReadOk<CircleFeedPage>).value.items.single.key,
        'c:pb_002:2026-11-27:1',
      );
    });

    test('B06：純讀取不支援（invalid_mode、invalid_read_version、沒確認版本、生活圈不是 true）回「不支援」，不是生活圈關了也不是錯誤',
        () async {
      for (final response in <PracticeInvokeResponse>[
        const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_mode'},
        ),
        const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_read_version'},
        ),
        _ok(_page(items: [_post()])),
        _ok(v2(_page(items: [_post()]), readVersion: '2')),
        _ok(v2(_page(features: {'circle': false}))),
        _ok(v2(_page(features: null))),
      ]) {
        final api = PracticeChatApiService(
          invoker: _FakeInvoker((_) => response).call,
        );
        expect(
          await api.readPracticeCircleFeed(tab: CircleFeedTab.forYou),
          isA<CirclePureReadUnsupported<CircleFeedPage>>(),
          reason: '${response.status} ${response.data}',
        );
      }
      // functions_client 丟的例外也一樣。
      for (final error in ['invalid_mode', 'invalid_read_version']) {
        final api = PracticeChatApiService(
          invoker: (_, {required body}) async => throw FunctionException(
            status: 400,
            details: {'error': error},
          ),
        );
        expect(
          await api.readPracticeCircleFeed(tab: CircleFeedTab.forYou),
          isA<CirclePureReadUnsupported<CircleFeedPage>>(),
          reason: error,
        );
      }
    });

    test('純讀取的其他失敗都丟例外', () async {
      for (final response in <PracticeInvokeResponse>[
        const PracticeInvokeResponse(status: 500, data: {'error': 'x'}),
        const PracticeInvokeResponse(status: 400, data: {'error': 'other'}),
        const PracticeInvokeResponse(
          status: 401,
          data: {'error': 'unauthorized'},
        ),
        const PracticeInvokeResponse(status: 200, data: 'not-a-map'),
        _ok(v2({'items': 'nope'})),
      ]) {
        final api = PracticeChatApiService(
          invoker: _FakeInvoker((_) => response).call,
        );
        await expectLater(
          api.readPracticeCircleFeed(tab: CircleFeedTab.forYou),
          throwsA(isA<PracticeGenerationFailedException>()),
          reason: '${response.status} ${response.data}',
        );
      }
    });

    /// 正式開啟回 [formal]，純讀取回 [pure]。
    _FakeInvoker server({
      required FutureOr<PracticeInvokeResponse> Function() formal,
      required FutureOr<PracticeInvokeResponse> Function() pure,
    }) =>
        _FakeInvoker(
          (body) => body['mode'] == pureMode ? pure() : formal(),
        );

    List<Object?> modesOf(_FakeInvoker invoker) =>
        invoker.calls.map((c) => c['mode']).toList();

    test('C04：第一頁確實是空的、帶了等待就收下；補查純讀一次、換成新的首頁，之後不再補查', () async {
      final invoker = server(
        formal: () => _ok(v2(_page(), refreshAfterMs: 7000)),
        pure: () => _ok(v2(_page(items: [_post()]))),
      );
      final container = _container(invoker);
      final first = await _firstPage(container);
      expect(first.items, isEmpty);
      expect(first.refreshAfterMs, 7000);

      final notifier =
          container.read(practiceCircleFeedProvider(_forYou).notifier);
      await notifier.autoRefresh(owner: 'user-1');
      final next = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(next.items.single.key, 'c:pb_002:2026-11-27:1');
      expect(next.refreshAfterMs, isNull, reason: '補查讀到的不再帶等待');
      expect(invoker.calls.last, {
        'mode': pureMode,
        'readVersion': 2,
        'tab': 'for_you',
      });

      await notifier.autoRefresh(owner: 'user-1');
      await notifier.refresh();
      expect(
        container.read(practiceCircleFeedProvider(_forYou)).value!.refreshAfterMs,
        isNull,
        reason: '下拉重整回來還是帶等待，這次進入也不再收',
      );
      expect(modesOf(invoker), [
        'practice_circle_feed',
        pureMode,
        'practice_circle_feed',
      ]);
    });

    test('C04：有內容、有下一頁（先翻頁）、舊版回應：都不收等待，也不補查', () async {
      for (final page in <Map<String, Object?>>[
        v2(_page(items: [_post()]), refreshAfterMs: 7000),
        v2(_page(nextCursor: 'c1'), refreshAfterMs: 7000),
        {..._page(), 'refreshAfterMs': 7000},
      ]) {
        final invoker = server(
          formal: () => _ok(page),
          pure: () => _ok(v2(_page(items: [_post()]))),
        );
        final container = _container(invoker);
        final state = await _firstPage(container);
        expect(state.refreshAfterMs, isNull, reason: '$page');
        await container
            .read(practiceCircleFeedProvider(_forYou).notifier)
            .autoRefresh(owner: 'user-1');
        expect(modesOf(invoker), ['practice_circle_feed'], reason: '$page');
      }
    });

    test('下拉重整回來又帶等待：不再收（每次進入最多一次）', () async {
      var formal = 0;
      final invoker = server(
        formal: () {
          formal++;
          return _ok(v2(_page(), refreshAfterMs: 7000 + formal));
        },
        pure: () => _ok(v2(_page())),
      );
      final container = _container(invoker);
      final first = await _firstPage(container);
      expect(first.refreshAfterMs, 7001);
      await container.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      expect(
        container.read(practiceCircleFeedProvider(_forYou)).value!.refreshAfterMs,
        isNull,
      );
    });

    test('取消（切分頁、進背景、被蓋住）：拿掉等待，之後不補查', () async {
      final invoker = server(
        formal: () => _ok(v2(_page(), refreshAfterMs: 7000)),
        pure: () => _ok(v2(_page(items: [_post()]))),
      );
      final container = _container(invoker);
      await _firstPage(container);
      final notifier =
          container.read(practiceCircleFeedProvider(_forYou).notifier);
      notifier.cancelAutoRefresh();
      expect(
        container.read(practiceCircleFeedProvider(_forYou)).value!.refreshAfterMs,
        isNull,
      );
      await notifier.autoRefresh(owner: 'user-1');
      expect(modesOf(invoker), ['practice_circle_feed']);
    });

    test('B06：補查遇到不支援：內容照舊、不再等；不記「生活圈不可用」、不退回舊畫面、不改打正式開啟',
        () async {
      for (final unsupported in <PracticeInvokeResponse>[
        const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_mode'},
        ),
        const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_read_version'},
        ),
        _ok(_page(items: [_post()])),
        _ok(v2(_page(features: {'circle': false}))),
      ]) {
        final invoker = server(
          formal: () => _ok(v2(_page(), refreshAfterMs: 7000)),
          pure: () => unsupported,
        );
        final container = _container(invoker);
        await _firstPage(container);
        await container
            .read(practiceCircleFeedProvider(_forYou).notifier)
            .autoRefresh(owner: 'user-1');
        final state = container.read(practiceCircleFeedProvider(_forYou));
        final reason = '${unsupported.status} ${unsupported.data}';
        expect(state.hasError, isFalse, reason: reason);
        expect(state.value!.unavailable, isFalse, reason: reason);
        expect(state.value!.items, isEmpty, reason: reason);
        expect(state.value!.refreshAfterMs, isNull, reason: reason);
        expect(
          container
              .read(practiceCircleAvailabilityMemoProvider)
              .recentlyUnavailable(DateTime.now()),
          isFalse,
          reason: reason,
        );
        expect(modesOf(invoker), ['practice_circle_feed', pureMode],
            reason: reason);
      }
    });

    test('補查讀不到（500、連不上）：內容照舊、不再等，不變成錯誤畫面', () async {
      for (final failure in <FutureOr<PracticeInvokeResponse> Function()>[
        () => const PracticeInvokeResponse(status: 500, data: {'error': 'x'}),
        () => throw TimeoutException('slow'),
      ]) {
        final invoker = server(
          formal: () => _ok(v2(_page(), refreshAfterMs: 7000)),
          pure: failure,
        );
        final container = _container(invoker);
        await _firstPage(container);
        await container
            .read(practiceCircleFeedProvider(_forYou).notifier)
            .autoRefresh(owner: 'user-1');
        final state = container.read(practiceCircleFeedProvider(_forYou));
        expect(state.hasError, isFalse);
        expect(state.value!.items, isEmpty);
        expect(state.value!.refreshAfterMs, isNull);
      }
    });

    test('等的期間下拉重整：晚回來的補查結果丟掉，不蓋掉重整到的', () async {
      final late = Completer<PracticeInvokeResponse>();
      var formal = 0;
      final invoker = server(
        formal: () {
          formal++;
          return _ok(v2(
            formal == 1
                ? _page()
                : _page(items: [
                    _post(key: 'c:pb_003:2026-11-27:0', body: '重整到的'),
                  ]),
            refreshAfterMs: 7000,
          ));
        },
        pure: () => late.future,
      );
      final container = _container(invoker);
      await _firstPage(container);
      final notifier =
          container.read(practiceCircleFeedProvider(_forYou).notifier);
      final auto = notifier.autoRefresh(owner: 'user-1');
      await notifier.refresh();
      late.complete(_ok(v2(_page(items: [_post(body: '補查到的')]))));
      await auto;
      final state = container.read(practiceCircleFeedProvider(_forYou)).value!;
      expect(state.items.single.body, '重整到的');
      expect(state.refreshAfterMs, isNull);
    });

    test('內容不是這個帳號的：不補查', () async {
      final invoker = server(
        formal: () => _ok(v2(_page(), refreshAfterMs: 7000)),
        pure: () => _ok(v2(_page(items: [_post()]))),
      );
      final container = _container(invoker);
      await _firstPage(container);
      await container
          .read(practiceCircleFeedProvider(_forYou).notifier)
          .autoRefresh(owner: 'user-2');
      expect(modesOf(invoker), ['practice_circle_feed']);
      expect(
        container.read(practiceCircleFeedProvider(_forYou)).value!.refreshAfterMs,
        7000,
      );
    });

    test('補查還在路上時換了帳號、畫面也同時關了：晚回的失敗不會把丟掉的 provider 重建起來、多送一次正式讀取（#217 主審第 1 輪）',
        () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final late = Completer<PracticeInvokeResponse>();
      final invoker = server(
        formal: () => _ok(v2(_page(), refreshAfterMs: 7000)),
        pure: () => late.future,
      );
      final container = _container(invoker, owner: owner.stream);
      final sub =
          container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleFeedProvider(_forYou).future);
      final auto = container
          .read(practiceCircleFeedProvider(_forYou).notifier)
          .autoRefresh(owner: 'user-a');
      await pumpEventQueue();
      expect(modesOf(invoker), ['practice_circle_feed', pureMode]);

      // 換帳號的同一刻畫面也關了：provider 還沒重建就被丟掉。
      owner.add('user-b');
      sub.close();
      await pumpEventQueue();

      late.complete(const PracticeInvokeResponse(
        status: 500,
        data: {'error': 'x'},
      ));
      await auto;
      await pumpEventQueue();
      expect(modesOf(invoker), ['practice_circle_feed', pureMode]);
    });
  });
  group('首頁的手機快照（載入優化 PR-10a）', () {
    const cacheOn = {
      'circle': true,
      'replies': false,
      'dmQuote': false,
      'feedCache': true,
    };
    const pureMode = 'practice_circle_feed_read';

    /// 新版讀取、server 開著 feedCache 的一頁。
    Map<String, Object?> cached({
      List<Object?> items = const [],
      String? nextCursor,
      Object? refreshAfterMs,
    }) =>
        {
          ..._page(
            items: items,
            nextCursor: nextCursor,
            trending: const [
              {'topic': 'D01', 'label': '美食'},
            ],
            features: cacheOn,
          ),
          'readVersion': 2,
          if (refreshAfterMs != null) 'refreshAfterMs': refreshAfterMs,
        };

    /// 新版讀取、server 沒開 feedCache 的一頁。
    Map<String, Object?> uncached({List<Object?> items = const []}) =>
        {..._page(items: items), 'readVersion': 2};

    /// 手機上原本就有的一份（user-1 剛存的）。
    InMemoryPracticeCircleFeedSnapshotStore existing() =>
        InMemoryPracticeCircleFeedSnapshotStore(
          encodePracticeCircleFeedSnapshot(PracticeCircleFeedSnapshot(
            owner: 'user-1',
            savedAt: DateTime.now(),
            items: [CirclePost.fromJson(_post(key: 'c:pb_009:2026-11-20:0'))!],
            features: const CircleFeatures(circle: true, feedCache: true),
          )),
        );

    PracticeCircleFeedSnapshot? saved(
      InMemoryPracticeCircleFeedSnapshotStore store,
    ) =>
        decodePracticeCircleFeedSnapshot(store.encoded);

    /// 首頁的第一次讀取卡在 [answer]，等它送出了才回來（測等的期間發生的事）。
    Future<ProviderContainer> waiting(
      Completer<PracticeInvokeResponse> answer, {
      required PracticeCircleFeedSnapshotStore snapshots,
      List<Override> overrides = const [],
    }) async {
      final invoker = _FakeInvoker((_) => answer.future);
      final container =
          _container(invoker, snapshots: snapshots, overrides: overrides);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      await pumpEventQueue();
      expect(invoker.calls, hasLength(1), reason: '已經送出');
      return container;
    }

    test('正式開啟讀到首頁、server 開著 feedCache：存這一頁，記著是誰的；server 多帶的不存', () async {
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      final invoker = _FakeInvoker((_) => _ok(cached(
            items: [_post(), _post(key: 'c:pb_003:2026-11-26:0')],
            nextCursor: 'c1',
          )));
      final state = await _firstPage(_container(invoker, snapshots: store));
      await pumpEventQueue();
      expect(state.items, hasLength(2));

      final snapshot = saved(store)!;
      expect(snapshot.owner, 'user-1');
      expect(snapshot.items.map((p) => p.key), [
        'c:pb_002:2026-11-27:1',
        'c:pb_003:2026-11-26:0',
      ]);
      expect(snapshot.nextCursor, 'c1');
      expect(snapshot.trending.single.topic, 'D01');
      expect(snapshot.features.feedCache, isTrue);
      expect(snapshot.usableBy('user-1', now: DateTime.now()), isTrue);
      expect(store.encoded as String, isNot(contains('myBranchCount')));
      expect(store.generation, 0);
    });

    test('server 沒開 feedCache（開關關著、舊版讀取）：不存，手機上原本那一份刪掉', () async {
      for (final response in [
        uncached(items: [_post()]),
        _page(items: [_post()]),
        uncached(),
      ]) {
        final store = existing();
        final state = await _firstPage(
          _container(_FakeInvoker((_) => _ok(response)), snapshots: store),
        );
        await pumpEventQueue();
        expect(state.unavailable, isFalse);
        expect(store.encoded, isNull, reason: '$response');
        expect(store.generation, 1);
      }
    });

    test('首頁是空的：不存，也不刪原本那一份', () async {
      final store = existing();
      final before = store.encoded;
      await _firstPage(
        _container(_FakeInvoker((_) => _ok(cached())), snapshots: store),
      );
      await pumpEventQueue();
      expect(store.encoded, before);
      expect(store.generation, 0);
    });

    test('生活圈不可用（舊 server、旗標關）：刪掉；讀取失敗：不存也不刪', () async {
      final unavailable = existing();
      final state = await _firstPage(_container(
        _FakeInvoker((_) => const PracticeInvokeResponse(
              status: 400,
              data: {'error': 'invalid_mode'},
            )),
        snapshots: unavailable,
      ));
      await pumpEventQueue();
      expect(state.unavailable, isTrue);
      expect(unavailable.encoded, isNull);

      final failed = existing();
      final before = failed.encoded;
      final container = _container(
        _FakeInvoker((_) => const PracticeInvokeResponse(
              status: 500,
              data: {'error': 'practice_circle_failed'},
            )),
        snapshots: failed,
      );
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      await expectLater(
        container.read(practiceCircleFeedProvider(_forYou).future),
        throwsA(anything),
      );
      await pumpEventQueue();
      expect(failed.encoded, before);
      expect(failed.generation, 0);
    });

    test('不是首頁（追蹤中、篩了話題）：不存也不刪', () async {
      for (final query in <CircleFeedQuery>[
        (tab: CircleFeedTab.following, topic: null),
        (tab: CircleFeedTab.forYou, topic: 'D01'),
      ]) {
        for (final response in <PracticeInvokeResponse>[
          _ok(cached(items: [_post()])),
          _ok(uncached(items: [_post()])),
          const PracticeInvokeResponse(
            status: 400,
            data: {'error': 'invalid_mode'},
          ),
        ]) {
          final store = existing();
          final before = store.encoded;
          await _firstPage(
            _container(_FakeInvoker((_) => response), snapshots: store),
            query,
          );
          await pumpEventQueue();
          expect(store.encoded, before, reason: '$query ${response.data}');
          expect(store.generation, 0);
        }
      }
    });

    test('補查的純讀取說不支援：跟正式開啟讀到生活圈不可用一樣刪掉（#233 主審第 1 輪，不擋的第 4 點）', () async {
      final store = existing();
      final invoker = _FakeInvoker((body) {
        if (body['mode'] == pureMode) {
          return const PracticeInvokeResponse(
            status: 400,
            data: {'error': 'invalid_mode'},
          );
        }
        return _ok(cached(refreshAfterMs: 7000));
      });
      final container = _container(invoker, snapshots: store);
      await _firstPage(container);
      await pumpEventQueue();
      expect(store.encoded, isNotNull, reason: '空的首頁不存也不刪');

      await container
          .read(practiceCircleFeedProvider(_forYou).notifier)
          .autoRefresh(owner: 'user-1');
      await pumpEventQueue();
      expect(store.encoded, isNull);
      expect(store.generation, 1);
    });

    test('下拉重整與補查（純讀取）讀到的也照同樣的規則存或刪', () async {
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      var formal = 0;
      final invoker = _FakeInvoker((body) {
        if (body['mode'] == pureMode) {
          return _ok(cached(items: [_post(key: 'c:pb_003:2026-11-27:0')]));
        }
        formal++;
        return _ok(formal == 1
            ? cached(refreshAfterMs: 7000)
            : uncached(items: [_post()]));
      });
      final container = _container(invoker, snapshots: store);
      await _firstPage(container);
      await pumpEventQueue();
      expect(store.encoded, isNull, reason: '空的首頁不存');

      final notifier =
          container.read(practiceCircleFeedProvider(_forYou).notifier);
      await notifier.autoRefresh(owner: 'user-1');
      await pumpEventQueue();
      expect(saved(store)!.items.single.key, 'c:pb_003:2026-11-27:0');

      await notifier.refresh();
      await pumpEventQueue();
      expect(store.encoded, isNull, reason: '重整讀到開關關了：刪掉');
    });

    test('等的期間清過練習室資料（登出、換帳號、刪帳號都會）：畫面照常，不寫', () async {
      var epoch = 0;
      final answer = Completer<PracticeInvokeResponse>();
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      final container = await waiting(
        answer,
        snapshots: store,
        overrides: [
          practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
        ],
      );
      epoch++;
      answer.complete(_ok(cached(items: [_post()])));
      final state =
          await container.read(practiceCircleFeedProvider(_forYou).future);
      await pumpEventQueue();
      expect(state.items, hasLength(1));
      expect(store.encoded, isNull);
    });

    test('練習室資料關卡：可以讀寫而且是這個帳號的才寫；整理中、清不掉、別的帳號的、等的期間換過狀態都不寫',
        () async {
      PracticeDataAccess access(
        PracticeDataStatus status, {
        String? owner,
        int generation = 1,
      }) =>
          PracticeDataAccess(
            status: status,
            ownerId: owner,
            generation: generation,
          );

      Future<Object?> load(
        _FakeDataGate gate, {
        PracticeDataAccess? whileWaiting,
      }) async {
        final answer = Completer<PracticeInvokeResponse>();
        final store = InMemoryPracticeCircleFeedSnapshotStore();
        final container = await waiting(
          answer,
          snapshots: store,
          overrides: [practiceDataGateProvider.overrideWithValue(gate)],
        );
        if (whileWaiting != null) gate.access = whileWaiting;
        answer.complete(_ok(cached(items: [_post()])));
        await container.read(practiceCircleFeedProvider(_forYou).future);
        await pumpEventQueue();
        return store.encoded;
      }

      final ready = access(PracticeDataStatus.ready, owner: 'user-1');
      expect(await load(_FakeDataGate(ready)), isNotNull);
      for (final gate in [
        access(PracticeDataStatus.syncing),
        access(PracticeDataStatus.failed),
        access(PracticeDataStatus.signedOut),
        access(PracticeDataStatus.ready, owner: 'user-2'),
      ]) {
        expect(await load(_FakeDataGate(gate)), isNull,
            reason: '${gate.status} ${gate.ownerId}');
      }
      for (final later in [
        access(PracticeDataStatus.syncing, generation: 2),
        access(PracticeDataStatus.ready, owner: 'user-1', generation: 2),
      ]) {
        expect(
          await load(_FakeDataGate(ready), whileWaiting: later),
          isNull,
          reason: '等的期間換成 ${later.status}',
        );
      }
    });

    test('清除還沒確認（刪除失敗）：讀取回來不寫；之後的讀取會再清，清掉之後照常存', () async {
      var failDeletes = 1;
      final store = _FlakyDeleteStore(() => failDeletes-- > 0);
      store.encoded = existing().encoded;
      final calls = <String>[];
      final invoker = _FakeInvoker((_) {
        calls.add('read');
        return calls.length == 1
            ? _ok(uncached(items: [_post()]))
            : _ok(cached(items: [_post(key: 'c:pb_003:2026-11-27:0')]));
      });
      final container = _container(invoker, snapshots: store);
      await _firstPage(container);
      await pumpEventQueue();
      expect(store.encoded, isNotNull, reason: '開關關了要清，但刪除失敗被還原');
      expect(store.clearPending, isTrue);

      final notifier =
          container.read(practiceCircleFeedProvider(_forYou).notifier);
      await notifier.refresh();
      await pumpEventQueue();
      expect(store.encoded, isNull, reason: '這次讀到的不存，舊的再清一次清掉了');
      expect(store.clearPending, isFalse);

      await notifier.refresh();
      await pumpEventQueue();
      expect(saved(store)!.items.single.key, 'c:pb_003:2026-11-27:0');
    });

    test('等的期間快照清過（別的讀取說開關關了）：路上那一份不寫；下一次讀取照常存', () async {
      final answer = Completer<PracticeInvokeResponse>();
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      final container = await waiting(answer, snapshots: store);
      await store.clear();
      answer.complete(_ok(cached(items: [_post()])));
      await container.read(practiceCircleFeedProvider(_forYou).future);
      await pumpEventQueue();
      expect(store.encoded, isNull);

      await container.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      expect(saved(store)!.items.single.key, 'c:pb_002:2026-11-27:1');
    });

    test('比較晚送出的重整先回來：比較早的那一次晚回來不蓋掉', () async {
      var calls = 0;
      final slow = Completer<PracticeInvokeResponse>();
      final invoker = _FakeInvoker((_) {
        calls++;
        if (calls == 2) return slow.future;
        return _ok(cached(items: [
          _post(key: calls == 1 ? 'c:pb_002:2026-11-27:1' : 'c:pb_003:2026-11-27:0'),
        ]));
      });
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      final container = _container(invoker, snapshots: store);
      await _firstPage(container);
      final notifier =
          container.read(practiceCircleFeedProvider(_forYou).notifier);
      final first = notifier.refresh();
      await pumpEventQueue();
      await notifier.refresh();
      await pumpEventQueue();
      expect(saved(store)!.items.single.key, 'c:pb_003:2026-11-27:0');

      slow.complete(_ok(cached(items: [_post(key: 'c:pb_004:2026-11-27:0')])));
      await first;
      await pumpEventQueue();
      expect(saved(store)!.items.single.key, 'c:pb_003:2026-11-27:0');
    });

    test('換帳號：A 還在路上的重整晚回來，不蓋掉 B 存的', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final slow = Completer<PracticeInvokeResponse>();
      var calls = 0;
      final invoker = _FakeInvoker((_) {
        calls++;
        return switch (calls) {
          1 => _ok(cached(items: [_post(key: 'c:pb_002:2026-11-27:1')])),
          2 => slow.future,
          _ => _ok(cached(items: [_post(key: 'c:pb_003:2026-11-27:0')])),
        };
      });
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      final container =
          _container(invoker, owner: owner.stream, snapshots: store);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      owner.add('user-a');
      await container.read(practiceCircleFeedProvider(_forYou).future);
      await pumpEventQueue();
      expect(saved(store)!.owner, 'user-a');

      final refreshing =
          container.read(practiceCircleFeedProvider(_forYou).notifier).refresh();
      await pumpEventQueue();
      owner.add('user-b');
      await pumpEventQueue();
      await container.read(practiceCircleFeedProvider(_forYou).future);
      await pumpEventQueue();
      expect(saved(store)!.owner, 'user-b');

      slow.complete(_ok(cached(items: [_post(key: 'c:pb_004:2026-11-27:0')])));
      await refreshing;
      await pumpEventQueue();
      final last = saved(store)!;
      expect(last.owner, 'user-b');
      expect(last.items.single.key, 'c:pb_003:2026-11-27:0');
    });

    test('手機儲存壞掉（讀寫刪都丟錯）：畫面照常', () async {
      for (final response in <PracticeInvokeResponse>[
        _ok(cached(items: [_post()])),
        _ok(uncached(items: [_post()])),
      ]) {
        final state = await _firstPage(_container(
          _FakeInvoker((_) => response),
          snapshots: _BrokenSnapshotStore(),
        ));
        await pumpEventQueue();
        expect(state.items, hasLength(1));
      }
      final state = await _firstPage(_container(
        _FakeInvoker((_) => const PracticeInvokeResponse(
              status: 400,
              data: {'error': 'invalid_mode'},
            )),
        snapshots: _BrokenSnapshotStore(),
      ));
      await pumpEventQueue();
      expect(state.unavailable, isTrue);
    });
  });

  group('打開先畫快照、再換成新的（載入優化 PR-10b）', () {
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

    /// 新版讀取、server 開著 feedCache 與回報靜音的一頁。
    Map<String, Object?> fresh({
      List<Object?> items = const [],
      String? nextCursor,
      Object? features = cacheOn,
    }) =>
        {
          ..._page(items: items, nextCursor: nextCursor, features: features),
          'readVersion': 2,
        };

    Map<String, Object?> post(String key, {int likes = 41}) =>
        _post(key: key, counts: {'likes': likes, 'replies': 6});

    /// 手機上存的一份：預設是 user-1 剛存的 A、B，存的時候開著回報與靜音。
    InMemoryPracticeCircleFeedSnapshotStore stored({
      List<Map<String, Object?>>? posts,
      String owner = 'user-1',
      DateTime? savedAt,
      String? nextCursor = 'old-cursor',
      bool reports = true,
    }) =>
        InMemoryPracticeCircleFeedSnapshotStore(
          encodePracticeCircleFeedSnapshot(PracticeCircleFeedSnapshot(
            owner: owner,
            savedAt: savedAt ?? DateTime.now(),
            items: [
              for (final json in posts ?? [post(keyA), post(keyB)])
                CirclePost.fromJson(json)!,
            ],
            nextCursor: nextCursor,
            features: CircleFeatures(
              circle: true,
              likes: true,
              reports: reports,
              feedCache: true,
            ),
          )),
        );

    /// 打開 [query]（登入者已經知道，同 App 從圖鑑點進來）。[invoker] 回什麼由測試決定；[window] 是換掉快照的那幾秒。
    Future<ProviderContainer> openWith(
      _FakeInvoker invoker, {
      required PracticeCircleFeedSnapshotStore store,
      Duration window = const Duration(hours: 1),
      CircleFeedQuery query = _forYou,
      List<Override> overrides = const [],
    }) async {
      final container = _container(invoker, snapshots: store, overrides: [
        practiceCircleSnapshotSwapWindowProvider.overrideWithValue(window),
        ...overrides,
      ]);
      container.listen(practiceCollectionOwnerProvider, (_, __) {});
      await container.read(practiceCollectionOwnerProvider.future);
      container.listen(practiceCircleFeedProvider(query), (_, __) {});
      return container;
    }

    /// 打開首頁：正式開啟卡在 [answer]。
    Future<(ProviderContainer, _FakeInvoker)> open(
      Completer<PracticeInvokeResponse> answer, {
      required PracticeCircleFeedSnapshotStore store,
      Duration window = const Duration(hours: 1),
      CircleFeedQuery query = _forYou,
      List<Override> overrides = const [],
    }) async {
      final invoker = _FakeInvoker((_) => answer.future);
      final container = await openWith(
        invoker,
        store: store,
        window: window,
        query: query,
        overrides: overrides,
      );
      return (container, invoker);
    }

    AsyncValue<CircleFeedState> feed(
      ProviderContainer container, [
      CircleFeedQuery query = _forYou,
    ]) =>
        container.read(practiceCircleFeedProvider(query));

    PracticeCircleFeedNotifier notifier(ProviderContainer container) =>
        container.read(practiceCircleFeedProvider(_forYou).notifier);

    test('有能畫的快照：一打開就是快照（更新中、按鈕停用），正式開啟照樣送一次', () async {
      final answer = Completer<PracticeInvokeResponse>();
      final (container, invoker) = await open(answer, store: stored());

      final state = feed(container).requireValue;
      expect(state.items.map((p) => p.key), [keyA, keyB]);
      expect(state.snapshotPhase, CircleFeedSnapshotPhase.updating);
      expect(state.showingSnapshot, isTrue);
      expect(state.actionsLocked(keyA), isTrue);
      expect(state.nextCursor, 'old-cursor');
      await pumpEventQueue();
      expect(invoker.calls, hasLength(1));
      expect(invoker.calls.single['mode'], 'practice_circle_feed');
    });

    test('3 秒內回來、還沒滑也沒點：整頁換成新的', () async {
      final answer = Completer<PracticeInvokeResponse>();
      final (container, _) = await open(answer, store: stored());

      answer.complete(_ok(fresh(items: [post(keyN), post(keyA, likes: 50)])));
      await pumpEventQueue();
      final state = feed(container).requireValue;
      expect(state.items.map((p) => p.key), [keyN, keyA]);
      expect(state.items.last.likes, 50);
      expect(state.snapshotPhase, isNull);
      expect(state.newer, isNull);
      expect(state.actionsLocked(keyA), isFalse);
    });

    test('滑了或點了之後才回來、有新貼文：兩邊都有的原地換新、順序不動，新的一頁等點「有新動態」', () async {
      final answer = Completer<PracticeInvokeResponse>();
      final (container, _) = await open(answer, store: stored());
      notifier(container).userInteracted();

      answer.complete(_ok(fresh(
        items: [post(keyN), post(keyA, likes: 50)],
        nextCursor: 'new-cursor',
      )));
      await pumpEventQueue();
      final state = feed(container).requireValue;
      expect(state.items.map((p) => p.key), [keyA, keyB], reason: '新貼文先不插進來');
      expect(state.items.first.likes, 50, reason: '兩邊都有的換成新的');
      expect(state.snapshotPhase, CircleFeedSnapshotPhase.newer);
      expect(state.staleKeys, {keyB});
      expect(state.actionsLocked(keyA), isFalse);
      expect(state.actionsLocked(keyB), isTrue, reason: '新的一頁裡沒有它：先留著、停用');
      expect(state.nextCursor, 'old-cursor', reason: '舊清單照樣用舊的游標');

      notifier(container).showNewer();
      final swapped = feed(container).requireValue;
      expect(swapped.items.map((p) => p.key), [keyN, keyA]);
      expect(swapped.nextCursor, 'new-cursor');
      expect(swapped.snapshotPhase, isNull);
      expect(swapped.actionsLocked(keyB), isFalse);
    });

    test('過了 3 秒才回來、貼文一樣只有數字變：原地更新，不出「有新動態」', () async {
      final answer = Completer<PracticeInvokeResponse>();
      final (container, _) =
          await open(answer, store: stored(), window: Duration.zero);
      // 3 秒的計時到了（這裡換成 0）。
      await Future<void>.delayed(const Duration(milliseconds: 1));

      answer.complete(_ok(fresh(
        items: [post(keyA, likes: 60), post(keyB, likes: 7)],
        nextCursor: 'new-cursor',
      )));
      await pumpEventQueue();
      final state = feed(container).requireValue;
      expect(state.items.map((p) => p.key), [keyA, keyB]);
      expect(state.items.map((p) => p.likes), [60, 7]);
      expect(state.snapshotPhase, isNull);
      expect(state.newer, isNull);
      expect(state.nextCursor, 'new-cursor');
    });

    test('正式開啟失敗：快照留著、改成「更新失敗」；重試照樣留著，又失敗回到更新失敗，讀到了整頁換', () async {
      final answers = [
        Completer<PracticeInvokeResponse>(),
        Completer<PracticeInvokeResponse>(),
        Completer<PracticeInvokeResponse>(),
      ];
      var round = 0;
      final invoker = _FakeInvoker((_) => answers[round++].future);
      final container = await openWith(invoker, store: stored());

      answers[0].completeError(StateError('offline'));
      await pumpEventQueue();
      var state = feed(container).requireValue;
      expect(state.items.map((p) => p.key), [keyA, keyB]);
      expect(state.snapshotPhase, CircleFeedSnapshotPhase.failed);
      expect(state.actionsLocked(keyA), isTrue);

      final first = notifier(container).refresh();
      await pumpEventQueue();
      expect(feed(container).requireValue.snapshotPhase,
          CircleFeedSnapshotPhase.updating);
      answers[1].completeError(StateError('still offline'));
      await first;
      state = feed(container).requireValue;
      expect(state.snapshotPhase, CircleFeedSnapshotPhase.failed);
      expect(state.items.map((p) => p.key), [keyA, keyB]);
      expect(feed(container).hasError, isFalse, reason: '不變成錯誤畫面');

      final second = notifier(container).refresh();
      await pumpEventQueue();
      answers[2].complete(_ok(fresh(items: [post(keyN)])));
      await second;
      state = feed(container).requireValue;
      expect(state.items.map((p) => p.key), [keyN]);
      expect(state.snapshotPhase, isNull);
      expect(invoker.calls, hasLength(3));
    });

    test('等正式開啟的期間下拉重整：不另外送，回來整頁換（就算已經滑過）', () async {
      final answer = Completer<PracticeInvokeResponse>();
      final (container, invoker) = await open(answer, store: stored());
      await pumpEventQueue();
      notifier(container).userInteracted();

      final refreshing = notifier(container).refresh();
      await pumpEventQueue();
      expect(invoker.calls, hasLength(1), reason: '不另外再送一次正式開啟');
      answer.complete(_ok(fresh(items: [post(keyN), post(keyA)])));
      await refreshing;
      final state = feed(container).requireValue;
      expect(state.items.map((p) => p.key), [keyN, keyA]);
      expect(state.snapshotPhase, isNull);
    });

    test(
        '更新失敗後點了重試、還沒回來又下拉：不另外送，等同一次；回來不管成敗都照它，之後再重整才送下一次（#238 主審，開開關之前要修第 1 項）',
        () async {
      for (final succeeds in [true, false]) {
        final answers = [
          Completer<PracticeInvokeResponse>(),
          Completer<PracticeInvokeResponse>(),
          Completer<PracticeInvokeResponse>(),
        ];
        var round = 0;
        final invoker = _FakeInvoker((_) => answers[round++].future);
        final container = await openWith(invoker, store: stored());
        answers[0].completeError(StateError('offline'));
        await pumpEventQueue();
        expect(feed(container).requireValue.snapshotPhase,
            CircleFeedSnapshotPhase.failed);

        final retry = notifier(container).refresh();
        await pumpEventQueue();
        final pull = notifier(container).refresh();
        await pumpEventQueue();
        expect(invoker.calls, hasLength(2), reason: '下拉等重試的那一次，不另外送');
        expect(feed(container).requireValue.snapshotPhase,
            CircleFeedSnapshotPhase.updating);

        if (succeeds) {
          answers[1].complete(_ok(fresh(items: [post(keyN)])));
        } else {
          answers[1].completeError(StateError('still offline'));
        }
        await Future.wait([retry, pull]);
        final state = feed(container).requireValue;
        expect(state.items.map((p) => p.key), succeeds ? [keyN] : [keyA, keyB],
            reason: '$succeeds');
        expect(state.snapshotPhase,
            succeeds ? isNull : CircleFeedSnapshotPhase.failed,
            reason: '$succeeds');
        expect(invoker.calls, hasLength(2));

        final again = notifier(container).refresh();
        await pumpEventQueue();
        expect(invoker.calls, hasLength(3), reason: '回來之後再重整才送下一次');
        answers[2].complete(_ok(fresh(items: [post(keyN), post(keyA)])));
        await again;
        expect(
            feed(container).requireValue.items.map((p) => p.key), [keyN, keyA]);
        container.dispose();
      }
    });

    test('重試還沒回來就換了帳號：換了之後的重整照常送出，不等前一個帳號的那一次', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final answers = [
        for (var i = 0; i < 4; i++) Completer<PracticeInvokeResponse>(),
      ];
      var round = 0;
      final invoker = _FakeInvoker((_) => answers[round++].future);
      final container = _container(
        invoker,
        owner: owner.stream,
        snapshots: stored(),
        overrides: [
          practiceCircleSnapshotSwapWindowProvider
              .overrideWithValue(const Duration(hours: 1)),
        ],
      );
      addTearDown(container.dispose);
      container.listen(practiceCollectionOwnerProvider, (_, __) {});
      owner.add('user-1');
      await container.read(practiceCollectionOwnerProvider.future);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      answers[0].completeError(StateError('offline'));
      await pumpEventQueue();
      expect(feed(container).requireValue.snapshotPhase,
          CircleFeedSnapshotPhase.failed);

      final retry = notifier(container).refresh();
      await pumpEventQueue();
      expect(invoker.calls, hasLength(2));
      owner.add('user-2');
      await pumpEventQueue();
      answers[2].complete(_ok(fresh(items: [post(keyN)])));
      await pumpEventQueue();
      expect(feed(container).requireValue.owner, 'user-2');

      final pull = notifier(container).refresh();
      await pumpEventQueue();
      expect(invoker.calls, hasLength(4), reason: '換了帳號之後的重整照常送出');
      answers[3].complete(_ok(fresh(items: [post(keyA)])));
      await pull;
      answers[1].complete(_ok(fresh(items: [post(keyB)])));
      await retry;
      final state = feed(container).requireValue;
      expect(state.owner, 'user-2');
      expect(state.items.map((p) => p.key), [keyA], reason: '前一個帳號的重試晚回來也蓋不掉');
    });

    test('出「有新動態」之後下拉、還沒回來就點「有新動態」：不換，下拉讀到的不丟；回來整頁換成它（#238 主審，開開關之前要修第 1 項）',
        () async {
      const keyP = 'c:pb_005:2026-11-29:0';
      final answers = [
        Completer<PracticeInvokeResponse>(),
        Completer<PracticeInvokeResponse>(),
      ];
      var round = 0;
      final invoker = _FakeInvoker((_) => answers[round++].future);
      final container = await openWith(invoker, store: stored());
      await pumpEventQueue();
      notifier(container).userInteracted();
      answers[0].complete(_ok(fresh(
        items: [post(keyN), post(keyA)],
        nextCursor: 'newer-cursor',
      )));
      await pumpEventQueue();
      expect(feed(container).requireValue.snapshotPhase,
          CircleFeedSnapshotPhase.newer);

      final pull = notifier(container).refresh();
      await pumpEventQueue();
      expect(invoker.calls, hasLength(2));
      expect(notifier(container).showNewer(), isFalse, reason: '下拉還沒回來');
      expect(feed(container).isLoading, isTrue);
      expect(feed(container).requireValue.items.map((p) => p.key), [keyA, keyB],
          reason: '畫面照舊');

      answers[1].complete(_ok(fresh(
        items: [post(keyP), post(keyN), post(keyA)],
        nextCursor: 'pulled-cursor',
      )));
      await pull;
      final state = feed(container).requireValue;
      expect(state.items.map((p) => p.key), [keyP, keyN, keyA]);
      expect(state.nextCursor, 'pulled-cursor');
      expect(state.snapshotPhase, isNull);
      expect(state.newer, isNull);
      expect(notifier(container).showNewer(), isFalse, reason: '已經沒有「有新動態」');
    });

    test('畫著快照、還沒讀到新的：不往下翻；出「有新動態」之後舊清單用舊的游標翻', () async {
      final answer = Completer<PracticeInvokeResponse>();
      final pages = <String, Completer<PracticeInvokeResponse>>{};
      final invoker = _FakeInvoker((body) {
        final cursor = body['cursor'];
        if (cursor == null) return answer.future;
        return (pages[cursor as String] = Completer()).future;
      });
      final container = await openWith(invoker, store: stored());
      await pumpEventQueue();

      await notifier(container).loadMore();
      expect(invoker.calls, hasLength(1), reason: '還沒讀到新的不翻');

      notifier(container).userInteracted();
      answer.complete(_ok(fresh(
        items: [post(keyN), post(keyA)],
        nextCursor: 'new-cursor',
      )));
      await pumpEventQueue();
      expect(feed(container).requireValue.snapshotPhase,
          CircleFeedSnapshotPhase.newer);

      final loading = notifier(container).loadMore();
      await pumpEventQueue();
      expect(invoker.calls.last['cursor'], 'old-cursor');
      pages['old-cursor']!.complete(_ok(fresh(items: [
        post('c:pb_005:2026-11-20:0'),
      ])));
      await loading;
      final state = feed(container).requireValue;
      expect(
          state.items.map((p) => p.key), [keyA, keyB, 'c:pb_005:2026-11-20:0']);
      expect(state.snapshotPhase, CircleFeedSnapshotPhase.newer,
          reason: '翻頁不影響「有新動態」');
      expect(state.newer!.nextCursor, 'new-cursor');
    });

    test('點了「有新動態」：舊清單還在路上的載入更多回來就丟掉，不接到新的一頁後面', () async {
      final answer = Completer<PracticeInvokeResponse>();
      final more = Completer<PracticeInvokeResponse>();
      final invoker = _FakeInvoker(
        (body) => body['cursor'] == null ? answer.future : more.future,
      );
      final container = await openWith(invoker, store: stored());
      await pumpEventQueue();
      notifier(container).userInteracted();
      answer.complete(
        _ok(fresh(items: [post(keyN)], nextCursor: 'new-cursor')),
      );
      await pumpEventQueue();

      final loading = notifier(container).loadMore();
      await pumpEventQueue();
      expect(invoker.calls.last['cursor'], 'old-cursor');
      notifier(container).showNewer();
      more.complete(_ok(fresh(items: [post('c:pb_005:2026-11-20:0')])));
      await loading;
      final state = feed(container).requireValue;
      expect(state.items.map((p) => p.key), [keyN]);
      expect(state.nextCursor, 'new-cursor');
      expect(state.loadingMore, isFalse);
    });

    test('server 說 feedCache 沒開、或生活圈不可用：不出「有新動態」，直接換，快照也刪了', () async {
      for (final response in <PracticeInvokeResponse>[
        _ok(fresh(items: [post(keyN)], features: const {'circle': true})),
        const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_mode'},
        ),
      ]) {
        final answer = Completer<PracticeInvokeResponse>();
        final store = stored();
        final (container, _) = await open(answer, store: store);
        notifier(container).userInteracted();
        answer.complete(response);
        await pumpEventQueue();
        final state = feed(container).requireValue;
        expect(state.snapshotPhase, isNull);
        expect(store.encoded, isNull);
        if (response.status == 200) {
          expect(state.items.map((p) => p.key), [keyN]);
        } else {
          expect(state.unavailable, isTrue);
        }
      }
    });

    test(
        '靜音成功之後（PR-10b 之二）：靜音之前送出的那一次正式開啟回來，畫面照樣換新、這一頁不存；同一次開 App 再打開首頁，不畫快照（PR-10c：先畫記憶體裡的，剛靜音的那一位照樣不畫），新的一頁照常存',
        () async {
      final store = stored();
      var answer = Completer<PracticeInvokeResponse>();
      final invoker = _FakeInvoker(
        (body) => body['mode'] == 'practice_circle_report'
            ? _ok({'muted': true, 'changed': true, 'capped': false})
            : answer.future,
      );
      final container = await openWith(invoker, store: store);
      expect(feed(container).requireValue.showingSnapshot, isTrue);

      // 首頁畫著快照時「⋯」停用：從串詳情或個人頁靜音。
      container.listen(practiceCircleModerationProvider, (_, __) {});
      await pumpEventQueue();
      expect(
        await container
            .read(practiceCircleModerationProvider.notifier)
            .setMuted(const CircleMuteTarget.author('pb_002'),
                muted: true, owner: 'user-1'),
        CircleMuteFeedback.muted,
      );
      expect(store.read(owner: 'user-1', now: DateTime.now()), isNull);

      // 靜音之前送出的那一頁：keyA 是剛靜音的那一位（pb_002），keyB 是別人。
      answer.complete(_ok(fresh(items: [
        post(keyA),
        _post(key: keyB, author: _passerby(id: 'pb_003', displayName: '阿凱')),
      ])));
      await pumpEventQueue();
      expect(feed(container).requireValue.showingSnapshot, isFalse);
      expect(store.encoded, isNull, reason: 'server 讀這一頁的時候可能還沒記好靜音');

      answer = Completer<PracticeInvokeResponse>();
      container.invalidate(practiceCircleFeedProvider(_forYou));
      // PR-10c：手機快照已經清掉，先畫的是記憶體裡剛剛那一頁（還有她）。她靠這次在 App 裡靜音的那一層拿掉：
      // 那一層跟記憶體一樣跟著登入的帳號，換帳號、登出一起重來，記憶體裡有她就一定蓋得到。
      final reopened = feed(container).requireValue;
      expect(reopened.snapshotFromMemory, isTrue, reason: '沒有手機快照可畫，畫的是記憶體裡的');
      expect(reopened.items.map((p) => p.key), [keyA, keyB],
          reason: '記憶體裡的是剛剛那一頁，還有她');
      expect(
        circleVisibleFeedPosts(
          reopened.items,
          container.read(practiceCircleModerationProvider),
        ).map((p) => p.key),
        [keyB],
        reason: '剛靜音的那一位不畫',
      );
      answer.complete(_ok(fresh(items: [post(keyB)])));
      await pumpEventQueue();
      expect(feed(container).requireValue.items.map((p) => p.key), [keyB]);
      expect(
        store
            .read(owner: 'user-1', now: DateTime.now())!
            .items
            .map((p) => p.key),
        [keyB],
      );
    });

    test(
        '靜音逾時之後才成功、原本沒有快照（#239 主審第 1 輪開開關之前第 1 項；#241 主審第 1 輪開開關之前要修，Bruce 2026-12-21 選定「不確定就擋到這次 App 關掉」）：逾時之後才打開的首頁還有她，照樣畫、不存；晚回的成功也不放開，這次開 App 再讀的首頁照常畫、都不存',
        () async {
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      final muting = Completer<PracticeInvokeResponse>();
      var answer = Completer<PracticeInvokeResponse>();
      final invoker = _FakeInvoker(
        (body) => body['mode'] == 'practice_circle_report'
            ? muting.future
            : answer.future,
      );
      final container = _container(invoker, snapshots: store, overrides: [
        circleModerationRequestTimeoutProvider
            .overrideWithValue(const Duration(milliseconds: 20)),
      ]);
      container.listen(practiceCollectionOwnerProvider, (_, __) {});
      await container.read(practiceCollectionOwnerProvider.future);

      // 從串詳情或個人頁靜音：等太久，畫面說沒有改成功；server 其實還在做。
      container.listen(practiceCircleModerationProvider, (_, __) {});
      await pumpEventQueue();
      expect(
        await container
            .read(practiceCircleModerationProvider.notifier)
            .setMuted(const CircleMuteTarget.author('pb_002'),
                muted: true, owner: 'user-1'),
        CircleMuteFeedback.failed,
      );

      // 這時才打開首頁：server 還沒記好靜音，這一頁還有她。
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      answer.complete(_ok(fresh(items: [post(keyA), post(keyB)])));
      await pumpEventQueue();
      expect(
          feed(container).requireValue.items.map((p) => p.key), [keyA, keyB]);
      expect(store.encoded, isNull, reason: '靜音還沒有結果：這一頁可能還有她，存了重開 App 會先畫出來');

      // 晚回的成功：App 這邊的請求結束不代表 server 做完了（#241），照樣擋著。之後讀到的首頁照常畫，這次開 App
      // 都不存（只少了快照）。
      muting.complete(_ok({'muted': true, 'changed': true, 'capped': false}));
      await pumpEventQueue();
      expect(store.encoded, isNull);
      answer = Completer<PracticeInvokeResponse>();
      container.invalidate(practiceCircleFeedProvider(_forYou));
      answer.complete(_ok(fresh(items: [post(keyB)])));
      await pumpEventQueue();
      expect(feed(container).requireValue.items.map((p) => p.key), [keyB]);
      expect(store.encoded, isNull, reason: '這次開 App 都不存');
    });

    test(
        '靜音逾時之後才成功，先前送出的首頁在那之後才回來（#241 主審第 1 輪建議補的測試）：靜音之前送出的、逾時之後送出的都一樣，那一頁可能還有她，照樣畫、不存',
        () async {
      for (final sentBeforeMute in [true, false]) {
        final reason = sentBeforeMute ? '靜音之前送出的首頁' : '逾時之後送出的首頁';
        final store = InMemoryPracticeCircleFeedSnapshotStore();
        final muting = Completer<PracticeInvokeResponse>();
        final answer = Completer<PracticeInvokeResponse>();
        final invoker = _FakeInvoker(
          (body) => body['mode'] == 'practice_circle_report'
              ? muting.future
              : answer.future,
        );
        final container = _container(invoker, snapshots: store, overrides: [
          circleModerationRequestTimeoutProvider
              .overrideWithValue(const Duration(milliseconds: 20)),
        ]);
        container.listen(practiceCollectionOwnerProvider, (_, __) {});
        await container.read(practiceCollectionOwnerProvider.future);
        container.listen(practiceCircleModerationProvider, (_, __) {});
        await pumpEventQueue();

        if (sentBeforeMute) {
          container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
          await pumpEventQueue();
        }
        expect(
          await container
              .read(practiceCircleModerationProvider.notifier)
              .setMuted(const CircleMuteTarget.author('pb_002'),
                  muted: true, owner: 'user-1'),
          CircleMuteFeedback.failed,
          reason: reason,
        );
        if (!sentBeforeMute) {
          container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
          await pumpEventQueue();
        }

        // 晚回的成功先到，首頁才回來：server 記好之前讀的那一頁可能還有她。
        muting.complete(_ok({'muted': true, 'changed': true, 'capped': false}));
        await pumpEventQueue();
        answer.complete(_ok(fresh(items: [post(keyA), post(keyB)])));
        await pumpEventQueue();
        expect(
          feed(container).requireValue.items.map((p) => p.key),
          [keyA, keyB],
          reason: reason,
        );
        expect(store.encoded, isNull, reason: '$reason：這次開 App 都不存');
      }
    });

    test('不畫的情況：不是首頁、別的帳號的、過期、存的時候回報與靜音關著、資料關卡沒放行、待清除標記還在、清除還沒確認（開開關之前第 6 點）', () async {
      Future<void> expectSkeleton(
        PracticeCircleFeedSnapshotStore store, {
        CircleFeedQuery query = _forYou,
        List<Override> overrides = const [],
        required String reason,
      }) async {
        final answer = Completer<PracticeInvokeResponse>();
        final (container, _) = await open(
          answer,
          store: store,
          query: query,
          overrides: overrides,
        );
        expect(feed(container, query).isLoading, isTrue, reason: reason);
        answer.complete(_ok(fresh(items: [post(keyN)])));
        await pumpEventQueue();
      }

      await expectSkeleton(
        stored(),
        query: (tab: CircleFeedTab.following, topic: null),
        reason: '追蹤中',
      );
      await expectSkeleton(
        stored(),
        query: (tab: CircleFeedTab.forYou, topic: 'D01'),
        reason: '篩了話題',
      );
      await expectSkeleton(stored(owner: 'user-2'), reason: '別的帳號的');
      await expectSkeleton(
        stored(
          savedAt: DateTime.now().subtract(
            kPracticeCircleFeedSnapshotTtl + const Duration(minutes: 1),
          ),
        ),
        reason: '過期',
      );
      await expectSkeleton(stored(reports: false), reason: '存的時候回報與靜音關著');
      await expectSkeleton(
        InMemoryPracticeCircleFeedSnapshotStore(stored().encoded, true),
        reason: '待清除標記還在（上一次清到一半）',
      );
      final unconfirmed = _FlakyDeleteStore(() => true)
        ..encoded = stored().encoded;
      await unconfirmed.clear().then((_) {}, onError: (Object _) {});
      expect(unconfirmed.clearPending, isTrue);
      await expectSkeleton(unconfirmed, reason: '清除還沒確認（刪不掉）');
      for (final access in const [
        PracticeDataAccess(status: PracticeDataStatus.syncing, generation: 1),
        PracticeDataAccess(
          status: PracticeDataStatus.ready,
          generation: 1,
          ownerId: 'user-2',
        ),
      ]) {
        await expectSkeleton(
          stored(),
          overrides: [
            practiceDataGateProvider.overrideWithValue(_FakeDataGate(access)),
          ],
          reason: '資料關卡：$access',
        );
      }
    });

    test('快照只留公開的圖片網址：簽章網址、別的網域的那一則不存', () async {
      final base = '${AppConfig.supabaseUrl}/storage/v1/object';
      final public = '$base/public/practice-moment-images/a.webp';
      final answer = Completer<PracticeInvokeResponse>();
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      final (container, _) = await open(answer, store: store);
      answer.complete(_ok(fresh(items: [
        _post(key: keyA, imageUrl: public),
        _post(
          key: keyB,
          imageUrl: '$base/sign/practice-moment-images/b.webp?token=secret',
        ),
        _post(
          key: keyN,
          imageUrl: 'https://evil.example.com/storage/v1/object/public/c.webp',
        ),
        _post(key: 'c:pb_006:2026-11-27:0'),
      ])));
      await pumpEventQueue();
      expect(feed(container).requireValue.items, hasLength(4), reason: '畫面照常');
      final saved = decodePracticeCircleFeedSnapshot(store.encoded)!;
      expect(saved.items.map((p) => p.key), [keyA, 'c:pb_006:2026-11-27:0']);
      expect(store.encoded, isNot(contains('secret')));

      // 圖片網址都不是公開的：一則都不能存，不存也不刪原本的。
      final only = stored();
      final before = only.encoded;
      final answer2 = Completer<PracticeInvokeResponse>();
      final (container2, _) = await open(answer2, store: only);
      notifier(container2).userInteracted();
      answer2.complete(_ok(fresh(items: [
        _post(key: keyN, imageUrl: '$base/sign/x.webp?token=secret'),
      ])));
      await pumpEventQueue();
      expect(only.encoded, before);
    });
  });
  group('記憶體裡的清單（載入優化 PR-10c）', () {
    const keyA = 'c:pb_002:2026-11-27:1';
    const keyB = 'c:pb_003:2026-11-26:0';
    const keyN = 'c:pb_004:2026-11-28:0';
    const CircleFeedQuery following =
        (tab: CircleFeedTab.following, topic: null);
    const CircleFeedQuery topic = (tab: CircleFeedTab.forYou, topic: 'D01');
    const cacheOn = {
      'circle': true,
      'likes': true,
      'replies': false,
      'reports': true,
      'dmQuote': false,
      'feedCache': true,
    };
    const invalidMode = PracticeInvokeResponse(
      status: 400,
      data: {'error': 'invalid_mode'},
    );

    /// 新版讀取的一頁，預設 server 開著 feedCache 與回報靜音。
    PracticeInvokeResponse page({
      List<Object?> items = const [],
      String? nextCursor,
      Map<String, Object?> features = cacheOn,
      int? refreshAfterMs,
    }) =>
        _ok({
          ..._page(items: items, nextCursor: nextCursor, features: features),
          'readVersion': 2,
          if (refreshAfterMs != null) 'refreshAfterMs': refreshAfterMs,
        });

    Map<String, Object?> post(String key, {int likes = 41}) =>
        _post(key: key, counts: {'likes': likes, 'replies': 6});

    /// 打開動態（登入者已經知道，同 App 從圖鑑點進來）。換掉先畫的那一份的那幾秒設成 1 小時（測試裡不會過）。
    Future<ProviderContainer> start(
      _QueuedServer server, {
      Stream<String?>? owner,
      PracticeCircleFeedSnapshotStore? snapshots,
      List<Override> overrides = const [],
    }) async {
      final container = _container(
        server.invoker,
        owner: owner,
        snapshots: snapshots,
        overrides: [
          practiceCircleSnapshotSwapWindowProvider
              .overrideWithValue(const Duration(hours: 1)),
          ...overrides,
        ],
      );
      container.listen(practiceCollectionOwnerProvider, (_, __) {});
      await container.read(practiceCollectionOwnerProvider.future);
      return container;
    }

    /// 看一個清單（同畫面 watch 著它）；回傳的那一條關掉就是離開。
    ProviderSubscription<AsyncValue<CircleFeedState>> visit(
      ProviderContainer container,
      CircleFeedQuery query,
    ) =>
        container.listen(practiceCircleFeedProvider(query), (_, __) {});

    /// 離開：沒人看了，provider 丟掉（autoDispose）。
    Future<void> leave(
      ProviderContainer container,
      ProviderSubscription<AsyncValue<CircleFeedState>> subscription,
      CircleFeedQuery query,
    ) async {
      subscription.close();
      await pumpEventQueue();
      expect(container.exists(practiceCircleFeedProvider(query)), isFalse);
    }

    /// 看一個清單、等第一頁讀完，再離開。
    Future<void> visitAndLeave(
      ProviderContainer container,
      CircleFeedQuery query,
    ) async {
      final subscription = visit(container, query);
      await container.read(practiceCircleFeedProvider(query).future);
      await pumpEventQueue();
      await leave(container, subscription, query);
    }

    AsyncValue<CircleFeedState> feed(
      ProviderContainer container,
      CircleFeedQuery query,
    ) =>
        container.read(practiceCircleFeedProvider(query));

    /// 回來時沒有能先畫的：同 main，等正式開啟（畫面是骨架）。
    void expectNothingToDraw(
      ProviderContainer container,
      CircleFeedQuery query, {
      required String reason,
    }) {
      visit(container, query);
      final value = feed(container, query);
      expect(value.isLoading, isTrue, reason: reason);
      expect(value.hasValue, isFalse, reason: reason);
    }

    test('追蹤中：讀過的第一頁記在記憶體；離開再回來一打開就畫（更新中、按鈕先停用），正式開啟照樣送一次，3 秒內回來就整頁換',
        () async {
      final again = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()
        ..reply(following,
            page(items: [post(keyA), post(keyB)], nextCursor: 'cursor-1'))
        ..reply(following, again.future);
      final container = await start(server);
      await visitAndLeave(container, following);
      expect(server.calls, hasLength(1));

      visit(container, following);
      final shown = feed(container, following).requireValue;
      expect(shown.items.map((p) => p.key), [keyA, keyB]);
      expect(shown.snapshotPhase, CircleFeedSnapshotPhase.updating);
      expect(shown.snapshotFromMemory, isTrue);
      expect(shown.showingSnapshot, isTrue);
      expect(shown.actionsLocked(keyA), isTrue,
          reason: '記憶體裡的那一份跟手機快照一樣先停用（#242 主審第 1 輪 P1-2、P1-3）');
      expect(shown.nextCursor, 'cursor-1');
      expect(shown.owner, 'user-1');
      await pumpEventQueue();
      expect(server.calls, hasLength(2), reason: '回來照樣送一次正式開啟（同 main）');
      expect(server.calls.last['mode'], 'practice_circle_feed');
      expect(server.calls.last['tab'], 'following');
      expect(server.calls.last.containsKey('cursor'), isFalse);

      await container
          .read(practiceCircleFeedProvider(following).notifier)
          .loadMore();
      expect(server.calls, hasLength(2), reason: '還沒讀到新的不往下翻（同首頁的手機快照）');

      again.complete(page(items: [post(keyN), post(keyA, likes: 50)]));
      await pumpEventQueue();
      final swapped = feed(container, following).requireValue;
      expect(swapped.items.map((p) => p.key), [keyN, keyA]);
      expect(swapped.items.last.likes, 50);
      expect(swapped.snapshotPhase, isNull);
      expect(swapped.snapshotFromMemory, isFalse);
    });

    test('話題與首頁也記；首頁先用記憶體裡的（這次開 App 讀到的），沒有才用手機快照；兩份的按鈕都先停用', () async {
      final disk = InMemoryPracticeCircleFeedSnapshotStore();
      String diskWith(String key) =>
          encodePracticeCircleFeedSnapshot(PracticeCircleFeedSnapshot(
            owner: 'user-1',
            savedAt: DateTime.now(),
            items: [CirclePost.fromJson(post(key))!],
            nextCursor: null,
            features: CircleFeatures.fromJson(cacheOn),
          ));
      disk.encoded = diskWith(keyB);
      final server = _QueuedServer()
        ..reply(_forYou, page(items: [post(keyA)]))
        ..reply(topic, page(items: [post(keyN)]));
      final container = await start(server, snapshots: disk);

      final first = visit(container, _forYou);
      final fromDisk = feed(container, _forYou).requireValue;
      expect(fromDisk.items.single.key, keyB, reason: '記憶體裡還沒有：用手機快照');
      expect(fromDisk.snapshotFromMemory, isFalse);
      expect(fromDisk.actionsLocked(keyB), isTrue);
      await pumpEventQueue();
      await leave(container, first, _forYou);
      await visitAndLeave(container, topic);
      // 手機上那一份換回舊的：回來時畫的要是記憶體裡的。
      disk.encoded = diskWith(keyB);

      visit(container, _forYou);
      final home = feed(container, _forYou).requireValue;
      expect(home.items.single.key, keyA);
      expect(home.snapshotFromMemory, isTrue);
      expect(home.actionsLocked(keyA), isTrue);
      visit(container, topic);
      final topicState = feed(container, topic).requireValue;
      expect(topicState.items.single.key, keyN);
      expect(topicState.snapshotPhase, CircleFeedSnapshotPhase.updating);
      await pumpEventQueue();
      expect(
        server.calls.where((c) => c['topic'] == 'D01'),
        hasLength(2),
        reason: '話題回來也照樣送正式開啟',
      );
    });

    test('開關關著（features.feedCache 不是 true）：不記，回來同 main；之前記的整份清掉', () async {
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)]))
        ..reply(topic, page(items: [post(keyN)]))
        ..reply(
          _forYou,
          page(items: [post(keyB)], features: {...cacheOn, 'feedCache': false}),
        );
      final container = await start(server);
      await visitAndLeave(container, following);
      await visitAndLeave(container, topic);
      await visitAndLeave(container, _forYou);

      expectNothingToDraw(container, _forYou, reason: '開關關著讀到的不記');
      expectNothingToDraw(container, following, reason: '之前記的整份清掉');
      expectNothingToDraw(container, topic, reason: '之前記的整份清掉');
    });

    test('空的一頁不記；離開時還沒回來的那一次也不記', () async {
      final slowReply = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()
        ..reply(following, page())
        ..reply(topic, slowReply.future);
      final container = await start(server);
      await visitAndLeave(container, following);
      final watching = visit(container, topic);
      await pumpEventQueue();
      await leave(container, watching, topic);
      slowReply.complete(page(items: [post(keyA)]));
      await pumpEventQueue();

      expectNothingToDraw(container, following, reason: '空的一頁不記');
      expectNothingToDraw(container, topic, reason: '離開之後才回來的不記');
    });

    test('記的時候 server 沒開回報與靜音：不先畫（同首頁的手機快照）', () async {
      final server = _QueuedServer()
        ..reply(
          following,
          page(items: [post(keyA)], features: {...cacheOn, 'reports': false}),
        );
      final container = await start(server);
      await visitAndLeave(container, following);
      expectNothingToDraw(container, following, reason: '關著時 server 不篩靜音');
    });

    for (final (source, trigger)
        in <(String, Future<void> Function(ProviderContainer, _QueuedServer))>[
      (
        '正式開啟讀到生活圈不可用',
        (container, server) async {
          server.reply(topic, invalidMode);
          await visitAndLeave(container, topic);
        },
      ),
      (
        '翻頁讀到生活圈不可用',
        (container, server) async {
          server
            ..reply(topic, page(items: [post(keyN)], nextCursor: 'cursor-1'))
            ..reply(topic, invalidMode);
          final watching = visit(container, topic);
          await container.read(practiceCircleFeedProvider(topic).future);
          await container
              .read(practiceCircleFeedProvider(topic).notifier)
              .loadMore();
          expect(feed(container, topic).requireValue.unavailable, isTrue);
          await leave(container, watching, topic);
        },
      ),
      (
        '補查的純讀取說不支援',
        (container, server) async {
          server
            ..reply(topic, page(refreshAfterMs: 7000))
            ..reply(topic, invalidMode);
          final watching = visit(container, topic);
          await container.read(practiceCircleFeedProvider(topic).future);
          await container
              .read(practiceCircleFeedProvider(topic).notifier)
              .autoRefresh(owner: 'user-1');
          expect(
            server.calls.last['mode'],
            'practice_circle_feed_read',
            reason: '真的送了純讀取',
          );
          await leave(container, watching, topic);
        },
      ),
    ]) {
      test('$source：記憶體整份清掉', () async {
        final server = _QueuedServer()
          ..reply(following, page(items: [post(keyA)]));
        final container = await start(server);
        await visitAndLeave(container, following);
        await trigger(container, server);
        expectNothingToDraw(container, following, reason: source);
      });
    }

    test('下拉重整與補查（純讀取）讀到的也記', () async {
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)]))
        ..reply(following, page(items: [post(keyN)]))
        ..reply(topic, page(refreshAfterMs: 7000))
        ..reply(topic, page(items: [post(keyB)]));
      final container = await start(server);

      final watchingFollowing = visit(container, following);
      await container.read(practiceCircleFeedProvider(following).future);
      await container
          .read(practiceCircleFeedProvider(following).notifier)
          .refresh();
      await leave(container, watchingFollowing, following);

      final watchingTopic = visit(container, topic);
      await container.read(practiceCircleFeedProvider(topic).future);
      await container
          .read(practiceCircleFeedProvider(topic).notifier)
          .autoRefresh(owner: 'user-1');
      await leave(container, watchingTopic, topic);

      visit(container, following);
      expect(feed(container, following).requireValue.items.single.key, keyN);
      visit(container, topic);
      expect(feed(container, topic).requireValue.items.single.key, keyB);
    });

    test('送出之後記憶體清過（別的清單讀到生活圈不可用）：回來的那一頁畫面照常，但不記', () async {
      final slow = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()
        ..reply(following, slow.future)
        ..reply(topic, invalidMode);
      final container = await start(server);
      final watching = visit(container, following);
      await pumpEventQueue();
      await visitAndLeave(container, topic);
      slow.complete(page(items: [post(keyA)]));
      await pumpEventQueue();
      expect(feed(container, following).requireValue.items.single.key, keyA);
      await leave(container, watching, following);

      expectNothingToDraw(container, following, reason: '送出之後記憶體清過');
    });

    test('送出之後練習室資料清過：回來的那一頁畫面照常，但不記（也不擠掉之後記的清單）', () async {
      var epoch = 0;
      const CircleFeedQuery slowList =
          (tab: CircleFeedTab.forYou, topic: 'D09');
      const lists = <CircleFeedQuery>[
        following,
        _forYou,
        topic,
        (tab: CircleFeedTab.forYou, topic: 'D02'),
      ];
      final slow = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()..reply(slowList, slow.future);
      for (final query in lists) {
        server.reply(query, page(items: [post(keyA)]));
      }
      final container = await start(server, overrides: [
        practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
      ]);
      visit(container, slowList);
      await pumpEventQueue();
      epoch++;
      for (final query in lists) {
        await visitAndLeave(container, query);
      }
      slow.complete(page(items: [post(keyB)]));
      await pumpEventQueue();
      expect(feed(container, slowList).requireValue.items.single.key, keyB,
          reason: '畫面照常');

      for (final query in lists) {
        visit(container, query);
        expect(feed(container, query).requireValue.snapshotFromMemory, isTrue,
            reason: '$query 沒被擠掉');
      }
    });

    test('換帳號、登出：記憶體整份換掉，不畫上一個帳號的；換回原來的帳號也不畫', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)]))
        ..reply(topic, page(items: [post(keyB)]));
      final container = _container(server.invoker, owner: owner.stream);
      container.listen(practiceCollectionOwnerProvider, (_, __) {});
      owner.add('user-1');
      await container.read(practiceCollectionOwnerProvider.future);
      await visitAndLeave(container, following);
      await visitAndLeave(container, topic);

      owner.add('user-2');
      await pumpEventQueue();
      expectNothingToDraw(container, following, reason: '換了帳號');

      owner.add(null);
      await pumpEventQueue();
      owner.add('user-1');
      await pumpEventQueue();
      expectNothingToDraw(container, topic, reason: '登出再登入同一個帳號');
    });

    test('換成 B、B 的第一頁失敗：錯誤狀態留著 A 的「有新動態」那一頁，點了也不換上去（#242 主審第 1 輪 P1-1）',
        () async {
      final owner = StreamController<String?>()..add('user-1');
      addTearDown(owner.close);
      final server = _QueuedServer()
        ..reply(following,
            page(items: [post(keyA), post(keyB)], nextCursor: 'cursor-1'))
        ..reply(following,
            page(items: [post(keyN), post(keyA)], nextCursor: 'cursor-2'))
        ..reply(following, const PracticeInvokeResponse(status: 500, data: {}));
      final container = await start(server, owner: owner.stream);
      await visitAndLeave(container, following);

      // A 回來：先畫記憶體那一份，滑了之後新的第一頁才回來，多了一則，就放在「有新動態」。
      visit(container, following);
      final notifier =
          container.read(practiceCircleFeedProvider(following).notifier);
      notifier.userInteracted();
      await pumpEventQueue();
      final merged = feed(container, following).requireValue;
      expect(merged.snapshotPhase, CircleFeedSnapshotPhase.newer);
      expect(merged.newer?.owner, 'user-1');
      expect(merged.newer?.items.map((p) => p.key), [keyN, keyA]);
      expect(server.calls, hasLength(2));

      owner.add('user-2');
      await pumpEventQueue();
      final shown = feed(container, following);
      expect(shown.hasError, isTrue, reason: 'B 的第一頁讀不到');
      expect(shown.valueOrNull?.newer?.owner, 'user-1',
          reason: 'Riverpod 的錯誤狀態留著 A 的那一份（連同「有新動態」那一頁）');
      expect(server.calls, hasLength(3), reason: '只讀了 B 的第一頁');

      expect(notifier.showNewer(), isFalse, reason: '登入的是 B，不換成 A 的那一頁');
      final after = feed(container, following);
      expect(after.hasError, isTrue, reason: '照樣是 B 的錯誤畫面');
      expect(after.valueOrNull?.snapshotPhase, CircleFeedSnapshotPhase.newer,
          reason: '沒有換成 A 的新一頁');
      expect(server.calls, hasLength(3));
    });

    test('練習室資料清過、資料關卡換過狀態或沒放行：記的那一份不畫', () async {
      var epoch = 0;
      final gate = _FakeDataGate(const PracticeDataAccess(
        status: PracticeDataStatus.ready,
        ownerId: 'user-1',
        generation: 1,
      ));
      const CircleFeedQuery other = (tab: CircleFeedTab.forYou, topic: 'D02');
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)]))
        ..reply(topic, page(items: [post(keyB)]))
        ..reply(other, page(items: [post(keyN)]));
      final container = await start(server, overrides: [
        practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
        practiceDataGateProvider.overrideWithValue(gate),
      ]);
      await visitAndLeave(container, following);
      epoch++;
      expectNothingToDraw(container, following, reason: '練習室資料清過（登出、刪帳號都會）');

      await visitAndLeave(container, topic);
      gate.access = const PracticeDataAccess(
        status: PracticeDataStatus.ready,
        ownerId: 'user-1',
        generation: 2,
      );
      expectNothingToDraw(container, topic, reason: '資料關卡換過狀態');

      await visitAndLeave(container, other);
      gate.access = const PracticeDataAccess(
        status: PracticeDataStatus.syncing,
        generation: 3,
      );
      expectNothingToDraw(container, other, reason: '資料關卡整理中');
    });

    test('按鈕：記憶體裡的那一份更新失敗也停用（同手機快照）；滑了之後，新的一頁裡有的那幾則才能按', () async {
      final failing = Completer<PracticeInvokeResponse>();
      final later = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA), post(keyB)]))
        ..reply(following, failing.future)
        ..reply(following, later.future);
      final container = await start(server);
      await visitAndLeave(container, following);

      final first = visit(container, following);
      failing.completeError(StateError('offline'));
      await pumpEventQueue();
      final failed = feed(container, following).requireValue;
      expect(failed.snapshotPhase, CircleFeedSnapshotPhase.failed);
      expect(failed.snapshotFromMemory, isTrue);
      expect(failed.actionsLocked(keyA), isTrue, reason: '還沒讀到新的');
      expect(failed.actionsLocked(keyB), isTrue);
      await leave(container, first, following);

      visit(container, following);
      container
          .read(practiceCircleFeedProvider(following).notifier)
          .userInteracted();
      later.complete(page(items: [post(keyN), post(keyA, likes: 50)]));
      await pumpEventQueue();
      final merged = feed(container, following).requireValue;
      expect(merged.snapshotPhase, CircleFeedSnapshotPhase.newer);
      expect(merged.items.map((p) => p.key), [keyA, keyB]);
      expect(merged.items.first.likes, 50);
      expect(merged.actionsLocked(keyA), isFalse);
      expect(merged.actionsLocked(keyB), isTrue, reason: '新的一頁裡沒有它');
    });

    test('最多記 4 個清單：為你推薦與追蹤中一定留著，話題只留最近看的兩個（PR-10c 預審）', () async {
      const lists = <CircleFeedQuery>[
        kCircleHomeFeedQuery,
        following,
        (tab: CircleFeedTab.forYou, topic: 'D01'),
        (tab: CircleFeedTab.forYou, topic: 'D02'),
        (tab: CircleFeedTab.forYou, topic: 'D03'),
        (tab: CircleFeedTab.forYou, topic: 'D04'),
      ];
      final server = _QueuedServer();
      for (final query in lists) {
        server.reply(query, page(items: [post(keyA)]));
      }
      final container = await start(server);
      for (final query in lists) {
        await visitAndLeave(container, query);
      }
      // 為你推薦與追蹤中最早看、最久沒用，照樣留著；拿掉的是最久沒看的兩個話題。
      for (final query in lists.sublist(2, 4)) {
        expectNothingToDraw(container, query, reason: '最久沒看的話題 $query');
      }
      for (final query in [...lists.take(2), ...lists.skip(4)]) {
        visit(container, query);
        expect(feed(container, query).requireValue.snapshotFromMemory, isTrue,
            reason: '$query');
      }
    });

    // ── #242 主審第 1 輪「開開關之前要修」第 1–3 項（Bruce 2026-12-21 選定）──────────────────────
    test(
        '翻到的一頁說開關關了（features.feedCache 不是 true）：記憶體整份清掉，同第一頁（#242 主審第 1 輪開開關之前第 1 項）',
        () async {
      final server = _QueuedServer()
        ..reply(topic, page(items: [post(keyN)]))
        ..reply(following, page(items: [post(keyA)], nextCursor: 'cursor-1'))
        ..reply(
          following,
          page(items: [post(keyB)], features: {...cacheOn, 'feedCache': false}),
        );
      final container = await start(server);
      await visitAndLeave(container, topic);
      final watching = visit(container, following);
      await container.read(practiceCircleFeedProvider(following).future);
      await container
          .read(practiceCircleFeedProvider(following).notifier)
          .loadMore();
      expect(server.calls.last['cursor'], 'cursor-1', reason: '真的翻了頁');
      expect(
        feed(container, following).requireValue.items.map((p) => p.key),
        [keyA, keyB],
        reason: '畫面照常接上（同 main）',
      );
      await leave(container, watching, following);

      expectNothingToDraw(container, following, reason: '翻到的一頁說開關關了');
      expectNothingToDraw(container, topic, reason: '別的清單也整份清掉');
    });

    test('翻到的一頁開關照樣開著：記憶體不動（翻到的不記，回來畫的還是第一頁）', () async {
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)], nextCursor: 'cursor-1'))
        ..reply(following, page(items: [post(keyB)]));
      final container = await start(server);
      final watching = visit(container, following);
      await container.read(practiceCircleFeedProvider(following).future);
      await container
          .read(practiceCircleFeedProvider(following).notifier)
          .loadMore();
      expect(server.calls.last['cursor'], 'cursor-1', reason: '真的翻了頁');
      await leave(container, watching, following);

      visit(container, following);
      final shown = feed(container, following).requireValue;
      expect(shown.snapshotFromMemory, isTrue);
      expect(shown.items.map((p) => p.key), [keyA]);
      expect(shown.nextCursor, 'cursor-1');
    });

    test('翻頁還沒回來就下拉重整：重整讀到的照記；翻到的那一頁晚回來說開關關了，照樣整份清掉（那一頁不接上去，同 main）', () async {
      final paging = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)], nextCursor: 'cursor-1'))
        ..reply(following, paging.future)
        ..reply(following, page(items: [post(keyN)]));
      final container = await start(server);
      final watching = visit(container, following);
      await container.read(practiceCircleFeedProvider(following).future);
      final notifier =
          container.read(practiceCircleFeedProvider(following).notifier);
      final more = notifier.loadMore();
      await notifier.refresh();
      expect(feed(container, following).requireValue.items.single.key, keyN);

      paging.complete(
        page(items: [post(keyB)], features: {...cacheOn, 'feedCache': false}),
      );
      await more;
      expect(feed(container, following).requireValue.items.single.key, keyN,
          reason: '晚回來的那一頁不接到重整之後的第一頁後面（同 main）');
      await leave(container, watching, following);

      expectNothingToDraw(container, following, reason: '重整讀到、記下的也清掉');
    });

    test(
        '畫著記憶體那一份時換成 B、B 的第一頁失敗、點重試又失敗：照樣是錯誤與重試，不把 A 的那一份寫回「更新失敗」（#242 主審第 1 輪開開關之前第 3 項）',
        () async {
      final owner = StreamController<String?>()..add('user-1');
      addTearDown(owner.close);
      const failure = PracticeInvokeResponse(status: 500, data: {});
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)]))
        ..reply(following, Completer<PracticeInvokeResponse>().future)
        ..reply(following, failure)
        ..reply(following, failure);
      final container = await start(server, owner: owner.stream);
      await visitAndLeave(container, following);
      visit(container, following);
      expect(
          feed(container, following).requireValue.snapshotFromMemory, isTrue);

      owner.add('user-2');
      await pumpEventQueue();
      final failed = feed(container, following);
      expect(failed.hasError, isTrue, reason: 'B 的第一頁讀不到');
      expect(failed.valueOrNull?.owner, 'user-1',
          reason: 'Riverpod 的錯誤狀態留著 A 的記憶體那一份');
      expect(failed.valueOrNull?.showingSnapshot, isTrue);

      await container
          .read(practiceCircleFeedProvider(following).notifier)
          .refresh();
      final retried = feed(container, following);
      expect(retried.hasError, isTrue, reason: '重試又失敗：照樣出錯誤提示與重試');
      expect(retried.isLoading, isFalse);
      expect(server.calls, hasLength(4), reason: 'B 的第一頁讀了兩次');
    });

    test(
        '同一個帳號很快地登出又登入、新登入的第一頁失敗，點重試又失敗：照樣是錯誤與重試（錯誤狀態留著的上一份不拿來留著重讀；沒有資料關卡的環境，#242 主審第 1 輪開開關之前第 3 項）',
        () async {
      final owner = StreamController<String?>()..add('user-1');
      addTearDown(owner.close);
      const failure = PracticeInvokeResponse(status: 500, data: {});
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)]))
        ..reply(following, Completer<PracticeInvokeResponse>().future)
        ..reply(following, failure)
        ..reply(following, failure);
      final container = await start(server, owner: owner.stream);
      await visitAndLeave(container, following);
      visit(container, following);

      owner
        ..add(null)
        ..add('user-1');
      await pumpEventQueue();
      final failed = feed(container, following);
      expect(failed.hasError, isTrue, reason: '新登入的第一頁讀不到');
      expect(failed.valueOrNull?.owner, 'user-1', reason: '帳號字串一樣');
      expect(failed.valueOrNull?.snapshotFromMemory, isTrue,
          reason: '錯誤狀態留著登入之前畫的那一份');

      await container
          .read(practiceCircleFeedProvider(following).notifier)
          .refresh();
      final retried = feed(container, following);
      expect(retried.hasError, isTrue, reason: '重試又失敗：照樣出錯誤提示與重試');
      expect(retried.isLoading, isFalse);
      expect(server.calls, hasLength(4));
    });

    test(
        '畫著記憶體那一份時清過練習室資料：新的一頁回來整頁換，不併進過期的那一份、不出「有新動態」（#242 主審第 1 輪開開關之前第 2 項）',
        () async {
      var epoch = 0;
      final again = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA), post(keyB)]))
        ..reply(following, again.future);
      final container = await start(server, overrides: [
        practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
      ]);
      await visitAndLeave(container, following);
      visit(container, following);
      expect(
          feed(container, following).requireValue.snapshotFromMemory, isTrue);
      container
          .read(practiceCircleFeedProvider(following).notifier)
          .userInteracted();

      epoch++;
      again.complete(page(items: [post(keyN), post(keyA, likes: 50)]));
      await pumpEventQueue();
      final shown = feed(container, following).requireValue;
      expect(shown.snapshotPhase, isNull, reason: '整頁換成新的一頁');
      expect(shown.items.map((p) => p.key), [keyN, keyA]);
      expect(shown.newer, isNull);
      expect(shown.actionsLocked(keyN), isFalse);
    });

    test('首頁畫著手機快照時清過練習室資料：新的一頁回來同樣整頁換（畫的時候記下關卡與資料，#242 主審第 1 輪開開關之前第 2 項）',
        () async {
      var epoch = 0;
      final disk = InMemoryPracticeCircleFeedSnapshotStore()
        ..encoded = encodePracticeCircleFeedSnapshot(PracticeCircleFeedSnapshot(
          owner: 'user-1',
          savedAt: DateTime.now(),
          items: [
            CirclePost.fromJson(post(keyA))!,
            CirclePost.fromJson(post(keyB))!,
          ],
          nextCursor: null,
          features: CircleFeatures.fromJson(cacheOn),
        ));
      final again = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()..reply(_forYou, again.future);
      final container = await start(server, snapshots: disk, overrides: [
        practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
      ]);
      visit(container, _forYou);
      final drawn = feed(container, _forYou).requireValue;
      expect(drawn.snapshotPhase, CircleFeedSnapshotPhase.updating);
      expect(drawn.snapshotFromMemory, isFalse, reason: '畫的是手機快照');
      container
          .read(practiceCircleFeedProvider(_forYou).notifier)
          .userInteracted();

      epoch++;
      again.complete(page(items: [post(keyN), post(keyA, likes: 50)]));
      await pumpEventQueue();
      final shown = feed(container, _forYou).requireValue;
      expect(shown.snapshotPhase, isNull, reason: '整頁換成新的一頁');
      expect(shown.items.map((p) => p.key), [keyN, keyA]);
    });

    test('「有新動態」的時候清過練習室資料：點了不換、底部不用舊的游標翻頁；下拉重整走一般的重讀（#242 主審第 1 輪開開關之前第 2 項）',
        () async {
      var epoch = 0;
      final server = _QueuedServer()
        ..reply(following,
            page(items: [post(keyA), post(keyB)], nextCursor: 'cursor-1'))
        ..reply(following,
            page(items: [post(keyN), post(keyA)], nextCursor: 'cursor-2'))
        ..reply(following, page(items: [post(keyB)]));
      final container = await start(server, overrides: [
        practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
      ]);
      await visitAndLeave(container, following);
      visit(container, following);
      final notifier =
          container.read(practiceCircleFeedProvider(following).notifier);
      notifier.userInteracted();
      await pumpEventQueue();
      expect(feed(container, following).requireValue.snapshotPhase,
          CircleFeedSnapshotPhase.newer);
      expect(server.calls, hasLength(2));

      epoch++;
      expect(notifier.showNewer(), isFalse, reason: '過期的那一份不換成新的一頁');
      expect(feed(container, following).requireValue.snapshotPhase,
          CircleFeedSnapshotPhase.newer);
      await notifier.loadMore();
      expect(server.calls, hasLength(2), reason: '過期的那一份不往下翻（不送舊的游標）');

      final refreshing = notifier.refresh();
      expect(feed(container, following).isLoading, isTrue, reason: '一般的重讀');
      await refreshing;
      final fresh = feed(container, following).requireValue;
      expect(fresh.items.single.key, keyB);
      expect(fresh.snapshotPhase, isNull);
      expect(server.calls, hasLength(3));
      expect(server.calls.last.containsKey('cursor'), isFalse);
    });

    test(
        '記憶體那一份更新失敗之後清過練習室資料：點重試走一般的重讀，不把過期的那一份留著寫回「更新中」（#242 主審第 1 輪開開關之前第 2 項）',
        () async {
      var epoch = 0;
      final retry = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)]))
        ..reply(following, const PracticeInvokeResponse(status: 500, data: {}))
        ..reply(following, retry.future);
      final container = await start(server, overrides: [
        practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
      ]);
      await visitAndLeave(container, following);
      visit(container, following);
      await pumpEventQueue();
      expect(feed(container, following).requireValue.snapshotPhase,
          CircleFeedSnapshotPhase.failed);

      epoch++;
      final refreshing = container
          .read(practiceCircleFeedProvider(following).notifier)
          .refresh();
      expect(feed(container, following).isLoading, isTrue,
          reason: '一般的重讀：載入中，不是留著過期的那一份「更新中」');
      retry.complete(page(items: [post(keyN)]));
      await refreshing;
      final fresh = feed(container, following).requireValue;
      expect(fresh.items.single.key, keyN);
      expect(fresh.snapshotPhase, isNull);
    });

    // ── #255 主審第 1 輪「開開關之前要修」兩項（Bruce 2026-12-22 選定一張 PR 修好）──────────────────────────
    for (final (label, closed) in <(String, PracticeInvokeResponse)>[
      ('400 invalid_mode', invalidMode),
      (
        'features.circle 不是 true',
        page(items: [post(keyB)], features: {...cacheOn, 'circle': false}),
      ),
    ]) {
      test(
          '翻頁還沒回來就下拉重整、重整讀到的記下了；翻到的那一頁晚回來說生活圈不可用（$label）：記憶體照樣整份清掉，畫面不退回舊畫面（#255 主審第 1 輪開開關之前第 1 項）',
          () async {
        final paging = Completer<PracticeInvokeResponse>();
        final server = _QueuedServer()
          ..reply(topic, page(items: [post(keyN)]))
          ..reply(following, page(items: [post(keyA)], nextCursor: 'cursor-1'))
          ..reply(following, paging.future)
          ..reply(following, page(items: [post(keyN)]));
        final container = await start(server);
        await visitAndLeave(container, topic);
        final watching = visit(container, following);
        await container.read(practiceCircleFeedProvider(following).future);
        final notifier =
            container.read(practiceCircleFeedProvider(following).notifier);
        final more = notifier.loadMore();
        await notifier.refresh();
        expect(feed(container, following).requireValue.items.single.key, keyN);
        expect(server.calls[2]['cursor'], 'cursor-1', reason: '真的翻了頁');

        paging.complete(closed);
        await more;
        final shown = feed(container, following).requireValue;
        expect(shown.unavailable, isFalse, reason: '晚回來的那一頁不蓋掉重整的結果（同 main）');
        expect(shown.items.single.key, keyN);
        expect(
          container
              .read(practiceCircleAvailabilityMemoProvider)
              .recentlyUnavailable(DateTime.now()),
          isFalse,
          reason: '不記「生活圈不可用」（同 main）',
        );
        await leave(container, watching, following);

        expectNothingToDraw(container, following, reason: '重整讀到、記下的也清掉');
        expectNothingToDraw(container, topic, reason: '別的清單也整份清掉');
      });
    }

    test(
        '畫著記憶體那一份、正式開啟還在路上時清過練習室資料，接著讀取失敗：改成一般的讀取錯誤（錯誤提示與重試），不寫成「更新失敗」（#255 主審第 1 輪開開關之前第 2 項）',
        () async {
      var epoch = 0;
      final opening = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)]))
        ..reply(following, opening.future)
        ..reply(following, page(items: [post(keyN)]));
      final container = await start(server, overrides: [
        practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
      ]);
      await visitAndLeave(container, following);
      visit(container, following);
      expect(feed(container, following).requireValue.snapshotPhase,
          CircleFeedSnapshotPhase.updating);

      epoch++;
      opening.complete(const PracticeInvokeResponse(status: 500, data: {}));
      await pumpEventQueue();
      final failed = feed(container, following);
      expect(failed.hasError, isTrue, reason: '一般的讀取錯誤：畫面出錯誤提示與重試');
      expect(failed.isLoading, isFalse);

      final notifier =
          container.read(practiceCircleFeedProvider(following).notifier);
      final retrying = notifier.refresh();
      expect(feed(container, following).isLoading, isTrue, reason: '點重試走一般的重讀');
      await retrying;
      final fresh = feed(container, following).requireValue;
      expect(fresh.items.single.key, keyN);
      expect(fresh.snapshotPhase, isNull);
      expect(server.calls, hasLength(3));
    });

    test('首頁畫著手機快照、正式開啟還在路上時清過練習室資料，接著讀取失敗：同樣改成一般的讀取錯誤（#255 主審第 1 輪開開關之前第 2 項）',
        () async {
      var epoch = 0;
      final disk = InMemoryPracticeCircleFeedSnapshotStore()
        ..encoded = encodePracticeCircleFeedSnapshot(PracticeCircleFeedSnapshot(
          owner: 'user-1',
          savedAt: DateTime.now(),
          items: [CirclePost.fromJson(post(keyA))!],
          nextCursor: null,
          features: CircleFeatures.fromJson(cacheOn),
        ));
      final opening = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()..reply(_forYou, opening.future);
      final container = await start(server, snapshots: disk, overrides: [
        practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
      ]);
      visit(container, _forYou);
      final drawn = feed(container, _forYou).requireValue;
      expect(drawn.snapshotPhase, CircleFeedSnapshotPhase.updating);
      expect(drawn.snapshotFromMemory, isFalse, reason: '畫的是手機快照');

      epoch++;
      opening.complete(const PracticeInvokeResponse(status: 500, data: {}));
      await pumpEventQueue();
      final failed = feed(container, _forYou);
      expect(failed.hasError, isTrue);
      expect(failed.isLoading, isFalse);
    });

    test(
        '過期、改成一般的讀取錯誤之後，Riverpod 還留著過期的那一份：翻頁、「有新動態」、自動補查都不用它、不多送請求；點重試照樣走一般的重讀（#257 主審第 1 輪建議第 2 項）',
        () async {
      var epoch = 0;
      final opening = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)], nextCursor: 'cursor-1'))
        ..reply(following, opening.future)
        ..reply(following, page(items: [post(keyN)]));
      final container = await start(server, overrides: [
        practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
      ]);
      await visitAndLeave(container, following);
      visit(container, following);
      final drawn = feed(container, following).requireValue;
      expect(drawn.snapshotPhase, CircleFeedSnapshotPhase.updating);
      expect(drawn.nextCursor, 'cursor-1', reason: '記憶體那一份帶著翻頁的游標');

      epoch++;
      opening.complete(const PracticeInvokeResponse(status: 500, data: {}));
      await pumpEventQueue();
      final failed = feed(container, following);
      expect(failed.hasError, isTrue);
      expect(failed.isLoading, isFalse);
      // Riverpod 寫錯誤狀態時留著上一份，就是過期的那一份（畫面不畫它）。
      final kept = failed.valueOrNull;
      expect(kept, isNotNull);
      expect(kept!.cacheExpired, isTrue);
      expect(kept.items.single.key, keyA);
      expect(kept.nextCursor, 'cursor-1');

      final notifier =
          container.read(practiceCircleFeedProvider(following).notifier);
      await notifier.loadMore();
      await notifier.loadMore(manual: true);
      expect(notifier.showNewer(), isFalse);
      await notifier.autoRefresh(owner: 'user-1');
      await pumpEventQueue();
      expect(server.calls, hasLength(2), reason: '翻頁、「有新動態」、自動補查都沒有送請求');
      expect(feed(container, following), same(failed), reason: '還是同一個一般的讀取錯誤');

      final retrying = notifier.refresh();
      expect(feed(container, following).isLoading, isTrue, reason: '點重試走一般的重讀');
      await retrying;
      final fresh = feed(container, following).requireValue;
      expect(fresh.items.single.key, keyN);
      expect(fresh.snapshotPhase, isNull);
      expect(server.calls, hasLength(3));
      expect(server.calls.last['cursor'], isNull, reason: '重讀第一頁，不帶舊的游標');
    });

    test(
        '記憶體那一份更新失敗、點重試還沒回來又下拉，這時清過練習室資料、重試又失敗：改成一般的讀取錯誤，不寫回「更新失敗」（#255 主審第 1 輪開開關之前第 2 項）',
        () async {
      var epoch = 0;
      final retry = Completer<PracticeInvokeResponse>();
      final server = _QueuedServer()
        ..reply(following, page(items: [post(keyA)]))
        ..reply(following, const PracticeInvokeResponse(status: 500, data: {}))
        ..reply(following, retry.future)
        ..reply(following, page(items: [post(keyN)]));
      final container = await start(server, overrides: [
        practiceLocalDataEpochProvider.overrideWithValue(() => epoch),
      ]);
      await visitAndLeave(container, following);
      visit(container, following);
      await pumpEventQueue();
      expect(feed(container, following).requireValue.snapshotPhase,
          CircleFeedSnapshotPhase.failed);

      final notifier =
          container.read(practiceCircleFeedProvider(following).notifier);
      final retrying = notifier.refresh();
      expect(feed(container, following).requireValue.snapshotPhase,
          CircleFeedSnapshotPhase.updating,
          reason: '重試的期間那一份照樣畫著（更新中）');
      final pulled = notifier.refresh();
      epoch++;
      retry.complete(const PracticeInvokeResponse(status: 500, data: {}));
      await retrying;
      await pulled;
      final failed = feed(container, following);
      expect(failed.hasError, isTrue, reason: '一般的讀取錯誤：畫面出錯誤提示與重試');
      expect(failed.isLoading, isFalse);
      expect(server.calls, hasLength(3), reason: '下拉等同一次重試，沒有多送');

      await notifier.refresh();
      final fresh = feed(container, following).requireValue;
      expect(fresh.items.single.key, keyN);
      expect(fresh.snapshotPhase, isNull);
      expect(server.calls, hasLength(4));
    });
  });

  // 先後與失敗的規則在 practice_circle_backup_read_test.dart；這裡測接到動態頁之後：畫什麼、記什麼、哪些情況不送。
  group('第一頁太慢或失敗：備援讀取（2026-12-22 實機回報載入很久、連不上）', () {
    const slowAfter = Duration(seconds: 4);
    const keyOpen = 'c:pb_001:2026-11-27:0';
    const keyBackup = 'c:pb_002:2026-11-27:0';

    Map<String, Object?> page(
      List<String> keys, {
      bool feedCache = false,
      String? nextCursor,
      int? refreshAfterMs,
      int? unread,
    }) =>
        {
          ..._page(
            items: [for (final key in keys) _post(key: key)],
            nextCursor: nextCursor,
            features: {
              'circle': true,
              'replies': true,
              'reports': true,
              'dmQuote': false,
              'feedCache': feedCache,
            },
          ),
          'readVersion': 2,
          if (refreshAfterMs != null) 'refreshAfterMs': refreshAfterMs,
          if (unread != null) 'activity': {'unread': unread},
        };

    AsyncValue<CircleFeedState> feed(
      ProviderContainer container, [
      CircleFeedQuery query = _forYou,
    ]) =>
        container.read(practiceCircleFeedProvider(query));

    List<String> keysOf(ProviderContainer container) =>
        feed(container).requireValue.items.map((post) => post.key).toList();

    /// 打開動態，正式開啟送出了就回來。
    Future<ProviderContainer> open(
      WidgetTester tester,
      _FakeInvoker server, {
      CircleFeedQuery query = _forYou,
      Stream<String?>? owner,
      PracticeCircleFeedSnapshotStore? snapshots,
    }) async {
      final container = _container(server, owner: owner, snapshots: snapshots);
      container.listen(practiceCircleFeedProvider(query), (_, __) {});
      await tester.pump();
      return container;
    }

    /// 還卡著的正式開啟等到逾時（不留下計時器）。
    Future<void> timeOut(WidgetTester tester) =>
        tester.pump(kPracticeCircleFeedRequestTimeout);

    testWidgets('4 秒沒回：同一個清單純讀一次、畫它讀到的；正式開啟只送一次，晚回來也不蓋掉', (tester) async {
      const topic = (tab: CircleFeedTab.forYou, topic: 'D01');
      final formal = Completer<PracticeInvokeResponse>();
      final server = _FakeInvoker(
        (_) => formal.future,
        backup: (_) => _ok(page([keyBackup])),
      );
      final container = await open(tester, server, query: topic);
      await tester.pump(slowAfter - const Duration(milliseconds: 1));
      expect(server.backupCalls, isEmpty);
      expect(feed(container, topic).isLoading, isTrue);

      await tester.pump(const Duration(milliseconds: 1));
      expect(server.backupCalls, [
        {
          'mode': 'practice_circle_feed_read',
          'readVersion': 2,
          'tab': 'for_you',
          'topic': 'D01',
        },
      ]);
      final state = feed(container, topic).requireValue;
      expect(state.items.single.key, keyBackup);
      expect(state.owner, 'user-1');

      formal.complete(_ok(page([keyOpen])));
      await tester.pump();
      expect(feed(container, topic).requireValue.items.single.key, keyBackup);
      expect(server.calls, hasLength(1));
    });

    testWidgets('正式開啟連不上、5xx、那一區沒有答覆：備援讀到就直接畫，不出錯誤', (tester) async {
      for (final MapEntry(key: name, value: fail)
          in <String, PracticeInvokeResponse Function()>{
        '連不上': () => throw StateError('offline'),
        '讀資料庫失敗': () => const PracticeInvokeResponse(
              status: 500,
              data: {'error': 'practice_circle_failed'},
            ),
        '平台 503': () => const PracticeInvokeResponse(status: 503, data: ''),
      }.entries) {
        final server = _FakeInvoker(
          (_) => fail(),
          backup: (_) => _ok(page([keyBackup])),
        );
        final container = _container(server);
        final errors = <Object>[];
        container.listen(practiceCircleFeedProvider(_forYou), (_, next) {
          if (next.hasError) errors.add(next.error!);
        });
        await tester.pump();
        await tester.pump(Duration.zero);
        expect(keysOf(container), [keyBackup], reason: name);
        expect(errors, isEmpty, reason: name);
        expect(server.calls, hasLength(1), reason: name);
      }
    });

    testWidgets('server 已經明確回答（權杖無效、沒有權限）、生活圈不可用：不送備援', (tester) async {
      for (final response in const [
        PracticeInvokeResponse(status: 401, data: {'message': 'Invalid JWT'}),
        PracticeInvokeResponse(
          status: 403,
          data: {'error': 'AGE_GATE_REQUIRED'},
        ),
      ]) {
        final server = _FakeInvoker(
          (_) => response,
          backup: (_) => _ok(page([keyBackup])),
        );
        final container = await open(tester, server);
        expect(feed(container).hasError, isTrue, reason: '${response.status}');
        await timeOut(tester);
        expect(server.backupCalls, isEmpty, reason: '${response.status}');
      }

      final off = _FakeInvoker(
        (_) => const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_mode'},
        ),
        backup: (_) => _ok(page([keyBackup])),
      );
      final container = await open(tester, off);
      expect(feed(container).requireValue.unavailable, isTrue);
      await timeOut(tester);
      expect(off.backupCalls, isEmpty);
    });

    testWidgets('備援也讀不到：出錯誤；按重試重新送一次正式開啟，太慢時一樣有備援', (tester) async {
      final retry = Completer<PracticeInvokeResponse>();
      var backups = 0;
      late final _FakeInvoker server;
      server = _FakeInvoker(
        (_) => server.calls.length == 1
            ? throw StateError('offline')
            : retry.future,
        backup: (_) => ++backups == 1
            ? throw StateError('offline')
            : _ok(page([keyBackup])),
      );
      final container = await open(tester, server);
      await tester.pump(Duration.zero);
      expect(feed(container).hasError, isTrue);
      expect(feed(container).isLoading, isFalse);

      unawaited(
        container.read(practiceCircleFeedProvider(_forYou).notifier).refresh(),
      );
      await tester.pump();
      expect(server.calls, hasLength(2));
      expect(feed(container).isLoading, isTrue);
      await tester.pump(slowAfter);
      expect(keysOf(container), [keyBackup]);
      expect(server.backupCalls, hasLength(2));
      retry.complete(_ok(page([keyOpen])));
      await tester.pump();
      expect(keysOf(container), [keyBackup]);
    });

    testWidgets('等的期間換了帳號：不替上一個帳號送；新帳號自己的太慢才送', (tester) async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final server = _FakeInvoker(
        (_) => Completer<PracticeInvokeResponse>().future,
        backup: (_) => _ok(page([keyBackup])),
      );
      final container = _container(server, owner: owner.stream);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      owner.add('user-a');
      await tester.pump(Duration.zero);
      expect(server.calls, hasLength(1));

      await tester.pump(const Duration(seconds: 3));
      owner.add('user-b');
      // Riverpod 用零秒的計時器排重建：要推進計時器，不能只清微任務。
      await tester.pump(Duration.zero);
      expect(server.calls, hasLength(2));
      await tester.pump(const Duration(seconds: 3));
      expect(server.backupCalls, isEmpty, reason: 'A 的 4 秒過了也不送');

      await tester.pump(const Duration(seconds: 1));
      expect(server.backupCalls, hasLength(1));
      expect(feed(container).requireValue.owner, 'user-b');
      expect(keysOf(container), [keyBackup]);
      await timeOut(tester);
      expect(server.backupCalls, hasLength(1));
      expect(feed(container).requireValue.owner, 'user-b');
    });

    testWidgets('等的期間離開畫面：不送', (tester) async {
      final server = _FakeInvoker(
        (_) => Completer<PracticeInvokeResponse>().future,
        backup: (_) => _ok(page([keyBackup])),
      );
      final container = _container(server);
      final watching =
          container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      await tester.pump();
      expect(server.calls, hasLength(1));
      watching.close();
      await timeOut(tester);
      expect(server.backupCalls, isEmpty);
    });

    testWidgets('備援是空的一頁：不用它，照樣等正式開啟、收下它的補查等待；它失敗或一直沒回就是錯誤，不拿空清單蓋掉',
        (tester) async {
      final formal = Completer<PracticeInvokeResponse>();
      final answered = _FakeInvoker(
        (_) => formal.future,
        backup: (_) => _ok(page([])),
      );
      final first = await open(tester, answered);
      await tester.pump(slowAfter);
      expect(answered.backupCalls, hasLength(1));
      expect(feed(first).isLoading, isTrue, reason: '還不能說沒有動態');
      formal.complete(_ok(page([], refreshAfterMs: 7000)));
      await tester.pump();
      expect(feed(first).requireValue.refreshAfterMs, 7000);

      final stuck = _FakeInvoker(
        (_) => Completer<PracticeInvokeResponse>().future,
        backup: (_) => _ok(page([], refreshAfterMs: 7000)),
      );
      final second = await open(tester, stuck);
      await timeOut(tester);
      expect(feed(second).hasError, isTrue);

      final failed = _FakeInvoker(
        (_) => throw StateError('offline'),
        backup: (_) => _ok(page([])),
      );
      final third = await open(tester, failed);
      await tester.pump(Duration.zero);
      expect(failed.backupCalls, hasLength(1));
      expect(feed(third).hasError, isTrue);
    });

    testWidgets('備援那一頁沒有貼文、但有下一頁：算讀到（同正式開啟，畫面接著往下翻）', (tester) async {
      final server = _FakeInvoker(
        (_) => Completer<PracticeInvokeResponse>().future,
        backup: (_) => _ok(page([], nextCursor: 'c1')),
      );
      final container = await open(tester, server);
      await tester.pump(slowAfter);
      final state = feed(container).requireValue;
      expect(state.items, isEmpty);
      expect(state.nextCursor, 'c1');
      await timeOut(tester);
    });

    testWidgets('備援讀到的一頁照樣存手機快照與記憶體；備援說不支援就兩份都清掉（同自動補查）', (tester) async {
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      final saves = _FakeInvoker(
        (_) => Completer<PracticeInvokeResponse>().future,
        backup: (_) => _ok(page([keyBackup], feedCache: true)),
      );
      final saved = await open(tester, saves, snapshots: store);
      await tester.pump(slowAfter);
      await tester.pump();
      expect(
        decodePracticeCircleFeedSnapshot(store.encoded)!.items.single.key,
        keyBackup,
      );
      expect(
        saved
            .read(practiceCircleFeedMemoryProvider)
            .read(_forYou, owner: 'user-1', now: DateTime.now())!
            .items
            .single
            .key,
        keyBackup,
      );
      await timeOut(tester);

      final unsupported = _FakeInvoker(
        (_) => Completer<PracticeInvokeResponse>().future,
        backup: (_) => const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_mode'},
        ),
      );
      final cleared = await open(tester, unsupported, snapshots: store);
      await tester.pump(slowAfter);
      await tester.pump();
      expect(store.encoded, isNull);
      expect(feed(cleared).isLoading, isTrue,
          reason: '不支援不代表生活圈關了：照樣等正式開啟');
      expect(feed(cleared).hasValue, isFalse);
      await timeOut(tester);
    });

    /// 手機上那一份首頁有哪幾則；沒有就是空的。
    List<String> savedKeys(InMemoryPracticeCircleFeedSnapshotStore store) => [
          ...?decodePracticeCircleFeedSnapshot(store.encoded)
              ?.items
              .map((post) => post.key),
        ];

    /// 記憶體裡 [query] 的第一頁有哪幾則；沒有就是空的。
    List<String> rememberedKeys(
      ProviderContainer container, [
      CircleFeedQuery query = _forYou,
    ]) =>
        [
          ...?container
              .read(practiceCircleFeedMemoryProvider)
              .read(query, owner: 'user-1', now: DateTime.now())
              ?.items
              .map((post) => post.key),
        ];

    /// 兩份都清掉了，手機上也不留待清除標記。
    void expectCachesCleared(
      ProviderContainer container,
      InMemoryPracticeCircleFeedSnapshotStore store, {
      required String reason,
    }) {
      expect(store.encoded, isNull, reason: reason);
      expect(store.pendingClear, isNull, reason: reason);
      expect(store.clearPending, isFalse, reason: reason);
      expect(rememberedKeys(container), isEmpty, reason: reason);
    }

    testWidgets(
        '備援先讀到、存了之後，正式開啟才回來說快取沒開或生活圈不可用：兩份都清掉，畫面不變；離開再進來沒有舊的可畫（#262 主審第 1 輪開開關之前第 1 項）',
        (tester) async {
      for (final MapEntry(key: name, value: answer)
          in <String, PracticeInvokeResponse>{
        '快取沒開': _ok(page([keyOpen])),
        '舊版回應，沒有這個開關': _ok(_page(items: [_post(key: keyOpen)])),
        '生活圈不可用': const PracticeInvokeResponse(
          status: 400,
          data: {'error': 'invalid_mode'},
        ),
        '生活圈關了': _ok(_page(
          items: [_post(key: keyOpen)],
          features: const {'circle': false, 'feedCache': true},
        )),
      }.entries) {
        final store = InMemoryPracticeCircleFeedSnapshotStore();
        final formal = Completer<PracticeInvokeResponse>();
        late final _FakeInvoker server;
        server = _FakeInvoker(
          (_) => server.calls.length == 1
              ? formal.future
              : Completer<PracticeInvokeResponse>().future,
          backup: (_) => _ok(page([keyBackup], feedCache: true)),
        );
        final container = _container(server, snapshots: store);
        container.listen(practiceCollectionOwnerProvider, (_, __) {});
        final watching =
            container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
        await tester.pump();
        await tester.pump(slowAfter);
        await tester.pump();
        expect(savedKeys(store), [keyBackup], reason: name);
        expect(rememberedKeys(container), [keyBackup], reason: name);

        formal.complete(answer);
        await tester.pump();
        expectCachesCleared(container, store, reason: name);
        expect(keysOf(container), [keyBackup], reason: name);
        expect(feed(container).requireValue.unavailable, isFalse, reason: name);
        expect(
          container
              .read(practiceCircleAvailabilityMemoProvider)
              .recentlyUnavailable(DateTime.now()),
          isFalse,
          reason: name,
        );
        expect(server.calls, hasLength(1), reason: name);

        watching.close();
        await tester.pump(Duration.zero);
        container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
        await tester.pump();
        expect(server.calls, hasLength(2), reason: name);
        expect(feed(container).isLoading, isTrue, reason: name);
        expect(feed(container).hasValue, isFalse, reason: name);
        await timeOut(tester);
      }
    });

    testWidgets('備援先讀到、存了之後，正式開啟才回來說快取開著，或失敗了：兩份都留著，離開再進來先畫它', (tester) async {
      for (final MapEntry(key: name, value: finish)
          in <String, void Function(Completer<PracticeInvokeResponse>)>{
        '快取開著': (formal) =>
            formal.complete(_ok(page([keyOpen], feedCache: true))),
        '讀資料庫失敗': (formal) => formal.complete(const PracticeInvokeResponse(
              status: 500,
              data: {'error': 'practice_circle_failed'},
            )),
        '連不上': (formal) => formal.completeError(StateError('offline')),
      }.entries) {
        final store = InMemoryPracticeCircleFeedSnapshotStore();
        final formal = Completer<PracticeInvokeResponse>();
        late final _FakeInvoker server;
        server = _FakeInvoker(
          (_) => server.calls.length == 1
              ? formal.future
              : Completer<PracticeInvokeResponse>().future,
          backup: (_) => _ok(page([keyBackup], feedCache: true)),
        );
        final container = _container(server, snapshots: store);
        container.listen(practiceCollectionOwnerProvider, (_, __) {});
        final watching =
            container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
        await tester.pump();
        await tester.pump(slowAfter);
        await tester.pump();

        finish(formal);
        await tester.pump();
        expect(savedKeys(store), [keyBackup], reason: name);
        expect(rememberedKeys(container), [keyBackup], reason: name);

        watching.close();
        await tester.pump(Duration.zero);
        container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
        await tester.pump();
        expect(keysOf(container), [keyBackup], reason: name);
        expect(feed(container).requireValue.snapshotPhase,
            CircleFeedSnapshotPhase.updating,
            reason: name);
        await timeOut(tester);
      }
    });

    testWidgets(
        '備援是空的一頁、說快取沒開：兩份都清掉，照樣等正式開啟；說開著就不動（#262 主審第 1 輪開開關之前第 2 項）',
        (tester) async {
      for (final (backupOn, formalOn, kept, saved) in [
        // 備援說的，正式開啟說的，備援回來之後還在的，正式開啟回來之後存的
        (false, false, <String>[], <String>[]),
        (true, true, [keyOpen], ['c:pb_003:2026-11-27:0']),
        // 等的期間說過關了：路上這一頁照畫，這次不存。
        (false, true, <String>[], <String>[]),
      ]) {
        final name = '備援：$backupOn，正式開啟：$formalOn';
        final store = InMemoryPracticeCircleFeedSnapshotStore();
        final formal = Completer<PracticeInvokeResponse>();
        late final _FakeInvoker server;
        server = _FakeInvoker(
          (_) => server.calls.length == 1
              ? _ok(page([keyOpen], feedCache: true))
              : formal.future,
          backup: (_) => _ok(page([], feedCache: backupOn)),
        );
        final container = await open(tester, server, snapshots: store);
        await tester.pump();
        expect(savedKeys(store), [keyOpen], reason: name);
        expect(rememberedKeys(container), [keyOpen], reason: name);

        unawaited(
          container
              .read(practiceCircleFeedProvider(_forYou).notifier)
              .refresh(),
        );
        await tester.pump(slowAfter);
        await tester.pump();
        expect(server.backupCalls, hasLength(1), reason: name);
        expect(feed(container).isLoading, isTrue, reason: name);
        expect(savedKeys(store), kept, reason: name);
        expect(rememberedKeys(container), kept, reason: name);

        formal.complete(
          _ok(page(['c:pb_003:2026-11-27:0'], feedCache: formalOn)),
        );
        await tester.pump();
        await tester.pump();
        expect(keysOf(container), ['c:pb_003:2026-11-27:0'], reason: name);
        expect(savedKeys(store), saved, reason: name);
        expect(rememberedKeys(container), saved, reason: name);
      }
    });

    testWidgets('追蹤中與話題：正式開啟晚回說快取沒開，記憶體裡每個清單都清掉；手機上的首頁照舊只看首頁的回答',
        (tester) async {
      for (final CircleFeedQuery query in const [
        (tab: CircleFeedTab.following, topic: null),
        (tab: CircleFeedTab.forYou, topic: 'D01'),
      ]) {
        final store = InMemoryPracticeCircleFeedSnapshotStore();
        final formal = Completer<PracticeInvokeResponse>();
        late final _FakeInvoker server;
        server = _FakeInvoker(
          (_) => server.calls.length == 1
              ? _ok(page([keyOpen], feedCache: true))
              : formal.future,
          backup: (_) => _ok(page([keyBackup], feedCache: true)),
        );
        final container = await open(tester, server, snapshots: store);
        container.listen(practiceCircleFeedProvider(query), (_, __) {});
        await tester.pump(slowAfter);
        await tester.pump();
        expect(rememberedKeys(container), [keyOpen], reason: '$query');
        expect(rememberedKeys(container, query), [keyBackup],
            reason: '$query');

        formal.complete(_ok(page([keyOpen])));
        await tester.pump();
        expect(rememberedKeys(container), isEmpty, reason: '$query');
        expect(rememberedKeys(container, query), isEmpty, reason: '$query');
        expect(savedKeys(store), [keyOpen], reason: '$query');
        expect(feed(container, query).requireValue.items.single.key, keyBackup,
            reason: '$query');
      }
    });

    testWidgets('等滿 16 秒、又重整、離開畫面之後，正式開啟才回來說快取沒開：照樣清掉，畫面不變、不多送請求',
        (tester) async {
      // 等滿 16 秒：之前存的那一份還在，晚回來的說關了。
      final timedOut = InMemoryPracticeCircleFeedSnapshotStore();
      final afterTimeout = Completer<PracticeInvokeResponse>();
      late final _FakeInvoker first;
      first = _FakeInvoker(
        (_) => first.calls.length == 1
            ? _ok(page([keyOpen], feedCache: true))
            : afterTimeout.future,
      );
      final failed = await open(tester, first, snapshots: timedOut);
      unawaited(
        failed.read(practiceCircleFeedProvider(_forYou).notifier).refresh(),
      );
      await timeOut(tester);
      expect(feed(failed).hasError, isTrue);
      expect(savedKeys(timedOut), [keyOpen]);
      expect(rememberedKeys(failed), [keyOpen]);
      afterTimeout.complete(_ok(page([keyBackup])));
      await tester.pump();
      expectCachesCleared(failed, timedOut, reason: '等滿 16 秒');
      expect(feed(failed).hasError, isTrue);
      expect(first.calls, hasLength(2));

      // 又重整：重整讀到、存了，更早的那一次才說關了。
      final refreshed = InMemoryPracticeCircleFeedSnapshotStore();
      final beforeRefresh = Completer<PracticeInvokeResponse>();
      late final _FakeInvoker second;
      second = _FakeInvoker(
        (_) => second.calls.length == 1
            ? beforeRefresh.future
            : _ok(page([keyOpen], feedCache: true)),
        backup: (_) => _ok(page([keyBackup], feedCache: true)),
      );
      final again = await open(tester, second, snapshots: refreshed);
      await tester.pump(slowAfter);
      unawaited(
        again.read(practiceCircleFeedProvider(_forYou).notifier).refresh(),
      );
      await tester.pump();
      await tester.pump();
      expect(savedKeys(refreshed), [keyOpen]);
      expect(rememberedKeys(again), [keyOpen]);
      beforeRefresh.complete(_ok(page([keyBackup])));
      await tester.pump();
      expectCachesCleared(again, refreshed, reason: '又重整');
      expect(keysOf(again), [keyOpen]);
      expect(second.calls, hasLength(2));

      // 離開畫面：provider 已經丟掉，不會重建起來再送一次。
      final left = InMemoryPracticeCircleFeedSnapshotStore();
      final afterLeaving = Completer<PracticeInvokeResponse>();
      final third = _FakeInvoker(
        (_) => afterLeaving.future,
        backup: (_) => _ok(page([keyBackup], feedCache: true)),
      );
      final gone = _container(third, snapshots: left);
      final watching =
          gone.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      await tester.pump();
      await tester.pump(slowAfter);
      await tester.pump();
      expect(savedKeys(left), [keyBackup]);
      watching.close();
      await tester.pump(Duration.zero);
      expect(gone.exists(practiceCircleFeedProvider(_forYou)), isFalse);
      afterLeaving.complete(_ok(page([keyOpen])));
      await tester.pump();
      expectCachesCleared(gone, left, reason: '離開畫面');
      expect(gone.exists(practiceCircleFeedProvider(_forYou)), isFalse);
      expect(third.calls, hasLength(1));
    });

    testWidgets('換了帳號之後，上一個帳號的正式開啟才說快取沒開：新帳號的畫面與記憶體不受影響', (tester) async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final formal = Completer<PracticeInvokeResponse>();
      late final _FakeInvoker server;
      server = _FakeInvoker(
        (_) => server.calls.length == 1
            ? formal.future
            : _ok(page([keyOpen], feedCache: true)),
        backup: (_) => _ok(page([keyBackup], feedCache: true)),
      );
      final container = _container(server, owner: owner.stream);
      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      owner.add('user-a');
      await tester.pump(Duration.zero);
      await tester.pump(slowAfter);
      expect(keysOf(container), [keyBackup]);

      owner.add('user-b');
      await tester.pump(Duration.zero);
      await tester.pump();
      expect(keysOf(container), [keyOpen]);

      formal.complete(_ok(page([keyBackup])));
      await tester.pump();
      expect(feed(container).requireValue.owner, 'user-b');
      expect(keysOf(container), [keyOpen]);
      expect(
        container
            .read(practiceCircleFeedMemoryProvider)
            .read(_forYou, owner: 'user-b', now: DateTime.now())!
            .items
            .single
            .key,
        keyOpen,
      );
      expect(server.calls, hasLength(2));
    });

    testWidgets('正式開啟先讀到、存了之後，備援才回來說快取沒開：一樣清掉，畫面不變', (tester) async {
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      final formal = Completer<PracticeInvokeResponse>();
      final backup = Completer<PracticeInvokeResponse>();
      final server =
          _FakeInvoker((_) => formal.future, backup: (_) => backup.future);
      final container = await open(tester, server, snapshots: store);
      await tester.pump(slowAfter);
      expect(server.backupCalls, hasLength(1));
      formal.complete(_ok(page([keyOpen], feedCache: true)));
      await tester.pump();
      await tester.pump();
      expect(savedKeys(store), [keyOpen]);
      expect(rememberedKeys(container), [keyOpen]);

      backup.complete(_ok(page([keyBackup])));
      await tester.pump();
      expectCachesCleared(container, store, reason: '備援晚回');
      expect(keysOf(container), [keyOpen]);
    });

    testWidgets('備援那一頁還在寫進手機，正式開啟就說快取沒開：等的期間不給用，寫完馬上刪掉', (tester) async {
      final store = _SlowPutStore();
      final formal = Completer<PracticeInvokeResponse>();
      final server = _FakeInvoker(
        (_) => formal.future,
        backup: (_) => _ok(page([keyBackup], feedCache: true)),
      );
      final container = await open(tester, server, snapshots: store);
      await tester.pump(slowAfter);
      await tester.pump();
      expect(store.encoded, isNull, reason: '還在寫');

      formal.complete(_ok(page([keyOpen])));
      await tester.pump();
      expect(store.clearPending, isTrue);
      expect(store.read(owner: 'user-1', now: DateTime.now()), isNull);

      store.written.complete();
      await tester.pump();
      expectCachesCleared(container, store, reason: '寫完之後');
      expect(keysOf(container), [keyBackup]);
    });

    testWidgets('先畫著手機快照時：備援讀到新的一頁照平常的規則換上去；都讀不到就是「更新失敗」，不是錯誤畫面',
        (tester) async {
      InMemoryPracticeCircleFeedSnapshotStore stored() =>
          InMemoryPracticeCircleFeedSnapshotStore(
            encodePracticeCircleFeedSnapshot(PracticeCircleFeedSnapshot(
              owner: 'user-1',
              savedAt: DateTime.now(),
              items: [CirclePost.fromJson(_post(key: keyOpen))!],
              features: const CircleFeatures(
                circle: true,
                reports: true,
                feedCache: true,
              ),
            )),
          );

      Future<ProviderContainer> openCached(_FakeInvoker server) async {
        final container = _container(server, snapshots: stored());
        // 知道是誰登入了才會先畫快照。
        await container.read(practiceCollectionOwnerProvider.future);
        container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
        await tester.pump();
        expect(feed(container).requireValue.snapshotPhase,
            CircleFeedSnapshotPhase.updating);
        return container;
      }

      final updated = await openCached(_FakeInvoker(
        (_) => Completer<PracticeInvokeResponse>().future,
        backup: (_) => _ok(page([keyBackup, keyOpen], feedCache: true)),
      ));
      await tester.pump(slowAfter);
      final merged = feed(updated).requireValue;
      expect(merged.snapshotPhase, CircleFeedSnapshotPhase.newer,
          reason: '過了 3 秒：原地更新，出「有新動態」');
      expect(merged.newer!.items.map((p) => p.key), [keyBackup, keyOpen]);
      await timeOut(tester);

      final failed = await openCached(
        _FakeInvoker((_) => throw StateError('offline')),
      );
      await tester.pump(Duration.zero);
      expect(feed(failed).hasError, isFalse);
      expect(feed(failed).requireValue.snapshotPhase,
          CircleFeedSnapshotPhase.failed);
      expect(keysOf(failed), [keyOpen]);
      await timeOut(tester);
    });

    testWidgets('鈴鐺：備援用自己送出那一刻的號碼，在它之前標過的已讀不會讓它作廢', (tester) async {
      final server = _FakeInvoker(
        (_) => Completer<PracticeInvokeResponse>().future,
        backup: (_) => _ok(page([keyBackup], unread: 2)),
      );
      final container = await open(tester, server);
      final bell =
          container.read(practiceCircleActivityUnreadProvider.notifier);
      bell.markSeen(owner: 'user-1', ticket: bell.beginRead());
      await tester.pump(slowAfter);
      expect(container.read(practiceCircleActivityUnreadProvider).unread, 2);
      await timeOut(tester);
    });

    testWidgets('正式開啟還卡在路上時往下翻：跟備援一樣不指定區域；它回來之後（讀到、失敗、不可用）照平常送',
        (tester) async {
      const keyMore = 'c:pb_003:2026-11-27:0';
      const keyLast = 'c:pb_004:2026-11-27:0';
      for (final MapEntry(key: name, value: finish)
          in <String, void Function(Completer<PracticeInvokeResponse>)>{
        '晚讀到': (formal) => formal.complete(_ok(page([keyOpen]))),
        '晚失敗': (formal) => formal.completeError(StateError('offline')),
        '晚回不可用': (formal) => formal.complete(const PracticeInvokeResponse(
              status: 400,
              data: {'error': 'invalid_mode'},
            )),
      }.entries) {
        final formal = Completer<PracticeInvokeResponse>();
        final server = _FakeInvoker(
          (body) =>
              body['cursor'] == null ? formal.future : _ok(page([keyLast])),
          backup: (body) => _ok(body['cursor'] == null
              ? page([keyBackup], nextCursor: 'c1')
              : page([keyMore], nextCursor: 'c2')),
        );
        final container = await open(tester, server);
        await tester.pump(slowAfter);
        final list =
            container.read(practiceCircleFeedProvider(_forYou).notifier);

        unawaited(list.loadMore());
        await tester.pump();
        expect(server.backupCalls.last, {
          'mode': 'practice_circle_feed',
          'readVersion': 2,
          'tab': 'for_you',
          'cursor': 'c1',
        });
        expect(server.calls, hasLength(1), reason: name);

        finish(formal);
        await tester.pump();
        expect(keysOf(container), [keyBackup, keyMore], reason: name);

        unawaited(list.loadMore());
        await tester.pump();
        expect(server.calls.map((body) => body['cursor']), [null, 'c2'],
            reason: name);
        expect(server.backupCalls, hasLength(2), reason: name);
        expect(keysOf(container), [keyBackup, keyMore, keyLast], reason: name);
      }
    });

    testWidgets('備援送出之後才換帳號、登出、又重整一次：晚回來的那一份丟掉，不畫也不存', (tester) async {
      late Completer<PracticeInvokeResponse> backupAnswer;
      _FakeInvoker stuck() => _FakeInvoker(
            (_) => Completer<PracticeInvokeResponse>().future,
            backup: (_) =>
                (backupAnswer = Completer<PracticeInvokeResponse>()).future,
          );
      Future<void> backupReturns() async {
        backupAnswer.complete(_ok(page([keyBackup], feedCache: true)));
        await tester.pump();
      }

      for (final next in ['user-b', null]) {
        final store = InMemoryPracticeCircleFeedSnapshotStore();
        final owner = StreamController<String?>();
        addTearDown(owner.close);
        final server = stuck();
        final container =
            _container(server, owner: owner.stream, snapshots: store);
        container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
        owner.add('user-a');
        await tester.pump(Duration.zero);
        await tester.pump(slowAfter);
        expect(server.backupCalls, hasLength(1));

        owner.add(next);
        await tester.pump(Duration.zero);
        await backupReturns();
        expect(feed(container).isLoading, next != null, reason: '$next');
        expect(feed(container).valueOrNull?.items ?? const [], isEmpty,
            reason: '$next');
        expect(store.encoded, isNull, reason: '$next');
        await timeOut(tester);
      }

      final store = InMemoryPracticeCircleFeedSnapshotStore();
      late final _FakeInvoker server;
      server = _FakeInvoker(
        (_) => switch (server.calls.length) {
          1 => throw StateError('offline'),
          2 => Completer<PracticeInvokeResponse>().future,
          _ => _ok(page([keyOpen], feedCache: true)),
        },
        backup: (_) => server.backupCalls.length == 1
            ? throw StateError('offline')
            : (backupAnswer = Completer<PracticeInvokeResponse>()).future,
      );
      final container = await open(tester, server, snapshots: store);
      await tester.pump(Duration.zero);
      expect(feed(container).hasError, isTrue);
      final list = container.read(practiceCircleFeedProvider(_forYou).notifier);
      unawaited(list.refresh());
      await tester.pump(slowAfter);
      expect(server.backupCalls, hasLength(2));
      unawaited(list.refresh());
      await tester.pump();
      expect(keysOf(container), [keyOpen]);

      await backupReturns();
      expect(keysOf(container), [keyOpen]);
      expect(
        decodePracticeCircleFeedSnapshot(store.encoded)!.items.single.key,
        keyOpen,
      );
      await timeOut(tester);
    });

    testWidgets('離開再進來、這次說生活圈不可用之後，上一個畫面的備援才讀到：不可用的紀錄留著', (tester) async {
      final backupAnswer = Completer<PracticeInvokeResponse>();
      late final _FakeInvoker server;
      server = _FakeInvoker(
        (_) => server.calls.length == 1
            ? Completer<PracticeInvokeResponse>().future
            : const PracticeInvokeResponse(
                status: 400,
                data: {'error': 'invalid_mode'},
              ),
        backup: (_) => backupAnswer.future,
      );
      final container = _container(server);
      final watching =
          container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      await tester.pump(slowAfter);
      await tester.pump(slowAfter);
      expect(server.backupCalls, hasLength(1));
      watching.close();
      await tester.pump(Duration.zero);

      container.listen(practiceCircleFeedProvider(_forYou), (_, __) {});
      await tester.pump();
      expect(feed(container).requireValue.unavailable, isTrue);
      backupAnswer.complete(_ok(page([keyBackup])));
      await tester.pump();
      expect(
        container
            .read(practiceCircleAvailabilityMemoProvider)
            .recentlyUnavailable(DateTime.now()),
        isTrue,
      );
      expect(feed(container).requireValue.unavailable, isTrue);
      await timeOut(tester);
    });

    testWidgets('翻頁太慢：不送備援', (tester) async {
      final more = Completer<PracticeInvokeResponse>();
      final server = _FakeInvoker(
        (body) => body['cursor'] == null
            ? _ok(page([keyOpen], nextCursor: 'c1'))
            : more.future,
        backup: (_) => _ok(page([keyBackup])),
      );
      final container = await open(tester, server);
      unawaited(
        container.read(practiceCircleFeedProvider(_forYou).notifier).loadMore(),
      );
      await tester.pump(slowAfter * 2);
      expect(server.calls, hasLength(2));
      expect(server.backupCalls, isEmpty);
      more.complete(_ok(page([keyBackup])));
      await tester.pump();
      expect(keysOf(container), [keyOpen, keyBackup]);
    });
  });
}
