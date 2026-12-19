// lib/core/constants/app_constants.dart
class AppConstants {
  AppConstants._();

  static const appName = 'VibeSync';
  static const appVersion = '1.0.0';

  // Enthusiasm Levels
  static const coldMax = 30;
  static const warmMax = 60;
  static const hotMax = 80;
  // veryHot: 81–investmentVisibleMax

  // 本次投入度可見滿分（對象卡互動階段閉環拍板）：server finalize 以
  // ceil(raw × 0.9) 校準，raw 100 → 顯示 90。所有圓環、進度條與可見
  // 分母一律以 90 為滿分，不得再出現 /100。
  static const investmentVisibleMax = 90;

  // Golden Rule
  static const goldenRuleMultiplier = 1.8;

  // Subscription Tiers (訊息制)
  // 免費每月 30、每日 15，跟伺服器 _shared/quota.ts 同步。10/18 曾放寬成 50／20，
  // Bruce 在 PR #97 決定改回，Eric 2026-10-19 照他決定。
  static const freeMonthlyLimit = 30;
  static const starterMonthlyLimit = 300;
  static const essentialMonthlyLimit = 800;

  // Daily Limits (每日上限)
  static const freeDailyLimit = 15;
  static const starterDailyLimit = 50;
  static const essentialDailyLimit = 120;

  // Practice Draw Limits (陪練女孩每日翻牌)
  // 鏡像 server 真相源 practice-chat/draw_decision.ts 的
  // PRACTICE_DRAW_FREE_ALLOWANCE（free=0，只剩一次性首抽；抽卡額度改版
  // 2026-11-03 起 Starter 1、Essential 2）。
  // 改 server 額度必同步這裡，paywall 文案吃這組常數。
  static const starterDailyDrawLimit = 1;
  static const essentialDailyDrawLimit = 2;

  // Essential 免費翻牌用完後的扣額度加抽（抽卡額度改版第二刀）：鏡像 server
  // PRACTICE_DRAW_EXTRA_POLICY，只給文案用；實際扣多少、剩幾次以伺服器回應為準。
  static const essentialExtraDrawCost = 20;
  static const essentialDailyExtraDrawLimit = 1;

  // Conversation Limits (對話數量)
  static const freeConversationLimit = 3;
  static const starterConversationLimit = 15;
  static const essentialConversationLimit = 50;

  // Memory Limits (對話記憶輪數)
  static const freeMemoryRounds = 5;
  static const paidMemoryRounds = 15;

  // Message Calculation (訊息計算)
  // ADR #19 r3 起計費常數集中在 MessageCalculator（40字/則、cap 10、
  // 4000 字硬上限），與 server billing.ts 鏡像；舊 200 字/5000 字制已退役。

  // Local Storage
  static const conversationsBox = 'conversations';
  static const partnersBox = 'partners';
  static const settingsBox = 'settings';
  static const usageBox = 'usage';
  static const coachingOutcomeEventsBox = 'coaching_outcome_events';
  static const analysisHistoryEventsBox = 'analysis_history_events';

  /// 「她們的動態」首頁的手機快照自己的盒子：只放快照與待清除標記（Bruce 2026-12-18 選定）。
  static const practiceCircleFeedSnapshotBox = 'practice_circle_feed_snapshot';
}
