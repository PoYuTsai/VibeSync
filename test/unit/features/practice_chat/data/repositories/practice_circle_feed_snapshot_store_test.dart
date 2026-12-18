// 「她們的動態」首頁的手機快照（載入優化規格 v2 第 4.1 節，PR-10a）：存檔格式、誰能用、什麼時候當作沒有。
//
// 釘的是「安靜地錯」的形狀：別的帳號的快照被讀出來、過期或時鐘往回調還拿來用、壞掉的一份讓讀取丟例外、
// server 多帶的欄位（你的分支數）被存進手機。
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';

Map<String, Object?> _passerby({String id = 'pb_002', String name = '米米'}) => {
      'kind': 'passerby',
      'id': id,
      'displayName': name,
      'handle': 'mimi_bakes03',
      'avatar': const {
        'assetId': 'pb_002',
        'glyph': '米',
        'a': '#FFD27A',
        'b': '#ff9f43',
      },
      'canDm': false,
      'simulated': true,
    };

Map<String, Object?> _post({
  String key = 'c:pb_002:2026-11-27:1',
  Object? author,
  String? imageUrl,
  String status = 'ready',
  List<Object?> preview = const [],
}) =>
    {
      'kind': 'post',
      'key': key,
      'author': author ?? _passerby(),
      'postedAt': '2026-11-27T04:12:00.000Z',
      'body': '排了四十分鐘的蔥油餅，老闆說今天最後一鍋',
      'imageUrl': imageUrl,
      'imageId': null,
      'topicCode': 'D01',
      'topicTag': '美食',
      'eventId': null,
      'counts': const {'likes': 41, 'replies': 6},
      'likedByMe': true,
      'canLike': true,
      'canReply': true,
      'thread': {'status': status, 'preview': preview, 'myBranchCount': 3},
    };

Map<String, Object?> _comment({int n = 1, int? parentN}) => {
      'key': 'c:pb_002:2026-11-27:1#w0.$n',
      'n': n,
      'parentN': parentN,
      'author': _passerby(id: 'pb_003', name: '阿凱'),
      'body': '值得排，但四十分鐘我會先餓昏',
      'postedAt': '2026-11-27T04:30:00.000Z',
      'likes': 3,
      'likedByMe': false,
    };

const _features = CircleFeatures(
  circle: true,
  likes: true,
  replies: true,
  reports: true,
  feedCache: true,
);

final DateTime _savedAt = DateTime.utc(2026, 12, 18, 1);

PracticeCircleFeedSnapshot _snapshot({
  String owner = 'user-1',
  DateTime? savedAt,
  List<CirclePost>? items,
  String? nextCursor = 'cursor-1',
  CircleFeatures features = _features,
}) =>
    PracticeCircleFeedSnapshot(
      owner: owner,
      savedAt: savedAt ?? _savedAt,
      items: items ?? [CirclePost.fromJson(_post())!],
      nextCursor: nextCursor,
      trending: const [CircleTrendingTopic(topic: 'D01', label: '美食')],
      features: features,
    );

/// 改掉存好的字串裡的一個欄位（測格式不對的那幾種）。
String _withField(String key, Object? value) {
  final map = jsonDecode(encodePracticeCircleFeedSnapshot(_snapshot()))
      as Map<String, Object?>;
  return jsonEncode({...map, key: value});
}

void main() {
  group('實體存回去的格式（toJson）', () {
    test('貼文：每個畫得出來的欄位都讀得回同一份，server 多帶的不存', () {
      final post = CirclePost.fromJson(_post(
        imageUrl: 'https://example.supabase.co/storage/v1/object/public/a.jpg',
        status: 'pending',
        preview: [_comment(), _comment(n: 2, parentN: 1)],
      ))!;
      final json = post.toJson();
      final back = CirclePost.fromJson(json)!;

      expect(back.toJson(), json);
      expect(back.key, post.key);
      expect(back.postedAt, post.postedAt);
      expect(back.imageUrl, post.imageUrl);
      expect(back.likes, 41);
      expect(back.replies, 6);
      expect(back.likedByMe, isTrue);
      expect(back.canLike, isTrue);
      expect(back.canReply, isTrue);
      expect(back.threadStatus, CircleThreadStatus.pending);
      expect(back.preview.map((c) => c.n), [1, 2]);
      expect(back.preview.last.parentN, 1);
      expect(back.author.avatar!.colorA, post.author.avatar!.colorA);
      expect(back.author.avatar!.colorB, 0xFFFF9F43);
      // 你的分支數、模擬標記、事件都不存（只存 App 認得的）。
      expect(jsonEncode(json), isNot(contains('myBranchCount')));
      expect(jsonEncode(json), isNot(contains('simulated')));
      expect(jsonEncode(json), isNot(contains('eventId')));
    });

    test('她與城市帳號：她不帶帳號名與頭像、可以私訊；城市帳號的頭像沒有圖', () {
      final her = CircleAuthor.fromJson({
        'kind': 'her',
        'id': 'practice_girl_001',
        'displayName': '她',
        'canDm': true,
      })!;
      final city = CircleAuthor.fromJson({
        'kind': 'city',
        'id': 'city_taipei',
        'displayName': '台北日常',
        'handle': 'taipei_daily',
        'avatar': {'glyph': '北', 'a': '#000000', 'b': '#FFFFFF'},
      })!;
      for (final author in [her, city]) {
        final back = CircleAuthor.fromJson(author.toJson())!;
        expect(back.toJson(), author.toJson());
      }
      expect(CircleAuthor.fromJson(her.toJson())!.canDm, isTrue);
      expect(CircleAuthor.fromJson(city.toJson())!.avatar!.assetId, isNull);
    });

    test('功能：feedCache 只認 true；六個開關都讀得回同一份', () {
      expect(CircleFeatures.fromJson({'feedCache': true}).feedCache, isTrue);
      for (final bad in <Object?>['true', 1, null, false]) {
        expect(
          CircleFeatures.fromJson({'feedCache': bad}).feedCache,
          isFalse,
          reason: '$bad',
        );
      }
      const features = CircleFeatures(
        circle: true,
        likes: true,
        reports: true,
        dmQuote: true,
        feedCache: true,
      );
      expect(CircleFeatures.fromJson(features.toJson()).toJson(),
          features.toJson());
    });
  });

  group('存檔的字串', () {
    test('存了再讀：帳號、時間、每一則、游標、熱門、功能都一樣', () {
      final snapshot = _snapshot();
      final back = decodePracticeCircleFeedSnapshot(
        encodePracticeCircleFeedSnapshot(snapshot),
      )!;
      expect(back.owner, 'user-1');
      expect(back.savedAt, _savedAt);
      expect(
        back.items.map((p) => p.toJson()),
        snapshot.items.map((p) => p.toJson()),
      );
      expect(back.nextCursor, 'cursor-1');
      expect(back.trending.single.label, '美食');
      expect(back.features.toJson(), _features.toJson());
    });

    test('最多 20 則；截掉的那幾則接不上游標，游標不留', () {
      final posts = [
        for (var i = 0; i < 21; i++)
          CirclePost.fromJson(_post(key: 'c:pb_002:2026-11-27:$i'))!,
      ];
      final truncated = _snapshot(items: posts);
      expect(truncated.items, hasLength(kPracticeCircleFeedSnapshotMaxItems));
      expect(truncated.items.last.key, 'c:pb_002:2026-11-27:19');
      expect(truncated.nextCursor, isNull);

      final exact = _snapshot(items: posts.take(20).toList());
      expect(exact.items, hasLength(20));
      expect(exact.nextCursor, 'cursor-1');
    });

    test('格式不對都當作沒有（不丟例外）', () {
      final cases = <String, Object?>{
        '不是字串': 42,
        '壞掉的 JSON': 'not-json{',
        '不是物件': '[1,2]',
        '版本不同': _withField('v', 2),
        '沒有帳號': _withField('owner', null),
        '空白的帳號': _withField('owner', '  '),
        '時間不是整數': _withField('savedAt', '2026-12-18'),
        '貼文不是陣列': _withField('items', 'x'),
        '一則也沒有': _withField('items', const []),
        '每一則都壞掉': _withField('items', [
          {'kind': 'post'},
        ]),
        '游標壞掉': _withField('nextCursor', ''),
        '開關不是開的': _withField('features', {'circle': true}),
      };
      for (final entry in cases.entries) {
        expect(
          decodePracticeCircleFeedSnapshot(entry.value),
          isNull,
          reason: entry.key,
        );
      }
    });

    test('壞掉的一則只丟那一則', () {
      final raw = _withField('items', [
        _post(),
        {'kind': 'post', 'key': 'broken'},
      ]);
      expect(
        decodePracticeCircleFeedSnapshot(raw)!.items.map((p) => p.key),
        ['c:pb_002:2026-11-27:1'],
      );
    });
  });

  group('誰能用（usableBy）', () {
    test('同一個帳號、24 小時內（含剛好 24 小時）才能用', () {
      final snapshot = _snapshot();
      expect(snapshot.usableBy('user-1', now: _savedAt), isTrue);
      expect(
        snapshot.usableBy(
          'user-1',
          now: _savedAt.add(kPracticeCircleFeedSnapshotTtl),
        ),
        isTrue,
      );
      expect(
        snapshot.usableBy(
          'user-1',
          now: _savedAt.add(
            kPracticeCircleFeedSnapshotTtl + const Duration(milliseconds: 1),
          ),
        ),
        isFalse,
        reason: '過期',
      );
      expect(snapshot.usableBy('user-2', now: _savedAt), isFalse,
          reason: '別的帳號');
      expect(
        snapshot.usableBy(
          'user-1',
          now: _savedAt.subtract(const Duration(seconds: 1)),
        ),
        isFalse,
        reason: '手機時鐘往回調到存的時間之前',
      );
    });

    test('時間用 UTC 比：本地時間的 now 也一樣', () {
      final snapshot = _snapshot();
      expect(
        snapshot.usableBy(
          'user-1',
          now: _savedAt.add(const Duration(hours: 1)).toLocal(),
        ),
        isTrue,
      );
    });
  });

  group('PracticeCircleFeedSnapshotStore（記憶體版）', () {
    test('寫了讀得到；讀不能用的那一份回 null，並且刪掉', () async {
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      await store.write(_snapshot());
      expect(store.read(owner: 'user-1', now: _savedAt)!.owner, 'user-1');

      final others = <String, PracticeCircleFeedSnapshot? Function()>{
        '別的帳號': () => store.read(owner: 'user-2', now: _savedAt),
        '過期': () => store.read(
              owner: 'user-1',
              now: _savedAt.add(const Duration(hours: 25)),
            ),
        '時鐘往回調': () => store.read(
              owner: 'user-1',
              now: _savedAt.subtract(const Duration(minutes: 1)),
            ),
      };
      for (final entry in others.entries) {
        await store.write(_snapshot());
        expect(entry.value(), isNull, reason: entry.key);
        await pumpEventQueue();
        expect(store.encoded, isNull, reason: '${entry.key}：刪掉');
      }

      store.encoded = 'not-json{';
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      await pumpEventQueue();
      expect(store.encoded, isNull, reason: '壞掉的也刪掉');
    });

    test('讀到能用的那一份、或讀掉壞的，都不算「清過」；clear 一開始就加一', () async {
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      await store.write(_snapshot());
      store.read(owner: 'user-1', now: _savedAt);
      store.read(owner: 'user-2', now: _savedAt);
      await pumpEventQueue();
      expect(store.clearCount, 0);

      await store.write(_snapshot());
      final clearing = store.clear();
      expect(store.clearCount, 1, reason: '還沒 await 就加一');
      await clearing;
      expect(store.encoded, isNull);
    });
  });

  group('HivePracticeCircleFeedSnapshotStore', () {
    late Box box;

    setUp(() async {
      Hive.init('./.dart_tool/test_hive_circle_feed_snapshot');
      final ts = DateTime.now().microsecondsSinceEpoch;
      box = await Hive.openBox('circle_feed_snapshot_$ts');
    });

    tearDown(() async {
      await box.deleteFromDisk();
    });

    test('存成 settings box 裡的一個字串；讀得回來；clear 刪掉那個鍵', () async {
      final store = HivePracticeCircleFeedSnapshotStore(() => box);
      await store.write(_snapshot());
      expect(
        box.get(HivePracticeCircleFeedSnapshotStore.storageKey),
        isA<String>(),
      );
      expect(store.read(owner: 'user-1', now: _savedAt)!.items, hasLength(1));

      await store.clear();
      expect(
        box.containsKey(HivePracticeCircleFeedSnapshotStore.storageKey),
        isFalse,
      );
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
    });

    test('settings box 打不開：讀回 null、寫與刪丟出的錯交給呼叫端安靜處理', () async {
      final store = HivePracticeCircleFeedSnapshotStore(
        () => throw HiveError('box not open'),
      );
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      await expectLater(store.write(_snapshot()), throwsA(isA<HiveError>()));
      await expectLater(store.clear(), throwsA(isA<HiveError>()));
      // 首頁讀取用的包法：不往外丟。
      await practiceCircleFeedSnapshotQuietly(() => store.write(_snapshot()));
      await practiceCircleFeedSnapshotQuietly(store.clear);
    });
  });
}
