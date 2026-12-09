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
import '../../features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import '../../features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import '../../features/practice_chat/data/repositories/practice_pending_draw_store.dart';
import '../../features/practice_chat/data/repositories/practice_pending_hint_store.dart';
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

    await openBoxWithRecovery(AppConstants.settingsBox, cipher: cipher);

    await openBoxWithRecovery(AppConstants.usageBox, cipher: cipher);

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
  @visibleForTesting
  static Future<Box<T>> openBoxWithRecovery<T>(
    String name, {
    required HiveAesCipher cipher,
  }) async {
    try {
      return await Hive.openBox<T>(name, encryptionCipher: cipher);
    } catch (error) {
      debugPrint('Hive box "$name" failed to open, retrying once: $error');
    }
    try {
      return await Hive.openBox<T>(name, encryptionCipher: cipher);
    } catch (error) {
      debugPrint('Hive box "$name" unreadable, recreating empty: $error');
      await Hive.deleteBoxFromDisk(name);
      return Hive.openBox<T>(name, encryptionCipher: cipher);
    }
  }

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

  static Box get usageBox => Hive.box(AppConstants.usageBox);

  /// 清掉練習室存在手機上的資料，不動其他設定（任何一條路登出、刪帳號；#174）：場次、翻牌草稿、套用過的提示，
  /// 以及翻牌、提示、拆解卡的待重送紀錄。
  ///
  /// 一開始、在任何 await 之前就換練習室資料的世代（[practiceDataEpoch]）：還在路上的舊聊天控制器之後不再讀寫
  /// （`PracticeLocalDataFence`）。場次清不掉也照樣清設定裡的紀錄，最後才把第一個錯誤丟出去。
  ///
  /// 平常由練習室資料關卡（`PracticeDataGate`）呼叫：同一輪登出只清一次，清成功才記下新的資料主人。
  static Future<void> clearPracticeRoomState() async {
    _practiceDataEpoch++;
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

  /// 練習室存在 settings box 的紀錄：單一鍵，或「鍵:」開頭的分場紀錄。
  static bool _isPracticeRoomSettingsKey(Object? key) {
    if (key is! String) return false;
    bool keyOrScoped(String base) => key == base || key.startsWith('$base:');
    return key == HivePracticeDrawDraftStore.storageKey ||
        key == HivePracticePendingDrawStore.storageKey ||
        keyOrScoped(HivePracticePendingHintStore.storageKey) ||
        keyOrScoped(HivePracticePendingDebriefStore.storageKey) ||
        keyOrScoped(HivePracticeAppliedHintStore.storageKey);
  }

  /// Clear all stored data (conversations, partners, user profile,
  /// partner style overrides, partner data quality states, coach follow-up /
  /// coach chat results, unified coach results, coaching outcome events,
  /// analysis history events, practice sessions, settings, usage).
  static Future<void> clearAll() async {
    _localDataEpoch++;
    _practiceDataEpoch++;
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
    await clearPracticeRoomState();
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
