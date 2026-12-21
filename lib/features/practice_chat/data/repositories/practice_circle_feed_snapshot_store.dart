import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:hive_ce/hive_ce.dart';

import '../../domain/entities/practice_circle_feed.dart';
import '../../domain/entities/practice_moment_image.dart';
import 'practice_circle_feed_snapshot_file.dart';

// 「她們的動態」首頁存在手機上的那一份（載入優化規格 v2 第 4.1 節的 PR-10a）。
//
// 首頁＝「為你推薦」、不篩話題的第一頁。正式開啟或自動補查讀到了，而且 server 開著 `features.feedCache`
// （`MOMENT_CIRCLE_FEED_CACHE`，Bruce 選定沿用這個開關）時，存最多 20 則，24 小時內有效（Eric 2026-12-17，
// #224）。PR-10a 只存不畫；打開動態時先畫它、再換成新的一頁，在 PR-10b（`PracticeCircleFeedNotifier`）。
//
// - 存在自己的加密盒子（`AppConstants.practiceCircleFeedSnapshotBox`，跟其他盒子同一把金鑰），只放快照與待清除
//   標記，不跟 settings 共用（Bruce 2026-12-18 選定，#233 拆小之後主審的建議）：刪帳號整盒清掉這一盒，不跟
//   settings、usage 的整盒清除搶同一把寫入鎖。快照算練習室的資料：登出、換帳號（練習室資料關卡呼叫
//   `StorageService.clearPracticeRoomState`）都清；刪帳號（`StorageService.clearAll`）最後整盒清掉
//   （[PracticeCircleFeedSnapshotStore.wipe]），確定是空的盒子才不清（#234 主審第 1 輪 P1-2、第 2 輪開開關之前
//   第 1、2 項）。
// - 這一盒開不了、或過了 [kPracticeCircleFeedSnapshotOpenWait] 還沒開好，這一次開 App 就不用快照
//   （[UnavailablePracticeCircleFeedSnapshotStore]），照樣啟動（#234 主審第 1 輪 P1-1，Bruce 2026-12-18 選定）。
//   這一次有清除（登出、換帳號、刪帳號）時在 SharedPreferences 記一筆，下次開得了盒子先整盒清（#234 主審第 2 輪
//   開開關之前第 3 項，Bruce 2026-12-19 選定）。不記在 settings：不跟 settings 搶寫入鎖、不占 settings 的空間；
//   記不進去、等不到、回 false 也照樣算清掉，同 main（#236 主審第 1 輪 P1、第 2 輪開開關之前第 2 項，Bruce
//   2026-12-19 選定）。下次開 App 讀不出那一筆，當作有、照樣整盒清（#236 主審第 2 輪開開關之前第 1 項）。Android
//   的 SharedPreferences 寫入排同一條原生佇列，這一筆卡住會連帶卡住刪帳號、鍵盤隱私清理的寫入（#236 主審第 2 輪
//   P1，Eric 接受為已知風險，Android 上線之前要修）。
// - 只存 App 認得、畫得出來的欄位（[CirclePost.toJson]）：不存權杖、未讀數、私訊、你的分支與草稿；圖片只存
//   網址，圖照舊交給圖片快取。圖片網址不是公開網址的那一則不存（PR-10b，開開關之前第 2 點）。
// - 一台手機只留一份，記著是哪個帳號存的。讀的時候帳號不同、過期、手機時鐘往回調到存的時間之前、格式不對，
//   都當作沒有，並刪掉。
// - 靜音成功之後清掉這一份；手機上有的話，另外在 SharedPreferences 記「下次開 App 先整盒清」（PR-10b 之二，開開關
//   之前第 3 點，Bruce 2026-12-19 選定；[PracticeCircleFeedSnapshotStore.clearAfterMute]）。都在背景做，靜音送出
//   之前、拿到結果之後都不等它。畫面上這次在 App 裡靜音的照樣先拿掉（畫面疊的靜音）。

/// 快照多久內有效（規格 v2 第 4.1 節；Eric 2026-12-17 選定 24 小時，#224）。
const Duration kPracticeCircleFeedSnapshotTtl = Duration(hours: 24);

/// 最多存幾則：首頁的一頁（server 的 `CIRCLE_FEED_PAGE_SIZE`）。
const int kPracticeCircleFeedSnapshotMaxItems = 20;

/// 存檔格式的版本：之後改格式就換號，舊的一份讀到時當作沒有。
const int kPracticeCircleFeedSnapshotVersion = 1;

/// 快照在自己那一盒裡的鍵。
const String kPracticeCircleFeedSnapshotKey = 'practice_circle_feed_snapshot';

/// 「快照待清除」的標記（#233 主審第 1 輪）：要清的時候先記下，快照刪掉並確認之後才拿掉。標記在的時候快照一律不用、
/// 不寫：刪除失敗、清到一半 App 被收掉，下次開 App 照樣不用那一份，並且再清一次。
const String kPracticeCircleFeedSnapshotPendingClearKey =
    'practice_circle_feed_snapshot_pending_clear';

/// 刪帳號時清快照最多等多久（Bruce 2026-12-18 選定）：等不到、清不掉都不擋刪帳號接下來的步驟
/// （`StorageService.clearAll`）。
const Duration kPracticeCircleFeedSnapshotWipeWait = Duration(seconds: 3);

/// 開 App 時開快照的盒子最多等多久（#234 主審第 1 輪 P1-1，Bruce 2026-12-18 選定）：開不了或等不到，這一次開 App
/// 就不用快照，照樣往下啟動（`StorageService.openPracticeCircleFeedSnapshotBox`）。
const Duration kPracticeCircleFeedSnapshotOpenWait = Duration(seconds: 3);

/// 開好快照那一盒之後，看檔案大小最多等多久（[HivePracticeCircleFeedSnapshotStore.checkEmptyFile]；#234 主審第 1 輪
/// P1-2、第 2 輪開開關之前第 1、2 項）：等不到就不算確定是空的，刪帳號時照樣整盒清。刪帳號時不發新的查詢；碰上開盒
/// 那一次還沒查完，等它查完，最多也就是這麼久（同 main 刪帳號時查檔案大小的上限；#236 主審第 1 輪 P2-2）。
const Duration kPracticeCircleFeedSnapshotFileCheckWait = Duration(seconds: 1);

/// SharedPreferences 裡的一筆（#234 主審第 2 輪開開關之前第 3 項，Bruce 2026-12-19 選定）：某次開 App 快照的盒子
/// 開不了，那一次有清除（登出、換帳號、刪帳號，或首頁讀取說開關關了）；手機上萬一還留著之前的那一份，那一次清不到。
/// 下次開得了盒子先整盒清，確認清掉才拿掉這一筆（`StorageService.openPracticeCircleFeedSnapshotBox`）。
///
/// 靜音成功、手機上有那一份時也記這一筆（PR-10b 之二，Bruce 2026-12-19 選定；
/// [PracticeCircleFeedSnapshotStore.clearAfterMute]）：那一次的清除排在列裡，還沒輪到 App 就被收掉，或刪不掉，下次
/// 開 App 也先整盒清，不畫靜音之前那一份。記不進去只記一行，清除照樣在列裡做。
///
/// 存在 SharedPreferences，不在 Hive（#236 主審第 1 輪 P1、P2 第 1 項，Bruce 2026-12-19 選定；同刪帳號的重放標記
/// `AccountDeletionCleanup`）：記、拿掉這一筆不占 settings 的寫入鎖與空間，刪帳號清 settings、usage 不用等它；登出、
/// 刪帳號清 Hive 也不會把它清掉。記不進去、等不到（最多等 [kPracticeCircleFeedSnapshotClearOnOpenNoteWait]）、回
/// false 只記一行，那一次清除照樣算確認（同 main）。開盒時讀不出來當作有；拿掉回 false 只記一行，下次開 App 再清
/// （#236 主審第 2 輪開開關之前第 1、2 項，Bruce 2026-12-19 選定）。
///
/// Android 例外（#236 主審第 2 輪 P1，Eric 接受為已知風險，Android 上線之前要修）：SharedPreferences 的寫入在
/// Android 排同一條原生佇列，每一筆同步寫檔；這一筆寫進手機卡住時，Dart 這邊的等待上限取消不了它，排在後面的刪帳號
/// 重放標記與鍵盤隱私清理的寫入也跟著等。iOS（UserDefaults）、網頁版（localStorage）沒有這條佇列。
const String kPracticeCircleFeedSnapshotClearOnOpenKey =
    'practice_circle_feed_snapshot_clear_on_open_v1';

/// 記、讀 [kPracticeCircleFeedSnapshotClearOnOpenKey] 那一筆最多等多久（#236 主審第 1 輪 P1，Bruce 2026-12-19 選定）：
/// 記的時候等不到就當作沒記進去，照 main 的做法往下走；開盒讀的時候等不到就當作有，照樣整盒清（#236 主審第 2 輪開開關
/// 之前第 1 項，Bruce 2026-12-19 選定）。
const Duration kPracticeCircleFeedSnapshotClearOnOpenNoteWait =
    Duration(seconds: 1);

/// 快照裡可以留這一則嗎（PR-10b，開開關之前第 2 點，Bruce 2026-12-18 選定「只存確認是公開的網址」）：沒有圖片網址，
/// 或圖片網址確定是公開的。
bool practiceCircleSnapshotKeepsPost(CirclePost post) {
  final url = post.imageUrl;
  return url == null || isPracticeCircleSnapshotPublicImageUrl(url);
}

/// 公開的圖片網址：畫面認得（[resolveMomentImageUrl]：https、本 App 的 Supabase host），路徑是公開 bucket
/// （`/storage/v1/object/public/…`，server 組圖片網址的方式），而且不帶查詢字串、片段或帳密。簽章網址的權杖放在查詢
/// 字串裡（`/object/sign/…?token=`），之後 server 改回簽章網址，這裡就不認，權杖不會存進手機。
bool isPracticeCircleSnapshotPublicImageUrl(String url) {
  if (resolveMomentImageUrl(url) == null) return false;
  final uri = Uri.tryParse(url.trim());
  return uri != null &&
      uri.path.startsWith('/storage/v1/object/public/') &&
      !uri.hasQuery &&
      !uri.hasFragment &&
      uri.userInfo.isEmpty;
}

/// 手機上的首頁快照。
@immutable
class PracticeCircleFeedSnapshot {
  /// 圖片網址不是公開網址的那幾則先拿掉（[practiceCircleSnapshotKeepsPost]；存與讀都經過這裡）。超過
  /// [kPracticeCircleFeedSnapshotMaxItems] 則只留前面的，游標也不留：截掉的那幾則接不上游標，寧可當作到底，也不
  /// 跳過。拿掉的那幾則不影響游標：它們本來就在這一頁裡，游標接在這一頁之後。
  factory PracticeCircleFeedSnapshot({
    required String owner,
    required DateTime savedAt,
    required List<CirclePost> items,
    String? nextCursor,
    List<CircleTrendingTopic> trending = const <CircleTrendingTopic>[],
    required CircleFeatures features,
  }) {
    final kept = items.where(practiceCircleSnapshotKeepsPost).toList();
    final truncated = kept.length > kPracticeCircleFeedSnapshotMaxItems;
    return PracticeCircleFeedSnapshot._(
      owner: owner,
      savedAt: savedAt.toUtc(),
      items: List.unmodifiable(kept.take(kPracticeCircleFeedSnapshotMaxItems)),
      nextCursor: truncated ? null : nextCursor,
      trending: List.unmodifiable(trending),
      features: features,
    );
  }

  const PracticeCircleFeedSnapshot._({
    required this.owner,
    required this.savedAt,
    required this.items,
    required this.nextCursor,
    required this.trending,
    required this.features,
  });

  /// 哪個帳號存的。
  final String owner;

  /// 什麼時候存的（UTC）。
  final DateTime savedAt;
  final List<CirclePost> items;
  final String? nextCursor;
  final List<CircleTrendingTopic> trending;
  final CircleFeatures features;

  /// 給 [owner] 用、在 [now] 還有效：同一個帳號，存了不超過 [kPracticeCircleFeedSnapshotTtl]（剛好 24 小時還算）。
  /// 手機時鐘往回調到存的時間之前，也當作過期（同 `PracticeCircleAvailabilityMemo`）。
  bool usableBy(String owner, {required DateTime now}) {
    if (owner != this.owner) return false;
    final age = now.toUtc().difference(savedAt);
    return !age.isNegative && age <= kPracticeCircleFeedSnapshotTtl;
  }
}

/// 快照 → 手機上存的字串。
String encodePracticeCircleFeedSnapshot(PracticeCircleFeedSnapshot snapshot) =>
    jsonEncode({
      'v': kPracticeCircleFeedSnapshotVersion,
      'owner': snapshot.owner,
      'savedAt': snapshot.savedAt.millisecondsSinceEpoch,
      'items': [for (final post in snapshot.items) post.toJson()],
      'nextCursor': snapshot.nextCursor,
      'trending': [for (final topic in snapshot.trending) topic.toJson()],
      'features': snapshot.features.toJson(),
    });

/// 手機上存的字串 → 快照；格式不對、版本不同、沒有一則讀得出來（含圖片網址都不是公開的）、開關不是開的，都回 null。
/// 不看帳號與時間（[PracticeCircleFeedSnapshot.usableBy] 看）。每一則照 server 回應的規則讀（[CircleFeedPage.fromJson]：
/// 壞掉的一則只丟那一則，同一個鍵只留第一則）。
PracticeCircleFeedSnapshot? decodePracticeCircleFeedSnapshot(Object? raw) {
  if (raw is! String) return null;
  try {
    final decoded = jsonDecode(raw);
    if (decoded is! Map) return null;
    if (decoded['v'] != kPracticeCircleFeedSnapshotVersion) return null;
    final owner = decoded['owner'];
    final savedAtMs = decoded['savedAt'];
    if (owner is! String || owner.trim().isEmpty || savedAtMs is! int) {
      return null;
    }
    final page = CircleFeedPage.fromJson({
      'items': decoded['items'],
      'nextCursor': decoded['nextCursor'],
      'trending': decoded['trending'],
      'features': decoded['features'],
    });
    if (page == null || page.items.isEmpty || !page.features.feedCache) {
      return null;
    }
    final snapshot = PracticeCircleFeedSnapshot(
      owner: owner,
      savedAt: DateTime.fromMillisecondsSinceEpoch(savedAtMs, isUtc: true),
      items: page.items,
      nextCursor: page.nextCursor,
      trending: page.trending,
      features: page.features,
    );
    return snapshot.items.isEmpty ? null : snapshot;
  } catch (_) {
    // 損毀：當作沒有。
    return null;
  }
}

/// 首頁快照的存取。一台手機只有一份，另外有一個「待清除」的標記。
///
/// 刪除可能失敗、還沒寫完也可能被別的存取插隊：舊的一份不能因此留著被用，也不能留在下一個帳號的手機上
/// （#233 主審第 1 輪）。所以：
///
/// - 存、刪一律排成一列，一次做一個（[_enqueue]）。要不要寫在排進去的同一段同步程式裡決定；之後才要求的清除一定
///   排在它後面，清除做完時，清除之前決定要寫的那一份不會還在。
/// - 清除（[clear]）：先記「待清除」標記，刪快照，確認不在了，再拿掉標記、確認不在（[_settle]）。確認之前 [read]
///   一律回 null、[write] 不做；之後每一次讀、寫、清都會再試一次。標記存在手機上：刪除失敗、清到一半 App 被收掉，
///   下次開 App 讀到標記照樣不用那一份，並且再清一次。
/// - 手機上什麼都沒有時，清除不寫檔：開關關著的時候，首頁每次讀取都會要求清除。
/// - 帳號清理（[hold]）期間不准寫；期間送出的首頁讀取，回來也不寫。
/// - 刪帳號（[wipe]）整盒清掉，也排在同一列：單鍵刪除的交易不會跨過整盒清除，寫檔失敗時被 Hive 還原回記憶體
///   （#233 拆小之後主審的第 1 項）。確定是空的盒子（沒有鍵，檔案也確定是 0 位元組）才不清，直接算確認（#234 主審
///   第 1 輪 P1-2）：開關沒開過的手機，刪帳號不多一次整盒清除。不確定（查不到、等不到）就照樣整盒清（第 2 輪開開關
///   之前第 1、2 項）。
/// - 這一次開 App 看不到盒子時（[UnavailablePracticeCircleFeedSnapshotStore]），清除記到下次開得了盒子再清
///   （[recordClearForNextOpen]）；記不進去、等不到、回 false 也照樣算確認（#236 主審第 1 輪 P1、第 2 輪開開關之前
///   第 2 項）。
/// - 靜音成功之後（[clearAfterMute]，PR-10b 之二）：清掉；手機上有那一份時，另外記「下次開 App 先整盒清」。
abstract class PracticeCircleFeedSnapshotStore {
  int _generation = 0;
  int _holds = 0;
  int _requested = 0;
  int _confirmed = 0;
  Future<void> _tail = Future<void>.value();

  /// 快照的世代：每次要求清除、擋住寫入、放開都加一。首頁讀取送出前記下來，回來時變了就不寫：等的期間 server 說
  /// 開關關了、或清過練習室資料，路上那一份不能再寫回去。登出、換帳號另外由練習室資料的世代與資料關卡擋
  /// （`PracticeLocalDataFence`）。
  int get generation => _generation;

  /// 有清除還沒確認清掉（上一次開 App 留下的標記，讀到或寫到時才算進來）。
  bool get clearPending => _confirmed < _requested;

  /// [owner] 在 [now] 能用的那一份；沒有就回 null。有清除還沒確認、或正在擋（[hold]：帳號清理、要靜音卻不知道成功
  /// 了沒有）時一律回 null。
  /// 手機上那一份不能給 [owner] 用（別的帳號的、過期、時鐘往回調、格式不對）時順手刪掉讀到的那一份：不屬於這個
  /// 帳號、也不會再用。這不算清除，不擋路上的讀取存新的一份；刪不掉就算了，下次讀照樣不給。
  PracticeCircleFeedSnapshot? read({
    required String owner,
    required DateTime now,
  }) {
    if (_holds > 0) return null;
    final Object? raw;
    final bool marked;
    try {
      raw = readRaw(kPracticeCircleFeedSnapshotKey);
      marked = readRaw(kPracticeCircleFeedSnapshotPendingClearKey) != null;
    } catch (error) {
      debugPrint('Practice circle feed snapshot: read failed: $error');
      return null;
    }
    if (marked || clearPending) {
      _retry();
      return null;
    }
    if (raw == null) return null;
    final Object rejected = raw;
    final snapshot = decodePracticeCircleFeedSnapshot(rejected);
    if (snapshot != null && snapshot.usableBy(owner, now: now)) {
      return snapshot;
    }
    unawaited(practiceCircleFeedSnapshotQuietly(
      () => _enqueue(() => _discard(rejected)),
    ));
    return null;
  }

  /// 存這一份（蓋掉手機上原本的）。正在擋寫入時不存。有清除還沒確認時不存，再試一次清除。排隊的期間要求了清除也
  /// 不存（那個清除排在後面）。手機上有上一次開 App 留下的標記：先清完，這次不存，下一次讀到再存。
  Future<void> write(PracticeCircleFeedSnapshot snapshot) {
    if (_holds > 0) return Future<void>.value();
    if (clearPending) {
      _retry();
      return Future<void>.value();
    }
    final decidedAt = _generation;
    final encoded = encodePracticeCircleFeedSnapshot(snapshot);
    return _enqueue(() async {
      if (_generation != decidedAt || clearPending) return;
      if (readRaw(kPracticeCircleFeedSnapshotPendingClearKey) != null) {
        _requested++;
        await _settle();
        return;
      }
      await putRaw(kPracticeCircleFeedSnapshotKey, encoded);
    });
  }

  /// 整份清掉並確認：server 說開關關了、生活圈不可用、補查說不支援、帳號清理。一開始、在任何 await 之前就把 [generation]
  /// 加一、記下要清。確認不了（刪除失敗、儲存打不開）時丟錯，清除留著待確認。
  Future<void> clear() {
    _generation++;
    _requested++;
    return _enqueue(_settle);
  }

  /// 整盒清掉並確認：刪帳號（`StorageService.clearAll`）的最後一步（Bruce 2026-12-18 選定），以及上一次開 App
  /// 盒子開不了、那一次有清除時，這一次開好盒子的第一件事（[kPracticeCircleFeedSnapshotClearOnOpenKey]）。
  ///
  /// 一開始、在任何 await 之前就把 [generation] 加一、記下要清（同 [clear]）：確認清掉之前 [read] 一律回 null、
  /// [write] 不做。排在同一列裡跑：排在前面的存取做完（成功，或寫檔失敗被 Hive 還原）才整盒清，之後才要求的排在
  /// 後面，所以不會有單鍵刪除的交易跨過整盒清除。輪到它時先看盒子是不是確定是空的（[storesNothing]）：是就直接算
  /// 確認，不整盒清（#234 主審第 1 輪 P1-2，Bruce 2026-12-18 選定）。不確定就當成不是空的（第 2 輪開開關之前第 1
  /// 項）：手機上有快照、還沒有標記時先記待清除標記（記不進去也照樣整盒清），再整盒清掉，確認兩個鍵都不在才算確認。
  /// 確認不了時丟錯，清除留著待確認：之後每一次讀、寫、清都再試，登出時練習室資料關卡也會再清一次。
  ///
  /// 這裡不設等待上限，由呼叫端決定等多久（刪帳號最多等 [kPracticeCircleFeedSnapshotWipeWait]）；呼叫端不等了，
  /// 這一次照樣排著，前面的存取做完就清。
  Future<void> wipe() {
    _generation++;
    _requested++;
    return _enqueue(_wipeAndConfirm);
  }

  /// 擋住讀寫（[read] 回 null、[write] 不存。帳號清理用：`StorageService.clearPracticeRoomState`、刪帳號的
  /// `StorageService.clearAll`；要靜音卻不知道成功了沒有時，這次開 App 都擋、不放開，
  /// `PracticeCircleModerationNotifier.setMuted`）：呼叫回傳的函式放開。擋住與放開時 [generation] 都加一：擋住之前、
  /// 擋住期間送出的首頁讀取，回來都不寫。可以疊；放開要每一個都放開。
  void Function() hold() {
    _holds++;
    _generation++;
    var released = false;
    return () {
      if (released) return;
      released = true;
      _generation++;
      _holds--;
    };
  }

  /// 靜音成功之後（PR-10b 之二，規格 v2 第 4.1 節開開關之前第 3 點；Bruce 2026-12-19 選定「背景清快照＋記『下次先
  /// 清』」；要靜音卻不知道成功了沒有也呼叫，`PracticeCircleModerationNotifier.setMuted`）：手機上那一份是靜音之前存
  /// 的，可能有剛靜音的帳號或話題。這一次開 App 畫面疊得掉，重開 App 就沒有疊的了。
  ///
  /// - 清掉（[clear]）：一開始、在任何 await 之前，[read] 就回 null、路上的首頁讀取不寫；排在列裡刪掉並確認。
  /// - 手機上有那一份時，另外記「下次開 App 先整盒清」（[noteClearOnNextOpen]，不排在列裡）：清除排在很慢的存取後面、
  ///   還沒輪到 App 就被收掉，或刪不掉，下次開 App 也先整盒清，不畫靜音之前那一份（#233 主審第 2 輪的第 2 個問題）。
  ///   讀不出來（不知道有沒有）也記。手機上什麼都沒有（開關沒開過，或關著時讀首頁就清掉了）就不記：開關關著時不多寫
  ///   手機。
  ///
  /// 都在背景做，不丟錯、不回傳要等的東西：靜音送出之前不等，拿到結果之後也不等（#233 主審第 2 輪的第 1 個問題）。
  void clearAfterMute() {
    bool stored;
    try {
      stored = readRaw(kPracticeCircleFeedSnapshotKey) != null;
    } catch (error) {
      debugPrint('Practice circle feed snapshot: read failed: $error');
      stored = true;
    }
    unawaited(practiceCircleFeedSnapshotQuietly(clear));
    if (!stored) return;
    final noted = noteClearOnNextOpen();
    if (noted != null) unawaited(noted);
  }

  /// 手機上存的那一個值（沒有是 null）。[key] 是 [kPracticeCircleFeedSnapshotKey] 或
  /// [kPracticeCircleFeedSnapshotPendingClearKey]。
  @protected
  Object? readRaw(String key);

  @protected
  Future<void> putRaw(String key, Object value);

  @protected
  Future<void> deleteRaw(String key);

  /// 整盒清掉（快照與待清除標記一起）。
  @protected
  Future<void> clearAllRaw();

  /// 盒子確定什麼都沒有：沒有任何鍵，存檔的地方也確定沒有刪過的舊資料（[wipe] 看這個決定要不要整盒清）。不確定就回
  /// false（照樣整盒清）；不在這裡發新的檔案查詢（#234 主審第 2 輪開開關之前第 2 項：刪帳號不為了判斷空盒多等），
  /// 開盒那一次還沒查完時等它（有上限，#236 主審第 1 輪 P2-2）。只在列裡呼叫：排在前面的存取都做完了，看到的就是
  /// 手機上真的有的。
  @protected
  Future<bool> storesNothing();

  /// 這一次開 App 看不到盒子時，把清除記到下次開得了盒子再清（[UnavailablePracticeCircleFeedSnapshotStore]；#234 主審
  /// 第 2 輪開開關之前第 3 項）。看得到盒子的版本回 null（沒有要記的）。在列裡、確認清掉之前呼叫；回傳的那一個不丟錯、
  /// 有等待上限（記不進去、等不到、回 false 照樣算確認，#236 主審第 1 輪 P1、第 2 輪開開關之前第 2 項）。
  @protected
  Future<void>? recordClearForNextOpen() => null;

  /// 記「下次開 App 先整盒清」（[clearAfterMute] 用；`StorageService` 記在 SharedPreferences，跟
  /// [recordClearForNextOpen] 記的是同一筆）。回傳的那一個不丟錯、有等待上限。沒有地方記的版本回 null：記憶體版本；
  /// 這一次看不到盒子的版本也不用，它讀不到手機上那一份，清除本來就會記（[recordClearForNextOpen]）。
  @protected
  Future<void>? noteClearOnNextOpen() => null;

  /// 排在目前最後一個存取之後；前一個失敗不影響下一個。
  Future<void> _enqueue(Future<void> Function() op) {
    final done = _tail.then((_) => op());
    _tail = done.then<void>((_) {}, onError: (Object _) {});
    return done;
  }

  /// 還沒確認清掉：再排一次（失敗只記一行）。上一次開 App 留下的標記，到這裡才算進要清的。
  void _retry() {
    if (!clearPending) _requested++;
    unawaited(practiceCircleFeedSnapshotQuietly(() => _enqueue(_settle)));
  }

  /// 清掉並確認：先記標記，刪快照、確認不在，再拿掉標記、確認不在。排在列裡跑：排在前面的存取都做完了（成功或被
  /// 儲存還原），這時讀到的就是手機上真的有的。
  Future<void> _settle() async {
    final target = _requested;
    final marked = readRaw(kPracticeCircleFeedSnapshotPendingClearKey) != null;
    if (target <= _confirmed && !marked) return;
    if (readRaw(kPracticeCircleFeedSnapshotKey) != null) {
      if (!marked) {
        await putRaw(kPracticeCircleFeedSnapshotPendingClearKey, true);
      }
      await deleteRaw(kPracticeCircleFeedSnapshotKey);
      if (readRaw(kPracticeCircleFeedSnapshotKey) != null) {
        throw StateError('practice circle feed snapshot still stored');
      }
    }
    if (readRaw(kPracticeCircleFeedSnapshotPendingClearKey) != null) {
      await deleteRaw(kPracticeCircleFeedSnapshotPendingClearKey);
      if (readRaw(kPracticeCircleFeedSnapshotPendingClearKey) != null) {
        throw StateError(
            'practice circle feed snapshot pending clear still stored');
      }
    }
    final deferred = recordClearForNextOpen();
    if (deferred != null) await deferred;
    if (target > _confirmed) _confirmed = target;
  }

  /// [wipe] 在列裡做的事：盒子確定是空的就直接算確認，不整盒清（#234 主審第 1 輪 P1-2：開關沒開過的手機，刪帳號
  /// 不多一次截檔，截檔卡住時也不會讓刪帳號多等、讓之後的清除排在後面等）。不確定是空的：有快照、還沒有標記時先記
  /// 標記（記不進去只記一行），整盒清掉，確認兩個鍵都不在。
  Future<void> _wipeAndConfirm() async {
    final target = _requested;
    if (await storesNothing()) {
      final deferred = recordClearForNextOpen();
      if (deferred != null) await deferred;
      if (target > _confirmed) _confirmed = target;
      return;
    }
    if (readRaw(kPracticeCircleFeedSnapshotKey) != null &&
        readRaw(kPracticeCircleFeedSnapshotPendingClearKey) == null) {
      try {
        await putRaw(kPracticeCircleFeedSnapshotPendingClearKey, true);
      } catch (error) {
        debugPrint(
          'Practice circle feed snapshot: pending clear mark failed: $error',
        );
      }
    }
    await clearAllRaw();
    if (readRaw(kPracticeCircleFeedSnapshotKey) != null ||
        readRaw(kPracticeCircleFeedSnapshotPendingClearKey) != null) {
      throw StateError('practice circle feed snapshot box still has entries');
    }
    if (target > _confirmed) _confirmed = target;
  }

  /// 刪掉 [read] 不要的那一份；手機上已經換成別的（排在前面的新的一份寫好了）就不動。
  Future<void> _discard(Object raw) async {
    if (readRaw(kPracticeCircleFeedSnapshotKey) == raw) {
      await deleteRaw(kPracticeCircleFeedSnapshotKey);
    }
  }
}

/// 存、刪失敗只記一行，不往外丟：快照只是加速，存不進去、刪不掉都不能影響畫面與首頁讀取的結果。
Future<void> practiceCircleFeedSnapshotQuietly(
  Future<void> Function() action,
) async {
  try {
    await action();
  } catch (error) {
    debugPrint('Practice circle feed snapshot: $error');
  }
}

/// 測試／沒有手機儲存的情境用的記憶體版本：存的也是同一個字串，讀的規則一樣。
class InMemoryPracticeCircleFeedSnapshotStore
    extends PracticeCircleFeedSnapshotStore {
  InMemoryPracticeCircleFeedSnapshotStore([this.encoded, this.pendingClear]);

  /// 手機上那一份的字串；測試可以直接看或塞壞掉的值。
  Object? encoded;

  /// 「待清除」的標記。
  Object? pendingClear;

  @override
  Object? readRaw(String key) =>
      key == kPracticeCircleFeedSnapshotKey ? encoded : pendingClear;

  @override
  Future<void> putRaw(String key, Object value) async {
    if (key == kPracticeCircleFeedSnapshotKey) {
      encoded = value;
    } else {
      pendingClear = value;
    }
  }

  @override
  Future<void> deleteRaw(String key) async {
    if (key == kPracticeCircleFeedSnapshotKey) {
      encoded = null;
    } else {
      pendingClear = null;
    }
  }

  @override
  Future<void> clearAllRaw() async {
    encoded = null;
    pendingClear = null;
  }

  @override
  Future<bool> storesNothing() async => encoded == null && pendingClear == null;
}

/// 這一次開 App 快照的盒子用不了（#234 主審第 1 輪 P1-1，Bruce 2026-12-18 選定）：開不了（重試、刪掉重建都失敗），
/// 或過了 [kPracticeCircleFeedSnapshotOpenWait] 還沒開好。什麼都不存、讀不到；清除與刪帳號的整盒清除這一次清不到
/// 盒子，記下「下次開得了先整盒清」（[recordClearForNextOpen]，記在 SharedPreferences）就算確認：登出、換帳號不會
/// 因為開不了盒子，讓練習室一直清理失敗。記不進去、等不到、回 false 也算確認（#236 主審第 1 輪 P1、第 2 輪開開關之前
/// 第 2 項，同 main）。
///
/// 這一次開 App 誰都讀不到那個盒子。手機上萬一還留著之前的那一份：這一次有清除、記進去了，下次開得了盒子先整盒清，
/// 清掉之前讀不到（#234 主審第 2 輪開開關之前第 3 項，Bruce 2026-12-19 選定：同一個帳號 24 小時內再登入，也不會讀到
/// 自己登出前那一份）；沒記進去，下次照 main 的規則（同一個帳號 24 小時內再登入讀得到自己登出前那一份，開開關之前
/// 要修）。這一次沒有清除，讀的時候照樣先看待清除標記，再核對帳號與有效期限（[PracticeCircleFeedSnapshotStore.read]）。
class UnavailablePracticeCircleFeedSnapshotStore
    extends PracticeCircleFeedSnapshotStore {
  /// [recordClearForNextOpen]：記下「下次開得了盒子先整盒清」（`StorageService` 記在 SharedPreferences）。沒給（測試）
  /// 就不記。
  UnavailablePracticeCircleFeedSnapshotStore({
    Future<void> Function()? recordClearForNextOpen,
  }) : _recordClearForNextOpen = recordClearForNextOpen;

  final Future<void> Function()? _recordClearForNextOpen;

  /// 最多等 [kPracticeCircleFeedSnapshotClearOnOpenNoteWait]；記不進去、等不到、回 false 只記一行，不丟錯：那一次清除
  /// 照樣算確認（#236 主審第 1 輪 P1、第 2 輪開開關之前第 2 項，Bruce 2026-12-19 選定，同 main）。
  @override
  Future<void>? recordClearForNextOpen() {
    final record = _recordClearForNextOpen;
    if (record == null) return null;
    return practiceCircleFeedSnapshotQuietly(
      () => record().timeout(kPracticeCircleFeedSnapshotClearOnOpenNoteWait),
    );
  }

  @override
  Object? readRaw(String key) => null;

  @override
  Future<void> putRaw(String key, Object value) async {}

  @override
  Future<void> deleteRaw(String key) async {}

  @override
  Future<void> clearAllRaw() async {}

  @override
  Future<bool> storesNothing() async => true;
}

/// 正式版本：以 JSON 字串存進快照自己的加密盒子（`AppConstants.practiceCircleFeedSnapshotBox`）。整個 App 共用一份
/// （`StorageService.practiceCircleFeedSnapshots`），帳號清理（`StorageService.clearPracticeRoomState`、
/// `StorageService.clearAll`）與首頁讀取排同一列。
class HivePracticeCircleFeedSnapshotStore
    extends PracticeCircleFeedSnapshotStore {
  /// [noteClearOnNextOpen]：記下「下次開 App 先整盒清」（`StorageService` 記在 SharedPreferences），只有靜音之後用
  /// （[clearAfterMute]，PR-10b 之二）；登出、換帳號、刪帳號的清除照樣直接清這一盒，不記。沒給（測試）就不記。
  HivePracticeCircleFeedSnapshotStore(
    this._box, {
    Future<void> Function()? noteClearOnNextOpen,
  }) : _noteClearOnNextOpen = noteClearOnNextOpen;

  /// 用的時候才拿 box（同 `HivePracticePendingDrawStore`）：沒開這個盒子的環境（測試）只是讀寫失敗。
  final Box Function() _box;

  final Future<void> Function()? _noteClearOnNextOpen;

  /// 最多等 [kPracticeCircleFeedSnapshotClearOnOpenNoteWait]；記不進去、等不到、回 false 只記一行，不丟錯（同
  /// [UnavailablePracticeCircleFeedSnapshotStore.recordClearForNextOpen]）。
  @override
  Future<void>? noteClearOnNextOpen() {
    final note = _noteClearOnNextOpen;
    if (note == null) return null;
    return practiceCircleFeedSnapshotQuietly(
      () => note().timeout(kPracticeCircleFeedSnapshotClearOnOpenNoteWait),
    );
  }

  static const String storageKey = kPracticeCircleFeedSnapshotKey;
  static const String pendingClearKey =
      kPracticeCircleFeedSnapshotPendingClearKey;

  /// 這一盒的檔案確定是 0 位元組（#234 主審第 2 輪開開關之前第 1、2 項）：開好盒子之後查到（[checkEmptyFile]），
  /// 或整盒清成功之後（Hive 截檔成功才清記憶體）。寫、刪、整盒清一開始就作廢：檔案可能變了。
  bool _fileKnownEmpty = false;

  /// 寫、刪、整盒清開始過幾次：[checkEmptyFile] 查的期間有變動，那一次查到的就不算（#236 主審第 1 輪 P2-2）。
  int _changes = 0;

  /// 開好盒子之後那一次查檔案大小（[checkEmptyFile]）；沒查過是 null。
  Future<void>? _fileCheck;

  @override
  Object? readRaw(String key) => _box().get(key);

  @override
  Future<void> putRaw(String key, Object value) async {
    _changes++;
    _fileKnownEmpty = false;
    await _box().put(key, value);
  }

  @override
  Future<void> deleteRaw(String key) async {
    _changes++;
    _fileKnownEmpty = false;
    await _box().delete(key);
  }

  @override
  Future<void> clearAllRaw() async {
    _changes++;
    _fileKnownEmpty = false;
    await _box().clear();
    _fileKnownEmpty = true;
  }

  /// 開好盒子之後查一次（`StorageService.openPracticeCircleFeedSnapshotBox`；#234 主審第 2 輪開開關之前第 2 項）：
  /// 盒子沒有鍵、檔案是 0 位元組，就記下「確定是空的」。最多等 [kPracticeCircleFeedSnapshotFileCheckWait]；查不到、
  /// 等不到就不記，刪帳號時照樣整盒清。不丟錯。
  ///
  /// 不排在快照那一列裡（#236 主審第 1 輪 P2-2，Bruce 2026-12-19 選定）：登出、換帳號的清除與首頁讀取不直接等它。
  /// 例外：這一次開 App 要先整盒清時（有「下次先清」的註記，或讀不出來），整盒清在那一列裡等它查完，排在後面的
  /// 登出、換帳號的清除間接等它，最多到上面的上限（#236 主審第 2 輪）；查不到就照樣截檔，截檔沒有上限（#237 主審
  /// 第 1 輪 P2，Eric 接受為已知風險）。
  /// 查的期間有寫、刪、整盒清開始（[_changes] 變了），這一次查到的就不算：檔案可能變了。刪帳號的整盒清碰上還沒查完，
  /// 等它查完再決定（[storesNothing]）。
  ///
  /// 開關沒開過的手機從來沒寫過這一盒：開 App 時查一次，刪帳號就不用等新的查詢，也不截檔。
  Future<void> checkEmptyFile() => _fileCheck = _checkEmptyFile();

  Future<void> _checkEmptyFile() async {
    try {
      final box = _box();
      if (box.isNotEmpty) return;
      final path = box.path;
      if (path == null) return;
      final changes = _changes;
      final length = await practiceCircleFeedSnapshotFileLength(path).timeout(
        kPracticeCircleFeedSnapshotFileCheckWait,
        onTimeout: () => null,
      );
      if (length == 0 && _changes == changes && box.isEmpty) {
        _fileKnownEmpty = true;
      }
    } catch (error) {
      debugPrint('Practice circle feed snapshot: empty file check: $error');
    }
  }

  /// 盒子裡沒有任何鍵，而且檔案確定是 0 位元組（#234 主審第 1 輪 P1-2；第 2 輪開開關之前第 1、2 項）。Hive 刪鍵只在
  /// 檔案後面補一筆「刪掉了」，舊的那一份（加密的）還留在檔案裡，整盒清才會截掉：所以記憶體空了還要看檔案。
  ///
  /// - 網頁版沒有檔案（`path` 是 null）：刪掉的鍵不會留在檔案裡，沒有鍵就是空的。
  /// - 手機上看記下的結果（[checkEmptyFile]、整盒清成功），不發新的查詢。開好盒子那一次還沒查完就等它查完（#236
  ///   主審第 1 輪 P2-2，Bruce 2026-12-19 選定：才不會多截一次空檔），最多到它的上限
  ///   [kPracticeCircleFeedSnapshotFileCheckWait]，不比 main 刪帳號時查檔案大小久。查不到、等不到、還沒查、查過之後
  ///   又寫過或刪過，都當成檔案裡可能還留著舊的，照樣整盒清。
  @override
  Future<bool> storesNothing() async {
    final box = _box();
    if (box.isNotEmpty) return false;
    if (box.path == null) return true;
    final checking = _fileCheck;
    if (checking != null) await checking;
    return _fileKnownEmpty && box.isEmpty;
  }
}
