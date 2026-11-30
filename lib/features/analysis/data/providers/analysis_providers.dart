// lib/features/analysis/data/providers/analysis_providers.dart
//
// AnalyzeChat 的 composition root：Riverpod provider、Hive store 與具體
// client 的組裝都在這裡；application coordinator 只拿到具名注入的
// callable／instance，不自行解析 provider。
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';
import '../../../../core/services/funnel_tracker.dart';
import '../../../../core/services/revenuecat_service.dart';
import '../../../../core/services/storage_service.dart';
import '../../../../core/services/supabase_service.dart';
import '../../../analysis_history/data/providers/analysis_history_providers.dart';
import '../../../conversation/data/providers/conversation_archive_providers.dart';
import '../../../conversation/data/repositories/conversation_archive_store.dart'
    show ConversationArchiveStatus;
import '../../../conversation/data/providers/conversation_providers.dart';
import '../../../conversation/data/providers/conversation_write_controller.dart';
import '../../../conversation/domain/entities/conversation.dart';
import '../../../follow_up_notification/data/providers/follow_up_notification_service.dart';
import '../../../partner/domain/entities/partner.dart';
import '../../../partner/domain/services/partner_summary_builder.dart';
import '../../../partner/presentation/providers/partner_providers.dart';
import '../../../subscription/data/providers/subscription_providers.dart';
import '../../../user_profile/data/providers/data_quality_flag_provider.dart';
import '../../../user_profile/data/providers/partner_style_providers.dart';
import '../../../user_profile/data/providers/user_profile_providers.dart';
import '../../../user_profile/data/repositories/partner_data_quality_repo_view.dart';
import '../../../user_profile/data/repositories/partner_data_quality_repository.dart';
import '../../application/analysis_persistence_coordinator.dart';
import '../../application/ports/conversation_write_ports.dart';
import '../../application/ports/follow_up_port.dart';
import '../../domain/entities/game_stage.dart';
import '../../domain/services/partner_stage_resolver.dart';
import '../../domain/services/previous_round_builder.dart';
import '../../domain/services/screenshot_session_context_defaults.dart';
import '../../presentation/helpers/analysis_stream_content_display.dart';
import '../../application/analysis_run_preparer.dart';
import '../../application/analysis_session_controller.dart';
import '../../application/guide_v3_card_refine_coordinator.dart';
import '../../application/guide_v3_refine_session.dart';
import '../../application/reply_iteration_coordinator.dart';
import '../../application/screenshot_import_coordinator.dart';
import '../notifiers/streaming_analyze_notifier.dart';
import '../repositories/analysis_record_port_adapter.dart';
import '../services/analysis_auxiliary_client.dart';
import '../services/conversation_memory_adapter.dart';
import '../services/guide_v3_card_refine_store.dart';
import '../services/guide_v3_refine_transport.dart';
import '../services/imported_conversation_writer.dart';
import '../services/ocr_recognition_cache_adapter.dart';
import '../services/optimize_billing_adapter.dart';
import '../services/reply_refine_draft_adapter.dart';
import '../services/optimize_message_request_session.dart';
import '../services/reply_refine_draft_store.dart';
import 'analysis_record_providers.dart';
import '../services/analyze_stream_client.dart';
import '../services/partner_context_resolver.dart';

Future<String?> _revenueCatAppUserId() async {
  final userId = SupabaseService.currentUser?.id;
  final customerInfo = userId == null
      ? await RevenueCatService.getCustomerInfo().timeout(
          const Duration(seconds: 3),
          onTimeout: () => null,
        )
      : await RevenueCatService.getCustomerInfoForAppUserId(userId).timeout(
          const Duration(seconds: 3),
          onTimeout: () => null,
        );
  return RevenueCatService.getRevenueCatAppUserId(customerInfo);
}

/// AnalyzeChat 主分析唯一串流傳輸的 provider（entitlement 佐證與
/// [analysisServiceProvider] 同一套 wiring）。
final analyzeStreamClientProvider = Provider<AnalyzeStreamClient>((ref) {
  final subscription = ref.watch(subscriptionProvider);
  return AnalyzeStreamClient(
    // wire decode 在 client；顯示映射由 presentation mapper 經 data seam
    // 注入（composition root 是唯一接線點）。
    displayMapper: const AnalysisStreamContentDisplayMapper(),
    expectedTierProvider: () => subscription.tier,
    revenueCatAppUserIdProvider: _revenueCatAppUserId,
  );
});

/// Provider for the Spec 3 data-quality repository. Reads/writes to the
/// `partner_data_quality_states` Hive box. Used by Task 20's `markSamePerson`
/// action handler for writes, and by [dataQualityFlagProvider] for read-only
/// access to the confirmed-pairs list.
final partnerDataQualityRepoProvider =
    Provider<PartnerDataQualityRepository>((ref) {
  return PartnerDataQualityRepository();
});

/// Read-only [PartnerDataQualityRepoView] backed by [dataQualityFlagProvider].
///
/// The resolver is synchronous (`PartnerContextResolver.resolve()` is a one-
/// shot call, not a reactive watcher), so the adapter uses `_ref.read` to
/// fetch the current flag value on demand. Switching to this view replaces
/// the placeholder always-false behaviour in `PartnerDataQualityRepository`
/// with real cross-conversation flag detection (Spec 3 Phase 4 Task 16).
final partnerDataQualityRepoViewProvider =
    Provider<PartnerDataQualityRepoView>((ref) {
  return _ProviderBackedDataQualityRepoView(ref);
});

class _ProviderBackedDataQualityRepoView implements PartnerDataQualityRepoView {
  _ProviderBackedDataQualityRepoView(this._ref);
  final Ref _ref;

  @override
  bool isFlaggedUnresolved(String partnerId) =>
      _ref.read(dataQualityFlagProvider(partnerId)).isFlagged;
}

/// Provider for the per-call partner-context resolver. Adapters keep
/// `partner` and `analysis` features decoupled at the type level — the
/// real repos do not implement the resolver-local view interfaces.
final partnerContextResolverProvider = Provider<PartnerContextResolver>((ref) {
  final partnerRepo = ref.watch(partnerRepositoryProvider);
  final conversationRepo = ref.watch(conversationRepositoryProvider);
  return PartnerContextResolver(
    partnerRepo: _PartnerRepoAdapter(partnerRepo.getById),
    conversationRepo:
        _ConversationListByPartnerAdapter(conversationRepo.listByPartner),
    summaryBuilder: PartnerSummaryBuilder(),
    dataQualityRepo: ref.watch(partnerDataQualityRepoViewProvider),
  );
});

class _PartnerRepoAdapter implements PartnerRepoView {
  _PartnerRepoAdapter(this._getById);
  final Partner? Function(String id) _getById;

  @override
  Partner? getById(String id) => _getById(id);
}

class _ConversationListByPartnerAdapter
    implements ConversationListByPartnerView {
  _ConversationListByPartnerAdapter(this._listByPartner);
  final List<Conversation> Function(String partnerId) _listByPartner;

  @override
  List<Conversation> listByPartner(String partnerId) =>
      _listByPartner(partnerId);
}

/// AnalyzeChat 請求組裝器。partner 脈絡與 session defaults 走既有 provider；
/// 皆為 per-call `read`（一次性快照，不做 reactive 監聽）。
///
/// 有效風格只保留給潤飾／微調等 auxiliary flow；主 AnalyzeChat 會在
/// [AnalysisRunPreparer.assemble] 明確送出 null，避免 About Me 影響投入度、
/// 互動階段與五種回覆風格判斷。
final analysisRunPreparerProvider = Provider<AnalysisRunPreparer>((ref) {
  // Auxiliary refine/optimize 仍可使用 About Me + per-partner style；若該
  // partner card 被標記資料品質問題，停用 partner override，只保留全域偏好。
  String? resolveEffectiveStyleContext(Conversation conversation) {
    final global = ref.read(userProfileControllerProvider).valueOrNull;
    final partnerId = conversation.partnerId;
    if (partnerId == null) {
      return ref.read(effectiveStylePromptBuilderProvider).buildForAnalysis(
            global: global,
            partner: null,
            includePartnerOverride: false,
          );
    }

    final includePartnerOverride =
        !ref.read(dataQualityFlagProvider(partnerId)).isFlagged;
    final partner = includePartnerOverride
        ? ref.read(partnerStyleOverrideProvider(partnerId)).valueOrNull
        : null;
    return ref.read(effectiveStylePromptBuilderProvider).buildForAnalysis(
          global: global,
          partner: partner,
          includePartnerOverride: includePartnerOverride,
        );
  }

  return AnalysisRunPreparer(
    memory: ConversationMemoryAdapter(),
    resolvePartnerSummary: (conversation) =>
        ref.read(partnerContextResolverProvider).resolve(conversation),
    resolveEffectiveStyleContext: resolveEffectiveStyleContext,
    resolveSessionContext: (conversation) {
      final partnerId = conversation.partnerId?.trim();
      Partner? partner;
      if (partnerId != null && partnerId.isNotEmpty) {
        try {
          partner = ref.read(partnerRepositoryProvider).getById(partnerId);
        } catch (_) {
          // Latest defaults are convenience context, never an analysis gate.
          return conversation.sessionContext;
        }
      }
      return ScreenshotSessionContextDefaults.resolve(
        conversation: conversation,
        partner: partner,
      );
    },
    // 跨次連續性（閉環規則 8）：上一個 partner-scoped 有效 stage 是弱先驗，
    // 隨下一個分析片段送入 AnalyzeChat。partner-bound 走最新成功 history
    // event（Conversation 僅 legacy fallback，見 latestStageFor）；孤兒對話
    // 退回自身 currentGameStage 的嚴格解析，垃圾值回 null 不偽造。
    resolvePreviousStage: (conversation) {
      final partnerId = conversation.partnerId?.trim();
      if (partnerId == null || partnerId.isEmpty) {
        return GameStage.tryFromString(conversation.currentGameStage)?.name;
      }
      return const PartnerStageResolver()
          .latestStageFor(
            partnerId,
            ref.read(analysisHistoryRepositoryProvider).listRecent(),
            // Must include conversations that moved between partner cards.
            // The resolver uses the current Conversation owner as canonical;
            // passing only this partner's rows lets the persisted old owner
            // incorrectly claim the same event too.
            ref.read(conversationRepositoryProvider).getAllConversations(),
          )
          ?.name;
    },
    // 上一輪脈絡（Eric 2026-10-18）：同一個對象上一次的 v3 結果（燈號、決定、判讀）
    // 與那筆分析紀錄的最後幾則。跟對象背景同一道資料品質閘門（被標記可能混到別人就
    // 不帶）；紀錄被刪掉的那次不帶；讀本機資料出錯就不帶，絕不擋分析。
    resolvePreviousRound: (conversation) {
      final partnerId = conversation.partnerId?.trim();
      if (partnerId == null || partnerId.isEmpty) return null;
      try {
        if (ref.read(dataQualityFlagProvider(partnerId)).isFlagged) return null;
        final owner = ref.read(analysisRecordOwnerProvider);
        final records = ref.read(analysisRecordStoreProvider);
        return const PreviousRoundBuilder().build(
          current: conversation,
          partnerConversations:
              ref.read(conversationRepositoryProvider).listByPartner(partnerId),
          historyEvents:
              ref.read(analysisHistoryRepositoryProvider).listRecent(),
          liveRecordFor: (candidate) => owner == null
              ? null
              : records.currentFor(
                  ownerUserId: owner,
                  conversationId: candidate.id,
                ),
        );
      } catch (_) {
        return null;
      }
    },
  );
});

/// v3 判成關心或停時收回這位對象的 48 小時跟進提醒（見 [FollowUpSilencer]）。每次呼叫才解析
/// service，跟其他注入的 callable 一樣維持 per-call 新鮮度。
final analysisFollowUpSilencerProvider = Provider<FollowUpSilencer>(
  (ref) => (partnerId) => ref
      .read(followUpNotificationServiceProvider)
      .silenceForPartner(partnerId),
);

/// [AnalysisPersistenceCoordinator] 的工廠。畫面提供 UI callback；
/// 資料相依全部在這裡以具名 callable 解析（維持原 per-call read 新鮮度）。
typedef AnalysisPersistenceCoordinatorFactory = AnalysisPersistenceCoordinator
    Function({
  required String conversationId,
  required void Function() notifyStateChanged,
  required void Function(Conversation conversation) invalidateRecordViews,
  required AfterAnalysisPersisted afterAnalysisPersisted,
});

final analysisPersistenceCoordinatorFactoryProvider =
    Provider<AnalysisPersistenceCoordinatorFactory>((ref) {
  return ({
    required String conversationId,
    required void Function() notifyStateChanged,
    required void Function(Conversation conversation) invalidateRecordViews,
    required AfterAnalysisPersisted afterAnalysisPersisted,
  }) {
    return AnalysisPersistenceCoordinator(
      conversationId: conversationId,
      getConversation: (id) =>
          ref.read(conversationRepositoryProvider).getConversation(id),
      persistAnalysisCompleted: (
        conversation, {
        required expectedContentRevision,
      }) =>
          ref.read(conversationWriteControllerProvider.notifier).save(
                conversation,
                intent: ConversationSaveIntent.analysisCompleted,
                expectedContentRevision: expectedContentRevision,
              ),
      persistContentChanged: (conversation) =>
          ref.read(conversationWriteControllerProvider.notifier).save(
                conversation,
                intent: ConversationSaveIntent.contentChanged,
              ),
      markConversationActive: (conversation) => ref
          .read(conversationArchiveControllerProvider.notifier)
          .markActive(conversation),
      archiveMarkerFor: (conversation) {
        final entry =
            ref.read(conversationArchiveStoreProvider).entryFor(conversation);
        if (entry == null) return null;
        return ArchiveMarkerSnapshot(
          contentRevision: entry.contentRevision,
          isArchived: entry.status == ConversationArchiveStatus.archived,
        );
      },
      recordPort: AnalysisRecordPortAdapter(
        store: () => ref.read(analysisRecordStoreProvider),
      ),
      currentRecordOwnerUserId: () => ref.read(analysisRecordOwnerProvider),
      historyRepository: () => ref.read(analysisHistoryRepositoryProvider),
      trackFunnelOnce: (eventKey) =>
          ref.read(funnelTrackerProvider).trackOnce(eventKey),
      lastPayloadCharCount: () => ref
          .read(streamingAnalyzeProvider(conversationId).notifier)
          .lastPayloadCharCount,
      notifyStateChanged: notifyStateChanged,
      invalidateRecordViews: invalidateRecordViews,
      afterAnalysisPersisted: afterAnalysisPersisted,
      silenceFollowUp: (partnerId) =>
          ref.read(analysisFollowUpSilencerProvider)(partnerId),
    );
  };
});

/// [AnalysisSessionController] 的工廠：串流 notifier（autoDispose family，
/// 逐次解析）、訂閱權益預同步與當前對話快照都以具名 callable 注入。
typedef AnalysisSessionControllerFactory = AnalysisSessionController Function({
  required String conversationId,
  required AnalysisPersistenceCoordinator persistence,
});

final analysisSessionControllerFactoryProvider =
    Provider<AnalysisSessionControllerFactory>((ref) {
  return ({
    required String conversationId,
    required AnalysisPersistenceCoordinator persistence,
  }) {
    return AnalysisSessionController(
      conversationId: conversationId,
      startRun: ({
        required messages,
        sessionContext,
        conversationSummary,
        partnerSummary,
        effectiveStyleContext,
        knownContactName,
        previousStage,
        analysisFragmentStartIndex,
        previousAnalyzedCount,
        previousAnalyzedCharCount,
        nextCharBaseline,
        confirmedOvercharge,
        conversationMessageCount,
        analyzedMessageCount,
        conversationContentRevision,
        conversationPartnerId,
        isReconnectContext,
        previousRound,
      }) =>
          ref.read(streamingAnalyzeProvider(conversationId).notifier).start(
                messages: messages,
                sessionContext: sessionContext,
                conversationSummary: conversationSummary,
                partnerSummary: partnerSummary,
                effectiveStyleContext: effectiveStyleContext,
                knownContactName: knownContactName,
                previousStage: previousStage,
                analysisFragmentStartIndex: analysisFragmentStartIndex,
                previousAnalyzedCount: previousAnalyzedCount,
                previousAnalyzedCharCount: previousAnalyzedCharCount,
                nextCharBaseline: nextCharBaseline,
                confirmedOvercharge: confirmedOvercharge,
                conversationMessageCount: conversationMessageCount,
                analyzedMessageCount: analyzedMessageCount,
                conversationContentRevision: conversationContentRevision,
                conversationPartnerId: conversationPartnerId,
                isReconnectContext: isReconnectContext,
                previousRound: previousRound,
              ),
      retryRun: () => ref
          .read(streamingAnalyzeProvider(conversationId).notifier)
          .retryStream(),
      ensureServerEntitlementSynced: () => ref
          .read(subscriptionProvider.notifier)
          .ensureServerEntitlementSyncedForAnalysis(),
      currentConversation: () => ref.read(conversationProvider(conversationId)),
      persistence: persistence,
    );
  };
});

/// [ScreenshotImportCoordinator] 的工廠：對話讀寫、partner 查名與免費
/// OCR client 的組裝都在這裡。
typedef ScreenshotImportCoordinatorFactory = ScreenshotImportCoordinator
    Function({required String conversationId});

final screenshotImportCoordinatorFactoryProvider =
    Provider<ScreenshotImportCoordinatorFactory>((ref) {
  return ({required String conversationId}) {
    // 深 write operation：save 成功後 conversationProvider 失效恰好一次；
    // save 失敗或 conversation 缺席不失效。
    final writer = ImportedConversationWriter(
      save: (conversation) => ref
          .read(conversationWriteControllerProvider.notifier)
          .save(conversation),
      refreshConversationViews: () =>
          ref.invalidate(conversationProvider(conversationId)),
    );
    return ScreenshotImportCoordinator(
      conversationId: conversationId,
      getConversation: (id) =>
          ref.read(conversationRepositoryProvider).getConversation(id),
      createConversation: ({
        required name,
        required messages,
        partnerId,
      }) =>
          ref.read(conversationWriteControllerProvider.notifier).create(
                name: name,
                messages: messages,
                partnerId: partnerId,
              ),
      persistImportedConversation: writer.persist,
      partnerById: (partnerId) =>
          ref.read(partnerRepositoryProvider).getById(partnerId),
      recognizeScreenshots: AnalysisAuxiliaryClient().recognizeScreenshots,
      recognitionCache: const OcrRecognitionCacheAdapter(),
    );
  };
});

/// [ReplyIterationCoordinator] 的工廠：exactly-once session 與微調稿
/// 暫存的 Hive 組裝、輔助 client 建構都收在這裡（box 取用維持 lazy，
/// 首次真正讀寫才碰 Hive）。
final replyIterationCoordinatorFactoryProvider =
    Provider<ReplyIterationCoordinator Function()>((ref) {
  return () {
    final auxiliaryClient = AnalysisAuxiliaryClient();
    return ReplyIterationCoordinator(
      billing: OptimizeBillingAdapter(
        session: OptimizeMessageRequestIdSession(
          store: HiveOptimizeMessagePendingRequestStore(
            () => StorageService.settingsBox,
          ),
        ),
      ),
      draftStore: ReplyRefineDraftAdapter(
        store: HiveReplyRefineDraftStore(
          () => StorageService.settingsBox,
        ),
      ),
      optimizeDraft: auxiliaryClient.optimizeDraft,
      refineReply: auxiliaryClient.refineReply,
    );
  };
});

/// 任務卡「再調一下」整個 App 共用的狀態（#128 規格 3.2、3.5、3.7）：同一張卡的門、這次開 App 期間當成用完的卡、
/// 每個帳號今天的免費次數、功能停用。整個 App 只有一份（不跟著畫面消失）。
final guideV3RefineSessionProvider = Provider<GuideV3RefineSession>((ref) {
  final session = GuideV3RefineSession();
  ref.onDispose(session.dispose);
  return session;
});

/// 現在登入的帳號（任務卡「再調一下」的帳號核對：入口、開面板、每次 HTTP 前、回程、採用前）。測試可以換掉。
final guideV3RefineCurrentUserIdProvider = Provider<String? Function()>(
  (ref) => () => SupabaseService.currentUser?.id,
);

/// 任務卡「再調一下」的協調器：每張卡的紀錄跟微調草稿都在加密的 settings box（每張卡的紀錄登出時清掉，刪帳號時
/// `StorageService.clearAll()` 整個清；草稿登出後留著，照帳號分開），傳輸每一次 HTTP 前才從同一份登入狀態取帳號和權杖。同一個帳號登入期間一份
/// （Hive 寫不進去的待確認記在它的記憶體裡，這次開 App 期間照樣能查回）。
final guideV3CardRefineCoordinatorProvider =
    Provider<GuideV3CardRefineCoordinator>((ref) {
  // 登入的帳號換了（含登出）就重建：記憶體裡的待確認跟著清掉，不會留到下一個帳號或同一個帳號重新登入之後
  // （程式主審第 1 輪 P2-2）。Hive 那一份登出時由 `GuideV3CardRefineSignOutCleanup` 清，刪帳號由
  // `StorageService.clearAll()` 清。
  ref.watch(authConversationScopeProvider.select((auth) => auth.valueOrNull));
  return GuideV3CardRefineCoordinator(
    records: HiveGuideV3CardRefineStore(() => StorageService.settingsBox),
    drafts: ReplyRefineDraftAdapter(
      store: HiveReplyRefineDraftStore(() => StorageService.settingsBox),
    ),
    send: GuideV3RefineTransport().send,
    session: ref.watch(guideV3RefineSessionProvider),
    newRequestId: () => const Uuid().v4(),
    currentUserId: ref.watch(guideV3RefineCurrentUserIdProvider),
    // 登出、刪帳號清掉本機資料時一開始就往前：還在跑的舊工作之後不再寫回去（程式主審第 2 輪 P2-3）。
    localDataEpoch: () => StorageService.localDataEpoch,
  );
});
