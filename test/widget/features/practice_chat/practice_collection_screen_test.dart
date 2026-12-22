import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderParagraph;
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_svg/flutter_svg.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hive_ce/hive_ce.dart' show Box;
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_girl_catalog.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_girl_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_girl_rarity.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_collection_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_collection_guides.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_draw_ceremony.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_draw_sfx.dart';
import 'package:vibesync/app/routes.dart' show buildPracticeCollectionScreen;
import 'package:vibesync/features/onboarding/presentation/screens/onboarding_screen.dart'
    show OnboardingScreen;
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/domain/services/subscription_tier_helper.dart';
import 'package:vibesync/features/subscription/presentation/paywall_entry.dart';
import 'package:vibesync/features/subscription/presentation/quota_copy.dart';

import '../../../helpers/fake_practice_guide.dart';
import '../../../helpers/onboarding_test_harness.dart'
    show
        OnboardingDevice,
        applyDeviceFrame,
        iPhone14Frame,
        iPhoneSEFrame,
        loadOnboardingRealFonts;

/// 同其他 widget test 的 seeded-notifier idiom：constructor 在 super 同步初始化後
/// 直接覆寫 state；無 Supabase user 時後續 async 初始化全 no-op。
class _SeededSubscriptionNotifier extends SubscriptionNotifier {
  _SeededSubscriptionNotifier(SubscriptionState seed) {
    state = seed;
  }
}

/// 方案由測試切換（模擬在付費頁買了方案）；背景同步不會把它刷回免費。
class _SwitchableSubscriptionNotifier extends SubscriptionNotifier {
  _SwitchableSubscriptionNotifier(this._current) {
    state = _current;
  }

  SubscriptionState _current;

  void switchTo(SubscriptionState next) => state = _current = next;

  @override
  Future<void> syncWithRevenueCat() async => state = _current;

  @override
  Future<void> refresh() async => state = _current;
}

class _UnusedPracticeSessionBox extends Fake implements Box<PracticeSession> {}

class _FakePracticeSessionRepository extends PracticeSessionRepository {
  _FakePracticeSessionRepository() : super(_UnusedPracticeSessionBox());

  @override
  List<PracticeSession> recentSessions() => const [];

  @override
  Future<void> save(PracticeSession session) async {}
}

/// 圖鑑翻牌鈕 gating 測試絕不打 API：任何真呼叫直接炸出來。
PracticeChatApiService _unusedApi() => PracticeChatApiService(
      invoker: (name, {required body}) async =>
          throw UnimplementedError('collection test 不應打 practice-chat'),
    );

/// 進場發首抽的 API 替身（Onboarding 第 1 步）：只接 grant_onboarding_draw_bonus、
/// 記呼叫次數；[fail] 時回 500，API 會丟例外，畫面要吞掉。
class _GrantRecorder {
  _GrantRecorder({this.fail = false});

  final bool fail;
  int grantCalls = 0;

  PracticeChatApiService api() => PracticeChatApiService(
        invoker: (name, {required body}) async {
          if (body['mode'] != 'grant_onboarding_draw_bonus') {
            throw UnimplementedError('collection test 只接發首抽：${body['mode']}');
          }
          grantCalls++;
          return fail
              ? const PracticeInvokeResponse(
                  status: 500,
                  data: {'error': 'bonus_grant_failed'},
                )
              : const PracticeInvokeResponse(
                  status: 200,
                  data: {'granted': true, 'consumed': false},
                );
        },
      );
}

/// 真的圖鑑 notifier 用的 API 替身（#143 主審 P2）：practice_collection 第 i 次照
/// [collections]`[i]` 回（回一個永遠不完成的 Future＝卡住，讓 15 秒的 timeout 觸發）；
/// 進場發首抽照樣記次數、回成功（設了 [grantGate] 就卡到它完成才發下來）。draw_status
/// 照 server 的樣子回：首抽發下來之前 0 次，發下來之後「剩 1 次」（#143 主審第 2 輪 P3）。
class _CollectionTimeoutApi {
  _CollectionTimeoutApi(this.collections, {this.grantGate});

  final List<Future<PracticeInvokeResponse> Function()> collections;
  final Completer<void>? grantGate;
  int collectionCalls = 0;
  int grantCalls = 0;

  /// 伺服器那邊首抽發下來了沒（[_ServerDrawController] 的翻牌照它收場）。
  bool granted = false;

  /// 設了就是已經換成付費方案：draw_status 照這個數字回這一窗的免費翻牌次數，不看首抽。
  int? planAllowance;

  PracticeChatApiService api() => PracticeChatApiService(
        invoker: (name, {required body}) async {
          switch (body['mode']) {
            case 'practice_collection':
              return collections[collectionCalls++]();
            case 'grant_onboarding_draw_bonus':
              grantCalls++;
              await grantGate?.future;
              granted = true;
              return const PracticeInvokeResponse(
                status: 200,
                data: {'granted': true, 'consumed': false},
              );
            case 'draw_status':
              final allowance = planAllowance ?? (granted ? 1 : 0);
              return PracticeInvokeResponse(
                status: 200,
                data: {
                  'draw': {
                    'freeAllowance': allowance,
                    'freeUsed': 0,
                    'freeRemaining': allowance,
                    'nextResetAt': '2999-01-01T04:00:00.000Z',
                  },
                },
              );
            default:
              throw UnimplementedError('圖鑑逾時測試不接 ${body['mode']}');
          }
        },
      );
}

PracticeInvokeResponse _collectionOf(Set<String> ids) =>
    PracticeInvokeResponse(status: 200, data: {'profileIds': ids.toList()});

/// 首抽發放與第一次翻牌的競態（Codex 主審第 1 輪 P2）：發放卡在 [grant] 完成之前；
/// draw_status 照 server 的樣子回——首抽發下來之前 0 次，發下來之後「剩 1 次」。
class _DelayedGrantApi {
  final grant = Completer<void>();

  /// 發放回 500（API 丟例外，畫面吞掉）。
  bool grantFails = false;
  int grantCalls = 0;

  bool get _granted => grant.isCompleted && !grantFails;

  PracticeChatApiService api() => PracticeChatApiService(
        invoker: (name, {required body}) async {
          switch (body['mode']) {
            case 'grant_onboarding_draw_bonus':
              grantCalls++;
              await grant.future;
              return grantFails
                  ? const PracticeInvokeResponse(
                      status: 500,
                      data: {'error': 'bonus_grant_failed'},
                    )
                  : const PracticeInvokeResponse(
                      status: 200,
                      data: {'granted': true, 'consumed': false},
                    );
            case 'draw_status':
              return PracticeInvokeResponse(
                status: 200,
                data: {
                  'draw': {
                    'freeAllowance': _granted ? 1 : 0,
                    'freeUsed': 0,
                    'freeRemaining': _granted ? 1 : 0,
                    'nextResetAt': '2999-01-01T04:00:00.000Z',
                  },
                },
              );
            default:
              throw UnimplementedError('競態測試不接 ${body['mode']}');
          }
        },
      );
}

/// 買完方案、額度補水還在路上（2026-10-30 dogfood）：draw_status 照 server 的樣子回
/// [freeAllowance]／[freeUsed]（回應當下才讀，測試可以先改再放行）。第 i 次呼叫設了
/// [gates]`[i]` 就卡到它完成才回；從第 [failFrom] 次起回 500（補水失敗）。進場發首抽
/// 一律回 500（畫面吞掉，不會多補水一次）。
class _StatusApi {
  int freeAllowance = 1;
  int freeUsed = 1;

  /// 加抽價（抽卡額度改版 D13：Essential 5、其他 0）；null＝舊伺服器沒帶。
  int? extraCost;

  /// 下一次重置點；設成過去的時間可以模擬「停在圖鑑跨過中午」。
  String nextResetAt = '2999-01-01T04:00:00.000Z';
  final gates = <int, Completer<void>>{};
  int? failFrom;
  int statusCalls = 0;

  PracticeChatApiService api() => PracticeChatApiService(
        invoker: (name, {required body}) async {
          switch (body['mode']) {
            case 'grant_onboarding_draw_bonus':
              return const PracticeInvokeResponse(
                status: 500,
                data: {'error': 'bonus_grant_failed'},
              );
            case 'draw_status':
              final call = statusCalls++;
              final pending = gates[call];
              if (pending != null) await pending.future;
              final failAt = failFrom;
              if (failAt != null && call >= failAt) {
                return const PracticeInvokeResponse(
                  status: 500,
                  data: {'error': 'draw_status_failed'},
                );
              }
              return PracticeInvokeResponse(
                status: 200,
                data: {
                  'draw': {
                    'freeAllowance': freeAllowance,
                    'freeUsed': freeUsed,
                    'freeRemaining': freeAllowance - freeUsed,
                    if (extraCost != null) 'extraCostMessages': extraCost,
                    'nextResetAt': nextResetAt,
                  },
                },
              );
            default:
              throw UnimplementedError('補水測試不接 ${body['mode']}');
          }
        },
      );
}

/// 額度補水走真的（[_DelayedGrantApi] 回 draw_status），翻牌只記次數；server 的翻牌
/// 結果由測試用 [debugSetState] 模擬。
class _GrantRaceController extends PracticeChatController {
  _GrantRaceController(PracticeChatState seed, PracticeChatApiService api)
      : super(
          api: api,
          repository: _FakePracticeSessionRepository(),
          sessionId: seed.sessionId,
          createdAt: seed.createdAt,
        ) {
    state = seed;
  }

  int drawCalls = 0;
  bool? lastDrawConfirmPaidExtra;

  /// 模擬上一次翻牌沒拿到結果、還能用同一個 requestId 重送（同 [_DrawSpyController.resumableDraw]）。
  bool resumableDraw = false;

  @override
  bool get hasResumableDrawRequest => resumableDraw;

  @override
  Future<void> drawNewPracticeGirl({
    bool srTicket = false,
    bool confirmPaidExtra = false,
    int? confirmPaidExtraCost,
  }) async {
    drawCalls++;
    lastDrawConfirmPaidExtra = confirmPaidExtra;
  }

  void debugSetState(PracticeChatState next) => state = next;
}

/// 翻牌照伺服器的樣子收場（#143 主審第 2 輪 P3）：伺服器還沒有那一次首抽
/// （[serverGranted] 是 false）就回 402，畫面會照真的流程進付費頁；有了就抽得到（這裡
/// 不演儀式，只記次數）。額度補水走真的（同 [_GrantRaceController]）。
class _ServerDrawController extends _GrantRaceController {
  _ServerDrawController(super.seed, super.api, {required this.serverGranted});

  final bool Function() serverGranted;

  /// 伺服器還沒有首抽就送出的翻牌（回了 402）。
  int drawsWithoutGrant = 0;

  @override
  Future<void> drawNewPracticeGirl({
    bool srTicket = false,
    bool confirmPaidExtra = false,
    int? confirmPaidExtraCost,
  }) async {
    await super.drawNewPracticeGirl(
      srTicket: srTicket,
      confirmPaidExtra: confirmPaidExtra,
      confirmPaidExtraCost: confirmPaidExtraCost,
    );
    if (serverGranted()) return;
    drawsWithoutGrant++;
    debugSetState(
      currentState.copyWith(drawStatus: PracticeDrawStatus.drawing),
    );
    await Future<void>.delayed(Duration.zero);
    debugSetState(
      _lockedSeed(upgradeRequired: true, errorMessage: '升級後每天可以翻更多陪練女孩。'),
    );
  }
}

/// 同 practice_chat_screen_style_test 的 seeded-controller idiom。
class _SeededPracticeChatController extends PracticeChatController {
  _SeededPracticeChatController(PracticeChatState seed)
      : super(
          api: _unusedApi(),
          repository: _FakePracticeSessionRepository(),
          sessionId: seed.sessionId,
          createdAt: seed.createdAt,
        ) {
    state = seed;
  }
}

/// 翻牌鈕 gating spy：只錄呼叫次數（draw 不真的抽），並開縫讓測試切 state。
class _DrawSpyController extends _SeededPracticeChatController {
  _DrawSpyController(super.seed);

  int drawCalls = 0;

  /// 帶著扣額度同意送出的翻牌（確認窗按了確認）。
  int paidConsentCalls = 0;
  int lockQuotaCalls = 0;
  String? lastLockMessage;
  bool? lastDrawSrTicket;
  bool? lastDrawConfirmPaidExtra;
  int? lastDrawConfirmPaidExtraCost;

  /// 模擬上一次翻牌沒拿到結果、還能用同一個 requestId 重送。
  bool resumableDraw = false;

  @override
  bool get hasResumableDrawRequest => resumableDraw;

  @override
  Future<void> drawNewPracticeGirl({
    bool srTicket = false,
    bool confirmPaidExtra = false,
    int? confirmPaidExtraCost,
  }) async {
    drawCalls++;
    if (confirmPaidExtra) paidConsentCalls++;
    lastDrawSrTicket = srTicket;
    lastDrawConfirmPaidExtra = confirmPaidExtra;
    lastDrawConfirmPaidExtraCost = confirmPaidExtraCost;
  }

  @override
  void lockDrawQuotaExceeded({required String message}) {
    lockQuotaCalls++;
    lastLockMessage = message;
    super.lockDrawQuotaExceeded(message: message);
  }

  /// 額度列 v2：圖鑑進場的唯讀補水呼叫計數（不真打 API）。
  int quotaStatusRefreshCalls = 0;

  @override
  Future<void> refreshDrawQuotaStatus() async {
    quotaStatusRefreshCalls++;
  }

  /// StateNotifier 的 state setter 是 protected，只能從子類開縫給測試切狀態。
  void debugSetState(PracticeChatState next) => state = next;
}

PracticeChatState _lockedSeed({
  bool upgradeRequired = false,
  bool quotaExceeded = false,
  String? errorMessage,
}) {
  return PracticeChatState(
    sessionId: 'collection-gating-test',
    createdAt: DateTime(2026, 7, 3, 12),
    girl: null,
    personaId: '',
    personaLabel: '',
    difficulty: 'normal',
    difficultyLabel: '一般',
    drawStatus: PracticeDrawStatus.locked,
    drawUpgradeRequired: upgradeRequired,
    drawQuotaExceeded: quotaExceeded,
    errorMessage: errorMessage,
  );
}

/// 伺服器的下一次重置點：下一次台北中午 12 點（UTC+8 無日光節約）。
DateTime _nextTaipeiNoon(DateTime now) {
  final taipei = now.toUtc().add(const Duration(hours: 8));
  var noon = DateTime.utc(taipei.year, taipei.month, taipei.day, 12)
      .subtract(const Duration(hours: 8));
  if (!now.isBefore(noon)) noon = noon.add(const Duration(days: 1));
  return noon;
}

PracticeChatState _revealedSeed({
  int? freeAllowance,
  int? freeRemaining,
  int? extraCost,
  bool quotaExceeded = false,
}) {
  final girl = practiceGirlProfiles.first;
  return PracticeChatState(
    sessionId: 'collection-gating-test',
    createdAt: DateTime(2026, 7, 3, 12),
    girl: girl,
    personaId: girl.personaId,
    personaLabel: '',
    difficulty: 'normal',
    difficultyLabel: '一般',
    drawFreeAllowance: freeAllowance,
    drawFreeRemaining: freeRemaining,
    drawExtraCost: extraCost,
    drawQuotaExceeded: quotaExceeded,
  );
}

const _paidSubscription = SubscriptionState(
  tier: SubscriptionTierHelper.starter,
  monthlyLimit: 100,
  dailyLimit: 30,
);

const _essentialSubscription = SubscriptionState(
  tier: SubscriptionTierHelper.essential,
  monthlyLimit: 800,
  dailyLimit: 120,
);

/// 付費方案今天的翻牌用完了（Onboarding 第 2 步）：翻牌是台北中午 12 點恢復，不是
/// 「明天」；Starter 可以升級，Essential 只講恢復時間。
const _drawUsedUpUpgradeable = '今天的翻牌用完了，每天中午 12 點恢復；也可以升級。';
const _drawUsedUpTopTier = '今天的翻牌用完了，每天中午 12 點恢復。';

/// 機率怎麼隨收藏改變（還沒集滿時，翻牌鈕這一區與扣額度確認窗都講）。
const _drawOddsNote = '某個稀有度收藏完後，它的機率依 SR、R、N 的順序轉給還有新角色的稀有度';

/// 假的練習室資料關卡（#176 主審第 1 輪）：測試直接切換狀態，每切一次世代加一並通知。
class _FakePracticeDataGate implements PracticeDataGateHandle {
  PracticeDataAccess _access = const PracticeDataAccess(
    status: PracticeDataStatus.ready,
    ownerId: 'user-a',
    generation: 1,
  );
  final _changes = StreamController<PracticeDataAccess>.broadcast();
  int retries = 0;

  @override
  PracticeDataAccess get access => _access;

  @override
  Stream<PracticeDataAccess> get changes => _changes.stream;

  @override
  String? currentUserId() => _access.ownerId;

  @override
  Future<void> retry() async => retries++;

  @override
  Future<void> waitUntilSettled() async {}

  void set(PracticeDataStatus status, {String? owner}) {
    _access = PracticeDataAccess(
      status: status,
      ownerId: owner,
      generation: _access.generation + 1,
    );
    _changes.add(_access);
  }

  Future<void> close() => _changes.close();
}

/// 付費帳號、送的那張 SR 券還沒用。
class _UnusedSrTicket extends SrTicketStatusNotifier {
  @override
  Future<SrTicketStatus> build() async =>
      (eligible: true, granted: true, consumed: false);
}

class _SeededCollection extends PracticeCollectionNotifier {
  _SeededCollection(this._ids);

  final Set<String> _ids;

  /// 測試裡沒有登入的帳號：收藏的主人也記成 null，畫面才會拿來用（#186 第 7 件）。
  @override
  Future<PracticeCollection> build() async =>
      PracticeCollection(owner: null, profileIds: _ids);
}

/// 圖鑑照現在的資料主人回（#176 主審第 2 輪第 3 件：A、B 各有自己的收藏），關卡一變就重抓。
/// 這組測試沒有登入的帳號，收藏的主人記成 null；收藏帶著主人、換帳號時不沿用上一個帳號的那一份，
/// 另見「#186 第 7 件」那一組（用真的圖鑑 notifier）。
class _OwnerCollection extends PracticeCollectionNotifier {
  _OwnerCollection(this._byOwner);

  final Map<String, Set<String>> _byOwner;

  @override
  Future<PracticeCollection> build() async => PracticeCollection(
        owner: null,
        profileIds: _byOwner[ref.watch(practiceDataAccessProvider).ownerId] ??
            const <String>{},
      );
}

/// 一張都沒有的圖鑑，標的是固定的帳號、不跟著「圖鑑的主人」重讀：上一個帳號的那一份還留著、
/// 現在帳號的還沒讀到。[retag] 換成另一個帳號讀到的那一份（#186 第 7 件預審 P3-1）。
class _TaggedEmptyCollection extends PracticeCollectionNotifier {
  _TaggedEmptyCollection(this._owner);

  String? _owner;

  @override
  Future<PracticeCollection> build() async =>
      PracticeCollection(owner: _owner, profileIds: const <String>{});

  void retag(String? owner) {
    _owner = owner;
    ref.invalidateSelf();
  }
}

/// 圖鑑一直載不到（網路慢、讀取還沒回來）：build 永遠不完成。
class _PendingCollection extends PracticeCollectionNotifier {
  @override
  Future<PracticeCollection> build() => Completer<PracticeCollection>().future;
}

List<Override> _collectionOverrides({
  Set<String> unlocked = const {},
  PracticeChatController? controller,
  SubscriptionState subscription = const SubscriptionState(),
  SubscriptionNotifier? subscriptionNotifier,
  PracticeCollectionNotifier? collectionNotifier,
  VoidCallback? onSubscriptionRefresh,
  PracticeChatApiService? api,
  Stream<String?>? owners,
}) {
  return [
    practiceCollectionProvider
        .overrideWith(() => collectionNotifier ?? _SeededCollection(unlocked)),
    // 圖鑑的主人：沒指定就明確給 null，跟假圖鑑記的主人一樣，不靠 Supabase 沒初始化剛好讀成 null
    // （#186 第 7 件預審 P3-2）。
    practiceCollectionOwnerProvider
        .overrideWith((ref) => owners ?? Stream.value(null)),
    practiceChatControllerProvider.overrideWith(
      (ref) => controller ?? _SeededPracticeChatController(_revealedSeed()),
    ),
    // 免費＋圖鑑 0 張進場會發首抽：沒指定替身就用一打就炸的 API，失敗由畫面吞掉。
    practiceChatApiServiceProvider.overrideWithValue(api ?? _unusedApi()),
    subscriptionProvider.overrideWith(
      (ref) =>
          subscriptionNotifier ?? _SeededSubscriptionNotifier(subscription),
    ),
    // 402 導 paywall 順帶的訂閱重同步 seam：測試絕不打網路，只記呼叫。
    subscriptionScreenRefreshProvider.overrideWithValue(() async {
      onSubscriptionRefresh?.call();
    }),
  ];
}

Widget collectionApp({
  Set<String> unlocked = const {},
  PracticeChatController? controller,
  SubscriptionState subscription = const SubscriptionState(),
  SubscriptionNotifier? subscriptionNotifier,
  PracticeCollectionNotifier? collectionNotifier,
  bool showOnboardingGuide = false,
  PracticeChatApiService? api,
  Widget? home,
  Stream<String?>? owners,
}) {
  return ProviderScope(
    overrides: _collectionOverrides(
      unlocked: unlocked,
      controller: controller,
      subscription: subscription,
      subscriptionNotifier: subscriptionNotifier,
      collectionNotifier: collectionNotifier,
      api: api,
      owners: owners,
    ),
    child: MaterialApp(
      home: home ??
          PracticeCollectionScreen(
            showOnboardingGuide: showOnboardingGuide,
          ),
    ),
  );
}

/// 帶 /paywall stub 的 router 版：驗證翻牌鈕 gating 導頁行為。
Widget collectionRouterApp({
  Set<String> unlocked = const {},
  PracticeChatController? controller,
  SubscriptionState subscription = const SubscriptionState(),
  SubscriptionNotifier? subscriptionNotifier,
  VoidCallback? onSubscriptionRefresh,
  PracticeChatApiService? api,
  PracticeCollectionNotifier? collectionNotifier,
  List<Override> overrides = const [],
}) {
  return ProviderScope(
    overrides: [
      ..._collectionOverrides(
        unlocked: unlocked,
        controller: controller,
        subscription: subscription,
        subscriptionNotifier: subscriptionNotifier,
        collectionNotifier: collectionNotifier,
        onSubscriptionRefresh: onSubscriptionRefresh,
        api: api,
      ),
      ...overrides,
    ],
    child: MaterialApp.router(routerConfig: _collectionTestRouter()),
  );
}

/// 圖鑑＋付費頁、聊天頁替身的路由（[collectionRouterApp] 與自己帶 container 的測試共用）。
GoRouter _collectionTestRouter() => GoRouter(
      routes: [
        GoRoute(
          path: '/',
          builder: (context, state) => const PracticeCollectionScreen(),
        ),
        GoRoute(
          path: '/paywall',
          // 替身把入口印出來：翻牌撞牆要帶 practiceDraw（Onboarding 第 2 步）。
          builder: (context, state) => Scaffold(
            body: Column(
              children: [
                const Text('paywall-stub', key: ValueKey('paywall-stub')),
                Text('entry:${PaywallEntry.fromRouteExtra(state.extra).name}'),
              ],
            ),
          ),
        ),
        GoRoute(
          path: '/practice-chat',
          builder: (context, state) => Scaffold(
            body: Text('chat:${state.uri.queryParameters['profileId']}'),
          ),
        ),
      ],
    );

/// 記下圖鑑之後推了哪些頁（不算一開始的首頁）。
class _PushRecorder extends NavigatorObserver {
  final pushed = <String?>[];

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) {
    if (previousRoute != null) pushed.add(route.settings.name);
  }
}

/// 圖鑑讀得慢：抽牌開始時還沒讀到（不知道抽前有誰），[loaded] 完成才有。
class _LateCollection extends PracticeCollectionNotifier {
  final loaded = Completer<Set<String>>();

  @override
  Future<PracticeCollection> build() async =>
      PracticeCollection(owner: null, profileIds: await loaded.future);
}

/// 引導對話框的小尾巴（私有元件，用型別名稱找）。
final Finder _guideBubbleTail = find.byWidgetPredicate(
  (widget) => widget.runtimeType.toString() == '_GuideBubbleTail',
  description: '_GuideBubbleTail',
);

void main() {
  // ── #176 主審第 1 輪：練習室資料關卡沒放行時，圖鑑只顯示整理中或［再試一次］，不建聊天控制器、不重抓額度列；
  // 重新放行（換帳號後整理好、按了再試一次）就回到圖鑑，額度列跟伺服器重抓一次 ──
  group('#176 練習室資料關卡', () {
    late _FakePracticeDataGate gate;
    late int builds;
    _DrawSpyController? latest;

    setUp(() {
      gate = _FakePracticeDataGate();
      builds = 0;
      latest = null;
    });

    tearDown(() async {
      await gate.close();
    });

    Widget gatedApp() => ProviderScope(
          overrides: [
            practiceCollectionProvider
                .overrideWith(() => _SeededCollection(const {})),
            practiceChatControllerProvider.overrideWith((ref) {
              builds++;
              return latest = _DrawSpyController(_revealedSeed());
            }),
            practiceChatApiServiceProvider.overrideWithValue(_unusedApi()),
            subscriptionProvider.overrideWith(
              (ref) => _SeededSubscriptionNotifier(const SubscriptionState()),
            ),
            subscriptionScreenRefreshProvider.overrideWithValue(() async {}),
            practiceDataGateProvider.overrideWithValue(gate),
            ...unlockedPracticeAccounts(gate, ['user-a', 'user-b']),
          ],
          child: const MaterialApp(home: PracticeCollectionScreen()),
        );

    testWidgets('整理中：圖鑑只顯示整理中，不建聊天控制器、不重抓額度列', (tester) async {
      gate.set(PracticeDataStatus.syncing);
      await tester.pumpWidget(gatedApp());
      await tester.pump();
      await tester.pump();

      expect(find.byKey(const ValueKey('practice-data-gate')), findsOneWidget);
      expect(find.text('角色圖鑑'), findsOneWidget);
      expect(find.text('正在整理練習室資料…'), findsOneWidget);
      expect(builds, 0);
    });

    testWidgets('清不掉 →［再試一次］；重新放行就回到圖鑑，額度列跟伺服器重抓一次', (tester) async {
      gate.set(PracticeDataStatus.failed);
      await tester.pumpWidget(gatedApp());
      await tester.pump();

      expect(find.text('練習室資料還沒整理好'), findsOneWidget);
      await tester.tap(find.text('再試一次'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(gate.retries, 1);
      expect(builds, 0);

      gate.set(PracticeDataStatus.ready, owner: 'user-a');
      await tester.pump();
      await tester.pump();

      expect(find.byKey(const ValueKey('practice-data-gate')), findsNothing);
      expect(builds, 1);
      expect(latest!.quotaStatusRefreshCalls, 1);
      expect(tester.takeException(), isNull);
    });
  });

  // ── #176 主審第 2 輪第 2、3 件：A 在圖鑑按了翻牌、還在等（首抽、額度補水、確認窗）的時候換成 B，等完不能
  // 拿 B 的控制器、用 B 的身分送出；A 翻到卡還沒收就換成 B，B 的圖鑑不留 A 的翻牌暫存 ──
  group('#176 主審第 2 輪：圖鑑等待中換帳號', () {
    const drawButton = ValueKey('collection-draw-button');
    const confirmKey = ValueKey('collection-draw-confirm');
    const countKey = ValueKey('collection-completion-count');
    late _FakePracticeDataGate gate;

    setUp(() => gate = _FakePracticeDataGate());
    tearDown(() => gate.close());

    /// 聊天控制器跟著關卡重建（同 production）：放行給 B 時建的是 B 的新控制器。
    Widget gatedApp({
      required PracticeChatController Function(String? owner) controllerFor,
      PracticeCollectionNotifier Function()? collection,
      SubscriptionState subscription = const SubscriptionState(),
      PracticeChatApiService? api,
    }) =>
        ProviderScope(
          overrides: [
            practiceCollectionProvider.overrideWith(
              collection ?? () => _SeededCollection({'practice_girl_001'}),
            ),
            practiceChatControllerProvider.overrideWith(
              (ref) =>
                  controllerFor(ref.watch(practiceDataAccessProvider).ownerId),
            ),
            practiceChatApiServiceProvider
                .overrideWithValue(api ?? _unusedApi()),
            subscriptionProvider.overrideWith(
              (ref) => _SeededSubscriptionNotifier(subscription),
            ),
            subscriptionScreenRefreshProvider.overrideWithValue(() async {}),
            practiceDataGateProvider.overrideWithValue(gate),
            ...unlockedPracticeAccounts(gate, ['user-a', 'user-b']),
          ],
          child: const MaterialApp(home: PracticeCollectionScreen()),
        );

    Future<void> pumpApp(WidgetTester tester, Widget app) async {
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(app);
      await tester.pump();
    }

    /// 換成 B：關卡先整理（圖鑑只顯示整理中），再放行給 B。關卡的通知走串流、晚一拍才到：畫面停著沒在動
    /// 的時候，第一個 pump 只把通知送到，第二個才重畫。
    Future<void> switchToB(WidgetTester tester) async {
      gate.set(PracticeDataStatus.syncing);
      await tester.pump();
      await tester.pump();
      expect(find.byKey(const ValueKey('practice-data-gate')), findsOneWidget);
      gate.set(PracticeDataStatus.ready, owner: 'user-b');
      await tester.pump();
      await tester.pump();
      expect(find.byKey(const ValueKey('practice-data-gate')), findsNothing);
    }

    String countText(WidgetTester tester) =>
        tester.widget<Text>(find.byKey(countKey)).data!;

    double countScale(WidgetTester tester) => tester
        .widget<Transform>(
          find
              .ancestor(
                  of: find.byKey(countKey), matching: find.byType(Transform))
              .first,
        )
        .transform
        .entry(0, 0);

    testWidgets('等首抽發完的時候換成 B：等完不拿 B 的控制器翻牌（B 放行之後才解除 A 的等待）', (tester) async {
      final grants = _DelayedGrantApi();
      final controllers = <String?, _DrawSpyController>{};
      await pumpApp(
        tester,
        gatedApp(
          controllerFor: (owner) =>
              controllers[owner] = _DrawSpyController(_lockedSeed()),
          collection: () => _SeededCollection(const {}),
          api: grants.api(),
        ),
      );
      await tester.pump();
      expect(grants.grantCalls, 1, reason: 'A 的首抽卡在半路');

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      expect(controllers['user-a']!.drawCalls, 0, reason: '首抽還沒發下來，先等');

      await switchToB(tester);
      grants.grant.complete(); // A 等的首抽這時才發下來
      await tester.pump();
      await tester.pump();

      expect(controllers['user-b']!.drawCalls, 0, reason: 'A 按的翻牌不能用 B 的身分送出');
      expect(controllers['user-a']!.drawCalls, 0);
      expect(find.byType(SnackBar), findsNothing);
    });

    testWidgets('等額度補水回來的時候換成 B：等完不拿 B 的控制器翻牌', (tester) async {
      final entryGate = Completer<void>();
      final statusApi = _StatusApi()..gates[0] = entryGate;
      final created = <PracticeChatController>[];
      _DrawSpyController? b;
      await pumpApp(
        tester,
        gatedApp(
          controllerFor: (owner) {
            final controller = owner == 'user-b'
                ? b = _DrawSpyController(
                    _revealedSeed(freeAllowance: 2, freeRemaining: 1),
                  )
                : _GrantRaceController(
                    _revealedSeed(freeAllowance: 2, freeRemaining: 1),
                    statusApi.api(),
                  );
            created.add(controller);
            return controller;
          },
          subscription: _paidSubscription,
          api: statusApi.api(),
        ),
      );
      await tester.pump();
      expect(statusApi.statusCalls, 1, reason: 'A 進頁的補水卡在半路');

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      final a = created.first as _GrantRaceController;
      expect(a.drawCalls, 0, reason: '補水還沒回來，先等');

      await switchToB(tester);
      entryGate.complete(); // A 等的補水這時才回來
      await tester.pump();
      await tester.pump();

      expect(b!.drawCalls, 0, reason: 'A 按的翻牌不能用 B 的身分送出');
      expect(a.drawCalls, 0);
      expect(find.byType(SnackBar), findsNothing);
    });

    testWidgets('扣額度確認窗開著的時候換成 B：B 按了確認也不送', (tester) async {
      final controllers = <String?, _DrawSpyController>{};
      await pumpApp(
        tester,
        gatedApp(
          controllerFor: (owner) => controllers[owner] = _DrawSpyController(
            _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20),
          ),
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle();
      expect(find.text('要用 20 則多翻一位嗎？'), findsOneWidget);

      await switchToB(tester);
      await tester.tap(find.byKey(confirmKey));
      await tester.pumpAndSettle();

      expect(controllers['user-b']!.drawCalls, 0, reason: '確認是 A 按開的那個窗');
      expect(controllers['user-a']!.drawCalls, 0);
      expect(find.byType(AlertDialog), findsNothing);
    });

    testWidgets('伺服器回 409 跳的確認窗開著時換成 B：B 按了確認也不送', (tester) async {
      final controllers = <String?, _DrawSpyController>{};
      final seed =
          _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20);
      await pumpApp(
        tester,
        gatedApp(
          controllerFor: (owner) =>
              controllers[owner] = _DrawSpyController(seed),
          subscription: _essentialSubscription,
        ),
      );

      final a = controllers['user-a']!;
      a.debugSetState(seed.copyWith(drawStatus: PracticeDrawStatus.drawing));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));
      a.debugSetState(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20)
            .copyWith(
          drawConfirmRequired: true,
          drawNextResetAt: '2999-01-01T04:00:00.000Z',
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(seconds: 2));
      expect(find.text('要用 20 則多翻一位嗎？'), findsOneWidget);

      await switchToB(tester);
      await tester.tap(find.byKey(confirmKey));
      await tester.pumpAndSettle();

      expect(controllers['user-b']!.drawCalls, 0);
      expect(a.drawCalls, 0);
    });

    testWidgets('A 翻到卡還沒收就換成 B：B 的標題照 B 的收藏數，A 抽到的那張不留在 B 的圖鑑上',
        (tester) async {
      final mia = practiceGirlProfiles
          .firstWhere((p) => p.profileId == 'practice_girl_004');
      final collection = _OwnerCollection({
        'user-a': {'practice_girl_001'},
        'user-b': {
          'practice_girl_001',
          'practice_girl_002',
          'practice_girl_003'
        },
      });
      final controllers = <String?, _DrawSpyController>{};
      await pumpApp(
        tester,
        gatedApp(
          controllerFor: (owner) => controllers[owner] = _DrawSpyController(
            owner == 'user-b' ? _revealedSeed() : _lockedSeed(),
          ),
          collection: () => collection,
        ),
      );
      await tester.pump();
      expect(countText(tester), '1');

      // A 翻牌：抽到 Mia、圖鑑的 +1 也到了，停在揭曉（還沒收卡）。
      final a = controllers['user-a']!;
      a.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));
      a.debugSetState(
        _revealedSeed().copyWith(girl: mia, personaId: mia.personaId),
      );
      collection.add(mia.profileId);
      await tester.pumpAndSettle();
      expect(countText(tester), '1', reason: '儀式期間先顯示抽之前的數字');
      const highlightKey = ValueKey('collection-highlight-practice_girl_004');
      expect(find.byKey(highlightKey), findsOneWidget);

      await switchToB(tester);
      await tester.pumpAndSettle();

      expect(countText(tester), '3', reason: 'B 的收藏是 3 位，不是 A 抽之前的 1 位');
      expect(find.byKey(highlightKey), findsNothing);
    });

    testWidgets('A 收了卡、解鎖還沒到就換成 B：B 的收藏之後多了同一位，數字照實更新、不跳', (tester) async {
      final mia = practiceGirlProfiles
          .firstWhere((p) => p.profileId == 'practice_girl_004');
      final collection = _OwnerCollection({
        'user-a': {'practice_girl_001'},
        'user-b': {'practice_girl_001'},
      });
      final controllers = <String?, _DrawSpyController>{};
      await pumpApp(
        tester,
        gatedApp(
          controllerFor: (owner) => controllers[owner] = _DrawSpyController(
            owner == 'user-b' ? _revealedSeed() : _lockedSeed(),
          ),
          collection: () => collection,
        ),
      );
      await tester.pump();

      // A 抽到 Mia，存草稿比儀式慢：收卡落位時 A 的解鎖還沒到，等著到的那一刻才跳。
      final a = controllers['user-a']!;
      a.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));
      a.debugSetState(
        _revealedSeed().copyWith(girl: mia, personaId: mia.personaId),
      );
      await tester.pumpAndSettle();
      await tester
          .tap(find.byKey(const ValueKey('practice-draw-ceremony-continue')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500)); // 落位
      await tester.pumpAndSettle();

      await switchToB(tester);
      // B 的收藏之後多了 Mia（例如在別台手機抽到、重新整理回來）：不是 B 在這裡抽的，不跳。
      collection.add(mia.profileId);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 150));
      expect(countText(tester), '2');
      expect(countScale(tester), 1);
      await tester.pumpAndSettle();
    });
  });

  // ── 練習室首局引導：翻到的新角色是不是第一局（固定一般難度、新手模式）要看這個帳號聊成功過沒有。翻牌會花掉
  // 一次機會，所以真的要送的時候先讀到帳號進度；付費頁、確認窗照原樣 ──
  group('首局引導：送出翻牌前先讀到帳號進度', () {
    const drawButton = ValueKey('collection-draw-button');
    late FakePracticeDataGate gate;
    late FakePracticeGuideServer guide;
    late Map<String?, _DrawSpyController> controllers;

    setUp(() {
      gate = FakePracticeDataGate(owner: 'user-a');
      guide = FakePracticeGuideServer();
      controllers = {};
    });
    tearDown(() => gate.close());

    int draws(String owner) => controllers[owner]?.drawCalls ?? 0;

    Finder spinner() => find.descendant(
          of: find.byKey(drawButton),
          matching: find.byType(CircularProgressIndicator),
        );

    /// [seed] 預設是免費帳號、首抽還沒用。[srTicket]：付費帳號，送的那張 SR 券還沒用。
    Future<void> pumpApp(
      WidgetTester tester, {
      PracticeChatState? seed,
      SubscriptionState subscription = const SubscriptionState(),
      bool srTicket = false,
    }) async {
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            practiceCollectionProvider
                .overrideWith(() => _SeededCollection({'practice_girl_001'})),
            practiceChatControllerProvider.overrideWith((ref) {
              final owner = ref.watch(practiceDataAccessProvider).ownerId;
              return controllers[owner] =
                  _DrawSpyController(seed ?? _lockedSeed());
            }),
            practiceChatApiServiceProvider.overrideWithValue(_unusedApi()),
            subscriptionProvider.overrideWith(
              (ref) => _SeededSubscriptionNotifier(
                srTicket ? _paidSubscription : subscription,
              ),
            ),
            subscriptionScreenRefreshProvider.overrideWithValue(() async {}),
            if (srTicket)
              srTicketStatusProvider.overrideWith(_UnusedSrTicket.new),
            practiceDataGateProvider.overrideWithValue(gate),
            practiceSessionCredentialsProvider.overrideWithValue(
              () => PracticeSessionCredentials(
                userId: gate.access.ownerId!,
                accessToken: 'test-token',
              ),
            ),
            ...guide.overrides(),
          ],
          child: MaterialApp.router(routerConfig: _collectionTestRouter()),
        ),
      );
      await tester.pump();
      await tester.pump();
    }

    Future<void> press(WidgetTester tester, Key key) async {
      await tester.tap(find.byKey(key), warnIfMissed: false);
      await tester.pump();
      await tester.pump();
    }

    /// 換頁的動畫走完（圖鑑上有一直在動的光，不能等到完全靜止）。
    Future<void> turnPage(WidgetTester tester) async {
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
    }

    testWidgets('還在讀：翻牌鈕轉圈、再按不算；讀到了才翻，只翻一次', (tester) async {
      final answer = Completer<void>();
      guide.hold = (_) => answer.future;
      await pumpApp(tester);
      await press(tester, drawButton);
      expect(spinner(), findsOneWidget);
      await press(tester, drawButton);
      expect(draws('user-a'), 0);

      answer.complete();
      await tester.pump();
      await tester.pump();
      expect(draws('user-a'), 1);
      expect(spinner(), findsNothing);
      expect(guide.requests, ['sync']);
    });

    testWidgets('讀不到：不翻、不花那一次，請他確認網路；連上之後再按就翻', (tester) async {
      guide.offline = true;
      await pumpApp(tester);
      await press(tester, drawButton);
      expect(find.text(kDrawAccountUnknownMessage), findsOneWidget);
      expect(draws('user-a'), 0);
      expect(spinner(), findsNothing);

      guide.offline = false;
      await press(tester, drawButton);
      expect(draws('user-a'), 1);
    });

    testWidgets('剛讀過：同一下就翻，不再問；伺服器沒有開這個功能也照原樣翻', (tester) async {
      for (final supported in [true, false]) {
        await tester.pumpWidget(const SizedBox());
        guide = FakePracticeGuideServer()..supported = supported;
        controllers = {};
        await pumpApp(tester);
        await press(tester, drawButton);
        guide.offline = true;
        await tester.tap(find.byKey(drawButton));
        expect(draws('user-a'), 2, reason: '$supported');
        await tester.pump();
        expect(guide.requests, ['sync'], reason: '$supported');
        expect(find.byType(SnackBar), findsNothing);
      }
    });

    testWidgets('本來就要去付費頁的：帳號進度讀不到也照樣去', (tester) async {
      guide.offline = true;
      await pumpApp(tester, seed: _revealedSeed());
      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle();
      expect(find.text('entry:practiceDraw'), findsOneWidget);
      expect(guide.requests, isEmpty);
    });

    testWidgets('要扣額度的那一次：先照原樣問，按了確認才等；讀不到就不扣，讀到了帶著同一個價格送', (tester) async {
      guide.offline = true;
      await pumpApp(
        tester,
        seed: _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20),
        subscription: _essentialSubscription,
      );
      for (final connects in [false, true]) {
        guide.offline = !connects;
        await tester.tap(find.byKey(drawButton));
        await tester.pumpAndSettle();
        expect(find.text('要用 20 則多翻一位嗎？'), findsOneWidget);
        await press(tester, const ValueKey('collection-draw-confirm'));
        expect(draws('user-a'), connects ? 1 : 0);
        expect(
          find.text(kDrawAccountUnknownMessage),
          connects ? findsNothing : findsOneWidget,
        );
        ScaffoldMessenger.of(tester.element(find.byKey(drawButton)))
            .clearSnackBars();
        await tester.pumpAndSettle();
      }
      final controller = controllers['user-a']!;
      expect(controller.lastDrawConfirmPaidExtra, isTrue);
      expect(controller.lastDrawConfirmPaidExtraCost, 20);
    });

    testWidgets('SR 券也一樣：讀到了才翻，連點只用一次；讀不到就不用掉那張券', (tester) async {
      const ticket = ValueKey('collection-sr-ticket');
      guide.offline = true;
      await pumpApp(tester, srTicket: true);
      await press(tester, ticket);
      expect(find.text(kDrawAccountUnknownMessage), findsOneWidget);
      expect(draws('user-a'), 0);
      expect(find.byKey(ticket), findsOneWidget);

      guide.offline = false;
      final answer = Completer<void>();
      guide.hold = (_) => answer.future;
      await press(tester, ticket);
      await press(tester, ticket);
      await press(tester, drawButton);
      expect(draws('user-a'), 0);
      answer.complete();
      await tester.pump();
      await tester.pump();
      expect(draws('user-a'), 1);
      expect(controllers['user-a']!.lastDrawSrTicket, isTrue);
    });

    for (final (what, answers) in const [('讀到了', true), ('讀不到', false)]) {
      testWidgets('等的時候換成 B，A 的才$what：不拿 B 的控制器翻，也不跳提示', (tester) async {
        final answer = Completer<void>();
        guide.hold = (_) => answer.future;
        await pumpApp(tester);
        await press(tester, drawButton);
        expect(spinner(), findsOneWidget);

        gate.set(PracticeDataStatus.syncing);
        await tester.pump();
        await tester.pump();
        gate.set(PracticeDataStatus.ready, owner: 'user-b');
        await tester.pump();
        await tester.pump();
        guide.offline = !answers;
        answer.complete();
        await tester.pump();
        await tester.pump();
        expect(draws('user-a') + draws('user-b'), 0);
        expect(find.byType(SnackBar), findsNothing);
        expect(spinner(), findsNothing, reason: 'B 自己可以翻');
        expect(tester.takeException(), isNull);
      });

      testWidgets('等的時候點開一位收藏過的她，之後才$what：不在別頁底下翻，也不跳提示；回到圖鑑再按才翻',
          (tester) async {
        final answer = Completer<void>();
        guide.hold = (_) => answer.future;
        await pumpApp(tester);
        await press(tester, drawButton);
        expect(spinner(), findsOneWidget);

        await tester.tap(
          find.byKey(const ValueKey('collection-card-practice_girl_001')),
        );
        await turnPage(tester);
        expect(find.text('chat:practice_girl_001'), findsOneWidget);

        guide.offline = !answers;
        answer.complete();
        await turnPage(tester);
        expect(draws('user-a'), 0);
        expect(find.byType(SnackBar), findsNothing);

        guide.offline = false;
        tester.state<NavigatorState>(find.byType(Navigator).last).pop();
        await turnPage(tester);
        await press(tester, drawButton);
        expect(draws('user-a'), 1);
      });
    }
  });

  // ── #186 第 7 件：直接換帳號時，B 的本機關卡先放行、B 的伺服器收藏還在讀（或讀不到），圖鑑不能沿用 A 的收藏
  // （Riverpod 讀取中、讀不到時會留著上一份當舊值）。用真的圖鑑 notifier：登入帳號與關卡各自通知（同 production），
  // 卡住 B 的網路回應 ──
  group('#186 第 7 件：直接換帳號、B 的收藏還沒讀到', () {
    const countKey = ValueKey('collection-completion-count');
    const loadingKey = ValueKey('collection-load-state-loading');
    const errorKey = ValueKey('collection-load-state-error');
    const newTagKey = ValueKey('practice-draw-ceremony-new-tag');
    // practice_girl_001 = Alice：A 有、B 沒有。鎖著的卡上有鎖頭。
    const aliceLocked = ValueKey('collection-mystery-practice_girl_001');
    late _FakePracticeDataGate gate;
    late StreamController<String?> owners;

    setUp(() {
      gate = _FakePracticeDataGate();
      owners = StreamController<String?>();
    });
    tearDown(() async {
      await gate.close();
      await owners.close();
    });

    /// 圖鑑用真的 notifier（不覆寫）；聊天控制器跟著關卡重建（同 production），每個帳號各一個（[seedFor] 給各帳號
    /// 控制器的起始狀態，沒給就是今日首抽）。
    Widget gatedApp(
      _CollectionTimeoutApi api, {
      Map<String?, _DrawSpyController>? controllers,
      SubscriptionState subscription = _paidSubscription,
      PracticeChatState Function(String? owner)? seedFor,
    }) =>
        ProviderScope(
          overrides: [
            practiceChatControllerProvider.overrideWith((ref) {
              final owner = ref.watch(practiceDataAccessProvider).ownerId;
              final controller =
                  _DrawSpyController(seedFor?.call(owner) ?? _lockedSeed());
              controllers?[owner] = controller;
              return controller;
            }),
            practiceChatApiServiceProvider.overrideWithValue(api.api()),
            subscriptionProvider.overrideWith(
              (ref) => _SeededSubscriptionNotifier(subscription),
            ),
            subscriptionScreenRefreshProvider.overrideWithValue(() async {}),
            practiceCollectionOwnerProvider
                .overrideWith((ref) => owners.stream),
            practiceDataGateProvider.overrideWithValue(gate),
            ...unlockedPracticeAccounts(gate, ['user-a', 'user-b']),
          ],
          child: const MaterialApp(home: PracticeCollectionScreen()),
        );

    /// A 登入、A 的收藏讀好。
    Future<void> pumpAsA(WidgetTester tester, Widget app) async {
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(app);
      owners.add('user-a');
      await tester.pump();
      await tester.pump();
    }

    /// 直接換成 B（同一個登入事件）：關卡先整理、登入帳號換成 B（圖鑑開始讀 B 的）；關卡整理完先放行給 B。
    Future<void> switchToB(WidgetTester tester) async {
      gate.set(PracticeDataStatus.syncing);
      owners.add('user-b');
      await tester.pump();
      await tester.pump();
      expect(find.byKey(const ValueKey('practice-data-gate')), findsOneWidget);
      gate.set(PracticeDataStatus.ready, owner: 'user-b');
      await tester.pump();
      await tester.pump();
      expect(find.byKey(const ValueKey('practice-data-gate')), findsNothing);
    }

    String countText(WidgetTester tester) =>
        tester.widget<Text>(find.byKey(countKey)).data!;

    Finder retryButton() => find.descendant(
          of: find.byKey(errorKey),
          matching: find.text('重試'),
        );

    testWidgets('B 的收藏還在讀：標題、格子不沿用 A 的收藏，狀態列說正在讀取；讀到之後照 B 的', (tester) async {
      final b = Completer<PracticeInvokeResponse>();
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () => b.future,
      ]);
      await pumpAsA(tester, gatedApp(api));
      expect(countText(tester), '1');
      expect(find.byKey(aliceLocked), findsNothing, reason: 'A 有 Alice');

      await switchToB(tester);
      expect(api.collectionCalls, 2, reason: 'B 的收藏卡在半路');
      expect(countText(tester), '0', reason: '不是 A 的 1 位');
      expect(find.byKey(aliceLocked), findsOneWidget,
          reason: 'A 的 Alice 不算 B 的');
      expect(find.byKey(loadingKey), findsOneWidget);
      expect(find.text('正在讀取你的收藏…'), findsOneWidget);

      b.complete(_collectionOf(
        const {'practice_girl_002', 'practice_girl_003', 'practice_girl_004'},
      ));
      await tester.pump();
      await tester.pump();
      expect(countText(tester), '3');
      expect(find.byKey(loadingKey), findsNothing);
      expect(find.byKey(aliceLocked), findsOneWidget, reason: 'B 沒有 Alice');
    });

    testWidgets('B 的收藏讀不到：說「先顯示不出來」並給重試，不說「先顯示上次的收藏」；按重試讀到 B 的',
        (tester) async {
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () async => const PracticeInvokeResponse(status: 500, data: {}),
        () async => _collectionOf(const {'practice_girl_002'}),
      ]);
      await pumpAsA(tester, gatedApp(api));
      expect(countText(tester), '1');

      await switchToB(tester);
      await tester.pump();
      expect(api.collectionCalls, 2);
      expect(find.byKey(errorKey), findsOneWidget);
      expect(find.text('連不上，圖鑑先顯示不出來。'), findsOneWidget);
      expect(find.text('連不上，圖鑑沒有更新，先顯示上次的收藏。'), findsNothing);
      expect(countText(tester), '0');
      expect(find.byKey(aliceLocked), findsOneWidget);

      await tester.tap(retryButton());
      await tester.pump();
      await tester.pump();
      expect(api.collectionCalls, 3);
      expect(find.byKey(errorKey), findsNothing);
      expect(countText(tester), '1');
      expect(find.byKey(aliceLocked), findsOneWidget,
          reason: 'B 讀到的是 002，不是 A 的 Alice');
    });

    testWidgets('B 的收藏還在讀時翻到 B 已經有的角色：不掛 NEW（抽牌前的紀錄不拿 A 的收藏）', (tester) async {
      final mia = practiceGirlProfiles
          .firstWhere((p) => p.profileId == 'practice_girl_004');
      final b = Completer<PracticeInvokeResponse>();
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () => b.future,
      ]);
      final controllers = <String?, _DrawSpyController>{};
      await pumpAsA(tester, gatedApp(api, controllers: controllers));
      await switchToB(tester);

      final controller = controllers['user-b']!;
      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));
      controller.debugSetState(
        _revealedSeed().copyWith(girl: mia, personaId: mia.personaId),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('practice-draw-ceremony-front')),
          findsOneWidget);
      expect(find.byKey(newTagKey), findsNothing,
          reason: 'B 的收藏還沒讀到，可能早就有 Mia；不能拿 A 的收藏判斷是不是新角色');

      // 收尾：讓 B 的讀取結束。
      b.complete(_collectionOf(const {'practice_girl_004'}));
      await tester.pump();
    });

    // ── #186 第 7 件主審第 1 輪：B 的收藏還不知道時，「收了 0 張」不能拿來開扣額度確認窗、判斷集滿；
    // 確認窗開著時收藏變了，要照新的重新問 ──
    const drawButton = ValueKey('collection-draw-button');
    const confirmKey = ValueKey('collection-draw-confirm');
    const cancelKey = ValueKey('collection-draw-cancel');
    final allSr = {
      for (final p in practiceGirlProfiles)
        if (p.rarity == PracticeGirlRarity.sr) p.profileId,
    };
    final allProfiles = practiceGirlProfiles.map((p) => p.profileId).toSet();
    PracticeChatState paidExtraSeed(String? owner) => owner == 'user-b'
        ? _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20)
        : _lockedSeed();
    Finder spinnerOnDrawButton() => find.descendant(
          of: find.byKey(drawButton),
          matching: find.byType(CircularProgressIndicator),
        );
    const srExhaustedPaidMessage = '今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。\n\n'
        '翻牌機率：SR 0%・R 40%・N 60%（$_drawOddsNote）。';

    testWidgets('B 的收藏還在讀時按加抽：不開扣額度確認窗、送出的同意是零；B 的收藏讀到才開，機率照 B 的收藏寫',
        (tester) async {
      final b = Completer<PracticeInvokeResponse>();
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () => b.future,
      ]);
      final controllers = <String?, _DrawSpyController>{};
      await pumpAsA(
        tester,
        gatedApp(
          api,
          controllers: controllers,
          subscription: _essentialSubscription,
          seedFor: paidExtraSeed,
        ),
      );
      await switchToB(tester);
      final controller = controllers['user-b']!;

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      expect(find.byType(AlertDialog), findsNothing,
          reason: '還不知道 B 收了幾張，不能拿 0 張寫機率');
      expect(spinnerOnDrawButton(), findsOneWidget, reason: '轉圈等 B 的收藏');
      expect(
        tester.widget<GestureDetector>(find.byKey(drawButton)).onTap,
        isNull,
        reason: '等的時候翻牌鈕停用，再按不會震動、也不會再排一次',
      );
      expect(controller.drawCalls, 0);
      expect(controller.paidConsentCalls, 0);

      b.complete(_collectionOf(allSr)); // B 其實已經收齊 SR
      await tester.pump();
      await tester.pump();
      expect(spinnerOnDrawButton(), findsNothing);
      expect(find.text('要用 20 則多翻一位嗎？'), findsOneWidget);
      expect(find.text(srExhaustedPaidMessage), findsOneWidget,
          reason: '照 B 的收藏寫 SR 0%，不是空集合的 SR 10%');
      expect(controller.paidConsentCalls, 0, reason: '還沒按確認');

      await tester.tap(find.byKey(confirmKey));
      await tester.pump();
      expect(controller.paidConsentCalls, 1);
      expect(controller.lastDrawConfirmPaidExtraCost, 20);
      await tester.pump(const Duration(milliseconds: 400));
    });

    testWidgets('B 的收藏讀不到時按加抽：不開扣額度確認窗、不送，請他先重試；重試讀到後才開', (tester) async {
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () async => const PracticeInvokeResponse(status: 500, data: {}),
        () async => _collectionOf(allSr),
      ]);
      final controllers = <String?, _DrawSpyController>{};
      await pumpAsA(
        tester,
        gatedApp(
          api,
          controllers: controllers,
          subscription: _essentialSubscription,
          seedFor: paidExtraSeed,
        ),
      );
      await switchToB(tester);
      await tester.pump();
      expect(find.byKey(errorKey), findsOneWidget);
      final controller = controllers['user-b']!;

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      expect(find.byType(AlertDialog), findsNothing);
      expect(spinnerOnDrawButton(), findsNothing, reason: '讀不到就不等了');
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsOneWidget);
      expect(controller.drawCalls, 0);

      await tester.tap(retryButton());
      await tester.pump();
      await tester.pump();
      expect(find.byKey(errorKey), findsNothing);

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      expect(find.text(srExhaustedPaidMessage), findsOneWidget);
      await tester.tap(find.byKey(cancelKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(controller.drawCalls, 0);
    });

    testWidgets('B 的收藏還在讀時按加抽、接著讀不到：馬上停止轉圈、請他重試（不等滿等候上限）', (tester) async {
      final b = Completer<PracticeInvokeResponse>();
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () => b.future,
      ]);
      final controllers = <String?, _DrawSpyController>{};
      await pumpAsA(
        tester,
        gatedApp(
          api,
          controllers: controllers,
          subscription: _essentialSubscription,
          seedFor: paidExtraSeed,
        ),
      );
      await switchToB(tester);
      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      expect(spinnerOnDrawButton(), findsOneWidget);

      b.complete(const PracticeInvokeResponse(status: 500, data: {}));
      await tester.pump();
      await tester.pump();
      expect(spinnerOnDrawButton(), findsNothing);
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsOneWidget);
      expect(find.byType(AlertDialog), findsNothing);
      expect(controllers['user-b']!.drawCalls, 0);
    });

    testWidgets('B 已集滿、第一次按翻牌時清單還在路上：不直接送出，讀到之後先問「角色已集滿」', (tester) async {
      final b = Completer<PracticeInvokeResponse>();
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () => b.future,
      ]);
      final controllers = <String?, _DrawSpyController>{};
      await pumpAsA(tester, gatedApp(api, controllers: controllers));
      await switchToB(tester);
      final controller = controllers['user-b']!;

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      expect(controller.drawCalls, 0, reason: '還不知道 B 有沒有集滿，不拿 0 張判斷');
      expect(spinnerOnDrawButton(), findsOneWidget);

      b.complete(_collectionOf(allProfiles));
      await tester.pump();
      await tester.pump();
      expect(find.text('角色已集滿'), findsOneWidget);
      expect(find.text('已收藏 100/100，接下來可能抽到重複角色。'), findsOneWidget);
      expect(controller.drawCalls, 0);

      await tester.tap(find.byKey(cancelKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(controller.drawCalls, 0, reason: '取消就不用掉這一次免費翻牌');
    });

    testWidgets('扣額度確認窗開著時 B 的收藏變了（機率跟著變）：按確認不送，照新的機率重新問，再按確認才送',
        (tester) async {
      final lastSr = allSr.first;
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () async => _collectionOf({...allSr}..remove(lastSr)),
      ]);
      final controllers = <String?, _DrawSpyController>{};
      await pumpAsA(
        tester,
        gatedApp(
          api,
          controllers: controllers,
          subscription: _essentialSubscription,
          seedFor: paidExtraSeed,
        ),
      );
      await switchToB(tester);
      await tester.pump();
      final controller = controllers['user-b']!;

      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle();
      expect(
        find.text('今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。\n\n'
            '翻牌機率：SR 10%・R 30%・N 60%（$_drawOddsNote）。'),
        findsOneWidget,
        reason: 'B 還差一位 SR',
      );

      // 確認窗開著的時候，B 剛好收到最後一位 SR（例如別台裝置翻到）。
      ProviderScope.containerOf(
        tester.element(find.byType(PracticeCollectionScreen)),
      ).read(practiceCollectionProvider.notifier).add(lastSr);
      await tester.pump();

      await tester.tap(find.byKey(confirmKey));
      await tester.pumpAndSettle();
      expect(controller.paidConsentCalls, 0, reason: '剛才那個窗寫的機率已經不對了');
      expect(find.text(srExhaustedPaidMessage), findsOneWidget,
          reason: '照新的收藏重新問');

      await tester.tap(find.byKey(confirmKey));
      await tester.pumpAndSettle();
      expect(controller.paidConsentCalls, 1);
      expect(controller.drawCalls, 1);
    });

    /// 伺服器回 409（這一次會扣額度、要先同意）：翻牌在途 → 收場時帶著要先同意的旗子（同 409 的既有測試）。
    Future<void> serverAsksConsent(
      WidgetTester tester,
      _DrawSpyController controller, {
      String nextResetAt = '2999-01-01T04:00:00.000Z',
    }) async {
      controller.debugSetState(
        controller.currentState
            .copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));
      controller.debugSetState(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20)
            .copyWith(drawConfirmRequired: true, drawNextResetAt: nextResetAt),
      );
      await tester.pump();
    }

    testWidgets('B 的收藏還在讀時伺服器回 409：先不開確認窗（轉圈等）；讀到之後才開，機率照 B 的收藏寫',
        (tester) async {
      final b = Completer<PracticeInvokeResponse>();
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () => b.future,
      ]);
      final controllers = <String?, _DrawSpyController>{};
      await pumpAsA(
        tester,
        gatedApp(
          api,
          controllers: controllers,
          subscription: _essentialSubscription,
          seedFor: paidExtraSeed,
        ),
      );
      await switchToB(tester);
      final controller = controllers['user-b']!;

      // 例如上一次沒拿到結果的重送（不看收藏）被伺服器回 409。
      await serverAsksConsent(tester, controller);
      await tester.pump(const Duration(seconds: 2));
      expect(find.byType(AlertDialog), findsNothing,
          reason: '還不知道 B 收了幾張，不能拿 0 張寫機率');
      expect(spinnerOnDrawButton(), findsOneWidget);

      b.complete(_collectionOf(allSr));
      await tester.pump();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text(srExhaustedPaidMessage), findsOneWidget);
      await tester.tap(find.byKey(confirmKey));
      await tester.pump();
      expect(controller.paidConsentCalls, 1);
      expect(controller.drawCalls, 1);
      expect(controller.lastDrawConfirmPaidExtraCost, 20);
      await tester.pump(const Duration(milliseconds: 400));
    });

    testWidgets('伺服器回 409 跳的確認窗開著時收藏變了、手機時間又比伺服器快：照 409 的路重問，絕不不帶同意就送',
        (tester) async {
      final lastSr = allSr.first;
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () async => _collectionOf({...allSr}..remove(lastSr)),
      ]);
      final controllers = <String?, _DrawSpyController>{};
      await pumpAsA(
        tester,
        gatedApp(
          api,
          controllers: controllers,
          subscription: _essentialSubscription,
          seedFor: paidExtraSeed,
        ),
      );
      await switchToB(tester);
      await tester.pump();
      final controller = controllers['user-b']!;

      // 伺服器回的重置點在手機看來已經過了（手機時間比伺服器快）。
      await serverAsksConsent(
        tester,
        controller,
        nextResetAt: '2000-01-01T04:00:00.000Z',
      );
      await tester.pumpAndSettle();
      expect(
        find.text('今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。\n\n'
            '翻牌機率：SR 10%・R 30%・N 60%（$_drawOddsNote）。'),
        findsOneWidget,
      );

      ProviderScope.containerOf(
        tester.element(find.byType(PracticeCollectionScreen)),
      ).read(practiceCollectionProvider.notifier).add(lastSr);
      await tester.pump();

      await tester.tap(find.byKey(confirmKey));
      await tester.pumpAndSettle();
      expect(controller.drawCalls, 0, reason: '走付費前判斷的話，過期的數字會讓它跳過確認、不帶同意直接送');
      expect(find.text(srExhaustedPaidMessage), findsOneWidget);

      await tester.tap(find.byKey(confirmKey));
      await tester.pumpAndSettle();
      expect(controller.drawCalls, 1);
      expect(controller.paidConsentCalls, 1);
    });

    testWidgets('伺服器回 409、等 B 的收藏時又換回 A：等完不開確認窗（409 是 B 的），兩邊都不送',
        (tester) async {
      final b = Completer<PracticeInvokeResponse>();
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () => b.future,
        () async => _collectionOf(const {'practice_girl_001'}),
      ]);
      final controllers = <String?, _DrawSpyController>{};
      await pumpAsA(
        tester,
        gatedApp(
          api,
          controllers: controllers,
          subscription: _essentialSubscription,
          seedFor: paidExtraSeed,
        ),
      );
      await switchToB(tester);
      final bController = controllers['user-b']!;
      await serverAsksConsent(tester, bController);
      expect(spinnerOnDrawButton(), findsOneWidget);

      // 等的時候換回 A（同一個登入事件：關卡先整理、再放行給 A），A 的收藏馬上讀到。
      gate.set(PracticeDataStatus.syncing);
      owners.add('user-a');
      await tester.pump();
      await tester.pump();
      gate.set(PracticeDataStatus.ready, owner: 'user-a');
      await tester.pump();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(AlertDialog), findsNothing,
          reason: '那個 409 是 B 的，不拿來問 A');
      expect(bController.drawCalls, 0);
      expect(controllers['user-a']!.drawCalls, 0);

      // 收尾：讓 B 那一次讀取結束。
      b.complete(_collectionOf(allSr));
      await tester.pump();
    });

    testWidgets('扣額度確認窗開著時 B 的收藏剛好集滿（機率那一行沒變）：按確認不送，改照集滿判斷（集滿不能加抽）',
        (tester) async {
      // 三種稀有度各差一位（Alice 已經有）：機率是基本的 10／30／60；集滿之後也回到基本機率，那一行一模一樣。
      final missing = {
        for (final rarity in PracticeGirlRarity.values)
          practiceGirlProfiles
              .firstWhere(
                (p) => p.rarity == rarity && p.profileId != 'practice_girl_001',
              )
              .profileId,
      };
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () async => _collectionOf(allProfiles.difference(missing)),
      ]);
      final controllers = <String?, _DrawSpyController>{};
      await pumpAsA(
        tester,
        gatedApp(
          api,
          controllers: controllers,
          subscription: _essentialSubscription,
          seedFor: paidExtraSeed,
        ),
      );
      await switchToB(tester);
      await tester.pump();
      final controller = controllers['user-b']!;

      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle();
      expect(
        find.text('今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。\n\n'
            '翻牌機率：SR 10%・R 30%・N 60%（$_drawOddsNote）。'),
        findsOneWidget,
      );

      final notifier = ProviderScope.containerOf(
        tester.element(find.byType(PracticeCollectionScreen)),
      ).read(practiceCollectionProvider.notifier);
      missing.forEach(notifier.add);
      await tester.pump();

      await tester.tap(find.byKey(confirmKey));
      await tester.pumpAndSettle();
      expect(controller.drawCalls, 0, reason: '集滿不能扣額度加抽（D5），剛才那個窗已經不對了');
      expect(controller.lockQuotaCalls, 1);
      expect(find.text(_drawUsedUpTopTier), findsOneWidget);
    });

    // 主審第 1 輪順手：只測過 A 的 refresh() 晚回；A 的「第一次」讀取晚回也要測。
    for (final aFails in [false, true]) {
      testWidgets(
          'A 的第一次讀取卡住、先換成 B 並讀到 B 的，A 的才${aFails ? '失敗' : '回來'}：'
          '主人、格子、狀態列都維持 B 的', (tester) async {
        final a = Completer<PracticeInvokeResponse>();
        final api = _CollectionTimeoutApi([
          () => a.future,
          () async => _collectionOf(
                const {'practice_girl_002', 'practice_girl_003'},
              ),
        ]);
        await pumpAsA(tester, gatedApp(api));
        expect(find.byKey(loadingKey), findsOneWidget, reason: 'A 的卡在半路');

        await switchToB(tester);
        await tester.pump();
        expect(countText(tester), '2');
        expect(find.byKey(loadingKey), findsNothing);

        a.complete(
          aFails
              ? const PracticeInvokeResponse(status: 500, data: {})
              : _collectionOf(const {'practice_girl_001'}),
        );
        await tester.pump();
        await tester.pump();
        expect(countText(tester), '2', reason: '不是 A 的 1 位');
        expect(find.byKey(aliceLocked), findsOneWidget,
            reason: 'A 的 Alice 不會跑進 B 的格子');
        expect(find.byKey(errorKey), findsNothing, reason: 'A 晚到的失敗不算 B 的');
        expect(find.byKey(loadingKey), findsNothing);
        final container = ProviderScope.containerOf(
          tester.element(find.byType(PracticeCollectionScreen)),
        );
        expect(
          container.read(practiceCurrentCollectionProvider).value?.owner,
          'user-b',
        );
      });
    }
  });

  // practice_girl_001 = Alice（slow_worker → N）
  // practice_girl_004 = Mia（teasing_humor → SR）
  Future<void> pumpCollection(
    WidgetTester tester, {
    Set<String> unlocked = const {},
    Size surface = const Size(500, 1600),
  }) async {
    await tester.binding.setSurfaceSize(surface);
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(collectionApp(unlocked: unlocked));
    await tester.pump();
  }

  group('PracticeCollectionScreen', () {
    testWidgets('完成度數字與標頭正確', (tester) async {
      await pumpCollection(
        tester,
        unlocked: {'practice_girl_001', 'practice_girl_004'},
      );

      expect(find.text('角色圖鑑'), findsOneWidget); // AppBar 標題
      expect(find.text('VIBESYNC COLLECTION'), findsOneWidget);
      expect(find.text('收藏完成度'), findsOneWidget);

      final count = tester.widget<Text>(
        find.byKey(const ValueKey('collection-completion-count')),
      );
      expect(count.data, '2');
      expect(find.text(' / 100'), findsOneWidget);
      expect(find.byKey(const ValueKey('collection-progress-fill')),
          findsOneWidget);
    });

    // 尾端從 chevron 換成品牌標記（沿用 partner_conversation_tile_test 的
    // trailing 換手 idiom）：擋掉素材被誤換或改動被還原。
    testWidgets('動態入口尾端是品牌標記，不是 chevron', (tester) async {
      await pumpCollection(tester);

      final entry = find.byKey(const ValueKey('collection-moments-entry'));
      expect(entry, findsOneWidget);
      expect(find.text('她們的動態'), findsOneWidget);

      expect(
        find.descendant(of: entry, matching: find.byType(SvgPicture)),
        findsOneWidget,
      );
      expect(
        find.descendant(of: entry, matching: find.byIcon(Icons.chevron_right)),
        findsNothing,
      );
    });

    testWidgets('catalog 之外的髒 profileId 不灌水完成度', (tester) async {
      await pumpCollection(
        tester,
        unlocked: {'practice_girl_001', 'bogus_id'},
      );
      final count = tester.widget<Text>(
        find.byKey(const ValueKey('collection-completion-count')),
      );
      expect(count.data, '1');
    });

    testWidgets('鎖卡顯剪影＋鎖頭＋「尚未解鎖」；解鎖卡顯名字＋職業＋星等', (tester) async {
      await pumpCollection(tester, unlocked: {'practice_girl_004'});

      // 鎖卡：practice_girl_001（Alice）未解鎖
      final lockedCard =
          find.byKey(const ValueKey('collection-card-practice_girl_001'));
      expect(lockedCard, findsOneWidget);
      expect(
        find.descendant(of: lockedCard, matching: find.text('尚未解鎖')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: lockedCard, matching: find.text('Alice')),
        findsNothing,
      );
      // 2026-08-13 夥伴稿：中央神秘標記改回鎖頭圓徽（問號退役）。
      expect(
        find.descendant(
          of: lockedCard,
          matching: find.byIcon(Icons.lock_rounded),
        ),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('collection-mystery-practice_girl_001')),
        findsOneWidget,
      );
      // 鎖卡無星等
      expect(
        find.descendant(
            of: lockedCard, matching: find.byIcon(Icons.star_rounded)),
        findsNothing,
      );

      // 解鎖卡：practice_girl_004（Mia，teasing_humor → SR 4 星）
      final unlockedCard =
          find.byKey(const ValueKey('collection-card-practice_girl_004'));
      expect(
        find.descendant(of: unlockedCard, matching: find.text('Mia')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: unlockedCard, matching: find.text('咖啡師')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: unlockedCard, matching: find.text('SR')),
        findsOneWidget,
      );
      expect(
        find.descendant(
            of: unlockedCard, matching: find.byIcon(Icons.star_rounded)),
        findsNWidgets(4),
      );
      expect(
        find.descendant(
            of: unlockedCard,
            matching: find.byIcon(Icons.star_outline_rounded)),
        findsNWidgets(1),
      );
      expect(
        find.byKey(const ValueKey('collection-mystery-practice_girl_004')),
        findsNothing,
      );
    });

    testWidgets('稀有度篩選 chip 過濾 grid', (tester) async {
      await pumpCollection(tester);

      // 預設全部：N 的 001 與 SR 的 004 都在
      expect(find.byKey(const ValueKey('collection-card-practice_girl_001')),
          findsOneWidget);
      expect(find.byKey(const ValueKey('collection-card-practice_girl_004')),
          findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('collection-filter-sr')));
      await tester.pump();

      // SR only：001（N）消失、004（SR）仍在
      expect(find.byKey(const ValueKey('collection-card-practice_girl_001')),
          findsNothing);
      expect(find.byKey(const ValueKey('collection-card-practice_girl_004')),
          findsOneWidget);

      // 切回全部
      await tester.tap(find.byKey(const ValueKey('collection-filter-all')));
      await tester.pump();
      expect(find.byKey(const ValueKey('collection-card-practice_girl_001')),
          findsOneWidget);
    });

    testWidgets('已解鎖卡置頂：catalog 尾端的解鎖卡排到第一格、鎖卡沉底', (tester) async {
      final last = practiceGirlProfiles.last;
      await pumpCollection(tester, unlocked: {last.profileId});

      // 惰性 grid：尾端卡若還在原位絕不會 build；找得到＝已置頂。
      final unlockedFinder =
          find.byKey(ValueKey('collection-card-${last.profileId}'));
      expect(unlockedFinder, findsOneWidget);

      // grid 順序 =（dy, dx）字典序：解鎖卡必在首張鎖卡（001）之前。
      final unlockedPos = tester.getTopLeft(unlockedFinder);
      final lockedPos = tester.getTopLeft(
        find.byKey(const ValueKey('collection-card-practice_girl_001')),
      );
      expect(
        unlockedPos.dy < lockedPos.dy ||
            (unlockedPos.dy == lockedPos.dy && unlockedPos.dx < lockedPos.dx),
        isTrue,
      );
    });

    testWidgets('解鎖組內維持圖鑑原序：001 仍排在 004 前', (tester) async {
      await pumpCollection(
        tester,
        unlocked: {'practice_girl_004', 'practice_girl_001'},
      );

      final firstPos = tester.getTopLeft(
        find.byKey(const ValueKey('collection-card-practice_girl_001')),
      );
      final secondPos = tester.getTopLeft(
        find.byKey(const ValueKey('collection-card-practice_girl_004')),
      );
      expect(
        firstPos.dy < secondPos.dy ||
            (firstPos.dy == secondPos.dy && firstPos.dx < secondPos.dx),
        isTrue,
      );
    });

    testWidgets('點鎖卡 → SnackBar「翻牌有機會遇到她」（free 無每日字樣）', (tester) async {
      await pumpCollection(tester);

      await tester
          .tap(find.byKey(const ValueKey('collection-card-practice_girl_001')));
      await tester.pump();

      expect(find.text('翻牌有機會遇到她'), findsOneWidget);
    });

    testWidgets('連點鎖卡不堆疊 SnackBar：一輪生命週期後全部消失', (tester) async {
      await pumpCollection(tester);

      final card =
          find.byKey(const ValueKey('collection-card-practice_girl_001'));
      // 重現真機連點。fake clock 陷阱：tap 後只 pump 一次時，ticker 首 tick
      // 才定基準（elapsed=0），入場動畫會停在 value 0，hideCurrentSnackBar
      // 就變成 reverse from 0 → 同步 dismissed → 佇列瞬間輪替、永遠堆不起來
      // （測不到 bug）。所以每次 tap 後先 pump() 定基準、再 pump(duration)
      // 真推進，讓第一條確實走到 completed / 退場中，才符合真機時序。
      await tester.tap(card);
      await tester.pump(); // 入場 ticker 定基準
      await tester.pump(const Duration(seconds: 1)); // 第一條完整入場（completed）
      await tester.tap(card); // hide：第一條開始 250ms 退場
      await tester.pump(); // 退場 ticker 定基準
      await tester.pump(const Duration(milliseconds: 100)); // 第一條退場中
      await tester.tap(card); // 退場中再點：hide 對退場中條目無新效果
      await tester.pump();

      // 連點後只允許「一輪生命週期」的殘影：從第三點起算，走過
      // 入場 250ms＋顯示 4s＋退場 250ms（frame 粒度放寬到 7s）後必須全空。
      // pre-fix（hideCurrentSnackBar）佇列堆 3 條會輪播到 ~13s 才清空＝紅；
      // post-fix（clearSnackBars）每次點都清佇列，7s 時早已全空＝綠。
      var seenDuringLifecycle = false;
      for (var i = 0; i < 14; i++) {
        await tester.pump(const Duration(milliseconds: 500));
        if (find.text('翻牌有機會遇到她').evaluate().isNotEmpty) {
          seenDuringLifecycle = true;
        }
      }
      // sanity：這段期間至少出現過一條（確認 tap 有命中、snackbar 有播）。
      expect(seenDuringLifecycle, isTrue);
      expect(find.text('翻牌有機會遇到她'), findsNothing);

      // 佇列若殘留會跨頁持續輪播（root messenger 不隨本頁 dispose）：
      // 再推 10s 仍必須全空，證明沒有殘留條目排隊中。
      for (var i = 0; i < 20; i++) {
        await tester.pump(const Duration(milliseconds: 500));
        expect(find.text('翻牌有機會遇到她'), findsNothing);
      }
    });

    testWidgets('點解鎖卡 → 導航 /practice-chat?profileId=…（不開全圖）', (tester) async {
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      // 開局由 chat screen 以 startProfileId 發起（autoDispose controller 的
      // 生命週期歸唯一 watcher），圖鑑只負責把 profileId 塞進路由 query。
      final router = GoRouter(
        routes: [
          GoRoute(
            path: '/',
            builder: (context, state) => const PracticeCollectionScreen(),
          ),
          GoRoute(
            path: '/practice-chat',
            builder: (context, state) => Scaffold(
              body: Text(
                'practice-chat-stub '
                'profileId=${state.uri.queryParameters['profileId']}',
                key: const ValueKey('practice-chat-stub'),
              ),
            ),
          ),
        ],
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: _collectionOverrides(unlocked: {'practice_girl_004'}),
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      await tester.pump();

      await tester
          .tap(find.byKey(const ValueKey('collection-card-practice_girl_004')));
      await tester.pumpAndSettle();

      expect(
        find.text('practice-chat-stub profileId=practice_girl_004'),
        findsOneWidget,
      );
      // 全螢幕照片 viewer 已退役：看大圖由對話頁 profile sheet 承擔。
      expect(
        find.byKey(const ValueKey('practice-girl-full-photo-viewer')),
        findsNothing,
      );
    });

    testWidgets(
      'debrief「去圖鑑換人」用 go 收斂 stack 進來時仍有返回鍵可退場',
      (tester) async {
        await tester.binding.setSurfaceSize(const Size(500, 1600));
        addTearDown(() => tester.binding.setSurfaceSize(null));

        // 鏡射 practice_chat_screen.dart 的 onNewPartner：go 收斂 stack，
        // 圖鑑頁沒有東西可 pop——標準 AppBar 預設返回鍵不會生成。
        final router = GoRouter(
          initialLocation: '/practice-collection',
          routes: [
            GoRoute(
              path: '/',
              builder: (context, state) => const Scaffold(
                body: Text('home-stub', key: ValueKey('home-stub')),
              ),
            ),
            GoRoute(
              path: '/practice-collection',
              builder: (context, state) => const PracticeCollectionScreen(),
            ),
          ],
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: _collectionOverrides(),
            child: MaterialApp.router(routerConfig: router),
          ),
        );
        await tester.pump();

        final backButton = find.byIcon(Icons.arrow_back);
        expect(backButton, findsOneWidget);

        await tester.tap(backButton);
        await tester.pumpAndSettle();

        expect(find.byKey(const ValueKey('home-stub')), findsOneWidget);
      },
    );
  });

  group('09 onboarding 落地引導：Sydney 指向真的翻牌鈕', () {
    const guideKey = ValueKey('collection-onboarding-guide');
    const drawButton = ValueKey('collection-draw-button');
    const bubbleKey = CollectionDrawGuideOverlay.bubbleKey;
    const figureKey = CollectionDrawGuideOverlay.figureKey;
    const guideMessage = '哈囉！這裡是角色圖鑑～先按右上角的『翻牌』，抽出你的第一位練習夥伴吧！';
    const lockedAlice = ValueKey('collection-card-practice_girl_001');

    // locked seed 下翻牌鈕脈動微光會 repeat，pumpAndSettle 會 hang（檔頭鐵則）；
    // 一律顯式 pump：入場動畫 200ms，多推 250ms 讓它走完。
    Future<void> pumpApp(WidgetTester tester, Widget app) async {
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(app);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
    }

    Finder spinner() => find.descendant(
          of: find.byKey(drawButton),
          matching: find.byType(CircularProgressIndicator),
        );

    bool reachable(WidgetTester tester, Finder finder) {
      final node = tester.getSemantics(finder);
      return node.attached &&
          node.getSemanticsData().hasAction(SemanticsAction.tap);
    }

    testWidgets('預設（非 onboarding 入口）不出引導層', (tester) async {
      await pumpApp(tester, collectionApp());

      expect(find.byKey(guideKey), findsNothing);
      expect(find.byKey(bubbleKey), findsNothing);
    });

    testWidgets('原句逐字：讀屏念整句一次；畫面是一個 Text.rich、只有『翻牌』加深橘；Sydney 原圖',
        (tester) async {
      final handle = tester.ensureSemantics();
      await pumpApp(tester, collectionApp(showOnboardingGuide: true));

      expect(find.byKey(guideKey), findsOneWidget);
      expect(CollectionDrawGuideOverlay.message, guideMessage);
      expect(find.bySemanticsLabel(guideMessage), findsOneWidget);

      final texts = find.descendant(
        of: find.byKey(bubbleKey),
        matching: find.byType(RichText),
      );
      expect(texts, findsOneWidget, reason: '一個 Text.rich，一句完整的話');
      final span = tester.widget<RichText>(texts).text;
      expect(span.toPlainText().replaceAll('\n', ''), guideMessage,
          reason: '只在「～」「，」後換行，字一個不少');
      final colored = <String, Color?>{};
      span.visitChildren((child) {
        if (child is TextSpan && child.text != null) {
          colored[child.text!] = child.style?.color;
        }
        return true;
      });
      expect(
        colored.entries.where((e) => e.value != null).map((e) => e.key),
        ['『翻牌』'],
      );
      expect(colored['『翻牌』'], kCollectionGuideAccentInk);

      final image = tester.widget<Image>(
        find.descendant(
            of: find.byKey(figureKey), matching: find.byType(Image)),
      );
      expect(
        (image.image as AssetImage).assetName,
        'assets/images/coach/sydney_greeting.png',
      );
      expect(image.fit, BoxFit.contain);
      expect(find.bySemanticsLabel('VibeSync Coach Sydney，欣欣'), findsOneWidget);
      handle.dispose();
    });

    // PR #123 Codex 主審 P3：用正式路由的畫面工廠＋onboarding 交接的目的地，驗泡泡
    // 真的接上（替身頁只印字串，漏傳 showOnboardingGuide 也會過）。
    testWidgets('正式路由：onboarding 目的地出泡泡、點泡泡不做事、點背景收起；一般入口不出', (tester) async {
      await pumpApp(
        tester,
        collectionApp(
          home: buildPracticeCollectionScreen(
            Uri.parse(OnboardingScreen.practiceGuideRoute),
          ),
        ),
      );
      expect(find.byKey(guideKey), findsOneWidget);
      expect(find.byKey(bubbleKey), findsOneWidget);

      await tester.tap(find.byKey(bubbleKey));
      await tester.pump();
      expect(find.byKey(guideKey), findsOneWidget);

      await tester.tap(
        find.byKey(const ValueKey('collection-filter-sr')),
        warnIfMissed: false,
      );
      await tester.pump();
      expect(find.byKey(guideKey), findsNothing);

      await pumpApp(
        tester,
        collectionApp(
          home: buildPracticeCollectionScreen(
            Uri.parse('/practice-collection'),
          ),
        ),
      );
      expect(find.byKey(guideKey), findsNothing);
    });

    testWidgets('點背景只收起 09：不翻牌，也不穿透到底下的篩選與卡片', (tester) async {
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(showOnboardingGuide: true, controller: controller),
      );

      // 點在 SR 篩選上：只收起引導，篩選沒有切過去（N 的 Alice 還在）。
      await tester.tap(
        find.byKey(const ValueKey('collection-filter-sr')),
        warnIfMissed: false,
      );
      await tester.pump();
      expect(find.byKey(guideKey), findsNothing);
      expect(find.byKey(lockedAlice), findsOneWidget);
      expect(controller.drawCalls, 0);

      // 收起之後一切照舊：鎖卡、翻牌鈕都點得到。
      await tester.tap(find.byKey(lockedAlice));
      await tester.pump();
      expect(find.text('翻牌有機會遇到她'), findsOneWidget);
      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      expect(controller.drawCalls, 1);
    });

    testWidgets('點在鎖卡上也只收起 09：不跳卡片的提示', (tester) async {
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(showOnboardingGuide: true, controller: controller),
      );

      await tester.tap(find.byKey(lockedAlice), warnIfMissed: false);
      await tester.pump();
      expect(find.byKey(guideKey), findsNothing);
      expect(find.text('翻牌有機會遇到她'), findsNothing);
      expect(controller.drawCalls, 0);
    });

    testWidgets('手指點對話框、尾巴或 Sydney：09 留著、不翻牌、不穿透；點暗掉的空白處才收起', (tester) async {
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(showOnboardingGuide: true, controller: controller),
      );

      for (final (name, part) in [
        ('對話框', find.byKey(bubbleKey)),
        ('尾巴', _guideBubbleTail),
        ('Sydney', find.byKey(figureKey)),
      ]) {
        await tester.tap(part);
        await tester.pump();
        expect(find.byKey(guideKey), findsOneWidget, reason: name);
        expect(find.byKey(bubbleKey), findsOneWidget, reason: name);
        expect(controller.drawCalls, 0, reason: name);
        expect(find.text('翻牌有機會遇到她'), findsNothing, reason: name);
      }

      await tester.tap(
        find.byKey(const ValueKey('collection-filter-sr')),
        warnIfMissed: false,
      );
      await tester.pump();
      expect(find.byKey(guideKey), findsNothing);
      expect(controller.drawCalls, 0);
    });

    testWidgets('第一下點真的翻牌鈕：同一下收起 09，照原樣翻牌一次（含原本的觸覺）', (tester) async {
      final haptics = <Object?>[];
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'HapticFeedback.vibrate') {
            haptics.add(call.arguments);
          }
          return null;
        },
      );
      addTearDown(() => tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null));
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(showOnboardingGuide: true, controller: controller),
      );
      expect(find.byKey(guideKey), findsOneWidget);
      expect(haptics, isEmpty);

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      expect(find.byKey(guideKey), findsNothing);
      expect(controller.drawCalls, 1);
      expect(haptics, ['HapticFeedbackType.heavyImpact']);
    });

    testWidgets('還沒量到翻牌鈕之前整面攔住：不拿猜的座標放行', (tester) async {
      final controller = _DrawSpyController(_lockedSeed());
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        collectionApp(showOnboardingGuide: true, controller: controller),
      );
      // 第一幀：引導層剛建好，翻牌鈕的位置在這一幀結束時才量，下一幀才讓出來。
      await tester.tap(find.byKey(drawButton), warnIfMissed: false);
      await tester.pump();
      expect(controller.drawCalls, 0);
      expect(find.byKey(guideKey), findsNothing, reason: '點到的是攔截層：只收起引導');
    });

    testWidgets('翻牌鈕不能按時服從原本的判斷：不翻牌，引導照樣在', (tester) async {
      final controller = _DrawSpyController(
        _lockedSeed().copyWith(isPersistingTurn: true),
      );
      await pumpApp(
        tester,
        collectionApp(showOnboardingGuide: true, controller: controller),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      expect(controller.drawCalls, 0);
      expect(find.byKey(guideKey), findsOneWidget);
    });

    testWidgets('連點：第一下收起 09、等首抽發下來；轉圈時再按不算，只翻一次', (tester) async {
      final grants = _DelayedGrantApi();
      final controller = _GrantRaceController(_lockedSeed(), grants.api());
      await pumpApp(
        tester,
        collectionApp(
          showOnboardingGuide: true,
          controller: controller,
          api: grants.api(),
        ),
      );
      await tester.pump();
      expect(grants.grantCalls, 1, reason: '發放卡在半路');

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      expect(find.byKey(guideKey), findsNothing);
      expect(controller.drawCalls, 0, reason: '首抽還沒發下來，先不送');
      expect(spinner(), findsOneWidget);

      await tester.tap(find.byKey(drawButton), warnIfMissed: false);
      await tester.pump();
      expect(controller.drawCalls, 0, reason: '轉圈時不能再按');

      grants.grant.complete();
      await tester.pump();
      await tester.pump();
      expect(controller.drawCalls, 1);
    });

    testWidgets('讀屏：原句念一次、可以關閉；找得到同一顆翻牌鈕；底下的動態與卡片先碰不到', (tester) async {
      final handle = tester.ensureSemantics();
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(showOnboardingGuide: true, controller: controller),
      );

      expect(find.bySemanticsLabel(guideMessage), findsOneWidget);
      final bubble = tester.getSemantics(find.byKey(bubbleKey));
      expect(
        bubble,
        isSemantics(
          label: guideMessage,
          hint: kCollectionGuideDismissHint,
          hasTapAction: true,
          hasDismissAction: true,
        ),
      );
      expect(reachable(tester, find.byKey(drawButton)), isTrue);
      expect(find.bySemanticsLabel(RegExp('她們的動態')), findsNothing);
      expect(reachable(tester, find.byKey(lockedAlice)), isFalse);

      // 讀屏的關閉手勢：只收起引導，不翻牌；底下的內容回到讀屏裡。
      bubble.owner!.performAction(bubble.id, SemanticsAction.dismiss);
      await tester.pump();
      expect(find.byKey(guideKey), findsNothing);
      expect(controller.drawCalls, 0);
      expect(find.bySemanticsLabel(RegExp('她們的動態')), findsOneWidget);
      expect(reachable(tester, find.byKey(lockedAlice)), isTrue);
      handle.dispose();
    });

    testWidgets('讀屏點兩下同一顆翻牌鈕：收起 09 並翻牌一次', (tester) async {
      final handle = tester.ensureSemantics();
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(showOnboardingGuide: true, controller: controller),
      );

      final node = tester.getSemantics(find.byKey(drawButton));
      node.owner!.performAction(node.id, SemanticsAction.tap);
      await tester.pump();
      expect(find.byKey(guideKey), findsNothing);
      expect(controller.drawCalls, 1);
      handle.dispose();
    });

    group('真機畫框（真字型）', () {
      // 量「排不排得下」要用真字型（測試字型每個字都是正方形，標題列在窄螢幕會假溢出）；
      // 這台機器沒有就整組跳過（CI 會裝 Noto Sans CJK TC）。
      var fonts = false;
      setUpAll(() async => fonts = await loadOnboardingRealFonts());

      for (final device in [iPhone14Frame, iPhoneSEFrame]) {
        for (final textScale in [1.0, 1.3]) {
          testWidgets(
              '${device.name} ×$textScale 版面：人物靠右下、對話框在她上方，'
              '對話框、人物、翻牌鈕互不重疊', (tester) async {
            if (!fonts) {
              markTestSkipped('找不到繁中字型，跳過真機畫框量測');
              return;
            }
            applyDeviceFrame(tester, device, textScale: textScale);
            await tester.pumpWidget(
              ProviderScope(
                overrides: _collectionOverrides(),
                child: MaterialApp(
                  theme: ThemeData(fontFamily: 'AppTC'),
                  builder: (context, child) => DefaultTextStyle.merge(
                    style: const TextStyle(fontFamily: 'AppTC'),
                    child: child!,
                  ),
                  home: const PracticeCollectionScreen(
                    showOnboardingGuide: true,
                  ),
                ),
              ),
            );
            await tester.pump();
            await tester.pump(const Duration(milliseconds: 250));

            final screen = device.size;
            final button = tester.getRect(find.byKey(drawButton));
            final bubble = tester.getRect(find.byKey(bubbleKey));
            final figure = tester.getRect(find.byKey(figureKey));
            expect(bubble.overlaps(button), isFalse);
            expect(figure.overlaps(button), isFalse);
            expect(figure.overlaps(bubble), isFalse);
            expect(bubble.top, greaterThan(button.bottom));
            // 人物：一般約 220 高，靠右、底部留 16（安全區內）。
            expect(figure.right, closeTo(screen.width - 16, 0.5));
            expect(
              figure.bottom,
              closeTo(screen.height - device.bottom - 16, 0.5),
            );
            expect(figure.height, greaterThanOrEqualTo(96));
            expect(figure.height, lessThanOrEqualTo(220));
            if (device == iPhone14Frame && textScale == 1.0) {
              expect(figure.height, 220);
              expect(bubble.width, closeTo(307, 0.5));
            }
            expect(bubble.right, closeTo(screen.width - 16, 0.5));
            expect(bubble.left, greaterThanOrEqualTo(16 - 0.5));

            // 每一行都排得下：只在我們斷的地方換行，不會自動折出單獨的「吧！」。
            final text = find.descendant(
              of: find.byKey(bubbleKey),
              matching: find.byType(RichText),
            );
            final plain = tester.widget<RichText>(text).text.toPlainText();
            final paragraph = tester.renderObject<RenderParagraph>(text);
            final lineTops = paragraph
                .getBoxesForSelection(
                  TextSelection(baseOffset: 0, extentOffset: plain.length),
                )
                .map((box) => box.top.round())
                .toSet();
            expect(lineTops.length, '\n'.allMatches(plain).length + 1);
            expect(plain.split('\n').last, isNot('吧！'));
            if (device == iPhoneSEFrame && textScale == 1.3) {
              expect(plain, endsWith('抽出你的第一位\n練習夥伴吧！'));
            }
            if (device == iPhone14Frame && textScale == 1.0) {
              expect(plain, endsWith('，\n抽出你的第一位練習夥伴吧！'));
            }
          });
        }
      }
    });

    testWidgets('返回鍵照原樣返回，不留蒙層、不延遲導航', (tester) async {
      final router = GoRouter(
        routes: [
          GoRoute(
            path: '/',
            builder: (context, state) => Scaffold(
              body: Center(
                child: TextButton(
                  onPressed: () =>
                      context.push(OnboardingScreen.practiceGuideRoute),
                  child: const Text('open-collection'),
                ),
              ),
            ),
          ),
          GoRoute(
            path: '/practice-collection',
            builder: (context, state) =>
                buildPracticeCollectionScreen(state.uri),
          ),
        ],
      );
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        ProviderScope(
          overrides: _collectionOverrides(),
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      await tester.tap(find.text('open-collection'));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      expect(find.byKey(guideKey), findsOneWidget);

      await tester.tap(find.descendant(
        of: find.byType(AppBar),
        matching: find.byType(IconButton),
      ));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      expect(find.byKey(guideKey), findsNothing);
      expect(find.byType(PracticeCollectionScreen), findsNothing);
      expect(find.text('open-collection'), findsOneWidget);
    });
  });

  group('14 onboarding：第一筆成功抽卡收卡後，指著那張新卡', () {
    const cardGuideKey = ValueKey('collection-onboarding-card-guide');
    const drawGuideKey = ValueKey('collection-onboarding-guide');
    const drawButton = ValueKey('collection-draw-button');
    const continueKey = ValueKey('practice-draw-ceremony-continue');
    const frontKey = ValueKey('practice-draw-ceremony-front');
    const bubbleKey = CollectionCardGuideOverlay.bubbleKey;
    const figureKey = CollectionCardGuideOverlay.figureKey;
    final alice = practiceGirlProfiles.first; // practice_girl_001，左欄第一格
    final mia = practiceGirlProfiles
        .firstWhere((p) => p.profileId == 'practice_girl_004');

    Finder card(String id) => find.byKey(ValueKey('collection-card-$id'));
    Finder arrow(String id) =>
        find.byKey(ValueKey('collection-onboarding-target-$id'));
    Finder chatStub(String id) => find.text('practice-chat-stub profileId=$id');

    PracticeChatState revealedWith(PracticeGirlProfile girl) =>
        _revealedSeed().copyWith(girl: girl, personaId: girl.personaId);

    late _PushRecorder pushes;
    late GoRouter router;
    late int trialStatusBuilds;

    /// guide=1（或一般入口）進圖鑑，帶 /practice-chat、/paywall 替身，記下推了哪些頁。
    Widget guidedApp({
      required _DrawSpyController controller,
      required PracticeCollectionNotifier collection,
      bool guide = true,
      bool reduceMotion = false,
      bool realFonts = false,
      List<Override> overrides = const [],
    }) {
      pushes = _PushRecorder();
      trialStatusBuilds = 0;
      router = GoRouter(
        observers: [pushes],
        routes: [
          GoRoute(
            path: '/',
            builder: (context, state) =>
                PracticeCollectionScreen(showOnboardingGuide: guide),
          ),
          GoRoute(
            path: '/practice-chat',
            builder: (context, state) => Scaffold(
              body: Text(
                'practice-chat-stub '
                'profileId=${state.uri.queryParameters['profileId']}',
              ),
            ),
          ),
          GoRoute(
            path: '/paywall',
            builder: (context, state) =>
                const Scaffold(body: Text('paywall-stub')),
          ),
          GoRoute(
            path: '/elsewhere',
            builder: (context, state) =>
                const Scaffold(body: Text('elsewhere-stub')),
          ),
        ],
      );
      return ProviderScope(
        overrides: [
          ..._collectionOverrides(
            controller: controller,
            collectionNotifier: collection,
          ),
          practiceFreeTrialStatusProvider.overrideWith((ref) async {
            trialStatusBuilds++;
            return null;
          }),
          ...overrides,
        ],
        child: MaterialApp.router(
          routerConfig: router,
          theme: realFonts ? ThemeData(fontFamily: 'AppTC') : null,
          builder: (context, child) {
            var page = child!;
            if (realFonts) {
              page = DefaultTextStyle.merge(
                style: const TextStyle(fontFamily: 'AppTC'),
                child: page,
              );
            }
            if (reduceMotion) {
              page = MediaQuery(
                data: MediaQuery.of(context).copyWith(disableAnimations: true),
                child: page,
              );
            }
            return page;
          },
        ),
      );
    }

    /// 進圖鑑，照 onboarding 的路徑先處理 09：[byButton] 按真的翻牌鈕（同一下收起並送出），
    /// 否則點背景只收起。之後的抽牌結果由測試切狀態（替身不真的抽）。
    Future<void> enter(
      WidgetTester tester,
      Widget app, {
      bool byButton = true,
      Size? surface = const Size(500, 1600),
    }) async {
      if (surface != null) {
        // 換的是整個畫面（MediaQuery 跟著變），像真的手機；原本的捲動估算看的是它。
        tester.view
          ..physicalSize = surface
          ..devicePixelRatio = 1;
        addTearDown(tester.view.reset);
      }
      await tester.pumpWidget(app);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      if (find.byKey(drawGuideKey).evaluate().isEmpty) return;
      if (byButton) {
        await tester.tap(find.byKey(drawButton));
      } else {
        await tester.tapAt(const Offset(8, 8) +
            Offset(0, tester.getSize(find.byType(Scaffold).first).height - 24));
      }
      await tester.pump();
      expect(find.byKey(drawGuideKey), findsNothing);
    }

    /// 抽牌 → 卡背入場走完 → server 回 [girl]（[unlockInto] 同一輪寫進圖鑑）→ 揭曉走完停住。
    Future<void> drawUntilHeld(
      WidgetTester tester,
      _DrawSpyController controller,
      PracticeGirlProfile girl, {
      PracticeCollectionNotifier? unlockInto,
    }) async {
      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));
      controller.debugSetState(revealedWith(girl));
      unlockInto?.add(girl.profileId);
      await tester.pumpAndSettle();
      expect(find.byKey(frontKey), findsOneWidget, reason: '揭曉停住');
    }

    /// 點「點擊任意處繼續」收卡，走完收卡（700 ms）讓抽卡層退場，再讓提示進場。
    Future<void> archive(WidgetTester tester) async {
      await tester.tap(find.byKey(continueKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 800));
      await tester.pumpAndSettle();
    }

    /// 新使用者（圖鑑 0 張）從 onboarding 進來、抽到 [girl] 並收卡。
    Future<_DrawSpyController> firstDraw(
      WidgetTester tester, {
      PracticeGirlProfile? girl,
      Set<String> before = const {},
      bool unlock = true,
      bool realFonts = false,
    }) async {
      final notifier = _SeededCollection(before);
      final controller = _DrawSpyController(_lockedSeed());
      await enter(
        tester,
        guidedApp(
          controller: controller,
          collection: notifier,
          realFonts: realFonts,
        ),
      );
      await drawUntilHeld(
        tester,
        controller,
        girl ?? alice,
        unlockInto: unlock ? notifier : null,
      );
      await archive(tester);
      return controller;
    }

    void expectPointingAt(String id) {
      expect(find.byKey(cardGuideKey), findsOneWidget);
      expect(find.byKey(bubbleKey), findsOneWidget);
      expect(arrow(id), findsOneWidget);
    }

    testWidgets('揭曉停住、光球落位但抽卡層還攔著時都不出現；退場後才出現，收卡那一下也沒點進卡片', (tester) async {
      final notifier = _SeededCollection(const {});
      final controller = _DrawSpyController(_lockedSeed());
      await enter(
        tester,
        guidedApp(controller: controller, collection: notifier),
      );
      expect(controller.drawCalls, 1, reason: '第一下按真的翻牌鈕');
      await drawUntilHeld(tester, controller, alice, unlockInto: notifier);
      expect(find.byKey(cardGuideKey), findsNothing, reason: '解鎖已到，但揭曉還停著');
      expect(find.text('點擊任意處繼續'), findsOneWidget);

      await tester.tap(find.byKey(continueKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500)); // 光球落位（450 ms）
      expect(find.byKey(cardGuideKey), findsNothing, reason: '抽卡層還在收卡、還攔著');
      await tester.pump(const Duration(milliseconds: 150));
      expect(find.byKey(cardGuideKey), findsNothing);

      await tester.pump(const Duration(milliseconds: 100)); // 收卡走完：抽卡層退場
      await tester.pump(); // 退場後量到卡片點得到
      await tester.pump(); // 提示層量到卡片
      expectPointingAt(alice.profileId);
      expect(pushes.pushed, isEmpty, reason: '收卡那一下不會點進卡片');
      expect(CollectionCardGuideOverlay.sentenceFor(alice.displayName),
          '點 Alice 的角色卡，進入練習。');
    });

    testWidgets('解鎖晚到：收卡走完也先不指鎖卡；解鎖到的那一刻才出現', (tester) async {
      final notifier = _SeededCollection(const {});
      final controller = _DrawSpyController(_lockedSeed());
      await enter(
        tester,
        guidedApp(controller: controller, collection: notifier),
      );
      await drawUntilHeld(tester, controller, alice);
      await archive(tester);
      expect(find.byKey(cardGuideKey), findsNothing);
      expect(
        find.byKey(const ValueKey('collection-mystery-practice_girl_001')),
        findsOneWidget,
        reason: '還是鎖卡',
      );

      notifier.add(alice.profileId);
      await tester.pump();
      await tester.pump();
      await tester.pump();
      expectPointingAt(alice.profileId);
    });

    testWidgets('09 點背景收起之後抽卡：14 照樣出現（09、14 分開判斷）', (tester) async {
      final notifier = _SeededCollection(const {});
      final controller = _DrawSpyController(_lockedSeed());
      await enter(
        tester,
        guidedApp(controller: controller, collection: notifier),
        byButton: false,
      );
      expect(controller.drawCalls, 0);
      await drawUntilHeld(tester, controller, alice, unlockInto: notifier);
      await archive(tester);
      expectPointingAt(alice.profileId);
    });

    testWidgets('卡片在很下面：照原本的捲動帶到那一格，捲動到位、整張在畫面裡才出現', (tester) async {
      final before = practiceGirlProfiles.take(9).map((p) => p.profileId);
      final far = practiceGirlProfiles[50];
      await firstDraw(tester, girl: far, before: before.toSet());
      expectPointingAt(far.profileId);
      final viewport = tester.getRect(find.byType(CustomScrollView));
      final target = tester.getRect(card(far.profileId));
      expect(viewport.contains(target.topLeft), isTrue);
      expect(viewport.contains(target.bottomRight), isTrue);
    });

    for (final (name, tapOn) in <(String, Finder Function(String))>[
      ('照片', (id) => find.byKey(ValueKey('collection-card-$id'))),
      ('名字', (id) => find.text('Alice')),
      ('箭頭', (id) => find.byKey(ValueKey('collection-onboarding-target-$id'))),
    ]) {
      testWidgets('點卡片的$name：走原本的 /practice-chat?profileId= 一次，提示收起',
          (tester) async {
        await firstDraw(tester);
        expectPointingAt(alice.profileId);
        final at = name == '照片'
            ? tester.getTopLeft(tapOn(alice.profileId)) + const Offset(60, 60)
            : tester.getCenter(tapOn(alice.profileId));
        await tester.tapAt(at);
        await tester.pumpAndSettle();
        expect(chatStub(alice.profileId), findsOneWidget);
        expect(pushes.pushed, hasLength(1));
        expect(find.byKey(cardGuideKey), findsNothing);
      });
    }

    testWidgets('連點卡片只推一次；回來不重播提示、場次照樣重查，卡片回到原本的操作', (tester) async {
      await firstDraw(tester);
      final buildsBefore = trialStatusBuilds;
      await tester.tap(card(alice.profileId));
      await tester.tap(card(alice.profileId), warnIfMissed: false);
      await tester.pump();
      await tester.tap(card(alice.profileId), warnIfMissed: false);
      await tester.pumpAndSettle();
      expect(pushes.pushed, hasLength(1));
      expect(chatStub(alice.profileId), findsOneWidget);

      router.pop();
      await tester.pumpAndSettle();
      expect(find.byKey(cardGuideKey), findsNothing, reason: '不重播');
      expect(trialStatusBuilds, greaterThan(buildsBefore), reason: '回來重查場次');

      await tester.tap(card(alice.profileId));
      await tester.pumpAndSettle();
      expect(pushes.pushed, hasLength(2), reason: '回到原本的操作');
    });

    testWidgets('點背景只收起提示：不穿透到翻牌鈕、篩選或別張卡，也不再出現', (tester) async {
      final controller = await firstDraw(tester);
      final drawCalls = controller.drawCalls;
      await tester.tap(find.byKey(drawButton), warnIfMissed: false);
      await tester.pumpAndSettle();
      expect(find.byKey(cardGuideKey), findsNothing);
      expect(controller.drawCalls, drawCalls, reason: '沒有翻牌');
      expect(pushes.pushed, isEmpty);

      await tester.pump(const Duration(seconds: 3));
      expect(find.byKey(cardGuideKey), findsNothing);
      expect(arrow(alice.profileId), findsNothing);
    });

    testWidgets('手指點對話框、尾巴或 Sydney：提示留著、不進練習、不穿透；點暗掉的空白處才收起', (tester) async {
      final controller = await firstDraw(tester);
      final drawCalls = controller.drawCalls;
      expectPointingAt(alice.profileId);

      for (final (name, part) in [
        ('對話框', find.byKey(bubbleKey)),
        ('尾巴', _guideBubbleTail),
        ('Sydney', find.byKey(figureKey)),
      ]) {
        await tester.tap(part);
        await tester.pumpAndSettle();
        expect(find.byKey(cardGuideKey), findsOneWidget, reason: name);
        expect(find.byKey(bubbleKey), findsOneWidget, reason: name);
        expect(arrow(alice.profileId), findsOneWidget, reason: name);
        expect(pushes.pushed, isEmpty, reason: name);
        expect(controller.drawCalls, drawCalls, reason: name);
      }

      await tester.tap(find.byKey(drawButton), warnIfMissed: false);
      await tester.pumpAndSettle();
      expect(find.byKey(cardGuideKey), findsNothing);
      expect(pushes.pushed, isEmpty);
      expect(controller.drawCalls, drawCalls);
    });

    testWidgets('一般入口（不是 guide=1）：抽到新卡也不教', (tester) async {
      final notifier = _SeededCollection(const {});
      final controller = _DrawSpyController(_lockedSeed());
      await enter(
        tester,
        guidedApp(controller: controller, collection: notifier, guide: false),
      );
      await drawUntilHeld(tester, controller, alice, unlockInto: notifier);
      await archive(tester);
      expect(find.byKey(cardGuideKey), findsNothing);
      expect(arrow(alice.profileId), findsNothing);
    });

    testWidgets('抽到抽前就收藏的角色（重複）：不出新手提示，下一抽也不教', (tester) async {
      final notifier = _SeededCollection({alice.profileId});
      final controller = _DrawSpyController(_lockedSeed());
      await enter(
        tester,
        guidedApp(controller: controller, collection: notifier),
      );
      await drawUntilHeld(tester, controller, alice, unlockInto: notifier);
      await archive(tester);
      expect(find.byKey(cardGuideKey), findsNothing);

      await drawUntilHeld(tester, controller, mia, unlockInto: notifier);
      await archive(tester);
      expect(find.byKey(cardGuideKey), findsNothing);
    });

    testWidgets('抽前圖鑑還沒讀到（不知道不等於沒有）：讀到含她之後照樣出現', (tester) async {
      final notifier = _LateCollection();
      final controller = _DrawSpyController(_lockedSeed());
      await enter(
        tester,
        guidedApp(controller: controller, collection: notifier),
        byButton: false,
      );
      await drawUntilHeld(tester, controller, alice);
      await archive(tester);
      expect(find.byKey(cardGuideKey), findsNothing);

      notifier.loaded.complete({alice.profileId});
      // 讀到 → 圖鑑重排、狀態列收掉 → 點得到才出現 → 提示層量到卡片。
      for (var frame = 0; frame < 6; frame++) {
        await tester.pump();
      }
      expectPointingAt(alice.profileId);
    });

    for (final (label, failed) in <(String, PracticeChatState)>[
      ('402 額度用完', _lockedSeed(upgradeRequired: true)),
      ('429 今日上限', _lockedSeed(quotaExceeded: true, errorMessage: '今日翻牌額度用完了')),
      ('斷線／伺服器拒絕', _lockedSeed(errorMessage: '翻牌失敗了，再試一次。')),
      (
        '409 要先確認扣額度',
        _revealedSeed(freeAllowance: 1, freeRemaining: 0, extraCost: 20)
            .copyWith(drawConfirmRequired: true),
      ),
    ]) {
      testWidgets('$label：不出現；之後真的重試成功才照新的一抽出現', (tester) async {
        final notifier = _SeededCollection(const {});
        final controller = _DrawSpyController(_lockedSeed());
        await enter(
          tester,
          guidedApp(controller: controller, collection: notifier),
        );
        controller.debugSetState(
          _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
        );
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 600));
        controller.debugSetState(failed);
        await tester.pump();
        await tester.pump(const Duration(seconds: 2));
        expect(find.byKey(cardGuideKey), findsNothing);
        if (find.text('paywall-stub').evaluate().isNotEmpty) {
          router.pop();
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 500));
        }
        // 409 的確認窗按「取消」，回到圖鑑（鎖住時翻牌鈕一直脈動，不等 settle）。
        final cancel = find.byKey(const ValueKey('collection-draw-cancel'));
        if (cancel.evaluate().isNotEmpty) {
          await tester.tap(cancel);
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 500));
        }
        expect(find.byKey(cardGuideKey), findsNothing);
        expect(controller.drawCalls, lessThanOrEqualTo(1), reason: '不自動重送');

        await drawUntilHeld(tester, controller, mia, unlockInto: notifier);
        await archive(tester);
        expectPointingAt(mia.profileId);
      });
    }

    testWidgets('提示已收起後的第二抽、或提示還在時又開始新的一抽：都不再指', (tester) async {
      final controller = await firstDraw(tester);
      final notifier =
          ProviderScope.containerOf(tester.element(find.byType(Scaffold).first))
              .read(practiceCollectionProvider.notifier);
      expectPointingAt(alice.profileId);

      // 提示還在時開始新的一抽（例如抽卡流程自己續上）：提示收起，下一張也不教。
      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      expect(find.byKey(cardGuideKey), findsNothing);
      await tester.pump(const Duration(milliseconds: 600));
      controller.debugSetState(revealedWith(mia));
      notifier.add(mia.profileId);
      await tester.pumpAndSettle();
      await archive(tester);
      expect(find.byKey(cardGuideKey), findsNothing);
      expect(arrow(mia.profileId), findsNothing);
    });

    group('換帳號、離頁', () {
      late _FakePracticeDataGate gate;
      setUp(() => gate = _FakePracticeDataGate());
      tearDown(() async => gate.close());

      testWidgets('提示出現後換帳號：提示收掉，換回來也不重播', (tester) async {
        final notifier = _SeededCollection(const {});
        final controller = _DrawSpyController(_lockedSeed());
        await enter(
          tester,
          guidedApp(
            controller: controller,
            collection: notifier,
            overrides: [
              practiceDataGateProvider.overrideWithValue(gate),
              ...unlockedPracticeAccounts(gate, ['user-a', 'user-b']),
            ],
          ),
        );
        await drawUntilHeld(tester, controller, alice, unlockInto: notifier);
        await archive(tester);
        expectPointingAt(alice.profileId);

        gate.set(PracticeDataStatus.ready, owner: 'user-b');
        await tester.pump();
        await tester.pump();
        expect(find.byKey(cardGuideKey), findsNothing);
        gate.set(PracticeDataStatus.ready, owner: 'user-a');
        await tester.pump();
        await tester.pump(const Duration(seconds: 1));
        expect(find.byKey(cardGuideKey), findsNothing);
        expect(arrow(alice.profileId), findsNothing);
      });

      testWidgets('揭曉停著時換帳號：之後收卡、解鎖都不出現', (tester) async {
        final notifier = _SeededCollection(const {});
        final controller = _DrawSpyController(_lockedSeed());
        await enter(
          tester,
          guidedApp(
            controller: controller,
            collection: notifier,
            overrides: [
              practiceDataGateProvider.overrideWithValue(gate),
              ...unlockedPracticeAccounts(gate, ['user-a', 'user-b']),
            ],
          ),
        );
        await drawUntilHeld(tester, controller, alice);
        gate.set(PracticeDataStatus.ready, owner: 'user-b');
        await tester.pump();
        await tester.pumpAndSettle();
        notifier.add(alice.profileId);
        await tester.pumpAndSettle();
        expect(find.byKey(cardGuideKey), findsNothing);
      });

      testWidgets('等解鎖時先離開這一頁：回來解鎖到了也不補出現', (tester) async {
        final notifier = _SeededCollection(const {});
        final controller = _DrawSpyController(_lockedSeed());
        await enter(
          tester,
          guidedApp(controller: controller, collection: notifier),
        );
        await drawUntilHeld(tester, controller, alice);
        await archive(tester);
        unawaited(router.push('/elsewhere'));
        await tester.pumpAndSettle();
        expect(find.text('elsewhere-stub'), findsOneWidget);
        router.pop();
        await tester.pumpAndSettle();

        notifier.add(alice.profileId);
        await tester.pumpAndSettle();
        expect(find.byKey(cardGuideKey), findsNothing);
        expect(arrow(alice.profileId), findsNothing);
      });
    });

    testWidgets('減少動態效果：揭曉與收卡同一刻，捲動到位就出現，不另等 700 ms', (tester) async {
      final notifier = _SeededCollection(const {});
      final controller = _DrawSpyController(_lockedSeed());
      await enter(
        tester,
        guidedApp(
          controller: controller,
          collection: notifier,
          reduceMotion: true,
        ),
      );
      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      controller.debugSetState(revealedWith(alice));
      notifier.add(alice.profileId);
      await tester.pump(); // 抽中當下：沒有揭曉畫面，捲動 post-frame 起跑
      expect(find.byKey(frontKey), findsNothing);
      expect(find.byKey(cardGuideKey), findsNothing, reason: '捲動還沒到位');
      // 捲動從下一幀起算 280 ms；捲動中整個捲動區不收觸控，卡片還點不到。
      await tester.pump(const Duration(milliseconds: 100));
      await tester.pump(const Duration(milliseconds: 150));
      expect(find.byKey(cardGuideKey), findsNothing, reason: '捲動中點不到卡');
      await tester.pump(const Duration(milliseconds: 150)); // 捲動走完
      await tester.pump(); // 量到卡片點得到 → 出現
      await tester.pump(); // 提示層量到卡片
      await tester.pump();
      expectPointingAt(alice.profileId);
    });

    testWidgets('讀屏：念一次提示、可以關閉；找得到同一張卡，碰不到翻牌鈕、動態和別張卡', (tester) async {
      final handle = tester.ensureSemantics();
      await firstDraw(tester);
      final sentence = CollectionCardGuideOverlay.sentenceFor('Alice');
      expect(find.bySemanticsLabel(sentence), findsOneWidget);
      final bubble = tester.getSemantics(find.byKey(bubbleKey));
      expect(
        bubble,
        isSemantics(
          label: sentence,
          hint: kCollectionGuideDismissHint,
          hasTapAction: true,
          hasDismissAction: true,
        ),
      );
      bool reachable(Finder finder) {
        final node = tester.getSemantics(finder);
        return node.attached &&
            node.getSemanticsData().hasAction(SemanticsAction.tap);
      }

      expect(reachable(card(alice.profileId)), isTrue);
      expect(reachable(find.byKey(drawButton)), isFalse);
      expect(reachable(card('practice_girl_002')), isFalse);
      expect(find.semantics.byLabel(RegExp('她們的動態')), findsNothing);

      // 讀屏點兩下那張卡：進練習一次。
      final node = tester.getSemantics(card(alice.profileId));
      node.owner!.performAction(node.id, SemanticsAction.tap);
      await tester.pumpAndSettle();
      expect(chatStub(alice.profileId), findsOneWidget);
      expect(pushes.pushed, hasLength(1));
      handle.dispose();
    });

    testWidgets('讀屏的關閉手勢：只收起提示，不進練習；底下的內容回到讀屏裡', (tester) async {
      final handle = tester.ensureSemantics();
      await firstDraw(tester);
      final bubble = tester.getSemantics(find.byKey(bubbleKey));
      bubble.owner!.performAction(bubble.id, SemanticsAction.dismiss);
      await tester.pumpAndSettle();
      expect(find.byKey(cardGuideKey), findsNothing);
      expect(pushes.pushed, isEmpty);
      expect(find.semantics.byLabel(RegExp('她們的動態')), findsOneWidget);
      handle.dispose();
    });

    testWidgets('轉向後卡片放不下：撤掉框與箭頭、不攔操作；轉回來同一張卡再對齊', (tester) async {
      await firstDraw(tester);
      expectPointingAt(alice.profileId);

      tester.view.physicalSize = const Size(1600, 420);
      await tester.pump();
      await tester.pump();
      await tester.pump();
      expect(find.byKey(cardGuideKey), findsOneWidget, reason: '提示還在等');
      expect(find.byKey(bubbleKey), findsNothing);
      expect(arrow(alice.profileId), findsNothing);
      // 撤掉時不攔操作：點下去落在原本的圖鑑上，不是提示層。
      final viewport = tester.renderObject(
        find.descendant(
          of: find.byType(CustomScrollView),
          matching: find.byType(Viewport),
        ),
      );
      final scroll = tester.getRect(find.byType(CustomScrollView));
      expect(
        tester
            .hitTestOnBinding(scroll.center)
            .path
            .any((entry) => entry.target == viewport),
        isTrue,
      );

      tester.view.physicalSize = const Size(500, 1600);
      await tester.pump();
      await tester.pump();
      await tester.pump();
      expectPointingAt(alice.profileId);
    });

    group('真機畫框（真字型）', () {
      var fonts = false;
      setUpAll(() async => fonts = await loadOnboardingRealFonts());

      Future<void> drawOnDevice(
        WidgetTester tester,
        OnboardingDevice device, {
        required double textScale,
        required PracticeGirlProfile girl,
        Set<String> before = const {},
      }) async {
        applyDeviceFrame(tester, device, textScale: textScale);
        final notifier = _SeededCollection(before);
        final controller = _DrawSpyController(_lockedSeed());
        await enter(
          tester,
          guidedApp(
            controller: controller,
            collection: notifier,
            realFonts: true,
          ),
          surface: null,
        );
        await drawUntilHeld(tester, controller, girl, unlockInto: notifier);
        await archive(tester);
      }

      String bubbleText(WidgetTester tester) => tester
          .widget<RichText>(
            find.descendant(
              of: find.byKey(bubbleKey),
              matching: find.byType(RichText),
            ),
          )
          .text
          .toPlainText();

      /// 第一句裡加深橘的那幾段字。
      List<String> accented(WidgetTester tester) {
        final colored = <String>[];
        tester
            .widget<RichText>(
              find.descendant(
                of: find.byKey(bubbleKey),
                matching: find.byType(RichText),
              ),
            )
            .text
            .visitChildren((child) {
          if (child is TextSpan &&
              child.text != null &&
              child.style?.color == kCollectionGuideAccentInk) {
            colored.add(child.text!);
          }
          return true;
        });
        return colored;
      }

      /// 抽卡結果帶的顯示名稱換成 [name]（其他欄位、照片、卡片都是同一位）。
      PracticeGirlProfile named(PracticeGirlProfile p, String name) =>
          PracticeGirlProfile(
            profileId: p.profileId,
            nameId: p.nameId,
            displayName: name,
            age: p.age,
            heightCm: p.heightCm,
            city: p.city,
            zodiac: p.zodiac,
            relationshipGoal: p.relationshipGoal,
            professionId: p.professionId,
            professionLabel: p.professionLabel,
            photoId: p.photoId,
            personaId: p.personaId,
            rarity: p.rarity,
            personalityTags: p.personalityTags,
            interestTags: p.interestTags,
            lifestyleTags: p.lifestyleTags,
            selfIntro: p.selfIntro,
          );

      int lineCount(WidgetTester tester, String text) {
        final paragraph = tester.renderObject<RenderParagraph>(
          find.descendant(
            of: find.byKey(bubbleKey),
            matching: find.byType(RichText),
          ),
        );
        return paragraph
            .getBoxesForSelection(
              TextSelection(baseOffset: 0, extentOffset: text.length),
            )
            .map((box) => box.top.round())
            .toSet()
            .length;
      }

      void expectClearOfCard(WidgetTester tester, String id) {
        final target = tester.getRect(card(id));
        final bubble = tester.getRect(find.byKey(bubbleKey));
        expect(bubble.overlaps(target), isFalse, reason: '不蓋卡面、臉和名字');
        final figure = find.byKey(figureKey);
        if (tester.getSize(figure).height > 0) {
          expect(tester.getRect(figure).overlaps(target), isFalse);
          expect(tester.getRect(figure).overlaps(bubble), isFalse);
        }
      }

      testWidgets('卡在左欄：Sydney 和對話框放右邊；卡在右欄：放左邊（人物不鏡射）', (tester) async {
        if (!fonts) return markTestSkipped('找不到繁中字型，跳過');
        await firstDraw(tester, realFonts: true);
        var target = tester.getRect(card(alice.profileId));
        var bubble = tester.getRect(find.byKey(bubbleKey));
        var figure = tester.getRect(find.byKey(figureKey));
        expect(bubble.left, greaterThanOrEqualTo(target.right));
        expect(figure.left, greaterThanOrEqualTo(target.right));
        expect(bubble.overlaps(target), isFalse);
        expect(figure.overlaps(target), isFalse);

        // 已有 Alice，再抽到 Mia：Mia 排在已收藏那一段的第二格（右欄）。
        await tester.pumpWidget(const SizedBox());
        await firstDraw(
          tester,
          girl: mia,
          before: {alice.profileId},
          realFonts: true,
        );
        target = tester.getRect(card(mia.profileId));
        bubble = tester.getRect(find.byKey(bubbleKey));
        figure = tester.getRect(find.byKey(figureKey));
        expect(target.left, greaterThan(250), reason: '右欄');
        expectPointingAt(mia.profileId);
        expect(bubble.right, lessThanOrEqualTo(target.left));
        expect(figure.right, lessThanOrEqualTo(target.left));
        final image = tester.widget<Image>(
          find.descendant(
              of: find.byKey(figureKey), matching: find.byType(Image)),
        );
        expect(
          (image.image as AssetImage).assetName,
          'assets/images/coach/sydney_greeting.png',
        );
        expect(
          find.ancestor(
            of: find.byKey(figureKey),
            matching: find.byWidgetPredicate(
              (widget) =>
                  widget is Transform && widget.transform.storage[0] < 0,
            ),
          ),
          findsNothing,
          reason: '不鏡射',
        );
      });

      testWidgets('原本的亮框約 1.5 秒後收掉：提示照樣在、還指著同一張卡', (tester) async {
        if (!fonts) return markTestSkipped('找不到繁中字型，跳過');
        final notifier = _SeededCollection(const {});
        final controller = _DrawSpyController(_lockedSeed());
        await enter(
          tester,
          guidedApp(
            controller: controller,
            collection: notifier,
            realFonts: true,
          ),
        );
        await drawUntilHeld(tester, controller, alice, unlockInto: notifier);
        await tester.tap(find.byKey(continueKey));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 800));
        await tester.pump();
        await tester.pump();
        expect(
          find.byKey(const ValueKey('collection-highlight-practice_girl_001')),
          findsOneWidget,
          reason: '亮框還在跑',
        );
        expectPointingAt(alice.profileId);

        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(
          find.byKey(const ValueKey('collection-highlight-practice_girl_001')),
          findsNothing,
        );
        expectPointingAt(alice.profileId);
        final ring = tester.getRect(card(alice.profileId));
        final bubble = tester.getRect(find.byKey(bubbleKey));
        expect(bubble.left, greaterThanOrEqualTo(ring.right));
      });

      testWidgets('iPhone 14：左欄 Alice，旁邊約 169 寬、寫出名字並加深橘', (tester) async {
        if (!fonts) return markTestSkipped('找不到繁中字型，跳過');
        await drawOnDevice(tester, iPhone14Frame, textScale: 1, girl: alice);
        expectPointingAt(alice.profileId);
        final bubble = tester.getRect(find.byKey(bubbleKey));
        expect(bubble.width, closeTo(169, 0.5));
        expect(bubbleText(tester), '點 Alice 的角色卡，\n進入練習。');
        expect(accented(tester), ['Alice']);
        expect(tester.getSize(find.byKey(figureKey)).height, 220);
        expectClearOfCard(tester, alice.profileId);
      });

      for (final device in [iPhone14Frame, iPhoneSEFrame]) {
        for (final textScale in [1.0, 1.3]) {
          testWidgets(
              '${device.name} ×$textScale：右欄長名字 Natalie，旁邊放不下就移到卡片上下，'
              '照樣寫出名字、不蓋卡片、每一行都排得下', (tester) async {
            if (!fonts) return markTestSkipped('找不到繁中字型，跳過');
            final handle = tester.ensureSemantics();
            final natalie = practiceGirlProfiles
                .firstWhere((p) => p.profileId == 'practice_girl_022');
            await drawOnDevice(
              tester,
              device,
              textScale: textScale,
              girl: natalie,
              before: {alice.profileId},
            );
            expectPointingAt(natalie.profileId);
            expectClearOfCard(tester, natalie.profileId);
            const text = '點 Natalie 的角色卡，\n進入練習。';
            expect(bubbleText(tester), text);
            expect(accented(tester), ['Natalie']);
            expect(lineCount(tester, text), 2, reason: '兩句各一行');
            expect(
              find.semantics.byLabel(
                CollectionCardGuideOverlay.sentenceFor('Natalie'),
              ),
              findsOneWidget,
            );
            handle.dispose();
          });
        }
      }

      for (final (label, name) in [
        ('名字空白', '   '),
        ('名字長到卡片上下都排不下', 'Alexandria-Maximiliana-Theodora'),
      ]) {
        testWidgets('iPhone SE：$label → 換通用句「點這張角色卡，」', (tester) async {
          if (!fonts) return markTestSkipped('找不到繁中字型，跳過');
          final handle = tester.ensureSemantics();
          await drawOnDevice(
            tester,
            iPhoneSEFrame,
            textScale: 1,
            girl: named(alice, name),
          );
          expectPointingAt(alice.profileId);
          expectClearOfCard(tester, alice.profileId);
          const text = '點這張角色卡，\n進入練習。';
          expect(bubbleText(tester), text);
          expect(accented(tester), isEmpty);
          expect(lineCount(tester, text), 2);
          // 讀屏念的是同一筆抽卡的名字（空白時念通用句）。
          expect(
            find.semantics.byLabel(
              CollectionCardGuideOverlay.sentenceFor(name),
            ),
            findsOneWidget,
          );
          handle.dispose();
        });
      }
    });
  });

  group('圖鑑翻牌鈕 gating', () {
    const drawButton = ValueKey('collection-draw-button');
    const confirmKey = ValueKey('collection-draw-confirm');
    const cancelKey = ValueKey('collection-draw-cancel');

    Future<void> pumpApp(WidgetTester tester, Widget app) async {
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(app);
      await tester.pump();
    }

    // 翻牌是隨機抽：機率一直寫在翻牌鈕這一區，免費、付費都看得到；還沒集滿就附上
    // 機率怎麼隨收藏改變（Apple 審核準則 3.1.1）。
    for (final subscription in [const SubscriptionState(), _paidSubscription]) {
      testWidgets('翻牌機率一直寫在翻牌鈕這一區（${subscription.tier}）', (tester) async {
        await pumpApp(tester, collectionApp(subscription: subscription));

        expect(
          find.byKey(const ValueKey('collection-draw-odds-line')),
          findsOneWidget,
        );
        expect(find.text('翻牌機率：SR 10%・R 30%・N 60%'), findsOneWidget);
        expect(find.text(_drawOddsNote), findsOneWidget);
      });
    }

    // 主審第 1 輪 P1：server 不會再抽到收藏過的角色，擲中的稀有度沒有新角色就依
    // SR、R、N 的順序補位。SR 收齊的人，SR 那 10% 轉給 R：畫面跟確認窗都要講這一次
    // 實際的機率，不能還寫 SR 10%。
    testWidgets('SR 都收藏過了：翻牌鈕這一區與扣額度確認窗講這一次實際的機率', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20),
      );
      final allSr = {
        for (final p in practiceGirlProfiles)
          if (p.rarity == PracticeGirlRarity.sr) p.profileId,
      };
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
          unlocked: allSr,
        ),
      );

      expect(find.text('翻牌機率：SR 0%・R 40%・N 60%'), findsOneWidget);
      expect(find.text(_drawOddsNote), findsOneWidget);

      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle();
      expect(
        find.text('今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。\n\n'
            '翻牌機率：SR 0%・R 40%・N 60%（$_drawOddsNote）。'),
        findsOneWidget,
      );
      expect(controller.drawCalls, 0);
    });

    testWidgets('翻牌鈕在圖鑑摘要右側顯示', (tester) async {
      await pumpApp(tester, collectionApp());

      expect(find.byKey(drawButton), findsOneWidget);
      expect(
        find.descendant(of: find.byKey(drawButton), matching: find.text('翻牌')),
        findsOneWidget,
      );
    });

    testWidgets('locked 點擊 → 直接 drawNewPracticeGirl（每日首抽免費，Free 也放行）',
        (tester) async {
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(tester, collectionApp(controller: controller));

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(controller.drawCalls, 1);
    });

    testWidgets('locked＋已收藏全池 → 先提示可能重複；取消不抽、確認才抽', (tester) async {
      final controller = _DrawSpyController(_lockedSeed());
      final allUnlocked = practiceGirlProfiles.map((p) => p.profileId).toSet();
      await pumpApp(
        tester,
        collectionApp(controller: controller, unlocked: allUnlocked),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(find.byType(AlertDialog), findsOneWidget);
      expect(find.text('角色已集滿'), findsOneWidget);
      expect(find.text('已收藏 100/100，接下來可能抽到重複角色。'), findsOneWidget);
      expect(find.text('仍要翻牌'), findsOneWidget);
      expect(controller.drawCalls, 0);

      await tester.tap(find.byKey(cancelKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(controller.drawCalls, 0);

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      await tester.tap(find.byKey(confirmKey));
      await tester.pump();
      expect(controller.drawCalls, 1);
      // 只問「可能重複」、沒寫扣額度：不帶同意，萬一其實會扣，伺服器回 409 再問。
      expect(controller.lastDrawConfirmPaidExtra, false);
    });

    // 抽卡額度改版 D13：今天的免費翻牌已知用完時，今日首抽（locked）也要先問再扣。
    PracticeChatState lockedFreeUsedUp({
      required int allowance,
      required int extraCost,
      String nextResetAt = '2999-01-01T04:00:00.000Z',
    }) =>
        _lockedSeed().copyWith(
          drawFreeAllowance: allowance,
          drawFreeRemaining: 0,
          drawExtraCost: extraCost,
          drawNextResetAt: nextResetAt,
        );

    testWidgets('locked＋付費＋今天免費已知用完、可加抽 → 先跳扣額度確認窗，確認才送、帶同意', (tester) async {
      final controller = _DrawSpyController(
        lockedFreeUsedUp(allowance: 2, extraCost: 20),
      );
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(find.byType(AlertDialog), findsOneWidget);
      expect(find.text('要用 20 則多翻一位嗎？'), findsOneWidget);
      expect(controller.drawCalls, 0, reason: '沒按確認前不送');

      await tester.tap(find.byKey(confirmKey));
      await tester.pump();
      expect(controller.drawCalls, 1);
      expect(controller.lastDrawConfirmPaidExtra, true);
    });

    testWidgets('locked＋付費＋今天免費已知用完、可加抽，取消 → 不送', (tester) async {
      final controller = _DrawSpyController(
        lockedFreeUsedUp(allowance: 2, extraCost: 20),
      );
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      await tester.tap(find.byKey(cancelKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(controller.drawCalls, 0);
    });

    testWidgets('locked＋今天免費已知用完但不能加抽 → 照舊送出、不帶同意，由 server 裁決', (tester) async {
      final controller = _DrawSpyController(
        lockedFreeUsedUp(allowance: 1, extraCost: 0),
      );
      await pumpApp(
        tester,
        collectionApp(controller: controller, subscription: _paidSubscription),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(find.byType(AlertDialog), findsNothing);
      expect(controller.drawCalls, 1);
      expect(controller.lastDrawConfirmPaidExtra, false);
    });

    testWidgets('locked＋剩 0 次但已過重置點（舊數字）→ 照常送出、不問', (tester) async {
      final controller = _DrawSpyController(
        lockedFreeUsedUp(
          allowance: 2,
          extraCost: 20,
          nextResetAt: '2000-01-01T04:00:00.000Z',
        ),
      );
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(find.byType(AlertDialog), findsNothing);
      expect(controller.drawCalls, 1);
      expect(controller.lastDrawConfirmPaidExtra, false);
    });

    // 抽卡額度改版主審第 1 輪 P2：已扣費但回應遺失，重開後額度不夠付新的一次。預判不能把
    // 同一個 requestId 的回放擋在門外。
    testWidgets('上一次翻牌沒拿到結果、可以重送：不做付費前判斷，直接重送、不帶同意', (tester) async {
      final controller = _DrawSpyController(
        lockedFreeUsedUp(allowance: 2, extraCost: 20),
      )..resumableDraw = true;
      // 剛扣掉最後 20 則：今日只剩 2 則，不夠付新的一次。
      const lowQuota = SubscriptionState(
        tier: SubscriptionTierHelper.essential,
        monthlyLimit: 800,
        dailyLimit: 120,
        dailyMessagesUsed: 118,
      );
      await pumpApp(
        tester,
        collectionApp(controller: controller, subscription: lowQuota),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(find.byType(AlertDialog), findsNothing);
      expect(controller.lockQuotaCalls, 0);
      expect(controller.drawCalls, 1);
      expect(controller.lastDrawConfirmPaidExtra, false);
    });

    // 抽卡額度改版主審第 1 輪 P2：Starter 翻完停在圖鑑跨過台北中午，手上的「剩 0 次、不能
    // 加抽」是舊窗的數字，不能拿來開付費頁。
    testWidgets('換一位時額度已經過了重置點、補抓也沒回來：不拿舊窗的數字擋人，送出、不帶同意', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 1, freeRemaining: 0, extraCost: 0)
            .copyWith(drawNextResetAt: '2000-01-01T04:00:00.000Z'),
      );
      await pumpApp(
        tester,
        collectionRouterApp(
          controller: controller,
          subscription: _paidSubscription,
        ),
      );
      final refreshesBefore = controller.quotaStatusRefreshCalls;

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(controller.quotaStatusRefreshCalls, refreshesBefore + 1,
          reason: '先補抓一次');
      expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
      expect(find.byType(AlertDialog), findsNothing);
      expect(controller.drawCalls, 1);
      expect(controller.lastDrawConfirmPaidExtra, false);
    });

    testWidgets('locked＋drawUpgradeRequired 點擊 → 導 paywall、不 draw',
        (tester) async {
      final controller = _DrawSpyController(
        _lockedSeed(upgradeRequired: true, errorMessage: '升級後每天可以翻更多陪練女孩。'),
      );
      await pumpApp(tester, collectionRouterApp(controller: controller));

      await tester.tap(find.byKey(drawButton));
      // locked 態脈動微光 repeat 中，不能 pumpAndSettle；逐幀推進到路由轉場完。
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.byKey(const ValueKey('paywall-stub')), findsOneWidget);
      expect(find.text('entry:practiceDraw'), findsOneWidget);
      expect(controller.drawCalls, 0);
    });

    testWidgets('locked＋drawQuotaExceeded 點擊 → snackbar 顯示 errorMessage、不 draw',
        (tester) async {
      final controller = _DrawSpyController(
        _lockedSeed(quotaExceeded: true, errorMessage: _drawUsedUpUpgradeable),
      );
      await pumpApp(tester, collectionApp(controller: controller));

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(find.text(_drawUsedUpUpgradeable), findsOneWidget);
      expect(controller.drawCalls, 0);
    });

    testWidgets('locked＋drawQuotaExceeded 沒有訊息 → 照方案講中午 12 點恢復（Essential 不提升級）',
        (tester) async {
      final controller = _DrawSpyController(_lockedSeed(quotaExceeded: true));
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(find.text(_drawUsedUpTopTier), findsOneWidget);
      expect(find.textContaining('明天'), findsNothing);
      expect(controller.drawCalls, 0);
    });

    testWidgets('revealed＋Free 點擊（換一位）→ 導 paywall、不 draw、不彈 dialog',
        (tester) async {
      final controller = _DrawSpyController(_revealedSeed());
      await pumpApp(tester, collectionRouterApp(controller: controller));

      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle(); // revealed 無脈動，可 settle

      expect(find.byKey(const ValueKey('paywall-stub')), findsOneWidget);
      expect(find.text('entry:practiceDraw'), findsOneWidget);
      expect(find.byType(AlertDialog), findsNothing);
      expect(controller.drawCalls, 0);
    });

    testWidgets(
        'revealed＋免費額度用完＋payload 無加抽權（extraCost 0）→ 直接導 paywall、不彈 dialog、不 draw',
        (tester) async {
      // 訂閱快照 stale（essential 過期降 free 未同步）時 isFreeUser 擋門會放行；
      // payload 的 extraCost 是 server 真實 tier 的鏡子（free 一律 0）→ 必須擋下。
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 1, freeRemaining: 0, extraCost: 0),
      );
      await pumpApp(
        tester,
        collectionRouterApp(
          controller: controller,
          subscription: _paidSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('paywall-stub')), findsOneWidget);
      expect(find.text('entry:practiceDraw'), findsOneWidget);
      expect(find.byType(AlertDialog), findsNothing);
      expect(controller.drawCalls, 0);
    });

    testWidgets('revealed＋付費＋免費次數用完 → 確認 dialog，確認才 draw', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20),
      );
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle();

      expect(find.byType(AlertDialog), findsOneWidget);
      // 扣額度翻牌的確認窗也講機率（Apple 審核準則 3.1.1）。
      expect(
        find.text('今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。\n\n'
            '翻牌機率：SR 10%・R 30%・N 60%（$_drawOddsNote）。'),
        findsOneWidget,
      );
      expect(controller.drawCalls, 0); // 未確認前絕不 draw

      await tester.tap(find.byKey(confirmKey));
      await tester.pumpAndSettle();

      expect(controller.drawCalls, 1);
      // 按了寫明扣額度的確認窗才帶同意，伺服器才會扣（抽卡額度改版 D12）。
      expect(controller.lastDrawConfirmPaidExtra, true);
      // 同意綁確認窗上寫的價格（第二刀預審 P2-2）。
      expect(controller.lastDrawConfirmPaidExtraCost, 20);
      expect(find.byType(AlertDialog), findsNothing);
    });

    // 抽卡額度改版第二刀：圖鑑集滿不開放付費加抽（D5），所以不會再出現「重複風險＋扣
    // 額度」合併的確認窗；還有免費次數時只問可能重複，送出也不帶同意。
    testWidgets('已收藏全池＋免費還有 → 只問可能重複、不提扣額度，確認後送出不帶同意', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20),
      );
      final allUnlocked = practiceGirlProfiles.map((p) => p.profileId).toSet();
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
          unlocked: allUnlocked,
        ),
      );
      expect(find.text('翻牌機率：SR 10%・R 30%・N 60%'), findsOneWidget);
      expect(
        find.byKey(const ValueKey('collection-draw-odds-note')),
        findsNothing,
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle();

      expect(find.byType(AlertDialog), findsOneWidget);
      expect(find.text('角色已集滿'), findsOneWidget);
      expect(
        find.textContaining('已收藏 100/100，接下來可能抽到重複角色。'),
        findsOneWidget,
      );
      expect(find.textContaining('多翻這一位會扣'), findsNothing);
      expect(find.text('要用 20 則多翻一位嗎？'), findsNothing);
      expect(controller.drawCalls, 0);

      await tester.tap(find.byKey(confirmKey));
      await tester.pumpAndSettle();
      expect(controller.drawCalls, 1);
      expect(controller.lastDrawConfirmPaidExtra, false);
      expect(find.byType(AlertDialog), findsNothing);
    });

    testWidgets('確認 dialog 取消 → 不 draw', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20),
      );
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(cancelKey));
      await tester.pumpAndSettle();

      expect(controller.drawCalls, 0);
      expect(find.byType(AlertDialog), findsNothing);
    });

    testWidgets('revealed＋付費＋還有免費次數 → 直接 draw、不彈 dialog', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20),
      );
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle();

      expect(find.byType(AlertDialog), findsNothing);
      expect(controller.drawCalls, 1);
    });

    testWidgets(
        'revealed＋付費＋drawQuotaExceeded → lockDrawQuotaExceeded＋snackbar',
        (tester) async {
      final controller = _DrawSpyController(_revealedSeed(quotaExceeded: true));
      await pumpApp(
        tester,
        collectionApp(controller: controller, subscription: _paidSubscription),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(controller.lockQuotaCalls, 1);
      expect(controller.drawCalls, 0);
      expect(controller.lastLockMessage, _drawUsedUpUpgradeable);
      expect(find.text(_drawUsedUpUpgradeable), findsOneWidget);
    });

    testWidgets('revealed＋Essential＋drawQuotaExceeded → 只講中午 12 點恢復，不叫他升級',
        (tester) async {
      final controller = _DrawSpyController(_revealedSeed(quotaExceeded: true));
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(controller.lockQuotaCalls, 1);
      expect(controller.lastLockMessage, _drawUsedUpTopTier);
      expect(find.text(_drawUsedUpTopTier), findsOneWidget);
      expect(find.textContaining('升級'), findsNothing);
    });

    testWidgets('revealed＋付費但額度不足付費翻牌 → 同鎖、不彈 dialog、不 draw', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20),
      );
      // dailyRemaining = 120 - 118 = 2 < cost 5 → 額度不足（能加抽的只有 Essential）。
      const lowQuota = SubscriptionState(
        tier: SubscriptionTierHelper.essential,
        monthlyLimit: 800,
        dailyLimit: 120,
        dailyMessagesUsed: 118,
      );
      await pumpApp(
        tester,
        collectionApp(controller: controller, subscription: lowQuota),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(controller.lockQuotaCalls, 1);
      expect(controller.lastLockMessage, _drawUsedUpTopTier);
      expect(controller.drawCalls, 0);
      expect(find.byType(AlertDialog), findsNothing);
    });

    testWidgets('翻牌中（isDrawing）點擊 → 防連點不重入', (tester) async {
      final controller = _DrawSpyController(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await pumpApp(tester, collectionApp(controller: controller));

      await tester.tap(find.byKey(drawButton));
      await tester.pump();

      expect(controller.drawCalls, 0);
    });

    testWidgets('AI turn 落盤中 → 翻牌鈕停用且不呼叫 draw', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed().copyWith(isPersistingTurn: true),
      );
      await pumpApp(
        tester,
        collectionApp(controller: controller, subscription: _paidSubscription),
      );

      final button = tester.widget<GestureDetector>(find.byKey(drawButton));
      expect(button.onTap, isNull);
      await tester.tap(find.byKey(drawButton), warnIfMissed: false);
      await tester.pump();

      expect(controller.drawCalls, 0);
    });

    testWidgets('repeat 鐵則：locked 脈動、revealed 後停（pumpAndSettle 不 hang）',
        (tester) async {
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(tester, collectionApp(controller: controller));
      // locked：脈動 repeat 中，逐幀推進不 settle。
      await tester.pump(const Duration(milliseconds: 700));

      controller.debugSetState(_revealedSeed());
      await tester.pump();
      // revealed 後 repeat 必停：settle 收斂＝鐵則成立（會 hang 即 fail）。
      await tester.pumpAndSettle();

      expect(find.byKey(drawButton), findsOneWidget);
    });

    testWidgets('進場即發唯讀額度補水（額度列 v2）', (tester) async {
      final controller = _DrawSpyController(_revealedSeed());
      await pumpApp(tester, collectionApp(controller: controller));
      await tester.pump(); // post-frame callback 落地

      expect(controller.quotaStatusRefreshCalls, 1);
    });

    // Onboarding 第 1 步（決策 C，Eric 2026-10-27）：沒對象的免費新用戶一進練習室
    // 就拿到那一次首抽，按翻牌抽得到人；伺服器一人一列、重呼冪等。
    group('進場發首抽', () {
      testWidgets('免費＋圖鑑 0 張：發一次首抽，發完重新補水額度列', (tester) async {
        final grants = _GrantRecorder();
        final controller = _DrawSpyController(_lockedSeed());
        await pumpApp(
          tester,
          collectionApp(controller: controller, api: grants.api()),
        );
        await tester.pump();
        await tester.pump();

        expect(grants.grantCalls, 1);
        // 進場一次＋發完首抽一次。
        expect(controller.quotaStatusRefreshCalls, 2);
      });

      testWidgets('付費帳號：不發首抽', (tester) async {
        final grants = _GrantRecorder();
        final controller = _DrawSpyController(_lockedSeed());
        await pumpApp(
          tester,
          collectionApp(
            controller: controller,
            subscription: _paidSubscription,
            api: grants.api(),
          ),
        );
        await tester.pump();
        await tester.pump();

        expect(grants.grantCalls, 0);
        expect(controller.quotaStatusRefreshCalls, 1);
      });

      // #186 第 7 件預審 P3-1：圖鑑讀完了，讀完的卻是上一個帳號（A）的那一份，現在帳號（B）的還沒讀到。
      // B 的那一份還不知道，不能當成 0：先不發；B 的讀到、確定一張都沒有才發。
      testWidgets('讀完的是上一個帳號的圖鑑：先不發，現在帳號的圖鑑讀到才發', (tester) async {
        final grants = _GrantRecorder();
        final collection = _TaggedEmptyCollection('user-a'); // 留著的是 A 的
        await pumpApp(
          tester,
          collectionApp(
            controller: _DrawSpyController(_lockedSeed()),
            api: grants.api(),
            collectionNotifier: collection,
            owners: Stream.value('user-b'), // 現在登入的是 B
          ),
        );
        await tester.pump();
        await tester.pump();
        expect(grants.grantCalls, 0, reason: 'A 的一張都沒有，不代表 B 的也是');

        collection.retag('user-b'); // B 的那一份讀到了
        await tester.pump();
        await tester.pump();
        await tester.pump();
        expect(grants.grantCalls, 1);
      });

      // PR #123 Codex 主審 P2：方案還在讀時的 Free 不算數（換機的付費帳號）。
      group('方案還在讀', () {
        const loading = SubscriptionState(isLoading: true);

        Future<(_GrantRecorder, _SwitchableSubscriptionNotifier)> pumpLoading(
          WidgetTester tester,
        ) async {
          final grants = _GrantRecorder();
          final subscription = _SwitchableSubscriptionNotifier(loading);
          await pumpApp(
            tester,
            collectionApp(
              controller: _DrawSpyController(_lockedSeed()),
              subscriptionNotifier: subscription,
              api: grants.api(),
            ),
          );
          await tester.pump();
          await tester.pump();
          return (grants, subscription);
        }

        testWidgets('讀完確定是 Free：才發首抽', (tester) async {
          final (grants, subscription) = await pumpLoading(tester);
          expect(grants.grantCalls, 0, reason: '還在讀就不發');

          subscription.switchTo(const SubscriptionState());
          await tester.pump();
          await tester.pump();

          expect(grants.grantCalls, 1);
        });

        testWidgets('讀完其實是付費：不發首抽', (tester) async {
          final (grants, subscription) = await pumpLoading(tester);

          subscription.switchTo(_paidSubscription);
          await tester.pump();
          await tester.pump();

          expect(grants.grantCalls, 0);
        });

        testWidgets('讀完但有錯誤（方案沒確認）：不發首抽', (tester) async {
          final (grants, subscription) = await pumpLoading(tester);

          subscription.switchTo(const SubscriptionState(error: 'network'));
          await tester.pump();
          await tester.pump();

          expect(grants.grantCalls, 0);
        });

        testWidgets('一直讀不完：等超過上限就不發', (tester) async {
          final (grants, _) = await pumpLoading(tester);

          await tester.pump(
            kFirstDrawPlanWait + const Duration(seconds: 1),
          );

          expect(grants.grantCalls, 0);
        });
      });

      testWidgets('免費但圖鑑已經有角色：不發首抽', (tester) async {
        final grants = _GrantRecorder();
        final controller = _DrawSpyController(_lockedSeed());
        await pumpApp(
          tester,
          collectionApp(
            controller: controller,
            unlocked: {'practice_girl_001'},
            api: grants.api(),
          ),
        );
        await tester.pump();
        await tester.pump();

        expect(grants.grantCalls, 0);
        expect(controller.quotaStatusRefreshCalls, 1);
      });

      testWidgets('圖鑑還在讀：讀取中的 0 張不算數，先不發', (tester) async {
        final grants = _GrantRecorder();
        final controller = _DrawSpyController(_lockedSeed());
        await pumpApp(
          tester,
          collectionApp(
            controller: controller,
            collectionNotifier: _PendingCollection(),
            api: grants.api(),
          ),
        );
        await tester.pump();
        await tester.pump();

        expect(grants.grantCalls, 0);
      });

      testWidgets('發首抽失敗：圖鑑照常、不跳錯誤；按翻牌照舊 402 → 付費頁', (tester) async {
        final grants = _GrantRecorder(fail: true);
        final controller = _DrawSpyController(_lockedSeed());
        await pumpApp(
          tester,
          collectionRouterApp(controller: controller, api: grants.api()),
        );
        await tester.pump();
        await tester.pump();

        expect(grants.grantCalls, 1);
        expect(controller.quotaStatusRefreshCalls, 1, reason: '沒發成就不重新補水');
        expect(find.byType(SnackBar), findsNothing);
        expect(find.byKey(drawButton), findsOneWidget);

        // 按翻牌照舊直接翻、由 server 裁決；server 回 402 → 付費頁（後備路徑不變）。
        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        expect(controller.drawCalls, 1);
        controller.debugSetState(
          _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
        );
        await tester.pump();
        controller.debugSetState(
          _lockedSeed(upgradeRequired: true, errorMessage: '升級後每天可以翻更多陪練女孩。'),
        );
        // locked 脈動 repeat 中不能 settle；逐幀推進到路由轉場完。
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));

        expect(find.byKey(const ValueKey('paywall-stub')), findsOneWidget);
        expect(find.text('entry:practiceDraw'), findsOneWidget);
      });

      // Codex 主審第 1 輪 P2：首抽在背景發，發放比第一次翻牌慢時，人會被 402 鎖在付費頁。
      Finder spinnerOnDrawButton() => find.descendant(
            of: find.byKey(drawButton),
            matching: find.byType(CircularProgressIndicator),
          );

      Future<void> serverReplies402(
        WidgetTester tester,
        _GrantRaceController controller,
      ) async {
        controller.debugSetState(
          _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
        );
        await tester.pump();
        controller.debugSetState(
          _lockedSeed(upgradeRequired: true, errorMessage: '升級後每天可以翻更多陪練女孩。'),
        );
        // locked 脈動 repeat 中不能 settle；逐幀推進到路由轉場完（含失敗觸覺第二下）。
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
      }

      testWidgets('延遲發放、402 先回：首抽發下來後再按翻牌，抽得到、不會再進付費頁', (tester) async {
        final grants = _DelayedGrantApi();
        final controller = _GrantRaceController(_lockedSeed(), grants.api());
        await pumpApp(
          tester,
          collectionRouterApp(controller: controller, api: grants.api()),
        );
        await tester.pump();
        expect(grants.grantCalls, 1, reason: '發放卡在半路');

        // 402 先回（例如等發放逾時後送出的那一次）：鎖住、開付費頁。
        await serverReplies402(tester, controller);
        expect(find.text('entry:practiceDraw'), findsOneWidget);
        expect(controller.currentState.drawUpgradeRequired, isTrue);

        // 首抽這時才發下來：補水看到還有 1 次，解除 402 的鎖。
        grants.grant.complete();
        await tester.pump();
        await tester.pump();
        expect(controller.currentState.drawUpgradeRequired, isFalse);
        expect(controller.currentState.errorMessage, isNull);

        // 關掉付費頁：額度列寫著首抽還在，按翻牌照常翻、不再進付費頁。
        GoRouter.of(tester.element(find.byKey(const ValueKey('paywall-stub'))))
            .pop();
        // 退場轉場走完前 Navigator 會擋住點擊：推過一秒再按。
        await tester.pump();
        await tester.pump(const Duration(seconds: 1));
        await tester.pump();
        expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
        expect(find.text('免費首抽 剩 1 次'), findsOneWidget);

        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        expect(controller.drawCalls, 1);
        expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
      });

      testWidgets('發放還在路上就按翻牌：翻牌鈕先轉圈等，發放完才翻、不會撞 402', (tester) async {
        final grants = _DelayedGrantApi();
        final controller = _GrantRaceController(_lockedSeed(), grants.api());
        await pumpApp(
          tester,
          collectionRouterApp(controller: controller, api: grants.api()),
        );
        await tester.pump();

        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        expect(controller.drawCalls, 0, reason: '首抽還沒發下來，先不送');
        expect(spinnerOnDrawButton(), findsOneWidget);

        await tester.tap(find.byKey(drawButton), warnIfMissed: false);
        await tester.pump();
        expect(controller.drawCalls, 0, reason: '轉圈時不能再按');

        grants.grant.complete();
        await tester.pump();
        await tester.pump();
        expect(controller.drawCalls, 1);
        expect(spinnerOnDrawButton(), findsNothing);
        expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
        expect(find.text('免費首抽 剩 1 次'), findsOneWidget);
      });

      testWidgets('發放失敗：發放中按的翻牌照常送出，server 回 402 → 付費頁', (tester) async {
        final grants = _DelayedGrantApi()..grantFails = true;
        final controller = _GrantRaceController(_lockedSeed(), grants.api());
        await pumpApp(
          tester,
          collectionRouterApp(controller: controller, api: grants.api()),
        );
        await tester.pump();

        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        expect(controller.drawCalls, 0);

        grants.grant.complete();
        await tester.pump();
        await tester.pump();
        expect(controller.drawCalls, 1, reason: '發放失敗也照常送出，由 server 裁決');

        // server 沒有首抽 → 402 → 付費頁（後備路徑不變），鎖也不會被解除。
        await serverReplies402(tester, controller);
        expect(find.text('entry:practiceDraw'), findsOneWidget);
        expect(controller.currentState.drawUpgradeRequired, isTrue);
      });

      testWidgets('發放卡住超過等候上限：不再等，照常送出、由 server 裁決', (tester) async {
        final grants = _DelayedGrantApi();
        final controller = _GrantRaceController(_lockedSeed(), grants.api());
        await pumpApp(
          tester,
          collectionApp(controller: controller, api: grants.api()),
        );
        await tester.pump();

        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        expect(controller.drawCalls, 0);

        await tester.pump(kFirstDrawGrantWait);
        await tester.pump();
        expect(controller.drawCalls, 1);
        expect(spinnerOnDrawButton(), findsNothing);

        // 收尾：讓卡住的發放結束，不留懸著的請求。
        grants.grant.complete();
        await tester.pump();
      });
    });

    // 2026-10-30 dogfood：免費翻完、在付費頁買了 Essential，回到圖鑑馬上按翻牌，又被換方案
    // 前的「剩 0 次、不能加抽」送回付費頁（大標「今天的翻牌用完了」）。
    group('買完方案、額度補水還在路上', () {
      Finder spinnerOnDrawButton() => find.descendant(
            of: find.byKey(drawButton),
            matching: find.byType(CircularProgressIndicator),
          );

      testWidgets('免費翻完、買了 Essential：補水還沒回來就按翻牌 → 先轉圈等，回來還有次數就直接翻、不再進付費頁',
          (tester) async {
        final statusApi = _StatusApi(); // 換方案前：免費首抽 1 次、用掉了
        final subscription =
            _SwitchableSubscriptionNotifier(const SubscriptionState());
        final controller = _GrantRaceController(
          _revealedSeed(freeAllowance: 1, freeRemaining: 0, extraCost: 0),
          statusApi.api(),
        );
        await pumpApp(
          tester,
          collectionRouterApp(
            controller: controller,
            subscriptionNotifier: subscription,
            api: statusApi.api(),
          ),
        );
        await tester.pump();

        // 買之前：免費翻完再按 → 付費頁（正確）。
        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        expect(find.text('entry:practiceDraw'), findsOneWidget);

        // 在付費頁買了 Essential：方案換了，provider 會重抓這一窗的額度（接線測在
        // practice_chat_controller_test；這裡的 controller 是替身，由測試代為觸發）。
        // 補水卡在半路，伺服器這一窗已經是 Essential 的 2 次、用掉 1 次。
        final purchaseGate = Completer<void>();
        statusApi
          ..freeAllowance = 2
          ..extraCost = 20
          ..gates[statusApi.statusCalls] = purchaseGate;
        subscription.switchTo(_essentialSubscription);
        unawaited(controller.refreshDrawQuotaForNewTier());
        GoRouter.of(tester.element(find.byKey(const ValueKey('paywall-stub'))))
            .pop();
        // 退場轉場走完前 Navigator 會擋住點擊：推過一秒再按。
        await tester.pump();
        await tester.pump(const Duration(seconds: 1));
        await tester.pump();
        expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);

        // 補水還沒回來就按翻牌：先轉圈等，不拿換方案前的「剩 0 次」送回付費頁。
        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        expect(controller.drawCalls, 0, reason: '補水還沒回來，先不判斷');
        expect(spinnerOnDrawButton(), findsOneWidget);
        expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);

        await tester.tap(find.byKey(drawButton), warnIfMissed: false);
        await tester.pump();
        expect(controller.drawCalls, 0, reason: '轉圈時不能再按');

        purchaseGate.complete();
        await tester.pump();
        await tester.pump();
        expect(controller.drawQuotaUnconfirmed, isFalse);
        expect(controller.currentState.drawFreeRemaining, 1);
        expect(controller.drawCalls, 1);
        expect(spinnerOnDrawButton(), findsNothing);
        expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
      });

      testWidgets('補水卡住超過等候上限：不再等，用手上的數字照舊判斷（不會多送一次翻牌）', (tester) async {
        final entryGate = Completer<void>();
        final statusApi = _StatusApi()..gates[0] = entryGate;
        final controller = _GrantRaceController(
          _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 0),
          statusApi.api(),
        );
        await pumpApp(
          tester,
          collectionRouterApp(
            controller: controller,
            subscription: _essentialSubscription,
            api: statusApi.api(),
          ),
        );
        await tester.pump();
        expect(statusApi.statusCalls, 1, reason: '進頁補水卡在半路');

        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        expect(controller.drawCalls, 0);
        expect(spinnerOnDrawButton(), findsOneWidget);

        await tester.pump(kDrawQuotaRefreshWait);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        // 手上的數字是剩 0 次、不能加抽 → 照舊開付費頁，也沒有送出翻牌。
        expect(controller.drawCalls, 0);
        expect(find.text('entry:practiceDraw'), findsOneWidget);

        // 收尾：讓卡住的補水結束，不留懸著的請求。
        entryGate.complete();
        await tester.pump();
      });

      testWidgets('Starter 翻完停在圖鑑跨過中午：先補抓，新的一窗還有免費翻牌就直接翻、不進付費頁',
          (tester) async {
        // 進頁那發：上一窗翻完了（剩 0 次、不能加抽），而且已經過了重置點。
        final statusApi = _StatusApi()
          ..freeAllowance = 1
          ..freeUsed = 1
          ..extraCost = 0
          ..nextResetAt = '2000-01-01T04:00:00.000Z';
        final controller = _GrantRaceController(
          _revealedSeed(freeAllowance: 1, freeRemaining: 0, extraCost: 0),
          statusApi.api(),
        );
        await pumpApp(
          tester,
          collectionRouterApp(
            controller: controller,
            subscription: _paidSubscription,
            api: statusApi.api(),
          ),
        );
        await tester.pump();
        expect(controller.currentState.drawFreeRemaining, 0);

        // 伺服器這邊已經是新的一窗。
        statusApi
          ..freeUsed = 0
          ..nextResetAt = '2999-01-01T04:00:00.000Z';
        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));

        expect(controller.currentState.drawFreeRemaining, 1);
        expect(controller.drawCalls, 1);
        expect(controller.lastDrawConfirmPaidExtra, false);
        expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
      });

      // Codex 主審第 1 輪 P1（2026-10-30）：拿換方案前的數字翻，降級的人會用錯的次數判斷。
      // 2026-11-03 抽卡額度改版起 Starter 不能加抽、伺服器扣額度一定要使用者同意；降成
      // Starter 之後用完了就是付費頁，一樣要等新方案那發回來才判斷。
      testWidgets('Essential 還剩 1 次，等補水的時候降成 Starter：接著等新方案那發，用完又不能加抽就進付費頁、不送出',
          (tester) async {
        final entryGate = Completer<void>();
        final downgradeGate = Completer<void>();
        final statusApi = _StatusApi()
          ..freeAllowance = 2
          ..freeUsed = 1
          ..extraCost = 20
          ..gates[0] = entryGate
          ..gates[1] = downgradeGate;
        final subscription =
            _SwitchableSubscriptionNotifier(_essentialSubscription);
        final controller = _GrantRaceController(
          _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20),
          statusApi.api(),
        );
        await pumpApp(
          tester,
          collectionRouterApp(
            controller: controller,
            subscriptionNotifier: subscription,
            api: statusApi.api(),
          ),
        );
        await tester.pump();

        // 進頁那發補水還在路上就按翻牌：先等。
        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        expect(spinnerOnDrawButton(), findsOneWidget);

        // 等的時候降成 Starter（1 次、這一窗已經翻了 1 次、不能加抽）：provider 重抓（測試
        // 代為觸發），進頁那發被作廢。
        statusApi
          ..freeAllowance = 1
          ..freeUsed = 1
          ..extraCost = 0;
        subscription.switchTo(_paidSubscription);
        unawaited(controller.refreshDrawQuotaForNewTier());
        entryGate.complete();
        await tester.pump();
        await tester.pump();
        expect(controller.drawCalls, 0, reason: '進頁那發作廢了，接著等新方案那發');
        expect(spinnerOnDrawButton(), findsOneWidget);
        expect(find.byType(AlertDialog), findsNothing);

        downgradeGate.complete();
        await tester.pump();
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        expect(controller.currentState.drawFreeRemaining, 0);
        expect(controller.currentState.drawExtraCost, 0);
        expect(controller.drawCalls, 0, reason: '用完又不能加抽：不送出');
        expect(find.byType(AlertDialog), findsNothing);
        expect(find.text('entry:practiceDraw'), findsOneWidget);
      });

      testWidgets('降成 Starter 之後補水一直沒回來：不拿舊的「剩 1 次」翻，提示稍後再按，不送出也不開付費頁',
          (tester) async {
        final downgradeGate = Completer<void>();
        // 進頁那發馬上回：Essential 這一窗剩 1 次。
        final statusApi = _StatusApi()
          ..freeAllowance = 2
          ..freeUsed = 1
          ..extraCost = 20;
        final subscription =
            _SwitchableSubscriptionNotifier(_essentialSubscription);
        final controller = _GrantRaceController(
          _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20),
          statusApi.api(),
        );
        await pumpApp(
          tester,
          collectionRouterApp(
            controller: controller,
            subscriptionNotifier: subscription,
            api: statusApi.api(),
          ),
        );
        await tester.pump();
        expect(controller.currentState.drawFreeRemaining, 1);

        statusApi.gates[statusApi.statusCalls] = downgradeGate;
        subscription.switchTo(_paidSubscription);
        unawaited(controller.refreshDrawQuotaForNewTier());

        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        expect(spinnerOnDrawButton(), findsOneWidget);

        await tester.pump(kDrawQuotaRefreshWait);
        await tester.pump();
        expect(controller.drawCalls, 0);
        expect(find.text(kDrawQuotaUnconfirmedMessage), findsOneWidget);
        expect(find.byType(AlertDialog), findsNothing);
        expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
        expect(statusApi.statusCalls, 2, reason: '那發還在路上，不重複送');

        // 收尾：讓卡住的補水結束，不留懸著的請求。
        downgradeGate.complete();
        await tester.pump();
      });

      testWidgets('換方案後補水失敗：按翻牌會再補抓一次，還是失敗就提示稍後再按，不翻', (tester) async {
        final statusApi = _StatusApi()
          ..freeAllowance = 2
          ..freeUsed = 1
          ..extraCost = 20;
        final subscription =
            _SwitchableSubscriptionNotifier(_essentialSubscription);
        final controller = _GrantRaceController(
          _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20),
          statusApi.api(),
        );
        await pumpApp(
          tester,
          collectionRouterApp(
            controller: controller,
            subscriptionNotifier: subscription,
            api: statusApi.api(),
          ),
        );
        await tester.pump();

        statusApi.failFrom = statusApi.statusCalls; // 換方案之後的補水都失敗
        subscription.switchTo(_paidSubscription);
        unawaited(controller.refreshDrawQuotaForNewTier());
        await tester.pump();
        await tester.pump();
        expect(controller.drawQuotaUnconfirmed, isTrue);
        final callsBefore = statusApi.statusCalls;

        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        await tester.pump();
        expect(statusApi.statusCalls, callsBefore + 1, reason: '按翻牌時補抓一次');
        expect(controller.drawCalls, 0);
        expect(find.text(kDrawQuotaUnconfirmedMessage), findsOneWidget);
        expect(find.byType(AlertDialog), findsNothing);
        expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
      });

      // Codex 主審第 2 輪 P1（2026-10-30）：圖鑑集滿、還剩免費次數 → 確認窗只問「可能抽到
      // 重複角色」；開著的時候方案換了，按「仍要翻牌」不能變成沒講清楚就扣額度。抽卡額度
      // 改版第二刀起圖鑑集滿不開放付費加抽（D5），換成 Essential、這一窗免費已用完（例如
      // 這一窗稍早是 Essential、翻過 2 次，降級後又升回來）也不會扣：等補水回來就只提示
      // 用完；補水已經回來就照舊送出、不帶同意，伺服器回用完。
      final allUnlocked = practiceGirlProfiles.map((p) => p.profileId).toSet();
      const chargeLine = '今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。';

      testWidgets(
          '集滿的確認窗開著時升成 Essential、補水還沒回來：按「仍要翻牌」先等，回來這一窗免費已用完就只提示用完、不問扣額度',
          (tester) async {
        final upgradeGate = Completer<void>();
        // 進頁那發馬上回：Starter 這一窗剩 1 次、不能加抽。
        final statusApi = _StatusApi()
          ..freeAllowance = 1
          ..freeUsed = 0
          ..extraCost = 0;
        final subscription = _SwitchableSubscriptionNotifier(_paidSubscription);
        final controller = _GrantRaceController(
          _revealedSeed(freeAllowance: 1, freeRemaining: 1, extraCost: 0),
          statusApi.api(),
        );
        await pumpApp(
          tester,
          collectionApp(
            controller: controller,
            unlocked: allUnlocked,
            subscriptionNotifier: subscription,
            api: statusApi.api(),
          ),
        );
        await tester.pump();

        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        expect(find.text('角色已集滿'), findsOneWidget);
        expect(find.textContaining(chargeLine), findsNothing,
            reason: '還有免費次數：只問重複');

        // 確認窗開著時升成 Essential（2 次、這一窗已經翻了 2 次），補水卡在半路。
        statusApi
          ..freeAllowance = 2
          ..freeUsed = 2
          ..extraCost = 20
          ..gates[statusApi.statusCalls] = upgradeGate;
        subscription.switchTo(_essentialSubscription);
        unawaited(controller.refreshDrawQuotaForNewTier());

        await tester.tap(find.byKey(confirmKey));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 300));
        expect(controller.drawCalls, 0, reason: '方案還沒確認：不送出');
        expect(spinnerOnDrawButton(), findsOneWidget);

        upgradeGate.complete();
        await tester.pump();
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 300));
        expect(controller.drawCalls, 0, reason: '集滿不開放加抽：不送');
        expect(find.byType(AlertDialog), findsNothing);
        expect(find.textContaining(chargeLine), findsNothing);
        expect(find.text(_drawUsedUpTopTier), findsOneWidget);
      });

      testWidgets('集滿的確認窗開著時升成 Essential、補水已經回來剩 0 次：按「仍要翻牌」不送注定被擋的請求，只提示用完',
          (tester) async {
        final statusApi = _StatusApi()
          ..freeAllowance = 1
          ..freeUsed = 0
          ..extraCost = 0;
        final subscription = _SwitchableSubscriptionNotifier(_paidSubscription);
        final controller = _GrantRaceController(
          _revealedSeed(freeAllowance: 1, freeRemaining: 1, extraCost: 0),
          statusApi.api(),
        );
        await pumpApp(
          tester,
          collectionApp(
            controller: controller,
            unlocked: allUnlocked,
            subscriptionNotifier: subscription,
            api: statusApi.api(),
          ),
        );
        await tester.pump();

        await tester.tap(find.byKey(drawButton));
        await tester.pump();
        expect(find.text('角色已集滿'), findsOneWidget);
        expect(find.textContaining(chargeLine), findsNothing);

        // 確認窗開著時升成 Essential，補水馬上回來：這一窗剩 0 次、能加抽。
        statusApi
          ..freeAllowance = 2
          ..freeUsed = 2
          ..extraCost = 20;
        subscription.switchTo(_essentialSubscription);
        unawaited(controller.refreshDrawQuotaForNewTier());
        await tester.pump();
        expect(controller.drawQuotaUnconfirmed, isFalse);
        expect(controller.currentState.drawFreeRemaining, 0);

        await tester.tap(find.byKey(confirmKey));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 300));
        expect(controller.drawCalls, 0, reason: '集滿又沒免費次數：不送');
        expect(find.textContaining(chargeLine), findsNothing);
        expect(find.text(_drawUsedUpTopTier), findsOneWidget);
      });
    });

    testWidgets('額度列（付費）：有已知額度＋未過重置點 → 顯示「今日免費翻牌 剩 x / y」', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 1)
            .copyWith(drawNextResetAt: '2999-01-01T04:00:00.000Z'),
      );
      await pumpApp(
        tester,
        collectionApp(controller: controller, subscription: _paidSubscription),
      );

      expect(find.text('今日免費翻牌 剩 1 / 2'), findsOneWidget);
    });

    testWidgets('額度列（免費）：只有那一次首抽 → 「免費首抽 剩 1 次」，不寫今日', (tester) async {
      final controller = _DrawSpyController(
        _lockedSeed().copyWith(
          drawFreeAllowance: 1,
          drawFreeRemaining: 1,
          drawNextResetAt: '2999-01-01T04:00:00.000Z',
        ),
      );
      await pumpApp(tester, collectionApp(controller: controller));

      expect(find.text('免費首抽 剩 1 次'), findsOneWidget);
      expect(find.textContaining('今日免費翻牌'), findsNothing);
    });

    // 抽卡額度改版 §4.3：付費方案今天的免費翻牌用完時額度列換字。重置點照伺服器給（下一次
    // 台北中午），「今天／明天」照現在時間算，邊界在 quota_copy_test。
    String nextResetIso() => _nextTaipeiNoon(DateTime.now()).toIso8601String();
    String resetDay(String iso) =>
        practiceDrawResetDayLabel(DateTime.parse(iso), DateTime.now());

    testWidgets('額度列（Starter 用完）：「今天的翻牌用完了・下一位…中午 12:00」，再按 → 付費頁、不送出',
        (tester) async {
      final reset = nextResetIso();
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 1, freeRemaining: 0, extraCost: 0)
            .copyWith(drawNextResetAt: reset),
      );
      await pumpApp(
        tester,
        collectionRouterApp(
          controller: controller,
          subscription: _paidSubscription,
        ),
      );

      expect(
        find.text('今天的翻牌用完了・下一位${resetDay(reset)}中午 12:00'),
        findsOneWidget,
      );
      expect(find.textContaining('今日免費翻牌'), findsNothing);

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text('entry:practiceDraw'), findsOneWidget);
      expect(controller.drawCalls, 0);
    });

    testWidgets(
        '額度列（Essential 免費用完、還能加抽）：「今日免費翻牌 剩 0 / 2・還能用 20 則多翻 1 位」，再按 → 20 則確認窗',
        (tester) async {
      final reset = nextResetIso();
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20)
            .copyWith(drawNextResetAt: reset),
      );
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      expect(
        find.text('今日免費翻牌 剩 0 / 2・還能用 20 則多翻 1 位'),
        findsOneWidget,
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pumpAndSettle();
      expect(find.text('要用 20 則多翻一位嗎？'), findsOneWidget);
      expect(
        find.textContaining('今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。'),
        findsOneWidget,
      );
      expect(controller.drawCalls, 0);
    });

    // 用完時的句子比較長：大字級 1.3 放不下一行就換行，不能撐破。非恆真：額度列那句不包
    // Flexible 時這兩支會 overflow。寬度用 500：測試字型每個字都是正方形，320 寬時上面
    // 「已收集 0 / 100」那一列本來就會先撐破，量不到額度列。
    for (final paid in [
      (
        name: 'Starter',
        allowance: 1,
        extraCost: 0,
        subscription: _paidSubscription,
      ),
      (
        name: 'Essential',
        allowance: 2,
        extraCost: 20,
        subscription: _essentialSubscription,
      ),
    ]) {
      testWidgets('額度列用完的長句（${paid.name}）：大字級 1.3 放不下就換行、不撐破', (tester) async {
        await tester.binding.setSurfaceSize(const Size(500, 1600));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        final controller = _DrawSpyController(
          _revealedSeed(
            freeAllowance: paid.allowance,
            freeRemaining: 0,
            extraCost: paid.extraCost,
          ).copyWith(drawNextResetAt: nextResetIso()),
        );
        await tester.pumpWidget(
          ProviderScope(
            overrides: _collectionOverrides(
              controller: controller,
              subscription: paid.subscription,
            ),
            child: MaterialApp(
              builder: (context, child) => MediaQuery(
                data: MediaQuery.of(context)
                    .copyWith(textScaler: const TextScaler.linear(1.3)),
                child: child!,
              ),
              home: const PracticeCollectionScreen(),
            ),
          ),
        );
        await tester.pump();

        expect(
          find.byKey(const ValueKey('collection-free-quota-line')),
          findsOneWidget,
        );
        expect(tester.takeException(), isNull, reason: paid.name);
      });
    }

    // 第二刀預審 P2-1：從進行中的練習還原（加抽價不知道）、補水沒回來，伺服器回了「用完」，
    // 再按一次不能被送進付費頁。
    testWidgets('加抽價不知道、伺服器剛回用完：再按只提示伺服器那句，不開付費頁、不送', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0).copyWith(
          drawExtraRemaining: 0,
          drawQuotaExceeded: true,
          errorMessage: '今天的翻牌用完了，每天中午 12 點恢復。',
          drawNextResetAt: '2999-01-01T04:00:00.000Z',
        ),
      );
      await pumpApp(
        tester,
        collectionRouterApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
      expect(controller.drawCalls, 0);
      expect(controller.lockQuotaCalls, 1);
      expect(find.text('今天的翻牌用完了，每天中午 12 點恢復。'), findsOneWidget);
    });

    testWidgets('加抽價不知道、免費已知用完：不在本機擋（不開付費頁），送出不帶同意、交給伺服器', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0)
            .copyWith(drawNextResetAt: '2999-01-01T04:00:00.000Z'),
      );
      await pumpApp(
        tester,
        collectionRouterApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
      expect(find.byType(AlertDialog), findsNothing);
      expect(controller.drawCalls, 1);
      expect(controller.lastDrawConfirmPaidExtra, false);
    });

    testWidgets('Essential 今天的加抽也用完：換一位只提示每天中午 12 點恢復，不開付費頁、不送（D10）',
        (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20)
            .copyWith(drawExtraRemaining: 0),
      );
      await pumpApp(
        tester,
        collectionRouterApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
      expect(find.byType(AlertDialog), findsNothing);
      expect(controller.drawCalls, 0);
      expect(controller.lockQuotaCalls, 1);
      expect(controller.lastLockMessage, _drawUsedUpTopTier);
      expect(find.text(_drawUsedUpTopTier), findsOneWidget);
    });

    testWidgets('Essential 圖鑑集滿、免費用完：不出扣額度確認窗，只提示用完（D5）', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20),
      );
      final allUnlocked = practiceGirlProfiles.map((p) => p.profileId).toSet();
      await pumpApp(
        tester,
        collectionRouterApp(
          controller: controller,
          subscription: _essentialSubscription,
          unlocked: allUnlocked,
        ),
      );

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.byType(AlertDialog), findsNothing);
      expect(find.byKey(const ValueKey('paywall-stub')), findsNothing);
      expect(controller.drawCalls, 0);
      expect(find.text(_drawUsedUpTopTier), findsOneWidget);
    });

    testWidgets('額度列（Essential 今天的加抽也用完）：「今天的翻牌用完了・下一位…中午 12:00」',
        (tester) async {
      final reset = nextResetIso();
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20)
            .copyWith(drawNextResetAt: reset, drawExtraRemaining: 0),
      );
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      expect(
        find.text('今天的翻牌用完了・下一位${resetDay(reset)}中午 12:00'),
        findsOneWidget,
      );
      expect(find.textContaining('還能用'), findsNothing);
    });

    testWidgets('額度列寧缺勿誤：過了重置點或 allowance 0 都不顯示', (tester) async {
      const lineKey = ValueKey('collection-free-quota-line');

      // 過了 nextResetAt：窗已翻轉、數字失真 → 不顯示。
      final expired = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 1)
            .copyWith(drawNextResetAt: '2020-01-01T04:00:00.000Z'),
      );
      await pumpApp(tester, collectionApp(controller: expired));
      expect(find.byKey(lineKey), findsNothing);

      // allowance 0（Free 無每日額度）：沒有可顯示的配額。
      final zero = _DrawSpyController(
        _revealedSeed(freeAllowance: 0, freeRemaining: 0)
            .copyWith(drawNextResetAt: '2999-01-01T04:00:00.000Z'),
      );
      await pumpApp(tester, collectionApp(controller: zero));
      expect(find.byKey(lineKey), findsNothing);
    });

    // 2026-08-13 夥伴稿：卡片不再有稀有度常駐光（SR 繞框光段整組拆除），
    // 稀有度只由左上角 badge 與星等表示，對應測試一併退役。

    testWidgets('draw 事後 402 → 直接導 paywall＋觸發訂閱重同步（不出升級 snackbar）',
        (tester) async {
      var refreshCalls = 0;
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionRouterApp(
          controller: controller,
          onSubscriptionRefresh: () => refreshCalls++,
        ),
      );

      // 模擬 drawNewPracticeGirl 在途 → 402 收場（controller 內部行為不真跑）。
      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      controller.debugSetState(
        _lockedSeed(upgradeRequired: true, errorMessage: '升級後每天可以翻更多陪練女孩。'),
      );
      // locked 脈動 repeat 中不能 settle；逐幀推進到路由轉場完。
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      // 產品拍板：Free 額度用完絕不出加抽/升級 snackbar，一律直接進 paywall。
      expect(find.byKey(const ValueKey('paywall-stub')), findsOneWidget);
      expect(find.text('entry:practiceDraw'), findsOneWidget);
      expect(find.byType(SnackBar), findsNothing);
      // 402 常來自 stale 訂閱快照（付費過期降 free）→ 順帶重同步一次。
      expect(refreshCalls, 1);
    });

    testWidgets('draw 事後 409 先確認 → 跳扣額度確認窗（不出錯誤、不當成抽到），確認才帶同意重送',
        (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20),
      );
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      // 模擬換一位在途 → 伺服器說這一次會扣額度、要先確認（controller 內部行為不真跑）。
      controller.debugSetState(
        _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20)
            .copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));
      controller.debugSetState(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20)
            .copyWith(
          drawConfirmRequired: true,
          drawNextResetAt: '2999-01-01T04:00:00.000Z',
        ),
      );
      await tester.pump();
      // 走完儀式的失敗淡出（揭曉的話這時卡背或卡面還在）。
      await tester.pump(const Duration(seconds: 2));

      expect(find.byType(AlertDialog), findsOneWidget);
      expect(find.text('要用 20 則多翻一位嗎？'), findsOneWidget);
      expect(find.byType(SnackBar), findsNothing);
      // 伺服器沒換人：儀式不能把原本那位當成新抽到的揭曉。
      expect(
        find.byKey(const ValueKey('practice-draw-ceremony-back')),
        findsNothing,
      );
      expect(
        find.byKey(const ValueKey('practice-draw-ceremony-front')),
        findsNothing,
      );
      expect(controller.drawCalls, 0);

      await tester.tap(find.byKey(confirmKey));
      await tester.pump();
      expect(controller.drawCalls, 1);
      expect(controller.lastDrawConfirmPaidExtra, true);
      await tester.pump(const Duration(milliseconds: 400));
    });

    // 抽卡額度改版主審第 2 輪 P2：手機時間比伺服器快時，409 回的重置點會被當成已過期；
    // 不能因此跳過確認、自動再送（伺服器又回 409，一直重送）。
    testWidgets('draw 事後 409、回應的重置點早於手機時間：照樣跳扣額度確認窗，不自動再送', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20),
      );
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );

      controller.debugSetState(
        _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20)
            .copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));
      controller.debugSetState(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20)
            .copyWith(
          drawConfirmRequired: true,
          drawNextResetAt: '2000-01-01T04:00:00.000Z',
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(seconds: 2));

      expect(controller.drawCalls, 0, reason: '沒問就不能再送');
      expect(find.byType(AlertDialog), findsOneWidget);
      expect(find.text('要用 20 則多翻一位嗎？'), findsOneWidget);
      expect(
        find.textContaining('今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。'),
        findsOneWidget,
      );

      await tester.tap(find.byKey(confirmKey));
      await tester.pump();
      expect(controller.drawCalls, 1);
      expect(controller.lastDrawConfirmPaidExtra, true);
      await tester.pump(const Duration(milliseconds: 400));
    });

    testWidgets('draw 事後 409、訊息額度不夠付這一次：上鎖提示，不跳確認窗、不送', (tester) async {
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20),
      );
      // 今日只剩 2 則，不夠付 20 則。
      const lowQuota = SubscriptionState(
        tier: SubscriptionTierHelper.essential,
        monthlyLimit: 800,
        dailyLimit: 120,
        dailyMessagesUsed: 118,
      );
      await pumpApp(
        tester,
        collectionApp(controller: controller, subscription: lowQuota),
      );

      controller.debugSetState(
        _revealedSeed(freeAllowance: 2, freeRemaining: 1, extraCost: 20)
            .copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      controller.debugSetState(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20)
            .copyWith(
          drawConfirmRequired: true,
          drawNextResetAt: '2999-01-01T04:00:00.000Z',
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.byType(AlertDialog), findsNothing);
      expect(controller.drawCalls, 0);
      expect(controller.lockQuotaCalls, 1);
      expect(controller.lastLockMessage, _drawUsedUpTopTier);
      await tester.pump(const Duration(seconds: 2));
    });

    testWidgets('draw 事後 429 → snackbar 顯示 errorMessage', (tester) async {
      final controller = _DrawSpyController(_revealedSeed());
      await pumpApp(tester, collectionApp(controller: controller));

      controller.debugSetState(
        _revealedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      controller.debugSetState(
        _revealedSeed(quotaExceeded: true).copyWith(errorMessage: '今日翻牌額度用完了'),
      );
      await tester.pump();

      expect(find.text('今日翻牌額度用完了'), findsOneWidget);

      // 失敗觸覺是兩下（90ms 間隔），把第二下的 timer 走完避免殘留。
      await tester.pump(const Duration(milliseconds: 120));
    });
  });

  group('翻牌儀式掛圖鑑＋收卡飛進那一格（V3）', () {
    const backKey = ValueKey('practice-draw-ceremony-back');
    const frontKey = ValueKey('practice-draw-ceremony-front');
    const continueKey = ValueKey('practice-draw-ceremony-continue');
    const orbKey = ValueKey('practice-draw-ceremony-archive-orb');

    Future<void> pumpApp(WidgetTester tester, Widget app) async {
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(app);
      await tester.pump();
    }

    PracticeChatState revealedWith(PracticeGirlProfile girl) =>
        _revealedSeed().copyWith(girl: girl, personaId: girl.personaId);

    /// 抽牌 → 卡背入場走完 → server 回來（揭曉起點：onRevealTarget 捲動起跑）。
    /// [unlockInto]：抽中當下同一輪就寫進圖鑑集合。production 的 +1 要等草稿存完才到、
    /// 可能晚一兩幀；晚到的情況見「解鎖晚到」那一條。
    Future<void> drawAndReveal(
      WidgetTester tester,
      _DrawSpyController controller,
      PracticeGirlProfile girl, {
      _SeededCollection? unlockInto,
    }) async {
      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));
      controller.debugSetState(revealedWith(girl));
      unlockInto?.add(girl.profileId);
      await tester.pump();
    }

    // 高亮 wrapper 邊框的實際 alpha（發光強度 proxy；落位前＝0、落位後>0）。
    double highlightBorderAlpha(WidgetTester tester, String profileId) {
      final container = tester.widget<Container>(
        find.byKey(ValueKey('collection-highlight-$profileId')),
      );
      final decoration = container.foregroundDecoration as BoxDecoration?;
      final border = decoration?.border as Border?;
      return border?.top.color.a ?? 0;
    }

    test('發光時間軸：前 8% 快速亮起接住光球、停到 40%、之後淡出，收尾歸 0', () {
      expect(collectionHighlightIntensityAt(0), 0);
      expect(collectionHighlightIntensityAt(0.04), closeTo(0.5, 1e-9));
      expect(collectionHighlightIntensityAt(0.08), 1);
      expect(collectionHighlightIntensityAt(0.4), 1);
      expect(collectionHighlightIntensityAt(0.7), inExclusiveRange(0, 1));
      expect(collectionHighlightIntensityAt(1), 0); // 收尾歸 0，不殘留
    });

    testWidgets('儀式掛在整頁最上層（Scaffold 之外）：揭曉時連 AppBar 一起蓋住', (tester) async {
      await pumpApp(tester, collectionApp());

      final ceremony = find.byType(PracticeDrawCeremony);
      expect(ceremony, findsOneWidget);
      expect(
        find.ancestor(of: ceremony, matching: find.byType(Scaffold)),
        findsNothing,
      );
    });

    testWidgets('idle 休眠、drawing 浮卡背、揭曉後停住，點擊收卡後收掉', (tester) async {
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(tester, collectionApp(controller: controller));

      // idle：全透明無卡。
      expect(find.byKey(backKey), findsNothing);
      expect(find.byKey(frontKey), findsNothing);

      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 160)); // 入場推進

      expect(find.byKey(backKey), findsOneWidget);
      expect(find.byKey(frontKey), findsNothing);

      // 抽牌成功 → 有限揭曉時間軸走完停住（含停掉翻牌鈕脈動）：pumpAndSettle 收斂。
      controller.debugSetState(_revealedSeed());
      await tester.pumpAndSettle();
      expect(find.byKey(frontKey), findsOneWidget);

      await tester.tap(find.byKey(continueKey));
      await tester.pumpAndSettle();
      expect(find.byKey(backKey), findsNothing);
      expect(find.byKey(frontKey), findsNothing);
    });

    testWidgets('主路徑：揭曉開始就捲到那一格；停住時不亮，光球落進那一格才亮，走完移除', (tester) async {
      final mia = practiceGirlProfiles
          .firstWhere((p) => p.profileId == 'practice_girl_004');
      final notifier = _SeededCollection({'practice_girl_001'});
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(controller: controller, collectionNotifier: notifier),
      );

      await drawAndReveal(tester, controller, mia, unlockInto: notifier);

      const highlightKey = ValueKey('collection-highlight-practice_girl_004');
      expect(find.byKey(highlightKey), findsOneWidget);
      expect(highlightBorderAlpha(tester, mia.profileId), 0);

      await tester.pumpAndSettle(); // 揭曉走完停住：圖鑑那一格還不亮
      expect(find.byKey(frontKey), findsOneWidget);
      expect(highlightBorderAlpha(tester, mia.profileId), 0);

      await tester.tap(find.byKey(continueKey));
      await tester.pump(); // 收卡起飛
      // 光球飛向剛抽到的那一格（儀式滿版在原點：本地座標＝global）。
      final orb = tester.widget<CustomPaint>(find.byKey(orbKey));
      expect(debugArchiveOrbTarget(orb.painter!),
          tester.getRect(find.byKey(highlightKey)));

      await tester.pump(const Duration(milliseconds: 300)); // 落位前
      expect(highlightBorderAlpha(tester, mia.profileId), 0);
      await tester.pump(const Duration(milliseconds: 200)); // 過 0.45 s：落位、起跑
      await tester.pump(const Duration(milliseconds: 50)); // 發光第一幀
      expect(highlightBorderAlpha(tester, mia.profileId), greaterThan(0));

      // 單次 forward 收尾：settle 收斂、高亮移除不殘留。
      await tester.pumpAndSettle();
      expect(find.byKey(highlightKey), findsNothing);
      expect(find.byKey(frontKey), findsNothing);
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('reduce-motion：沒有儀式畫面，抽中當下捲到那一格、捲動到位就亮', (tester) async {
      final mia = practiceGirlProfiles
          .firstWhere((p) => p.profileId == 'practice_girl_004');
      final notifier = _SeededCollection(const {});
      final controller = _DrawSpyController(_lockedSeed());
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        ProviderScope(
          overrides: _collectionOverrides(
            controller: controller,
            collectionNotifier: notifier,
          ),
          child: MaterialApp(
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(context).copyWith(disableAnimations: true),
              child: child!,
            ),
            home: const PracticeCollectionScreen(),
          ),
        ),
      );
      await tester.pump();

      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      controller.debugSetState(revealedWith(mia));
      notifier.add(mia.profileId);
      await tester.pump(); // 抽中當下：掛上高亮、post-frame 捲動起跑
      expect(find.byKey(frontKey), findsNothing); // 沒有揭曉畫面
      await tester.pump(const Duration(milliseconds: 100)); // 捲動 ticker 定基準
      await tester.pump(const Duration(milliseconds: 400)); // 捲動走完 → 補亮
      await tester.pump(const Duration(milliseconds: 100)); // 發光段推進

      expect(highlightBorderAlpha(tester, mia.profileId), greaterThan(0));

      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('collection-highlight-practice_girl_004')),
        findsNothing,
      );
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('儀式蓋住整頁時，讀屏碰不到底下的翻牌鈕與返回鍵；收掉後恢復', (tester) async {
      final handle = tester.ensureSemantics();
      final mia = practiceGirlProfiles
          .firstWhere((p) => p.profileId == 'practice_girl_004');
      final notifier = _SeededCollection({'practice_girl_001'});
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          collectionNotifier: notifier,
          subscription: _paidSubscription,
        ),
      );
      // 付費、今天還有免費換人：底下的翻牌鈕一被觸發就會直接再抽一次（不跳確認）。
      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));
      controller.debugSetState(revealedWith(mia).copyWith(
        drawFreeAllowance: 3,
        drawFreeRemaining: 2,
        drawExtraCost: 20,
      ));
      notifier.add(mia.profileId);
      await tester.pumpAndSettle(); // 揭曉走完、停住
      expect(find.byKey(frontKey), findsOneWidget);

      bool reachable(Finder finder) {
        final node = tester.getSemantics(finder);
        return node.attached &&
            node.getSemanticsData().hasAction(SemanticsAction.tap);
      }

      final drawButton = find.byKey(const ValueKey('collection-draw-button'));
      final backButton = find.descendant(
        of: find.byType(AppBar),
        matching: find.byType(IconButton),
      );
      expect(reachable(drawButton), isFalse, reason: '停住時不能再抽一次');
      expect(reachable(backButton), isFalse, reason: '返回鍵在儀式底下');
      expect(find.bySemanticsLabel(RegExp('已抽到')), findsOneWidget);
      expect(controller.drawCalls, 0);

      await tester.tap(find.byKey(continueKey));
      await tester.pumpAndSettle(); // 收卡完成、儀式收掉
      expect(reachable(drawButton), isTrue);
      expect(reachable(backButton), isTrue);
      handle.dispose();
    });

    testWidgets('集滿後抽到重複角色：一樣捲到原本那一格，收卡後發光', (tester) async {
      final alice = practiceGirlProfiles.first;
      final notifier = _SeededCollection({alice.profileId});
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(controller: controller, collectionNotifier: notifier),
      );

      await drawAndReveal(tester, controller, alice); // 集合不變（重複）
      final highlightKey = ValueKey('collection-highlight-${alice.profileId}');
      expect(find.byKey(highlightKey), findsOneWidget);

      await tester.pumpAndSettle();
      await tester.tap(find.byKey(continueKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500)); // 落位、起跑
      await tester.pump(const Duration(milliseconds: 50)); // 發光第一幀
      expect(highlightBorderAlpha(tester, alice.profileId), greaterThan(0));

      await tester.pumpAndSettle();
      expect(find.byKey(highlightKey), findsNothing);
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('重新整理圖鑑（集合變大）不會觸發捲動或高亮', (tester) async {
      final notifier = _SeededCollection({'practice_girl_001'});
      await pumpApp(tester, collectionApp(collectionNotifier: notifier));

      notifier.add('practice_girl_004');
      await tester.pumpAndSettle();

      expect(
        find.byKey(const ValueKey('collection-highlight-practice_girl_004')),
        findsNothing,
      );
      expect(
        find.byKey(const ValueKey('collection-card-practice_girl_004')),
        findsOneWidget,
      );
    });

    testWidgets('filter 開著時抽到被濾掉的遠端卡 → 收 filter、捲動到那一格進視野', (tester) async {
      final notifier = _SeededCollection(const {});
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(controller: controller, collectionNotifier: notifier),
      );

      // 開一個會把這張卡濾掉的稀有度 filter。
      final last = practiceGirlProfiles.last;
      final otherRarity =
          PracticeGirlRarity.values.firstWhere((r) => r != last.rarity);
      await tester.tap(find.byKey(
          ValueKey('collection-filter-${otherRarity.label.toLowerCase()}')));
      await tester.pump();
      final cardFinder =
          find.byKey(ValueKey('collection-card-${last.profileId}'));
      expect(cardFinder, findsNothing);

      await drawAndReveal(tester, controller, last, unlockInto: notifier);
      await tester.pumpAndSettle(); // 收 filter＋捲動走完，儀式停住

      // builder 惰性 grid：catalog 尾端的卡沒捲近絕不 build → 找得到＝已定位。
      expect(cardFinder, findsOneWidget);
      final rect = tester.getRect(cardFinder);
      expect(rect.bottom, greaterThan(0));
      expect(rect.top, lessThan(1600));

      await tester.tap(find.byKey(continueKey));
      await tester.pumpAndSettle(); // 收卡＋發光走完
      expect(
        find.byKey(ValueKey('collection-highlight-${last.profileId}')),
        findsNothing,
      );
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('抽牌中其他狀態更新（仍是 drawing）不會讓儀式淡出，結果回來照常揭曉', (tester) async {
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(tester, collectionApp(controller: controller));
      final drawing =
          _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing);

      controller.debugSetState(drawing);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600)); // 入場走完
      // 練習室還在跑的提示剛好回來：狀態變了，但仍在抽牌中。
      controller.debugSetState(drawing.copyWith(hintUsedCount: 1));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600)); // 淡出要 0.5 s
      expect(find.byKey(backKey), findsOneWidget, reason: '卡背不該被當成失敗淡掉');

      controller.debugSetState(_revealedSeed());
      await tester.pumpAndSettle();
      expect(find.byKey(frontKey), findsOneWidget); // 照常揭曉、停住

      await tester.tap(find.byKey(continueKey));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('抽牌中離開圖鑑又回來：結果回來時照樣揭曉（接著走完卡背入場）', (tester) async {
      final controller = _DrawSpyController(_lockedSeed());
      final showPage = ValueNotifier(true);
      addTearDown(showPage.dispose);
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        ProviderScope(
          overrides: _collectionOverrides(controller: controller),
          child: MaterialApp(
            home: ValueListenableBuilder<bool>(
              valueListenable: showPage,
              builder: (context, show, _) => show
                  ? const PracticeCollectionScreen()
                  // 離開圖鑑時上一頁（練習室）仍在聽 controller，它不會被 dispose。
                  : Consumer(
                      builder: (context, ref, _) {
                        ref.watch(practiceChatControllerProvider);
                        return const SizedBox.expand();
                      },
                    ),
            ),
          ),
        ),
      );
      await tester.pump();

      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      showPage.value = false; // 抽牌中離開圖鑑：儀式卸載
      await tester.pump();
      showPage.value = true; // server 回來前又回到圖鑑：新的儀式還是 hidden
      await tester.pump();
      expect(find.byKey(backKey), findsNothing);

      controller.debugSetState(_revealedSeed());
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.byKey(backKey), findsOneWidget); // 接著走卡背入場
      await tester.pumpAndSettle();
      expect(find.byKey(frontKey), findsOneWidget); // 揭曉、停住
      // 新的圖鑑頁沒有抽牌前的紀錄：不掛 NEW、也不寫「已收藏」（寧可少掛、不錯掛）。
      expect(
        find.byKey(const ValueKey('practice-draw-ceremony-new-tag')),
        findsNothing,
      );
      expect(find.textContaining('已收藏'), findsNothing);

      await tester.tap(find.byKey(continueKey));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('解鎖晚一兩幀才到：那一格仍先排進已解鎖那段，收卡光球飛向它', (tester) async {
      // 用 view 定尺寸（430 寬的大螢幕 iPhone）：捲動估算讀 MediaQuery，要和實際版面一致。
      tester.view.physicalSize = const Size(1290, 2796);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      // 已解鎖 12 張；目標在鎖卡段的第 28 張。還沒解鎖時排第 40 格（第 20 列），
      // 解鎖後排第 12 格（第 6 列）：估算若用舊排序，會捲到離它十幾列外的地方。
      final target = practiceGirlProfiles[40];
      final notifier = _SeededCollection({
        for (final g in practiceGirlProfiles.take(12)) g.profileId,
      });
      final controller = _DrawSpyController(_lockedSeed());
      await tester.pumpWidget(
        collectionApp(controller: controller, collectionNotifier: notifier),
      );
      await tester.pump();

      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600)); // 入場走完
      controller.debugSetState(revealedWith(target)); // R0：捲動起跑，還沒解鎖
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 16)); // 過了一幀
      notifier.add(target.profileId); // 圖鑑 +1 晚到
      await tester.pumpAndSettle(); // 揭曉走完停住

      await tester.tap(find.byKey(continueKey));
      await tester.pump(); // 收卡起飛
      final orb = tester.widget<CustomPaint>(find.byKey(orbKey));
      final highlight =
          find.byKey(ValueKey('collection-highlight-${target.profileId}'));
      expect(debugArchiveOrbTarget(orb.painter!), isNotNull,
          reason: '那一格要在畫面內，光球才不會原地收掉');
      expect(debugArchiveOrbTarget(orb.painter!), tester.getRect(highlight));

      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('reduce-motion＋圖鑑 +1 晚一幀才到：一樣捲到那一格，捲動到位才亮', (tester) async {
      final last = practiceGirlProfiles.last;
      final notifier =
          _SeededCollection({practiceGirlProfiles.first.profileId});
      final controller = _DrawSpyController(_lockedSeed());
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        ProviderScope(
          overrides: _collectionOverrides(
            controller: controller,
            collectionNotifier: notifier,
          ),
          child: MaterialApp(
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(context).copyWith(disableAnimations: true),
              child: child!,
            ),
            home: const PracticeCollectionScreen(),
          ),
        ),
      );
      await tester.pump();

      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      controller.debugSetState(revealedWith(last));
      await tester.pump(); // 抽中當下：掛上高亮、捲動起跑（這張卡先排進已解鎖那段）
      notifier.add(last.profileId); // 圖鑑 +1 晚到（草稿存完才解鎖）
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      await tester.pump(const Duration(milliseconds: 400)); // 捲動走完 → 補亮
      await tester.pump(const Duration(milliseconds: 100));

      final highlightKey = ValueKey('collection-highlight-${last.profileId}');
      expect(find.byKey(highlightKey), findsOneWidget, reason: '那一格要在畫面內');
      expect(highlightBorderAlpha(tester, last.profileId), greaterThan(0));

      await tester.pumpAndSettle();
      expect(find.byKey(highlightKey), findsNothing);
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('reduce-motion 抽中：沒有儀式，咻聲的暖尾巴跟著收掉', (tester) async {
      final sfx = _SfxRecorder();
      final controller = _DrawSpyController(_lockedSeed());
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            ..._collectionOverrides(controller: controller),
            practiceDrawSfxProvider.overrideWithValue(sfx),
          ],
          child: MaterialApp(
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(context).copyWith(disableAnimations: true),
              child: child!,
            ),
            home: const PracticeCollectionScreen(),
          ),
        ),
      );
      await tester.pump();

      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      expect(sfx.calls, contains(#playWhoosh));
      expect(sfx.calls, isNot(contains(#stopWhoosh)));

      controller.debugSetState(_revealedSeed());
      await tester.pump();
      expect(find.byKey(frontKey), findsNothing); // 沒有儀式畫面
      expect(sfx.calls, contains(#stopWhoosh));

      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 250));
    });

    // ── V3.1 第四刀：NEW、已收藏、「已收集」數字落位才 +1（規格 §5.14、§7）──
    const newTagKey = ValueKey('practice-draw-ceremony-new-tag');
    const countKey = ValueKey('collection-completion-count');

    String countText(WidgetTester tester) =>
        tester.widget<Text>(find.byKey(countKey)).data!;

    double countScale(WidgetTester tester) => tester
        .widget<Transform>(
          find
              .ancestor(
                  of: find.byKey(countKey), matching: find.byType(Transform))
              .first,
        )
        .transform
        .entry(0, 0);

    testWidgets('V3.1 新角色：停住時掛 NEW；儀式期間數字先不動，光球落位才 +1 並跳一下', (tester) async {
      final mia = practiceGirlProfiles
          .firstWhere((p) => p.profileId == 'practice_girl_004');
      final notifier = _SeededCollection({'practice_girl_001'});
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(controller: controller, collectionNotifier: notifier),
      );
      expect(countText(tester), '1');

      await drawAndReveal(tester, controller, mia, unlockInto: notifier);
      await tester.pumpAndSettle(); // 揭曉走完停住（圖鑑的 +1 早就到了）
      expect(find.byKey(newTagKey), findsOneWidget);
      expect(find.textContaining('已收藏'), findsNothing);
      expect(countText(tester), '1', reason: '儀式期間先顯示抽之前的數字');

      await tester.tap(find.byKey(continueKey));
      await tester.pump(); // 收卡起飛
      await tester.pump(const Duration(milliseconds: 400)); // 落位前
      expect(countText(tester), '1');
      await tester.pump(const Duration(milliseconds: 100)); // 過 0.45 s：落位
      await tester.pump(const Duration(milliseconds: 150)); // 跳到一半
      expect(countText(tester), '2');
      expect(countScale(tester), greaterThan(1.1));

      await tester.pumpAndSettle(); // 單次跳動收尾，回到原尺寸
      expect(countScale(tester), 1);
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('V3.1 重複角色：不掛 NEW、資訊欄寫「已收藏」；落位時數字不變也不跳', (tester) async {
      final alice = practiceGirlProfiles.first;
      final notifier = _SeededCollection({alice.profileId});
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(controller: controller, collectionNotifier: notifier),
      );

      await drawAndReveal(tester, controller, alice); // 集合不變（重複）
      await tester.pumpAndSettle();
      expect(find.byKey(newTagKey), findsNothing);
      expect(find.textContaining(RegExp(r' · 已收藏$')), findsOneWidget);

      await tester.tap(find.byKey(continueKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500)); // 落位
      await tester.pump(const Duration(milliseconds: 150));
      expect(countText(tester), '1');
      expect(countScale(tester), 1);

      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('V3.1 解鎖晚到落位之後：落位時數字不動，解鎖到的那一刻才 +1 並跳一下（只跳一次）', (tester) async {
      final mia = practiceGirlProfiles
          .firstWhere((p) => p.profileId == 'practice_girl_004');
      final notifier = _SeededCollection({'practice_girl_001'});
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(controller: controller, collectionNotifier: notifier),
      );

      await drawAndReveal(tester, controller, mia); // 存草稿比儀式慢：解鎖還沒到
      await tester.pumpAndSettle(); // 停住
      expect(find.byKey(newTagKey), findsOneWidget);

      await tester.tap(find.byKey(continueKey));
      await tester.pump(); // 收卡起飛
      await tester.pump(const Duration(milliseconds: 500)); // 落位
      await tester.pump(const Duration(milliseconds: 150));
      expect(countText(tester), '1', reason: '解鎖還沒到：照實際數字');
      expect(countScale(tester), 1, reason: '數字沒變就不跳');
      await tester.pumpAndSettle(); // 儀式收完

      notifier.add(mia.profileId); // 解鎖這時才到
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 150)); // 跳到一半
      expect(countText(tester), '2');
      expect(countScale(tester), greaterThan(1.1));
      await tester.pumpAndSettle();
      expect(countScale(tester), 1);

      // 只跳這一次：之後別的角色解鎖，數字照樣更新、不再跳。
      notifier.add('practice_girl_002');
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 150));
      expect(countText(tester), '3');
      expect(countScale(tester), 1);
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('V3.1 重複角色停住時別的角色解鎖：落位時數字照實際更新，但不跳', (tester) async {
      final alice = practiceGirlProfiles.first;
      final notifier = _SeededCollection({alice.profileId});
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(controller: controller, collectionNotifier: notifier),
      );

      await drawAndReveal(tester, controller, alice); // 重複角色
      await tester.pumpAndSettle(); // 停住
      notifier.add('practice_girl_004'); // 別的角色剛好解鎖（例如別台裝置抽到）
      await tester.pump();
      expect(countText(tester), '1', reason: '儀式期間先顯示抽之前的數字');

      await tester.tap(find.byKey(continueKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500)); // 落位
      await tester.pump(const Duration(milliseconds: 150));
      expect(countText(tester), '2');
      expect(countScale(tester), 1, reason: '這次抽到的是重複角色，不跳');

      await tester.pumpAndSettle();
      expect(countScale(tester), 1);
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('V3.1 圖鑑還沒載到就抽：不掛 NEW、也不寫「已收藏」（寧可少掛、不錯掛）', (tester) async {
      final mia = practiceGirlProfiles
          .firstWhere((p) => p.profileId == 'practice_girl_004');
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(
          controller: controller,
          collectionNotifier: _PendingCollection(),
        ),
      );

      await drawAndReveal(tester, controller, mia);
      await tester.pumpAndSettle(); // 停住
      expect(find.byKey(frontKey), findsOneWidget);
      expect(find.byKey(newTagKey), findsNothing);
      expect(find.textContaining('已收藏'), findsNothing);

      await tester.tap(find.byKey(continueKey));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('V3.1 抽牌沒成功：標題不再卡在抽之前的數字', (tester) async {
      final mia = practiceGirlProfiles
          .firstWhere((p) => p.profileId == 'practice_girl_004');
      final notifier = _SeededCollection({'practice_girl_001'});
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        collectionApp(controller: controller, collectionNotifier: notifier),
      );

      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      controller.debugSetState(_lockedSeed()); // 沒抽成（回到 locked）
      // locked 時翻牌鈕一直在脈動（pumpAndSettle 收不了）：推過儀式淡出就好。
      await tester.pump(const Duration(milliseconds: 600));
      // 之後圖鑑有別的更新（例如重新整理）：標題照實際數字，不卡在抽之前。
      notifier.add(mia.profileId);
      await tester.pump();
      expect(countText(tester), '2');
      await tester.pump(const Duration(milliseconds: 250));
    });

    testWidgets('V3.1 reduce-motion：沒有儀式，數字抽中就更新、不跳', (tester) async {
      final mia = practiceGirlProfiles
          .firstWhere((p) => p.profileId == 'practice_girl_004');
      final notifier = _SeededCollection({'practice_girl_001'});
      final controller = _DrawSpyController(_lockedSeed());
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        ProviderScope(
          overrides: _collectionOverrides(
            controller: controller,
            collectionNotifier: notifier,
          ),
          child: MaterialApp(
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(context).copyWith(disableAnimations: true),
              child: child!,
            ),
            home: const PracticeCollectionScreen(),
          ),
        ),
      );
      await tester.pump();

      controller.debugSetState(
        _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
      );
      await tester.pump();
      controller.debugSetState(revealedWith(mia));
      notifier.add(mia.profileId);
      await tester.pump();
      expect(countText(tester), '2');
      expect(countScale(tester), 1);

      await tester.pumpAndSettle();
      expect(countScale(tester), 1);
      await tester.pump(const Duration(milliseconds: 250));
    });
  });

  // #143 主審 P2：圖鑑讀取加了 15 秒 timeout 之後的兩條路。用真的圖鑑 notifier，才走得到
  // timeout（覆寫 build() 的替身走不到）。
  group('圖鑑讀取逾時之後', () {
    const drawButton = ValueKey('collection-draw-button');
    const errorKey = ValueKey('collection-load-state-error');

    Widget app({
      required _CollectionTimeoutApi api,
      required PracticeChatController controller,
      required Stream<String?> owners,
    }) {
      return ProviderScope(
        overrides: [
          ..._collectionOverrides(
            controller: controller,
            api: api.api(),
            collectionNotifier: PracticeCollectionNotifier(),
          ),
          practiceCollectionOwnerProvider.overrideWith((ref) => owners),
        ],
        child: const MaterialApp(home: PracticeCollectionScreen()),
      );
    }

    Future<void> pumpApp(WidgetTester tester, Widget widget) async {
      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(widget);
      await tester.pump();
    }

    Finder retryButton() => find.descendant(
          of: find.byKey(errorKey),
          matching: find.text('重試'),
        );

    // #143 主審第 2 輪：翻牌照伺服器的樣子收場（沒有首抽就 402 → 付費頁）、額度補水走真的，
    // 「沒有付費頁」才有意義。
    const paywall = ValueKey('paywall-stub');

    Widget routerApp({
      required _CollectionTimeoutApi api,
      required PracticeChatController controller,
      SubscriptionState subscription = const SubscriptionState(),
      SubscriptionNotifier? subscriptionNotifier,
    }) {
      return collectionRouterApp(
        controller: controller,
        api: api.api(),
        subscription: subscription,
        subscriptionNotifier: subscriptionNotifier,
        collectionNotifier: PracticeCollectionNotifier(),
        overrides: [
          practiceCollectionOwnerProvider
              .overrideWith((ref) => Stream<String?>.value('user-a')),
        ],
      );
    }

    _ServerDrawController serverDraws(_CollectionTimeoutApi api) =>
        _ServerDrawController(
          _lockedSeed(),
          api.api(),
          serverGranted: () => api.granted,
        );

    Finder spinnerOnDrawButton() => find.descendant(
          of: find.byKey(drawButton),
          matching: find.byType(CircularProgressIndicator),
        );

    /// 按翻牌，推到付費頁的轉場走完（真的進了付費頁才找得到它）。
    Future<void> pressDraw(WidgetTester tester) async {
      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
    }

    testWidgets('免費新用戶：讀取逾時後沒重試就按翻牌，先不送、請他先重試；重試讀到後補發首抽，再按抽得到、不進付費頁',
        (tester) async {
      final api = _CollectionTimeoutApi([
        () => Completer<PracticeInvokeResponse>().future, // 卡住：15 秒後逾時
        () async => _collectionOf(const {}),
      ]);
      final controller = serverDraws(api);
      await pumpApp(tester, routerApp(api: api, controller: controller));
      await tester.pump();
      expect(api.collectionCalls, 1);
      expect(api.grantCalls, 0, reason: '圖鑑還沒讀到，先不發');

      await tester.pump(
        kPracticeCollectionRequestTimeout + const Duration(seconds: 1),
      );
      expect(find.byKey(errorKey), findsOneWidget);
      expect(api.grantCalls, 0);

      // 沒按重試就按翻牌：首抽的資格還沒確認，送出去伺服器會回 402、進付費頁。
      await pressDraw(tester);
      expect(controller.drawCalls, 0, reason: '圖鑑還沒讀到，先不送');
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsOneWidget);
      expect(find.byKey(paywall), findsNothing);

      await tester.tap(retryButton());
      await tester.pump();
      await tester.pump();
      await tester.pump();
      expect(api.collectionCalls, 2);
      expect(api.grantCalls, 1, reason: '圖鑑讀到了、而且一張都沒有：補發首抽');
      expect(find.byKey(errorKey), findsNothing);
      expect(find.text('免費首抽 剩 1 次'), findsOneWidget,
          reason: '發完重新補水，額度列照伺服器寫「剩 1 次」');

      await pressDraw(tester);
      expect(controller.drawCalls, 1, reason: '首抽發下來了，翻牌照常送出');
      expect(controller.drawsWithoutGrant, 0, reason: '伺服器已經有首抽，不會回 402');
      expect(find.byKey(paywall), findsNothing);
      expect(api.grantCalls, 1, reason: '只補發這一次');
    });

    testWidgets('按了重試、還沒回來就按翻牌：一樣先不送；讀到後首抽晚一點才發，等的時候轉圈不送，發下來才翻、不進付費頁',
        (tester) async {
      final retry = Completer<void>();
      final grantGate = Completer<void>();
      final api = _CollectionTimeoutApi(
        [
          () => Completer<PracticeInvokeResponse>().future,
          () async {
            await retry.future;
            return _collectionOf(const {});
          },
        ],
        grantGate: grantGate,
      );
      final controller = serverDraws(api);
      await pumpApp(tester, routerApp(api: api, controller: controller));
      await tester.pump();
      await tester.pump(
        kPracticeCollectionRequestTimeout + const Duration(seconds: 1),
      );
      expect(find.byKey(errorKey), findsOneWidget);

      await tester.tap(retryButton());
      await tester.pump();
      expect(api.collectionCalls, 2, reason: '重試送出去了、還沒回來');
      expect(find.byKey(errorKey), findsOneWidget);

      await pressDraw(tester);
      expect(controller.drawCalls, 0, reason: '重試還沒回來，首抽的資格還沒確認');
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsOneWidget);
      expect(find.byKey(paywall), findsNothing);

      // 重試讀到了、一張都沒有：開始補發首抽，發放卡在半路（伺服器還是 0 次）。
      retry.complete();
      await tester.pump();
      await tester.pump();
      expect(find.byKey(errorKey), findsNothing);
      expect(api.grantCalls, 1);
      expect(api.granted, isFalse);
      expect(find.text('免費首抽 剩 1 次'), findsNothing);

      await pressDraw(tester);
      expect(controller.drawCalls, 0, reason: '首抽還在發，先等它');
      expect(spinnerOnDrawButton(), findsOneWidget);

      grantGate.complete();
      await tester.pump();
      await tester.pump();
      await tester.pump();
      expect(api.granted, isTrue);
      expect(controller.drawCalls, 1, reason: '發下來、額度補完才送出');
      expect(controller.drawsWithoutGrant, 0, reason: '伺服器已經有首抽，不會回 402');
      expect(spinnerOnDrawButton(), findsNothing);
      expect(find.text('免費首抽 剩 1 次'), findsOneWidget);
      expect(find.byKey(paywall), findsNothing);
    });

    testWidgets('首抽還在等圖鑑時按翻牌：先轉圈等；圖鑑逾時後停在「先讓圖鑑讀到」，重試讀到、補發完再按就抽得到',
        (tester) async {
      final api = _CollectionTimeoutApi([
        () => Completer<PracticeInvokeResponse>().future,
        () async => _collectionOf(const {}),
      ]);
      final controller = serverDraws(api);
      await pumpApp(tester, routerApp(api: api, controller: controller));
      await tester.pump();

      // 第 6 秒按：發首抽的那一次還在等圖鑑（第 15 秒逾時），比翻牌的等候上限（10 秒）早。
      await tester.pump(const Duration(seconds: 6));
      await pressDraw(tester);
      expect(controller.drawCalls, 0);
      expect(spinnerOnDrawButton(), findsOneWidget);

      await tester.pump(const Duration(seconds: 9));
      await tester.pump();
      expect(find.byKey(errorKey), findsOneWidget);
      expect(spinnerOnDrawButton(), findsNothing);
      expect(controller.drawCalls, 0, reason: '圖鑑讀不到、首抽的資格還沒確認：不送');
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsOneWidget);
      expect(find.byKey(paywall), findsNothing);

      // 接著重試讀到、補發首抽：額度列照伺服器寫「剩 1 次」，再按就抽得到。
      await tester.tap(retryButton());
      await tester.pump();
      await tester.pump();
      await tester.pump();
      expect(api.grantCalls, 1);
      expect(find.text('免費首抽 剩 1 次'), findsOneWidget);

      await pressDraw(tester);
      expect(controller.drawCalls, 1);
      expect(controller.drawsWithoutGrant, 0);
      expect(find.byKey(paywall), findsNothing);
    });

    // #143 主審第 3 輪 P2：要不要先擋看的是按下去這一刻的方案與額度，不是裝監聽時的 Free 判定。
    // #186 第 7 件主審第 1 輪起，收藏讀不到時誰都不開新的一翻（不知道收了幾張，判斷不了集滿、算不了機率）；首抽
    // 那一道（看方案）只剩擋「上一次沒拿到結果的重送」（重送不帶同意、不做付費前判斷，由伺服器裁決）。
    testWidgets('Free 進頁、圖鑑讀不到之後升級：方案還在讀、讀到錯誤時連重送都先擋；確定付費就放行重送，新的一翻等圖鑑讀到才翻',
        (tester) async {
      final subscription =
          _SwitchableSubscriptionNotifier(const SubscriptionState());
      final api = _CollectionTimeoutApi([
        () => Completer<PracticeInvokeResponse>().future,
        () async => _collectionOf(const {}),
      ]);
      final controller = _ServerDrawController(
        _lockedSeed(),
        api.api(),
        serverGranted: () => api.granted || api.planAllowance != null,
      );
      await pumpApp(
        tester,
        routerApp(
          api: api,
          controller: controller,
          subscriptionNotifier: subscription,
        ),
      );
      await tester.pump();
      await tester.pump(
        kPracticeCollectionRequestTimeout + const Duration(seconds: 1),
      );
      expect(find.byKey(errorKey), findsOneWidget);
      // 上一次翻牌沒拿到結果、還能用同一個 requestId 重送。
      controller.resumableDraw = true;

      // 買完回來、方案還在讀：還不算確定付費。
      subscription.switchTo(const SubscriptionState(
        tier: SubscriptionTierHelper.essential,
        isLoading: true,
      ));
      await pressDraw(tester);
      expect(controller.drawCalls, 0);
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsOneWidget);

      // 方案讀到錯誤：一樣不算確定。
      subscription.switchTo(const SubscriptionState(
        tier: SubscriptionTierHelper.essential,
        error: 'sync_failed',
      ));
      await pressDraw(tester);
      expect(controller.drawCalls, 0);

      // 確定是 Essential、這一窗的額度補回來了；圖鑑還是讀不到。
      api.planAllowance = 2;
      subscription.switchTo(_essentialSubscription);
      unawaited(controller.refreshDrawQuotaForNewTier());
      await tester.pump();
      await tester.pump();
      expect(controller.currentState.drawFreeRemaining, 2);
      expect(find.byKey(errorKey), findsOneWidget);

      await pressDraw(tester);
      expect(controller.drawCalls, 1, reason: '不需要首抽：重送照送，交給伺服器');
      expect(controller.lastDrawConfirmPaidExtra, isFalse, reason: '重送不帶同意');
      expect(controller.drawsWithoutGrant, 0);
      expect(find.byKey(paywall), findsNothing);

      // 新的一翻：圖鑑讀不到就不知道收了幾張，先不送、請他重試（#186 第 7 件主審第 1 輪）。
      controller.resumableDraw = false;
      await pressDraw(tester);
      expect(controller.drawCalls, 1);
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsOneWidget);

      await tester.tap(retryButton());
      await tester.pump();
      await tester.pump();
      await tester.pump();
      expect(find.byKey(errorKey), findsNothing);
      await pressDraw(tester);
      expect(controller.drawCalls, 2, reason: '圖鑑讀到了，照付費的方案與額度走');
      expect(controller.drawsWithoutGrant, 0);
      expect(find.byKey(paywall), findsNothing);
      expect(api.grantCalls, 0, reason: '付費不發首抽');
    });

    testWidgets(
        '等圖鑑的時候升級、之後圖鑑才逾時（監聽照樣裝上）：首抽那一道照付費放行重送；新的一翻等圖鑑讀到，讀到後這一窗剩 0 次也照付費走、交給伺服器',
        (tester) async {
      final subscription =
          _SwitchableSubscriptionNotifier(const SubscriptionState());
      final api = _CollectionTimeoutApi([
        () => Completer<PracticeInvokeResponse>().future,
        () async => _collectionOf(const {}),
      ]);
      final controller = _ServerDrawController(
        _lockedSeed(),
        api.api(),
        serverGranted: () => api.granted || api.planAllowance != null,
      );
      await pumpApp(
        tester,
        routerApp(
          api: api,
          controller: controller,
          subscriptionNotifier: subscription,
        ),
      );
      await tester.pump();

      // 第 5 秒升級（發首抽的那一次已經確認是 Free、正在等圖鑑）。這一窗的免費翻牌已經
      // 用完：額度列幫不上忙，只有「確定付費」能放行。
      await tester.pump(const Duration(seconds: 5));
      api.planAllowance = 0;
      subscription.switchTo(_essentialSubscription);
      unawaited(controller.refreshDrawQuotaForNewTier());
      await tester.pump();
      await tester.pump();
      expect(controller.currentState.drawFreeRemaining, 0);

      await tester.pump(const Duration(seconds: 11));
      await tester.pump();
      expect(find.byKey(errorKey), findsOneWidget);

      // 上一次翻牌沒拿到結果的重送：首抽那一道看的是現在的方案（確定付費），放行。
      controller.resumableDraw = true;
      await pressDraw(tester);
      expect(controller.drawCalls, 1);
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsNothing);
      expect(find.byKey(paywall), findsNothing);

      // 新的一翻：圖鑑讀到之前不送；讀到之後照付費走。
      controller.resumableDraw = false;
      await pressDraw(tester);
      expect(controller.drawCalls, 1);
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsOneWidget);

      await tester.tap(retryButton());
      await tester.pump();
      await tester.pump();
      await tester.pump();
      expect(find.byKey(errorKey), findsNothing);
      await pressDraw(tester);
      expect(controller.drawCalls, 2);
      expect(controller.drawsWithoutGrant, 0);
      expect(find.byKey(paywall), findsNothing);
    });

    testWidgets('Free 但首抽已經領了還沒用（額度列「剩 1 次」）：圖鑑讀到之前一樣先擋（可用性取捨），重試讀到後再按就抽得到',
        (tester) async {
      final api = _CollectionTimeoutApi([
        () => Completer<PracticeInvokeResponse>().future,
        () async => _collectionOf(const {}),
      ])
        ..granted = true; // 之前就發下來了
      final controller = serverDraws(api);
      await pumpApp(tester, routerApp(api: api, controller: controller));
      await tester.pump();
      await tester.pump(
        kPracticeCollectionRequestTimeout + const Duration(seconds: 1),
      );
      expect(find.byKey(errorKey), findsOneWidget);
      expect(find.text('免費首抽 剩 1 次'), findsOneWidget);

      await pressDraw(tester);
      expect(controller.drawCalls, 0, reason: '只看方案：Free 在圖鑑讀到之前照樣先擋');
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsOneWidget);

      await tester.tap(retryButton());
      await tester.pump();
      await tester.pump();
      await tester.pump();
      expect(find.byKey(errorKey), findsNothing);

      await pressDraw(tester);
      expect(controller.drawCalls, 1);
      expect(controller.drawsWithoutGrant, 0);
      expect(find.byKey(paywall), findsNothing);
    });

    testWidgets('還沒有任何一份收藏、讀不到之後又重新讀取（狀態列照樣有連不上與重試）：提示照樣請他按重試', (tester) async {
      final owners = StreamController<String?>();
      addTearDown(owners.close);
      final reload = Completer<PracticeInvokeResponse>();
      final api = _CollectionTimeoutApi([
        () => Completer<PracticeInvokeResponse>().future,
        () => reload.future,
      ]);
      final controller = serverDraws(api);
      await pumpApp(
        tester,
        collectionRouterApp(
          controller: controller,
          api: api.api(),
          collectionNotifier: PracticeCollectionNotifier(),
          overrides: [
            practiceCollectionOwnerProvider
                .overrideWith((ref) => owners.stream),
          ],
        ),
      );
      owners.add('user-a');
      await tester.pump();
      await tester.pump();
      await tester.pump(
        kPracticeCollectionRequestTimeout + const Duration(seconds: 1),
      );
      expect(find.byKey(errorKey), findsOneWidget);

      // 同一個帳號的登入狀態更新：重新讀取，錯誤跟著帶進讀取中、沒有任何一份收藏。
      owners.add('user-a');
      await tester.pump();
      await tester.pump();
      expect(api.collectionCalls, 2);
      final collection = ProviderScope.containerOf(
        tester.element(find.byType(PracticeCollectionScreen)),
      ).read(practiceCollectionProvider);
      expect(collection.isLoading && collection.hasError, isTrue);
      expect(collection.hasValue, isFalse);
      expect(retryButton(), findsOneWidget);

      await pressDraw(tester);
      expect(controller.drawCalls, 0);
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsOneWidget);
      expect(find.text(kFirstDrawCollectionReloadingMessage), findsNothing);

      // 收尾：讓重新讀取結束。
      reload.complete(_collectionOf(const {}));
      await tester.pump();
      await tester.pump();
    });

    // #143 主審第 3 輪 P3：帶著上次的收藏重新讀取時狀態列不畫，提示不能叫人按不存在的重試。
    testWidgets('常駐的圖鑑已經是「舊值＋錯誤」、進頁後又重新讀取（狀態列不畫）：按翻牌只請他等一下', (tester) async {
      final owners = StreamController<String?>();
      addTearDown(owners.close);
      final reload = Completer<PracticeInvokeResponse>();
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () => Completer<PracticeInvokeResponse>().future, // 重建卡住 → 逾時
        () => reload.future, // 進頁之後又重建：重新讀取中
      ]);
      final controller = serverDraws(api);
      final container = ProviderContainer(
        overrides: [
          ..._collectionOverrides(
            controller: controller,
            api: api.api(),
            collectionNotifier: PracticeCollectionNotifier(),
          ),
          practiceCollectionOwnerProvider.overrideWith((ref) => owners.stream),
        ],
      );
      addTearDown(container.dispose);

      // 進頁之前：常駐的 provider 先讀到一份，之後同一個帳號重建時逾時。
      container.listen(practiceCollectionProvider, (_, __) {});
      owners.add('user-a');
      await tester.pump();
      await tester.pump();
      owners.add('user-a');
      await tester.pump();
      await tester.pump();
      await tester.pump(
        kPracticeCollectionRequestTimeout + const Duration(seconds: 1),
      );
      final before = container.read(practiceCollectionProvider);
      expect(before.hasError && before.hasValue && !before.isLoading, isTrue);

      await tester.binding.setSurfaceSize(const Size(500, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp.router(routerConfig: _collectionTestRouter()),
        ),
      );
      await tester.pump();
      await tester.pump();
      expect(find.byKey(errorKey), findsOneWidget);

      // 同一個帳號的登入狀態更新：帶著上次的收藏重新讀取，狀態列整條不畫。
      owners.add('user-a');
      await tester.pump();
      await tester.pump();
      expect(api.collectionCalls, 3);
      expect(find.byKey(errorKey), findsNothing);
      expect(find.text('重試'), findsNothing);

      await pressDraw(tester);
      expect(controller.drawCalls, 0);
      expect(find.text(kFirstDrawCollectionReloadingMessage), findsOneWidget);
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsNothing);
      expect(find.byKey(paywall), findsNothing);

      // 讀完：監聽收掉；補發的檢查看到已經有角色，不發。
      reload.complete(_collectionOf(const {'practice_girl_001'}));
      await tester.pump();
      await tester.pump();
      expect(find.byKey(errorKey), findsNothing);
      expect(api.grantCalls, 0);
    });

    testWidgets('對照：同一套替身在伺服器沒有首抽時真的會進付費頁（首抽卡住超過等候上限才送出，舊的取捨沒改）',
        (tester) async {
      final grantGate = Completer<void>();
      final api = _CollectionTimeoutApi(
        [() async => _collectionOf(const {})],
        grantGate: grantGate,
      );
      final controller = serverDraws(api);
      await pumpApp(tester, routerApp(api: api, controller: controller));
      await tester.pump();
      expect(api.grantCalls, 1, reason: '圖鑑讀到了、一張都沒有：開始發首抽，卡在半路');

      await pressDraw(tester);
      expect(spinnerOnDrawButton(), findsOneWidget);
      await tester.pump(kFirstDrawGrantWait);
      await tester.pump();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(controller.drawCalls, 1);
      expect(controller.drawsWithoutGrant, 1);
      expect(find.byKey(paywall), findsOneWidget);

      // 收尾：讓卡住的發放結束，不留懸著的請求。
      grantGate.complete();
      await tester.pump();
    });

    // #186 第 7 件主審第 1 輪：以前付費帳號圖鑑逾時照常翻（不需要首抽）；現在不知道收了幾張就不開新的一翻
    // （已集滿的人會跳過「角色已集滿」），請他重試。上一次沒拿到結果的重送不受影響。
    testWidgets('付費帳號：圖鑑逾時之後先不翻、請他重試（不知道收了幾張）；重送照送；重試讀到後照常翻（不需要首抽）',
        (tester) async {
      final api = _CollectionTimeoutApi([
        () => Completer<PracticeInvokeResponse>().future,
        () async => _collectionOf(const {}),
      ]);
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        routerApp(
          api: api,
          controller: controller,
          subscription: _paidSubscription,
        ),
      );
      await tester.pump();
      await tester.pump(
        kPracticeCollectionRequestTimeout + const Duration(seconds: 1),
      );
      expect(find.byKey(errorKey), findsOneWidget);

      await pressDraw(tester);
      expect(controller.drawCalls, 0);
      expect(spinnerOnDrawButton(), findsNothing, reason: '讀不到就不等');
      expect(find.text(kFirstDrawCollectionUnconfirmedMessage), findsOneWidget);

      controller.resumableDraw = true;
      await pressDraw(tester);
      expect(controller.drawCalls, 1, reason: '重送不看收藏，交給伺服器');
      expect(controller.paidConsentCalls, 0);
      controller.resumableDraw = false;

      await tester.tap(retryButton());
      await tester.pump();
      await tester.pump();
      expect(find.byKey(errorKey), findsNothing);
      await pressDraw(tester);
      expect(controller.drawCalls, 2);
      expect(api.grantCalls, 0);
    });

    // #186 第 7 件主審第 1 輪 P1：不是換帳號、剛進頁第一次讀取還沒回來也是同一個洞（拿空的收藏寫機率），一起擋。
    testWidgets(
        '付費帳號剛進頁、收藏第一次讀取還沒回來就按加抽：轉圈等、不開確認窗；等太久就不送、請他稍後再按；讀到後才開，機率照讀到的收藏寫',
        (tester) async {
      final allSr = {
        for (final p in practiceGirlProfiles)
          if (p.rarity == PracticeGirlRarity.sr) p.profileId,
      };
      final first = Completer<PracticeInvokeResponse>();
      final api = _CollectionTimeoutApi([() => first.future]);
      final controller = _DrawSpyController(
        _revealedSeed(freeAllowance: 2, freeRemaining: 0, extraCost: 20),
      );
      await pumpApp(
        tester,
        routerApp(
          api: api,
          controller: controller,
          subscription: _essentialSubscription,
        ),
      );
      await tester.pump();
      expect(api.collectionCalls, 1);

      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      expect(find.byType(AlertDialog), findsNothing);
      expect(spinnerOnDrawButton(), findsOneWidget);
      expect(controller.drawCalls, 0);

      await tester.pump(kDrawCollectionWait);
      await tester.pump();
      expect(spinnerOnDrawButton(), findsNothing);
      expect(find.byType(AlertDialog), findsNothing);
      expect(find.text(kDrawCollectionLoadingMessage), findsOneWidget,
          reason: '還在讀（沒有重試可按）：請他稍後再按');
      expect(controller.drawCalls, 0);

      first.complete(_collectionOf(allSr));
      await tester.pump();
      await tester.pump();
      await tester.tap(find.byKey(drawButton));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(
        find.text('今天 2 次免費翻牌用完了，多翻這一位會扣 20 則額度，每天限 1 次。\n\n'
            '翻牌機率：SR 0%・R 40%・N 60%（$_drawOddsNote）。'),
        findsOneWidget,
      );
      await tester.tap(find.byKey(const ValueKey('collection-draw-confirm')));
      await tester.pump();
      expect(controller.paidConsentCalls, 1);
      expect(controller.lastDrawConfirmPaidExtraCost, 20);
      await tester.pump(const Duration(milliseconds: 400));
    });

    testWidgets('已經有圖鑑、同一個帳號重建時逾時：留著上次的收藏，但講出來、給重試，按了就恢復', (tester) async {
      final owners = StreamController<String?>();
      addTearDown(owners.close);
      final api = _CollectionTimeoutApi([
        () async => _collectionOf(const {'practice_girl_001'}),
        () => Completer<PracticeInvokeResponse>().future, // 重建卡住
        () async =>
            _collectionOf(const {'practice_girl_001', 'practice_girl_004'}),
      ]);
      final controller = _DrawSpyController(_lockedSeed());
      await pumpApp(
        tester,
        app(api: api, controller: controller, owners: owners.stream),
      );
      owners.add('user-a');
      await tester.pump();
      await tester.pump();
      expect(api.collectionCalls, 1);
      expect(find.byKey(errorKey), findsNothing);

      // 同一個帳號的登入狀態更新（例如 token 更新）：圖鑑重建，這一次卡住。
      owners.add('user-a');
      await tester.pump();
      await tester.pump();
      expect(api.collectionCalls, 2);
      expect(find.byKey(errorKey), findsNothing, reason: '帶著舊的一份重新讀取中，不打擾');

      await tester.pump(
        kPracticeCollectionRequestTimeout + const Duration(seconds: 1),
      );
      expect(find.byKey(errorKey), findsOneWidget);
      expect(find.text('連不上，圖鑑沒有更新，先顯示上次的收藏。'), findsOneWidget);

      await tester.tap(retryButton());
      await tester.pump();
      await tester.pump();
      expect(api.collectionCalls, 3);
      expect(find.byKey(errorKey), findsNothing);
      final container = ProviderScope.containerOf(
        tester.element(find.byType(PracticeCollectionScreen)),
      );
      expect(container.read(practiceUnlockedProfileIdsProvider),
          {'practice_girl_001', 'practice_girl_004'});
    });
  });
}

/// 只記下儀式呼叫了哪些音效方法（不綁介面細節：介面增減方法時不用跟著改）。
class _SfxRecorder implements PracticeDrawSfx {
  final List<Symbol> calls = [];

  @override
  void noSuchMethod(Invocation invocation) => calls.add(invocation.memberName);
}
