// 模型的 token 單價與估價函式（Anthropic；檔尾另有 DeepSeek）——**TypeScript 側的唯一定價來源**。
//
// 為什麼放在 `_shared/` 而不是 `tools/`：Phase 4.5c 把單價收成一份時，唯一的
// 消費端是黑箱評測（`tools/practice-agency-eval/pricing.ts`）。Phase 5 WP2 的
// 成本保險絲要在 Edge Function 內估算當輪花費，而 Supabase 的 function 打包
// 只跟得到 `supabase/functions/` 底下的相對 import（practice-chat 既有的跨檔
// import 全部走 `../_shared/`，沒有一條跨出 `supabase/`）。所以常數搬到這裡，
// `tools/practice-agency-eval/pricing.ts` 改成 re-export——**唯一來源不變，
// 只是搬家**，兩邊相等由 `pricing_test.ts` 的 identity 斷言釘住。
//
// **跨語言同步點（唯一，改動時兩邊都要改）**：
//   - 這個檔的 `HAIKU_4_5_PRICING`
//   - `scripts/practice_agency_telemetry.py` 的 `HAIKU_PRICE`
// 那支 Python 是 production telemetry 的唯讀監看腳本，不 import 這裡的常數
// （Deno ↔ Python 沒有共用來源），只能靠這條註解維持一致。
//
// 單位一律是 **USD／1M token**（跟 Anthropic 官方牌價同一個口徑）。

/** 一個模型的四格 token 單價（USD／1M token）。 */
export interface TokenPricing {
  readonly inputPerMTok: number;
  readonly outputPerMTok: number;
  readonly cacheReadPerMTok: number;
  readonly cacheWritePerMTok: number;
}

/**
 * Anthropic 官方 prompt cache 的標準乘數：讀 0.1×base input、5 分鐘 ephemeral
 * 寫 1.25×base input（Opus 5.5／Sonnet 5.5 的讀是 0.05×，見各自常數）。`supabase/functions/analyze-chat/logger.ts` 的
 * `TOKEN_COSTS` 只有 input／output 兩格，沒有算這兩格。
 */
export const CACHE_READ_MULTIPLIER = 0.1;
export const CACHE_WRITE_MULTIPLIER = 1.25;

const withCacheTiers = (
  inputPerMTok: number,
  outputPerMTok: number,
): TokenPricing => ({
  inputPerMTok,
  outputPerMTok,
  cacheReadPerMTok: inputPerMTok * CACHE_READ_MULTIPLIER,
  cacheWritePerMTok: inputPerMTok * CACHE_WRITE_MULTIPLIER,
});

/**
 * Haiku 4.5（`claude-haiku-4-5-20251001`）：input $1／M、output $5／M，
 * cache read $0.10／M、cache write $1.25／M（Anthropic 官方牌價，也是
 * `scripts/practice_agency_telemetry.py` 的 `HAIKU_PRICE` 用的那一組）。
 *
 * `supabase/functions/analyze-chat/logger.ts` 的
 * `TOKEN_COSTS["claude-haiku-4-5-20251001"]` 已是 $0.001／$0.005 每 1K token，
 * 與這裡一致（Phase 4.5c 記的 $0.80／$4 舊價已修）。
 */
export const HAIKU_4_5_PRICING: TokenPricing = withCacheTiers(1, 5);

/**
 * Sonnet 5（`claude-sonnet-5`）：input $2／M、output $10／M，
 * 抄自 `supabase/functions/analyze-chat/logger.ts` 的
 * `TOKEN_COSTS["claude-sonnet-5"]`（$0.002／$0.010 每 1K token，未 export）。
 * cache 兩格用同一組官方乘數推出來（$0.20／$2.50 每 M），跟 Haiku 同一條規則。
 * **2026-09-05 已對拍 claude.com/pricing：$2／$10 per MTok**（也是 Phase 5 計畫
 * §2 D14 成本表用的那一組），跟 logger.ts 抄來的數字一致。
 */
export const SONNET_5_PRICING: TokenPricing = withCacheTiers(2, 10);

/**
 * Sonnet 5.5（`claude-sonnet-5-5`）：與 Sonnet 5 同價 $2／$10 每 M，
 * cache write $2.50；cache read 是 0.05x＝$0.10（2026-10-12 對拍
 * platform.claude.com 的 pricing 頁；10-02 記的 0.1x＝$0.20 已修）。
 */
export const SONNET_5_5_PRICING: TokenPricing = {
  inputPerMTok: 2,
  outputPerMTok: 10,
  cacheReadPerMTok: 0.1,
  cacheWritePerMTok: 2.5,
};

/**
 * Opus 5.5（`claude-opus-5-5`）：$4／$20 每 M，cache write $5，
 * cache read 0.05x＝$0.20（2026-10-12 對拍官方 pricing 頁）。
 */
export const OPUS_5_5_PRICING: TokenPricing = {
  inputPerMTok: 4,
  outputPerMTok: 20,
  cacheReadPerMTok: 0.2,
  cacheWritePerMTok: 5,
};

/**
 * Haiku 5.5（`claude-haiku-5-5`）依整次 prompt 長度分兩級（input＋快取讀寫
 * 都算）：10 萬 token 以內 $0.10／$0.50、cache write $0.125、read $0.01；
 * 超過整次改用 `HAIKU_5_5_LONG_CONTEXT_PRICING`（2026-10-12 對拍官方 pricing 頁）。
 */
export const HAIKU_5_5_PRICING: TokenPricing = {
  inputPerMTok: 0.1,
  outputPerMTok: 0.5,
  cacheReadPerMTok: 0.01,
  cacheWritePerMTok: 0.125,
};

/** Haiku 5.5 prompt 超過 10 萬 token 的那一級：$0.50／$2.50、write $0.625、read $0.05。 */
export const HAIKU_5_5_LONG_CONTEXT_PRICING: TokenPricing = {
  inputPerMTok: 0.5,
  outputPerMTok: 2.5,
  cacheReadPerMTok: 0.05,
  cacheWritePerMTok: 0.625,
};

/** `callClaude` 的 `onUsage` 回呼形狀（四格 token 數）。 */
export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationInputTokens: number;
}

/** 四格 token 數 × 四格單價 → USD。 */
export function estimateCostUsd(
  usage: TokenUsage,
  pricing: TokenPricing,
): number {
  return (
    (usage.inputTokens * pricing.inputPerMTok +
      usage.outputTokens * pricing.outputPerMTok +
      usage.cacheReadInputTokens * pricing.cacheReadPerMTok +
      usage.cacheCreationInputTokens * pricing.cacheWritePerMTok) / 1_000_000
  );
}

// ── DeepSeek（生活圈 D27 保險絲用）───────────────────────────────────────────
//
// DeepSeek 的計價跟 Anthropic 不同：輸入分「快取命中」與「快取未命中」兩種價、
// 沒有快取寫入費，另外分尖峰與離峰兩種時段。所以另開一個形狀，不硬塞進
// `TokenPricing`。單位一樣是 USD／1M token。練習室既有的 DeepSeek 呼叫（聊天、
// 分類器、她的貼文）目前沒有計價，這組單價只給生活圈的保險絲用
// （`practice-chat/circle_cost.ts`）。

/** DeepSeek 一個時段的三格單價（USD／1M token）。 */
export interface DeepSeekTokenPricing {
  readonly inputCacheMissPerMTok: number;
  readonly inputCacheHitPerMTok: number;
  readonly outputPerMTok: number;
}

/**
 * `deepseek-flash`（V4.1-Flash）的單價，照生活圈規格 11A.1（2026-11）：
 * - 離峰：輸入（快取未命中）$0.15、輸入（快取命中）$0.003、輸出 $0.60（每 1M token）。
 * - 尖峰：全部 ×2。尖峰時段的判斷在 `practice-chat/circle_cost.ts`。
 *
 * 來源：2026-11 多個第三方價格頁數字一致；2026-11-30 Eric 方對過官方價格頁（#134）：
 * 三格單價、尖峰 ×2、尖峰時段（UTC 01–04、06–10，週一到週五）都一致。官方另外寫
 * 中國國定假日整天算離峰，程式不處理，那幾天只會估高。
 * DeepSeek 2026 年調過好幾次價；數字變了，這裡、`practice-chat/circle_cost_test.ts`
 * 照抄的字面常數，以及規格 11A.1／11A.2 要一起改。那支測試也在部署前關卡跑，
 * 所以不讀規格，只能靠這條註解維持一致。
 */
export const DEEPSEEK_FLASH_PRICING: {
  readonly offPeak: DeepSeekTokenPricing;
  readonly peak: DeepSeekTokenPricing;
} = {
  offPeak: {
    inputCacheMissPerMTok: 0.15,
    inputCacheHitPerMTok: 0.003,
    outputPerMTok: 0.6,
  },
  peak: {
    inputCacheMissPerMTok: 0.3,
    inputCacheHitPerMTok: 0.006,
    outputPerMTok: 1.2,
  },
};

/** DeepSeek 回應的三格 token 數（`practice-chat/deepseek.ts` 的 `DeepSeekUsage` 符合這個形狀）。 */
export interface DeepSeekTokenCounts {
  readonly promptCacheHitTokens: number;
  readonly promptCacheMissTokens: number;
  readonly completionTokens: number;
}

/** 三格 token 數 × 一個時段的三格單價 → USD。 */
export function estimateDeepSeekCostUsd(
  usage: DeepSeekTokenCounts,
  pricing: DeepSeekTokenPricing,
): number {
  return (
    (usage.promptCacheMissTokens * pricing.inputCacheMissPerMTok +
      usage.promptCacheHitTokens * pricing.inputCacheHitPerMTok +
      usage.completionTokens * pricing.outputPerMTok) / 1_000_000
  );
}
