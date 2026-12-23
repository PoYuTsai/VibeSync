import 'dart:async';

import 'package:flutter/foundation.dart'
    show debugPrint, kIsWeb, visibleForTesting;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:hive_ce_flutter/hive_ce_flutter.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../features/coach_chat/domain/entities/coach_chat_result.dart';
import '../../features/coach_chat/domain/entities/unified_coach_result.dart';
import '../../features/coach_follow_up/domain/entities/coach_follow_up_result.dart';
import '../../features/analysis_history/domain/entities/analysis_history_event.dart';
import '../../features/analysis_history/data/repositories/analysis_history_repository_impl.dart';
import '../../features/analysis/data/services/guide_v3_card_refine_store.dart';
import '../../features/coaching_memory/domain/entities/coaching_outcome_event.dart';
import '../../features/conversation/domain/entities/conversation.dart';
import '../../features/practice_chat/data/repositories/practice_circle_feed_snapshot_store.dart';
import '../../features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import '../../features/practice_chat/data/repositories/practice_guide_repository.dart';
import '../../features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import '../../features/practice_chat/data/repositories/practice_pending_draw_store.dart';
import '../../features/practice_chat/data/repositories/practice_pending_first_send_store.dart';
import '../../features/practice_chat/data/repositories/practice_pending_hint_store.dart';
import '../../features/practice_chat/data/services/practice_data_gate.dart';
import '../../features/practice_chat/domain/entities/practice_session.dart';
import '../../features/partner/data/repositories/partner_repository.dart';
import '../../features/partner/data/services/partner_migration_service.dart';
import '../../features/partner/domain/entities/partner.dart';
import '../../features/user_profile/domain/entities/partner_data_quality_state.dart';
import '../../features/user_profile/domain/entities/partner_style_override.dart';
import '../../features/user_profile/domain/entities/user_profile.dart';
import '../../hive_registrar.g.dart';
import '../constants/app_constants.dart';
import 'conversation_box_backup.dart';

class StorageService {
  static const _encryptionKeyName = 'vibesync_encryption_key';
  static final _secureStorage = const FlutterSecureStorage();

  /// 本機資料的世代：清掉帳號的本機資料（[clearAll]、[clearGuideV3CardRefineRecords]）時，一開始、在任何 await
  /// 之前就加一。還在跑的舊工作（任務卡「再調一下」）在每次寫入前核對它，清理開始之後就不再把資料寫回去
  /// （#128 程式主審第 2 輪 P2-3）。
  static int _localDataEpoch = 0;
  static int get localDataEpoch => _localDataEpoch;

  /// 練習室本機資料的世代：清練習室的資料（[clearPracticeRoomState]、[clearAll]）時，一開始、在任何 await 之前
  /// 就加一。還在路上的舊聊天控制器核對它，清理開始之後就不再讀寫手機（`PracticeLocalDataFence`，#174）。
  /// 跟 [localDataEpoch] 分開：登出清練習室不會讓下一個帳號剛開始的任務卡微調被當成過期（#176 主審第 1 輪）。
  static int _practiceDataEpoch = 0;
  static int get practiceDataEpoch => _practiceDataEpoch;

  static Future<void> initialize() async {
    await Hive.initFlutter();

    // Register adapters. Routed through the generated HiveRegistrar so every
    // @HiveType stays covered — a hand-maintained list here previously
    // drifted out of sync and missed StuckPointAdapter (typeId=27), which
    // threw HiveError whenever About Me saved a non-empty stuckPoints list.
    Hive.registerAdapters();

    // Get or create encryption key
    final encryptionKey = await _getEncryptionKey();

    // Open encrypted boxes（損毀/金鑰不符時單顆重建，見 openBoxWithRecovery）
    final cipher = HiveAesCipher(encryptionKey);

    await openBoxWithRecovery<Conversation>(
      AppConstants.conversationsBox,
      cipher: cipher,
    );

    await openBoxWithRecovery<Partner>(
      AppConstants.partnersBox,
      cipher: cipher,
    );

    await openBoxWithRecovery<UserProfile>('user_profile', cipher: cipher);

    await openBoxWithRecovery<PartnerStyleOverride>(
      'partner_style_overrides',
      cipher: cipher,
    );

    await openBoxWithRecovery<PartnerDataQualityState>(
      'partner_data_quality_states',
      cipher: cipher,
    );

    await openBoxWithRecovery<CoachFollowUpResult>(
      'coach_follow_up_results',
      cipher: cipher,
    );

    await openBoxWithRecovery<CoachChatResult>(
      'coach_chat_results',
      cipher: cipher,
    );

    await openBoxWithRecovery<UnifiedCoachResult>(
      'unified_coach_results',
      cipher: cipher,
    );

    await openBoxWithRecovery<CoachingOutcomeEvent>(
      AppConstants.coachingOutcomeEventsBox,
      cipher: cipher,
    );

    await openBoxWithRecovery<AnalysisHistoryEvent>(
      AppConstants.analysisHistoryEventsBox,
      cipher: cipher,
    );

    await openBoxWithRecovery<PracticeSession>(
      'practice_sessions',
      cipher: cipher,
    );

    await openSettingsBox(cipher);

    await openBoxWithRecovery(AppConstants.usageBox, cipher: cipher);

    // 「她們的動態」首頁的手機快照：自己一個盒子、同一把金鑰（Bruce 2026-12-18 選定）。壞掉重建只是少了快照；
    // 開不了或 3 秒還沒開好，這一次開 App 就不用快照，照樣往下啟動（#234 主審第 1 輪 P1-1）。
    await openPracticeCircleFeedSnapshotBox(cipher);

    // Partner Entity Refactor A1 — Migration runs once on first boot
    // after Partner box is open. Subsequent boots short-circuit on the
    // perf flag inside runIfNeeded.
    final prefs = await SharedPreferences.getInstance();
    final migration = PartnerMigrationService(
      conversationBox: conversationsBox,
      partnerRepo: PartnerRepository(box: partnersBox),
      prefs: prefs,
      backupConversationBox: _backupConversationBox,
    );
    await migration.runIfNeeded();

    // History partner backfill must run after Partner migration has populated
    // Conversation.partnerId. It is best-effort because reports must never
    // block app startup if a legacy history row cannot be repaired.
    try {
      await AnalysisHistoryRepositoryImpl(
        analysisHistoryEventsBox,
      ).backfillPartnerIds(conversationsBox.values);
    } catch (error) {
      debugPrint('Analysis history partner backfill failed: $error');
    }
  }

  /// 開加密 box 的啟動兜底（2026-08-07 稽核 #6）。
  ///
  /// box 檔損毀或金鑰不符（備份還原、Keychain 金鑰遺失）時 openBox 會丟
  /// HiveError，沒有兜底就是啟動死循環、使用者只能整支刪掉重裝——所有
  /// box 一起陪葬。這種情況資料本來就解不開了，就地重建犧牲單顆 box 換
  /// App 可啟動。先重試一次，避免暫時性 I/O 失敗誤殺健康資料。
  ///
  /// （實測 Hive CE 2.19：垃圾位元組、金鑰不符，Hive 自己會截掉讀不懂的部分、照樣開起來，不丟錯；真的丟錯走到
  /// 重建的，是它修不了的情況，例如裡面有這一版不認得的資料型別——新版存的、又裝回舊版。）
  ///
  /// [onRecreated]：box 刪掉重建之後才呼叫（健康的 box 不會），補上重建後一定要有的紀錄；它失敗只記 log，不擋啟動。
  @visibleForTesting
  static Future<Box<T>> openBoxWithRecovery<T>(
    String name, {
    required HiveAesCipher cipher,
    Future<void> Function(Box<T> box)? onRecreated,
  }) async {
    try {
      return await Hive.openBox<T>(name, encryptionCipher: cipher);
    } catch (error) {
      debugPrint('Hive box "$name" failed to open, retrying once: $error');
    }
    await _afterFailedOpen();
    try {
      return await Hive.openBox<T>(name, encryptionCipher: cipher);
    } catch (error) {
      debugPrint('Hive box "$name" unreadable, recreating empty: $error');
      await _afterFailedOpen();
      await deleteBoxForRecreate(name);
      final box = await Hive.openBox<T>(name, encryptionCipher: cipher);
      if (onRecreated != null) {
        try {
          await onRecreated(box);
        } catch (error) {
          debugPrint('Hive box "$name" recreated, follow-up failed: $error');
        }
      }
      return box;
    }
  }

  /// Hive 開檔失敗時，會在背景自己收掉那個沒開成的 box，而且不等它做完：先拿掉它在 Hive 裡用 box 名字記的「開啟中」
  /// 登記（只排在微任務裡），再關檔、刪 lock 檔（要等磁碟）。緊接著用同一個名字重開，這次重開的登記會被它一起拿掉，
  /// 重開又失敗時，那個錯就沒有人接住、變成漏接的錯誤。讓出一輪事件迴圈：微任務一定先跑完、登記先拿掉，才重開或刪檔。
  static Future<void> _afterFailedOpen() => Future<void>.delayed(Duration.zero);

  /// 重建前刪檔。上面那個背景收尾關檔、刪 lock 檔要等磁碟，讓出一輪不保證它做完；兩邊搶同一個 lock 檔：先看到檔案
  /// 還在、要刪時已經被它刪掉，就丟「找不到檔案」，重建斷在這裡、App 開不起來（下次開檔雖然已經刪了，卻沒走到重建
  /// 之後的補紀錄）。所以刪失敗先再刪一次（這次只刪還在的檔）；第二次還失敗才是真的刪不掉，照舊往外丟。
  ///
  /// [deleteBoxFromDisk] 只給測試換掉（撞上與否看磁碟快慢，真的 Hive 沒辦法每次都重現）。
  @visibleForTesting
  static Future<void> deleteBoxForRecreate(
    String name, {
    Future<void> Function(String name)? deleteBoxFromDisk,
  }) async {
    final delete = deleteBoxFromDisk ?? Hive.deleteBoxFromDisk;
    try {
      await delete(name);
    } catch (error) {
      debugPrint('Hive box "$name" delete failed, retrying once: $error');
      await delete(name);
    }
  }

  /// 開首頁快照的盒子（[initialize] 用的就是這個；Bruce 2026-12-18 選定）。開不了（重試、刪掉重建都失敗），或過了
  /// [wait] 還沒開好，這一次開 App 就停用快照：[practiceCircleFeedSnapshots] 換成什麼都不存的版本
  /// （[UnavailablePracticeCircleFeedSnapshotStore]），不丟錯、照樣往下啟動。快照只是加速，不能讓原本開得起來的
  /// App 開不起來（#234 主審第 1 輪 P1-1）。晚一點才開好的盒子，這一次也不用。
  ///
  /// 停用的期間，首頁不存、不畫；登出、換帳號、刪帳號要清快照時清不到盒子，在 SharedPreferences 記一筆「下次開得了
  /// 先整盒清」就算清掉（[clearPracticeRoomState] 不會因為開不了盒子一直失敗）。手機上萬一還留著之前的那一份，這一次
  /// 誰都讀不到；下次開 App 開得了盒子，先整盒清再用（#234 主審第 2 輪開開關之前第 3 項，Bruce 2026-12-19 選定）。
  /// 那一筆不記在 settings（#236 主審第 1 輪 P1）：記、拿掉都不占 settings 的寫入鎖，刪帳號清 settings、usage 不用等
  /// 它；記不進去、等不到、回 false 也算清掉（同 main）。Android 例外（#236 主審第 2 輪 P1，Eric 接受為已知風險，
  /// Android 上線之前要修）：SharedPreferences 的寫入在 Android 排同一條原生佇列，這一筆寫進手機卡住時，刪帳號的
  /// 重放標記（`AccountDeletionCleanup`）與鍵盤隱私清理的寫入排在後面，也跟著等。
  ///
  /// 開好盒子時（#234 主審第 2 輪開開關之前第 1、2 項）：
  /// - 查一次檔案大小（[HivePracticeCircleFeedSnapshotStore.checkEmptyFile]，不排在快照那一列裡，#236 主審第 1 輪
  ///   P2-2）：從來沒寫過的盒子記下「確定是空的」，刪帳號時不截檔，也不用等新的查詢。
  /// - SharedPreferences 裡有上一次留下的那一筆（[kPracticeCircleFeedSnapshotClearOnOpenKey]；上一次盒子開不了又有
  ///   清除，或上一次靜音成功時手機上有那一份，PR-10b 之二），或讀不出來：整盒清
  ///   （清掉之前讀不到），確認清掉才拿掉那一筆。讀那一筆最多等 [kPracticeCircleFeedSnapshotClearOnOpenNoteWait]；
  ///   等不到、載入丟錯、型別不對都不知道有沒有，當作有、照樣整盒清，那一次開 App 沒有快照可畫（#236 主審第 2 輪開開關
  ///   之前第 1 項，Bruce 2026-12-19 選定）。接下來的啟動步驟本來就要等同一份 SharedPreferences 載入（[initialize] 的
  ///   `PartnerMigrationService`），不會多等。
  /// - 整盒清排在快照那一列裡，要等開盒那一次查檔案大小（最多 [kPracticeCircleFeedSnapshotFileCheckWait]）：這段期間
  ///   登出、換帳號的清除排在它後面，等查詢最多間接等到那個上限（#236 主審第 2 輪殘餘風險）。那個上限只管查詢：查不到
  ///   就照樣截檔，截檔沒有上限，一直不回來時排在後面的清除也一直等，練習室停在「整理中」到截檔回來或 App 重開（#237
  ///   主審第 1 輪 P2，Eric 接受為已知風險）。清不掉就留著那一筆，這一次之後的讀、寫、清照樣再試，下次開 App 也再清。
  /// - 拿掉那一筆在背景做，App 的步驟不等它（Android 例外同上）。拿掉失敗、回 false 只記一行：那一筆還在手機上，下次
  ///   開 App 再整盒清一次（#236 主審第 2 輪開開關之前第 2 項，Bruce 2026-12-19 選定；一直拿不掉就每次開 App 都清，
  ///   只少了快照，不會讀到別人的）。
  @visibleForTesting
  static Future<void> openPracticeCircleFeedSnapshotBox(
    HiveAesCipher cipher, {
    Duration wait = kPracticeCircleFeedSnapshotOpenWait,
  }) async {
    try {
      await openBoxWithRecovery<dynamic>(
        AppConstants.practiceCircleFeedSnapshotBox,
        cipher: cipher,
      ).timeout(wait);
    } catch (error) {
      debugPrint(
        'Practice circle feed snapshot box unavailable, snapshots off for '
        'this launch: $error',
      );
      _practiceCircleFeedSnapshots = UnavailablePracticeCircleFeedSnapshotStore(
        recordClearForNextOpen: _recordPracticeCircleFeedSnapshotClearOnOpen,
      );
      return;
    }
    final store = practiceCircleFeedSnapshots;
    if (store is! HivePracticeCircleFeedSnapshotStore) return;
    unawaited(practiceCircleFeedSnapshotQuietly(store.checkEmptyFile));
    if (!await _practiceCircleFeedSnapshotClearOnOpenNeeded()) return;
    unawaited(practiceCircleFeedSnapshotQuietly(() async {
      await store.wipe();
      const key = kPracticeCircleFeedSnapshotClearOnOpenKey;
      final prefs = await practiceCircleFeedSnapshotPrefs();
      if (!prefs.containsKey(key)) return;
      if (!await prefs.remove(key)) {
        throw StateError(
          'clear-on-open note not removed, clearing again next launch',
        );
      }
    }));
  }

  /// 「下次開得了快照的盒子先整盒清」那一筆存在哪（[kPracticeCircleFeedSnapshotClearOnOpenKey]；#236 主審第 1 輪 P1：
  /// SharedPreferences，同刪帳號的重放標記）。測試換成會卡住、會失敗的版本。
  @visibleForTesting
  static Future<SharedPreferences> Function() practiceCircleFeedSnapshotPrefs =
      SharedPreferences.getInstance;

  /// 開好快照的盒子時要不要先整盒清：SharedPreferences 裡確定沒有「下次開得了先整盒清」那一筆才不清。讀不出來也清
  /// （#236 主審第 2 輪開開關之前第 1 項，Bruce 2026-12-19 選定）：等了 [kPracticeCircleFeedSnapshotClearOnOpenNoteWait]
  /// 還沒載好、載入丟錯，或那一筆不是 `true`（型別不對，這一版只記 `true`），都不知道有沒有，當作有，記一行。
  static Future<bool> _practiceCircleFeedSnapshotClearOnOpenNeeded() async {
    final Object? note;
    try {
      final prefs = await practiceCircleFeedSnapshotPrefs()
          .timeout(kPracticeCircleFeedSnapshotClearOnOpenNoteWait);
      note = prefs.get(kPracticeCircleFeedSnapshotClearOnOpenKey);
    } catch (error) {
      debugPrint(
        'Practice circle feed snapshot: clear-on-open check failed, clearing '
        'anyway: $error',
      );
      return true;
    }
    if (note == null) return false;
    if (note != true) {
      debugPrint(
        'Practice circle feed snapshot: clear-on-open note is not true '
        '(${note.runtimeType}), clearing anyway',
      );
    }
    return true;
  }

  /// 快照的盒子這一次開不了、又有清除時（[UnavailablePracticeCircleFeedSnapshotStore]）：在 SharedPreferences 記一筆
  /// 「下次開得了先整盒清」。已經記了就不重寫；型別不對的蓋掉。等待上限與失敗由那個存取處理：最多等
  /// [kPracticeCircleFeedSnapshotClearOnOpenNoteWait]，記不進去、等不到、回 false（只有 Android 會）只記一行，照樣
  /// 算清掉（#236 主審第 1 輪 P1、第 2 輪開開關之前第 2 項）。
  ///
  /// 盒子開得了的時候，靜音成功、手機上有那一份也記這一筆（PR-10b 之二，
  /// [PracticeCircleFeedSnapshotStore.clearAfterMute]）：等待上限與失敗一樣，記不進去只記一行，清除照樣在快照那一列裡做。
  static Future<void> _recordPracticeCircleFeedSnapshotClearOnOpen() async {
    const key = kPracticeCircleFeedSnapshotClearOnOpenKey;
    final prefs = await practiceCircleFeedSnapshotPrefs();
    if (prefs.get(key) == true) return;
    if (!await prefs.setBool(key, true)) {
      throw StateError('clear-on-open note not saved');
    }
  }

  /// 開 settings box（[initialize] 用的就是這個）。壞掉刪掉重建時，練習室資料的主人紀錄跟著不見了：記成「不知道
  /// 是誰的」，練習室資料關卡下一次比對一定先清，不會當成第一次升級直接歸給登入的人（#176 主審第 2 輪第 1 件，
  /// Bruce 選定）。
  @visibleForTesting
  static Future<Box<dynamic>> openSettingsBox(HiveAesCipher cipher) =>
      openBoxWithRecovery<dynamic>(
        AppConstants.settingsBox,
        cipher: cipher,
        onRecreated: (settings) => settings.put(
          HivePracticeDataOwnerStore.storageKey,
          PracticeDataOwnerStore.unknownOwner,
        ),
      );

  static Future<List<int>> _getEncryptionKey() async {
    final existingKey = await _secureStorage.read(key: _encryptionKeyName);

    if (existingKey != null) {
      return existingKey.codeUnits;
    }

    final newKey = Hive.generateSecureKey();
    await _secureStorage.write(
      key: _encryptionKeyName,
      value: String.fromCharCodes(newKey),
    );
    return newKey;
  }

  /// One-shot backup of the conversations Hive file used by the Partner
  /// migration (A1). Mobile-only; on Web `box.path` is unsupported and
  /// the backup is short-circuited so init does not crash.
  ///
  /// Throwing here intentionally aborts `runIfNeeded` (see
  /// `PartnerMigrationService._ensureBackup`) so the migration loop
  /// does not start without a backup. The next boot retries.
  static Future<void> _backupConversationBox() async {
    if (kIsWeb) {
      return; // Hive on Web has no real path; A1 is mobile-only.
    }
    await backupConversationBoxFile(conversationsBox);
  }

  static Box<Conversation> get conversationsBox =>
      Hive.box<Conversation>(AppConstants.conversationsBox);

  static Box<Partner> get partnersBox =>
      Hive.box<Partner>(AppConstants.partnersBox);

  static Box<UserProfile> get userProfileBox =>
      Hive.box<UserProfile>('user_profile');

  static Box<PartnerStyleOverride> get partnerStyleOverridesBox =>
      Hive.box<PartnerStyleOverride>('partner_style_overrides');

  static Box<PartnerDataQualityState> get partnerDataQualityStatesBox =>
      Hive.box<PartnerDataQualityState>('partner_data_quality_states');

  static Box<CoachFollowUpResult> get coachFollowUpResultsBox =>
      Hive.box<CoachFollowUpResult>('coach_follow_up_results');

  static Box<CoachChatResult> get coachChatResultsBox =>
      Hive.box<CoachChatResult>('coach_chat_results');

  static Box<UnifiedCoachResult> get unifiedCoachResultsBox =>
      Hive.box<UnifiedCoachResult>('unified_coach_results');

  static Box<CoachingOutcomeEvent> get coachingOutcomeEventsBox =>
      Hive.box<CoachingOutcomeEvent>(AppConstants.coachingOutcomeEventsBox);

  static Box<AnalysisHistoryEvent> get analysisHistoryEventsBox =>
      Hive.box<AnalysisHistoryEvent>(AppConstants.analysisHistoryEventsBox);

  static Box<PracticeSession> get practiceSessionsBox =>
      Hive.box<PracticeSession>('practice_sessions');

  static Box get settingsBox => Hive.box(AppConstants.settingsBox);

  /// 「她們的動態」首頁快照自己的盒子：只放快照與待清除標記（Bruce 2026-12-18 選定）。只給測試看手機上真的有什麼
  /// （#234 主審第 2 輪的建議）：App 裡一律經過 [practiceCircleFeedSnapshots]，才不會繞過那一列、停用的版本，以及
  /// 「確定是空的」的判斷。
  @visibleForTesting
  static Box get practiceCircleFeedSnapshotBox =>
      _practiceCircleFeedSnapshotBox();

  static Box _practiceCircleFeedSnapshotBox() =>
      Hive.box(AppConstants.practiceCircleFeedSnapshotBox);

  /// 「她們的動態」首頁的手機快照（載入優化 PR-10a）：整個 App 共用這一份，存在快照自己的盒子
  /// （`AppConstants.practiceCircleFeedSnapshotBox`）。首頁讀取與帳號清理（[clearPracticeRoomState]、[clearAll]）排同一列，
  /// 清除會等排在前面的存取做完再確認（#233 主審第 1 輪 P1）。靜音成功之後清掉，手機上有那一份時另外在 SharedPreferences
  /// 記「下次開 App 先整盒清」（PR-10b 之二，[PracticeCircleFeedSnapshotStore.clearAfterMute]）。
  static PracticeCircleFeedSnapshotStore get practiceCircleFeedSnapshots =>
      _practiceCircleFeedSnapshots ??= HivePracticeCircleFeedSnapshotStore(
        _practiceCircleFeedSnapshotBox,
        noteClearOnNextOpen: _recordPracticeCircleFeedSnapshotClearOnOpen,
      );
  static PracticeCircleFeedSnapshotStore? _practiceCircleFeedSnapshots;

  /// 測試換成會延遲、會失敗的版本；設成 null 下次用到時換回新的一份。
  @visibleForTesting
  static set practiceCircleFeedSnapshots(
    PracticeCircleFeedSnapshotStore? store,
  ) =>
      _practiceCircleFeedSnapshots = store;

  static Box get usageBox => Hive.box(AppConstants.usageBox);

  /// 清掉練習室存在手機上的資料，不動其他設定（任何一條路登出、刪帳號；#174）：場次、翻牌草稿、套用過的提示，
  /// 翻牌、提示、拆解卡的待重送紀錄，首局引導進度，以及「她們的動態」的首頁快照（載入優化 PR-10a）。
  ///
  /// 一開始、在任何 await 之前就換練習室資料的世代（[practiceDataEpoch]）：還在路上的舊聊天控制器之後不再讀寫
  /// （`PracticeLocalDataFence`）。首頁快照也在這時擋住寫入，清的期間送出的首頁讀取回來也不寫；最後等排在前面的
  /// 快照存取做完，才刪掉並確認不在（#233 主審第 1 輪 P1：路上的刪除失敗被還原，不能因此漏清）。場次清不掉也照樣
  /// 清設定裡的紀錄與快照，最後才把第一個錯誤丟出去。
  ///
  /// 平常由練習室資料關卡（`PracticeDataGate`）呼叫：同一輪登出只清一次，清成功才記下新的資料主人；丟錯時關卡
  /// 顯示［再試一次］，不記新的主人。
  static Future<void> clearPracticeRoomState() async {
    _practiceDataEpoch++;
    final snapshots = practiceCircleFeedSnapshots;
    final release = snapshots.hold();
    Object? firstError;
    StackTrace? firstStackTrace;
    try {
      try {
        await _clearPracticeRoomRecords();
      } catch (error, stackTrace) {
        firstError = error;
        firstStackTrace = stackTrace;
      }
      try {
        await snapshots.clear();
      } catch (error, stackTrace) {
        firstError ??= error;
        firstStackTrace ??= stackTrace;
      }
    } finally {
      release();
    }
    if (firstError != null) {
      Error.throwWithStackTrace(firstError, firstStackTrace!);
    }
  }

  /// 練習室的場次與 settings box 裡練習室的紀錄（不含首頁快照）：兩樣都清，最後才把第一個錯誤丟出去（同 main 的
  /// [clearPracticeRoomState]）。
  static Future<void> _clearPracticeRoomRecords() async {
    Object? firstError;
    StackTrace? firstStackTrace;
    try {
      await practiceSessionsBox.clear();
    } catch (error, stackTrace) {
      firstError = error;
      firstStackTrace = stackTrace;
    }
    try {
      final box = settingsBox;
      final keys = box.keys.where(_isPracticeRoomSettingsKey).toList();
      if (keys.isNotEmpty) await box.deleteAll(keys);
    } catch (error, stackTrace) {
      firstError ??= error;
      firstStackTrace ??= stackTrace;
    }
    if (firstError != null) {
      Error.throwWithStackTrace(firstError, firstStackTrace!);
    }
  }

  /// 練習室存在 settings box 的紀錄：單一鍵，或「鍵:」開頭的分場紀錄。首頁快照不在 settings box：只經過快照那一列
  /// 刪並確認（[clearPracticeRoomState] 最後一步、[clearAll] 最後整盒清）。
  ///
  /// 首頁快照在 #233 存在 settings box 時的兩個鍵（快照、待清除標記）也算在這裡：搬到自己的盒子之後沒有人讀；
  /// 開關（`MOMENT_CIRCLE_FEED_CACHE`）沒開過，手機上應該不會有，萬一有，登出、換帳號時跟著清掉。
  static bool _isPracticeRoomSettingsKey(Object? key) {
    if (key is! String) return false;
    bool keyOrScoped(String base) => key == base || key.startsWith('$base:');
    return key == HivePracticeDrawDraftStore.storageKey ||
        key == HivePracticePendingDrawStore.storageKey ||
        key == HivePracticeGuideStore.storageKey ||
        key == HivePracticePendingFirstSendStore.storageKey ||
        keyOrScoped(HivePracticePendingHintStore.storageKey) ||
        keyOrScoped(HivePracticePendingDebriefStore.storageKey) ||
        keyOrScoped(HivePracticeAppliedHintStore.storageKey) ||
        _legacyPracticeCircleFeedSnapshotSettingsKeys.contains(key);
  }

  static const _legacyPracticeCircleFeedSnapshotSettingsKeys = {
    'practice_circle_feed_snapshot',
    'practice_circle_feed_snapshot_pending_clear',
  };

  /// Clear all stored data (conversations, partners, user profile,
  /// partner style overrides, partner data quality states, coach follow-up /
  /// coach chat results, unified coach results, coaching outcome events,
  /// analysis history events, practice sessions, settings, usage, and the
  /// practice circle feed snapshot box).
  ///
  /// 「她們的動態」的首頁快照最後才清（Bruce 2026-12-18 選定）：其他資料照 main 的順序清（中間丟錯也照樣清快照，
  /// 再把那個錯丟出去），最後整盒清掉快照的盒子（[_wipePracticeCircleFeedSnapshots]），最多等 3 秒，等不到、清不掉
  /// 都不擋刪帳號接下來的步驟。
  static Future<void> clearAll() async {
    _localDataEpoch++;
    _practiceDataEpoch++;
    final snapshots = practiceCircleFeedSnapshots;
    // 首頁快照：整個清完之前都不准寫（#233 主審第 1 輪，不擋的第 1 點）。
    final releaseSnapshots = snapshots.hold();
    try {
      await _clearAllBoxes();
    } finally {
      await _wipePracticeCircleFeedSnapshots(snapshots);
      releaseSnapshots();
    }
  }

  /// 刪帳號的最後一步：整盒清掉首頁快照（[PracticeCircleFeedSnapshotStore.wipe]），最多等
  /// [kPracticeCircleFeedSnapshotWipeWait]。等不到（排在前面的快照存取卡在 Hive 的寫入鎖）、清不掉（手機儲存出錯）
  /// 都只記一行、不往外丟，刪帳號照樣往下做（鍵盤憑證、登出；#233 拆小之後主審的第 2 項）。
  ///
  /// 沒清完的那一次照樣排著，前面的存取做完就清；確認清掉之前誰都讀不到這一份。登出時練習室資料關卡會再清一次並
  /// 確認（[clearPracticeRoomState]）；還清不掉，資料主人就留在「不知道是誰的」，下一個帳號登入前一定先清。
  static Future<void> _wipePracticeCircleFeedSnapshots(
    PracticeCircleFeedSnapshotStore snapshots,
  ) async {
    try {
      await snapshots.wipe().timeout(kPracticeCircleFeedSnapshotWipeWait);
    } catch (error) {
      debugPrint(
        'Practice circle feed snapshot: account deletion wipe did not finish: '
        '$error',
      );
    }
  }

  static Future<void> _clearAllBoxes() async {
    await conversationsBox.clear();
    await partnersBox.clear();
    await userProfileBox.clear();
    await partnerStyleOverridesBox.clear();
    await partnerDataQualityStatesBox.clear();
    await coachFollowUpResultsBox.clear();
    await coachChatResultsBox.clear();
    // F11 守門行：同裝置換新用戶時 unified coach 紀錄必須零殘留，
    // 防前一用戶的教練對話跨用戶外洩。
    await unifiedCoachResultsBox.clear();
    await coachingOutcomeEventsBox.clear();
    await analysisHistoryEventsBox.clear();
    // 練習室：同 main 的 clearPracticeRoomState（換世代、清場次與練習室的紀錄），首頁快照不在這裡清，最後整盒清
    // （[clearAll]）：快照那一列清不掉或卡住，都不能讓後面 settings、usage 的整盒清除跳過（#233 主審第 2 輪 P1）。
    _practiceDataEpoch++;
    await _clearPracticeRoomRecords();
    await settingsBox.clear();
    await usageBox.clear();
  }

  /// 登出時清掉任務卡「再調一下」的本機紀錄：次數、待確認（含當時送出的背景資料）、有效任務（#128 規格 3.2）。
  /// 調好的版本（草稿）跟一般回覆的草稿存在一起、分不開，不在這裡清。刪帳號走 [clearAll]（整個盒子一起清）。
  static Future<void> clearGuideV3CardRefineRecords() async {
    _localDataEpoch++;
    final box = settingsBox;
    final keys = box.keys
        .where(
          (key) =>
              key is String &&
              key.startsWith(HiveGuideV3CardRefineStore.storageKeyPrefix),
        )
        .toList();
    if (keys.isEmpty) return;
    await box.deleteAll(keys);
  }

  /// Clear only conversation data
  static Future<void> clearConversations() async {
    await conversationsBox.clear();
  }
}
