// 「她們的動態」首頁的手機快照（載入優化規格 v2 第 4.1 節，PR-10a）：存檔格式、誰能用、什麼時候當作沒有。
//
// 釘的是「安靜地錯」的形狀：別的帳號的快照被讀出來、過期或時鐘往回調還拿來用、壞掉的一份讓讀取丟例外、
// server 多帶的欄位（你的分支數）被存進手機。
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';

import '../../../../../helpers/controllable_hive_files.dart';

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

const _snapshotKey = kPracticeCircleFeedSnapshotKey;
const _pendingKey = kPracticeCircleFeedSnapshotPendingClearKey;

/// 記下每一次寫檔（存、刪）的記憶體版本。
class _RecordingStore extends InMemoryPracticeCircleFeedSnapshotStore {
  _RecordingStore();

  final List<String> ops = [];

  @override
  Future<void> putRaw(String key, Object value) {
    ops.add('put $key');
    return super.putRaw(key, value);
  }

  @override
  Future<void> deleteRaw(String key) {
    ops.add('delete $key');
    return super.deleteRaw(key);
  }

  @override
  Future<void> clearAllRaw() {
    ops.add('clearAll');
    return super.clearAllRaw();
  }
}

/// 刪快照照 Hive 的做法（#233 主審第 1 輪）：記憶體先拿掉，寫檔失敗再還原。前 [failDeletes] 次刪除都失敗；
/// [deleteGate] 不是 null 時，刪除停在寫檔那一步，等測試放行。[putGate] 同樣讓存檔停在寫檔那一步。前
/// [failClearAlls] 次整盒清除失敗、手機上不變。
class _FlakyStore extends InMemoryPracticeCircleFeedSnapshotStore {
  _FlakyStore([super.encoded, super.pendingClear]);

  int failDeletes = 0;
  int deletes = 0;
  int failClearAlls = 0;
  Completer<void>? deleteGate;
  Completer<void>? putGate;

  @override
  Future<void> clearAllRaw() async {
    if (failClearAlls > 0) {
      failClearAlls--;
      throw StateError('disk truncate failed');
    }
    await super.clearAllRaw();
  }

  @override
  Future<void> putRaw(String key, Object value) async {
    final waiting = putGate;
    if (key == _snapshotKey && waiting != null) await waiting.future;
    await super.putRaw(key, value);
  }

  @override
  Future<void> deleteRaw(String key) async {
    if (key != _snapshotKey) return super.deleteRaw(key);
    deletes++;
    final before = encoded;
    encoded = null;
    final waiting = deleteGate;
    if (waiting != null) await waiting.future;
    if (failDeletes > 0) {
      failDeletes--;
      encoded = before;
      throw StateError('disk write failed');
    }
  }
}

/// 靜音之後（[PracticeCircleFeedSnapshotStore.clearAfterMute]，PR-10b 之二）：記下每一次寫檔，數記了幾次「下次開 App
/// 先整盒清」。[putGate] 不是 null 時，存檔（含待清除標記）停在寫檔那一步，等測試放行。
class _NotingStore extends _RecordingStore {
  int notes = 0;
  Completer<void>? putGate;

  @override
  Future<void> putRaw(String key, Object value) async {
    final waiting = putGate;
    if (waiting != null) await waiting.future;
    await super.putRaw(key, value);
  }

  @override
  Future<void>? noteClearOnNextOpen() {
    notes++;
    return null;
  }
}

/// 手機儲存讀不出來（讀的時候丟錯）：不知道手機上有沒有那一份。
class _UnreadableNotingStore extends _NotingStore {
  @override
  Object? readRaw(String key) => throw StateError('storage broken');
}

/// 真的 Hive，留下每一次「下次開 App 先整盒清」回傳的那一個（看它有沒有等待上限、會不會丟錯）。
class _NoteCapturingHiveStore extends HivePracticeCircleFeedSnapshotStore {
  _NoteCapturingHiveStore(Box box, Future<void> Function() note)
      : super(() => box, noteClearOnNextOpen: note);

  final List<Future<void>> notes = [];

  @override
  Future<void>? noteClearOnNextOpen() {
    final note = super.noteClearOnNextOpen();
    if (note != null) notes.add(note);
    return note;
  }
}

/// 等到 [done] 成立，最多 5 秒（真的 Hive 寫檔什麼時候做完不看 event loop 轉幾圈：全套一起跑、機器忙的時候，固定
/// 輪數的 `pumpEventQueue` 等不到，#247）；逾時交給後面的 expect 報出來。
Future<void> _until(bool Function() done) async {
  final deadline = DateTime.now().add(const Duration(seconds: 5));
  while (!done() && DateTime.now().isBefore(deadline)) {
    await Future<void>.delayed(const Duration(milliseconds: 1));
  }
}

/// 等清除確認，最多 5 秒（[_until]）。
Future<void> _cleared(PracticeCircleFeedSnapshotStore store) =>
    _until(() => !store.clearPending);

/// 真的 Hive，刪快照可以設成「寫檔失敗、原值還原」：真的刪掉（鍵暫時不見），等 [deleteGate]，失敗就把原值寫回去
/// 再丟錯（手機上留下的就是原本那一份）。
class _FlakyHiveStore extends HivePracticeCircleFeedSnapshotStore {
  _FlakyHiveStore(this.box) : super(() => box);

  final Box box;
  int failDeletes = 0;
  Completer<void>? deleteGate;

  /// 整盒清除（截檔）的次數。
  int clearAlls = 0;

  @override
  Future<void> clearAllRaw() {
    clearAlls++;
    return super.clearAllRaw();
  }

  @override
  Future<void> deleteRaw(String key) async {
    if (key != _snapshotKey) return super.deleteRaw(key);
    final before = box.get(key);
    await super.deleteRaw(key);
    final waiting = deleteGate;
    if (waiting != null) await waiting.future;
    if (failDeletes > 0) {
      failDeletes--;
      if (before != null) await box.put(key, before);
      throw StateError('disk write failed');
    }
  }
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

    test('讀到能用的那一份、或讀掉壞的，都不算清除（世代不變、路上的讀取照樣存新的）；clear 一開始就加一', () async {
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      await store.write(_snapshot());
      store.read(owner: 'user-1', now: _savedAt);
      store.read(owner: 'user-2', now: _savedAt);
      await pumpEventQueue();
      expect(store.generation, 0);
      expect(store.clearPending, isFalse);

      await store.write(_snapshot());
      final clearing = store.clear();
      expect(store.generation, 1, reason: '還沒 await 就加一');
      expect(store.clearPending, isTrue);
      await clearing;
      expect(store.encoded, isNull);
      expect(store.clearPending, isFalse);
    });

    test('讀掉不能用的那一份時，排在前面的新的一份已經寫好了：不刪新的', () async {
      final store = _FlakyStore(
        encodePracticeCircleFeedSnapshot(_snapshot(owner: 'user-2')),
      )..putGate = Completer<void>();
      final writing = store.write(_snapshot());
      expect(store.read(owner: 'user-1', now: _savedAt), isNull,
          reason: '手機上還是別的帳號那一份');
      store.putGate!.complete();
      await writing;
      await pumpEventQueue();
      expect(store.read(owner: 'user-1', now: _savedAt), isNotNull);
    });
  });

  group('清除與確認（#233 主審第 1 輪）', () {
    test('先記待清除標記、刪快照、確認不在，再拿掉標記；手機上什麼都沒有時不寫檔', () async {
      final store = _RecordingStore();
      await store.clear();
      await store.clear();
      expect(store.ops, isEmpty, reason: '開關關著時每次讀取都要求清除：不寫檔');
      expect(store.clearPending, isFalse);

      await store.write(_snapshot());
      store.ops.clear();
      await store.clear();
      expect(store.ops, [
        'put $_pendingKey',
        'delete $_snapshotKey',
        'delete $_pendingKey',
      ]);
      expect(store.encoded, isNull);
      expect(store.pendingClear, isNull);
      expect(store.clearPending, isFalse);
    });

    test('刪除失敗被還原：確認清掉之前讀不到、不寫；之後讀、寫都會再清一次；儲存恢復後照常', () async {
      final store = _FlakyStore()..failDeletes = 2;
      await store.write(_snapshot());
      await expectLater(store.clear(), throwsStateError);
      expect(store.encoded, isNotNull, reason: '被還原');
      expect(store.pendingClear, isNotNull, reason: '標記留在手機上');
      expect(store.clearPending, isTrue);

      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      await pumpEventQueue();
      expect(store.deletes, 2, reason: '讀的時候再清一次（還是失敗）');
      expect(store.encoded, isNotNull);
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      await pumpEventQueue();

      // 儲存恢復：上面那次讀已經清掉了；確認之前寫的那一份不存。
      expect(store.encoded, isNull);
      expect(store.pendingClear, isNull);
      expect(store.clearPending, isFalse);
      await store.write(_snapshot());
      expect(store.read(owner: 'user-1', now: _savedAt), isNotNull);
    });

    test('確認之前的存檔：不存，並且再清一次', () async {
      final store = _FlakyStore()..failDeletes = 1;
      await store.write(_snapshot());
      await expectLater(store.clear(), throwsStateError);
      await store
          .write(_snapshot(savedAt: _savedAt.add(const Duration(hours: 1))));
      await pumpEventQueue();
      expect(store.encoded, isNull, reason: '這次的不存，舊的也清掉了');
      expect(store.pendingClear, isNull);
      expect(store.clearPending, isFalse);
    });

    test('重開 App：標記留在手機上，新開的一份讀到也不用、再清一次；第一次寫也先清、不存', () async {
      final store = _FlakyStore()..failDeletes = 1;
      await store.write(_snapshot());
      await expectLater(store.clear(), throwsStateError);

      // 重開 App：同一份手機儲存，記憶體裡的狀態都沒了。
      final reopened = _FlakyStore(store.encoded, store.pendingClear);
      expect(reopened.clearPending, isFalse);
      expect(reopened.read(owner: 'user-1', now: _savedAt), isNull);
      await pumpEventQueue();
      expect(reopened.encoded, isNull);
      expect(reopened.pendingClear, isNull);
      await reopened.write(_snapshot());
      expect(reopened.read(owner: 'user-1', now: _savedAt), isNotNull);

      final writeFirst = _FlakyStore(
        encodePracticeCircleFeedSnapshot(_snapshot()),
        true,
      );
      await writeFirst.write(
        _snapshot(savedAt: _savedAt.add(const Duration(hours: 1))),
      );
      expect(writeFirst.encoded, isNull);
      expect(writeFirst.pendingClear, isNull);
      await writeFirst.write(_snapshot());
      expect(writeFirst.encoded, isNotNull, reason: '清完之後照常存');
    });

    test('排成一列：還在寫檔時要求清除，清除等它寫完才刪；清除之前決定、還在排隊的那一份不寫', () async {
      final store = _FlakyStore()..putGate = Completer<void>();
      final first = store.write(_snapshot());
      final second = store.write(
        _snapshot(savedAt: _savedAt.add(const Duration(minutes: 1))),
      );
      final clearing = store.clear();
      store.putGate!.complete();
      await Future.wait([first, second, clearing]);
      expect(store.encoded, isNull);
      expect(store.pendingClear, isNull);
      expect(store.clearPending, isFalse);
    });

    test('帳號清理（hold＋clear）：路上的刪除還沒寫完（鍵暫時不見）、之後失敗被還原，照樣等它做完再刪掉並確認', () async {
      final store = _FlakyStore(
        encodePracticeCircleFeedSnapshot(_snapshot(owner: 'user-a')),
      )
        ..deleteGate = Completer<void>()
        ..failDeletes = 1;
      // A 還在路上的首頁讀取回來說開關關了：刪除停在寫檔那一步。
      final late = practiceCircleFeedSnapshotQuietly(store.clear);
      await pumpEventQueue();
      expect(store.encoded, isNull, reason: '鍵暫時不見');

      final release = store.hold();
      var purged = false;
      final purge = store.clear().then((_) => purged = true);
      await store.write(_snapshot(owner: 'user-b'));
      await pumpEventQueue();
      expect(purged, isFalse, reason: '等排在前面的那次刪除');

      store.deleteGate!.complete();
      store.deleteGate = null;
      await late;
      await purge;
      release();
      expect(store.encoded, isNull, reason: '被還原的那一份也刪掉了');
      expect(store.pendingClear, isNull);
      expect(store.clearPending, isFalse);
      expect(store.deletes, 2);
    });

    test('帳號清理：刪不掉就丟錯（交給練習室資料關卡），清除留著待確認', () async {
      final store = _FlakyStore(encodePracticeCircleFeedSnapshot(_snapshot()))
        ..failDeletes = 1;
      final release = store.hold();
      await expectLater(store.clear(), throwsStateError);
      release();
      expect(store.clearPending, isTrue);
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
    });

    test('擋住寫入：擋住期間讀不到、不寫；放開時世代再加一；疊兩層要都放開', () async {
      final store = InMemoryPracticeCircleFeedSnapshotStore();
      await store.write(_snapshot());
      final start = store.generation;
      final outer = store.hold();
      final inner = store.hold();
      expect(store.generation, start + 2);
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      await store.write(_snapshot(owner: 'user-2'));
      inner();
      inner();
      expect(store.generation, start + 3, reason: '同一個放開兩次只算一次');
      await store.write(_snapshot(owner: 'user-2'));
      outer();
      expect(store.generation, start + 4);
      expect(store.read(owner: 'user-1', now: _savedAt), isNotNull,
          reason: '擋住期間要寫的都沒寫');
    });
  });

  group('刪帳號整盒清（wipe，Bruce 2026-12-18 選定）', () {
    test('一開始、還沒 await 就換世代、記下要清：確認之前讀不到、不寫；有快照時先記標記再整盒清，確認之後照常', () async {
      final store = _RecordingStore();
      await store.write(_snapshot());
      store.ops.clear();
      final before = store.generation;

      final wiping = store.wipe();
      expect(store.generation, before + 1);
      expect(store.clearPending, isTrue);
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      await store.write(_snapshot(owner: 'user-2'));
      await wiping;
      await pumpEventQueue();
      expect(store.ops, ['put $_pendingKey', 'clearAll']);
      expect(store.encoded, isNull);
      expect(store.pendingClear, isNull);
      expect(store.clearPending, isFalse);

      await store.write(_snapshot());
      expect(store.read(owner: 'user-1', now: _savedAt), isNotNull);
    });

    test('手機上什麼都沒有：不整盒清，直接算確認；照樣換世代，確認之後照常寫（#234 主審第 1 輪 P1-2）', () async {
      final empty = _RecordingStore();
      final before = empty.generation;
      await empty.wipe();
      expect(empty.ops, isEmpty, reason: '沒有東西可清：不截檔，也就不會卡在截檔');
      expect(empty.clearPending, isFalse);
      expect(empty.generation, before + 1, reason: '之前送出的首頁讀取回來也不寫');

      await empty.write(_snapshot());
      expect(empty.read(owner: 'user-1', now: _savedAt), isNotNull);
    });

    test('已經有標記：不再寫標記，照樣整盒清；只剩標記也照樣整盒清', () async {
      final marked = _RecordingStore()
        ..encoded = encodePracticeCircleFeedSnapshot(_snapshot())
        ..pendingClear = true;
      await marked.wipe();
      expect(marked.ops, ['clearAll']);
      expect(marked.encoded, isNull);
      expect(marked.pendingClear, isNull);

      final onlyMark = _RecordingStore()..pendingClear = true;
      await onlyMark.wipe();
      expect(onlyMark.ops, ['clearAll']);
      expect(onlyMark.pendingClear, isNull);
      expect(onlyMark.clearPending, isFalse);
    });

    test('整盒清不掉：丟錯、清除留著待確認，標記留在手機上（重開也不用那一份）；之後讀到再清一次', () async {
      final store = _FlakyStore()..failClearAlls = 1;
      await store.write(_snapshot());
      await expectLater(store.wipe(), throwsStateError);
      expect(store.clearPending, isTrue);
      expect(store.encoded, isNotNull);
      expect(store.pendingClear, isNotNull);

      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      await pumpEventQueue();
      expect(store.encoded, isNull, reason: '讀的時候再清一次');
      expect(store.pendingClear, isNull);
      expect(store.clearPending, isFalse);
    });

    test('排成一列：還在寫檔時要求整盒清，等它寫完才清；之前決定、還在排隊的那一份不寫', () async {
      final store = _FlakyStore()..putGate = Completer<void>();
      final first = store.write(_snapshot());
      await pumpEventQueue();
      expect(store.encoded, isNull, reason: '第一份停在寫檔那一步');
      final second = store.write(
        _snapshot(savedAt: _savedAt.add(const Duration(minutes: 1))),
      );
      var wiped = false;
      final wiping = store.wipe().then((_) => wiped = true);
      await pumpEventQueue();
      expect(wiped, isFalse, reason: '等寫到一半的那一份');
      expect(store.clearPending, isTrue);
      store.putGate!.complete();
      await Future.wait([first, second, wiping]);
      expect(store.encoded, isNull);
      expect(store.pendingClear, isNull);
      expect(store.clearPending, isFalse);
    });

    test('帳號清理擋住寫入時照樣整盒清（hold 只擋寫，不擋清）', () async {
      final store = _RecordingStore();
      await store.write(_snapshot());
      final release = store.hold();
      await store.wipe();
      release();
      expect(store.encoded, isNull);
      expect(store.clearPending, isFalse);
    });
  });

  group('這一次開 App 快照的盒子用不了（UnavailablePracticeCircleFeedSnapshotStore，#234 主審第 1 輪 P1-1）', () {
    test('不存、讀不到；清除與整盒清清不到盒子，記下「下次開得了先整盒清」就算確認；照樣換世代（第 2 輪開開關之前第 3 項）', () async {
      var records = 0;
      final store = UnavailablePracticeCircleFeedSnapshotStore(
        recordClearForNextOpen: () async => records++,
      );
      await store.write(_snapshot());
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      expect(records, 0, reason: '沒有清除就不記：盒子開不了，不代表手機上那一份不能用');

      final before = store.generation;
      await store.clear().timeout(const Duration(seconds: 1));
      expect(store.clearPending, isFalse, reason: '登出、換帳號的清除不會一直失敗');
      expect(store.generation, before + 1);
      expect(records, 1, reason: '登出、換帳號：記下來，下次開得了先整盒清');

      final release = store.hold();
      await store.wipe().timeout(const Duration(seconds: 1));
      release();
      expect(store.clearPending, isFalse);
      expect(store.generation, greaterThan(before + 1));
      expect(records, 2, reason: '刪帳號也記（記過了就不重寫，由 StorageService 判斷）');
      await store.write(_snapshot());
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);

      // 沒有要清的時候不記（例如之前的清除都確認了，又來一次讀）。
      await pumpEventQueue();
      expect(records, 2);
    });

    test('記那一筆最多等 1 秒（#236 主審第 1 輪 P1，Bruce 2026-12-19 選定）', () {
      expect(
        kPracticeCircleFeedSnapshotClearOnOpenNoteWait,
        const Duration(seconds: 1),
      );
    });

    for (final failure in ['丟錯', '一直不回來']) {
      test('記不進去（$failure）：只記一行、不丟錯，清除與整盒清照樣算確認（同 main），最多等 1 秒；之後的讀、寫不再試著記（#236 主審第 1 輪 P1，Bruce 2026-12-19 選定）', () async {
        var records = 0;
        final store = UnavailablePracticeCircleFeedSnapshotStore(
          recordClearForNextOpen: () async {
            records++;
            if (failure == '丟錯') throw StateError('prefs write failed');
            await Completer<void>().future;
          },
        );
        for (final clearing in [store.clear, store.wipe]) {
          final elapsed = Stopwatch()..start();
          await clearing().timeout(const Duration(seconds: 5));
          elapsed.stop();
          expect(store.clearPending, isFalse,
              reason: '登出、換帳號、刪帳號都不會因為記不進去一直失敗');
          if (failure == '一直不回來') {
            expect(
              elapsed.elapsed,
              greaterThanOrEqualTo(
                kPracticeCircleFeedSnapshotClearOnOpenNoteWait,
              ),
              reason: '等到上限',
            );
            expect(
              elapsed.elapsed,
              lessThan(
                kPracticeCircleFeedSnapshotClearOnOpenNoteWait +
                    const Duration(seconds: 2),
              ),
              reason: '最多等 1 秒（加 2 秒容差：CI 機器慢）',
            );
          } else {
            expect(elapsed.elapsed,
                lessThan(kPracticeCircleFeedSnapshotClearOnOpenNoteWait));
          }
        }
        expect(records, 2);

        expect(store.read(owner: 'user-1', now: _savedAt), isNull);
        await store.write(_snapshot());
        await pumpEventQueue();
        expect(records, 2, reason: '清除都確認了：不再記');
      });
    }

    test('沒給記下來的方法（測試、沒有 settings 的情境）：清除照樣直接算確認', () async {
      final store = UnavailablePracticeCircleFeedSnapshotStore();
      await store.clear().timeout(const Duration(seconds: 1));
      await store.wipe().timeout(const Duration(seconds: 1));
      expect(store.clearPending, isFalse);
    });
  });

  group('靜音之後（clearAfterMute，PR-10b 之二，Bruce 2026-12-19 選定「背景清快照＋記『下次先清』」）',
      () {
    test('手機上有那一份：一呼叫、還沒 await 就讀不到、換世代（路上的首頁讀取不寫），記一次「下次開 App 先整盒清」；在背景刪掉並確認',
        () async {
      final store = _NotingStore();
      await store.write(_snapshot());
      store.ops.clear();
      final before = store.generation;

      store.clearAfterMute();
      expect(store.generation, before + 1);
      expect(store.clearPending, isTrue);
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      expect(store.notes, 1);

      await pumpEventQueue();
      expect(store.encoded, isNull);
      expect(store.pendingClear, isNull);
      expect(store.clearPending, isFalse);
      expect(
          store.ops,
          [
            'put $_pendingKey',
            'delete $_snapshotKey',
            'delete $_pendingKey',
          ],
          reason: '同一般的清除：先記待清除標記');
      expect(store.notes, 1, reason: '只記一次');
    });

    test('手機上什麼都沒有（開關沒開過，或關著時讀首頁就清掉了）：照樣換世代；不寫檔、不記（開關關著時同 main）', () async {
      final store = _NotingStore();
      final before = store.generation;
      store.clearAfterMute();
      expect(store.generation, before + 1);
      await pumpEventQueue();
      expect(store.ops, isEmpty);
      expect(store.notes, 0);
      expect(store.clearPending, isFalse);
    });

    test('清除排在卡住的存檔後面（#233 主審第 2 輪的第 2 個問題）：照樣馬上讀不到、馬上記，不等那一列；存檔回來之後才刪掉並確認',
        () async {
      final store = _NotingStore();
      await store.write(_snapshot());
      store.putGate = Completer<void>();
      final writing = store.write(_snapshot());
      await pumpEventQueue();
      store.ops.clear();

      store.clearAfterMute();
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      expect(store.notes, 1, reason: '註記不排在列裡');
      await pumpEventQueue();
      expect(store.ops, isEmpty, reason: '清除還在等卡住的存檔');

      store.putGate!.complete();
      store.putGate = null;
      await writing;
      await pumpEventQueue();
      expect(store.encoded, isNull);
      expect(store.clearPending, isFalse);
    });

    test('讀不出手機上有沒有（讀的時候丟錯）：當作有，照樣記；清除失敗只記一行、不丟錯，留著待確認', () async {
      final store = _UnreadableNotingStore();
      expect(store.clearAfterMute, returnsNormally);
      expect(store.notes, 1);
      await pumpEventQueue();
      expect(store.clearPending, isTrue);
    });

    test('這一次看不到盒子（UnavailablePracticeCircleFeedSnapshotStore）：清除本來就會記，不多記一次',
        () async {
      var records = 0;
      final store = UnavailablePracticeCircleFeedSnapshotStore(
        recordClearForNextOpen: () async => records++,
      );
      store.clearAfterMute();
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      await pumpEventQueue();
      expect(records, 1);
      expect(store.clearPending, isFalse);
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

    test('存成盒子裡的一個字串；讀得回來；clear 刪掉那個鍵，標記也不留；wipe 整盒清掉', () async {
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
      expect(
        box.containsKey(HivePracticeCircleFeedSnapshotStore.pendingClearKey),
        isFalse,
      );
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);

      await store.write(_snapshot());
      await box.put('unrelated', 'x');
      await store.wipe();
      expect(box.isEmpty, isTrue);
      expect(store.clearPending, isFalse);
    });

    test('寫與清重疊：還沒寫完就要求清除，清除排在後面；確認之前決定的寫不做，確認之後照常寫', () async {
      final store = HivePracticeCircleFeedSnapshotStore(() => box);
      final writing = store.write(_snapshot());
      final clearing = store.clear();
      final refused = store.write(_snapshot(owner: 'user-2'));
      await Future.wait([writing, clearing, refused]);
      expect(box.containsKey(_snapshotKey), isFalse);
      expect(box.containsKey(_pendingKey), isFalse);

      await store.write(_snapshot(owner: 'user-2'));
      expect(store.read(owner: 'user-2', now: _savedAt), isNotNull);
    });

    test('刪除失敗被還原：標記寫進檔案；關掉重開之後讀不到，並且再清一次', () async {
      final store = _FlakyHiveStore(box)..failDeletes = 1;
      await store.write(_snapshot());
      await expectLater(store.clear(), throwsStateError);
      expect(box.containsKey(_snapshotKey), isTrue);
      expect(box.containsKey(_pendingKey), isTrue);

      final name = box.name;
      await box.close();
      box = await Hive.openBox(name);
      final reopened = HivePracticeCircleFeedSnapshotStore(() => box);
      expect(box.containsKey(_snapshotKey), isTrue, reason: '原本那一份還在檔案裡');
      expect(reopened.read(owner: 'user-1', now: _savedAt), isNull);
      // 讀到標記排的那一次清除：兩次刪除都真的寫進檔案才確認，確認之前寫不進新的一份（#247）。
      await _cleared(reopened);
      expect(reopened.clearPending, isFalse, reason: '重開之後讀到標記排的那一次清除，確認清掉了');
      expect(box.containsKey(_snapshotKey), isFalse);
      expect(box.containsKey(_pendingKey), isFalse);
      await reopened.write(_snapshot());
      expect(reopened.read(owner: 'user-1', now: _savedAt), isNotNull);
    });

    test('路上的刪除還沒寫完（鍵暫時不見）、之後失敗被還原：帳號清理等它做完，照樣刪掉並確認', () async {
      final store = _FlakyHiveStore(box);
      await store.write(_snapshot(owner: 'user-a'));
      store
        ..deleteGate = Completer<void>()
        ..failDeletes = 1;
      final late = practiceCircleFeedSnapshotQuietly(store.clear);
      // 先記待清除標記（真的寫檔）才刪快照；刪除停在 deleteGate，還沒做完（#247）。
      await _until(() => !box.containsKey(_snapshotKey));
      expect(box.keys, isNot(contains(_snapshotKey)), reason: '鍵暫時不見');

      final release = store.hold();
      final purge = store.clear();
      store.deleteGate!.complete();
      store.deleteGate = null;
      await late;
      await purge;
      release();
      expect(box.containsKey(_snapshotKey), isFalse);
      expect(box.containsKey(_pendingKey), isFalse);
    });

    /// 關掉盒子、在受控的檔案層裡重開（同一次開 App 的樣子）：之後這個盒子的寫檔、截檔都受控。
    Future<HiveFileControl> reopenControlled() async {
      final name = box.name;
      await box.close();
      final files = HiveFileControl();
      box = await files.run(() => Hive.openBox(name));
      return files;
    }

    test('從來沒寫過的盒子：開好之後查到 0 位元組，記成確定是空的；刪帳號不整盒清、不再查檔案大小，直接算確認（#234 主審第 1 輪 P1-2、第 2 輪開開關之前第 2 項）', () async {
      final files = await reopenControlled();
      final store = _FlakyHiveStore(box);
      expect(File(box.path!).lengthSync(), 0, reason: '新開的盒子');
      // 查檔案大小要在受控的檔案層裡建檔案，才數得到。
      await files.run(store.checkEmptyFile);
      expect(files.lengths, 1);

      // 刪帳號時要是再查檔案大小，會停在這一步。
      final length = files.holdNextLength();
      addTearDown(length.release);
      await files.run(store.wipe).timeout(const Duration(seconds: 1));
      expect(length.isReached, isFalse, reason: '刪帳號不再查檔案大小，也就不會多等');
      expect(files.lengths, 1);
      expect(store.clearAlls, 0);
      expect(files.truncates, 0);
      expect(store.clearPending, isFalse);

      await store.write(_snapshot());
      expect(store.read(owner: 'user-1', now: _savedAt), isNotNull);
    });

    test('開好盒子之後還沒查過檔案大小（不知道是不是空的）：沒有鍵也照樣整盒清（第 2 輪開開關之前第 1 項）', () async {
      final store = _FlakyHiveStore(box);
      expect(File(box.path!).lengthSync(), 0);
      await store.wipe();
      expect(store.clearAlls, 1, reason: '不確定就當成檔案裡可能還留著舊的');
      expect(store.clearPending, isFalse);
    });

    test('開盒時查檔案大小慢（800 毫秒）、最後查到 0 位元組（主審第 2 輪的建議）：記成空的；之後刪帳號不等、不截檔', () async {
      final files = await reopenControlled();
      final store = _FlakyHiveStore(box);
      final length = files.holdNextLength();
      final checking = files.run(store.checkEmptyFile);
      await length.reached;
      await Future<void>.delayed(const Duration(milliseconds: 800));
      length.release();
      await checking;

      final elapsed = Stopwatch()..start();
      await store.wipe();
      elapsed.stop();
      expect(elapsed.elapsed, lessThan(const Duration(milliseconds: 500)),
          reason: '查大小的那 800 毫秒在開 App 時就過了，刪帳號不用再等');
      expect(store.clearAlls, 0);
      expect(files.truncates, 0);
      expect(files.lengths, 1);
    });

    test('開好盒子、還在查檔案大小：登出、換帳號的清除與首頁讀取的存都不等它（不排在快照那一列裡，#236 主審第 1 輪 P2-2）', () async {
      final files = await reopenControlled();
      final store = _FlakyHiveStore(box);
      final length = files.holdNextLength();
      addTearDown(length.release);
      final checking = files.run(store.checkEmptyFile);
      await length.reached;

      const quick = Duration(milliseconds: 500);
      await store.clear().timeout(quick);
      expect(store.clearPending, isFalse);
      await store.write(_snapshot()).timeout(quick);
      expect(store.read(owner: 'user-1', now: _savedAt), isNotNull);
      await store.clear().timeout(quick);
      expect(box.isEmpty, isTrue);
      expect(files.lengths, 1);

      length.release();
      await checking;
      // 查的期間寫過、刪過：檔案裡有刪過的舊資料，刪帳號照樣整盒清。
      await store.wipe();
      expect(store.clearAlls, 1);
      expect(File(box.path!).lengthSync(), 0);
      expect(store.clearPending, isFalse);
    });

    test('查檔案大小讀到 0 之後、交回來之前，寫進一份又刪掉（交回來的 0 已經是舊的）：這一次查到的不算，刪帳號照樣整盒清（#236 主審第 1 輪 P2-2）', () async {
      final files = await reopenControlled();
      final store = _FlakyHiveStore(box);
      final result = files.holdNextLengthResult();
      addTearDown(result.release);
      final checking = files.run(store.checkEmptyFile);
      await result.reached;
      await store.write(_snapshot());
      await store.clear();
      expect(box.isEmpty, isTrue);
      final file = File(box.path!);
      expect(file.lengthSync(), greaterThan(0), reason: '刪過的舊資料還在檔案裡');
      result.release();
      await checking;

      await store.wipe();
      expect(store.clearAlls, 1, reason: '查的期間有寫、刪：交回來的 0 不算');
      expect(file.lengthSync(), 0);
      expect(store.clearPending, isFalse);
    });

    test('查檔案大小讀到 0 之後、交回來之前，寫檔寫進一些位元組才失敗（Hive 把記憶體還原成沒有鍵，位元組留在檔案裡）：這一次查到的不算，刪帳號照樣截成 0 位元組（#236 主審第 1 輪 P2-2）', () async {
      final files = await reopenControlled();
      final store = _FlakyHiveStore(box);
      final result = files.holdNextLengthResult();
      addTearDown(result.release);
      final checking = files.run(store.checkEmptyFile);
      await result.reached;
      files.failWritesAfterWriting = 1;
      await expectLater(store.write(_snapshot()), throwsA(anything));
      expect(box.isEmpty, isTrue, reason: '寫檔失敗：記憶體還原');
      final file = File(box.path!);
      expect(file.lengthSync(), greaterThan(0), reason: '寫進去的位元組留在檔案裡');
      result.release();
      await checking;

      await store.wipe();
      expect(store.clearAlls, 1, reason: '查的期間寫過（即使失敗）：交回來的 0 不算');
      expect(file.lengthSync(), 0);
      expect(store.clearPending, isFalse);
    });

    test('刪帳號碰上開盒那一次還沒查完：等它查完，不發新的查詢；查到 0 位元組就不截檔（#236 主審第 1 輪 P2-2，Bruce 2026-12-19 選定）', () async {
      final files = await reopenControlled();
      final store = _FlakyHiveStore(box);
      final length = files.holdNextLength();
      addTearDown(length.release);
      final checking = files.run(store.checkEmptyFile);
      await length.reached;

      var wiped = false;
      final wiping = files.run(store.wipe).then((_) => wiped = true);
      await Future<void>.delayed(const Duration(milliseconds: 300));
      expect(wiped, isFalse, reason: '等開盒那一次查完');
      expect(store.read(owner: 'user-1', now: _savedAt), isNull,
          reason: '確認清掉之前讀不到');
      length.release();
      await wiping.timeout(const Duration(seconds: 5));
      await checking;
      expect(files.lengths, 1, reason: '不發新的查詢');
      expect(store.clearAlls, 0, reason: '查到 0 位元組：不截檔');
      expect(files.truncates, 0);
      expect(store.clearPending, isFalse);
    });

    test('刪帳號碰上開盒那一次一直查不完：最多等到它的上限（1 秒，同 main 刪帳號時查檔案大小的上限），之後照樣整盒清（#236 主審第 1 輪 P2-2）', () async {
      final files = await reopenControlled();
      final store = _FlakyHiveStore(box);
      final length = files.holdNextLength();
      addTearDown(length.release);
      final elapsed = Stopwatch()..start();
      unawaited(files.run(store.checkEmptyFile));
      await length.reached;

      await files.run(store.wipe).timeout(const Duration(seconds: 5));
      elapsed.stop();
      expect(elapsed.elapsed,
          greaterThanOrEqualTo(kPracticeCircleFeedSnapshotFileCheckWait));
      expect(
        elapsed.elapsed,
        lessThan(
          kPracticeCircleFeedSnapshotFileCheckWait + const Duration(seconds: 2),
        ),
        reason: '最多等到查的上限（加 2 秒容差：CI 機器慢）',
      );
      expect(files.lengths, 1, reason: '不發新的查詢');
      expect(store.clearAlls, 1, reason: '等不到：不確定是空的，照樣整盒清');
      expect(store.clearPending, isFalse);
    });

    for (final failure in ['丟錯', '一直不回來']) {
      test('沒有鍵、檔案裡還有上一次刪過的舊位元組，開好盒子之後查檔案大小$failure：不記成空的，刪帳號照樣整盒清、截成 0 位元組，也不再查（第 2 輪開開關之前第 1 項，主審重現的那一種）', () async {
        // 上一次開 App：存過、清過。Hive 刪鍵只在後面補一筆「刪掉了」，舊的那一份（加密的）還在檔案裡。
        final previous = HivePracticeCircleFeedSnapshotStore(() => box);
        await previous.write(_snapshot());
        await previous.clear();
        // 這一次開 App。
        final files = await reopenControlled();
        expect(box.isEmpty, isTrue);
        final file = File(box.path!);
        expect(file.lengthSync(), greaterThan(0), reason: '舊的位元組還在');
        final store = _FlakyHiveStore(box);

        if (failure == '丟錯') {
          files.failLengths = 1;
          await files.run(store.checkEmptyFile);
        } else {
          final length = files.holdNextLength();
          addTearDown(length.release);
          final elapsed = Stopwatch()..start();
          await files
              .run(store.checkEmptyFile)
              .timeout(const Duration(seconds: 5));
          elapsed.stop();
          expect(length.isReached, isTrue);
          expect(elapsed.elapsed,
              greaterThanOrEqualTo(kPracticeCircleFeedSnapshotFileCheckWait),
              reason: '等到上限');
          expect(
            elapsed.elapsed,
            lessThan(
              kPracticeCircleFeedSnapshotFileCheckWait +
                  const Duration(seconds: 2),
            ),
            reason: '最多等 1 秒（加 2 秒容差：CI 機器慢）',
          );
        }
        expect(files.lengths, 1);

        await files.run(store.wipe).timeout(const Duration(seconds: 5));
        expect(store.clearAlls, 1, reason: '查不到不能當成空的');
        expect(file.lengthSync(), 0, reason: '舊的位元組截掉了');
        expect(files.lengths, 1, reason: '刪帳號不再查檔案大小');
        expect(store.clearPending, isFalse);
      });
    }

    for (final change in ['清除（刪掉快照與標記）', '讀到別的帳號的那一份、順手刪掉']) {
      test('查到空之後又$change：檔案裡有刪過的舊資料，之前的判斷作廢，刪帳號照樣整盒清（第 2 輪開開關之前第 2 項）', () async {
        final store = _FlakyHiveStore(box);
        await store.checkEmptyFile();
        await store.write(_snapshot());
        if (change.startsWith('清除')) {
          await store.clear();
        } else {
          expect(store.read(owner: 'user-2', now: _savedAt), isNull);
          await pumpEventQueue();
        }
        expect(box.isEmpty, isTrue);
        final file = File(box.path!);
        expect(file.lengthSync(), greaterThan(0));

        await store.wipe();
        expect(store.clearAlls, 1);
        expect(file.lengthSync(), 0);
        expect(store.clearPending, isFalse);
      });
    }

    test('查到空之後寫檔失敗（Hive 把記憶體還原成沒有鍵；檔案可能寫了一半）：之前的判斷作廢，刪帳號照樣整盒清', () async {
      final files = await reopenControlled();
      final store = _FlakyHiveStore(box);
      await files.run(store.checkEmptyFile);
      files.failWrites = 1;
      await expectLater(store.write(_snapshot()), throwsA(anything));
      expect(box.isEmpty, isTrue, reason: '寫檔失敗：記憶體還原');

      await store.wipe();
      expect(store.clearAlls, 1, reason: '寫過（即使失敗）就不算確定是空的');
      expect(store.clearPending, isFalse);
    });

    test('保險：查到空之後，盒子裡出現不是經由這個存取寫進去的一份，讀到別的帳號、順手刪掉：刪鍵也讓之前的判斷作廢，刪帳號照樣整盒清', () async {
      // 正式流程不會有這種情形：查到空之後，鍵只會經由這個存取的寫入回來（寫入已經作廢），
      // Hive 刪不存在的鍵也不寫檔。這裡繞過這個存取寫進一份，單獨釘住「刪鍵也作廢」。
      final store = _FlakyHiveStore(box);
      await store.checkEmptyFile();
      final other = HivePracticeCircleFeedSnapshotStore(() => box);
      await other.write(_snapshot());

      expect(store.read(owner: 'user-2', now: _savedAt), isNull);
      await pumpEventQueue();
      expect(box.isEmpty, isTrue, reason: '別的帳號的那一份刪掉了');
      final file = File(box.path!);
      expect(file.lengthSync(), greaterThan(0), reason: '刪鍵只補一筆「刪掉了」');

      await store.wipe();
      expect(store.clearAlls, 1);
      expect(file.lengthSync(), 0);
      expect(store.clearPending, isFalse);
    });

    test('整盒清成功之後記成空的：再清一次不再截檔；截檔失敗就不記（Hive 截檔失敗不清記憶體），下一次照樣整盒清', () async {
      final files = await reopenControlled();
      final store = _FlakyHiveStore(box);
      await store.write(_snapshot());

      final truncate = files.holdNextTruncate();
      final failing = store.wipe();
      await truncate.reached;
      truncate.fail();
      await expectLater(failing, throwsA(isA<FileSystemException>()));
      expect(store.clearPending, isTrue);
      expect(box.isNotEmpty, isTrue, reason: '截檔失敗：記憶體沒清');

      await store.wipe();
      expect(store.clearAlls, 2);
      expect(File(box.path!).lengthSync(), 0);
      expect(store.clearPending, isFalse);

      await store.wipe();
      expect(store.clearAlls, 2, reason: '整盒清成功之後確定是空的');
      expect(files.truncates, 2);
    });

    test('沒有鍵、只剩刪過的舊位元組，整盒清的截檔失敗：不記成空的，下一次照樣截檔', () async {
      final previous = HivePracticeCircleFeedSnapshotStore(() => box);
      await previous.write(_snapshot());
      await previous.clear();
      final files = await reopenControlled();
      expect(box.isEmpty, isTrue);
      final file = File(box.path!);
      final leftover = file.lengthSync();
      expect(leftover, greaterThan(0));
      final store = _FlakyHiveStore(box);

      final truncate = files.holdNextTruncate();
      final failing = store.wipe();
      await truncate.reached;
      truncate.fail();
      await expectLater(failing, throwsA(isA<FileSystemException>()));
      expect(file.lengthSync(), leftover, reason: '截檔失敗：舊的位元組還在');

      await store.wipe();
      expect(store.clearAlls, 2, reason: '截檔失敗不能當成已經空了');
      expect(file.lengthSync(), 0);
      expect(store.clearPending, isFalse);
    });

    test('沒有檔案的盒子（網頁版、只在記憶體裡的盒子，path 是 null）：沒有鍵就是空的，不查檔案大小、不整盒清；有鍵照樣整盒清（第 2 輪開開關之前第 1 項：跟「手機上查不到」分開）', () async {
      final memory = await Hive.openBox(
        'circle_feed_snapshot_memory_${DateTime.now().microsecondsSinceEpoch}',
        bytes: Uint8List(0),
      );
      addTearDown(memory.close);
      expect(memory.path, isNull);
      final store = _FlakyHiveStore(memory);
      await store.checkEmptyFile();
      await store.wipe();
      expect(store.clearAlls, 0);
      expect(store.clearPending, isFalse);

      await store.write(_snapshot());
      await store.clear();
      await store.wipe();
      expect(store.clearAlls, 0, reason: '刪掉的鍵不會留在檔案裡');

      await store.write(_snapshot());
      await store.wipe();
      expect(store.clearAlls, 1);
      expect(memory.isEmpty, isTrue);
    });

    test('刪帳號：鍵都刪掉了、檔案裡還留著刪過的舊資料（Hive 刪鍵只在後面補一筆「刪掉了」）：照樣整盒清，檔案截成 0 位元組', () async {
      final store = _FlakyHiveStore(box);
      await store.write(_snapshot());
      await store.clear();
      expect(box.isEmpty, isTrue);
      final file = File(box.path!);
      expect(file.lengthSync(), greaterThan(0), reason: '舊的那一份還在檔案裡');

      await store.wipe();
      expect(store.clearAlls, 1);
      expect(file.lengthSync(), 0);
      expect(store.clearPending, isFalse);
    });

    test('快照的盒子打不開：讀回 null、寫與刪丟出的錯交給呼叫端安靜處理；清除留著待確認', () async {
      final store = HivePracticeCircleFeedSnapshotStore(
        () => throw HiveError('box not open'),
      );
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      await expectLater(store.write(_snapshot()), throwsA(isA<HiveError>()));
      await expectLater(store.clear(), throwsA(isA<HiveError>()));
      await expectLater(store.wipe(), throwsA(isA<HiveError>()));
      expect(store.clearPending, isTrue);
      // 開盒後查檔案大小：只記一行，不往外丟。
      await expectLater(store.checkEmptyFile(), completes);
      // 首頁讀取用的包法：不往外丟。
      await practiceCircleFeedSnapshotQuietly(() => store.write(_snapshot()));
      await practiceCircleFeedSnapshotQuietly(store.clear);
      await pumpEventQueue();
    });

    test('靜音之後（clearAfterMute，PR-10b 之二）：手機上有那一份才記「下次開 App 先整盒清」；刪掉並確認',
        () async {
      var records = 0;
      final store = _NoteCapturingHiveStore(box, () async => records++);
      store.clearAfterMute();
      await _cleared(store);
      expect(store.notes, isEmpty, reason: '盒子是空的：不記');

      await store.write(_snapshot());
      store.clearAfterMute();
      expect(store.read(owner: 'user-1', now: _savedAt), isNull);
      await Future.wait(store.notes);
      expect(records, 1);
      await _cleared(store);
      expect(box.containsKey(_snapshotKey), isFalse);
      expect(box.containsKey(_pendingKey), isFalse);
    });

    for (final failure in ['丟錯', '一直不回來']) {
      test('靜音之後記「下次開 App 先整盒清」記不進去（$failure）：只記一行、不丟錯，最多等 1 秒；清除照樣在列裡做完',
          () async {
        final store = _NoteCapturingHiveStore(box, () async {
          if (failure == '丟錯') throw StateError('prefs write failed');
          await Completer<void>().future;
        });
        await store.write(_snapshot());
        final elapsed = Stopwatch()..start();
        store.clearAfterMute();
        await expectLater(store.notes.single, completes);
        elapsed.stop();
        if (failure == '一直不回來') {
          expect(
            elapsed.elapsed,
            greaterThanOrEqualTo(
                kPracticeCircleFeedSnapshotClearOnOpenNoteWait),
          );
          expect(
            elapsed.elapsed,
            lessThan(
              kPracticeCircleFeedSnapshotClearOnOpenNoteWait +
                  const Duration(seconds: 2),
            ),
            reason: '最多等 1 秒（加 2 秒容差：CI 機器慢）',
          );
        } else {
          expect(elapsed.elapsed,
              lessThan(kPracticeCircleFeedSnapshotClearOnOpenNoteWait));
        }
        await _cleared(store);
        expect(store.clearPending, isFalse);
        expect(box.containsKey(_snapshotKey), isFalse);
      });
    }
  });
}
