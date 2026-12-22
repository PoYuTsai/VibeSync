// 生活圈讀取 mode 的 mock 測試（零網路、零真 DB）：只顯示抽到的她、有條件領域與停用爆文
// 的過濾、游標分頁、單串、個人頁回覆分頁，以及旗標關時既有路徑不變、生成不碰使用者資料。
import {
  assert,
  assertEquals,
  assertRejects,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { addDaysToIsoDate } from "./circle_calendar.ts";
import type { CircleStoredComment } from "./circle_db_contract.ts";
import { encodeCircleActivityCursor } from "./circle_activity.ts";
import {
  CIRCLE_COST_MISSING_USAGE_USD,
  CIRCLE_COST_RPC,
  CIRCLE_COST_TABLE,
} from "./circle_cost.ts";
import {
  CIRCLE_LIKES_READ_DEADLINE_MS,
  CIRCLE_MODES,
  CIRCLE_MUTE_READ_DEADLINE_MS,
  CIRCLE_PERSONAL_READ_DEADLINE_MS,
  CIRCLE_READ_VERSION,
  CIRCLE_REFRESH_MAX_MS,
  CIRCLE_REFRESH_MIN_MS,
  circleFeedRefreshAfterMs,
  type CircleHandlerDeps,
  type CircleHandlerSupabase,
  circleThreadRefreshAfterMs,
  handlePracticeCircle,
  isCircleMode,
  isCircleReadMode,
} from "./circle_feed_handler.ts";
import {
  CIRCLE_TIME_BUDGET,
  type CircleGenerationConfig,
  type CircleGenerationDeps,
  type CircleThreadTarget,
} from "./circle_generate.ts";
import { circleDomain } from "./circle_content_types.ts";
import {
  circleAuthorView,
  type CircleCommentView,
  circleCommentViews,
  encodeCircleCursor,
} from "./circle_feed.ts";
import {
  CIRCLE_HER_THREAD_COLUMNS,
  circleAiRepliesToday,
  type CircleBranchRow,
  type CircleHerStanding,
  circleHerStandingFromRows,
  circleReplyDailyQuota,
  type CircleReplyPlan,
  circleReplyPlan,
  type CircleReplyResponder,
  circleReplyResponder,
} from "./circle_reply.ts";
import { CIRCLE_PASSERSBY } from "./circle_roster.ts";
import {
  CIRCLE_OUTCOME_CODES,
  circleOutcomeCounts,
  circleRegionOf,
  newCircleTimer,
} from "./circle_timing.ts";
import { CIRCLE_REPORT_REASONS } from "./circle_user_db_contract.ts";
import {
  circleThreadHeat,
  circleThreadWaveSize,
} from "./circle_thread_plan.ts";
import { circleViralPost } from "./circle_viral_posts.ts";
import type { DeepSeekArgs, DeepSeekResult } from "./deepseek.ts";
import { makeFake, makeRequest, run } from "./handler_test_fake.ts";
import { MOMENT_FILL_DEADLINE_MS } from "./moments_constants.ts";
import type { MomentsHandlerDeps } from "./moments_handler.ts";
import { momentPostedAtFor } from "./moments_time.ts";
import { GIRL_PROFILES } from "./practice_persona.ts";

type Row = Record<string, unknown>;

/** 台北 2026-12-10 23:50。 */
const NOW = new Date("2026-12-10T15:50:00Z");
const TODAY = "2026-12-10";
const BASE =
  "https://example.test/storage/v1/object/public/practice-moment-images";
const DRAWN = GIRL_PROFILES[0].profileId;
const UNDRAWN = GIRL_PROFILES[1].profileId;
const USER = "user-1";
const OTHER_USER = "user-2";

interface FakeOptions {
  circlePosts?: Row[];
  herPosts?: Row[];
  threads?: Row[];
  /** `list_practice_circle_thread_states` 回的列（判斷串是不是已經放棄）。 */
  threadStates?: Row[];
  drawn?: string[];
  /** 模擬 M1 的生成用 RPC：認領、commit、審稿帳本都成功。 */
  generation?: boolean;
  /** M2：USER 按過讚的鍵（list_practice_circle_likes 從這裡挑；別的使用者一個都沒有）。 */
  likedKeys?: string[];
  /** M2：list_practice_circle_likes 回錯誤。 */
  likesReadError?: boolean;
  /** M2：list_practice_circle_likes 卡住（見 LikesStall）。 */
  likesReadStall?: LikesStall;
  /** M2：set_practice_circle_like 回的列（預設照 p_liked 回 changed=true）。 */
  setLikeRow?: Row;
  setLikeError?: boolean;
  /** M2：list_practice_circle_branch 回的列。 */
  branchRows?: Row[];
  /**
   * 從第二次讀分支起回的列，`"error"` 是讀不到（模擬同時重送：上一次的請求在第一次讀完分支後
   * 才寫進去）。沒給就照 branchRows。
   */
  branchRowsLater?: Row[] | "error";
  /** increment_model_usage 回的錯誤訊息（例如 MODEL_RATE_LIMITED_MINUTE）。 */
  rateLimitError?: string;
  /** 讀取失敗：list_practice_circle_posts、list_practice_circle_threads、list_practice_circle_branch。 */
  circlePostsError?: boolean;
  threadsError?: boolean;
  branchError?: boolean;
  /** subscriptions 的列（{user_id, tier}）；讀取失敗用 subscriptionsError。 */
  subscriptions?: Row[];
  subscriptionsError?: boolean;
  /** practice_relationship_threads 的列（含 user_id、profile_id）；讀取失敗用 relationshipError。 */
  relationshipRows?: Row[];
  relationshipError?: boolean;
  /** M2：insert_practice_circle_user_reply 回的列（預設寫進去了、今天第 1 則）。 */
  insertReplyRow?: Row;
  insertReplyError?: boolean;
  /**
   * M2（PR-7c）：等生成的 AI 列，id → 認領時回的欄位（post_key、parent_ref、author_kind、
   * author_id、depth）。沒有的回 not_found。
   */
  aiReplies?: Record<string, Row>;
  /** M2：list_practice_circle_pending_ai_replies 回的列（照 p_post_keys 挑）。 */
  pendingAiReplies?: Row[];
  /**
   * M2（PR-7d）：USER 靜音的帳號與話題（get_practice_circle_user_state 回的；別的使用者都是
   * 空的）。
   */
  muted?: { authors?: string[]; topics?: string[] };
  /** M2：get_practice_circle_user_state 回錯誤。 */
  muteReadError?: boolean;
  /** M2：get_practice_circle_user_state 卡住（見 LikesStall）。 */
  muteReadStall?: LikesStall;
  /** M2：set_practice_circle_mute 回的列（預設照 p_muted 回 changed=true）。 */
  setMuteRow?: Row;
  setMuteError?: boolean;
  /** M2：insert_practice_circle_report 回的列（預設記下來了）。 */
  reportRow?: Row;
  reportError?: boolean;
  /** 讀 practice_profile_draw_events 失敗（抽到哪幾位她）。 */
  drawError?: boolean;
  /**
   * M2（PR-7e）：USER 的使用者狀態另外幾欄（已讀時刻、未讀數、今天送了幾則）；沒給的照
   * `{activity_seen_at: null, unread_activity: 0, replies_today: 0}`。
   */
  userState?: Row;
  /** M2（PR-7e）：list_practice_circle_branch 卡住（見 LikesStall）。 */
  branchStall?: LikesStall;
  /** M2（PR-7e）：USER 的活動頁的列（list_practice_circle_activity 照游標與 p_limit 挑）。 */
  activityRows?: Row[];
  activityError?: boolean;
  /** M2（PR-7e）：mark_practice_circle_seen 回的列（預設 updated=true）。 */
  markSeenRow?: Row;
  markSeenError?: boolean;
  /** M2（PR-7e）：USER 的互動清單（list_practice_circle_interactions 回的列）。 */
  interactions?: Row[];
  interactionsError?: boolean;
  interactionsStall?: LikesStall;
  /** 有指定作者的 list_practice_circle_posts（findPost 與互動話題的查詢）回錯誤或卡住。 */
  authorPostsError?: boolean;
  authorPostsStall?: LikesStall;
  /**
   * #219 第 2 項主審第 1 輪 P1：沒有指定作者的 list_practice_circle_posts（動態的那一頁）卡住，回的是
   * 呼叫當下的列。回應之後才設的話，只有背景重讀會等。
   */
  circlePostsStall?: LikesStall;
  /** 同上：list_practice_moment_posts（她的貼文）、practice_profile_draw_events（抽卡紀錄）卡住。 */
  herPostsStall?: LikesStall;
  drawsStall?: LikesStall;
  /** 載入優化 PR-9：list_practice_circle_thread_states（串的狀態）卡住，看平行讀取有沒有跟按讚一起送。 */
  threadStatesStall?: LikesStall;
  /** 載入優化 PR-9：list_practice_circle_thread_states 回錯誤。 */
  threadStatesError?: boolean;
  /**
   * 載入優化 PR-3：同一串的同一波只認領得到一次（同 M1 的原子認領）。認領過的波在
   * list_practice_circle_thread_states 是不可認領；commit 之後 list_practice_circle_threads 讀得到。
   * 要配 `generation`。
   */
  claimOnce?: boolean;
  /** 載入優化 PR-3：她的貼文補位認領得到（reserve_practice_moment_slot）、commit 也成功。 */
  momentsClaim?: boolean;
  /**
   * 載入優化 PR-3（配 `claimOnce`）：讀串的狀態與留言都是舊的（看不到別人剛認領、剛寫進去的），模擬
   * 好幾個請求同時讀到「還沒有人補」；只有認領本身是原子的。
   */
  staleThreadReads?: boolean;
  /**
   * #219 第 2 項：commit 進去的生活圈貼文與她的貼文，之後的 list_practice_circle_posts、
   * list_practice_moment_posts 讀得到（背景補完貼文之後重讀這一頁）。要配 `generation`、`momentsClaim`。
   */
  commitsVisible?: boolean;
}

/**
 * 讀取卡住（讀讚、讀靜音名單）：等 `release` 才回。`honorsAbort` 時查詢支援 `.abortSignal()`（同
 * supabase-js），取消就立刻回錯誤並記下 `aborted`；不支援時取消沒有用，只能靠呼叫端不等它。
 */
interface LikesStall {
  release: Promise<void>;
  honorsAbort: boolean;
  aborted: boolean;
  /** 卡住的查詢送出了（`stalledQuery` 記下）：測試等它才寫入，不靠讓出幾輪（#228 主審第 1 輪建議）。 */
  started?: boolean;
}

/**
 * 假的 M2 比時刻用：從 epoch 起算的微秒（timestamptz 的精度）。自己解析，不經過被測的
 * `circleExactTimestamp`。
 */
function microsOf(value: unknown): number {
  const text = String(value);
  const fraction = /:\d{2}\.(\d+)/.exec(text);
  const digits = fraction?.[1] ?? "";
  // 秒以下拿掉再解析（整數秒），小數另外照 6 位加回去。
  const ms = Date.parse(
    fraction ? text.replace(fraction[0], fraction[0].slice(0, 3)) : text,
  );
  assert(Number.isFinite(ms), `假的 M2 讀不懂時刻 ${text}`);
  return ms * 1000 + Number(digits.padEnd(6, "0").slice(0, 6));
}

type StallReply = { data: unknown; error: { message: string } | null };

/** 照 `stall` 卡住的查詢：放行時回 `result`。 */
function stalledQuery(stall: LikesStall, result: StallReply) {
  stall.started = true;
  let settle!: (value: StallReply) => void;
  const pending = new Promise<StallReply>((resolve) => {
    settle = resolve;
  });
  stall.release.then(() => settle(result));
  const query = {
    then: pending.then.bind(pending),
    abortSignal(signal: AbortSignal) {
      if (stall.honorsAbort) {
        signal.addEventListener("abort", () => {
          stall.aborted = true;
          settle({ data: null, error: { message: "AbortError" } });
        });
      }
      return query;
    },
  };
  return query;
}

function circleRow(opts: {
  author: string;
  date?: string;
  slot?: number;
  hour: number;
  topic: string;
  type?: string;
  image?: string | null;
}): Row {
  const date = opts.date ?? TODAY;
  const slot = opts.slot ?? 0;
  return {
    post_key: `c:${opts.author}:${date}:${slot}`,
    author_id: opts.author,
    post_date: date,
    slot,
    posted_at: new Date(
      `${date}T${String(opts.hour).padStart(2, "0")}:00:00+08:00`,
    ).toISOString(),
    day_part: "evening",
    topic_tag: opts.topic,
    post_type_id: opts.type ?? "C001",
    format: "F02",
    tone: "humor",
    risk_tier: "open",
    story_id: null,
    event_id: null,
    body: `${opts.author} 的貼文`,
    image_id: opts.image ?? null,
  };
}

function herRow(
  profileId: string,
  date = TODAY,
  slot = 0,
  dayPart = "noon",
): Row {
  return {
    profile_id: profileId,
    post_date: date,
    slot,
    day_part: dayPart,
    theme_id: "coffee",
    body: `${profileId} 的動態`,
    image_id: null,
    image_status: null,
    image_path: null,
    created_at: `${date}T04:00:00Z`,
  };
}

function fakeSupabase(options: FakeOptions) {
  const calls: Array<{ fn: string; params: Row }> = [];
  /** 每一次 from().select()：表、欄位與 eq 條件（確認只讀該讀的欄位）。 */
  const selects: Array<
    { table: string; columns: string; filters: Array<[string, unknown]> }
  > = [];
  const drawn = options.drawn ?? [DRAWN];
  // 另一位使用者抽到全部角色：只讀登入者自己抽到的這個條件，拿掉就會被測試抓到。
  const drawRows: Row[] = [
    ...drawn.map((id) => ({ user_id: USER, profile_id: id })),
    ...GIRL_PROFILES.map((g) => ({
      user_id: OTHER_USER,
      profile_id: g.profileId,
    })),
  ].map((row) => ({ ...row, created_at: "2026-11-01T00:00:00Z" }));
  const tables: Record<string, { rows: Row[]; error?: boolean }> = {
    practice_profile_draw_events: { rows: drawRows, error: options.drawError },
    subscriptions: {
      rows: options.subscriptions ?? [],
      error: options.subscriptionsError,
    },
    practice_relationship_threads: {
      rows: options.relationshipRows ?? [],
      error: options.relationshipError,
    },
  };
  /** `claimOnce`：認領過的波（貼文鍵#波次 → 熱度），與 commit 進去的留言列。 */
  const claimedWaves = new Map<string, number>();
  const committedThreads: Row[] = [];
  /** `commitsVisible`：認領時帶的欄位（貼文鍵 → 參數），與 commit 之後讀得到的貼文列。 */
  const reservedPosts = new Map<string, Row>();
  const reservedSlots = new Map<string, Row>();
  const committedPosts: Row[] = [];
  const committedHerPosts: Row[] = [];
  const postKeyOf = (p: Row) =>
    `c:${p.p_author_id}:${p.p_post_date}:${p.p_slot}`;
  const slotKeyOf = (p: Row) =>
    `${p.p_profile_id}:${p.p_post_date}:${p.p_slot}`;
  const client = {
    from(table: string) {
      return {
        select(columns: string) {
          const filters: Array<[string, unknown]> = [];
          selects.push({ table, columns, filters });
          let signal: AbortSignal | undefined;
          const builder = {
            eq(column: string, value: unknown) {
              filters.push([column, value]);
              return builder;
            },
            /** 同 supabase-js：接上取消（`drawsStall` 時用得到）。 */
            abortSignal(given: AbortSignal) {
              signal = given;
              return builder;
            },
            then(
              resolve: (
                value: { data: Row[] | null; error: { message: string } | null },
              ) => unknown,
            ) {
              const source = tables[table];
              assert(source, `沒有預期會讀 ${table}`);
              if (source.error) {
                return Promise.resolve({ data: null, error: { message: "boom" } })
                  .then(resolve);
              }
              const rows = source.rows.filter((row) =>
                filters.every(([column, value]) => row[column] === value)
              );
              if (
                options.drawsStall && table === "practice_profile_draw_events"
              ) {
                const stalled = stalledQuery(options.drawsStall, {
                  data: rows,
                  error: null,
                });
                if (signal) stalled.abortSignal(signal);
                return stalled.then((reply) =>
                  resolve(reply as { data: Row[] | null; error: null })
                );
              }
              return Promise.resolve({ data: rows, error: null }).then(resolve);
            },
            maybeSingle() {
              return Promise.resolve({ data: null, error: null });
            },
          };
          return builder;
        },
      };
    },
    rpc(fn: string, params: Row) {
      calls.push({ fn, params });
      let data: unknown = [];
      if (fn === "list_practice_moment_posts") {
        const ids = params.p_profile_ids as string[];
        data = [...(options.herPosts ?? []), ...committedHerPosts].filter((r) =>
          ids.includes(String(r.profile_id)) &&
          String(r.post_date) >= String(params.p_since)
        );
        if (options.herPostsStall) {
          return stalledQuery(options.herPostsStall, { data, error: null });
        }
      } else if (fn === "list_practice_circle_posts") {
        if (options.circlePostsError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        if (options.authorPostsError && params.p_author_id !== null) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        let rows = [...(options.circlePosts ?? []), ...committedPosts].filter((
          r,
        ) =>
          String(r.post_date) >= String(params.p_since) &&
          String(r.posted_at) <= String(params.p_until) &&
          (params.p_topic === null || r.topic_tag === params.p_topic) &&
          (params.p_author_id === null || r.author_id === params.p_author_id)
        );
        if (params.p_before_posted_at !== null) {
          rows = rows.filter((r) =>
            String(r.posted_at) < String(params.p_before_posted_at) ||
            (r.posted_at === params.p_before_posted_at &&
              String(r.post_key) < String(params.p_before_post_key))
          );
        }
        data = rows.sort((a, b) =>
          String(b.posted_at).localeCompare(String(a.posted_at)) ||
          String(b.post_key).localeCompare(String(a.post_key))
        ).slice(0, Number(params.p_limit));
        if (options.authorPostsStall && params.p_author_id !== null) {
          return stalledQuery(options.authorPostsStall, { data, error: null });
        }
        if (options.circlePostsStall && params.p_author_id === null) {
          return stalledQuery(options.circlePostsStall, { data, error: null });
        }
      } else if (fn === "list_practice_circle_threads") {
        if (options.threadsError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        const keys = params.p_post_keys as string[];
        data = [
          ...(options.threads ?? []),
          ...(options.staleThreadReads ? [] : committedThreads),
        ].filter((r) => keys.includes(String(r.post_key)));
      } else if (fn === "list_practice_circle_thread_states") {
        if (options.threadStatesError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        const keys = params.p_post_keys as string[];
        const claimed = [
          ...(options.staleThreadReads ? [] : claimedWaves.keys()),
        ].map((key) => {
          const [postKey, wave] = key.split("#");
          return {
            post_key: postKey,
            wave: Number(wave),
            status: "generating",
            claimable: false,
          };
        });
        data = [...(options.threadStates ?? []), ...claimed].filter((r) =>
          keys.includes(String(r.post_key))
        );
        if (options.threadStatesStall) {
          return stalledQuery(options.threadStatesStall, { data, error: null });
        }
      } else if (fn === "list_practice_circle_likes") {
        if (options.likesReadError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        const keys = params.p_target_keys as string[];
        data = params.p_user_id === USER
          ? (options.likedKeys ?? []).filter((k) => keys.includes(k)).map((
            k,
          ) => ({ target_key: k, target_kind: "post" }))
          : [];
        if (options.likesReadStall) {
          return stalledQuery(options.likesReadStall, { data, error: null });
        }
      } else if (fn === "set_practice_circle_like") {
        if (options.setLikeError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        data = [
          options.setLikeRow ??
            { liked: params.p_liked, changed: true, outcome: null },
        ];
      } else if (fn === "insert_practice_circle_user_reply") {
        if (options.insertReplyError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        data = [
          options.insertReplyRow ?? {
            inserted: true,
            outcome: null,
            ai_reply_id: params.p_ai_action === "ignore" ? null : NODE,
            replies_today: 1,
          },
        ];
      } else if (fn === "list_practice_circle_branch") {
        const later = calls.filter((c) => c.fn === fn).length > 1
          ? options.branchRowsLater
          : undefined;
        if (options.branchError || later === "error") {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        const keys = params.p_post_keys as string[];
        data = (later ?? options.branchRows ?? []).filter((r) =>
          params.p_user_id === USER && keys.includes(String(r.post_key))
        );
        if (options.branchStall) {
          return stalledQuery(options.branchStall, { data, error: null });
        }
      } else if (fn === "get_practice_circle_user_state") {
        if (options.muteReadError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        // 跟 M2 一樣：沒有列也回剛好一列，靜音的兩欄是空陣列。
        const mine = params.p_user_id === USER;
        data = [{
          activity_seen_at: null,
          intro_seen_at: null,
          muted_authors: mine ? options.muted?.authors ?? [] : [],
          muted_topics: mine ? options.muted?.topics ?? [] : [],
          unread_activity: 0,
          replies_today: 0,
          ...(mine ? options.userState : {}),
        }];
        if (options.muteReadStall) {
          return stalledQuery(options.muteReadStall, { data, error: null });
        }
      } else if (fn === "list_practice_circle_activity") {
        if (options.activityError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        let rows = params.p_user_id === USER ? options.activityRows ?? [] : [];
        // 同 M2：時刻照微秒比（同一毫秒裡的先後也分得出來）。
        if (params.p_before_visible_at !== null) {
          const before = microsOf(params.p_before_visible_at);
          rows = rows.filter((r) => {
            const at = microsOf(r.visible_at);
            return at < before ||
              (at === before && String(r.id) < String(params.p_before_id));
          });
        }
        data = [...rows].sort((a, b) =>
          microsOf(b.visible_at) - microsOf(a.visible_at) ||
          String(b.id).localeCompare(String(a.id))
        ).slice(0, Number(params.p_limit));
      } else if (fn === "mark_practice_circle_seen") {
        if (options.markSeenError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        data = [options.markSeenRow ?? { updated: true }];
      } else if (fn === "list_practice_circle_interactions") {
        if (options.interactionsError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        data = params.p_user_id === USER ? options.interactions ?? [] : [];
        if (options.interactionsStall) {
          return stalledQuery(options.interactionsStall, { data, error: null });
        }
      } else if (fn === "set_practice_circle_mute") {
        if (options.setMuteError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        data = [
          options.setMuteRow ??
            { muted: params.p_muted, changed: true, outcome: null },
        ];
      } else if (fn === "insert_practice_circle_report") {
        if (options.reportError) {
          return Promise.resolve({ data: null, error: { message: "boom" } });
        }
        data = [options.reportRow ?? { reported: true, outcome: null }];
      } else if (fn === "increment_model_usage") {
        if (options.rateLimitError) {
          return Promise.resolve({
            data: null,
            error: { message: options.rateLimitError },
          });
        }
        data = null;
      } else if (fn === "reserve_practice_circle_ai_reply") {
        const row = params.p_user_id === USER
          ? options.aiReplies?.[String(params.p_ai_reply_id)]
          : undefined;
        data = [
          row
            ? { claimed: true, outcome: null, attempt_count: 1, ...row }
            : { claimed: false, outcome: "not_found", attempt_count: null },
        ];
      } else if (fn === "commit_practice_circle_ai_reply") {
        data = [{ committed: true }];
      } else if (fn === "release_practice_circle_ai_reply") {
        data = [{ released: true }];
      } else if (fn === "list_practice_circle_pending_ai_replies") {
        const keys = params.p_post_keys as string[];
        data = params.p_user_id === USER
          ? (options.pendingAiReplies ?? []).filter((r) =>
            keys.includes(String(r.post_key))
          )
          : [];
      } else if (
        options.momentsClaim && fn === "reserve_practice_moment_slot"
      ) {
        if (options.commitsVisible) {
          reservedSlots.set(slotKeyOf(params), params);
        }
        data = [{ claimed: true, token: params.p_generation_token }];
      } else if (options.momentsClaim && fn === "commit_practice_moment_post") {
        const reserved = reservedSlots.get(slotKeyOf(params));
        if (options.commitsVisible && reserved) {
          committedHerPosts.push({
            profile_id: params.p_profile_id,
            post_date: params.p_post_date,
            slot: params.p_slot,
            day_part: reserved.p_day_part,
            theme_id: reserved.p_theme_id,
            body: params.p_body,
            image_id: params.p_image_id ?? null,
            image_status: null,
            image_path: null,
            created_at: NOW.toISOString(),
          });
        }
        data = [{ committed: true }];
      } else if (
        options.generation && options.claimOnce &&
        fn === "reserve_practice_circle_thread"
      ) {
        const key = `${params.p_post_key}#${params.p_wave}`;
        const first = !claimedWaves.has(key);
        if (first) claimedWaves.set(key, Number(params.p_heat));
        data = [{
          claimed: first,
          token: first ? params.p_generation_token : null,
          attempt_count: first ? 1 : null,
          cap_reached: false,
        }];
      } else if (
        options.generation && options.claimOnce &&
        fn === "commit_practice_circle_thread"
      ) {
        const key = `${params.p_post_key}#${params.p_wave}`;
        committedThreads.push(
          threadRow(
            String(params.p_post_key),
            Number(params.p_wave),
            params.p_comments as CircleStoredComment[],
            claimedWaves.get(key) ?? 0,
          ),
        );
        data = [{ committed: true }];
      } else if (options.generation) {
        if (options.commitsVisible && fn === "reserve_practice_circle_post") {
          reservedPosts.set(postKeyOf(params), params);
        }
        const reservedPost = reservedPosts.get(postKeyOf(params));
        if (
          options.commitsVisible && fn === "commit_practice_circle_post" &&
          reservedPost
        ) {
          committedPosts.push({
            post_key: postKeyOf(params),
            author_id: reservedPost.p_author_id,
            post_date: reservedPost.p_post_date,
            slot: reservedPost.p_slot,
            posted_at: reservedPost.p_posted_at,
            day_part: reservedPost.p_day_part,
            topic_tag: reservedPost.p_topic_tag,
            post_type_id: reservedPost.p_post_type_id,
            format: reservedPost.p_format,
            tone: reservedPost.p_tone,
            risk_tier: reservedPost.p_risk_tier,
            story_id: reservedPost.p_story_id,
            event_id: reservedPost.p_event_id,
            body: params.p_body,
            image_id: params.p_image_id ?? null,
          });
        }
        if (fn.startsWith("reserve_practice_circle_")) {
          data = [{
            claimed: true,
            token: params.p_generation_token,
            attempt_count: 1,
            cap_reached: false,
          }];
        } else if (fn.startsWith("commit_practice_circle_")) {
          data = [{ committed: true }];
        } else if (fn.startsWith("release_practice_circle_")) {
          data = [{ released: true }];
        } else if (fn === "claim_practice_circle_review") {
          data = [{ claimed: true, claimed_count: 1 }];
        } else if (fn === "publish_practice_circle_viral_post") {
          data = [{ published: true, reason: null }];
        } else if (fn === "add_practice_circle_cost") {
          data = 0.001;
        }
      }
      return Promise.resolve({ data, error: null });
    },
  };
  return { client: client as unknown as CircleHandlerSupabase, calls, selects };
}

function config(
  overrides: Partial<CircleGenerationConfig> = {},
): CircleGenerationConfig {
  return {
    enabled: false,
    enabledConditionalDomains: [],
    viralLaunchDate: null,
    disabledViralIds: [],
    costBudgetUsd: null,
    ...overrides,
  };
}

function deps(
  supabase: CircleHandlerSupabase,
  overrides: Partial<CircleHandlerDeps> = {},
): CircleHandlerDeps {
  return {
    supabase,
    moments: {
      deps: {
        apiKey: "",
        callDeepSeek: () =>
          Promise.reject(new Error("moments fill disabled in test")),
        fillDeadlineMs: 0,
        storagePublicUrlBase: BASE,
      },
      isTestAccount: false,
    },
    generation: null,
    config: config(),
    storagePublicUrlBase: BASE,
    ...overrides,
  };
}

type CircleTestMode =
  | "practice_circle_feed"
  | "practice_circle_thread"
  | "practice_circle_profile"
  | "practice_circle_like"
  | "practice_circle_reply"
  | "practice_circle_report"
  | "practice_circle_activity"
  | "practice_circle_feed_read"
  | "practice_circle_thread_read";

async function call(
  mode: CircleTestMode,
  body: Row,
  options: FakeOptions,
  overrides:
    | Partial<CircleHandlerDeps>
    | ((supabase: CircleHandlerSupabase) => Partial<CircleHandlerDeps>) = {},
) {
  const fake = fakeSupabase(options);
  const result = await handlePracticeCircle({
    mode,
    body,
    userId: USER,
    now: NOW,
    deps: deps(
      fake.client,
      typeof overrides === "function" ? overrides(fake.client) : overrides,
    ),
  });
  return {
    ...result,
    // deno-lint-ignore no-explicit-any
    json: result.body as any,
    calls: fake.calls,
    selects: fake.selects,
  };
}

const BASIC: FakeOptions = {
  circlePosts: [
    circleRow({ author: "pb_001", hour: 9, topic: "D12" }),
    circleRow({ author: "pb_002", hour: 10, topic: "D13" }),
    circleRow({ author: "pb_003", hour: 11, topic: "D06" }),
    circleRow({
      author: "pb_004",
      hour: 12,
      topic: "D01",
      type: "V03",
      image: "viral_03",
    }),
    circleRow({
      author: "pb_005",
      hour: 13,
      topic: "D01",
      type: "V07",
      image: "viral_07",
    }),
    circleRow({ author: "city_taipei", hour: 14, topic: "D21" }),
  ],
  herPosts: [herRow(DRAWN), herRow(UNDRAWN)],
};

Deno.test("為你推薦：她（只有抽到的）＋路人＋城市帳號；有條件領域沒開與停用的爆文不顯示", async () => {
  const { status, json } = await call("practice_circle_feed", {}, BASIC, {
    config: config({ disabledViralIds: ["V03"] }),
  });
  assertEquals(status, 200);
  const keys = json.items.map((i: { key: string }) => i.key);
  assert(
    keys.some((k: string) => k.startsWith(`g:${DRAWN}:`)),
    "抽到的她要出現",
  );
  assert(!keys.some((k: string) => k.includes(UNDRAWN)), "沒抽到的她不能出現");
  assert(!keys.includes(`c:pb_003:${TODAY}:0`), "D06 沒開就不顯示");
  assert(!keys.includes(`c:pb_004:${TODAY}:0`), "停用的爆文不顯示");
  const viral = json.items.find((i: { key: string }) =>
    i.key === `c:pb_005:${TODAY}:0`
  );
  assertEquals(viral.imageUrl, `${BASE}/stock/v1/viral_07.webp`);
  const her = json.items.find((i: { key: string }) => i.key.startsWith("g:"));
  assertEquals([her.author.kind, her.author.canDm, her.topicTag], [
    "her",
    true,
    null,
  ]);
  const passerby = json.items.find((i: { key: string }) =>
    i.key === `c:pb_001:${TODAY}:0`
  );
  assertEquals([passerby.author.canDm, passerby.topicCode, passerby.topicTag], [
    false,
    "D12",
    "美食",
  ]);
  assertEquals([passerby.likedByMe, passerby.thread.myBranchCount], [false, 0]);
  assertEquals(json.features, { circle: true, replies: false, dmQuote: false });
  assertEquals(json.nextCursor, null);
  assert(json.trending.length > 0);
  assertEquals(json.serverNow, NOW.toISOString());
});

Deno.test("話題名：娛樂圈只顯示「娛樂圈」，括號裡的說明留給 prompt（Bruce 選定，PR-5 預審 P3）", async () => {
  const res = await call(
    "practice_circle_feed",
    {},
    {
      ...BASIC,
      circlePosts: [
        circleRow({ author: "pb_006", hour: 9, topic: "D08" }),
        ...(BASIC.circlePosts ?? []),
      ],
    },
    { config: config({ enabledConditionalDomains: ["D08"] }) },
  );
  assertEquals(res.status, 200);
  const item = res.json.items.find((i: { key: string }) =>
    i.key === `c:pb_006:${TODAY}:0`
  );
  assertEquals([item.topicCode, item.topicTag], ["D08", "娛樂圈"]);
  const trend = res.json.trending.find((t: { topic: string }) =>
    t.topic === "D08"
  );
  assertEquals(trend?.label, "娛樂圈");
});

Deno.test("有條件領域開了才顯示；追蹤中只有她的貼文；話題篩選不含她的貼文", async () => {
  const enabled = await call("practice_circle_feed", {}, BASIC, {
    config: config({ enabledConditionalDomains: ["D06"] }),
  });
  assert(
    enabled.json.items.some((i: { key: string }) =>
      i.key === `c:pb_003:${TODAY}:0`
    ),
  );
  const following = await call(
    "practice_circle_feed",
    { tab: "following" },
    BASIC,
  );
  assert(following.json.items.length > 0);
  assert(
    following.json.items.every((i: { key: string }) =>
      i.key.startsWith(`g:${DRAWN}:`)
    ),
  );
  assert(!following.calls.some((c) => c.fn === "list_practice_circle_posts"));
  const topic = await call("practice_circle_feed", { topic: "D12" }, BASIC);
  assertEquals(topic.json.items.map((i: { key: string }) => i.key), [
    `c:pb_001:${TODAY}:0`,
  ]);
});

Deno.test("游標分頁：第二頁只有比第一頁候選更舊的，不重複", async () => {
  const many: Row[] = [];
  for (let i = 0; i < 60; i++) {
    const day = String(4 + Math.floor(i / 12)).padStart(2, "0");
    many.push(circleRow({
      author: `pb_${String(10 + (i % 60)).padStart(3, "0")}`,
      date: `2026-12-${day}`,
      slot: i % 2,
      hour: 8 + (i % 12),
      topic: ["D12", "D13", "D01", "D21"][i % 4],
    }));
  }
  const first = await call("practice_circle_feed", {}, {
    circlePosts: many,
    herPosts: [],
  });
  assert(first.json.nextCursor);
  const firstKeys = new Set(
    first.json.items.map((i: { key: string }) => i.key),
  );
  const second = await call("practice_circle_feed", {
    cursor: first.json.nextCursor,
  }, {
    circlePosts: many,
    herPosts: [],
  });
  assert(second.json.items.length > 0);
  for (const item of second.json.items) {
    assert(!firstKeys.has(item.key), item.key);
  }
  const oldestFirst = Math.min(
    ...first.json.items.map((i: { postedAt: string }) =>
      Date.parse(i.postedAt)
    ),
  );
  for (const item of second.json.items) {
    assert(Date.parse(item.postedAt) <= oldestFirst);
  }
});

function threadRow(
  postKey: string,
  wave: number,
  comments: CircleStoredComment[],
  heat = 1,
): Row {
  return {
    post_key: postKey,
    wave,
    heat,
    comments,
    updated_at: "2026-12-10T05:00:00Z",
  };
}

const POST_KEY = `c:pb_001:${TODAY}:0`;
const COMMENTS: CircleStoredComment[] = [
  {
    n: 1,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_002",
    body: "一",
    offset_min: 10,
  },
  {
    n: 2,
    parent_n: 1,
    author_kind: "passerby",
    author_id: "pb_003",
    body: "二",
    offset_min: 20,
  },
  {
    n: 3,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_004",
    body: "還沒到時間",
    offset_min: 5000,
  },
];

Deno.test("單串：只回到時間的留言；鍵格式錯 400、找不到 404、沒抽到的她 404", async () => {
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
  };
  const ok = await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    options,
  );
  assertEquals(ok.status, 200);
  assertEquals(ok.json.comments.map((c: { n: number }) => c.n), [1, 2]);
  assertEquals(ok.json.post.counts.replies, 2);
  assertEquals(ok.json.post.thread.status, "ready");
  assertEquals(
    (await call("practice_circle_thread", { postKey: "nope" }, options)).status,
    400,
  );
  assertEquals(
    (await call(
      "practice_circle_thread",
      { postKey: `c:pb_099:${TODAY}:1` },
      options,
    )).status,
    404,
  );
  assertEquals(
    (await call("practice_circle_thread", {
      postKey: `g:${UNDRAWN}:${TODAY}:0`,
    }, options)).status,
    404,
  );
  const her = await call("practice_circle_thread", {
    postKey: `g:${DRAWN}:${TODAY}:0`,
  }, options);
  assertEquals(her.status, 200);
  assertEquals(her.json.post.author.kind, "her");
});

Deno.test("個人頁：路人的貼文分頁與回覆分頁（只含他的留言，不含沒抽到的她的串）", async () => {
  const herKey = `g:${DRAWN}:${TODAY}:0`;
  const undrawnKey = `g:${UNDRAWN}:${TODAY}:0`;
  const options: FakeOptions = {
    ...BASIC,
    threads: [
      threadRow(POST_KEY, 0, COMMENTS),
      threadRow(herKey, 0, [
        {
          n: 1,
          parent_n: null,
          author_kind: "passerby",
          author_id: "pb_003",
          body: "她的串",
          offset_min: 15,
        },
      ]),
      threadRow(undrawnKey, 0, [
        {
          n: 1,
          parent_n: null,
          author_kind: "passerby",
          author_id: "pb_003",
          body: "沒抽到的她的串",
          offset_min: 15,
        },
      ]),
    ],
  };
  const posts = await call(
    "practice_circle_profile",
    { authorId: "pb_001" },
    options,
  );
  assertEquals(posts.status, 200);
  assertEquals(posts.json.profile.author.displayName.length > 0, true);
  assert(posts.json.profile.followers > 0);
  assertEquals(posts.json.items.map((i: { key: string }) => i.key), [POST_KEY]);
  const replies = await call("practice_circle_profile", {
    authorId: "pb_003",
    tab: "replies",
  }, options);
  assertEquals(replies.status, 200);
  const bodies = replies.json.items.map((i: { comment: { body: string } }) =>
    i.comment.body
  ).sort();
  assertEquals(bodies, ["二", "她的串"]);
  assert(
    replies.json.items.every((i: { post: { key: string } }) =>
      i.post.key !== undrawnKey
    ),
  );
});

Deno.test("個人頁：沒抽到的她、不認得的帳號 404；抽到的她回她自己的貼文", async () => {
  assertEquals(
    (await call("practice_circle_profile", { authorId: UNDRAWN }, BASIC))
      .status,
    404,
  );
  assertEquals(
    (await call("practice_circle_profile", { authorId: "pb_999" }, BASIC))
      .status,
    404,
  );
  const her = await call("practice_circle_profile", { authorId: DRAWN }, BASIC);
  assertEquals(her.status, 200);
  assertEquals(her.json.profile.author.canDm, true);
  assert(
    her.json.items.every((i: { key: string }) =>
      i.key.startsWith(`g:${DRAWN}:`)
    ),
  );
});

Deno.test("全域生成的旗標關：只讀不補，不碰任何生成用的 RPC", async () => {
  const { calls } = await call("practice_circle_feed", {}, BASIC);
  for (
    const fn of [
      "list_practice_circle_post_states",
      "reserve_practice_circle_post",
      "reserve_practice_circle_thread",
      "claim_practice_circle_review",
    ]
  ) {
    assert(!calls.some((c) => c.fn === fn), fn);
  }
});

Deno.test("handler：MOMENT_CIRCLE_ENABLED 不是 true 時，生活圈的 mode 都走既有路徑（跟不認得的 mode 一樣）", async () => {
  const bodies: Row[] = [
    { mode: "practice_circle_feed" },
    { mode: "practice_circle_thread", postKey: `c:pb_001:${TODAY}:0` },
    { mode: "practice_circle_profile", authorId: "pb_001" },
    {
      mode: "practice_circle_like",
      targetKey: `c:pb_001:${TODAY}:0`,
      targetKind: "post",
      liked: true,
    },
    {
      mode: "practice_circle_reply",
      replyId: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      postKey: `c:pb_001:${TODAY}:0`,
      parentKey: `c:pb_001:${TODAY}:0`,
      body: "好可愛",
    },
    {
      mode: "practice_circle_report",
      action: "report",
      targetKey: `c:pb_001:${TODAY}:0`,
      reason: "offensive",
    },
    { mode: "practice_circle_activity", markSeen: true },
  ];
  for (const flag of [undefined, "", "1", "TRUE"]) {
    const unknown = await run({ env: { MOMENT_CIRCLE_ENABLED: flag } }, {
      mode: "practice_unknown_mode",
    });
    for (const body of bodies) {
      const circle = await run(
        { env: { MOMENT_CIRCLE_ENABLED: flag } },
        body,
      );
      const label = `${String(flag)} ${body.mode}`;
      assertEquals(circle.response.status, unknown.response.status, label);
      assertEquals(circle.json, unknown.json, label);
      assert(
        !circle.state.rpcCalls.some((c) => c.fn.includes("practice_circle")),
        label,
      );
    }
  }
  const on = await run(
    { env: { MOMENT_CIRCLE_ENABLED: "true" }, drawEvents: [] },
    { mode: "practice_circle_feed" },
  );
  assertEquals(on.response.status, 200);
  assertEquals(on.json.features.circle, true);
});

Deno.test('handler：MOMENT_CIRCLE_GEN_ENABLED 只有 "true" 才接上全域生成；其他值只讀不補', async () => {
  for (const flag of [undefined, "", "1", "TRUE", "true"]) {
    const res = await run(
      {
        env: {
          MOMENT_CIRCLE_ENABLED: "true",
          MOMENT_CIRCLE_GEN_ENABLED: flag,
        },
        drawEvents: [],
      },
      { mode: "practice_circle_feed" },
    );
    assertEquals(res.response.status, 200, String(flag));
    const generated = res.state.rpcCalls.some((c) =>
      c.fn === "list_practice_circle_post_states"
    );
    assertEquals(generated, flag === "true", String(flag));
  }
});

Deno.test("隱私原始碼守門：生成用的檔案不碰任何使用者資料", async () => {
  for (
    const file of [
      "circle_generate.ts",
      "circle_prompt.ts",
      "circle_review.ts",
      "circle_thread_plan.ts",
      "circle_draft.ts",
    ]
  ) {
    const source = await Deno.readTextFile(
      new URL(`./${file}`, import.meta.url),
    );
    for (
      const pattern of [
        /userId/,
        /user_id/,
        /\buser\./,
        /practice_relationship_threads/,
        /messages_/,
        // M2 的使用者資料（按讚、分支）與它的模組（PR-7）：生成永遠讀不到。
        /circle_user_store/,
        /circle_user_db_contract/,
        /practice_circle_likes/,
        /practice_circle_replies/,
        /practice_circle_branch/,
      ]
    ) {
      assert(!pattern.test(source), `${file} 出現 ${pattern}`);
    }
  }
  const handler = await Deno.readTextFile(
    new URL("./circle_feed_handler.ts", import.meta.url),
  );
  for (
    const call of handler.matchAll(
      /fill(?:CirclePosts|CircleThreads)\(\{[\s\S]*?\}\)/g,
    )
  ) {
    assert(!/userId/.test(call[0]), "生成呼叫不能帶 userId");
  }
});

// 讓 momentPostedAtFor 的匯入有用處：她的貼文時間跟 moments 一致。
Deno.test("她的貼文時刻跟 practice_moments 算法一致", async () => {
  const { json } = await call(
    "practice_circle_feed",
    { tab: "following" },
    BASIC,
  );
  const item = json.items[0];
  const expected = momentPostedAtFor({
    profileId: DRAWN,
    isoDate: TODAY,
    slot: 0,
    dayPart: "noon",
  });
  assertEquals(item.postedAt, expected.toISOString());
});

// ── 翻頁不跳漏、不重複（預審 P1-1，修訂十六）────────────────────────────────

const OPEN_TOPICS = ["D12", "D13", "D01", "D21"];
const DRAWN_THREE = GIRL_PROFILES.slice(0, 3).map((g) => g.profileId);

/** 7 天、每天 11 則生活圈貼文（作者都在名冊）；超過一次撈的 40 則上限。 */
function weekOfCirclePosts(): Row[] {
  const rows: Row[] = [];
  const authors = CIRCLE_PASSERSBY.slice(0, 40).map((p) => p.id);
  for (let d = 0; d < 7; d++) {
    for (let i = 0; i < 11; i++) {
      rows.push(circleRow({
        author: authors[(d * 11 + i) % authors.length],
        date: addDaysToIsoDate(TODAY, -d),
        slot: i % 2,
        hour: 8 + i,
        topic: OPEN_TOPICS[i % OPEN_TOPICS.length],
      }));
    }
  }
  return rows;
}

/** 抽到的三位、7 天、每天兩則；另外一位沒抽到的也有貼文。 */
function weekOfHerPosts(): Row[] {
  const rows: Row[] = [];
  for (const id of [...DRAWN_THREE, GIRL_PROFILES[3].profileId]) {
    for (let d = 0; d < 7; d++) {
      for (const slot of [0, 1]) {
        rows.push(herRow(id, addDaysToIsoDate(TODAY, -d), slot));
      }
    }
  }
  return rows;
}

async function walkFeed(
  tab: "for_you" | "following",
  options: FakeOptions,
): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 30; page++) {
    const res = await call(
      "practice_circle_feed",
      cursor ? { tab, cursor } : { tab },
      options,
    );
    assertEquals(res.status, 200);
    keys.push(...res.json.items.map((i: { key: string }) => i.key));
    cursor = res.json.nextCursor;
    if (!cursor) return keys;
  }
  throw new Error("翻了 30 頁還沒到底");
}

Deno.test("為你推薦一路翻到底：生活圈貼文與抽到的她的貼文，每則剛好出現一次（撈到 40 則上限也不跳漏）", async () => {
  const options: FakeOptions = {
    circlePosts: weekOfCirclePosts(),
    herPosts: weekOfHerPosts(),
    drawn: DRAWN_THREE,
  };
  const keys = await walkFeed("for_you", options);
  const expected = new Set([
    ...options.circlePosts!.map((r) => String(r.post_key)),
    ...options.herPosts!.filter((r) =>
      DRAWN_THREE.includes(String(r.profile_id))
    ).map((r) => `g:${r.profile_id}:${r.post_date}:${r.slot}`),
  ]);
  assertEquals(keys.length, new Set(keys).size, "不能重複");
  assertEquals(new Set(keys), expected);
  assertEquals(expected.size, 77 + 42);
});

Deno.test("追蹤中一路翻到底：抽到的她的貼文每則剛好出現一次，依時間新到舊", async () => {
  const options: FakeOptions = {
    herPosts: weekOfHerPosts(),
    drawn: DRAWN_THREE,
  };
  const keys = await walkFeed("following", options);
  assertEquals(keys.length, 42);
  assertEquals(new Set(keys).size, 42);
  assert(keys.every((k) => DRAWN_THREE.some((id) => k.startsWith(`g:${id}:`))));
});

Deno.test("翻頁只讀她的貼文（不再跑 practice_moments 的補位）；話題篩選完全不讀她的貼文", async () => {
  const options: FakeOptions = {
    circlePosts: weekOfCirclePosts(),
    herPosts: weekOfHerPosts(),
    drawn: DRAWN_THREE,
  };
  const since = addDaysToIsoDate(TODAY, -6);
  const momentReads = (calls: Array<{ fn: string; params: Row }>) =>
    calls.filter((c) => c.fn === "list_practice_moment_posts").map((c) =>
      String(c.params.p_since)
    );
  // 第一頁走 practice_moments（它讀 14 天）；翻頁只讀 7 天，不再補位。
  const first = await call("practice_circle_feed", {}, options);
  const firstReads = momentReads(first.calls);
  assertEquals(firstReads.length, 1);
  assert(firstReads[0] < since, "第一頁要走 practice_moments");
  const second = await call("practice_circle_feed", {
    cursor: first.json.nextCursor,
  }, options);
  assertEquals(momentReads(second.calls), [since]);
  assert(
    !second.calls.some((c) =>
      c.fn === "list_practice_moment_slot_states" ||
      c.fn.startsWith("reserve_practice_moment")
    ),
  );
  const topic = await call("practice_circle_feed", { topic: "D12" }, options);
  assert(!topic.calls.some((c) => c.fn.includes("_moment_")));
  assert(
    topic.json.items.every((i: { topicCode: string }) => i.topicCode === "D12"),
  );
});

Deno.test("7 天範圍看台北日：最早那天清晨的她的貼文看得到，第 8 天前的看不到；生活圈貼文也從第 7 天前讀起", async () => {
  const since = addDaysToIsoDate(TODAY, -6);
  const dawn = herRow(DRAWN, since, 0, "dawn");
  // 清晨 5–7 點發的，UTC 還是前一天：用 posted_at 的 UTC 日期比會被誤刪。
  assert(
    momentPostedAtFor({
      profileId: DRAWN,
      isoDate: since,
      slot: 0,
      dayPart: "dawn",
    }).toISOString().slice(0, 10) < since,
  );
  const old = herRow(DRAWN, addDaysToIsoDate(TODAY, -7), 1);
  const res = await call("practice_circle_feed", { tab: "following" }, {
    herPosts: [dawn, old],
  });
  assertEquals(res.json.items.map((i: { key: string }) => i.key), [
    `g:${DRAWN}:${since}:0`,
  ]);
  const forYou = await call("practice_circle_feed", {}, BASIC);
  const read = forYou.calls.find((c) => c.fn === "list_practice_circle_posts")!;
  assertEquals(read.params.p_since, since);
});

Deno.test("讀不到生活圈貼文：回錯誤，不回只有她的貼文的殘缺一頁（Bruce 選定，PR-5 預審 P2）", async () => {
  const fake = fakeSupabase(BASIC);
  const rpc = fake.client.rpc.bind(fake.client);
  (fake.client as unknown as { rpc: unknown }).rpc = (
    fn: string,
    params: Row,
  ) =>
    fn === "list_practice_circle_posts"
      ? Promise.resolve({ data: null, error: { message: "boom" } })
      : rpc(fn, params);
  const result = await handlePracticeCircle({
    mode: "practice_circle_feed",
    body: {},
    userId: USER,
    now: NOW,
    deps: deps(fake.client),
  });
  assertEquals(result.status, 500);
  assertEquals(result.body, { error: "practice_circle_failed" });
});

// ── 過濾（預審 P2-2）──────────────────────────────────────────────────────

const V11 = circleViralPost("V11")!;
const V13 = circleViralPost("V13")!;
const HIDDEN: FakeOptions = {
  circlePosts: [
    circleRow({ author: "pb_001", hour: 9, topic: "D12" }),
    circleRow({ author: "pb_003", hour: 11, topic: "D06" }),
    circleRow({
      author: "pb_080",
      hour: 12,
      topic: "D03",
      type: "V03",
      image: "viral_03",
    }),
    circleRow({
      author: V13.authorId,
      hour: 13,
      topic: V13.topicTag,
      type: "V13",
      image: V13.imageId,
    }),
  ],
  herPosts: [],
};
const HIDDEN_CONFIG = config({ disabledViralIds: ["V03"] });

Deno.test("爆文不受有條件領域影響（D40）：V13 是 D22，有條件領域全關也照樣顯示", async () => {
  assertEquals(V13.topicTag, "D22");
  const res = await call("practice_circle_feed", {}, HIDDEN, {
    config: HIDDEN_CONFIG,
  });
  const keys = res.json.items.map((i: { key: string }) => i.key);
  assert(keys.includes(`c:${V13.authorId}:${TODAY}:0`));
  assert(!keys.includes(`c:pb_003:${TODAY}:0`));
  assert(!keys.includes(`c:pb_080:${TODAY}:0`));
});

Deno.test("單串與個人頁也不顯示看不到的貼文：有條件領域沒開、停用的爆文都是 404／不列", async () => {
  for (const key of [`c:pb_003:${TODAY}:0`, `c:pb_080:${TODAY}:0`]) {
    const res = await call("practice_circle_thread", { postKey: key }, HIDDEN, {
      config: HIDDEN_CONFIG,
    });
    assertEquals(res.status, 404, key);
  }
  for (const author of ["pb_003", "pb_080"]) {
    const res = await call(
      "practice_circle_profile",
      { authorId: author },
      HIDDEN,
      {
        config: HIDDEN_CONFIG,
      },
    );
    assertEquals(res.status, 200);
    assertEquals(res.json.items, [], author);
  }
});

Deno.test("回覆分頁：只列這位在別人串裡的留言；看不到的貼文底下的不列；游標翻頁不重複", async () => {
  const replyIn = (postKey: string, n: number): CircleStoredComment[] => [
    {
      n: 1,
      parent_n: null,
      author_kind: "passerby",
      author_id: "pb_002",
      body: "開頭",
      offset_min: 5,
    },
    {
      n: 2,
      parent_n: 1,
      author_kind: "passerby",
      author_id: "pb_009",
      body: `回覆 ${postKey.slice(2, 8)} ${n}`,
      offset_min: 10 + n,
    },
  ];
  const posts: Row[] = [];
  const threads: Row[] = [];
  for (let i = 0; i < 25; i++) {
    const author = CIRCLE_PASSERSBY[10 + i].id;
    const row = circleRow({
      author,
      date: addDaysToIsoDate(TODAY, -(i % 6)),
      hour: 8 + (i % 10),
      topic: "D12",
    });
    posts.push(row);
    threads.push(
      threadRow(String(row.post_key), 0, replyIn(String(row.post_key), i)),
    );
  }
  // pb_009 自己的貼文串、看不到的貼文串裡的留言都不列。
  const own = circleRow({ author: "pb_009", hour: 9, topic: "D12" });
  const hidden = circleRow({ author: "pb_003", hour: 10, topic: "D06" });
  posts.push(own, hidden);
  threads.push(
    threadRow(String(own.post_key), 0, replyIn(String(own.post_key), 90)),
    threadRow(String(hidden.post_key), 0, replyIn(String(hidden.post_key), 91)),
  );
  const options: FakeOptions = { circlePosts: posts, threads, herPosts: [] };
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 5; page++) {
    const res = await call(
      "practice_circle_profile",
      cursor
        ? { authorId: "pb_009", tab: "replies", cursor }
        : { authorId: "pb_009", tab: "replies" },
      options,
    );
    assertEquals(res.status, 200);
    for (const item of res.json.items) {
      assertEquals(item.comment.author.id, "pb_009");
      seen.push(item.post.key);
    }
    cursor = res.json.nextCursor;
    if (!cursor) break;
  }
  assertEquals(seen.length, 25);
  assertEquals(new Set(seen).size, 25);
  assert(!seen.includes(String(own.post_key)), "自己的串不列");
  assert(!seen.includes(String(hidden.post_key)), "看不到的貼文不列");
});

// ── 串的狀態與鍵（預審 P3）────────────────────────────────────────────────

Deno.test("串的狀態：已經有留言、本來就沒有留言、第一波已經放棄都是 ready；還在等的是 pending", async () => {
  const res = await call("practice_circle_feed", {}, {
    circlePosts: weekOfCirclePosts().slice(0, 30),
    herPosts: [],
    threadStates: weekOfCirclePosts().slice(0, 30).map((r, i) => ({
      post_key: r.post_key,
      wave: 0,
      status: i % 2 === 0 ? "exhausted" : "reserved",
      claimable: false,
    })),
  });
  const statuses = new Map<string, string>(
    res.json.items.map((i: { key: string; thread: { status: string } }) => [
      i.key,
      i.thread.status,
    ]),
  );
  const rows = weekOfCirclePosts().slice(0, 30);
  let exhausted = 0;
  let waiting = 0;
  for (const [i, row] of rows.entries()) {
    const status = statuses.get(String(row.post_key));
    if (status === undefined) continue;
    if (i % 2 === 0) {
      assertEquals(status, "ready", "放棄的不轉圈");
      exhausted++;
    } else if (status === "pending") {
      waiting++;
    }
  }
  assert(exhausted > 0 && waiting > 0);
  // 第一波規劃 0 則的串（熱度 0 有機會）一開始就是 ready。
  const zero =
    res.json.items.filter((i: { thread: { status: string } }) =>
      i.thread.status === "ready"
    ).length;
  assert(zero >= exhausted);
});

Deno.test("鍵的日期不是真的日期（2026-99-99、2026-02-30）回 400，不碰 DB", async () => {
  for (const key of ["c:pb_001:2026-99-99:0", "c:pb_001:2026-02-30:0"]) {
    const res = await call("practice_circle_thread", { postKey: key }, BASIC);
    assertEquals(res.status, 400, key);
    assertEquals(res.calls.length, 0);
  }
});

Deno.test("她的貼文有一筆 day_part 壞掉：跳過那一則，不讓個人頁 500", async () => {
  const res = await call("practice_circle_profile", { authorId: DRAWN }, {
    herPosts: [
      herRow(DRAWN, TODAY, 0, "not_a_day_part"),
      herRow(DRAWN, TODAY, 1),
    ],
  });
  assertEquals(res.status, 200);
  assertEquals(res.json.items.map((i: { key: string }) => i.key), [
    `g:${DRAWN}:${TODAY}:1`,
  ]);
});

// ── 生成：請求內、單串、背景（預審 P1-2、P2-2）───────────────────────────────

const LONG_TEXT =
  "今天下班的路上突然下雨只好躲在騎樓等雨停順便滑手機看大家都在聊什麼結果越看越餓決定回家煮泡麵配蛋人生就是這麼簡單又樸實明天還要早起上班真的好想請假在家睡一整天";

/** 回合格內容的假 DeepSeek；記下每次呼叫。 */
function generationModel() {
  const calls: Array<{ kind: string; args: DeepSeekArgs }> = [];
  const call = (args: DeepSeekArgs): Promise<DeepSeekResult> => {
    const system = args.messages[0].content;
    const user = args.messages[1].content;
    if (system.includes("審稿員")) {
      calls.push({ kind: "review", args });
      return Promise.resolve({
        text: '{"ok": true, "violations": []}',
        usage: null,
      });
    }
    if (user.includes("【留言骨架】")) {
      calls.push({ kind: "thread", args });
      const skeleton = user.slice(user.indexOf("【留言骨架】"));
      const comments = [...skeleton.matchAll(/^(c\d+)｜/gm)].map((m) => ({
        ref: m[1],
        text: "這個我懂，之前也遇過一樣的事",
      }));
      return Promise.resolve({
        text: JSON.stringify({ comments }),
        usage: null,
      });
    }
    calls.push({ kind: "post", args });
    const [, min, max] = /長度：(\d+)–(\d+) 字/.exec(user)!.map(Number);
    return Promise.resolve({
      text: JSON.stringify({
        text: [...LONG_TEXT].slice(0, Math.min(max, min + 6)).join(""),
      }),
      usage: null,
    });
  };
  return { call, calls };
}

function generationDeps(
  supabase: CircleHandlerSupabase,
  model: ReturnType<typeof generationModel>,
  overrides: Partial<CircleGenerationDeps> = {},
): CircleGenerationDeps {
  let tokens = 0;
  return {
    supabase,
    callDeepSeek: model.call,
    apiKey: "test-key",
    config: config({ enabled: true }),
    randomToken: () => `token-${++tokens}`,
    timeBudget: { generationMinMs: 0, reviewMs: 0, perCommentMs: 0 },
    ...overrides,
  };
}

const V11_ROW = circleRow({
  author: V11.authorId,
  hour: 13,
  topic: V11.topicTag,
  type: "V11",
  image: V11.imageId,
});

Deno.test("全域生成開著：feed 請求內補貼文與這一頁的串、單串同步補，三處都真的有呼叫", async () => {
  const model = generationModel();
  const feed = await call("practice_circle_feed", {}, {
    ...BASIC,
    generation: true,
  }, (supabase) => ({ generation: generationDeps(supabase, model) }));
  assertEquals(feed.status, 200);
  assert(feed.calls.some((c) => c.fn === "reserve_practice_circle_post"));
  assert(feed.calls.some((c) => c.fn === "reserve_practice_circle_thread"));
  assert(model.calls.some((c) => c.kind === "post"));
  assert(model.calls.some((c) => c.kind === "thread"));
  // 一次補生成最多 4 則貼文、4 串（不覆寫上限）。
  assert(
    feed.calls.filter((c) => c.fn === "reserve_practice_circle_post").length <=
      4,
  );
  assert(
    feed.calls.filter((c) => c.fn === "reserve_practice_circle_thread")
      .length <= 4,
  );

  const single = await call(
    "practice_circle_thread",
    {
      postKey: `c:pb_001:${TODAY}:0`,
    },
    { ...BASIC, generation: true },
    (supabase) => ({
      generation: generationDeps(supabase, generationModel()),
    }),
  );
  assertEquals(single.status, 200);
  assert(single.calls.some((c) => c.fn === "reserve_practice_circle_thread"));
});

Deno.test("爆文串的演員規則傳得下去：V11 的題材是 D13，審稿照樣套 D02 的規則", async () => {
  assertEquals(V11.topicTag, "D13");
  const model = generationModel();
  const res = await call(
    "practice_circle_thread",
    {
      postKey: String(V11_ROW.post_key),
    },
    { circlePosts: [V11_ROW], herPosts: [], generation: true },
    (supabase) => ({
      generation: generationDeps(supabase, model),
    }),
  );
  assertEquals(res.status, 200);
  const review = model.calls.find((c) => c.kind === "review");
  assert(review, "爆文串要審稿");
  assert(review.args.messages[1].content.includes("不可以寫：歧視字眼與貶稱"));
});

Deno.test("全域生成的旗標關（generation 是 null）：單串、個人頁也只讀不補", async () => {
  const single = await call("practice_circle_thread", {
    postKey: `c:pb_001:${TODAY}:0`,
  }, { ...BASIC, generation: true });
  assert(!single.calls.some((c) => c.fn.startsWith("reserve_practice_circle")));
});

Deno.test("單串超過 7 天：照樣讀得到，但不再替它生成", async () => {
  const oldRow = circleRow({
    author: "pb_001",
    date: addDaysToIsoDate(TODAY, -8),
    hour: 9,
    topic: "D12",
  });
  const res = await call(
    "practice_circle_thread",
    {
      postKey: String(oldRow.post_key),
    },
    { circlePosts: [oldRow], herPosts: [], generation: true },
    (supabase) => ({
      generation: generationDeps(supabase, generationModel()),
    }),
  );
  assertEquals(res.status, 200);
  assert(!res.calls.some((c) => c.fn.startsWith("reserve_practice_circle")));
});

Deno.test("背景補串：沒有注入 waitUntil 時用 EdgeRuntime.waitUntil；爆文的長串放不進請求內的死線，交給背景補完", async () => {
  const tasks: Promise<void>[] = [];
  const g = globalThis as unknown as { EdgeRuntime?: unknown };
  const previous = g.EdgeRuntime;
  g.EdgeRuntime = { waitUntil: (task: Promise<void>) => tasks.push(task) };
  try {
    for (
      const mode of ["practice_circle_feed", "practice_circle_thread"] as const
    ) {
      tasks.length = 0;
      const model = generationModel();
      const res = await call(
        mode,
        mode === "practice_circle_feed"
          ? {}
          : { postKey: String(V11_ROW.post_key) },
        { circlePosts: [V11_ROW], herPosts: [], generation: true },
        (supabase) => ({
          // 用正式的時間預算：爆文第一波 10–16 則要 9 秒以上，請求內給 2 秒放不下。
          generation: generationDeps(supabase, model, {
            timeBudget: undefined,
          }),
          requestDeadlineMs: 2_000,
        }),
      );
      assertEquals(res.status, 200, mode);
      assertEquals(tasks.length, 1, `${mode} 要排背景`);
      await Promise.all(tasks);
      // 只生成一次，而且是背景那次：給模型的逾時超過請求內的 2 秒。
      const threadCalls = model.calls.filter((c) => c.kind === "thread");
      assertEquals(threadCalls.length, 1, `${mode} 背景補了爆文的串`);
      assert(threadCalls[0].args.timeoutMs > 2_000, mode);
    }
  } finally {
    g.EdgeRuntime = previous;
  }
});

// ── 預審突變補強 ──────────────────────────────────────────────────────────

Deno.test("撈到 40 則上限、前面幾乎都看不到時：比撈到的最舊那則還舊的她的貼文先不放，翻頁照樣不跳漏", async () => {
  // 她昨晚的一則貼文；生活圈貼文排在它前後：最新的 40 則只有第 1 則看得到（其餘是
  // 沒開的 D06），而且都比她那則新；第 41 則（看得到）比她新、但沒撈到。少了上限
  // 的處理，第一頁會把她那則放進來、游標停在她那裡，第 41 則就永遠看不到。
  const yesterday = addDaysToIsoDate(TODAY, -1);
  const herAt = momentPostedAtFor({
    profileId: DRAWN,
    isoDate: yesterday,
    slot: 0,
    dayPart: "evening",
  }).getTime();
  const at = (i: number) =>
    i < 40
      ? herAt + (40 - i) * 10 * 60_000 + 5 * 60_000
      : i === 40
      ? herAt + 2 * 60_000
      : herAt - (i - 40) * 10 * 60_000;
  const posts: Row[] = [];
  for (let i = 0; i < 45; i++) {
    const postedAt = new Date(at(i));
    const date = new Date(postedAt.getTime() + 8 * 3_600_000).toISOString()
      .slice(0, 10);
    posts.push({
      ...circleRow({
        author: CIRCLE_PASSERSBY[i].id,
        date,
        hour: 9,
        topic: i === 0 || i >= 40 ? "D12" : "D06",
      }),
      posted_at: postedAt.toISOString(),
    });
  }
  assert(posts.every((r) => Date.parse(String(r.posted_at)) <= NOW.getTime()));
  const options: FakeOptions = {
    circlePosts: posts,
    herPosts: [herRow(DRAWN, yesterday, 0, "evening")],
  };
  const keys = await walkFeed("for_you", options);
  assertEquals(keys.length, new Set(keys).size);
  assertEquals(
    new Set(keys),
    new Set([
      ...posts.filter((r) => r.topic_tag === "D12").map((r) =>
        String(r.post_key)
      ),
      `g:${DRAWN}:${yesterday}:0`,
    ]),
  );
});

Deno.test("任何一邊讀不到就回錯誤：第一頁、翻頁、追蹤中都一樣；話題篩選不讀她的貼文，照樣回（Bruce 選定，PR-5 預審 P2）", async () => {
  const failing = (fn: string, options: FakeOptions) => {
    const fake = fakeSupabase(options);
    const rpc = fake.client.rpc.bind(fake.client);
    (fake.client as unknown as { rpc: unknown }).rpc = (
      name: string,
      params: Row,
    ) =>
      name === fn
        ? Promise.resolve({ data: null, error: { message: "boom" } })
        : rpc(name, params);
    return fake.client;
  };
  const feed = (body: Row, supabase: CircleHandlerSupabase) =>
    handlePracticeCircle({
      mode: "practice_circle_feed",
      body,
      userId: USER,
      now: NOW,
      deps: deps(supabase),
    });
  const options = {
    circlePosts: weekOfCirclePosts(),
    herPosts: weekOfHerPosts(),
    drawn: DRAWN_THREE,
  };
  // 第一頁：生活圈貼文讀不到（她的貼文多到一頁放不下也一樣）。
  const circleDown = await feed(
    {},
    failing("list_practice_circle_posts", options),
  );
  assertEquals(circleDown.status, 500);
  assertEquals(circleDown.body, { error: "practice_circle_failed" });
  // 翻頁：她的貼文讀不到（生活圈貼文多到一頁放不下）。
  const first = await call("practice_circle_feed", {}, options);
  assertEquals(first.status, 200);
  assert(first.json.nextCursor, "都讀得到時照常給游標");
  const herDown = await feed(
    { cursor: first.json.nextCursor },
    failing("list_practice_moment_posts", options),
  );
  assertEquals(herDown.status, 500);
  // 追蹤中：她的貼文是唯一的來源，讀不到不能回「沒有動態」。
  const followingDown = await feed(
    { tab: "following", cursor: first.json.nextCursor },
    failing("list_practice_moment_posts", options),
  );
  assertEquals(followingDown.status, 500);
  // 話題篩選：本來就不讀她的貼文，她的貼文讀不到也照樣回。
  const topic = await feed(
    { topic: "D12" },
    failing("list_practice_moment_posts", options),
  );
  assertEquals(topic.status, 200);
});

Deno.test("串的狀態：第一波規劃 0 則的串一開始就是 ready；該有留言、還沒生成的是 pending", async () => {
  const plannedOf = (row: Row) => {
    const target = {
      postKey: String(row.post_key),
      kind: "passerby" as const,
      authorId: String(row.author_id),
      topicTag: row.topic_tag as "D12",
      format: "F02" as const,
      threadRules: [],
    };
    return circleThreadWaveSize(target, circleThreadHeat(target), 0);
  };
  const zero: Row[] = [];
  const some: Row[] = [];
  for (const [i, passerby] of CIRCLE_PASSERSBY.entries()) {
    for (let d = 0; d < 7 && zero.length < 3; d++) {
      const row = circleRow({
        author: passerby.id,
        date: addDaysToIsoDate(TODAY, -d),
        slot: i % 2,
        hour: 8 + (i % 12),
        topic: "D12",
      });
      (plannedOf(row) === 0 ? zero : some).push(row);
    }
  }
  assert(zero.length >= 3 && some.length >= 3, `${zero.length} ${some.length}`);
  const rows = [...zero.slice(0, 3), ...some.slice(0, 3)];
  const res = await call("practice_circle_feed", {}, {
    circlePosts: rows,
    herPosts: [],
  });
  const statuses = new Map<string, string>(
    res.json.items.map((i: { key: string; thread: { status: string } }) => [
      i.key,
      i.thread.status,
    ]),
  );
  assertEquals(statuses.size, 6);
  for (const row of zero.slice(0, 3)) {
    assertEquals(statuses.get(String(row.post_key)), "ready");
  }
  for (const row of some.slice(0, 3)) {
    assertEquals(statuses.get(String(row.post_key)), "pending");
  }
});

Deno.test("個人頁貼文：還沒到時間的她的貼文不列", async () => {
  const res = await call("practice_circle_profile", { authorId: DRAWN }, {
    herPosts: [
      herRow(DRAWN, TODAY, 0),
      herRow(DRAWN, addDaysToIsoDate(TODAY, 1), 0),
    ],
  });
  assertEquals(res.json.items.map((i: { key: string }) => i.key), [
    `g:${DRAWN}:${TODAY}:0`,
  ]);
});

Deno.test("她的貼文串用「人生與心情」（D23）當題材生成", async () => {
  const model = generationModel();
  const res = await call(
    "practice_circle_thread",
    {
      postKey: `g:${DRAWN}:${TODAY}:0`,
    },
    { herPosts: [herRow(DRAWN)], generation: true },
    (supabase) => ({
      generation: generationDeps(supabase, model),
    }),
  );
  assertEquals(res.status, 200);
  const thread = model.calls.find((c) => c.kind === "thread");
  assert(thread, "她的串要生成");
  assert(
    thread.args.messages[1].content.includes(
      `題材：${circleDomain("D23").name}`,
    ),
  );
});

// ── #137 主審第 1 輪 ──────────────────────────────────────────────────────

Deno.test("只讀登入者自己抽到的：別的使用者抽到的她，這位看不到（feed、單串、個人頁）", async () => {
  const options: FakeOptions = { ...BASIC, drawn: [DRAWN] };
  const feed = await call("practice_circle_feed", {}, options);
  assert(
    !feed.json.items.some((i: { key: string }) => i.key.includes(UNDRAWN)),
  );
  const single = await call("practice_circle_thread", {
    postKey: `g:${UNDRAWN}:${TODAY}:0`,
  }, options);
  assertEquals(single.status, 404);
  const profile = await call("practice_circle_profile", {
    authorId: UNDRAWN,
  }, options);
  assertEquals(profile.status, 404);
});

/** 140 則生活圈貼文（7 天內）；pb_009 在最新的 25 則底下各留一則。 */
function repliesFixture(): FakeOptions {
  const posts: Row[] = [];
  const threads: Row[] = [];
  for (let i = 0; i < 140; i++) {
    const postedAt = new Date(NOW.getTime() - (i + 1) * 30 * 60_000);
    const date = new Date(postedAt.getTime() + 8 * 3_600_000).toISOString()
      .slice(0, 10);
    const row: Row = {
      ...circleRow({
        author: CIRCLE_PASSERSBY[10 + (i % 70)].id,
        date,
        hour: 9,
        topic: "D12",
      }),
      posted_at: postedAt.toISOString(),
    };
    posts.push(row);
    if (i < 25) {
      threads.push(threadRow(String(row.post_key), 0, [
        {
          n: 1,
          parent_n: null,
          author_kind: "passerby",
          author_id: "pb_002",
          body: "開頭",
          offset_min: 5,
        },
        {
          n: 2,
          parent_n: 1,
          author_kind: "passerby",
          author_id: "pb_009",
          body: `第 ${i} 則回覆`,
          offset_min: 10,
        },
      ]));
    }
  }
  return { circlePosts: posts, threads, herPosts: [] };
}

/** 讓某支 RPC 的第 n 次呼叫失敗。 */
async function callFailing(
  body: Row,
  options: FakeOptions,
  fn: string,
  nth: number,
) {
  const fake = fakeSupabase(options);
  const rpc = fake.client.rpc.bind(fake.client);
  let seen = 0;
  (fake.client as unknown as { rpc: unknown }).rpc = (
    name: string,
    params: Row,
  ) => {
    if (name === fn && ++seen === nth) {
      fake.calls.push({ fn: name, params });
      return Promise.resolve({ data: null, error: { message: "boom" } });
    }
    return rpc(name, params);
  };
  const result = await handlePracticeCircle({
    mode: "practice_circle_profile",
    body,
    userId: USER,
    now: NOW,
    deps: deps(fake.client),
  });
  // deno-lint-ignore no-explicit-any
  return { ...result, json: result.body as any, calls: fake.calls };
}

Deno.test("回覆分頁讀到一半失敗就回錯誤：她的貼文、某一頁生活圈貼文、某一塊串讀不到都一樣（Bruce 選定，PR-5 預審 P2）", async () => {
  const body = { authorId: "pb_009", tab: "replies" };
  const ok = await call("practice_circle_profile", body, repliesFixture());
  assertEquals(ok.json.items.length, 20);
  assert(ok.json.nextCursor, "全部讀到時要有游標");
  for (
    const [fn, nth] of [
      ["list_practice_moment_posts", 1],
      ["list_practice_circle_posts", 2],
      ["list_practice_circle_threads", 2],
    ] as const
  ) {
    const res = await callFailing(body, repliesFixture(), fn, nth);
    assertEquals(res.status, 500, `${fn} 讀不到時回錯誤`);
    assertEquals(res.json, { error: "practice_circle_failed" }, fn);
    assert(res.calls.filter((c) => c.fn === fn).length >= nth, fn);
  }
});

Deno.test("單串照鍵只讀那一天：作者前面已經有 100 則以上更新的貼文也找得到", async () => {
  const target = circleRow({
    author: "pb_001",
    date: addDaysToIsoDate(TODAY, -60),
    hour: 9,
    topic: "D12",
  });
  const newer: Row[] = [];
  for (let d = -60; d <= 0; d++) {
    for (const slot of [0, 1]) {
      if (d === -60 && slot === 0) continue;
      newer.push(circleRow({
        author: "pb_001",
        date: addDaysToIsoDate(TODAY, d),
        slot,
        hour: 10 + slot,
        topic: "D12",
      }));
    }
  }
  assert(newer.length > 100);
  const res = await call("practice_circle_thread", {
    postKey: String(target.post_key),
  }, { circlePosts: [target, ...newer], herPosts: [] });
  assertEquals(res.status, 200);
  assertEquals(res.json.post.key, target.post_key);
  const read = res.calls.find((c) => c.fn === "list_practice_circle_posts")!;
  assertEquals(read.params.p_since, addDaysToIsoDate(TODAY, -60));
  assertEquals(
    read.params.p_until,
    new Date(
      Date.parse(`${addDaysToIsoDate(TODAY, -59)}T00:00:00+08:00`) - 1,
    ).toISOString(),
    "只讀那一個台北日",
  );
});

Deno.test("單串的早期鍵：生活圈只查那一天、找不到 404；她的超過 14 天直接 404，不讀歷史；還沒到時間的她的貼文 404", async () => {
  const circle = await call("practice_circle_thread", {
    postKey: "c:pb_001:2025-01-01:0",
  }, BASIC);
  assertEquals(circle.status, 404);
  const read = circle.calls.find((c) => c.fn === "list_practice_circle_posts")!;
  assertEquals(read.params.p_since, "2025-01-01");
  assertEquals(read.params.p_until, "2025-01-01T15:59:59.999Z");
  assertEquals(read.params.p_limit, 2);

  const her = await call("practice_circle_thread", {
    postKey: `g:${DRAWN}:2025-01-01:0`,
  }, BASIC);
  assertEquals(her.status, 404);
  assert(!her.calls.some((c) => c.fn === "list_practice_moment_posts"));

  const tomorrow = addDaysToIsoDate(TODAY, 1);
  const future = await call("practice_circle_thread", {
    postKey: `g:${DRAWN}:${tomorrow}:0`,
  }, { herPosts: [herRow(DRAWN, tomorrow, 0)] });
  assertEquals(future.status, 404);
});

Deno.test("同一個請求共用停止狀態：貼文那一批已經超支，請求內的串與背景都不再打模型", async () => {
  const model = generationModel();
  const tasks: Promise<void>[] = [];
  const res = await call("practice_circle_feed", {}, {
    ...BASIC,
    generation: true,
  }, (supabase) => ({
    generation: generationDeps(supabase, model, {
      // 假 DB 的記帳每筆回 0.001：第一筆就跨過 0.0005 的預算。
      config: config({ enabled: true, costBudgetUsd: 0.0005 }),
    }),
    waitUntil: (task) => tasks.push(task),
  }));
  assertEquals(res.status, 200);
  assert(model.calls.some((c) => c.kind === "post"), "貼文照常生成");
  assertEquals(model.calls.filter((c) => c.kind === "thread").length, 0);
  assertEquals(tasks.length, 0, "已經超支就不排背景");
});

// ── 按讚（PR-7）────────────────────────────────────────────────────────────

const LIKES_ON: Partial<CircleHandlerDeps> = { likesEnabled: true };
const NODE = "0b9f6a2e-4c1d-4e8a-9f3b-5d6c7e8f9a0b";
const M2_CALLS = [
  "list_practice_circle_likes",
  "set_practice_circle_like",
  "list_practice_circle_branch",
  "insert_practice_circle_user_reply",
  "increment_model_usage",
  "get_practice_circle_user_state",
  "set_practice_circle_mute",
  "insert_practice_circle_report",
];

/** 假 handler 的呼叫紀錄（資料庫讀寫、RPC、模型呼叫、事件），比對兩次請求走的路是否一樣。 */
function handlerTrace(state: ReturnType<typeof makeFake>["state"]) {
  const { backgroundTasks: _tasks, ...rest } = state;
  return rest;
}

Deno.test('handler：MOMENT_CIRCLE_LIKES_ENABLED 只有 "true" 才開按讚；其他值 features 沒有 likes，按讚的請求跟還沒有這個 mode 時逐位元組一樣', async () => {
  const likeBody = {
    mode: "practice_circle_like",
    targetKey: `c:pb_001:${TODAY}:0`,
    targetKind: "post",
    liked: true,
  };
  // 基準：不存在的 mode 走的路，就是合併按讚之前 main 對 practice_circle_like 走的路
  // （validateRequest → 400 invalid_mode）（#148 主審 P2）。
  const unknownBody = { ...likeBody, mode: "practice_circle_no_such_mode" };
  for (const flag of [undefined, "", "1", "TRUE", " true", "false"]) {
    const env = { MOMENT_CIRCLE_ENABLED: "true", MOMENT_CIRCLE_LIKES_ENABLED: flag };
    const feed = await run({ env, drawEvents: [] }, { mode: "practice_circle_feed" });
    assertEquals(
      feed.json.features,
      { circle: true, replies: false, dmQuote: false },
      `${String(flag)}：關著時跟 PR-4c 逐位元組一樣，不多出 likes`,
    );
    const liked = makeFake({ env, drawEvents: [] });
    const likedResponse = await liked.handler(makeRequest(likeBody));
    const base = makeFake({ env, drawEvents: [] });
    const baseResponse = await base.handler(makeRequest(unknownBody));
    assertEquals(
      [likedResponse.status, await likedResponse.text()],
      [400, '{"error":"invalid_mode"}'],
      String(flag),
    );
    assertEquals([baseResponse.status, await baseResponse.text()], [400, '{"error":"invalid_mode"}']);
    assertEquals(
      handlerTrace(liked.state),
      handlerTrace(base.state),
      `${String(flag)}：資料庫、RPC 與模型的呼叫也跟基準一樣`,
    );
    assert(!liked.state.rpcCalls.some((c) => M2_CALLS.includes(c.fn)), String(flag));
  }
  // 兩個旗標都開：按讚真的進到 like()（先算限流），不是 400 invalid_mode（預審 P3）。
  const bothOn = makeFake({
    env: { MOMENT_CIRCLE_ENABLED: "true", MOMENT_CIRCLE_LIKES_ENABLED: "true" },
    drawEvents: [],
  });
  const bothOnResponse = await bothOn.handler(makeRequest(likeBody));
  assert(bothOnResponse.status !== 400, `兩個都開時不走原本的驗證（${bothOnResponse.status}）`);
  assert((await bothOnResponse.text()) !== '{"error":"invalid_mode"}');
  assert(bothOn.state.rpcCalls.some((c) => c.fn === "increment_model_usage"), "按讚先算限流");
  // 生活圈關著、按讚開著：生活圈整個不進來，照舊 400，跟基準一樣。
  for (const circle of [undefined, "false"]) {
    const env = { MOMENT_CIRCLE_ENABLED: circle, MOMENT_CIRCLE_LIKES_ENABLED: "true" };
    const liked = makeFake({ env, drawEvents: [] });
    const likedResponse = await liked.handler(makeRequest(likeBody));
    const base = makeFake({ env, drawEvents: [] });
    await base.handler(makeRequest(unknownBody));
    assertEquals(
      [likedResponse.status, await likedResponse.text()],
      [400, '{"error":"invalid_mode"}'],
      String(circle),
    );
    assertEquals(handlerTrace(liked.state), handlerTrace(base.state), String(circle));
  }
  const on = await run({
    env: { MOMENT_CIRCLE_ENABLED: "true", MOMENT_CIRCLE_LIKES_ENABLED: "true" },
    drawEvents: [],
  }, { mode: "practice_circle_feed" });
  assertEquals(on.json.features.likes, true);
});

Deno.test("按讚的旗標關著：likedByMe 一律 false、不讀 M2；按讚 mode 回 404，什麼都不讀不寫", async () => {
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    likedKeys: [POST_KEY, `${POST_KEY}#w0.1`],
  };
  const feed = await call("practice_circle_feed", {}, options);
  const item = feed.json.items.find((i: { key: string }) => i.key === POST_KEY);
  assertEquals(item.likedByMe, false);
  assert(!("canLike" in item), "關著時沒有 canLike");
  assert(!("likes" in feed.json.features), "關著時沒有 features.likes");
  assert(item.thread.preview.every((c: { likedByMe: boolean }) => !c.likedByMe));
  assert(!feed.calls.some((c) => M2_CALLS.includes(c.fn)));
  const liked = await call("practice_circle_like", {
    targetKey: POST_KEY,
    targetKind: "post",
    liked: true,
  }, options);
  assertEquals([liked.status, liked.json.error], [
    404,
    "practice_circle_likes_unavailable",
  ]);
  assertEquals(liked.calls, []);
});

Deno.test("旗標開著：feed 標出他按過讚的貼文與預覽留言，讚數加上他自己那一個；只讀他自己的、一次讀完", async () => {
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    likedKeys: [POST_KEY, `${POST_KEY}#w0.1`],
  };
  const off = await call("practice_circle_feed", {}, options);
  const on = await call("practice_circle_feed", {}, options, LIKES_ON);
  assertEquals(on.json.features.likes, true);
  assert(
    on.json.items.every((i: { canLike: boolean }) => i.canLike === true),
    "feed 的每一則都在 7 天內，都收按讚",
  );
  const before = off.json.items.find((i: { key: string }) => i.key === POST_KEY);
  const after = on.json.items.find((i: { key: string }) => i.key === POST_KEY);
  assertEquals([after.likedByMe, after.counts.likes], [
    true,
    before.counts.likes + 1,
  ]);
  const commentKey = `${POST_KEY}#w0.1`;
  const previewBefore = before.thread.preview.find((c: { key: string }) =>
    c.key === commentKey
  );
  const previewAfter = after.thread.preview.find((c: { key: string }) =>
    c.key === commentKey
  );
  assertEquals([previewAfter.likedByMe, previewAfter.likes], [
    true,
    previewBefore.likes + 1,
  ]);
  const other = on.json.items.find((i: { key: string }) =>
    i.key === `c:pb_002:${TODAY}:0`
  );
  assertEquals(other.likedByMe, false);
  const reads = on.calls.filter((c) => c.fn === "list_practice_circle_likes");
  assertEquals(reads.length, 1);
  assertEquals(reads[0].params.p_user_id, USER);
  const keys = reads[0].params.p_target_keys as string[];
  assert(keys.includes(POST_KEY) && keys.includes(commentKey));
  assertEquals(new Set(keys).size, keys.length, "鍵不重複");
});

Deno.test("旗標開著但讀不到按讚：照預設值回整頁，不擋", async () => {
  const options: FakeOptions = {
    ...BASIC,
    likedKeys: [POST_KEY],
    likesReadError: true,
  };
  const off = await call("practice_circle_feed", {}, options);
  const on = await call("practice_circle_feed", {}, options, LIKES_ON);
  assertEquals(on.status, 200);
  assertEquals(
    on.json.items.map((i: { key: string; likedByMe: boolean; counts: { likes: number } }) => [i.key, i.likedByMe, i.counts.likes]),
    off.json.items.map((i: { key: string; counts: { likes: number } }) => [i.key, false, i.counts.likes]),
  );
});

Deno.test("likedByMe 的讀取過了期限：照預設值回整頁、不等它；查詢支援取消時真的取消（動態、串詳情、個人頁）", async () => {
  const reads = [
    ["practice_circle_feed", {}],
    ["practice_circle_thread", { postKey: POST_KEY }],
    ["practice_circle_profile", { authorId: "pb_001" }],
    ["practice_circle_profile", { authorId: "pb_003", tab: "replies" }],
  ] as const;
  for (const [mode, body] of reads) {
    for (const honorsAbort of [false, true]) {
      const label = `${mode}／${honorsAbort ? "支援取消" : "不支援取消"}`;
      let release!: () => void;
      const stall: LikesStall = {
        release: new Promise<void>((resolve) => {
          release = resolve;
        }),
        honorsAbort,
        aborted: false,
      };
      // 卡住的讀取 1 秒後才放行：沒有期限的話這一頁會等到那時候。
      const releaseTimer = setTimeout(() => release(), 1_000);
      const base: FakeOptions = {
        ...BASIC,
        threads: [threadRow(POST_KEY, 0, COMMENTS)],
      };
      const started = Date.now();
      const slow = await call(
        mode,
        body,
        { ...base, likedKeys: [POST_KEY], likesReadStall: stall },
        { ...LIKES_ON, likesReadDeadlineMs: 20 },
      );
      const elapsed = Date.now() - started;
      clearTimeout(releaseTimer);
      release();
      assertEquals(slow.status, 200, label);
      assert(elapsed < 800, `${label}：沒有等卡住的讀取（${elapsed}ms）`);
      assertEquals(stall.aborted, honorsAbort, `${label}：期限到了就取消`);
      // 照預設值：跟他一個讚都沒按過時的回應一模一樣。
      const none = await call(mode, body, { ...base, likedKeys: [] }, LIKES_ON);
      assertEquals(slow.json, none.json, label);
    }
  }
});

Deno.test("旗標開著：單串的貼文、留言、串預覽都標出他按過的讚；個人頁兩個分頁也是", async () => {
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    likedKeys: [POST_KEY, `${POST_KEY}#w0.1`, `${POST_KEY}#w0.2`],
  };
  const thread = await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    options,
    LIKES_ON,
  );
  assertEquals(thread.json.post.likedByMe, true);
  assertEquals(thread.json.features.likes, true);
  assertEquals(
    thread.json.comments.map((c: { n: number; likedByMe: boolean }) => [c.n, c.likedByMe]),
    [[1, true], [2, true]],
  );
  assert(
    thread.json.post.thread.preview.every((c: { likedByMe: boolean }) => c.likedByMe),
  );
  const posts = await call(
    "practice_circle_profile",
    { authorId: "pb_001" },
    options,
    LIKES_ON,
  );
  assertEquals(
    posts.json.items.find((i: { key: string }) => i.key === POST_KEY).likedByMe,
    true,
  );
  const replies = await call(
    "practice_circle_profile",
    { authorId: "pb_002", tab: "replies" },
    options,
    LIKES_ON,
  );
  assertEquals(
    replies.json.items.map((i: { comment: { key: string; likedByMe: boolean } }) => [i.comment.key, i.comment.likedByMe]),
    [[`${POST_KEY}#w0.1`, true]],
  );
});

Deno.test("按讚：看得到、7 天內的貼文照寫，回 {liked, changed}；先計限流（scope 與上限照常數），再讀、再寫", async () => {
  const ok = await call("practice_circle_like", {
    targetKey: POST_KEY,
    targetKind: "post",
    liked: true,
  }, BASIC, LIKES_ON);
  assertEquals([ok.status, ok.json], [200, { liked: true, changed: true, capped: false }]);
  const order = ok.calls.map((c) => c.fn);
  const rate = order.indexOf("increment_model_usage");
  const read = order.indexOf("list_practice_circle_posts");
  const write = order.indexOf("set_practice_circle_like");
  assert(rate >= 0 && rate < read && read < write, order.join(","));
  assertEquals(ok.calls[rate].params, {
    p_user_id: USER,
    p_scope: "practice_circle_like",
    p_minute_limit: 30,
    p_daily_limit: 1000,
  });
  assertEquals(ok.calls[write].params, {
    p_user_id: USER,
    p_target_key: POST_KEY,
    p_target_kind: "post",
    p_liked: true,
  });
  const her = await call("practice_circle_like", {
    targetKey: `g:${DRAWN}:${TODAY}:0`,
    targetKind: "post",
    liked: true,
  }, BASIC, LIKES_ON);
  assertEquals(her.status, 200);
});

Deno.test("按讚：格式不對回 400，什麼都不讀不寫", async () => {
  const bodies: Row[] = [
    {},
    { targetKey: POST_KEY, targetKind: "post" },
    { targetKey: POST_KEY, targetKind: "post", liked: "true" },
    { targetKey: POST_KEY, targetKind: "share", liked: true },
    { targetKey: "c:pb_001:2026-02-30:0", targetKind: "post", liked: true },
    { targetKey: "c:pb_1:2026-12-10:0", targetKind: "post", liked: true },
    { targetKey: `${POST_KEY}#w0.01`, targetKind: "comment", liked: true },
    { targetKey: `${POST_KEY}#w3.1`, targetKind: "comment", liked: true },
    { targetKey: `${POST_KEY}#X#w0.1`, targetKind: "comment", liked: true },
    { targetKey: POST_KEY, targetKind: "comment", liked: true },
    { targetKey: `u:${NODE}`, targetKind: "reply", liked: true },
    { targetKey: `u:${NODE.toUpperCase()}`, targetKind: "reply", liked: false },
    { targetKey: `u:${NODE}`, targetKind: "reply", liked: true, postKey: "nope" },
  ];
  for (const body of bodies) {
    const res = await call("practice_circle_like", body, BASIC, LIKES_ON);
    assertEquals(res.status, 400, JSON.stringify(body));
    assertEquals(res.json.error, "invalid_like_request");
    assertEquals(res.calls, [], JSON.stringify(body));
  }
});

Deno.test("按讚：看不到的不收——超過 7 天、沒抽到的她、沒開的領域、還沒到時間或不存在的留言、別串或不是回覆的節點", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const options: FakeOptions = {
    ...BASIC,
    circlePosts: [
      ...BASIC.circlePosts!,
      circleRow({ author: "pb_006", date: eighthDay, hour: 9, topic: "D12" }),
    ],
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    branchRows: [
      { id: NODE, post_key: POST_KEY, author_kind: "passerby", action: "reply" },
      {
        id: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
        post_key: POST_KEY,
        author_kind: "passerby",
        action: "like",
      },
    ],
  };
  const hidden: Row[] = [
    { targetKey: `c:pb_006:${eighthDay}:0`, targetKind: "post" },
    { targetKey: `g:${UNDRAWN}:${TODAY}:0`, targetKind: "post" },
    { targetKey: `c:pb_003:${TODAY}:0`, targetKind: "post" },
    { targetKey: `${POST_KEY}#w0.3`, targetKind: "comment" },
    { targetKey: `${POST_KEY}#w0.9`, targetKind: "comment" },
    {
      targetKey: `u:${NODE}`,
      targetKind: "reply",
      postKey: `c:pb_002:${TODAY}:0`,
    },
    {
      targetKey: "u:1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
      targetKind: "reply",
      postKey: POST_KEY,
    },
  ];
  for (const body of hidden) {
    const res = await call(
      "practice_circle_like",
      { ...body, liked: true },
      options,
      LIKES_ON,
    );
    assertEquals([res.status, res.json.error], [404, "target_not_found"], JSON.stringify(body));
    assert(
      !res.calls.some((c) => c.fn === "set_practice_circle_like"),
      JSON.stringify(body),
    );
  }
  for (
    const body of [
      { targetKey: `${POST_KEY}#w0.1`, targetKind: "comment" },
      { targetKey: `u:${NODE}`, targetKind: "reply", postKey: POST_KEY },
      { targetKey: `c:pb_005:${TODAY}:0`, targetKind: "post" },
    ]
  ) {
    const res = await call(
      "practice_circle_like",
      { ...body, liked: true },
      options,
      LIKES_ON,
    );
    assertEquals(res.status, 200, JSON.stringify(body));
    const write = res.calls.find((c) => c.fn === "set_practice_circle_like");
    assertEquals(write?.params, {
      p_user_id: USER,
      p_target_key: body.targetKey,
      p_target_kind: body.targetKind,
      p_liked: true,
    }, "寫進 DB 的是這一個對象與它的種類");
  }
});

Deno.test("取消讚不看對象：不讀貼文也不讀串，計完限流就寫；分支節點可以不帶 postKey", async () => {
  for (
    const body of [
      { targetKey: "c:pb_006:2026-10-01:0", targetKind: "post" },
      { targetKey: `g:${UNDRAWN}:${TODAY}:0#w0.1`, targetKind: "comment" },
      { targetKey: `u:${NODE}`, targetKind: "reply" },
    ]
  ) {
    const res = await call(
      "practice_circle_like",
      { ...body, liked: false },
      BASIC,
      LIKES_ON,
    );
    assertEquals([res.status, res.json], [200, { liked: false, changed: true, capped: false }]);
    assertEquals(res.calls.map((c) => c.fn), [
      "increment_model_usage",
      "set_practice_circle_like",
    ]);
    assertEquals(res.calls[1].params.p_target_kind, body.targetKind);
  }
});

Deno.test("按讚：DB 的結果照實轉成回應（找不到 404、每日上限 200 capped、錯誤與看不懂的結果 500）", async () => {
  const body = { targetKey: POST_KEY, targetKind: "post", liked: true };
  const notFound = await call("practice_circle_like", body, {
    ...BASIC,
    setLikeRow: { liked: false, changed: false, outcome: "target_not_found" },
  }, LIKES_ON);
  assertEquals([notFound.status, notFound.json.error], [404, "target_not_found"]);
  const cap = await call("practice_circle_like", body, {
    ...BASIC,
    setLikeRow: { liked: false, changed: false, outcome: "cap_reached" },
  }, LIKES_ON);
  // 不用 429：App 的 practice-chat 把 MODEL_RATE_LIMITED 以外的 429 都當成訂閱額度用完。
  assertEquals([cap.status, cap.json], [
    200,
    { liked: false, changed: false, capped: true },
  ]);
  const failed = await call("practice_circle_like", body, {
    ...BASIC,
    setLikeError: true,
  }, LIKES_ON);
  assertEquals([failed.status, failed.json.error], [500, "practice_circle_failed"]);
  const odd = await call("practice_circle_like", body, {
    ...BASIC,
    setLikeRow: { liked: true, changed: true, outcome: "surprise" },
  }, LIKES_ON);
  assertEquals(odd.status, 500);
  const again = await call("practice_circle_like", body, {
    ...BASIC,
    setLikeRow: { liked: true, changed: false, outcome: null },
  }, LIKES_ON);
  assertEquals([again.status, again.json], [200, { liked: true, changed: false, capped: false }]);
});

Deno.test("按讚的限流：超過就 429（不讀不寫）；計數表壞掉照常寫", async () => {
  const body = { targetKey: POST_KEY, targetKind: "post", liked: true };
  for (const [message, reason] of [["MODEL_RATE_LIMITED_MINUTE", "一分鐘"], ["MODEL_RATE_LIMITED_DAILY", "明天"]]) {
    const limited = await call("practice_circle_like", body, {
      ...BASIC,
      rateLimitError: `ERROR: ${message}`,
    }, LIKES_ON);
    assertEquals([limited.status, limited.json.code], [429, "MODEL_RATE_LIMITED"]);
    assert(String(limited.json.message).includes(reason));
    assertEquals(limited.calls.map((c) => c.fn), ["increment_model_usage"]);
  }
  const broken = await call("practice_circle_like", body, {
    ...BASIC,
    rateLimitError: "connection reset",
  }, LIKES_ON);
  assertEquals(broken.status, 200);
  assert(broken.calls.some((c) => c.fn === "set_practice_circle_like"));
});

Deno.test("按讚：剛好跨過 7 天邊界重送，已經按過的回「按過了」不寫；沒按過的照樣 404；讀不到有沒有按過回 500", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const oldKey = `c:pb_006:${eighthDay}:0`;
  const options: FakeOptions = {
    ...BASIC,
    circlePosts: [
      ...BASIC.circlePosts!,
      circleRow({ author: "pb_006", date: eighthDay, hour: 9, topic: "D12" }),
    ],
  };
  const body = { targetKey: oldKey, targetKind: "post", liked: true };
  const retried = await call("practice_circle_like", body, {
    ...options,
    likedKeys: [oldKey],
  }, LIKES_ON);
  assertEquals([retried.status, retried.json], [
    200,
    { liked: true, changed: false, capped: false },
  ]);
  assert(!retried.calls.some((c) => c.fn === "set_practice_circle_like"));
  const fresh = await call("practice_circle_like", body, options, LIKES_ON);
  assertEquals([fresh.status, fresh.json.error], [404, "target_not_found"]);
  const unreadable = await call("practice_circle_like", body, {
    ...options,
    likesReadError: true,
  }, LIKES_ON);
  // 讀不到原本有沒有按：不能說對象不存在（他可能真的按過），照一般的失敗回（#148 主審 P2）。
  assertEquals([unreadable.status, unreadable.json.error], [500, "practice_circle_failed"]);
  assert(!unreadable.calls.some((c) => c.fn === "set_practice_circle_like"), "不寫");
});

Deno.test("按讚：讀不到貼文、串或分支時回 500，絕不跳過檢查直接寫", async () => {
  const cases: Array<[Row, FakeOptions]> = [
    [{ targetKey: POST_KEY, targetKind: "post" }, { circlePostsError: true }],
    [{ targetKey: `${POST_KEY}#w0.1`, targetKind: "comment" }, { threadsError: true }],
    [
      { targetKey: `u:${NODE}`, targetKind: "reply", postKey: POST_KEY },
      { branchError: true },
    ],
  ];
  for (const [body, failure] of cases) {
    const res = await call("practice_circle_like", { ...body, liked: true }, {
      ...BASIC,
      threads: [threadRow(POST_KEY, 0, COMMENTS)],
      branchRows: [
        { id: NODE, post_key: POST_KEY, author_kind: "passerby", action: "reply" },
      ],
      ...failure,
    }, LIKES_ON);
    assertEquals([res.status, res.json.error], [500, "practice_circle_failed"], JSON.stringify(body));
    assert(!res.calls.some((c) => c.fn === "set_practice_circle_like"), JSON.stringify(body));
  }
});

Deno.test("按讚：她第 8 天的貼文、不在名冊的作者、還沒到發文時刻的貼文、停用的爆文都不收", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const options: FakeOptions = {
    ...BASIC,
    herPosts: [...BASIC.herPosts!, herRow(DRAWN, eighthDay)],
    circlePosts: [
      ...BASIC.circlePosts!,
      circleRow({ author: "pb_999", hour: 9, topic: "D12" }),
      {
        ...circleRow({ author: "pb_007", hour: 23, topic: "D12" }),
        posted_at: new Date(`${TODAY}T23:55:00+08:00`).toISOString(),
      },
    ],
  };
  for (
    const key of [
      `g:${DRAWN}:${eighthDay}:0`,
      `c:pb_999:${TODAY}:0`,
      `c:pb_007:${TODAY}:0`,
    ]
  ) {
    const res = await call("practice_circle_like", {
      targetKey: key,
      targetKind: "post",
      liked: true,
    }, options, LIKES_ON);
    assertEquals([res.status, res.json.error], [404, "target_not_found"], key);
  }
  const disabledViral = await call("practice_circle_like", {
    targetKey: `c:pb_005:${TODAY}:0`,
    targetKind: "post",
    liked: true,
  }, options, { ...LIKES_ON, config: config({ disabledViralIds: ["V07"] }) });
  assertEquals(disabledViral.status, 404);
  const herToday = await call("practice_circle_like", {
    targetKey: `g:${DRAWN}:${TODAY}:0`,
    targetKind: "post",
    liked: true,
  }, options, LIKES_ON);
  assertEquals(herToday.status, 200, "她第 1 天的貼文照收");
});

Deno.test("canLike：旗標開著才有；串詳情打開她第 8 天的貼文時是 false，App 不會顯示按不了的讚", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const options: FakeOptions = {
    ...BASIC,
    herPosts: [...BASIC.herPosts!, herRow(DRAWN, eighthDay)],
  };
  const key = `g:${DRAWN}:${eighthDay}:0`;
  const on = await call("practice_circle_thread", { postKey: key }, options, LIKES_ON);
  assertEquals([on.status, on.json.post.canLike], [200, false]);
  const today = await call("practice_circle_thread", {
    postKey: `g:${DRAWN}:${TODAY}:0`,
  }, options, LIKES_ON);
  assertEquals(today.json.post.canLike, true);
  const off = await call("practice_circle_thread", { postKey: key }, options);
  assert(!("canLike" in off.json.post));
});

// ── 留言（PR-7b）──────────────────────────────────────────────────────────

const REPLIES_ON: Partial<CircleHandlerDeps> = { repliesEnabled: true };
const REPLY_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
/** 台北 2026-12-11 00:00：NOW（台北 23:50）的額度重置時刻。 */
const RESETS_AT = "2026-12-10T16:00:00.000Z";
const REPLY_M2_CALLS = [
  "list_practice_circle_branch",
  "insert_practice_circle_user_reply",
];
const AI_PARAM_KEYS = [
  "p_boundary",
  "p_public_hostile",
  "p_ai_action",
  "p_ai_author_kind",
  "p_ai_author_id",
  "p_ai_visible_at",
  "p_ai_depth",
];

/** 送出留言的請求：預設回路人 pb_001 的貼文本身，內文頭尾有空白。 */
function replyBody(overrides: Row = {}): Row {
  return {
    replyId: REPLY_ID,
    postKey: POST_KEY,
    parentKey: POST_KEY,
    body: "  好可愛  ",
    ...overrides,
  };
}

/** 第 n 個測試用的回覆 id（小寫 UUID）。 */
function replyIdOf(n: number): string {
  return `1a2b3c4d-5e6f-4a7b-8c9d-${n.toString(16).padStart(12, "0")}`;
}

function insertOf(calls: Array<{ fn: string; params: Row }>): Row | undefined {
  return calls.find((c) => c.fn === "insert_practice_circle_user_reply")
    ?.params;
}

/** 照純函式的計畫，M2 應該收到的越界標記與 AI 欄位。 */
function aiParamsOf(plan: CircleReplyPlan): Row {
  return {
    p_boundary: plan.boundary,
    p_public_hostile: plan.publicHostile,
    p_ai_action: plan.ai?.action ?? "ignore",
    p_ai_author_kind: plan.ai?.authorKind ?? null,
    p_ai_author_id: plan.ai?.authorId ?? null,
    p_ai_visible_at: plan.ai?.visibleAt ?? null,
    p_ai_depth: plan.ai?.depth ?? null,
  };
}

function aiParamsIn(params: Row | undefined): Row {
  assert(params, "有寫進 M2");
  return Object.fromEntries(AI_PARAM_KEYS.map((k) => [k, params[k]]));
}

const NO_AI = {
  p_ai_action: "ignore",
  p_ai_author_kind: null,
  p_ai_author_id: null,
  p_ai_visible_at: null,
  p_ai_depth: null,
};

/** list_practice_circle_branch 的一列；預設是你回貼文本身的那一則。 */
function branchRow(id: string, overrides: Row = {}): Row {
  return {
    id,
    post_key: POST_KEY,
    parent_ref: POST_KEY,
    author_kind: "user",
    author_id: null,
    body: "我的留言",
    action: null,
    depth: null,
    boundary: false,
    created_at: "2026-12-10T15:00:00Z",
    visible_at: null,
    ...overrides,
  };
}

/** AI 給你的回覆：跟你那一則同一筆交易建立（同一個 created_at）。 */
function aiBranchRow(id: string, parent: Row, overrides: Row = {}): Row {
  return branchRow(id, {
    post_key: parent.post_key,
    parent_ref: `u:${parent.id}`,
    author_kind: "passerby",
    author_id: "pb_001",
    body: "哈哈對啊",
    action: "reply",
    depth: 0,
    created_at: parent.created_at,
    visible_at: "2026-12-10T15:30:00Z",
    ...overrides,
  });
}

/** 分支的一列換成純函式用的形狀（回應者只看種類、作者與深度）。 */
function branchRowView(row: Row): CircleBranchRow {
  return {
    id: String(row.id),
    postKey: String(row.post_key),
    parentRef: String(row.parent_ref),
    authorKind: row.author_kind as CircleBranchRow["authorKind"],
    authorId: row.author_id as string | null,
    body: row.body as string | null,
    action: row.action as CircleBranchRow["action"],
    depth: row.depth as number | null,
    createdAt: new Date(String(row.created_at)).toISOString(),
    visibleAt: row.visible_at === null
      ? null
      : new Date(String(row.visible_at)).toISOString(),
  };
}

function planFor(opts: {
  replyId: string;
  responder: CircleReplyResponder | null;
  herStanding?: CircleHerStanding | null;
  aiRepliesTodayInThread?: number;
  text?: string;
}): CircleReplyPlan {
  return circleReplyPlan({
    userId: USER,
    replyId: opts.replyId,
    text: opts.text ?? "好可愛",
    now: NOW,
    responder: opts.responder,
    herStanding: opts.herStanding ?? null,
    aiRepliesTodayInThread: opts.aiRepliesTodayInThread ?? 0,
  });
}

const PB_001: CircleReplyResponder = {
  kind: "passerby",
  id: "pb_001",
  swapped: false,
  aiRepliesInBranch: 0,
};

Deno.test("留言的旗標關著：留言 mode 回 404，什麼都不讀不寫；格式不對回 400，也什麼都不讀不寫", async () => {
  const off = await call("practice_circle_reply", replyBody(), BASIC);
  assertEquals([off.status, off.json], [
    404,
    { error: "practice_circle_replies_unavailable" },
  ]);
  assertEquals([off.calls, off.selects], [[], []]);
  const bodies: Row[] = [
    {},
    replyBody({ replyId: undefined }),
    replyBody({ replyId: REPLY_ID.toUpperCase() }),
    replyBody({ replyId: "not-a-uuid" }),
    replyBody({ replyId: 7 }),
    replyBody({
      postKey: "c:pb_001:2026-02-30:0",
      parentKey: "c:pb_001:2026-02-30:0",
    }),
    replyBody({ postKey: "nope", parentKey: "nope" }),
    replyBody({ parentKey: undefined }),
    replyBody({ parentKey: `c:pb_002:${TODAY}:0` }),
    replyBody({ parentKey: `c:pb_002:${TODAY}:0#w0.1` }),
    replyBody({ parentKey: `${POST_KEY}#w0.01` }),
    replyBody({ parentKey: `${POST_KEY}#w3.1` }),
    replyBody({ parentKey: `u:${NODE.toUpperCase()}` }),
    replyBody({ body: undefined }),
    replyBody({ body: "" }),
    replyBody({ body: " \n\t　" }),
    replyBody({ body: "字".repeat(141) }),
    replyBody({ body: 42 }),
    replyBody({ body: "有\u0000空字元" }),
    replyBody({ body: "有\u0085控制字元" }),
    replyBody({ body: "落單\uD800的代理字元" }),
  ];
  for (const body of bodies) {
    const res = await call("practice_circle_reply", body, BASIC, REPLIES_ON);
    const label = JSON.stringify(body);
    assertEquals([res.status, res.json], [
      400,
      { error: "invalid_reply_request" },
    ], label);
    assertEquals([res.calls, res.selects], [[], []], label);
  }
  const longest = await call(
    "practice_circle_reply",
    replyBody({ body: `  ${"字".repeat(139)}😀  ` }),
    BASIC,
    REPLIES_ON,
  );
  assertEquals(longest.status, 200, "140 字（emoji 算一個）照收");
  assertEquals(insertOf(longest.calls)?.p_body, `${"字".repeat(139)}😀`);
});

Deno.test("留言：回路人貼文本身照寫，回 {posted, capped, replyKey, quota}；誰回、回不回、什麼時候出現照純函式的計畫交給 M2，不叫模型", async () => {
  // 沒有串：路人貼文沒有別的留言者可以換，回應者一定是作者 pb_001，計畫只看決策閘。
  const decisions = new Set<string>();
  for (let n = 0; n < 40; n++) {
    const replyId = replyIdOf(n);
    const res = await call(
      "practice_circle_reply",
      replyBody({ replyId }),
      BASIC,
      REPLIES_ON,
    );
    assertEquals(res.status, 200, replyId);
    assertEquals(Object.keys(res.json), [
      "posted",
      "capped",
      "replyKey",
      "quota",
    ]);
    assertEquals(res.json, {
      posted: true,
      capped: false,
      replyKey: `u:${replyId}`,
      quota: { used: 1, limit: 5, resetsAt: RESETS_AT },
    });
    const plan = planFor({ replyId, responder: PB_001 });
    decisions.add(plan.decision);
    assertEquals(insertOf(res.calls), {
      p_user_id: USER,
      p_reply_id: replyId,
      p_post_key: POST_KEY,
      p_parent_ref: POST_KEY,
      p_body: "好可愛",
      p_daily_quota: 5,
      ...aiParamsOf(plan),
    }, replyId);
    assertEquals(
      res.calls[res.calls.length - 1].fn,
      "insert_practice_circle_user_reply",
      "讀完才寫",
    );
    assert(
      !res.calls.some((c) =>
        c.fn === "increment_model_usage" ||
        /^(reserve|commit|release|claim)_practice_circle_/.test(c.fn)
      ),
      "送出留言不叫模型、不生成",
    );
    assert(
      !res.selects.some((s) => s.table === "practice_relationship_threads"),
      "回應者不是她時不讀關係",
    );
    const branch = res.calls.filter((c) =>
      c.fn === "list_practice_circle_branch"
    );
    assertEquals(branch.map((c) => c.params), [
      { p_user_id: USER, p_post_keys: [POST_KEY] },
    ]);
  }
  assert(
    decisions.has("ignore") && decisions.size >= 2,
    `40 則裡有不回也有回（${[...decisions].join(",")}）`,
  );
});

Deno.test("留言的每日額度照伺服器讀的方案：free 5、starter 20、essential 40，沒有列或看不懂當 free；測試帳號 100；只讀自己那一列", async () => {
  const cases: Array<[Row[], number]> = [
    [[], 5],
    [[{ user_id: USER, tier: "free" }], 5],
    [[{ user_id: USER, tier: "starter" }], 20],
    [[{ user_id: USER, tier: "essential" }], 40],
    [[{ user_id: USER, tier: "platinum" }], 5],
    [[{ user_id: USER, tier: null }], 5],
    [[{ user_id: OTHER_USER, tier: "essential" }], 5],
  ];
  for (const [subscriptions, limit] of cases) {
    const label = JSON.stringify(subscriptions);
    const res = await call(
      "practice_circle_reply",
      replyBody(),
      { ...BASIC, subscriptions },
      REPLIES_ON,
    );
    assertEquals([res.status, res.json.quota.limit], [200, limit], label);
    assertEquals(insertOf(res.calls)?.p_daily_quota, limit, label);
    assertEquals(
      res.selects.filter((s) => s.table === "subscriptions"),
      [{ table: "subscriptions", columns: "tier", filters: [["user_id", USER]] }],
      label,
    );
  }
  const tester = await call(
    "practice_circle_reply",
    replyBody(),
    { ...BASIC, subscriptions: [{ user_id: USER, tier: "free" }] },
    (supabase) => ({
      ...REPLIES_ON,
      moments: { ...deps(supabase).moments, isTestAccount: true },
    }),
  );
  assertEquals(
    [tester.json.quota.limit, insertOf(tester.calls)?.p_daily_quota],
    [100, 100],
  );
  const broken = await call(
    "practice_circle_reply",
    replyBody(),
    { ...BASIC, subscriptionsError: true },
    REPLIES_ON,
  );
  assertEquals([broken.status, broken.json], [
    500,
    { error: "practice_circle_failed" },
  ]);
  assertEquals(insertOf(broken.calls), undefined, "讀不到方案不寫");
});

Deno.test("留言只收看得到、7 天內的貼文：第 8 天、沒抽到的她、她第 8 天、不在名冊、沒開的領域、停用的爆文、還沒到發文時刻、不存在的都 404，不寫", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const seventhDay = addDaysToIsoDate(TODAY, -6);
  const options: FakeOptions = {
    ...BASIC,
    herPosts: [...BASIC.herPosts!, herRow(DRAWN, eighthDay)],
    circlePosts: [
      ...BASIC.circlePosts!,
      circleRow({ author: "pb_006", date: eighthDay, hour: 9, topic: "D12" }),
      circleRow({ author: "pb_008", date: seventhDay, hour: 9, topic: "D12" }),
      circleRow({ author: "pb_999", hour: 9, topic: "D12" }),
      circleRow({ author: "city_food", hour: 15, topic: "D21" }),
      {
        ...circleRow({ author: "pb_007", hour: 23, topic: "D12" }),
        posted_at: new Date(`${TODAY}T23:55:00+08:00`).toISOString(),
      },
    ],
  };
  for (
    const key of [
      `c:pb_006:${eighthDay}:0`,
      `g:${UNDRAWN}:${TODAY}:0`,
      `g:${DRAWN}:${eighthDay}:0`,
      `c:pb_999:${TODAY}:0`,
      `c:city_taipei:${TODAY}:0`,
      `c:pb_003:${TODAY}:0`,
      `c:pb_007:${TODAY}:0`,
      `c:pb_099:${TODAY}:1`,
    ]
  ) {
    const res = await call(
      "practice_circle_reply",
      replyBody({ postKey: key, parentKey: key }),
      options,
      REPLIES_ON,
    );
    assertEquals([res.status, res.json], [404, { error: "post_not_found" }], key);
    assertEquals(insertOf(res.calls), undefined, key);
  }
  // 第 8 天貼文底下的留言、你在那裡的分支節點也不能回：看的是貼文的 7 天（M2 不檢查 7 天）。
  // 留言與 AI 的回覆本身都已經到時間，拿掉貼文的 7 天檢查就會照收。
  const oldKey = `c:pb_006:${eighthDay}:0`;
  const oldMine = branchRow("2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e", {
    post_key: oldKey,
    parent_ref: oldKey,
  });
  const oldAi = aiBranchRow("3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f", oldMine);
  for (const parentKey of [`${oldKey}#w0.1`, `u:${oldAi.id}`]) {
    const res = await call(
      "practice_circle_reply",
      replyBody({ postKey: oldKey, parentKey }),
      {
        ...options,
        threads: [threadRow(oldKey, 0, COMMENTS)],
        branchRows: [oldMine, oldAi],
      },
      REPLIES_ON,
    );
    assertEquals([res.status, res.json], [404, { error: "post_not_found" }], parentKey);
    assertEquals(insertOf(res.calls), undefined, parentKey);
  }
  const viralKey = `c:pb_005:${TODAY}:0`;
  const disabledViral = await call(
    "practice_circle_reply",
    replyBody({ postKey: viralKey, parentKey: viralKey }),
    options,
    { ...REPLIES_ON, config: config({ disabledViralIds: ["V07"] }) },
  );
  assertEquals([disabledViral.status, insertOf(disabledViral.calls)], [
    404,
    undefined,
  ]);
  for (
    const key of [
      `c:pb_008:${seventhDay}:0`,
      viralKey,
      `g:${DRAWN}:${TODAY}:0`,
      `c:city_food:${TODAY}:0`,
    ]
  ) {
    const res = await call(
      "practice_circle_reply",
      replyBody({ postKey: key, parentKey: key }),
      options,
      REPLIES_ON,
    );
    assertEquals(res.status, 200, `${key} 照收`);
    assertEquals(insertOf(res.calls)?.p_post_key, key);
  }
  const brokenPosts = await call(
    "practice_circle_reply",
    replyBody(),
    { ...options, circlePostsError: true },
    REPLIES_ON,
  );
  assertEquals([brokenPosts.status, brokenPosts.json], [
    500,
    { error: "practice_circle_failed" },
  ]);
  assertEquals(insertOf(brokenPosts.calls), undefined);
});

Deno.test("留言：回城市帳號的貼文是它回，不讀串也不讀關係", async () => {
  const key = `c:city_food:${TODAY}:0`;
  const options: FakeOptions = {
    ...BASIC,
    circlePosts: [
      ...BASIC.circlePosts!,
      circleRow({ author: "city_food", hour: 15, topic: "D21" }),
    ],
  };
  for (let n = 0; n < 10; n++) {
    const replyId = replyIdOf(n);
    const res = await call(
      "practice_circle_reply",
      replyBody({ replyId, postKey: key, parentKey: key }),
      options,
      REPLIES_ON,
    );
    assertEquals(res.status, 200);
    assertEquals(
      aiParamsIn(insertOf(res.calls)),
      aiParamsOf(planFor({
        replyId,
        responder: {
          kind: "city",
          id: "city_food",
          swapped: false,
          aiRepliesInBranch: 0,
        },
      })),
    );
    assert(!res.calls.some((c) => c.fn === "list_practice_circle_threads"));
    assert(
      !res.selects.some((s) => s.table === "practice_relationship_threads"),
    );
  }
});

Deno.test("留言：回她的貼文是她回；只讀這位使用者跟她最近那一條關係的四欄；讀不到關係回 500 不寫；她的貼文本身不讀串", async () => {
  const herKey = `g:${DRAWN}:${TODAY}:0`;
  const relationshipRows: Row[] = [
    {
      user_id: USER,
      profile_id: DRAWN,
      familiarity_score: 10,
      temperature_score: 10,
      partner_mood: "neutral",
      updated_at: "2026-11-01T00:00:00Z",
    },
    {
      user_id: USER,
      profile_id: DRAWN,
      familiarity_score: 90,
      temperature_score: 80,
      partner_mood: "warm",
      updated_at: "2026-12-09T00:00:00Z",
    },
    // 別的使用者跟她、這位使用者跟別的她：更新的時刻比較新，但都不能拿來用。
    {
      user_id: OTHER_USER,
      profile_id: DRAWN,
      familiarity_score: 0,
      temperature_score: 0,
      partner_mood: "annoyed",
      updated_at: "2026-12-10T00:00:00Z",
    },
    {
      user_id: USER,
      profile_id: UNDRAWN,
      familiarity_score: 0,
      temperature_score: 0,
      partner_mood: "annoyed",
      updated_at: "2026-12-10T00:00:00Z",
    },
  ];
  const standing = circleHerStandingFromRows(relationshipRows.slice(0, 2));
  assertEquals(standing, { relationship: "flirt", guarded: false });
  const her: CircleReplyResponder = {
    kind: "her",
    id: DRAWN,
    swapped: false,
    aiRepliesInBranch: 0,
  };
  // 挑一則用「他跟她最近那一條」算出來，跟用舊的那一條、別人的、別的她的（陌生或戒備）都不一樣
  // 的，確認真的讀對了那一條。
  const wrong: CircleHerStanding[] = [
    circleHerStandingFromRows(relationshipRows.slice(0, 1)),
    circleHerStandingFromRows(relationshipRows.slice(2, 3)),
    circleHerStandingFromRows(relationshipRows.slice(3, 4)),
    circleHerStandingFromRows([]),
  ];
  assertEquals(wrong, [
    { relationship: "stranger", guarded: false },
    { relationship: "stranger", guarded: true },
    { relationship: "stranger", guarded: true },
    { relationship: "stranger", guarded: false },
  ]);
  let replyId = "";
  for (let n = 0; n < 2000 && !replyId; n++) {
    const id = replyIdOf(n);
    const right = planFor({ replyId: id, responder: her, herStanding: standing })
      .decision;
    if (
      wrong.every((s) =>
        planFor({ replyId: id, responder: her, herStanding: s }).decision !==
          right
      )
    ) {
      replyId = id;
    }
  }
  assert(replyId, "找得到計畫會因關係不同的 id");
  const res = await call(
    "practice_circle_reply",
    replyBody({ replyId, postKey: herKey, parentKey: herKey }),
    { ...BASIC, relationshipRows },
    REPLIES_ON,
  );
  assertEquals(res.status, 200);
  const plan = planFor({ replyId, responder: her, herStanding: standing });
  assertEquals(aiParamsIn(insertOf(res.calls)), aiParamsOf(plan));
  if (plan.ai) {
    assertEquals([plan.ai.authorKind, plan.ai.authorId], ["her", DRAWN]);
  }
  assertEquals(
    res.selects.filter((s) => s.table === "practice_relationship_threads"),
    [{
      table: "practice_relationship_threads",
      columns: CIRCLE_HER_THREAD_COLUMNS,
      filters: [["user_id", USER], ["profile_id", DRAWN]],
    }],
    "只讀他跟她的那四欄（記憶摘要不讀）",
  );
  assert(
    !res.calls.some((c) => c.fn === "list_practice_circle_threads"),
    "她的貼文本身不讀串",
  );
  const broken = await call(
    "practice_circle_reply",
    replyBody({ replyId, postKey: herKey, parentKey: herKey }),
    { ...BASIC, relationshipError: true },
    REPLIES_ON,
  );
  assertEquals([broken.status, broken.json], [
    500,
    { error: "practice_circle_failed" },
  ]);
  assertEquals(insertOf(broken.calls), undefined, "讀不到關係不寫");
});

Deno.test("留言：回全域留言要那則已經到時間，回應者是那則的作者或同一子串的人；路人貼文本身也會換成同串的人；還沒到、不存在的 404；讀不到串 500", async () => {
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
  };
  const views: CircleCommentView[] = (await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    options,
  )).json.comments;
  assertEquals(views.map((c) => c.n), [1, 2]);
  const commentKey = `${POST_KEY}#w0.2`;
  const comment = views.find((c) => c.key === commentKey)!;
  const commentResponders = new Set<string>();
  const postResponders = new Set<string>();
  for (let n = 0; n < 60; n++) {
    const replyId = replyIdOf(n);
    const toComment = await call(
      "practice_circle_reply",
      replyBody({ replyId, parentKey: commentKey }),
      options,
      REPLIES_ON,
    );
    assertEquals(toComment.status, 200);
    const responder = circleReplyResponder({
      userId: USER,
      replyId,
      postKey: POST_KEY,
      target: { kind: "comment", comment, comments: views },
    });
    assert(responder);
    commentResponders.add(responder.id);
    assertEquals(insertOf(toComment.calls), {
      p_user_id: USER,
      p_reply_id: replyId,
      p_post_key: POST_KEY,
      p_parent_ref: commentKey,
      p_body: "好可愛",
      p_daily_quota: 5,
      ...aiParamsOf(planFor({ replyId, responder })),
    });
    const toPost = await call(
      "practice_circle_reply",
      replyBody({ replyId }),
      options,
      REPLIES_ON,
    );
    const postResponder = circleReplyResponder({
      userId: USER,
      replyId,
      postKey: POST_KEY,
      target: {
        kind: "post",
        postAuthor: { kind: "passerby", id: "pb_001" },
        comments: views,
      },
    });
    assert(postResponder);
    postResponders.add(postResponder.id);
    assertEquals(
      aiParamsIn(insertOf(toPost.calls)),
      aiParamsOf(planFor({ replyId, responder: postResponder })),
    );
  }
  // 那則的作者是 pb_003，同一子串還有 pb_002；貼文本身是作者 pb_001，偶爾換成串裡的人。
  assertEquals([...commentResponders].sort(), ["pb_002", "pb_003"]);
  assert(postResponders.has("pb_001") && postResponders.size >= 2);
  for (
    const parentKey of [
      `${POST_KEY}#w0.3`,
      `${POST_KEY}#w0.9`,
      `${POST_KEY}#w1.1`,
    ]
  ) {
    const res = await call(
      "practice_circle_reply",
      replyBody({ parentKey }),
      options,
      REPLIES_ON,
    );
    assertEquals([res.status, res.json], [
      404,
      { error: "parent_not_found" },
    ], parentKey);
    assertEquals(insertOf(res.calls), undefined, parentKey);
  }
  for (const parentKey of [commentKey, POST_KEY]) {
    const broken = await call(
      "practice_circle_reply",
      replyBody({ parentKey }),
      { ...options, threadsError: true },
      REPLIES_ON,
    );
    assertEquals([broken.status, broken.json], [
      500,
      { error: "practice_circle_failed" },
    ], parentKey);
    assertEquals(insertOf(broken.calls), undefined, parentKey);
  }
});

Deno.test("留言：回分支裡 AI 給你的回覆是那位 AI 回、深度加一；自己的回覆、按讚、不在名冊、接不上、別串、不存在的都 404", async () => {
  const mine = branchRow("2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e");
  const ai = aiBranchRow("3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f", mine, {
    depth: 2,
  });
  const mineToComment = branchRow("4d5e6f7a-8b9c-4d0e-9f1a-3b4c5d6e7f80", {
    parent_ref: `${POST_KEY}#w0.1`,
    created_at: "2026-12-10T15:05:00Z",
  });
  const aiLike = aiBranchRow("5e6f7a8b-9c0d-4e1f-8a2b-4c5d6e7f8091", mineToComment, {
    author_id: "pb_002",
    action: "like",
    body: null,
  });
  const mineAgain = branchRow("6f7a8b9c-0d1e-4f2a-9b3c-5d6e7f8091a2", {
    created_at: "2026-12-10T15:06:00Z",
  });
  const aiGone = aiBranchRow("7a8b9c0d-1e2f-4a3b-8c4d-6e7f8091a2b3", mineAgain, {
    author_id: "pb_999",
  });
  // 回的那則全域留言已經不顯示（例如串重新生成）：底下整串接不上。
  const mineOrphan = branchRow("8b9c0d1e-2f3a-4b4c-9d5e-7f8091a2b3c4", {
    parent_ref: `${POST_KEY}#w0.9`,
    created_at: "2026-12-10T15:07:00Z",
  });
  const aiOrphan = aiBranchRow("9c0d1e2f-3a4b-4c5d-8e6f-8091a2b3c4d5", mineOrphan);
  const otherPost = `c:pb_002:${TODAY}:0`;
  const mineElsewhere = branchRow("0d1e2f3a-4b5c-4d6e-9f70-91a2b3c4d5e6", {
    post_key: otherPost,
    parent_ref: otherPost,
  });
  const aiElsewhere = aiBranchRow("1e2f3a4b-5c6d-4e7f-8091-a2b3c4d5e6f7", mineElsewhere);
  const rows = [
    mine,
    ai,
    mineToComment,
    aiLike,
    mineAgain,
    aiGone,
    mineOrphan,
    aiOrphan,
    mineElsewhere,
    aiElsewhere,
  ];
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    branchRows: rows,
  };
  const responder = circleReplyResponder({
    userId: USER,
    replyId: REPLY_ID,
    postKey: POST_KEY,
    target: { kind: "node", node: branchRowView(ai) },
  });
  assertEquals(responder, {
    kind: "passerby",
    id: "pb_001",
    swapped: false,
    aiRepliesInBranch: 3,
  });
  // 今天這串 AI 回了你 3 次（ai、aiGone、aiOrphan；按讚不算、別串不算）。
  const todayInThread = circleAiRepliesToday(
    rows.map(branchRowView),
    POST_KEY,
    NOW,
  );
  assertEquals(todayInThread, 3);
  // 挑一則會回的，確認深度與回應者真的交給 M2。
  let replyId = "";
  for (let n = 0; n < 3000 && !replyId; n++) {
    const id = replyIdOf(n);
    if (
      planFor({ replyId: id, responder, aiRepliesTodayInThread: 3 }).ai
    ) {
      replyId = id;
    }
  }
  assert(replyId, "找得到會回的 id");
  const res = await call(
    "practice_circle_reply",
    replyBody({ replyId, parentKey: `u:${ai.id}` }),
    options,
    REPLIES_ON,
  );
  assertEquals(res.status, 200);
  const plan = planFor({ replyId, responder, aiRepliesTodayInThread: 3 });
  assertEquals(insertOf(res.calls), {
    p_user_id: USER,
    p_reply_id: replyId,
    p_post_key: POST_KEY,
    p_parent_ref: `u:${ai.id}`,
    p_body: "好可愛",
    p_daily_quota: 5,
    ...aiParamsOf(plan),
  });
  assertEquals(
    [insertOf(res.calls)?.p_ai_author_id, insertOf(res.calls)?.p_ai_depth],
    ["pb_001", 3],
  );
  for (
    const parent of [
      mine,
      mineToComment,
      aiLike,
      aiGone,
      aiOrphan,
      aiElsewhere,
      { id: "2f3a4b5c-6d7e-4f80-91a2-b3c4d5e6f708" },
    ]
  ) {
    const parentKey = `u:${parent.id}`;
    const res = await call(
      "practice_circle_reply",
      replyBody({ parentKey }),
      options,
      REPLIES_ON,
    );
    assertEquals([res.status, res.json], [
      404,
      { error: "parent_not_found" },
    ], parentKey);
    assertEquals(insertOf(res.calls), undefined, parentKey);
  }
});

Deno.test("留言：今天這串 AI 已經回你 6 次，照樣存你的回覆、不建 AI 列（DB 另外連還在等的一起數）", async () => {
  const rows: Row[] = [];
  for (let k = 0; k < 6; k++) {
    const at = `2026-12-10T1${k}:00:00Z`;
    const mine = branchRow(replyIdOf(1000 + k), { created_at: at });
    rows.push(mine, aiBranchRow(replyIdOf(2000 + k), mine, { visible_at: at }));
  }
  let replied = 0;
  for (let n = 0; n < 40; n++) {
    const replyId = replyIdOf(n);
    const open = await call(
      "practice_circle_reply",
      replyBody({ replyId }),
      BASIC,
      REPLIES_ON,
    );
    if (insertOf(open.calls)?.p_ai_action !== "ignore") replied++;
    const capped = await call(
      "practice_circle_reply",
      replyBody({ replyId }),
      { ...BASIC, branchRows: rows },
      REPLIES_ON,
    );
    assertEquals(capped.status, 200);
    assertEquals(aiParamsIn(insertOf(capped.calls)), {
      p_boundary: false,
      p_public_hostile: false,
      ...NO_AI,
    });
  }
  assert(replied > 0, "沒滿的時候有幾則會回（不然這個測試沒有意義）");
});

Deno.test("留言：同一個 replyId 重送（原本那筆已經在）回「送出了」，不建 AI 列、不再看貼文與對象；剛好跨過 7 天、讀不到貼文也一樣", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const oldKey = `c:pb_006:${eighthDay}:0`;
  const options: FakeOptions = {
    ...BASIC,
    circlePosts: [
      ...BASIC.circlePosts!,
      circleRow({ author: "pb_006", date: eighthDay, hour: 9, topic: "D12" }),
    ],
    branchRows: [
      branchRow(REPLY_ID, {
        post_key: oldKey,
        parent_ref: oldKey,
        body: "好可愛",
        created_at: "2026-12-10T15:40:00Z",
      }),
    ],
    insertReplyRow: {
      inserted: false,
      outcome: "duplicate",
      ai_reply_id: null,
      replies_today: 3,
    },
  };
  for (const extra of [{}, { circlePostsError: true }] as FakeOptions[]) {
    const res = await call(
      "practice_circle_reply",
      replyBody({ postKey: oldKey, parentKey: oldKey }),
      { ...options, ...extra },
      REPLIES_ON,
    );
    const label = JSON.stringify(extra);
    assertEquals([res.status, res.json], [200, {
      posted: true,
      capped: false,
      replyKey: `u:${REPLY_ID}`,
      quota: { used: 3, limit: 5, resetsAt: RESETS_AT },
    }], label);
    assertEquals(insertOf(res.calls), {
      p_user_id: USER,
      p_reply_id: REPLY_ID,
      p_post_key: oldKey,
      p_parent_ref: oldKey,
      p_body: "好可愛",
      p_daily_quota: 5,
      p_boundary: false,
      p_public_hostile: false,
      ...NO_AI,
    }, label);
    assert(
      !res.calls.some((c) => c.fn === "list_practice_circle_threads"),
      label,
    );
  }
  // 分支裡同一個 id 的是 AI 的列（不是他送的）：不算重送，照一般的路徑看對象。
  const notMine = await call(
    "practice_circle_reply",
    replyBody({ postKey: oldKey, parentKey: oldKey }),
    {
      ...options,
      branchRows: [
        aiBranchRow(REPLY_ID, branchRow(NODE, { post_key: oldKey, parent_ref: oldKey })),
      ],
    },
    REPLIES_ON,
  );
  assertEquals([notMine.status, notMine.json], [
    404,
    { error: "post_not_found" },
  ]);
  assertEquals(insertOf(notMine.calls), undefined);
});

Deno.test("留言：同時重送（上一次的請求在讀完分支後才寫進去）：要回 404／500 之前再看一次分支，那一筆在就回「送出了」；還是沒有、或又讀不到，照原本的錯", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const oldKey = `c:pb_006:${eighthDay}:0`;
  const herKey = `g:${DRAWN}:${TODAY}:0`;
  const base: FakeOptions = {
    ...BASIC,
    circlePosts: [
      ...BASIC.circlePosts!,
      circleRow({ author: "pb_006", date: eighthDay, hour: 9, topic: "D12" }),
    ],
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    insertReplyRow: {
      inserted: false,
      outcome: "duplicate",
      ai_reply_id: null,
      replies_today: 2,
    },
  };
  const cases: Array<[string, Row, FakeOptions, number, string]> = [
    ["剛好跨過 7 天", { postKey: oldKey, parentKey: oldKey }, {}, 404, "post_not_found"],
    ["讀不到貼文", {}, { circlePostsError: true }, 500, "practice_circle_failed"],
    ["還沒到的留言", { parentKey: `${POST_KEY}#w0.3` }, {}, 404, "parent_not_found"],
    ["讀不到串", { parentKey: `${POST_KEY}#w0.2` }, { threadsError: true }, 500, "practice_circle_failed"],
    ["找不到的分支節點", { parentKey: `u:${NODE}` }, {}, 404, "parent_not_found"],
    ["讀不到她的關係", { postKey: herKey, parentKey: herKey }, { relationshipError: true }, 500, "practice_circle_failed"],
  ];
  for (const [label, overrides, extra, status, error] of cases) {
    const body = replyBody(overrides);
    const mine = branchRow(REPLY_ID, {
      post_key: body.postKey,
      parent_ref: body.parentKey,
      body: "好可愛",
      created_at: "2026-12-10T15:49:59Z",
    });
    const raced = await call(
      "practice_circle_reply",
      body,
      { ...base, ...extra, branchRowsLater: [mine] },
      REPLIES_ON,
    );
    assertEquals([raced.status, raced.json], [200, {
      posted: true,
      capped: false,
      replyKey: `u:${REPLY_ID}`,
      quota: { used: 2, limit: 5, resetsAt: RESETS_AT },
    }], label);
    assertEquals(aiParamsIn(insertOf(raced.calls)), {
      p_boundary: false,
      p_public_hostile: false,
      ...NO_AI,
    }, label);
    assertEquals(
      raced.calls.filter((c) => c.fn === "list_practice_circle_branch").length,
      2,
      label,
    );
    for (const later of [[], "error"] as Array<Row[] | "error">) {
      const res = await call(
        "practice_circle_reply",
        body,
        { ...base, ...extra, branchRowsLater: later },
        REPLIES_ON,
      );
      const what = `${label} ${JSON.stringify(later)}`;
      assertEquals([res.status, res.json], [status, { error }], what);
      assertEquals(insertOf(res.calls), undefined, what);
    }
  }
});

Deno.test("留言：M2 的結果照實轉成回應（額度用完 200 capped 不用 429、AI 次數滿了照樣送出、找不到 404、錯誤與看不懂的 500）；讀不到分支 500 不寫", async () => {
  const posted = (used: number) => ({
    posted: true,
    capped: false,
    replyKey: `u:${REPLY_ID}`,
    quota: { used, limit: 5, resetsAt: RESETS_AT },
  });
  const cases: Array<[FakeOptions, number, Row]> = [
    [
      {
        insertReplyRow: {
          inserted: false,
          outcome: "quota_exceeded",
          ai_reply_id: null,
          replies_today: 5,
        },
      },
      200,
      {
        posted: false,
        capped: true,
        replyKey: null,
        quota: { used: 5, limit: 5, resetsAt: RESETS_AT },
      },
    ],
    [
      {
        insertReplyRow: {
          inserted: true,
          outcome: "ai_capped",
          ai_reply_id: null,
          replies_today: 2,
        },
      },
      200,
      posted(2),
    ],
    [
      {
        insertReplyRow: {
          inserted: false,
          outcome: "duplicate",
          ai_reply_id: null,
          replies_today: 4,
        },
      },
      200,
      posted(4),
    ],
    [
      {
        insertReplyRow: {
          inserted: false,
          outcome: "post_not_found",
          ai_reply_id: null,
          replies_today: 1,
        },
      },
      404,
      { error: "post_not_found" },
    ],
    [
      {
        insertReplyRow: {
          inserted: false,
          outcome: "parent_not_found",
          ai_reply_id: null,
          replies_today: 1,
        },
      },
      404,
      { error: "parent_not_found" },
    ],
    [
      {
        insertReplyRow: {
          inserted: true,
          outcome: "surprise",
          ai_reply_id: null,
          replies_today: 1,
        },
      },
      500,
      { error: "practice_circle_failed" },
    ],
    [{ insertReplyError: true }, 500, { error: "practice_circle_failed" }],
  ];
  for (const [failure, status, json] of cases) {
    const res = await call(
      "practice_circle_reply",
      replyBody(),
      { ...BASIC, ...failure },
      REPLIES_ON,
    );
    assertEquals([res.status, res.json], [status, json], JSON.stringify(failure));
  }
  const broken = await call(
    "practice_circle_reply",
    replyBody(),
    { ...BASIC, branchError: true },
    REPLIES_ON,
  );
  assertEquals([broken.status, broken.json], [
    500,
    { error: "practice_circle_failed" },
  ]);
  assertEquals(insertOf(broken.calls), undefined, "讀不到分支不寫");
});

Deno.test("留言：對她說粗俗的話記 boundary、不建 AI 列；歧視貶稱記 public_hostile、誰都不回；兩個都命中兩個都記；都照樣存", async () => {
  const herKey = `g:${DRAWN}:${TODAY}:0`;
  const crude = await call(
    "practice_circle_reply",
    replyBody({ postKey: herKey, parentKey: herKey, body: "婊子" }),
    BASIC,
    REPLIES_ON,
  );
  assertEquals(crude.status, 200);
  assertEquals(insertOf(crude.calls)?.p_body, "婊子");
  assertEquals(aiParamsIn(insertOf(crude.calls)), {
    p_boundary: true,
    p_public_hostile: false,
    ...NO_AI,
  });
  const slur = await call(
    "practice_circle_reply",
    replyBody({ body: "你這個智障" }),
    BASIC,
    REPLIES_ON,
  );
  assertEquals(slur.status, 200);
  assertEquals(insertOf(slur.calls)?.p_body, "你這個智障");
  assertEquals(aiParamsIn(insertOf(slur.calls)), {
    p_boundary: false,
    p_public_hostile: true,
    ...NO_AI,
  });
  // 對她說的話兩種都命中：兩個都記。
  const both = await call(
    "practice_circle_reply",
    replyBody({ postKey: herKey, parentKey: herKey, body: "智障婊子" }),
    BASIC,
    REPLIES_ON,
  );
  assertEquals(both.status, 200);
  assertEquals(aiParamsIn(insertOf(both.calls)), {
    p_boundary: true,
    p_public_hostile: true,
    ...NO_AI,
  });
});

Deno.test("單串：留言的旗標開著才帶你的分支、canReply 與 features.replies；回覆數與 myBranchCount 加上分支；接不上的不顯示", async () => {
  const mine = branchRow("2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e", {
    body: "我先",
  });
  const ai = aiBranchRow("3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f", mine);
  const mineToComment = branchRow("4d5e6f7a-8b9c-4d0e-9f1a-3b4c5d6e7f80", {
    parent_ref: `${POST_KEY}#w0.1`,
    body: "回一樓",
    created_at: "2026-12-10T15:10:00Z",
  });
  const aiLike = aiBranchRow("5e6f7a8b-9c0d-4e1f-8a2b-4c5d6e7f8091", mineToComment, {
    author_id: "pb_002",
    action: "like",
    body: null,
    visible_at: "2026-12-10T15:20:00Z",
  });
  const mineOrphan = branchRow("8b9c0d1e-2f3a-4b4c-9d5e-7f8091a2b3c4", {
    parent_ref: `${POST_KEY}#w0.3`,
    created_at: "2026-12-10T15:20:00Z",
  });
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    branchRows: [mine, ai, mineToComment, aiLike, mineOrphan],
  };
  const off = await call("practice_circle_thread", { postKey: POST_KEY }, options);
  assert(!("myBranch" in off.json), "關著時沒有 myBranch");
  assert(!("canReply" in off.json.post), "關著時沒有 canReply");
  assertEquals(off.json.features, { circle: true, replies: false, dmQuote: false });
  assertEquals(
    [off.json.post.counts.replies, off.json.post.thread.myBranchCount],
    [2, 0],
  );
  assert(!off.calls.some((c) => REPLY_M2_CALLS.includes(c.fn)), "關著時不讀分支");

  const on = await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    options,
    REPLIES_ON,
  );
  assertEquals(on.status, 200);
  assertEquals(on.json.features, { circle: true, replies: true, dmQuote: false });
  assertEquals(on.json.post.canReply, true);
  assert(!("canLike" in on.json.post), "按讚的旗標關著，照樣沒有 canLike");
  assertEquals(on.json.myBranch, [
    {
      key: `u:${mine.id}`,
      parentKey: POST_KEY,
      mine: true,
      author: null,
      body: "我先",
      postedAt: "2026-12-10T15:00:00.000Z",
      likes: 0,
      likedByMe: false,
      likedBy: null,
    },
    {
      key: `u:${ai.id}`,
      parentKey: `u:${mine.id}`,
      mine: false,
      author: circleAuthorView("passerby", "pb_001"),
      body: "哈哈對啊",
      postedAt: "2026-12-10T15:30:00.000Z",
      likes: 0,
      likedByMe: false,
      likedBy: null,
    },
    {
      key: `u:${mineToComment.id}`,
      parentKey: `${POST_KEY}#w0.1`,
      mine: true,
      author: null,
      body: "回一樓",
      postedAt: "2026-12-10T15:10:00.000Z",
      likes: 1,
      likedByMe: false,
      likedBy: circleAuthorView("passerby", "pb_002"),
    },
  ]);
  assertEquals(
    [on.json.post.counts.replies, on.json.post.thread.myBranchCount],
    [5, 3],
  );
  assertEquals(
    on.calls.filter((c) => c.fn === "list_practice_circle_branch").map((c) =>
      c.params
    ),
    [{ p_user_id: USER, p_post_keys: [POST_KEY] }],
  );
  // 留言之外都跟關著時一樣。
  const { myBranch: _branch, features: _features, ...restOn } = on.json;
  const { features: _offFeatures, ...restOff } = off.json;
  const {
    canReply: _canReply,
    counts: onCounts,
    thread: onThread,
    ...postOn
  } = restOn.post;
  const { counts: offCounts, thread: offThread, ...postOff } = restOff.post;
  assertEquals(postOn, postOff);
  assertEquals({ ...onCounts, replies: offCounts.replies }, offCounts);
  assertEquals({ ...onThread, myBranchCount: 0 }, offThread);
  assertEquals(restOn.comments, restOff.comments);

  const broken = await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    { ...options, branchError: true },
    REPLIES_ON,
  );
  assertEquals([broken.status, broken.json], [
    500,
    { error: "practice_circle_failed" },
  ]);
});

Deno.test("單串：兩個旗標都開，AI 給你的回覆標出你按過的讚；你自己的回覆不讀也不標", async () => {
  const mine = branchRow("2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e");
  const ai = aiBranchRow("3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f", mine);
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    branchRows: [mine, ai],
    likedKeys: [`u:${ai.id}`, `u:${mine.id}`],
  };
  const res = await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    options,
    { ...REPLIES_ON, ...LIKES_ON },
  );
  assertEquals(res.json.features, {
    circle: true,
    replies: true,
    dmQuote: false,
    likes: true,
  });
  assertEquals(
    res.json.myBranch.map((n: { key: string; likes: number; likedByMe: boolean }) => [
      n.key,
      n.likes,
      n.likedByMe,
    ]),
    [[`u:${mine.id}`, 0, false], [`u:${ai.id}`, 1, true]],
  );
  const reads = res.calls.filter((c) => c.fn === "list_practice_circle_likes");
  assertEquals(reads.length, 1);
  const keys = reads[0].params.p_target_keys as string[];
  assert(keys.includes(`u:${ai.id}`), "AI 的回覆要讀");
  assert(!keys.includes(`u:${mine.id}`), "你自己的回覆不讀");
  assertEquals([res.json.post.canLike, res.json.post.canReply], [true, true]);
});

Deno.test("canReply：旗標開著才有；feed、個人頁、串詳情都帶 canReply（分支筆數見 PR-7e 的測試），她第 8 天的貼文是 false", async () => {
  const eighthDay = addDaysToIsoDate(TODAY, -7);
  const options: FakeOptions = {
    ...BASIC,
    herPosts: [...BASIC.herPosts!, herRow(DRAWN, eighthDay)],
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    branchRows: [branchRow("2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e")],
  };
  const feed = await call("practice_circle_feed", {}, options, REPLIES_ON);
  assertEquals(feed.json.features, { circle: true, replies: true, dmQuote: false });
  assert(feed.json.items.length > 0);
  for (const item of feed.json.items) {
    assertEquals(item.canReply, true, item.key);
  }
  const profile = await call(
    "practice_circle_profile",
    { authorId: "pb_001" },
    options,
    REPLIES_ON,
  );
  assertEquals(
    profile.json.items.map((i: { canReply: boolean }) => i.canReply),
    [true],
  );
  const old = await call(
    "practice_circle_thread",
    { postKey: `g:${DRAWN}:${eighthDay}:0` },
    options,
    REPLIES_ON,
  );
  assertEquals([old.status, old.json.post.canReply], [200, false]);
  const offFeed = await call("practice_circle_feed", {}, options);
  assert(
    offFeed.json.items.every((i: Row) => !("canReply" in i)),
    "關著時沒有 canReply",
  );
});

Deno.test('handler：MOMENT_CIRCLE_REPLIES_ENABLED 只有 "true" 才開留言；其他值 features.replies 是 false，留言的請求跟還沒有這個 mode 時逐位元組一樣', async () => {
  const replyRequest = { mode: "practice_circle_reply", ...replyBody() };
  // 基準：不存在的 mode 走的路，就是合併留言之前 main 對 practice_circle_reply 走的路
  // （validateRequest → 400 invalid_mode）。
  const unknownBody = { ...replyRequest, mode: "practice_circle_no_such_mode" };
  for (const flag of [undefined, "", "1", "TRUE", " true", "false"]) {
    const env = {
      MOMENT_CIRCLE_ENABLED: "true",
      MOMENT_CIRCLE_REPLIES_ENABLED: flag,
    };
    const feed = await run({ env, drawEvents: [] }, {
      mode: "practice_circle_feed",
    });
    assertEquals(
      feed.json.features,
      { circle: true, replies: false, dmQuote: false },
      `${String(flag)}：關著時跟之前逐位元組一樣`,
    );
    const replied = makeFake({ env, drawEvents: [] });
    const repliedResponse = await replied.handler(makeRequest(replyRequest));
    const base = makeFake({ env, drawEvents: [] });
    const baseResponse = await base.handler(makeRequest(unknownBody));
    assertEquals(
      [repliedResponse.status, await repliedResponse.text()],
      [400, '{"error":"invalid_mode"}'],
      String(flag),
    );
    assertEquals([baseResponse.status, await baseResponse.text()], [
      400,
      '{"error":"invalid_mode"}',
    ]);
    assertEquals(
      handlerTrace(replied.state),
      handlerTrace(base.state),
      `${String(flag)}：資料庫、RPC 與模型的呼叫也跟基準一樣`,
    );
    assert(
      !replied.state.rpcCalls.some((c) => REPLY_M2_CALLS.includes(c.fn)),
      String(flag),
    );
  }
  // 兩個旗標都開：留言真的進到 reply()（先讀分支與方案），不是 400 invalid_mode。假的
  // Supabase 讀不到方案，所以回 500、不寫。
  const bothOn = makeFake({
    env: {
      MOMENT_CIRCLE_ENABLED: "true",
      MOMENT_CIRCLE_REPLIES_ENABLED: "true",
    },
    drawEvents: [],
  });
  const bothOnResponse = await bothOn.handler(makeRequest(replyRequest));
  assertEquals(
    [bothOnResponse.status, await bothOnResponse.text()],
    [500, '{"error":"practice_circle_failed"}'],
  );
  assert(
    bothOn.state.rpcCalls.some((c) => c.fn === "list_practice_circle_branch"),
    "進到 reply() 讀分支",
  );
  assert(
    !bothOn.state.rpcCalls.some((c) =>
      c.fn === "insert_practice_circle_user_reply"
    ),
    "讀不到方案不寫",
  );
  // 生活圈關著、留言開著：生活圈整個不進來，照舊 400，跟基準一樣。
  for (const circle of [undefined, "false"]) {
    const env = {
      MOMENT_CIRCLE_ENABLED: circle,
      MOMENT_CIRCLE_REPLIES_ENABLED: "true",
    };
    const replied = makeFake({ env, drawEvents: [] });
    const repliedResponse = await replied.handler(makeRequest(replyRequest));
    const base = makeFake({ env, drawEvents: [] });
    await base.handler(makeRequest(unknownBody));
    assertEquals(
      [repliedResponse.status, await repliedResponse.text()],
      [400, '{"error":"invalid_mode"}'],
      String(circle),
    );
    assertEquals(
      handlerTrace(replied.state),
      handlerTrace(base.state),
      String(circle),
    );
  }
  const on = await run({
    env: {
      MOMENT_CIRCLE_ENABLED: "true",
      MOMENT_CIRCLE_REPLIES_ENABLED: "true",
    },
    drawEvents: [],
  }, { mode: "practice_circle_feed" });
  assertEquals(on.json.features, { circle: true, replies: true, dmQuote: false });
});

/**
 * 拿掉註解，只留程式：行首的 `//` 整行不看；行首的 `/*` 開一段區塊註解，同一行收掉時後面的程式
 * 照看，沒收掉就一直不看到 `*` + `/` 那一行為止，收尾那行後面的程式也照看。`*` 開頭的行只有在
 * 區塊註解裡才算註解（不然可能是換行的乘號，預審 P3）。行中間的註解留著：多看不會漏，最多讓
 * 下面的掃描誤判而失敗（安全的方向）。區塊註解一直沒收尾就丟例外。
 */
function withoutLeadingComments(source: string, label: string): string {
  const out: string[] = [];
  let inBlock = false;
  for (const raw of source.split("\n")) {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf("*/");
      if (end < 0) {
        out.push("");
        continue;
      }
      line = line.slice(end + 2);
      inBlock = false;
    }
    for (;;) {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("//")) {
        line = "";
        break;
      }
      if (!trimmed.startsWith("/*")) break;
      const open = line.indexOf("/*");
      const end = line.indexOf("*/", open + 2);
      if (end < 0) {
        inBlock = true;
        line = "";
        break;
      }
      line = line.slice(end + 2);
    }
    out.push(line);
  }
  if (inBlock) throw new Error(`${label}：區塊註解沒有收尾`);
  return out.join("\n");
}

/**
 * 一支檔案裡所有的 import 與 export-from 引用的本地模組（./、../ 開頭）。遇到認不得的寫法就丟
 * 例外，讓測試失敗（#148 主審 P3：原本只認雙引號的 `from "./…ts"`，動態 import、只有副作用的
 * import、單引號都看不到）。`import.meta` 不算 import。`runtimeOnly`：整句 `import type`、
 * `export type` 不算（執行時不會載入）；`import { type A, b }` 這種混在一起的照算（保守）。
 */
function localImportsOf(
  source: string,
  label: string,
  opts: { runtimeOnly?: boolean } = {},
): string[] {
  const code = withoutLeadingComments(source, label);
  const spec = String.raw`(["'])([^"'\n]+)\1`;
  const importForms = [
    new RegExp(String.raw`import\s+(?:type\s+)?[\w$*{},\s]+?\s+from\s+` + spec, "y"),
    new RegExp(String.raw`import\s+` + spec, "y"),
    new RegExp(String.raw`import\s*\(\s*` + spec + String.raw`\s*\)`, "y"),
  ];
  const exportFrom = new RegExp(
    String.raw`export\s+(?:type\s+)?[\w$*{},\s]+?\s+from\s+` + spec,
    "y",
  );
  const specs: string[] = [];
  const covered: Array<[number, number]> = [];
  for (const match of code.matchAll(/\bimport\b/g)) {
    const at = match.index!;
    if (/^import\s*\.\s*meta\b/.test(code.slice(at))) continue;
    let hit: RegExpExecArray | null = null;
    for (const form of importForms) {
      form.lastIndex = at;
      hit = form.exec(code);
      if (hit) break;
    }
    if (!hit) {
      throw new Error(`${label}：認不得的 import 寫法：${code.slice(at, at + 60)}`);
    }
    covered.push([at, at + hit[0].length]);
    if (opts.runtimeOnly && /^import\s+type\s/.test(hit[0])) continue;
    specs.push(hit[hit.length - 1]);
  }
  for (const match of code.matchAll(/\bexport\b/g)) {
    exportFrom.lastIndex = match.index!;
    const hit = exportFrom.exec(code);
    if (hit) {
      covered.push([match.index!, match.index! + hit[0].length]);
      if (opts.runtimeOnly && /^export\s+type\s/.test(hit[0])) continue;
      specs.push(hit[2]);
    }
  }
  for (const match of code.matchAll(/\bfrom\s*["']/g)) {
    const at = match.index!;
    if (!covered.some(([start, end]) => at >= start && at < end)) {
      throw new Error(
        `${label}：認不得的 from 寫法：${code.slice(Math.max(0, at - 40), at + 40)}`,
      );
    }
  }
  return specs.filter((s) => s.startsWith("./") || s.startsWith("../"));
}

Deno.test("隱私牆的 import 掃描：單雙引號、副作用、動態、type、多行、re-export 都認得；認不得的寫法讓測試失敗", () => {
  const source = [
    `import { a } from "./a.ts";`,
    `import b from './b.ts';`,
    `import "./c.ts";`,
    `import type { D } from "./d.ts";`,
    `export * from './e.ts';`,
    `export { f } from "./f.ts";`,
    `const g = await import('./g.ts');`,
    `import { h } from "https://deno.land/std@0.168.0/h.ts";`,
    `const url = import.meta.url;`,
    `// import "./commented.ts";`,
    `import {`,
    `  i,`,
    `  j,`,
    `} from "../ij.ts";`,
    `/* 同一行收掉的區塊註解 */ import "./k.ts";`,
    `/**`,
    ` * 多行的區塊註解 import "./not-code.ts"`,
    ` */ import "./l.ts";`,
    `const n = 2`,
    `  * (await import("./m.ts")).k;`,
    `import`,
    `  * as ns from "./o.ts";`,
  ].join("\n");
  assertEquals(
    localImportsOf(source, "t").sort(),
    [
      "../ij.ts",
      "./a.ts",
      "./b.ts",
      "./c.ts",
      "./d.ts",
      "./e.ts",
      "./f.ts",
      "./g.ts",
      "./k.ts",
      "./l.ts",
      "./m.ts",
      "./o.ts",
    ],
  );
  // 只看執行時：整句的 import type、export type 不算；混著 type 的照算。
  assertEquals(
    localImportsOf(
      [
        source,
        `export type { P } from "./p.ts";`,
        `import { type Q, q } from "./q.ts";`,
      ].join("\n"),
      "t",
      { runtimeOnly: true },
    ).sort(),
    [
      "../ij.ts",
      "./a.ts",
      "./b.ts",
      "./c.ts",
      "./e.ts",
      "./f.ts",
      "./g.ts",
      "./k.ts",
      "./l.ts",
      "./m.ts",
      "./o.ts",
      "./q.ts",
    ],
  );
  // export 的名字是字串（ES2022）這種認不得的 from 寫法，由 from 的檢查擋下。
  assertThrows(
    () => localImportsOf(`export { x as "y" } from "./a.ts";`, "t"),
    Error,
    "認不得的 from 寫法",
  );
  assertThrows(() => localImportsOf(`/* 沒收尾\nimport "./a.ts";`, "t"), Error, "區塊註解沒有收尾");
  for (
    const bad of [
      "const m = await import(name);",
      "const m = await import(`./${x}.ts`);",
    ]
  ) {
    assertThrows(() => localImportsOf(bad, "t"), Error, "認不得的 import 寫法");
  }
});

Deno.test("隱私原始碼守門：生成用的檔案與它們 import 的每一支，都碰不到 M2 的任何表、函式與模組", async () => {
  const m2 = await Deno.readTextFile(
    new URL(
      "../../migrations/20261201120000_practice_circle_user_layer.sql",
      import.meta.url,
    ),
  );
  const forbidden = new Set<string>([
    ...[...m2.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map((m) => m[1]),
    ...[...m2.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)/g)].map((m) => m[1]),
    "circle_user_store",
    "circle_user_db_contract",
  ]);
  assert(forbidden.size >= 20, "M2 的表與函式都要列進來");
  const seen = new Set<string>();
  const queue = [
    "circle_generate.ts",
    "circle_prompt.ts",
    "circle_review.ts",
    "circle_thread_plan.ts",
    "circle_draft.ts",
  ].map((file) => new URL(`./${file}`, import.meta.url).href);
  while (queue.length > 0) {
    const href = queue.shift()!;
    if (seen.has(href)) continue;
    seen.add(href);
    const source = await Deno.readTextFile(new URL(href));
    for (const name of forbidden) {
      assert(!source.includes(name), `${href.split("/functions/")[1]} 碰到 ${name}`);
    }
    for (const spec of localImportsOf(source, href.split("/functions/")[1])) {
      queue.push(new URL(spec, href).href);
    }
  }
  assert(seen.size > 5, `要真的走過 import 鏈（走了 ${seen.size} 支）`);
});

// ── AI 回覆的生成（PR-7c）─────────────────────────────────────────────────

const AI_REPLY_TEXT = "哈哈對啊";
const REVIEW_SYSTEM = "你是台灣模擬社群「生活圈」的審稿員";

/** 假的 DeepSeek：回覆一律回一則合格的留言，審稿一律過（不帶用量；保險絲關）。 */
function replyModel(
  text = JSON.stringify({ action: "reply", text: AI_REPLY_TEXT }),
) {
  const calls: DeepSeekArgs[] = [];
  return {
    calls,
    replies: () =>
      calls.filter((c) => !c.messages[0].content.startsWith(REVIEW_SYSTEM)),
    call: (args: DeepSeekArgs): Promise<DeepSeekResult> => {
      calls.push(args);
      const review = args.messages[0].content.startsWith(REVIEW_SYSTEM);
      return Promise.resolve({
        text: review ? JSON.stringify({ ok: true, violations: [] }) : text,
        usage: null,
      });
    },
  };
}

/** 留言與 AI 回覆的生成都開；背景工作收進 tasks（測試等它們跑完再看）。 */
function replyGenOn(
  model: ReturnType<typeof replyModel>,
  tasks: Promise<void>[],
  overrides: Partial<CircleHandlerDeps> = {},
) {
  return (supabase: CircleHandlerSupabase): Partial<CircleHandlerDeps> => ({
    ...REPLIES_ON,
    replyGeneration: {
      supabase,
      callDeepSeek: model.call,
      apiKey: "test-key",
      costBudgetUsd: null,
      countUserUsage: true,
      replyStyleEnabled: false,
      randomToken: () => "token-1",
      now: () => NOW.getTime(),
    },
    waitUntil: (task) => tasks.push(task),
    ...overrides,
  });
}

const AI_GEN_CALLS = [
  "reserve_practice_circle_ai_reply",
  "commit_practice_circle_ai_reply",
  "release_practice_circle_ai_reply",
  "list_practice_circle_pending_ai_replies",
];

function genCallsOf(calls: Array<{ fn: string; params: Row }>) {
  return calls.filter((c) => AI_GEN_CALLS.includes(c.fn));
}

/** 第一個讓計畫走到這個決定的 replyId。 */
function replyIdFor(
  decision: "reply" | "like" | "ignore",
  responder: CircleReplyResponder,
  herStanding?: CircleHerStanding,
): string {
  for (let n = 0; n < 2000; n++) {
    const id = replyIdOf(n);
    if (planFor({ replyId: id, responder, herStanding }).decision === decision) {
      return id;
    }
  }
  throw new Error(`找不到計畫是 ${decision} 的 id`);
}

Deno.test("AI 回覆的生成：閘說 reply 時，回應送出之後在背景生成那一則（認領 → 模型 → 寫入）；回應跟生成關著時一樣", async () => {
  const replyId = replyIdFor("reply", PB_001);
  const body = replyBody({ replyId });
  const options: FakeOptions = {
    ...BASIC,
    aiReplies: {
      [NODE]: {
        post_key: POST_KEY,
        parent_ref: `u:${replyId}`,
        author_kind: "passerby",
        author_id: "pb_001",
        depth: 0,
      },
    },
  };
  const off = await call("practice_circle_reply", body, options, REPLIES_ON);
  const model = replyModel();
  const tasks: Promise<void>[] = [];
  const on = await call(
    "practice_circle_reply",
    body,
    options,
    replyGenOn(model, tasks),
  );
  assertEquals([on.status, on.json], [off.status, off.json]);
  assertEquals(genCallsOf(off.calls), []);
  assertEquals(tasks.length, 1);
  await Promise.all(tasks);
  const gen = genCallsOf(on.calls);
  assertEquals(gen.map((c) => c.fn), [
    "reserve_practice_circle_ai_reply",
    "commit_practice_circle_ai_reply",
  ]);
  assertEquals(
    [gen[0].params.p_user_id, gen[0].params.p_ai_reply_id],
    [USER, NODE],
  );
  assertEquals(gen[0].params.p_count_user_usage, true);
  assertEquals(
    [gen[1].params.p_action, gen[1].params.p_body, gen[1].params.p_boundary],
    ["reply", AI_REPLY_TEXT, false],
  );
  assert(
    on.calls.indexOf(gen[0]) >
      on.calls.findIndex((c) => c.fn === "insert_practice_circle_user_reply"),
    "你的回覆寫進去之後才認領",
  );
  assertEquals(model.replies().length, 1);
  const prompt = model.replies()[0].messages[1].content;
  assert(
    prompt.includes("<user_reply_untrusted>好可愛</user_reply_untrusted>"),
    "剛寫進去的那一則接得上（去掉頭尾空白）",
  );
  for (const secret of [USER, replyId, NODE, POST_KEY]) {
    assert(!prompt.includes(secret), secret);
  }
});

/** 等 promise 最多 ms 毫秒；等不到回 "timeout"（計時器一定清掉）。 */
async function within<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

Deno.test("AI 回覆的生成：送出與懶補都不拖住回應——模型還沒回，回應已經送出；模型回了才寫入（預審 P3-4、第 2 輪 P3-A）", async () => {
  const replyId = replyIdFor("reply", PB_001);
  const mine = branchRow(replyIdOf(1), { created_at: "2026-12-10T15:00:00Z" });
  const aiRow = (parent: string) => ({
    [NODE]: {
      post_key: POST_KEY,
      parent_ref: `u:${parent}`,
      author_kind: "passerby",
      author_id: "pb_001",
      depth: 0,
    },
  });
  const cases: Array<{
    label: string;
    mode: "practice_circle_reply" | "practice_circle_thread";
    body: Row;
    options: FakeOptions;
    waiting: string[];
  }> = [
    {
      label: "送出",
      mode: "practice_circle_reply",
      body: replyBody({ replyId }),
      options: { ...BASIC, aiReplies: aiRow(replyId) },
      waiting: ["reserve_practice_circle_ai_reply"],
    },
    {
      label: "懶補",
      mode: "practice_circle_thread",
      body: { postKey: POST_KEY },
      options: {
        ...BASIC,
        branchRows: [mine],
        pendingAiReplies: [{
          id: NODE,
          post_key: POST_KEY,
          attempt_count: 0,
          claimable: true,
          visible_at: "2026-12-10T16:00:00Z",
        }],
        aiReplies: aiRow(String(mine.id)),
      },
      waiting: [
        "list_practice_circle_pending_ai_replies",
        "reserve_practice_circle_ai_reply",
      ],
    },
  ];
  const draft = {
    text: JSON.stringify({ action: "reply", text: AI_REPLY_TEXT }),
    usage: null,
  };
  for (const { label, mode, body, options, waiting } of cases) {
    let reachModel!: () => void;
    const modelReached = new Promise<void>((resolve) => (reachModel = resolve));
    let answer: ((result: DeepSeekResult) => void) | undefined;
    // 回你的那一句先不回（模擬模型很慢）；這串熱度高，之後的審稿照常回。
    const model = {
      ...replyModel(),
      call: (args: DeepSeekArgs): Promise<DeepSeekResult> => {
        if (args.messages[0].content.startsWith(REVIEW_SYSTEM)) {
          return Promise.resolve({
            text: JSON.stringify({ ok: true, violations: [] }),
            usage: null,
          });
        }
        reachModel();
        return new Promise((resolve) => (answer = resolve));
      },
    };
    const tasks: Promise<void>[] = [];
    const handled = call(mode, body, options, replyGenOn(model, tasks));
    const res = await within(handled, 2_000);
    if (res === "timeout") {
      // 回應在等生成：先放行模型讓請求收尾，再報錯。
      await within(modelReached, 2_000);
      answer?.(draft);
      await handled;
      throw new Error(`${label}：回應在等背景生成`);
    }
    assertEquals(res.status, 200, label);
    assertEquals(tasks.length, 1, label);
    let settled = false;
    const task = tasks[0].then(() => {
      settled = true;
    });
    assertEquals(
      await within(modelReached, 2_000),
      undefined,
      `${label}：背景工作走到模型`,
    );
    assert(!settled, `${label}：回應送出時，生成還在等模型`);
    assertEquals(genCallsOf(res.calls).map((c) => c.fn), waiting, label);
    answer!(draft);
    await task;
    assertEquals(
      genCallsOf(res.calls).map((c) => c.fn),
      [...waiting, "commit_practice_circle_ai_reply"],
      label,
    );
  }
});

Deno.test("AI 回覆的生成：按讚、不回、重送、今天這串 AI 已經回滿都不生成", async () => {
  const model = replyModel();
  const tasks: Promise<void>[] = [];
  const reply = replyIdFor("reply", PB_001);
  const cases: Array<[string, Row, FakeOptions]> = [
    ["按讚", replyBody({ replyId: replyIdFor("like", PB_001) }), BASIC],
    ["不回", replyBody({ replyId: replyIdFor("ignore", PB_001) }), BASIC],
    ["重送", replyBody({ replyId: reply }), {
      ...BASIC,
      branchRows: [branchRow(reply)],
    }],
    ["AI 回滿", replyBody({ replyId: reply }), {
      ...BASIC,
      insertReplyRow: {
        inserted: true,
        outcome: "ai_capped",
        ai_reply_id: null,
        replies_today: 1,
      },
    }],
  ];
  for (const [label, body, options] of cases) {
    const res = await call(
      "practice_circle_reply",
      body,
      options,
      replyGenOn(model, tasks),
    );
    assertEquals([res.status, res.json.posted], [200, true], label);
    assertEquals(genCallsOf(res.calls), [], label);
  }
  assertEquals(tasks.length, 0);
  assertEquals(model.calls.length, 0);
});

Deno.test("AI 回覆的生成：她回的時候沿用送出時讀的那一條關係，不再讀一次", async () => {
  const herKey = `g:${DRAWN}:${TODAY}:0`;
  const relationshipRows: Row[] = [{
    user_id: USER,
    profile_id: DRAWN,
    familiarity_score: 90,
    temperature_score: 80,
    partner_mood: "warm",
    updated_at: "2026-12-09T00:00:00Z",
  }];
  const standing = circleHerStandingFromRows(relationshipRows);
  assertEquals(standing, { relationship: "flirt", guarded: false });
  const her: CircleReplyResponder = {
    kind: "her",
    id: DRAWN,
    swapped: false,
    aiRepliesInBranch: 0,
  };
  const replyId = replyIdFor("reply", her, standing);
  const model = replyModel();
  const tasks: Promise<void>[] = [];
  const res = await call(
    "practice_circle_reply",
    replyBody({ replyId, postKey: herKey, parentKey: herKey }),
    {
      ...BASIC,
      relationshipRows,
      aiReplies: {
        [NODE]: {
          post_key: herKey,
          parent_ref: `u:${replyId}`,
          author_kind: "her",
          author_id: DRAWN,
          depth: 0,
        },
      },
    },
    replyGenOn(model, tasks),
  );
  assertEquals(res.status, 200);
  await Promise.all(tasks);
  assertEquals(
    res.selects.filter((s) => s.table === "practice_relationship_threads")
      .length,
    1,
  );
  assertEquals(genCallsOf(res.calls).map((c) => c.fn), [
    "reserve_practice_circle_ai_reply",
    "commit_practice_circle_ai_reply",
  ]);
  assert(
    model.replies()[0].messages[1].content.includes("你們很熟了"),
    "用的是送出時讀的關係（熟）",
  );
});

Deno.test("AI 回覆的懶補：打開串詳情時，你有還沒看到回應、39 小時內的回覆才讀等著的列，在背景補；回應不變", async () => {
  const mine = branchRow(replyIdOf(1), { created_at: "2026-12-10T15:00:00Z" });
  const options: FakeOptions = {
    ...BASIC,
    branchRows: [mine],
    pendingAiReplies: [{
      id: NODE,
      post_key: POST_KEY,
      attempt_count: 0,
      claimable: true,
      visible_at: "2026-12-10T16:00:00Z",
    }],
    aiReplies: {
      [NODE]: {
        post_key: POST_KEY,
        parent_ref: `u:${mine.id}`,
        author_kind: "passerby",
        author_id: "pb_001",
        depth: 0,
      },
    },
  };
  const body = { postKey: POST_KEY };
  const off = await call("practice_circle_thread", body, options, REPLIES_ON);
  const model = replyModel();
  const tasks: Promise<void>[] = [];
  const on = await call(
    "practice_circle_thread",
    body,
    options,
    replyGenOn(model, tasks),
  );
  assertEquals([on.status, on.json], [off.status, off.json]);
  assertEquals(tasks.length, 1);
  await Promise.all(tasks);
  const gen = genCallsOf(on.calls);
  assertEquals(gen.map((c) => c.fn), [
    "list_practice_circle_pending_ai_replies",
    "reserve_practice_circle_ai_reply",
    "commit_practice_circle_ai_reply",
  ]);
  assertEquals(gen[0].params.p_post_keys, [POST_KEY]);
  assert(
    model.replies()[0].messages[1].content.includes(
      "<user_reply_untrusted>我的留言</user_reply_untrusted>",
    ),
  );

  // 剛好 39 小時前的那一則照樣補；再早一分鐘的、AI 已經回了（看得到）的不讀等著的列。
  const edge = branchRow(replyIdOf(2), { created_at: "2026-12-09T00:50:00Z" });
  const old = branchRow(replyIdOf(3), { created_at: "2026-12-09T00:49:00Z" });
  const cases: Array<[string, Row[], boolean]> = [
    ["剛好 39 小時", [edge], true],
    ["超過 39 小時", [old], false],
    ["AI 已經回了", [mine, aiBranchRow("0b9f6a2e-4c1d-4e8a-9f3b-000000000001", mine)], false],
    ["沒有你的回覆", [], false],
  ];
  for (const [label, branchRows, filled] of cases) {
    const before = tasks.length;
    const res = await call(
      "practice_circle_thread",
      body,
      { ...options, branchRows },
      replyGenOn(model, tasks),
    );
    assertEquals(res.status, 200, label);
    await Promise.all(tasks);
    assertEquals(tasks.length - before, filled ? 1 : 0, label);
    assertEquals(
      res.calls.some((c) => c.fn === "list_practice_circle_pending_ai_replies"),
      filled,
      label,
    );
  }

  // 留言的旗標關著：不讀分支，也不補。
  const repliesOff = await call(
    "practice_circle_thread",
    body,
    options,
    replyGenOn(model, tasks, { repliesEnabled: false }),
  );
  assertEquals(repliesOff.status, 200);
  assertEquals(
    repliesOff.calls.filter((c) =>
      c.fn === "list_practice_circle_branch" || AI_GEN_CALLS.includes(c.fn)
    ),
    [],
  );
});

Deno.test("AI 回覆的懶補：只補 7 天內的貼文；第 8 天的串照樣讀得到你的分支，但不讀等著的列、不補（M3，預審 P3-1）", async () => {
  const model = replyModel();
  // 你在貼文第 7 天的深夜回覆（送出時的生成失敗），隔天打開：那則貼文已經是第 8 天。
  const cases: Array<[string, number, boolean]> = [
    ["第 7 天", -6, true],
    ["第 8 天", -7, false],
  ];
  for (const [label, days, filled] of cases) {
    const row = circleRow({
      author: "pb_001",
      date: addDaysToIsoDate(TODAY, days),
      hour: 9,
      topic: "D12",
    });
    const key = String(row.post_key);
    const mine = branchRow(replyIdOf(1), {
      post_key: key,
      parent_ref: key,
      created_at: "2026-12-09T15:00:00Z",
    });
    const tasks: Promise<void>[] = [];
    const res = await call(
      "practice_circle_thread",
      { postKey: key },
      { circlePosts: [row], herPosts: [], branchRows: [mine] },
      replyGenOn(model, tasks),
    );
    assertEquals(res.status, 200, label);
    assertEquals(res.json.myBranch.length, 1, label);
    await Promise.all(tasks);
    assertEquals(tasks.length, filled ? 1 : 0, label);
    assertEquals(
      res.calls.some((c) => c.fn === "list_practice_circle_pending_ai_replies"),
      filled,
      label,
    );
  }
});

Deno.test('handler：MOMENT_CIRCLE_REPLY_GEN_ENABLED 只有 "true"（留言也開著、有 DeepSeek 金鑰、設了每日預算）才接上 AI 回覆的生成；其他值的回應與呼叫跟沒設一樣', async () => {
  const date = "2026-06-28";
  const key = `c:pb_001:${date}:0`;
  const rpc = {
    list_practice_circle_posts: [{
      data: [circleRow({ author: "pb_001", date, hour: 9, topic: "D12" })],
    }],
    list_practice_circle_branch: [{
      data: [branchRow(replyIdOf(1), {
        post_key: key,
        parent_ref: key,
        created_at: "2026-06-28T03:00:00Z",
      })],
    }],
  };
  const request = { mode: "practice_circle_thread", postKey: key };
  const runWith = async (env: Record<string, string | undefined>) => {
    const fake = makeFake({ env, drawEvents: [], rpc });
    const response = await fake.handler(makeRequest(request));
    const text = await response.text();
    await Promise.all(fake.state.backgroundTasks);
    return {
      fake,
      status: response.status,
      text,
      filled: fake.state.rpcCalls.some((c) =>
        c.fn === "list_practice_circle_pending_ai_replies"
      ),
    };
  };
  const repliesOn = {
    MOMENT_CIRCLE_ENABLED: "true",
    MOMENT_CIRCLE_REPLIES_ENABLED: "true",
    CIRCLE_DEEPSEEK_DAILY_USD: "3",
  };
  const base = await runWith(repliesOn);
  assertEquals(base.status, 200);
  assertEquals(base.filled, false);
  for (const flag of [undefined, "", "1", "TRUE", " true", "false", "true"]) {
    const res = await runWith({
      ...repliesOn,
      MOMENT_CIRCLE_REPLY_GEN_ENABLED: flag,
    });
    assertEquals([res.status, res.text], [base.status, base.text], String(flag));
    assertEquals(res.filled, flag === "true", String(flag));
    if (flag !== "true") {
      assertEquals(
        handlerTrace(res.fake.state),
        handlerTrace(base.fake.state),
        String(flag),
      );
    }
  }
  // 留言關著、沒有 DeepSeek 金鑰、或沒設每日預算（空、未設、非正數＝保險絲關，預審 P3-5）：
  // 生成的開關是 "true" 也不接，回應與呼叫跟生成關著時一樣。
  const { CIRCLE_DEEPSEEK_DAILY_USD: _budget, ...noBudget } = repliesOn;
  for (
    const env of [
      {
        MOMENT_CIRCLE_ENABLED: "true",
        MOMENT_CIRCLE_REPLY_GEN_ENABLED: "true",
        CIRCLE_DEEPSEEK_DAILY_USD: "3",
      },
      {
        ...repliesOn,
        MOMENT_CIRCLE_REPLY_GEN_ENABLED: "true",
        DEEPSEEK_API_KEY: "",
      },
      { ...noBudget, MOMENT_CIRCLE_REPLY_GEN_ENABLED: "true" },
      { ...repliesOn, MOMENT_CIRCLE_REPLY_GEN_ENABLED: "true", CIRCLE_DEEPSEEK_DAILY_USD: "" },
      { ...repliesOn, MOMENT_CIRCLE_REPLY_GEN_ENABLED: "true", CIRCLE_DEEPSEEK_DAILY_USD: "0" },
    ]
  ) {
    const res = await runWith(env);
    assertEquals(res.status, 200, JSON.stringify(env));
    assertEquals(res.filled, false, JSON.stringify(env));
  }
  const offWithoutBudget = await runWith(noBudget);
  const onWithoutBudget = await runWith({
    ...noBudget,
    MOMENT_CIRCLE_REPLY_GEN_ENABLED: "true",
  });
  assertEquals(
    [onWithoutBudget.status, onWithoutBudget.text],
    [offWithoutBudget.status, offWithoutBudget.text],
  );
  assertEquals(
    handlerTrace(onWithoutBudget.fake.state),
    handlerTrace(offWithoutBudget.fake.state),
  );

  // 開著卻沒設預算：串詳情與送出各記一筆 warn，查得到為什麼沒有回（預審第 2 輪 P3-B）；
  // feed 不記，設了預算或開關關著也不記。
  const needsBudget = async (
    env: Record<string, string | undefined>,
    request: Record<string, unknown>,
  ) => {
    const lines: string[] = [];
    const original = console.warn;
    console.warn = (line: string) => lines.push(String(line));
    try {
      const fake = makeFake({ env, drawEvents: [], rpc });
      await (await fake.handler(makeRequest(request))).text();
      await Promise.all(fake.state.backgroundTasks);
    } finally {
      console.warn = original;
    }
    return lines.filter((line) =>
      line.includes("practice_circle_reply_gen_needs_budget")
    );
  };
  const genOnNoBudget = { ...noBudget, MOMENT_CIRCLE_REPLY_GEN_ENABLED: "true" };
  const replyRequest = {
    mode: "practice_circle_reply",
    replyId: replyIdOf(2),
    postKey: key,
    parentKey: key,
    body: "好可愛",
  };
  const warned = await needsBudget(genOnNoBudget, request);
  assertEquals(warned.map((line) => JSON.parse(line)), [{
    level: "warn",
    event: "practice_circle_reply_gen_needs_budget",
  }]);
  assertEquals((await needsBudget(genOnNoBudget, replyRequest)).length, 1);
  assertEquals(
    (await needsBudget(genOnNoBudget, { mode: "practice_circle_feed" })).length,
    0,
  );
  assertEquals(
    (await needsBudget({ ...repliesOn, MOMENT_CIRCLE_REPLY_GEN_ENABLED: "true" }, request))
      .length,
    0,
  );
  assertEquals((await needsBudget(noBudget, request)).length, 0);
});

Deno.test("隱私牆（PR-7c）：AI 回覆的生成與它執行時載入的每一支，都碰不到私訊的記憶、逐字稿與提示紀錄，也不載入全域生成與私訊的 prompt", async () => {
  const forbiddenWords = [
    "memory_summary",
    "memorySummary",
    "recent_facts",
    "recentFacts",
    "practice_chat_sessions",
    "practice_relationship_threads",
    "practice_hint_requests",
  ];
  const forbiddenModules = [
    "practice-chat/prompt.ts",
    "practice-chat/handler.ts",
    "practice-chat/circle_feed_handler.ts",
    "practice-chat/circle_generate.ts",
    "practice-chat/circle_store.ts",
  ];
  const seen = new Set<string>();
  const queue = ["circle_reply_gen.ts", "circle_reply_prompt.ts"].map((file) =>
    new URL(`./${file}`, import.meta.url).href
  );
  while (queue.length > 0) {
    const href = queue.shift()!;
    if (seen.has(href)) continue;
    seen.add(href);
    const label = href.split("/functions/")[1];
    assert(!forbiddenModules.includes(label), `執行時載入了 ${label}`);
    const source = await Deno.readTextFile(new URL(href));
    const code = withoutLeadingComments(source, label);
    for (const word of forbiddenWords) {
      assert(!code.includes(word), `${label} 碰到 ${word}`);
    }
    for (const spec of localImportsOf(source, label, { runtimeOnly: true })) {
      queue.push(new URL(spec, href).href);
    }
  }
  assert(seen.size > 10, `要真的走過 import 鏈（走了 ${seen.size} 支）`);
  assert(
    [...seen].some((href) => href.endsWith("/circle_user_store.ts")),
    "生成真的經過 M2 的封裝（不是繞過）",
  );
});

// ── 回報與靜音（PR-7d）──────────────────────────────────────────────────────

const REPORTS_ON: Partial<CircleHandlerDeps> = { reportsEnabled: true };
const REPORT_M2_CALLS = [
  "get_practice_circle_user_state",
  "set_practice_circle_mute",
  "insert_practice_circle_report",
];
/** 有串的基本資料：pb_001 的貼文底下，一樓是 pb_002、二樓是 pb_003（回一樓）。 */
/** 另加一則名冊裡的城市帳號的貼文（BASIC 的 city_taipei 不在名冊，本來就不顯示）。 */
const MUTE_THREADS: FakeOptions = {
  ...BASIC,
  circlePosts: [
    ...BASIC.circlePosts!,
    circleRow({ author: "city_weather", hour: 15, topic: "D21" }),
  ],
  threads: [threadRow(POST_KEY, 0, COMMENTS)],
};
const PB_002_POST = `c:pb_002:${TODAY}:0`;
const CITY_POST = `c:city_weather:${TODAY}:0`;

/** 回報的請求：預設回報路人 pb_001 的貼文冒犯。 */
function reportBody(overrides: Row = {}): Row {
  return {
    action: "report",
    targetKey: POST_KEY,
    reason: "offensive",
    ...overrides,
  };
}

function reportOf(calls: Array<{ fn: string; params: Row }>): Row | undefined {
  return calls.find((c) => c.fn === "insert_practice_circle_report")?.params;
}

function muteOf(calls: Array<{ fn: string; params: Row }>): Row | undefined {
  return calls.find((c) => c.fn === "set_practice_circle_mute")?.params;
}

function keysOf(items: ReadonlyArray<{ key: string }>): string[] {
  return items.map((i) => i.key);
}

function muteReadsOf(calls: Array<{ fn: string; params: Row }>): Row[] {
  return calls.filter((c) => c.fn === "get_practice_circle_user_state").map((
    c,
  ) => c.params);
}

/** 跑一次，收這段期間 console.log 與 console.warn 印的每一行。 */
async function withLogs<T>(
  run: () => Promise<T>,
): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = [];
  const log = console.log;
  const warn = console.warn;
  console.log = (line: string) => lines.push(String(line));
  console.warn = (line: string) => lines.push(String(line));
  try {
    return { result: await run(), lines };
  } finally {
    console.log = log;
    console.warn = warn;
  }
}

Deno.test("回報與靜音的旗標關著：回報 mode 回 404，什麼都不讀不寫；名單裡有東西，動態、串與個人頁也不讀不套用", async () => {
  const options: FakeOptions = {
    ...MUTE_THREADS,
    muted: { authors: ["pb_002", "pb_003", DRAWN], topics: ["D12", "D21"] },
  };
  for (
    const body of [
      reportBody(),
      { action: "mute", topic: "D12", muted: true },
      { action: "list_mutes" },
      {},
    ]
  ) {
    const off = await call("practice_circle_report", body, options, {
      ...LIKES_ON,
      ...REPLIES_ON,
    });
    assertEquals([off.status, off.json], [
      404,
      { error: "practice_circle_reports_unavailable" },
    ], JSON.stringify(body));
    assertEquals([off.calls, off.selects], [[], []], JSON.stringify(body));
  }
  const reads: Array<[CircleTestMode, Row]> = [
    ["practice_circle_feed", {}],
    ["practice_circle_feed", { tab: "following" }],
    ["practice_circle_feed", { topic: "D21" }],
    ["practice_circle_thread", { postKey: POST_KEY }],
    ["practice_circle_thread", { postKey: PB_002_POST }],
    ["practice_circle_profile", { authorId: "pb_002" }],
    ["practice_circle_profile", { authorId: "pb_003", tab: "replies" }],
  ];
  for (const [mode, body] of reads) {
    for (const flags of [{}, REPLIES_ON]) {
      const label = `${mode} ${JSON.stringify(body)} ${JSON.stringify(flags)}`;
      const off = await call(mode, body, options, flags);
      const unmuted = await call(
        mode,
        body,
        { ...options, muted: undefined },
        flags,
      );
      assertEquals(off.status, 200, label);
      assertEquals(off.json, unmuted.json, `${label}：名單裡有東西也不套用`);
      // 回報與靜音的寫入一律不碰；使用者狀態只在留言的旗標開著時為了未讀數與今天的則數讀（PR-7e），
      // 名單照樣不套用（上面那一行）。
      assert(
        !off.calls.some((c) =>
          c.fn === "set_practice_circle_mute" ||
          c.fn === "insert_practice_circle_report"
        ),
        label,
      );
      if (flags !== REPLIES_ON) {
        assert(!off.calls.some((c) => REPORT_M2_CALLS.includes(c.fn)), label);
      }
      assert(!("reports" in (off.json.features ?? {})), label);
      assert(!("muted" in (off.json.profile ?? {})), label);
    }
  }
});

Deno.test("回報與靜音的旗標開著、什麼都沒靜音：動態、串與個人頁除了 features.reports 與 profile.muted，跟關著時逐欄一樣；名單只讀一次、只讀他自己的", async () => {
  const flags = { ...LIKES_ON, ...REPLIES_ON };
  const reads: Array<[CircleTestMode, Row]> = [
    ["practice_circle_feed", {}],
    ["practice_circle_feed", { tab: "following" }],
    ["practice_circle_feed", { topic: "D12" }],
    ["practice_circle_thread", { postKey: POST_KEY }],
    ["practice_circle_profile", { authorId: "pb_001" }],
    ["practice_circle_profile", { authorId: "pb_003", tab: "replies" }],
  ];
  for (const [mode, body] of reads) {
    const label = `${mode} ${JSON.stringify(body)}`;
    const off = await call(mode, body, MUTE_THREADS, flags);
    const on = await call(mode, body, MUTE_THREADS, {
      ...flags,
      ...REPORTS_ON,
    });
    assertEquals(on.status, 200, label);
    const { features, profile, ...rest } = on.json;
    const { features: offFeatures, profile: offProfile, ...offRest } = off.json;
    assertEquals(rest, offRest, label);
    if (features) {
      assertEquals(features, { ...offFeatures, reports: true }, label);
    }
    if (profile) {
      assertEquals(profile, { ...offProfile, muted: false }, label);
    }
    assertEquals(muteReadsOf(on.calls), [{ p_user_id: USER }], label);
  }
});

Deno.test('handler：MOMENT_CIRCLE_REPORTS_ENABLED 不是 "true"、也不是測試帳號的 "test" 時，features 沒有 reports、不讀靜音名單，回報的請求跟還沒有這個 mode 時逐位元組一樣；"true" 開回報與靜音', async () => {
  const reportRequest = { mode: "practice_circle_report", ...reportBody() };
  const listRequest = { mode: "practice_circle_report", action: "list_mutes" };
  // 基準：不存在的 mode 走的路，就是合併回報之前 main 對 practice_circle_report 走的路
  // （validateRequest → 400 invalid_mode）。
  const unknownBody = { ...reportRequest, mode: "practice_circle_no_such_mode" };
  const cases: Array<
    [string | undefined, { id: string; email: string }]
  > = [
    ...[undefined, "", "1", "TRUE", " true", "false", "TEST", " test"]
      .map((flag): [string | undefined, { id: string; email: string }] => [
        flag,
        NORMAL_ACCOUNT,
      ]),
    // "test" 只開測試帳號（#260）。
    ["test", NORMAL_ACCOUNT],
    [" test", TEST_ACCOUNT],
    ["test ", TEST_ACCOUNT],
    ["TEST", TEST_ACCOUNT],
  ];
  for (const [flag, user] of cases) {
    const label = `${String(flag)}／${user.email}`;
    const env = {
      MOMENT_CIRCLE_ENABLED: "true",
      MOMENT_CIRCLE_REPORTS_ENABLED: flag,
    };
    const feed = await run({ env, drawEvents: [], user }, {
      mode: "practice_circle_feed",
    });
    assertEquals(
      [feed.response.status, feed.json.features],
      [200, { circle: true, replies: false, dmQuote: false }],
      `${label}：關著時跟之前逐位元組一樣`,
    );
    assert(
      !feed.state.rpcCalls.some((c) => REPORT_M2_CALLS.includes(c.fn)),
      `${label}：不讀靜音名單`,
    );
    const reported = makeFake({ env, drawEvents: [], user });
    const reportedResponse = await reported.handler(makeRequest(reportRequest));
    const base = makeFake({ env, drawEvents: [], user });
    const baseResponse = await base.handler(makeRequest(unknownBody));
    assertEquals(
      [reportedResponse.status, await reportedResponse.text()],
      [400, '{"error":"invalid_mode"}'],
      label,
    );
    assertEquals([baseResponse.status, await baseResponse.text()], [
      400,
      '{"error":"invalid_mode"}',
    ]);
    assertEquals(
      handlerTrace(reported.state),
      handlerTrace(base.state),
      `${label}：資料庫、RPC 與模型的呼叫也跟基準一樣`,
    );
    assert(
      !reported.state.rpcCalls.some((c) => M2_CALLS.includes(c.fn)),
      label,
    );
    // 讀已靜音清單（PR-7f）走同一個 mode：關著時一樣跟基準逐位元組相同。
    const listed = makeFake({ env, drawEvents: [], user });
    const listedResponse = await listed.handler(makeRequest(listRequest));
    const listBase = makeFake({ env, drawEvents: [], user });
    await listBase.handler(
      makeRequest({ ...listRequest, mode: "practice_circle_no_such_mode" }),
    );
    assertEquals(
      [listedResponse.status, await listedResponse.text()],
      [400, '{"error":"invalid_mode"}'],
      `${label}：清單`,
    );
    assertEquals(
      handlerTrace(listed.state),
      handlerTrace(listBase.state),
      `${label}：清單的資料庫、RPC 與模型的呼叫也跟基準一樣`,
    );
  }
  // 兩個旗標都開：真的進到 report()（先算限流、再寫），不是 400 invalid_mode。
  const bothOnEnv = {
    MOMENT_CIRCLE_ENABLED: "true",
    MOMENT_CIRCLE_REPORTS_ENABLED: "true",
  };
  const bothOn = makeFake({
    env: bothOnEnv,
    drawEvents: [],
    rpc: {
      set_practice_circle_mute: [{
        data: [{ muted: true, changed: true, outcome: null }],
      }],
    },
  });
  const bothOnResponse = await bothOn.handler(makeRequest({
    mode: "practice_circle_report",
    action: "mute",
    topic: "D12",
    muted: true,
  }));
  assertEquals(
    [bothOnResponse.status, await bothOnResponse.text()],
    [200, '{"muted":true,"changed":true,"capped":false}'],
  );
  assertEquals(
    bothOn.state.rpcCalls.map((c) => c.fn).filter((fn) =>
      fn === "increment_model_usage" || fn === "set_practice_circle_mute"
    ),
    ["increment_model_usage", "set_practice_circle_mute"],
    "先算限流再寫",
  );
  assertEquals(
    bothOn.state.rpcCalls.find((c) => c.fn === "increment_model_usage")
      ?.params.p_scope,
    "practice_circle_report",
  );
  // 讀已靜音清單（PR-7f）：也真的進到 report()，只讀名單、不算限流。
  const listOn = makeFake({
    env: bothOnEnv,
    drawEvents: [],
    rpc: {
      get_practice_circle_user_state: [{
        data: [{
          muted_authors: ["pb_002"],
          muted_topics: ["D12"],
          activity_seen_at: null,
          unread_activity: 0,
          replies_today: 0,
        }],
      }],
    },
  });
  const listOnResponse = await listOn.handler(makeRequest(listRequest));
  assertEquals(listOnResponse.status, 200);
  assertEquals(await listOnResponse.json(), {
    authors: [circleAuthorView("passerby", "pb_002")],
    topics: [{ topic: "D12", label: "美食" }],
  });
  assertEquals(
    listOn.state.rpcCalls.map((c) => c.fn).filter((fn) =>
      M2_CALLS.includes(fn)
    ),
    ["get_practice_circle_user_state"],
    "只讀名單，不算限流（M2_CALLS 含 increment_model_usage）",
  );
  // 生活圈關著、回報開著：生活圈整個不進來，照舊 400，跟基準一樣。
  for (const circle of [undefined, "false"]) {
    const env = {
      MOMENT_CIRCLE_ENABLED: circle,
      MOMENT_CIRCLE_REPORTS_ENABLED: "true",
    };
    const reported = makeFake({ env, drawEvents: [] });
    const reportedResponse = await reported.handler(makeRequest(reportRequest));
    const base = makeFake({ env, drawEvents: [] });
    await base.handler(makeRequest(unknownBody));
    assertEquals(
      [reportedResponse.status, await reportedResponse.text()],
      [400, '{"error":"invalid_mode"}'],
      String(circle),
    );
    assertEquals(
      handlerTrace(reported.state),
      handlerTrace(base.state),
      String(circle),
    );
  }
  // 開著：features 多一個 reports，動態讀靜音名單；名單的形狀不對（假的 Supabase 預設回 true）
  // 就回錯誤，不回可能含有被靜音內容的一頁。
  const on = await run({
    env: bothOnEnv,
    drawEvents: [],
    rpc: {
      get_practice_circle_user_state: [{
        data: [{
          activity_seen_at: null,
          intro_seen_at: null,
          muted_authors: [],
          muted_topics: [],
          unread_activity: 0,
          replies_today: 0,
        }],
      }],
    },
  }, { mode: "practice_circle_feed" });
  assertEquals([on.response.status, on.json.features], [200, {
    circle: true,
    replies: false,
    dmQuote: false,
    reports: true,
  }]);
  const unreadable = await run({ env: bothOnEnv, drawEvents: [] }, {
    mode: "practice_circle_feed",
  });
  assertEquals([unreadable.response.status, unreadable.json], [500, {
    error: "practice_circle_failed",
  }]);
});

Deno.test('handler（#260）：MOMENT_CIRCLE_REPORTS_ENABLED 是 "test" 時，測試帳號跟 "true" 一模一樣（真的過濾靜音、寫進回報與靜音），其他帳號跟沒設一模一樣', async () => {
  // 假 handler 的今天（`handler_test_fake.ts` 的 NOW）。
  const date = "2026-06-28";
  const shown = `c:pb_001:${date}:0`;
  const byMutedAuthor = `c:pb_002:${date}:0`;
  const onMutedTopic = `c:pb_003:${date}:0`;
  // 假的 RPC 每呼叫一次用掉一份，同一個請求可能讀好幾次：多給幾份。
  const always = (data: unknown) => Array.from({ length: 8 }, () => ({ data }));
  const rpc = {
    get_practice_circle_user_state: always([{
      activity_seen_at: null,
      intro_seen_at: null,
      muted_authors: ["pb_002"],
      muted_topics: ["D12"],
      unread_activity: 0,
      replies_today: 0,
    }]),
    list_practice_circle_posts: always([
      circleRow({ author: "pb_001", date, hour: 9, topic: "D13" }),
      circleRow({ author: "pb_002", date, hour: 10, topic: "D13" }),
      circleRow({ author: "pb_003", date, hour: 11, topic: "D12" }),
    ]),
    list_practice_circle_threads: always([]),
    list_practice_circle_branch: always([]),
    list_practice_circle_activity: always([]),
    list_practice_circle_interactions: always([]),
    insert_practice_circle_report: always([{ reported: true, outcome: null }]),
    set_practice_circle_mute: always([{
      muted: true,
      changed: true,
      outcome: null,
    }]),
  };
  const ask = async (
    flag: string | undefined,
    user: { id: string; email?: string | null },
    body: Row,
  ) => {
    const fake = makeFake({
      env: {
        MOMENT_CIRCLE_ENABLED: "true",
        MOMENT_CIRCLE_REPLIES_ENABLED: "true",
        MOMENT_CIRCLE_FAST_READ_ENABLED: "true",
        MOMENT_CIRCLE_REPORTS_ENABLED: flag,
      },
      drawEvents: [],
      user,
      rpc,
    });
    const { result: response, lines } = await withLogs(async () => {
      const answer = await fake.handler(makeRequest(body));
      await drainWithin(fake.state.backgroundTasks, 5000, "背景工作");
      return answer;
    });
    const text = await response.text();
    return {
      status: response.status,
      json: JSON.parse(text),
      calls: fake.state.rpcCalls,
      // 逐項比的部分：回應、資料庫與 RPC 與模型的呼叫、log 的事件。
      seen: [
        response.status,
        text,
        handlerTrace(fake.state),
        logEvents(lines),
      ],
    };
  };
  const feeds: Row[] = [
    { mode: "practice_circle_feed" },
    { mode: "practice_circle_feed", readVersion: 2 },
    { mode: "practice_circle_feed_read", readVersion: 2 },
  ];
  const profile = { mode: "practice_circle_profile", authorId: "pb_002" };
  const report = {
    mode: "practice_circle_report",
    ...reportBody({ targetKey: shown }),
  };
  const mute = {
    mode: "practice_circle_report",
    action: "mute",
    topic: "D12",
    muted: true,
  };
  const listMutes = { mode: "practice_circle_report", action: "list_mutes" };
  const reports: Row[] = [report, mute, listMutes];
  // 假的 Supabase 讀不到方案，送出留言一律回 500（同留言的旗標那個測試）：另外比有沒有去讀靜音名單。
  const reply = {
    mode: "practice_circle_reply",
    ...replyBody({ postKey: shown, parentKey: shown }),
  };
  for (
    const body of [
      ...feeds,
      profile,
      { mode: "practice_circle_thread", postKey: shown },
      { mode: "practice_circle_thread_read", readVersion: 2, postKey: shown },
      { mode: "practice_circle_activity" },
      ...reports,
      reply,
    ] as Row[]
  ) {
    const label = JSON.stringify(body);
    const tested = await ask("test", TEST_ACCOUNT, body);
    assertEquals(
      tested.seen,
      (await ask("true", TEST_ACCOUNT, body)).seen,
      `${label}：測試帳號跟 "true" 一樣`,
    );
    const normal = await ask("test", NORMAL_ACCOUNT, body);
    assertEquals(
      normal.seen,
      (await ask(undefined, NORMAL_ACCOUNT, body)).seen,
      `${label}：其他帳號跟沒設一樣`,
    );
    // 一樣，不是因為兩邊一起失敗：該成功的都成功，其他帳號只有回報這個 mode 進不去。
    if (body === reply) {
      const readsMute = (calls: Array<{ fn: string }>) =>
        calls.some((c) => c.fn === "get_practice_circle_user_state");
      assertEquals([tested.calls, normal.calls].map(readsMute), [true, false]);
    } else if (reports.includes(body)) {
      assertEquals(tested.status, 200, label);
      assertEquals(
        [normal.status, normal.json],
        [400, { error: "invalid_mode" }],
        label,
      );
    } else assertEquals([tested.status, normal.status], [200, 200], label);
  }
  // 也不是因為兩邊都關著：測試帳號真的過濾、真的寫進去，其他帳號真的沒有。
  for (const body of feeds) {
    const label = JSON.stringify(body);
    const tested = await ask("test", TEST_ACCOUNT, body);
    assertEquals(tested.json.features.reports, true, label);
    assertEquals(keysOf(tested.json.items), [shown], label);
    const normal = await ask("test", NORMAL_ACCOUNT, body);
    assert(!("reports" in normal.json.features), label);
    assertEquals(
      keysOf(normal.json.items),
      [onMutedTopic, byMutedAuthor, shown],
      label,
    );
  }
  assertEquals(
    (await ask("test", TEST_ACCOUNT, profile)).json.profile.muted,
    true,
  );
  assert(
    !("muted" in (await ask("test", NORMAL_ACCOUNT, profile)).json.profile),
  );
  const reported = await ask("test", TEST_ACCOUNT, report);
  assertEquals(reported.json, {
    reported: true,
    duplicate: false,
    capped: false,
  });
  assertEquals(
    reported.calls.filter((c) => c.fn === "insert_practice_circle_report")
      .map((c) => c.params),
    [{
      p_user_id: TEST_ACCOUNT.id,
      p_target_key: shown,
      p_reason: "offensive",
    }],
  );
  const muted = await ask("test", TEST_ACCOUNT, mute);
  assertEquals(muted.json, { muted: true, changed: true, capped: false });
  assertEquals(
    muted.calls.filter((c) => c.fn === "set_practice_circle_mute")
      .map((c) => c.params.p_user_id),
    [TEST_ACCOUNT.id],
  );
  assertEquals((await ask("test", TEST_ACCOUNT, listMutes)).json, {
    authors: [circleAuthorView("passerby", "pb_002")],
    topics: [{ topic: "D12", label: "美食" }],
  });
  // 信箱要一字不差：沒有信箱、空的、大小寫不同、前後多了空白，都不是測試帳號。
  for (
    const email of [
      undefined,
      null,
      "",
      TEST_ACCOUNT.email.toUpperCase(),
      ` ${TEST_ACCOUNT.email}`,
      `${TEST_ACCOUNT.email} `,
    ]
  ) {
    const user = { id: TEST_ACCOUNT.id, email };
    for (const body of [...feeds, profile, ...reports]) {
      assertEquals(
        (await ask("test", user, body)).seen,
        (await ask(undefined, user, body)).seen,
        `${JSON.stringify(email)}：${JSON.stringify(body)}`,
      );
    }
  }
});

Deno.test("靜音（動態）：拿掉被靜音帳號與話題的貼文，熱門話題也不列；預覽拿掉被靜音帳號的留言，連同接在底下的回覆", async () => {
  const base = await call("practice_circle_feed", {}, MUTE_THREADS, REPORTS_ON);
  const baseKeys = keysOf(base.json.items);
  for (const key of [PB_002_POST, CITY_POST, POST_KEY]) {
    assert(baseKeys.includes(key), `基準要有 ${key}`);
  }
  assert(baseKeys.some((k) => k.startsWith(`g:${DRAWN}:`)), "基準要有她");
  const topicsOf = (res: { json: { trending: Array<{ topic: string }> } }) =>
    res.json.trending.map((t) => t.topic);
  assert(
    topicsOf(base).includes("D13") && topicsOf(base).includes("D21"),
    JSON.stringify(topicsOf(base)),
  );
  const basePost = base.json.items.find((i: { key: string }) =>
    i.key === POST_KEY
  );
  assertEquals(keysOf(basePost.thread.preview), [
    `${POST_KEY}#w0.1`,
    `${POST_KEY}#w0.2`,
  ]);
  assertEquals(basePost.counts.replies, 2);

  const res = await call("practice_circle_feed", {}, {
    ...MUTE_THREADS,
    muted: { authors: ["pb_002", DRAWN], topics: ["D21"] },
  }, REPORTS_ON);
  assertEquals(res.status, 200);
  assertEquals(res.json.features, {
    circle: true,
    replies: false,
    dmQuote: false,
    reports: true,
  });
  assertEquals(
    keysOf(res.json.items).sort(),
    baseKeys.filter((k) =>
      k !== PB_002_POST && k !== CITY_POST && !k.startsWith(`g:${DRAWN}:`)
    ).sort(),
    "pb_002 的貼文、D21 的貼文與她的貼文都拿掉",
  );
  assertEquals(
    topicsOf(res),
    topicsOf(base).filter((t) => t !== "D13" && t !== "D21"),
    "熱門話題只算看得到的貼文",
  );
  const post = res.json.items.find((i: { key: string }) => i.key === POST_KEY);
  assertEquals(post.thread.preview, [], "一樓是 pb_002，接在底下的二樓（pb_003）也不顯示");
  assertEquals(post.counts.replies, 0);
  assertEquals(muteReadsOf(res.calls), [{ p_user_id: USER }]);

  // 追蹤中只有她的貼文：她被靜音就是空的。
  const following = await call("practice_circle_feed", { tab: "following" }, {
    ...MUTE_THREADS,
    muted: { authors: [DRAWN] },
  }, REPORTS_ON);
  assertEquals([following.status, following.json.items], [200, []]);
});

Deno.test("靜音（動態的話題篩選）：用被靜音的話題篩選直接回空的一頁、不讀貼文；沒被靜音的話題照常", async () => {
  const options: FakeOptions = { ...MUTE_THREADS, muted: { topics: ["D21"] } };
  const base = await call("practice_circle_feed", { topic: "D21" }, MUTE_THREADS, REPORTS_ON);
  assertEquals(keysOf(base.json.items), [CITY_POST], "基準：D21 篩得到城市帳號的貼文");
  const muted = await call("practice_circle_feed", { topic: "D21" }, options, REPORTS_ON);
  assertEquals([muted.status, muted.json], [200, {
    items: [],
    nextCursor: null,
    trending: [],
    features: { circle: true, replies: false, dmQuote: false, reports: true },
    serverNow: NOW.toISOString(),
  }]);
  assert(!muted.calls.some((c) => c.fn === "list_practice_circle_posts"), "不讀貼文");
  const other = await call("practice_circle_feed", { topic: "D12" }, options, REPORTS_ON);
  assertEquals(keysOf(other.json.items), [POST_KEY]);
  // 留言的旗標也開著（PR-7e）：空的一頁照樣帶鈴鐺的未讀數（第一頁），位置同一般的一頁。
  const withActivity = await call("practice_circle_feed", { topic: "D21" }, {
    ...options,
    userState: { unread_activity: 2 },
  }, { ...REPORTS_ON, ...REPLIES_ON });
  assertEquals(withActivity.status, 200);
  assertEquals(withActivity.json.items, []);
  assertEquals(withActivity.json.activity, { unread: 2 });
  assertEquals(Object.keys(withActivity.json), [
    "items",
    "nextCursor",
    "trending",
    "features",
    "activity",
    "serverNow",
  ]);
});

Deno.test("靜音名單讀不到或形狀不對：動態、串、個人頁回 500；送出留言回 500、不寫；回報與靜音本身不讀名單，照常", async () => {
  const broken: FakeOptions = { ...MUTE_THREADS, muteReadError: true };
  const reads: Array<[CircleTestMode, Row]> = [
    ["practice_circle_feed", {}],
    ["practice_circle_feed", { tab: "following" }],
    ["practice_circle_feed", { topic: "D12" }],
    ["practice_circle_thread", { postKey: POST_KEY }],
    ["practice_circle_profile", { authorId: "pb_001" }],
    ["practice_circle_profile", { authorId: "pb_003", tab: "replies" }],
  ];
  for (const [mode, body] of reads) {
    const res = await call(mode, body, broken, REPORTS_ON);
    assertEquals(
      [res.status, res.json],
      [500, { error: "practice_circle_failed" }],
      `${mode} ${JSON.stringify(body)}`,
    );
  }
  const reply = await call("practice_circle_reply", replyBody(), broken, {
    ...REPLIES_ON,
    ...REPORTS_ON,
  });
  assertEquals([reply.status, reply.json], [500, {
    error: "practice_circle_failed",
  }]);
  assertEquals(insertOf(reply.calls), undefined, "不寫");
  for (const body of [reportBody(), { action: "mute", topic: "D12", muted: true }]) {
    const res = await call("practice_circle_report", body, broken, REPORTS_ON);
    assertEquals(res.status, 200, JSON.stringify(body));
    assertEquals(muteReadsOf(res.calls), [], JSON.stringify(body));
  }
});

Deno.test("讀讚與讀靜音名單的預設期限都是 1.5 秒（規格 7.1、8.5 末；測試注入的短期限蓋不到預設值）", () => {
  assertEquals(CIRCLE_LIKES_READ_DEADLINE_MS, 1_500);
  assertEquals(CIRCLE_MUTE_READ_DEADLINE_MS, 1_500);
});

Deno.test("讀靜音名單卡住：過了期限就取消、回 500 讓 App 重試，不等它（同讀讚的期限）；送出留言不寫", async () => {
  const cases: Array<[CircleTestMode, Row]> = [
    ["practice_circle_feed", {}],
    ["practice_circle_thread", { postKey: POST_KEY }],
    ["practice_circle_profile", { authorId: "pb_001" }],
    ["practice_circle_reply", replyBody()],
  ];
  for (const [mode, body] of cases) {
    for (const honorsAbort of [false, true]) {
      const label = `${mode}／${honorsAbort ? "支援取消" : "不支援取消"}`;
      let release!: () => void;
      const stall: LikesStall = {
        release: new Promise<void>((resolve) => {
          release = resolve;
        }),
        honorsAbort,
        aborted: false,
      };
      // 卡住的讀取 1 秒後才放行：沒有期限的話會等到那時候。
      const releaseTimer = setTimeout(() => release(), 1_000);
      const started = Date.now();
      const { result: res, lines } = await withLogs(() =>
        call(mode, body, { ...MUTE_THREADS, muteReadStall: stall }, {
          ...REPLIES_ON,
          ...REPORTS_ON,
          muteReadDeadlineMs: 20,
        })
      );
      const elapsed = Date.now() - started;
      clearTimeout(releaseTimer);
      release();
      assertEquals(
        [res.status, res.json],
        [500, { error: "practice_circle_failed" }],
        label,
      );
      assert(elapsed < 800, `${label}：沒有等卡住的讀取（${elapsed}ms）`);
      assertEquals(stall.aborted, honorsAbort, `${label}：期限到了就取消`);
      assert(
        lines.some((line) =>
          JSON.parse(line).event === "practice_circle_mute_timeout"
        ),
        `${label}：記一筆`,
      );
      assertEquals(insertOf(res.calls), undefined, `${label}：不寫`);
    }
  }
});

Deno.test("靜音（串詳情）：被靜音帳號的留言連同底下的回覆不顯示；它給你的回覆與按讚不顯示，接在它底下的你的回覆也不顯示；你自己的照常", async () => {
  const mine = branchRow("2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e", {
    body: "我先",
  });
  const aiMuted = aiBranchRow("3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f", mine, {
    author_id: "pb_004",
  });
  const mineUnderMuted = branchRow("4d5e6f7a-8b9c-4d0e-9f1a-3b4c5d6e7f80", {
    parent_ref: `u:${aiMuted.id}`,
    body: "回它",
    created_at: "2026-12-10T15:40:00Z",
  });
  const mineToSecond = branchRow("5e6f7a8b-9c0d-4e1f-8a2b-4c5d6e7f8091", {
    parent_ref: `${POST_KEY}#w0.2`,
    body: "回二樓",
    created_at: "2026-12-10T15:05:00Z",
  });
  const mineToFirst = branchRow("6f7a8b9c-0d1e-4f2a-9b3c-5d6e7f8091a2", {
    parent_ref: `${POST_KEY}#w0.1`,
    body: "回一樓",
    created_at: "2026-12-10T15:10:00Z",
  });
  const likeMuted = aiBranchRow(
    "7a8b9c0d-1e2f-4a3b-8c4d-6e7f8091a2b3",
    mineToFirst,
    {
      author_id: "pb_004",
      action: "like",
      body: null,
      visible_at: "2026-12-10T15:20:00Z",
    },
  );
  const mineAgain = branchRow("8b9c0d1e-2f3a-4b4c-9d5e-7f8091a2b3c4", {
    body: "再一則",
    created_at: "2026-12-10T15:15:00Z",
  });
  const aiShown = aiBranchRow("9c0d1e2f-3a4b-4c5d-8e6f-8091a2b3c4d5", mineAgain, {
    visible_at: "2026-12-10T15:45:00Z",
  });
  const options: FakeOptions = {
    ...MUTE_THREADS,
    branchRows: [
      mine,
      aiMuted,
      mineUnderMuted,
      mineToSecond,
      mineToFirst,
      likeMuted,
      mineAgain,
      aiShown,
    ],
  };
  const flags = { ...REPLIES_ON, ...REPORTS_ON };
  const body = { postKey: POST_KEY };
  const nodeKeys = (res: { json: { myBranch: Array<{ key: string }> } }) =>
    keysOf(res.json.myBranch).sort();
  const firstReplyOf = (res: { json: { myBranch: Array<Row> } }) =>
    res.json.myBranch.find((n) => n.key === `u:${mineToFirst.id}`)!;

  const base = await call("practice_circle_thread", body, options, flags);
  assertEquals(base.status, 200);
  assertEquals(keysOf(base.json.comments), [
    `${POST_KEY}#w0.1`,
    `${POST_KEY}#w0.2`,
  ]);
  assertEquals(
    nodeKeys(base),
    [mine, aiMuted, mineUnderMuted, mineToSecond, mineToFirst, mineAgain, aiShown]
      .map((r) => `u:${r.id}`).sort(),
  );
  assertEquals(
    [firstReplyOf(base).likes, firstReplyOf(base).likedBy],
    [1, circleAuthorView("passerby", "pb_004")],
  );

  const res = await call("practice_circle_thread", body, {
    ...options,
    muted: { authors: ["pb_003", "pb_004"] },
  }, flags);
  assertEquals(res.status, 200);
  assertEquals(keysOf(res.json.comments), [`${POST_KEY}#w0.1`], "二樓（pb_003）不顯示");
  assertEquals(
    nodeKeys(res),
    [mine, mineToFirst, mineAgain, aiShown].map((r) => `u:${r.id}`).sort(),
    "pb_004 給你的回覆、你回它的、你回二樓的都不顯示",
  );
  assertEquals(
    [firstReplyOf(res).likes, firstReplyOf(res).likedBy],
    [0, null],
    "pb_004 按的讚不顯示",
  );
  assertEquals(
    [res.json.post.counts.replies, res.json.post.thread.myBranchCount],
    [5, 4],
  );
  assertEquals(res.json.post.canReply, true);
  assertEquals(muteReadsOf(res.calls), [{ p_user_id: USER }]);

  // 被靜音帳號的貼文：自己點進來照樣打得開，但整串不收留言。
  const authorMuted = await call("practice_circle_thread", {
    postKey: PB_002_POST,
  }, { ...MUTE_THREADS, muted: { authors: ["pb_002"] } }, flags);
  assertEquals(authorMuted.status, 200);
  assertEquals(
    [authorMuted.json.post.author.id, authorMuted.json.post.canReply],
    ["pb_002", false],
  );
  const authorShown = await call("practice_circle_thread", {
    postKey: PB_002_POST,
  }, MUTE_THREADS, flags);
  assertEquals(authorShown.json.post.canReply, true);
});

Deno.test("靜音不影響 AI 回覆的生成：你回一樓之後才靜音一樓的帳號，串詳情不顯示那一段，懶補照樣用沒過濾的上文生成", async () => {
  const mine = branchRow(replyIdOf(1), {
    parent_ref: `${POST_KEY}#w0.1`,
    body: "回一樓",
    created_at: "2026-12-10T15:00:00Z",
  });
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, [{
      n: 1,
      parent_n: null,
      author_kind: "passerby",
      author_id: "pb_002",
      body: "被靜音的一樓",
      offset_min: 10,
    }])],
    muted: { authors: ["pb_002"] },
    branchRows: [mine],
    pendingAiReplies: [{
      id: NODE,
      post_key: POST_KEY,
      attempt_count: 0,
      claimable: true,
      visible_at: "2026-12-10T16:00:00Z",
    }],
    aiReplies: {
      [NODE]: {
        post_key: POST_KEY,
        parent_ref: `u:${mine.id}`,
        author_kind: "passerby",
        author_id: "pb_002",
        depth: 0,
      },
    },
  };
  const model = replyModel();
  const tasks: Promise<void>[] = [];
  const res = await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    options,
    replyGenOn(model, tasks, REPORTS_ON),
  );
  assertEquals(res.status, 200);
  assertEquals(
    [res.json.comments, res.json.myBranch],
    [[], []],
    "一樓連同你回它的那一則都不顯示",
  );
  assertEquals(tasks.length, 1, "照樣懶補");
  await Promise.all(tasks);
  assertEquals(genCallsOf(res.calls).map((c) => c.fn), [
    "list_practice_circle_pending_ai_replies",
    "reserve_practice_circle_ai_reply",
    "commit_practice_circle_ai_reply",
  ]);
  const prompt = model.replies()[0].messages[1].content;
  assert(prompt.includes("被靜音的一樓"), "上文接得上被靜音的一樓");
  assert(prompt.includes("<user_reply_untrusted>回一樓</user_reply_untrusted>"));
});

Deno.test("靜音（個人頁）：被靜音的帳號照樣打得開、回 muted；貼文照常列（話題靜音只管動態），預覽拿掉被靜音帳號的留言；回覆分頁拿掉被靜音帳號的留言與接在底下的", async () => {
  const options: FakeOptions = {
    ...MUTE_THREADS,
    muted: { authors: ["pb_001", "pb_003"], topics: ["D12"] },
  };
  const own = await call("practice_circle_profile", { authorId: "pb_001" }, options, REPORTS_ON);
  assertEquals(own.status, 200);
  assertEquals(own.json.profile.muted, true);
  assertEquals(keysOf(own.json.items), [POST_KEY], "作者與話題都被靜音，個人頁照樣列");
  assertEquals(
    keysOf(own.json.items[0].thread.preview),
    [`${POST_KEY}#w0.1`],
    "二樓（pb_003）不顯示",
  );
  const other = await call("practice_circle_profile", { authorId: "pb_002" }, options, REPORTS_ON);
  assertEquals(other.json.profile.muted, false);
  const commentKeysOf = (res: { json: { items: Array<{ comment: { key: string } }> } }) =>
    res.json.items.map((i) => i.comment.key);

  const base = await call("practice_circle_profile", {
    authorId: "pb_003",
    tab: "replies",
  }, MUTE_THREADS, REPORTS_ON);
  assertEquals(commentKeysOf(base), [`${POST_KEY}#w0.2`]);
  assertEquals(base.json.profile.muted, false);
  const mutedSelf = await call("practice_circle_profile", {
    authorId: "pb_003",
    tab: "replies",
  }, options, REPORTS_ON);
  assertEquals([mutedSelf.status, mutedSelf.json.items], [200, []], "被靜音帳號自己的回覆分頁是空的");
  assertEquals(mutedSelf.json.profile.muted, true);
  const mutedParent = await call("practice_circle_profile", {
    authorId: "pb_003",
    tab: "replies",
  }, { ...MUTE_THREADS, muted: { authors: ["pb_002"] } }, REPORTS_ON);
  assertEquals(mutedParent.json.items, [], "二樓接在被靜音的一樓底下，也不列");
  assertEquals(mutedParent.json.profile.muted, false);
  // 預審 P2：每一筆都帶著貼文的作者與內文，貼文的作者被靜音就不列（你點進來的是 pb_003 的頁面）。
  const mutedPostAuthor = await call("practice_circle_profile", {
    authorId: "pb_003",
    tab: "replies",
  }, { ...MUTE_THREADS, muted: { authors: ["pb_001"] } }, REPORTS_ON);
  assertEquals(
    [mutedPostAuthor.status, mutedPostAuthor.json.items, mutedPostAuthor.json.nextCursor],
    [200, [], null],
    "貼文的作者被靜音：不列，不帶出那則貼文",
  );
  assertEquals(mutedPostAuthor.json.profile.muted, false);
  const mutedPostTopic = await call("practice_circle_profile", {
    authorId: "pb_003",
    tab: "replies",
  }, { ...MUTE_THREADS, muted: { topics: ["D12"] } }, REPORTS_ON);
  assertEquals(commentKeysOf(mutedPostTopic), [`${POST_KEY}#w0.2`], "話題靜音只管動態");
});

Deno.test("靜音（送出留言）：被靜音帳號的貼文回 409 author_muted；被靜音帳號的留言、接在底下的留言與它給你的回覆回 404；都不寫", async () => {
  const flags = { ...REPLIES_ON, ...REPORTS_ON };
  const postReply = replyBody({ postKey: PB_002_POST, parentKey: PB_002_POST });
  const authorMuted = await call("practice_circle_reply", postReply, {
    ...MUTE_THREADS,
    muted: { authors: ["pb_002"] },
  }, flags);
  assertEquals([authorMuted.status, authorMuted.json], [409, {
    error: "author_muted",
  }]);
  assertEquals(insertOf(authorMuted.calls), undefined);
  const authorShown = await call("practice_circle_reply", postReply, MUTE_THREADS, flags);
  assertEquals(authorShown.status, 200, "沒靜音時收");

  const mine = branchRow(replyIdOf(1), { created_at: "2026-12-10T15:00:00Z" });
  const aiMuted = aiBranchRow(NODE, mine, { author_id: "pb_004" });
  const options: FakeOptions = {
    ...MUTE_THREADS,
    branchRows: [mine, aiMuted],
    muted: { authors: ["pb_002", "pb_004"] },
  };
  const parents: Array<[string, string]> = [
    ["被靜音帳號的留言", `${POST_KEY}#w0.1`],
    ["接在被靜音帳號底下的留言", `${POST_KEY}#w0.2`],
    ["被靜音帳號給你的回覆", `u:${NODE}`],
  ];
  for (const [label, parentKey] of parents) {
    const res = await call("practice_circle_reply", replyBody({ parentKey }), options, flags);
    assertEquals([res.status, res.json], [404, { error: "parent_not_found" }], label);
    assertEquals(insertOf(res.calls), undefined, label);
    const shown = await call("practice_circle_reply", replyBody({ parentKey }), {
      ...options,
      muted: undefined,
    }, flags);
    assertEquals(shown.status, 200, `${label}：沒靜音時收`);
  }
});

Deno.test("靜音（送出留言）：插話的人選不含被靜音的帳號", async () => {
  const views = circleCommentViews({
    postKey: POST_KEY,
    waves: [{ wave: 0, comments: COMMENTS }],
    postedAt: new Date(`${TODAY}T09:00:00+08:00`),
    now: NOW,
    isViral: false,
  });
  const responderFor = (replyId: string, comments: CircleCommentView[]) =>
    circleReplyResponder({
      userId: USER,
      replyId,
      postKey: POST_KEY,
      target: {
        kind: "post",
        postAuthor: { kind: "passerby", id: "pb_001" },
        comments,
      },
    });
  // 找一個 replyId：沒靜音時換成二樓的 pb_003 來回，而且決策閘說要回應（會帶 AI 的作者）。
  let replyId: string | null = null;
  for (let n = 0; n < 2000 && replyId === null; n++) {
    const id = replyIdOf(n);
    const responder = responderFor(id, views);
    if (
      responder?.swapped && responder.id === "pb_003" &&
      planFor({ replyId: id, responder }).ai !== null
    ) {
      replyId = id;
    }
  }
  assert(replyId, "找得到換成 pb_003、而且會回應的 replyId");
  const flags = { ...REPLIES_ON, ...REPORTS_ON };
  const base = await call("practice_circle_reply", replyBody({ replyId }), MUTE_THREADS, flags);
  assertEquals(base.status, 200);
  assertEquals(insertOf(base.calls)?.p_ai_author_id, "pb_003", "沒靜音時換成 pb_003");
  const muted = await call("practice_circle_reply", replyBody({ replyId }), {
    ...MUTE_THREADS,
    muted: { authors: ["pb_003"] },
  }, flags);
  assertEquals(muted.status, 200);
  const insert = insertOf(muted.calls);
  assert(insert, "照樣寫進去");
  assert(insert.p_ai_author_id !== "pb_003", "不會換成被靜音的帳號");
  const expected = responderFor(
    replyId,
    views.filter((c) => c.author.id !== "pb_003"),
  );
  assertEquals(
    aiParamsIn(insert),
    aiParamsOf(planFor({ replyId, responder: expected })),
    "照拿掉被靜音帳號之後的人選算",
  );
});

Deno.test("回報：貼文、留言、AI 給你的回覆與帳號都收；只送帳號、鍵與原因；不限 7 天；靜音之前看到的留言也能回報；log 不記帳號與鍵", async () => {
  const oldDate = addDaysToIsoDate(TODAY, -30);
  const herDay8 = addDaysToIsoDate(TODAY, -7);
  const options: FakeOptions = {
    ...MUTE_THREADS,
    circlePosts: [
      ...MUTE_THREADS.circlePosts!,
      circleRow({ author: "pb_001", date: oldDate, hour: 9, topic: "D12" }),
    ],
    herPosts: [...BASIC.herPosts!, herRow(DRAWN, herDay8, 0)],
    muted: { authors: ["pb_002"] },
  };
  const cases: Array<[string, string, string]> = [
    ["路人的貼文", POST_KEY, "post"],
    ["城市帳號的貼文", CITY_POST, "post"],
    ["她的貼文", `g:${DRAWN}:${TODAY}:0`, "post"],
    ["第 8 天的她的貼文", `g:${DRAWN}:${herDay8}:0`, "post"],
    ["30 天前的貼文", `c:pb_001:${oldDate}:0`, "post"],
    ["看得到的留言", `${POST_KEY}#w0.2`, "comment"],
    ["被靜音帳號的留言（靜音之前看到的）", `${POST_KEY}#w0.1`, "comment"],
    ["AI 給你的回覆（M2 確認）", `u:${NODE}`, "node"],
    ["路人帳號", "pb_001", "account"],
    ["被靜音的帳號", "pb_002", "account"],
    ["城市帳號", "city_weather", "account"],
    ["抽到的她", DRAWN, "account"],
  ];
  for (const [label, targetKey, target] of cases) {
    const { result: res, lines } = await withLogs(() =>
      call(
        "practice_circle_report",
        reportBody({ targetKey, reason: "avatar_real_person" }),
        options,
        REPORTS_ON,
      )
    );
    assertEquals([res.status, res.json], [200, {
      reported: true,
      duplicate: false,
      capped: false,
    }], label);
    assertEquals(reportOf(res.calls), {
      p_user_id: USER,
      p_target_key: targetKey,
      p_reason: "avatar_real_person",
    }, label);
    assertEquals(
      res.calls.filter((c) => c.fn === "increment_model_usage").map((c) =>
        c.params
      ),
      [{
        p_user_id: USER,
        p_scope: "practice_circle_report",
        p_minute_limit: 30,
        p_daily_limit: 300,
      }],
      label,
    );
    assertEquals(muteReadsOf(res.calls), [], `${label}：回報不讀靜音名單`);
    assertEquals(lines.map((line) => JSON.parse(line)), [{
      level: "info",
      event: "practice_circle_report",
      outcome: "reported",
      target,
      reason: "avatar_real_person",
    }], label);
    for (const line of lines) {
      assert(!line.includes(targetKey) && !line.includes(USER), `${label}：${line}`);
    }
  }
  for (const reason of CIRCLE_REPORT_REASONS) {
    const res = await call("practice_circle_report", reportBody({ reason }), options, REPORTS_ON);
    assertEquals([res.status, reportOf(res.calls)?.p_reason], [200, reason]);
  }
});

/** 這次請求印的 log 裡，事件是 `event` 的那幾行（解析成物件）。 */
function eventsOf(lines: string[], event: string): Row[] {
  return lines.map((line) => JSON.parse(line) as Row).filter((l) => l.event === event);
}

Deno.test("回報：看不到的對象回 404、不寫；格式不對回 400，什麼都不讀不寫；讀不到回 500、不寫；每一種都記一筆（不記帳號與鍵）", async () => {
  const notFound: Array<[string, string, string]> = [
    ["沒抽到的她的貼文", `g:${UNDRAWN}:${TODAY}:0`, "post"],
    ["她超過 14 天的貼文", `g:${DRAWN}:${addDaysToIsoDate(TODAY, -14)}:0`, "post"],
    ["沒抽到的她", UNDRAWN, "account"],
    ["不在名冊的路人", "pb_999", "account"],
    ["不在名冊的城市帳號", "city_nowhere", "account"],
    ["不在名冊的她", "practice_girl_999", "account"],
    ["找不到的貼文", `c:pb_001:${TODAY}:1`, "post"],
    ["明天的貼文", `c:pb_001:${addDaysToIsoDate(TODAY, 1)}:0`, "post"],
    ["有條件領域沒開的貼文", `c:pb_003:${TODAY}:0`, "post"],
    ["還沒到時間的留言", `${POST_KEY}#w0.3`, "comment"],
    ["沒有這則留言", `${POST_KEY}#w0.9`, "comment"],
    ["沒有這一波", `${POST_KEY}#w1.1`, "comment"],
    ["看不到的貼文底下的留言", `c:pb_003:${TODAY}:0#w0.1`, "comment"],
  ];
  for (const [label, targetKey, target] of notFound) {
    const { result: res, lines } = await withLogs(() =>
      call(
        "practice_circle_report",
        reportBody({ targetKey }),
        MUTE_THREADS,
        REPORTS_ON,
      )
    );
    assertEquals([res.status, res.json], [404, { error: "target_not_found" }], label);
    assertEquals(reportOf(res.calls), undefined, label);
    assertEquals(eventsOf(lines, "practice_circle_report"), [{
      level: "info",
      event: "practice_circle_report",
      outcome: "target_not_found",
      target,
      reason: "offensive",
    }], label);
  }

  const invalid: Row[] = [
    {},
    { action: "report" },
    { action: "unreport", targetKey: POST_KEY, reason: "offensive" },
    reportBody({ reason: "spam" }),
    reportBody({ reason: "OFFENSIVE" }),
    reportBody({ reason: undefined }),
    reportBody({ targetKey: undefined }),
    reportBody({ targetKey: 7 }),
    reportBody({ targetKey: "nope" }),
    reportBody({ targetKey: "" }),
    reportBody({ targetKey: `${POST_KEY} ` }),
    reportBody({ targetKey: "c:pb_001:2026-02-30:0" }),
    reportBody({ targetKey: `${POST_KEY}#w0.01` }),
    reportBody({ targetKey: `${POST_KEY}#w3.1` }),
    reportBody({ targetKey: `${POST_KEY}#w0.1#w0.1` }),
    reportBody({ targetKey: `#w0.1` }),
    reportBody({ targetKey: `u:${NODE.toUpperCase()}` }),
    reportBody({ targetKey: NODE }),
    reportBody({ targetKey: "PB_001" }),
    reportBody({ targetKey: "pb_1" }),
  ];
  for (const body of invalid) {
    const { result: res, lines } = await withLogs(() =>
      call("practice_circle_report", body, MUTE_THREADS, REPORTS_ON)
    );
    assertEquals([res.status, res.json], [400, { error: "invalid_report_request" }], JSON.stringify(body));
    assertEquals([res.calls, res.selects], [[], []], JSON.stringify(body));
    assertEquals(lines.map((line) => JSON.parse(line)), [{
      level: "info",
      event: "practice_circle_report_invalid",
    }], `只記事件名：${JSON.stringify(body)}`);
  }

  const broken: Array<[string, string, FakeOptions]> = [
    ["貼文讀不到", POST_KEY, { ...MUTE_THREADS, circlePostsError: true }],
    ["串讀不到", `${POST_KEY}#w0.1`, { ...MUTE_THREADS, threadsError: true }],
    ["她抽到哪幾位讀不到（帳號）", DRAWN, { ...MUTE_THREADS, drawError: true }],
    ["她抽到哪幾位讀不到（貼文）", `g:${DRAWN}:${TODAY}:0`, { ...MUTE_THREADS, drawError: true }],
  ];
  for (const [label, targetKey, options] of broken) {
    const { result: res, lines } = await withLogs(() =>
      call("practice_circle_report", reportBody({ targetKey }), options, REPORTS_ON)
    );
    assertEquals([res.status, res.json], [500, { error: "practice_circle_failed" }], label);
    assertEquals(reportOf(res.calls), undefined, label);
    assertEquals(
      eventsOf(lines, "practice_circle_report").map((l) => l.outcome),
      ["error"],
      label,
    );
  }
});

Deno.test("回報：同一個對象同一個原因再回報算回報了；每天滿了回 capped（不用 429）；M2 說看不到的分支節點 404；寫不進去或回傳不對 500；太快 429、計數表壞掉照常寫", async () => {
  const node = reportBody({ targetKey: `u:${NODE}` });
  const cases: Array<[string, FakeOptions, number, Row]> = [
    ["已經回報過", { reportRow: { reported: false, outcome: "duplicate" } }, 200, {
      reported: true,
      duplicate: true,
      capped: false,
    }],
    ["今天滿了", { reportRow: { reported: false, outcome: "cap_reached" } }, 200, {
      reported: false,
      duplicate: false,
      capped: true,
    }],
    ["M2 說看不到", { reportRow: { reported: false, outcome: "target_not_found" } }, 404, {
      error: "target_not_found",
    }],
    ["寫不進去", { reportError: true }, 500, { error: "practice_circle_failed" }],
    ["回傳不對", { reportRow: { reported: true, outcome: "duplicate" } }, 500, {
      error: "practice_circle_failed",
    }],
    ["不認得的結果", { reportRow: { reported: false, outcome: "surprise" } }, 500, {
      error: "practice_circle_failed",
    }],
  ];
  const outcomes = ["duplicate", "cap_reached", "target_not_found", "error", "error", "error"];
  for (const [i, [label, options, status, json]] of cases.entries()) {
    const { result: res, lines } = await withLogs(() =>
      call("practice_circle_report", node, { ...MUTE_THREADS, ...options }, REPORTS_ON)
    );
    assertEquals([res.status, res.json], [status, json], label);
    assertEquals(reportOf(res.calls)?.p_target_key, `u:${NODE}`, label);
    assertEquals(eventsOf(lines, "practice_circle_report"), [{
      level: "info",
      event: "practice_circle_report",
      outcome: outcomes[i],
      target: "node",
      reason: "offensive",
    }], label);
  }
  for (const [message, reason] of [["MODEL_RATE_LIMITED_MINUTE", "一分鐘"], ["MODEL_RATE_LIMITED_DAILY", "明天"]]) {
    const { result: limited, lines } = await withLogs(() =>
      call("practice_circle_report", reportBody(), {
        ...MUTE_THREADS,
        rateLimitError: `ERROR: ${message}`,
      }, REPORTS_ON)
    );
    assertEquals([limited.status, limited.json.code], [429, "MODEL_RATE_LIMITED"]);
    assert(String(limited.json.message).includes(reason));
    assertEquals(limited.calls.map((c) => c.fn), ["increment_model_usage"], "超限就不讀不寫");
    assertEquals(
      eventsOf(lines, "practice_circle_report").map((l) => [l.outcome, l.target]),
      [["rate_limited", "post"]],
      "太快也記一筆",
    );
  }
  const { result: failOpen, lines } = await withLogs(() =>
    call("practice_circle_report", reportBody(), {
      ...MUTE_THREADS,
      rateLimitError: "connection reset",
    }, REPORTS_ON)
  );
  assertEquals(failOpen.status, 200);
  assert(reportOf(failOpen.calls), "計數表壞掉照常寫（不花錢，同按讚）");
  assert(lines.some((line) => line.includes("practice_circle_report_rate_unavailable")));
});

Deno.test("靜音與取消靜音：帳號要在名冊裡（她要抽到）才能靜音，取消不看對象；話題只收 D01–D24；送給 M2 的參數照請求", async () => {
  const ok: Array<[string, Row, Row, boolean]> = [
    ["靜音路人", { authorId: "pb_002", muted: true }, { p_kind: "author", p_value: "pb_002", p_muted: true }, false],
    ["靜音城市帳號", { authorId: "city_weather", muted: true }, { p_kind: "author", p_value: "city_weather", p_muted: true }, false],
    ["靜音抽到的她", { authorId: DRAWN, muted: true }, { p_kind: "author", p_value: DRAWN, p_muted: true }, true],
    ["取消靜音沒抽到的她（不看對象）", { authorId: UNDRAWN, muted: false }, { p_kind: "author", p_value: UNDRAWN, p_muted: false }, false],
    ["取消靜音不在名冊的帳號", { authorId: "pb_999", muted: false }, { p_kind: "author", p_value: "pb_999", p_muted: false }, false],
    ["靜音話題", { topic: "D12", muted: true }, { p_kind: "topic", p_value: "D12", p_muted: true }, false],
    ["取消靜音話題", { topic: "D24", muted: false }, { p_kind: "topic", p_value: "D24", p_muted: false }, false],
    ["沒用到的欄位給 null 當作沒給", { authorId: null, topic: "D01", muted: true }, { p_kind: "topic", p_value: "D01", p_muted: true }, false],
  ];
  for (const [label, request, params, readsDraws] of ok) {
    const res = await call("practice_circle_report", { action: "mute", ...request }, BASIC, REPORTS_ON);
    assertEquals([res.status, res.json], [200, {
      muted: request.muted,
      changed: true,
      capped: false,
    }], label);
    assertEquals(muteOf(res.calls), { p_user_id: USER, ...params }, label);
    assertEquals(
      res.selects.some((s) => s.table === "practice_profile_draw_events"),
      readsDraws,
      `${label}：只有靜音她的時候讀抽到哪幾位`,
    );
    assertEquals(
      res.calls.filter((c) => c.fn === "increment_model_usage").length,
      1,
      `${label}：算一次限流`,
    );
  }
  for (const authorId of [UNDRAWN, "pb_999", "city_nowhere", "practice_girl_999"]) {
    const res = await call("practice_circle_report", {
      action: "mute",
      authorId,
      muted: true,
    }, BASIC, REPORTS_ON);
    assertEquals([res.status, res.json], [404, { error: "target_not_found" }], authorId);
    assertEquals(muteOf(res.calls), undefined, authorId);
  }
  const drawBroken = await call("practice_circle_report", {
    action: "mute",
    authorId: DRAWN,
    muted: true,
  }, { ...BASIC, drawError: true }, REPORTS_ON);
  assertEquals([drawBroken.status, drawBroken.json], [500, { error: "practice_circle_failed" }]);
  assertEquals(muteOf(drawBroken.calls), undefined);

  const invalid: Row[] = [
    { action: "mute" },
    { action: "mute", muted: true },
    { action: "mute", authorId: null, topic: null, muted: true },
    { action: "mute", authorId: "pb_002", topic: "D12", muted: true },
    { action: "mute", authorId: "pb_002" },
    { action: "mute", authorId: "pb_002", muted: "true" },
    { action: "mute", authorId: "pb_002", muted: 1 },
    { action: "mute", authorId: "PB_002", muted: true },
    { action: "mute", authorId: "pb_2", muted: true },
    { action: "mute", authorId: "", muted: true },
    { action: "mute", authorId: 7, muted: true },
    { action: "mute", topic: "D25", muted: true },
    { action: "mute", topic: "D00", muted: true },
    { action: "mute", topic: "D6", muted: true },
    { action: "mute", topic: "d12", muted: true },
    { action: "mute", topic: "V03", muted: true },
    { action: "mute", topic: "", muted: true },
    { action: "unmute", authorId: "pb_002" },
  ];
  for (const body of invalid) {
    const res = await call("practice_circle_report", body, BASIC, REPORTS_ON);
    assertEquals([res.status, res.json], [400, { error: "invalid_report_request" }], JSON.stringify(body));
    assertEquals([res.calls, res.selects], [[], []], JSON.stringify(body));
  }
});

Deno.test("靜音：M2 的結果照回（冪等、帳號滿了回 capped，不用 429）；寫不進去、回傳不對 500；太快 429 不寫", async () => {
  const body = { action: "mute", authorId: "pb_002", muted: true };
  const cases: Array<[string, FakeOptions, number, Row]> = [
    ["已經靜音了", { setMuteRow: { muted: true, changed: false, outcome: null } }, 200, {
      muted: true,
      changed: false,
      capped: false,
    }],
    ["帳號滿了", { setMuteRow: { muted: false, changed: false, outcome: "cap_reached" } }, 200, {
      muted: false,
      changed: false,
      capped: true,
    }],
    ["寫不進去", { setMuteError: true }, 500, { error: "practice_circle_failed" }],
    ["回傳不對", { setMuteRow: { muted: "yes", changed: true, outcome: null } }, 500, {
      error: "practice_circle_failed",
    }],
    ["不認得的結果", { setMuteRow: { muted: true, changed: true, outcome: "surprise" } }, 500, {
      error: "practice_circle_failed",
    }],
  ];
  for (const [label, options, status, json] of cases) {
    const res = await call("practice_circle_report", body, { ...BASIC, ...options }, REPORTS_ON);
    assertEquals([res.status, res.json], [status, json], label);
  }
  const limited = await call("practice_circle_report", body, {
    ...BASIC,
    rateLimitError: "ERROR: MODEL_RATE_LIMITED_MINUTE",
  }, REPORTS_ON);
  assertEquals([limited.status, limited.json.code], [429, "MODEL_RATE_LIMITED"]);
  assertEquals(limited.calls.map((c) => c.fn), ["increment_model_usage"]);
});

// ── 已靜音清單（PR-7f）─────────────────────────────────────────────────────

const LIST_MUTES = { action: "list_mutes" };

Deno.test("已靜音清單：最近靜音的在前；帳號是作者卡（同動態），話題帶話題名；不在名冊的帳號與沒抽到的她不列；只讀名單、不算限流、不寫、不記 log", async () => {
  // 照 M2 陣列的順序放：pb_002 最早靜音，city_weather 最晚。
  const options: FakeOptions = {
    ...BASIC,
    muted: {
      authors: ["pb_002", "pb_999", DRAWN, UNDRAWN, "city_nowhere", "city_weather"],
      topics: ["D12", "D08", "D21"],
    },
  };
  const { result: res, lines } = await withLogs(() =>
    call("practice_circle_report", LIST_MUTES, options, REPORTS_ON)
  );
  assertEquals(res.status, 200);
  assertEquals(res.json, {
    authors: [
      circleAuthorView("city", "city_weather"),
      circleAuthorView("her", DRAWN),
      circleAuthorView("passerby", "pb_002"),
    ],
    topics: [
      { topic: "D21", label: "天氣季節" },
      { topic: "D08", label: "娛樂圈" },
      { topic: "D12", label: "美食" },
    ],
  });
  assertEquals(Object.keys(res.json), ["authors", "topics"]);
  assertEquals(res.calls, [{
    fn: "get_practice_circle_user_state",
    params: { p_user_id: USER },
  }], "只讀他自己的名單一次；不算限流、不寫");
  assertEquals(
    res.selects.filter((s) => s.table === "practice_profile_draw_events").length,
    1,
    "名單裡有她：讀一次抽到哪幾位",
  );
  assertEquals(lines, [], "只是讀，不記回報的 log");
});

Deno.test("已靜音清單：名單裡沒有她就不讀抽到哪幾位；什麼都沒靜音回兩個空陣列；太快的限流也不擋（不算）", async () => {
  const cases: Array<[string, FakeOptions, Row]> = [
    ["只有路人與話題", {
      ...BASIC,
      muted: { authors: ["pb_003"], topics: ["D24"] },
    }, {
      authors: [circleAuthorView("passerby", "pb_003")],
      topics: [{ topic: "D24", label: "消費與購物" }],
    }],
    ["沒抽到的她也算名冊裡的她（要讀）：不列", {
      ...BASIC,
      muted: { authors: [UNDRAWN] },
    }, { authors: [], topics: [] }],
    ["什麼都沒靜音", BASIC, { authors: [], topics: [] }],
    ["限流已經滿了也照回", {
      ...BASIC,
      muted: { topics: ["D12"] },
      rateLimitError: "ERROR: MODEL_RATE_LIMITED_MINUTE",
    }, { authors: [], topics: [{ topic: "D12", label: "美食" }] }],
  ];
  for (const [label, options, json] of cases) {
    const res = await call("practice_circle_report", LIST_MUTES, options, REPORTS_ON);
    assertEquals([res.status, res.json], [200, json], label);
    assertEquals(
      res.selects.some((s) => s.table === "practice_profile_draw_events"),
      label.startsWith("沒抽到的她"),
      `${label}：名單裡有她才讀抽到哪幾位`,
    );
    assertEquals(
      res.calls.map((c) => c.fn),
      ["get_practice_circle_user_state"],
      `${label}：不算限流`,
    );
  }
});

Deno.test("已靜音清單讀不到：名單讀不到或形狀不對、名單裡有她而讀不到抽到哪幾位回 500 讓 App 重試，各記一筆；沒有她（路人、城市帳號）時不讀抽到的，讀不到也照回", async () => {
  const failed = [500, { error: "practice_circle_failed" }];
  const cases: Array<[string, FakeOptions, number, string[]]> = [
    ["名單讀不到", { ...BASIC, muteReadError: true }, 500, [
      "practice_circle_mute_unavailable",
    ]],
    ["名單的形狀不對", {
      ...BASIC,
      userState: { muted_authors: "pb_002" },
    }, 500, ["practice_circle_mute_unavailable"]],
    ["有她、抽到的讀不到", {
      ...BASIC,
      muted: { authors: ["pb_002", DRAWN] },
      drawError: true,
    }, 500, ["practice_circle_mute_list_drawn_unavailable"]],
    // 城市帳號不是她：不讀抽到的（預審 P3，`kind !== "passerby"` 這種改法要被抓到）。
    ["沒有她、抽到的讀不到", {
      ...BASIC,
      muted: { authors: ["pb_002", "city_weather"] },
      drawError: true,
    }, 200, []],
  ];
  for (const [label, options, status, events] of cases) {
    const { result: res, lines } = await withLogs(() =>
      call("practice_circle_report", LIST_MUTES, options, REPORTS_ON)
    );
    if (status === 500) {
      assertEquals([res.status, res.json], failed, label);
    } else {
      assertEquals([res.status, res.json], [200, {
        authors: [
          circleAuthorView("city", "city_weather"),
          circleAuthorView("passerby", "pb_002"),
        ],
        topics: [],
      }], label);
    }
    assertEquals(
      lines.map((line) => JSON.parse(line).event),
      events,
      `${label}：記的 log`,
    );
    assertEquals(
      res.selects.some((s) => s.table === "practice_profile_draw_events"),
      label === "有她、抽到的讀不到",
      `${label}：名單裡有她才讀抽到哪幾位`,
    );
    assert(
      !res.calls.some((c) => c.fn === "increment_model_usage"),
      `${label}：不算限流`,
    );
  }
});

Deno.test("已靜音清單讀名單卡住：過了期限就取消、回 500，不等它（同動態）", async () => {
  let release!: () => void;
  const stall: LikesStall = {
    release: new Promise<void>((resolve) => {
      release = resolve;
    }),
    honorsAbort: true,
    aborted: false,
  };
  const releaseTimer = setTimeout(() => release(), 1_000);
  const started = Date.now();
  const { result: res, lines } = await withLogs(() =>
    call("practice_circle_report", LIST_MUTES, {
      ...BASIC,
      muted: { authors: ["pb_002"] },
      muteReadStall: stall,
    }, { ...REPORTS_ON, muteReadDeadlineMs: 20 })
  );
  const elapsed = Date.now() - started;
  clearTimeout(releaseTimer);
  release();
  assertEquals([res.status, res.json], [500, { error: "practice_circle_failed" }]);
  assert(elapsed < 800, `沒有等卡住的讀取（${elapsed}ms）`);
  assert(stall.aborted, "期限到了就取消");
  assert(
    lines.some((line) => JSON.parse(line).event === "practice_circle_mute_timeout"),
    "記一筆",
  );
});

// ── 活動頁與個人化（PR-7e）────────────────────────────────────────────────

const ACT_MINE = "aa000000-0000-4000-8000-000000000001";
const ACT_A = "aa000000-0000-4000-8000-00000000000a";
const ACT_B = "aa000000-0000-4000-8000-00000000000b";
const ACT_C = "aa000000-0000-4000-8000-00000000000c";
const PERSONAL_M2_CALLS = [
  "list_practice_circle_branch",
  "list_practice_circle_interactions",
  "get_practice_circle_user_state",
  "list_practice_circle_activity",
  "mark_practice_circle_seen",
];

/** 三則頂層留言的串：預設的預覽是一樓與二樓；四樓接在三樓底下。 */
const WIDE_COMMENTS: CircleStoredComment[] = [
  {
    n: 1,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_002",
    body: "一",
    offset_min: 10,
  },
  {
    n: 2,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_003",
    body: "二",
    offset_min: 20,
  },
  {
    n: 3,
    parent_n: null,
    author_kind: "passerby",
    author_id: "pb_006",
    body: "三",
    offset_min: 30,
  },
  {
    n: 4,
    parent_n: 3,
    author_kind: "passerby",
    author_id: "pb_007",
    body: "四",
    offset_min: 40,
  },
];

/** 你在 POST_KEY 的分支：回貼文本身、AI 回你、回四樓（在三樓底下）。看得到的三筆。 */
function wideBranch(): Row[] {
  const mine = branchRow(ACT_MINE);
  return [
    mine,
    aiBranchRow(ACT_A, mine),
    branchRow(ACT_B, {
      parent_ref: `${POST_KEY}#w0.4`,
      body: "回四樓",
      created_at: "2026-12-10T15:05:00Z",
    }),
  ];
}

const WIDE: FakeOptions = {
  ...BASIC,
  threads: [threadRow(POST_KEY, 0, WIDE_COMMENTS)],
  branchRows: wideBranch(),
};

function callsOf(
  calls: Array<{ fn: string; params: Row }>,
  fn: string,
): Array<{ fn: string; params: Row }> {
  return calls.filter((c) => c.fn === fn);
}

function eventsIn(lines: string[]): string[] {
  return lines.map((line) => {
    try {
      return String(JSON.parse(line).event);
    } catch {
      return line;
    }
  });
}

Deno.test("動態（PR-7e）：貼文帶你的分支筆數、回覆數加上它；串預覽優先放你參與的子串；第一頁帶活動頁的未讀數；分支只讀這一頁的鍵一次", async () => {
  const res = await call(
    "practice_circle_feed",
    {},
    { ...WIDE, userState: { unread_activity: 3 } },
    REPLIES_ON,
  );
  assertEquals(res.status, 200);
  const item = res.json.items.find((i: Row) => i.key === POST_KEY);
  assertEquals(item.thread.myBranchCount, 3);
  assertEquals(item.counts.replies, 4 + 3);
  assertEquals(item.thread.preview.map((c: CircleCommentView) => c.n), [3, 1]);
  for (const other of res.json.items) {
    if (other.key === POST_KEY) continue;
    assertEquals(other.thread.myBranchCount, 0, other.key);
  }
  assertEquals(res.json.activity, { unread: 3 });
  assertEquals(Object.keys(res.json), [
    "items",
    "nextCursor",
    "trending",
    "features",
    "activity",
    "serverNow",
  ]);
  const branchReads = callsOf(res.calls, "list_practice_circle_branch");
  assertEquals(branchReads.length, 1);
  const keys = branchReads[0].params.p_post_keys as string[];
  assertEquals(branchReads[0].params.p_user_id, USER);
  assertEquals(new Set(keys).size, keys.length, "不重複");
  assert(keys.length <= 20, "只讀這一頁的視窗");
  for (const shown of res.json.items) {
    assert(keys.includes(shown.key), `${shown.key} 要讀`);
  }
  assertEquals(callsOf(res.calls, "get_practice_circle_user_state").length, 1);
  const interactions = callsOf(res.calls, "list_practice_circle_interactions");
  assertEquals(interactions.length, 1);
  assertEquals(interactions[0].params, {
    p_user_id: USER,
    p_since: new Date(NOW.getTime() - 14 * 24 * 3_600_000).toISOString(),
  });

  // 翻頁：不帶未讀數；回報與靜音的旗標關著時不讀使用者狀態。分支照樣讀（筆數）。
  const later = await call(
    "practice_circle_feed",
    {
      cursor: encodeCircleCursor({
        postedAt: NOW.toISOString(),
        key: `c:pb_100:${TODAY}:1`,
      }),
    },
    { ...WIDE, userState: { unread_activity: 3 } },
    REPLIES_ON,
  );
  assertEquals(later.status, 200);
  assert(!("activity" in later.json));
  assertEquals(callsOf(later.calls, "get_practice_circle_user_state").length, 0);
  const laterItem = later.json.items.find((i: Row) => i.key === POST_KEY);
  assertEquals(laterItem.thread.myBranchCount, 3);

  // 留言的旗標關著：跟之前一樣（筆數 0、預設的預覽、沒有未讀數），完全不碰這些讀取。
  const off = await call("practice_circle_feed", {}, {
    ...WIDE,
    userState: { unread_activity: 3 },
  });
  const offItem = off.json.items.find((i: Row) => i.key === POST_KEY);
  assertEquals([offItem.thread.myBranchCount, offItem.counts.replies], [0, 4]);
  assertEquals(offItem.thread.preview.map((c: CircleCommentView) => c.n), [
    1,
    2,
  ]);
  assert(!("activity" in off.json));
  assert(!off.calls.some((c) => PERSONAL_M2_CALLS.includes(c.fn)));
});

Deno.test("動態（PR-7e）：被靜音帳號給你的回覆不算在分支筆數裡（同串詳情）；回報與靜音、留言都開著時使用者狀態只讀一次", async () => {
  const mine = branchRow(ACT_MINE);
  const options: FakeOptions = {
    ...WIDE,
    branchRows: [
      mine,
      aiBranchRow(ACT_A, mine, { author_id: "pb_009" }),
      aiBranchRow(ACT_B, mine, {
        author_id: "pb_008",
        visible_at: "2026-12-10T15:35:00Z",
      }),
    ],
    muted: { authors: ["pb_009"] },
    userState: { unread_activity: 1 },
  };
  const res = await call("practice_circle_feed", {}, options, {
    ...REPLIES_ON,
    ...REPORTS_ON,
  });
  assertEquals(res.status, 200);
  const item = res.json.items.find((i: Row) => i.key === POST_KEY);
  assertEquals(item.thread.myBranchCount, 2);
  assertEquals(res.json.activity, { unread: 1 });
  assertEquals(callsOf(res.calls, "get_practice_circle_user_state").length, 1);
});

const P1 = `c:pb_001:${TODAY}:0`;
const P2 = `c:pb_002:${TODAY}:0`;
const OLD_DAY = addDaysToIsoDate(TODAY, -9);
/** 兩則差一小時的路人貼文（沒有加權時新的在前），加上一則 9 天前的（動態讀不到、互動的 14 天內）。 */
const WEIGHT: FakeOptions = {
  circlePosts: [
    circleRow({ author: "pb_001", hour: 9, topic: "D12" }),
    circleRow({ author: "pb_002", hour: 10, topic: "D13" }),
    circleRow({ author: "pb_010", date: OLD_DAY, hour: 12, topic: "D12" }),
  ],
  herPosts: [],
  drawn: [],
};

function interaction(postKey: string, hoursAgo = 2, kind = "like"): Row {
  return {
    kind,
    post_key: postKey,
    occurred_at: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
  };
}

function feedOrder(res: { json: { items: Array<{ key: string }> } }) {
  return res.json.items.map((i) => i.key);
}

function authorPostReads(calls: Array<{ fn: string; params: Row }>) {
  return calls.filter((c) =>
    c.fn === "list_practice_circle_posts" && c.params.p_author_id !== null
  );
}

Deno.test("為你推薦的加權（8.1，PR-7e）：你有分支的串 ×1.5、近 14 天互動過的話題 ×1.3；讀到的貼文直接用它的話題，其餘查那位作者那一天", async () => {
  const base = await call("practice_circle_feed", {}, WEIGHT, REPLIES_ON);
  assertEquals(feedOrder(base), [P2, P1]);

  const branch = await call("practice_circle_feed", {}, {
    ...WEIGHT,
    branchRows: [branchRow(ACT_MINE, { post_key: P1, parent_ref: P1 })],
  }, REPLIES_ON);
  assertEquals(feedOrder(branch), [P1, P2]);
  const branchItem = branch.json.items.find((i: Row) => i.key === P1);
  assertEquals(branchItem.thread.myBranchCount, 1);

  // AI 給你的列不算你有分支（只看你自己的回覆）。
  const aiOnly = await call("practice_circle_feed", {}, {
    ...WEIGHT,
    branchRows: [
      aiBranchRow(ACT_A, branchRow(ACT_MINE, { post_key: P1, parent_ref: P1 })),
    ],
  }, REPLIES_ON);
  assertEquals(feedOrder(aiOnly), [P2, P1]);

  const known = await call("practice_circle_feed", {}, {
    ...WEIGHT,
    interactions: [interaction(P1)],
  }, REPLIES_ON);
  assertEquals(feedOrder(known), [P1, P2]);
  assertEquals(authorPostReads(known.calls).length, 0, "讀到的貼文不另外查");

  // 讀到但不在這一頁（最新的 20 則之外）的貼文，也直接用它的話題：話題看整批讀到的，不只這一頁。
  const outside = `c:pb_011:${addDaysToIsoDate(TODAY, -2)}:0`;
  const widePosts: FakeOptions = {
    ...WEIGHT,
    circlePosts: [
      ...WEIGHT.circlePosts!,
      ...Array.from({ length: 18 }, (_, i) =>
        circleRow({
          author: `pb_0${30 + i}`,
          date: addDaysToIsoDate(TODAY, -1),
          hour: 5 + i,
          topic: ["D01", "D03", "D04", "D07", "D09", "D10"][i % 6],
        })),
      circleRow({
        author: "pb_011",
        date: addDaysToIsoDate(TODAY, -2),
        hour: 12,
        topic: "D12",
      }),
    ],
  };
  const wideBase = await call("practice_circle_feed", {}, widePosts, REPLIES_ON);
  assertEquals(feedOrder(wideBase).slice(0, 2), [P2, P1]);
  const wide = await call("practice_circle_feed", {}, {
    ...widePosts,
    interactions: [interaction(outside)],
  }, REPLIES_ON);
  assertEquals(wide.json.items.length, 20);
  assert(!feedOrder(wide).includes(outside), "那一則不在這一頁");
  assertEquals(feedOrder(wide).slice(0, 2), [P1, P2]);
  assertEquals(
    authorPostReads(wide.calls).length,
    0,
    "讀到的貼文不另外查（不只這一頁的）",
  );

  const oldKey = `c:pb_010:${OLD_DAY}:0`;
  const lookedUp = await call("practice_circle_feed", {}, {
    ...WEIGHT,
    interactions: [interaction(oldKey, 30, "reply")],
  }, REPLIES_ON);
  assertEquals(feedOrder(lookedUp), [P1, P2]);
  const lookups = authorPostReads(lookedUp.calls);
  assertEquals(lookups.length, 1);
  assertEquals(
    [
      lookups[0].params.p_author_id,
      lookups[0].params.p_since,
      lookups[0].params.p_limit,
      lookups[0].params.p_topic,
    ],
    ["pb_010", OLD_DAY, 2, null],
  );

  // 她的貼文沒有領域代碼：不查、不加權。
  const her = await call("practice_circle_feed", {}, {
    ...WEIGHT,
    interactions: [interaction(`g:${DRAWN}:${TODAY}:0`)],
  }, REPLIES_ON);
  assertEquals(feedOrder(her), [P2, P1]);
  assertEquals(authorPostReads(her.calls).length, 0);

  // 最多查 10 則（最近互動的先）。
  const many = await call("practice_circle_feed", {}, {
    ...WEIGHT,
    interactions: Array.from(
      { length: 12 },
      (_, i) => interaction(`c:pb_0${20 + i}:${OLD_DAY}:0`, i + 1),
    ),
  }, REPLIES_ON);
  const manyLookups = authorPostReads(many.calls);
  assertEquals(manyLookups.length, 10);
  assertEquals(manyLookups[0].params.p_author_id, "pb_020");
  assertEquals(feedOrder(many), [P2, P1], "查到的貼文不在（找不到）就不加權");

  // 追蹤中不排序、篩了話題整頁同一個話題：都不讀互動清單。分支照樣讀（筆數）。
  for (const body of [{ tab: "following" }, { topic: "D12" }]) {
    const res = await call("practice_circle_feed", body, {
      ...WEIGHT,
      interactions: [interaction(P1)],
    }, REPLIES_ON);
    assertEquals(res.status, 200, JSON.stringify(body));
    assertEquals(
      callsOf(res.calls, "list_practice_circle_interactions").length,
      0,
      JSON.stringify(body),
    );
  }
});

Deno.test("個人化讀不到（PR-7e）：分支、互動清單、話題查詢失敗都照預設值回 200（不加權、筆數 0），各記一筆", async () => {
  type Res = Awaited<ReturnType<typeof call>>;
  const unweighted = (res: Res, label: string) =>
    assertEquals(feedOrder(res), [P2, P1], `${label}：不加權`);
  const noBranch = (res: Res, label: string) => {
    const item = res.json.items.find((i: Row) => i.key === POST_KEY);
    assertEquals(
      [item.thread.myBranchCount, item.counts.replies],
      [0, 4],
      `${label}：筆數照 0`,
    );
    assertEquals(
      item.thread.preview.map((c: CircleCommentView) => c.n),
      [1, 2],
      `${label}：預覽照預設`,
    );
  };
  const cases: Array<[string, FakeOptions, string, (res: Res, label: string) => void]> = [
    [
      "分支",
      { ...WIDE, branchError: true },
      "practice_circle_branch_counts_unavailable",
      noBranch,
    ],
    [
      "分支（加權）",
      {
        ...WEIGHT,
        branchRows: [branchRow(ACT_MINE, { post_key: P1, parent_ref: P1 })],
        branchError: true,
      },
      "practice_circle_branch_counts_unavailable",
      unweighted,
    ],
    [
      "互動清單",
      { ...WEIGHT, interactions: [interaction(P1)], interactionsError: true },
      "practice_circle_interactions_unavailable",
      unweighted,
    ],
    [
      "話題查詢",
      {
        ...WEIGHT,
        interactions: [interaction(`c:pb_010:${OLD_DAY}:0`)],
        authorPostsError: true,
      },
      "practice_circle_topic_lookups_unavailable",
      unweighted,
    ],
    [
      "話題查詢（有一則讀到的也不加權）",
      {
        ...WEIGHT,
        interactions: [
          interaction(P1),
          interaction(`c:pb_010:${OLD_DAY}:0`, 3),
        ],
        authorPostsError: true,
      },
      "practice_circle_topic_lookups_unavailable",
      unweighted,
    ],
  ];
  for (const [label, options, event, check] of cases) {
    const { result: res, lines } = await withLogs(() =>
      call("practice_circle_feed", {}, options, REPLIES_ON)
    );
    assertEquals(res.status, 200, label);
    assert(eventsIn(lines).includes(event), `${label}：記 ${event}`);
    check(res, label);
  }
  // 個人頁的貼文分頁：分支讀不到也照樣回。
  const profile = await call(
    "practice_circle_profile",
    { authorId: "pb_001" },
    { ...WIDE, branchError: true },
    REPLIES_ON,
  );
  assertEquals(profile.status, 200);
  assertEquals(profile.json.items[0].thread.myBranchCount, 0);
});

Deno.test("個人化讀取卡住（PR-7e）：過了 1.5 秒（測試縮短）就取消、照預設值回 200，不等它", async () => {
  assertEquals(CIRCLE_PERSONAL_READ_DEADLINE_MS, 1_500);
  const cases: Array<[string, (stall: LikesStall) => FakeOptions, string]> = [
    ["分支", (stall) => ({ ...WIDE, branchStall: stall }), "practice_circle_branch_counts_timeout"],
    [
      "互動清單",
      (stall) => ({
        ...WEIGHT,
        interactions: [interaction(P1)],
        interactionsStall: stall,
      }),
      "practice_circle_interactions_timeout",
    ],
    [
      "話題查詢",
      (stall) => ({
        ...WEIGHT,
        interactions: [interaction(`c:pb_010:${OLD_DAY}:0`)],
        authorPostsStall: stall,
      }),
      "practice_circle_topic_lookups_timeout",
    ],
  ];
  for (const [name, optionsOf, event] of cases) {
    for (const honorsAbort of [false, true]) {
      const label = `${name}／${honorsAbort ? "支援取消" : "不支援取消"}`;
      let release!: () => void;
      const stall: LikesStall = {
        release: new Promise<void>((resolve) => {
          release = resolve;
        }),
        honorsAbort,
        aborted: false,
      };
      const releaseTimer = setTimeout(() => release(), 1_000);
      const started = Date.now();
      const { result: res, lines } = await withLogs(() =>
        call("practice_circle_feed", {}, optionsOf(stall), {
          ...REPLIES_ON,
          personalReadDeadlineMs: 20,
        })
      );
      const elapsed = Date.now() - started;
      clearTimeout(releaseTimer);
      release();
      assertEquals(res.status, 200, label);
      assert(elapsed < 800, `${label}：沒有等卡住的讀取（${elapsed}ms）`);
      assertEquals(stall.aborted, honorsAbort, `${label}：期限到了就取消`);
      assert(eventsIn(lines).includes(event), `${label}：記 ${event}`);
    }
  }
});

Deno.test("使用者狀態只為了未讀數與則數讀（回報與靜音的旗標關著）：讀不到或過了期限照樣回 200，不帶未讀數與額度；數字不對也不帶", async () => {
  const thread = { ...BASIC, threads: [threadRow(POST_KEY, 0, COMMENTS)] };
  const { result: failed, lines } = await withLogs(() =>
    call("practice_circle_feed", {}, { ...BASIC, muteReadError: true }, REPLIES_ON)
  );
  assertEquals(failed.status, 200);
  assert(!("activity" in failed.json));
  assert(eventsIn(lines).includes("practice_circle_user_state_unavailable"));
  assert(!eventsIn(lines).includes("practice_circle_mute_unavailable"));
  const threadFailed = await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    { ...thread, muteReadError: true },
    REPLIES_ON,
  );
  assertEquals(threadFailed.status, 200);
  assert(!("quota" in threadFailed.json));

  let release!: () => void;
  const stall: LikesStall = {
    release: new Promise<void>((resolve) => {
      release = resolve;
    }),
    honorsAbort: true,
    aborted: false,
  };
  const releaseTimer = setTimeout(() => release(), 1_000);
  const { result: slow, lines: slowLines } = await withLogs(() =>
    call("practice_circle_feed", {}, { ...BASIC, muteReadStall: stall }, {
      ...REPLIES_ON,
      muteReadDeadlineMs: 20,
    })
  );
  clearTimeout(releaseTimer);
  release();
  assertEquals(slow.status, 200);
  assert(!("activity" in slow.json));
  assert(stall.aborted);
  assert(eventsIn(slowLines).includes("practice_circle_user_state_timeout"));

  for (const unread of [-1, "3", 1.5, null]) {
    const res = await call("practice_circle_feed", {}, {
      ...BASIC,
      userState: { unread_activity: unread },
    }, REPLIES_ON);
    assertEquals(res.status, 200, String(unread));
    assert(!("activity" in res.json), String(unread));
  }
  const zero = await call("practice_circle_feed", {}, {
    ...BASIC,
    userState: { unread_activity: 0 },
  }, REPLIES_ON);
  assertEquals(zero.json.activity, { unread: 0 });
});

Deno.test("串詳情（PR-7e）：帶今天的留言額度（用了幾則、方案的上限、重置時刻）；回覆數與 myBranchCount 只算一次分支；方案或則數讀不到就不帶", async () => {
  const mine = branchRow(ACT_MINE);
  const options: FakeOptions = {
    ...BASIC,
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    branchRows: [mine, aiBranchRow(ACT_A, mine)],
    subscriptions: [{ user_id: USER, tier: "free" }],
    userState: { replies_today: 2 },
  };
  const res = await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    options,
    REPLIES_ON,
  );
  assertEquals(res.status, 200);
  assertEquals(res.json.quota, {
    used: 2,
    limit: circleReplyDailyQuota("free", false),
    resetsAt: RESETS_AT,
  });
  assertEquals(
    [
      res.json.post.counts.replies,
      res.json.post.thread.myBranchCount,
      res.json.myBranch.length,
    ],
    [2 + 2, 2, 2],
  );
  assertEquals(Object.keys(res.json), [
    "post",
    "comments",
    "myBranch",
    "quota",
    "features",
    "serverNow",
  ]);
  assertEquals(
    res.selects.filter((s) => s.table === "subscriptions"),
    [{ table: "subscriptions", columns: "tier", filters: [["user_id", USER]] }],
  );
  // 你參與的子串：回二樓（在一樓底下）時預覽照樣是一樓、二樓（頂層不夠兩則，補上回覆）。
  assertEquals(
    res.json.post.thread.preview.map((c: CircleCommentView) => c.n),
    [1, 2],
  );

  const plus = await call("practice_circle_thread", { postKey: POST_KEY }, {
    ...options,
    subscriptions: [{ user_id: USER, tier: "essential" }],
  }, REPLIES_ON);
  assertEquals(plus.json.quota.limit, circleReplyDailyQuota("essential", false));
  // 測試帳號的額度同送出（看 isTestAccount）。
  const tester = await call(
    "practice_circle_thread",
    { postKey: POST_KEY },
    options,
    (supabase) => ({
      ...REPLIES_ON,
      moments: { ...deps(supabase).moments, isTestAccount: true },
    }),
  );
  assert(circleReplyDailyQuota("free", true) !== circleReplyDailyQuota("free", false));
  assertEquals(tester.json.quota.limit, circleReplyDailyQuota("free", true));

  const { result: noTier, lines } = await withLogs(() =>
    call("practice_circle_thread", { postKey: POST_KEY }, {
      ...options,
      subscriptionsError: true,
    }, REPLIES_ON)
  );
  assertEquals(noTier.status, 200);
  assert(!("quota" in noTier.json));
  assert(eventsIn(lines).includes("practice_circle_tier_unavailable"));

  const badCount = await call("practice_circle_thread", { postKey: POST_KEY }, {
    ...options,
    userState: { replies_today: "2" },
  }, REPLIES_ON);
  assertEquals(badCount.status, 200);
  assert(!("quota" in badCount.json));

  // 留言的旗標關著：沒有額度、不讀方案與使用者狀態。
  const off = await call("practice_circle_thread", { postKey: POST_KEY }, options);
  assertEquals(off.status, 200);
  assert(!("quota" in off.json));
  assertEquals(off.selects.filter((s) => s.table === "subscriptions"), []);
  assert(!off.calls.some((c) => PERSONAL_M2_CALLS.includes(c.fn)));
});

Deno.test("個人頁（PR-7e）：貼文分頁帶你的分支筆數與預覽（同動態），分支只讀這一頁；回覆分頁不讀分支", async () => {
  const res = await call(
    "practice_circle_profile",
    { authorId: "pb_001" },
    WIDE,
    REPLIES_ON,
  );
  assertEquals(res.status, 200);
  const [item] = res.json.items;
  assertEquals(item.key, POST_KEY);
  assertEquals([item.thread.myBranchCount, item.counts.replies], [3, 7]);
  assertEquals(item.thread.preview.map((c: CircleCommentView) => c.n), [3, 1]);
  const reads = callsOf(res.calls, "list_practice_circle_branch");
  assertEquals(reads.map((c) => c.params.p_post_keys), [[POST_KEY]]);
  const replies = await call(
    "practice_circle_profile",
    { authorId: "pb_002", tab: "replies" },
    WIDE,
    REPLIES_ON,
  );
  assertEquals(replies.status, 200);
  assertEquals(callsOf(replies.calls, "list_practice_circle_branch").length, 0);
});

/** 活動頁的一列（M2 的形狀）；預設是 pb_002 回了你在 POST_KEY 的那一則。 */
function activityRow(id: string, overrides: Row = {}): Row {
  return {
    id,
    post_key: POST_KEY,
    parent_ref: `u:${ACT_MINE}`,
    author_kind: "passerby",
    author_id: "pb_002",
    action: "reply",
    body: "哈哈對啊",
    visible_at: "2026-12-10T15:30:00Z",
    ...overrides,
  };
}

const ACTIVITY: FakeOptions = {
  ...BASIC,
  activityRows: [
    activityRow(ACT_A),
    activityRow(ACT_B, {
      author_kind: "city",
      author_id: "city_weather",
      action: "like",
      body: null,
      visible_at: "2026-12-10T15:00:00Z",
    }),
    // 作者不在名冊了：整筆略過（已讀照樣算到它）。
    activityRow(ACT_C, {
      author_id: "pb_999",
      visible_at: "2026-12-10T14:00:00Z",
    }),
  ],
  branchRows: [branchRow(ACT_MINE)],
  userState: { activity_seen_at: "2026-12-10T15:10:00Z" },
};

Deno.test("活動頁（8.5，PR-7e）：AI 回你、AI 按你讚，新的在前；帶 AI 回應的是你的哪一則；未讀照上次看到的時刻；作者不在名冊的略過", async () => {
  const res = await call("practice_circle_activity", {}, ACTIVITY, REPLIES_ON);
  assertEquals(res.status, 200);
  assertEquals(res.json.items, [
    {
      key: `u:${ACT_A}`,
      kind: "reply",
      author: circleAuthorView("passerby", "pb_002"),
      body: "哈哈對啊",
      postKey: POST_KEY,
      postAuthor: circleAuthorView("passerby", "pb_001"),
      target: { key: `u:${ACT_MINE}`, body: "我的留言" },
      at: "2026-12-10T15:30:00.000Z",
      unread: true,
    },
    {
      key: `u:${ACT_B}`,
      kind: "like",
      author: circleAuthorView("city", "city_weather"),
      body: null,
      postKey: POST_KEY,
      postAuthor: circleAuthorView("passerby", "pb_001"),
      target: { key: `u:${ACT_MINE}`, body: "我的留言" },
      at: "2026-12-10T15:00:00.000Z",
      unread: false,
    },
  ]);
  assertEquals(res.json.nextCursor, null);
  assertEquals(Object.keys(res.json), [
    "items",
    "nextCursor",
    "features",
    "serverNow",
  ]);
  assertEquals(res.json.features, { circle: true, replies: true, dmQuote: false });
  assertEquals(callsOf(res.calls, "list_practice_circle_activity").map((c) =>
    c.params
  ), [{
    p_user_id: USER,
    p_before_visible_at: null,
    p_before_id: null,
    p_limit: 20,
  }]);
  // 你的回覆：三筆都在同一串，只讀一次、鍵不重複。
  assertEquals(
    callsOf(res.calls, "list_practice_circle_branch").map((c) => c.params),
    [{ p_user_id: USER, p_post_keys: [POST_KEY] }],
  );
  assertEquals(callsOf(res.calls, "mark_practice_circle_seen").length, 0, "沒帶 markSeen 不標");

  // 從沒看過：全部未讀。
  const never = await call("practice_circle_activity", {}, {
    ...ACTIVITY,
    userState: {},
  }, REPLIES_ON);
  assertEquals(never.json.items.map((i: Row) => i.unread), [true, true]);
});

Deno.test("活動頁的已讀（PR-7e）：第一頁帶 markSeen 才標，標到這一頁最新那一筆；翻頁、預先載入不標；沒有任何一筆時不用標；寫不進去回 seen=false", async () => {
  const seen = await call("practice_circle_activity", { markSeen: true }, ACTIVITY, REPLIES_ON);
  assertEquals(seen.status, 200);
  assertEquals(seen.json.seen, true);
  assertEquals(Object.keys(seen.json), [
    "items",
    "nextCursor",
    "seen",
    "features",
    "serverNow",
  ]);
  assertEquals(callsOf(seen.calls, "mark_practice_circle_seen").map((c) => c.params), [{
    p_user_id: USER,
    // 精確到微秒（同 M2 比未讀的精度，預審 P2）。
    p_activity_seen_at: "2026-12-10T15:30:00.000000Z",
    p_intro_seen: false,
  }]);
  // 標的是這一頁讀到之前的狀態：這次回應裡的未讀照舊（App 打開時看得到哪些是新的）。
  assertEquals(seen.json.items.map((i: Row) => i.unread), [true, false]);

  for (const markSeen of ["true", 1, false]) {
    const res = await call("practice_circle_activity", { markSeen }, ACTIVITY, REPLIES_ON);
    assertEquals(callsOf(res.calls, "mark_practice_circle_seen").length, 0, String(markSeen));
    assert(!("seen" in res.json), String(markSeen));
  }

  const cursor = encodeCircleActivityCursor({
    before: { visibleAt: "2026-12-10T15:30:00.000Z", id: ACT_A },
  });
  const later = await call("practice_circle_activity", { cursor, markSeen: true }, ACTIVITY, REPLIES_ON);
  assertEquals(later.status, 200);
  assertEquals(callsOf(later.calls, "mark_practice_circle_seen").length, 0, "翻頁不標");
  assert(!("seen" in later.json));
  assertEquals(
    later.json.items.map((i: Row) => i.key),
    [`u:${ACT_B}`],
  );
  const laterRead = callsOf(later.calls, "list_practice_circle_activity")[0];
  assertEquals(
    [laterRead.params.p_before_visible_at, laterRead.params.p_before_id],
    ["2026-12-10T15:30:00.000000Z", ACT_A],
  );

  const empty = await call("practice_circle_activity", { markSeen: true }, {
    ...BASIC,
    activityRows: [],
  }, REPLIES_ON);
  assertEquals([empty.json.items, empty.json.seen], [[], true]);
  assertEquals(callsOf(empty.calls, "mark_practice_circle_seen").length, 0);
  assertEquals(callsOf(empty.calls, "list_practice_circle_branch").length, 0, "沒有列不讀分支");

  // 只剩作者不在名冊的列：一筆都不顯示，但照樣標到它（它看不到，不該一直算未讀）。
  const hidden = await call("practice_circle_activity", { markSeen: true }, {
    ...ACTIVITY,
    activityRows: [activityRow(ACT_C, { author_id: "pb_999" })],
  }, REPLIES_ON);
  assertEquals(hidden.json.items, []);
  assertEquals(
    callsOf(hidden.calls, "mark_practice_circle_seen")[0].params.p_activity_seen_at,
    "2026-12-10T15:30:00.000000Z",
  );

  for (const options of [{ markSeenError: true }, { markSeenRow: { updated: false } }]) {
    const { result: res, lines } = await withLogs(() =>
      call("practice_circle_activity", { markSeen: true }, { ...ACTIVITY, ...options }, REPLIES_ON)
    );
    assertEquals([res.status, res.json.seen], [200, false], JSON.stringify(options));
    assert(eventsIn(lines).includes("practice_circle_activity_seen_failed"));
  }
});

Deno.test("活動頁的翻頁（PR-7e）：讀滿 20 筆才給下一頁，游標設在讀到的最後一筆，翻頁不跳漏不重複", async () => {
  const rows = Array.from({ length: 23 }, (_, i) =>
    activityRow(`aa000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`, {
      visible_at: new Date(Date.parse("2026-12-10T15:30:00Z") - i * 60_000)
        .toISOString(),
    }));
  const options: FakeOptions = { ...ACTIVITY, activityRows: rows };
  const first = await call("practice_circle_activity", {}, options, REPLIES_ON);
  assertEquals(first.json.items.length, 20);
  assert(first.json.nextCursor !== null);
  const second = await call(
    "practice_circle_activity",
    { cursor: first.json.nextCursor },
    options,
    REPLIES_ON,
  );
  assertEquals(second.json.items.length, 3);
  assertEquals(second.json.nextCursor, null);
  const keys = [...first.json.items, ...second.json.items].map((i: Row) => i.key);
  assertEquals(keys, rows.map((r) => `u:${r.id}`));
});

Deno.test("活動頁翻頁的未讀（PR-7e）：照第一頁讀到的已讀時刻算（游標帶著，不再讀狀態），第一頁標了已讀，後面幾頁沒看過的照樣是未讀；第一頁不知道時翻頁自己讀", async () => {
  const rows = Array.from({ length: 23 }, (_, i) =>
    activityRow(`aa000000-0000-4000-8000-0000000002${String(i).padStart(2, "0")}`, {
      visible_at: new Date(Date.parse("2026-12-10T15:30:00Z") - i * 60_000)
        .toISOString(),
    }));
  // 上次看到 15:09：第一頁全部未讀，第二頁 15:08 之前那兩筆已讀。
  const before: FakeOptions = {
    ...ACTIVITY,
    activityRows: rows,
    userState: { activity_seen_at: "2026-12-10T15:09:00Z" },
  };
  const first = await call("practice_circle_activity", { markSeen: true }, before, REPLIES_ON);
  assertEquals(first.json.seen, true);
  assert(first.json.items.every((i: Row) => i.unread === true));
  // 第一頁標完之後，M2 的已讀時刻已經是 15:30；第二頁照第一頁的 15:09 算。
  const marked: FakeOptions = {
    ...before,
    userState: { activity_seen_at: "2026-12-10T15:30:00Z" },
  };
  const second = await call(
    "practice_circle_activity",
    { cursor: first.json.nextCursor },
    marked,
    REPLIES_ON,
  );
  assertEquals(second.json.items.map((i: Row) => i.unread), [true, false, false]);
  assertEquals(callsOf(second.calls, "get_practice_circle_user_state").length, 0, "游標帶著，不再讀");
  assertEquals(second.json.nextCursor, null);

  // 從沒看過：游標帶 null，翻頁照樣全部未讀。
  const never = await call("practice_circle_activity", {}, {
    ...before,
    userState: {},
  }, REPLIES_ON);
  const neverNext = await call(
    "practice_circle_activity",
    { cursor: never.json.nextCursor },
    marked,
    REPLIES_ON,
  );
  assertEquals(neverNext.json.items.map((i: Row) => i.unread), [true, true, true]);

  // 第一頁讀不到狀態（全部當已讀）：游標不帶時刻，翻頁時自己讀。
  const unknown = await call("practice_circle_activity", {}, {
    ...before,
    muteReadError: true,
  }, REPLIES_ON);
  assert(unknown.json.items.every((i: Row) => i.unread === false));
  const unknownNext = await call(
    "practice_circle_activity",
    { cursor: unknown.json.nextCursor },
    before,
    REPLIES_ON,
  );
  assertEquals(callsOf(unknownNext.calls, "get_practice_circle_user_state").length, 1);
  assertEquals(unknownNext.json.items.map((i: Row) => i.unread), [true, false, false]);
});

Deno.test("活動頁的微秒（PR-7e，預審 P2）：標已讀、翻頁游標、未讀都照 M2 的微秒；同一毫秒裡比較早的那一筆在下一頁，不會被跳過", async () => {
  const id = (i: number) =>
    `ab000000-0000-4000-8000-0000000003${String(i).padStart(2, "0")}`;
  const rows = [
    activityRow(id(0), { visible_at: "2026-12-10T15:30:00.123456+00:00" }),
    ...Array.from({ length: 18 }, (_, i) =>
      activityRow(id(i + 1), {
        visible_at: new Date(Date.parse("2026-12-10T15:29:00Z") - i * 60_000)
          .toISOString(),
      })),
    // 第一頁最後一筆與第二頁第一筆在同一毫秒（.700）。
    activityRow(id(19), { visible_at: "2026-12-10T15:00:00.700400+00:00" }),
    activityRow(id(20), { visible_at: "2026-12-10T15:00:00.700100+00:00" }),
    // 跟上次看到的時刻（.500200）在同一毫秒：晚一點的是未讀，早一點的不是。
    activityRow(id(21), { visible_at: "2026-12-10T15:00:00.500300+00:00" }),
    activityRow(id(22), { visible_at: "2026-12-10T15:00:00.500100+00:00" }),
  ];
  const options: FakeOptions = {
    ...ACTIVITY,
    activityRows: rows,
    userState: { activity_seen_at: "2026-12-10T15:00:00.500200+00:00" },
  };
  const first = await call("practice_circle_activity", { markSeen: true }, options, REPLIES_ON);
  assertEquals([first.status, first.json.seen], [200, true]);
  assertEquals(
    callsOf(first.calls, "mark_practice_circle_seen")[0].params.p_activity_seen_at,
    "2026-12-10T15:30:00.123456Z",
  );
  assertEquals(first.json.items.length, 20);
  assert(first.json.items.every((i: Row) => i.unread === true));
  // 對外的時刻照樣是毫秒（同其他時刻欄位）。
  assertEquals(first.json.items[0].at, "2026-12-10T15:30:00.123Z");

  // 第一頁標完之後 M2 記的是 .123456；第二頁照第一頁的 .500200 算未讀（游標帶著）。
  const second = await call(
    "practice_circle_activity",
    { cursor: first.json.nextCursor },
    { ...options, userState: { activity_seen_at: "2026-12-10T15:30:00.123456+00:00" } },
    REPLIES_ON,
  );
  const read = callsOf(second.calls, "list_practice_circle_activity")[0];
  assertEquals(
    [read.params.p_before_visible_at, read.params.p_before_id],
    ["2026-12-10T15:00:00.700400Z", id(19)],
  );
  assertEquals(second.json.items.map((i: Row) => i.key), [
    `u:${id(20)}`,
    `u:${id(21)}`,
    `u:${id(22)}`,
  ]);
  assertEquals(second.json.items.map((i: Row) => i.unread), [true, true, false]);
  assertEquals(callsOf(second.calls, "get_practice_circle_user_state").length, 0);
  assertEquals(second.json.nextCursor, null);
});

Deno.test("活動頁讀不到（PR-7e）：清單讀不到或有一列形狀不對回 500 讓 App 重試；已讀時刻讀不到全部當已讀；你的回覆讀不到 target 是 null", async () => {
  for (
    const options of [
      { ...ACTIVITY, activityError: true },
      { ...ACTIVITY, activityRows: [activityRow(ACT_A, { action: "ignore" })] },
      { ...ACTIVITY, activityRows: [activityRow(ACT_A, { parent_ref: POST_KEY })] },
    ]
  ) {
    const { result: res, lines } = await withLogs(() =>
      call("practice_circle_activity", { markSeen: true }, options, REPLIES_ON)
    );
    assertEquals([res.status, res.json], [500, { error: "practice_circle_failed" }]);
    assert(eventsIn(lines).includes("practice_circle_activity_unavailable"));
    assertEquals(callsOf(res.calls, "mark_practice_circle_seen").length, 0, "讀不到不標");
  }
  const { result: noState, lines } = await withLogs(() =>
    call("practice_circle_activity", {}, { ...ACTIVITY, muteReadError: true }, REPLIES_ON)
  );
  assertEquals(noState.status, 200);
  assertEquals(noState.json.items.map((i: Row) => i.unread), [false, false]);
  assert(eventsIn(lines).includes("practice_circle_activity_state_unavailable"));
  // 讀不到已讀時刻時帶 markSeen 也不標：這一頁全部當已讀顯示，你沒看到哪幾筆是新的，未讀不該就這樣
  // 被清掉；`seen` 是 false，下次打開再標（預審 P3）。
  const { result: noStateSeen, lines: noStateSeenLines } = await withLogs(() =>
    call(
      "practice_circle_activity",
      { markSeen: true },
      { ...ACTIVITY, muteReadError: true },
      REPLIES_ON,
    )
  );
  assertEquals([noStateSeen.status, noStateSeen.json.seen], [200, false]);
  assertEquals(noStateSeen.json.items.map((i: Row) => i.unread), [false, false]);
  assertEquals(callsOf(noStateSeen.calls, "mark_practice_circle_seen").length, 0);
  assert(eventsIn(noStateSeenLines).includes("practice_circle_activity_state_unavailable"));
  assert(!eventsIn(noStateSeenLines).includes("practice_circle_activity_seen_failed"));
  // 一筆都沒有時本來就不用標，照樣是 true。
  const noStateEmpty = await call(
    "practice_circle_activity",
    { markSeen: true },
    { ...ACTIVITY, activityRows: [], muteReadError: true },
    REPLIES_ON,
  );
  assertEquals([noStateEmpty.json.items, noStateEmpty.json.seen], [[], true]);
  const noBranch = await call("practice_circle_activity", {}, {
    ...ACTIVITY,
    branchError: true,
  }, REPLIES_ON);
  assertEquals(noBranch.status, 200);
  assertEquals(noBranch.json.items.map((i: Row) => i.target), [null, null]);
  // 你的那一則已經不在（分支裡沒有）：target 是 null。
  const gone = await call("practice_circle_activity", {}, {
    ...ACTIVITY,
    branchRows: [],
  }, REPLIES_ON);
  assertEquals(gone.json.items.map((i: Row) => i.target), [null, null]);
});

Deno.test("活動頁的旗標（PR-7e）：留言的旗標關著時直接呼叫回 404、什麼都不讀；handler 照舊回 400 invalid_mode，跟還沒有這個 mode 時逐位元組一樣", async () => {
  const off = await call("practice_circle_activity", { markSeen: true }, ACTIVITY, {
    ...LIKES_ON,
    ...REPORTS_ON,
  });
  assertEquals([off.status, off.json], [
    404,
    { error: "practice_circle_activity_unavailable" },
  ]);
  assertEquals([off.calls, off.selects], [[], []]);

  const request = { mode: "practice_circle_activity", markSeen: true };
  const unknownBody = { ...request, mode: "practice_circle_no_such_mode" };
  for (const flag of [undefined, "", "1", "TRUE", " true", "false"]) {
    const env = {
      MOMENT_CIRCLE_ENABLED: "true",
      MOMENT_CIRCLE_REPLIES_ENABLED: flag,
      MOMENT_CIRCLE_REPORTS_ENABLED: "true",
      MOMENT_CIRCLE_LIKES_ENABLED: "true",
    };
    const activityFake = makeFake({ env, drawEvents: [] });
    const activityResponse = await activityFake.handler(makeRequest(request));
    const base = makeFake({ env, drawEvents: [] });
    const baseResponse = await base.handler(makeRequest(unknownBody));
    assertEquals(
      [activityResponse.status, await activityResponse.text()],
      [400, '{"error":"invalid_mode"}'],
      String(flag),
    );
    assertEquals([baseResponse.status, await baseResponse.text()], [
      400,
      '{"error":"invalid_mode"}',
    ]);
    assertEquals(
      handlerTrace(activityFake.state),
      handlerTrace(base.state),
      `${String(flag)}：資料庫與 RPC 的呼叫也跟基準一樣`,
    );
  }
  // 留言的旗標開著：真的進到活動頁（讀清單），不是 400。
  const on = makeFake({
    env: { MOMENT_CIRCLE_ENABLED: "true", MOMENT_CIRCLE_REPLIES_ENABLED: "true" },
    drawEvents: [],
  });
  const onResponse = await on.handler(makeRequest(request));
  await onResponse.text();
  assert(
    on.state.rpcCalls.some((c) => c.fn === "list_practice_circle_activity"),
    "進到活動頁",
  );
});

// ── 計時 log（「她們的動態」載入優化規格 v1.1 的 PR-2）──────────────────────────

/** 計時 log 只能有這幾個欄位（帳號、貼文鍵、內文、網址都不在裡面）。 */
const TIMING_KEYS = new Set([
  "level",
  "event",
  "rid",
  "mode",
  "status",
  "isolateRequest",
  "cold",
  "authMs",
  "preMs",
  "totalMs",
  "ms",
  "tab",
  "page",
  "topic",
  "items",
  "comments",
  "postGen",
  "threadGen",
  "fuseBlown",
  "background",
  "replyFill",
  // Edge 執行的區域（載入優化 PR-9 第 0 步；經過 handler、`SB_REGION` 格式對才有）。
  "region",
]);
const BACKGROUND_TIMING_KEYS = new Set([
  "level",
  "event",
  "rid",
  "mode",
  "targets",
  "totalMs",
  "threadGen",
  "fuseBlown",
]);
const TIMING_SEGMENTS = new Set([
  "herPosts",
  "postFill",
  "userState",
  "interactions",
  "phase1",
  "candidates",
  "personal",
  "threadFill",
  "threads",
  // 平行讀取（載入優化 PR-9）：串的狀態跟按讚一起讀，另記一段。多讀的那批串整批讀不到時，用這一頁重讀
  // 也另記一段（#227）。
  "threadStates",
  "threadsRetry",
  "likes",
  "assemble",
  "findPost",
  "branch",
  "tier",
  "reads",
  // 新版讀取排進背景的生成（PR-3）：角色補文、重讀這一頁（#219 第 2 項）、第二段補串。
  "herFill",
  "reread",
  "threadFill2",
]);

function isWholeMs(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** 生成結果：白名單上的代碼（或 other）→ 正整數次數。 */
function assertOutcomeCounts(value: unknown, label: string) {
  assert(value !== null && typeof value === "object", label);
  for (const [code, count] of Object.entries(value as Row)) {
    assert(
      code === "other" || CIRCLE_OUTCOME_CODES.has(code),
      `${label}：代碼 ${code}`,
    );
    assert(Number.isInteger(count) && (count as number) > 0, `${label}：${code}`);
  }
}

/**
 * 一行計時 log 的形狀：只有允許的欄位、段名都是固定的字、毫秒都是非負整數；整行找不到帳號、她與
 * 路人的 id、貼文鍵與網址。
 */
function assertTimingShape(
  line: Row,
  keys: ReadonlySet<string>,
  forbidden: readonly string[],
  label: string,
) {
  for (const key of Object.keys(line)) {
    assert(keys.has(key), `${label}：不該有 ${key}`);
  }
  assert(/^[0-9a-f]{12}$/.test(String(line.rid)), `${label}：請求碼 ${line.rid}`);
  assert(isWholeMs(line.totalMs), `${label}：totalMs`);
  if ("ms" in line) {
    for (const [segment, ms] of Object.entries(line.ms as Row)) {
      assert(TIMING_SEGMENTS.has(segment), `${label}：段名 ${segment}`);
      assert(isWholeMs(ms), `${label}：${segment} ${ms}`);
    }
  }
  for (const key of ["postGen", "threadGen", "threadGen2"]) {
    if (key in line) assertOutcomeCounts(line[key], `${label}：${key}`);
  }
  const text = JSON.stringify(line);
  for (const word of [USER, "pb_", "city_", "practice_girl", "http", ...forbidden]) {
    assert(!text.includes(word), `${label}：log 裡出現 ${word}`);
  }
}

Deno.test("計時 log：計時器用注入的時鐘量各段（四捨五入成整數毫秒）；丟例外的段也記，同一段以後面那次為準；情境欄位後記的蓋過先記的", async () => {
  let t = 100;
  /** 下一個 microtask 才把時鐘往前撥（非同步的部分）。 */
  const spend = async (ms: number) => {
    await Promise.resolve();
    t += ms;
  };
  const timer = newCircleTimer({ clock: () => t, rid: "0123456789ab" });
  assertEquals(await timer.time("threads", () => spend(12.4).then(() => 7)), 7);
  await assertRejects(() =>
    timer.time(
      "likes",
      () =>
        spend(3.6).then(() => {
          throw new Error("boom");
        }),
    )
  );
  assertEquals(timer.timeSync("assemble", () => (t += 2.4, "ok")), "ok");
  await timer.time("threads", () => spend(1));
  timer.note({ tab: "for_you", items: 3 });
  timer.note({ items: 5, background: false });
  assertEquals(timer.rid, "0123456789ab");
  assertEquals(timer.segments(), { threads: 1, likes: 4, assemble: 2 });
  assertEquals(timer.notes(), { tab: "for_you", items: 5, background: false });
  assertEquals(timer.elapsedMs(), 19);
  // 沒注入的請求碼：12 個十六進位字元，每次不一樣。
  const a = newCircleTimer().rid;
  const b = newCircleTimer().rid;
  assert(/^[0-9a-f]{12}$/.test(a) && /^[0-9a-f]{12}$/.test(b) && a !== b);
});

Deno.test("計時 log：工作交給計時器才啟動（同一個同步步驟裡）；平行段的外層從建立各項工作之前開始算，建立時的同步耗時也在裡面，至少跟裡面每一段一樣長（主審第 1 輪 P2-2）", async () => {
  let t = 0;
  const timer = newCircleTimer({ clock: () => t });
  let started = false;
  const outer = timer.time("phase1", () =>
    Promise.all([
      // 建立工作時同步花 3 毫秒。
      timer.time("herPosts", () => {
        started = true;
        t += 3;
        return Promise.resolve("a");
      }),
      // async 函式第一個 await 之前同步花 8 毫秒，之後再花 1 毫秒。
      timer.time("userState", async () => {
        t += 8;
        await Promise.resolve();
        t += 1;
        return "b";
      }),
    ]));
  assert(started, "交給計時器的當下就啟動，平行度不變");
  assertEquals(await outer, ["a", "b"]);
  const ms = timer.segments();
  assertEquals(ms.phase1, 12, "外層含兩項工作建立時的同步耗時");
  assertEquals(ms.userState, 9, "從啟動前開始算");
  assert((ms.herPosts ?? 0) >= 3, "含它自己建立時的 3 毫秒");
  for (const segment of ["herPosts", "userState"] as const) {
    assert(
      (ms.phase1 ?? 0) >= (ms[segment] ?? Infinity),
      `phase1 ≥ ${segment}`,
    );
  }
  // 工作同步丟的例外照原樣同步丟出（跟交給計時器之前一樣），那一段也記。
  const boom = new Error("sync boom");
  const thrown = assertThrows(() =>
    timer.time("likes", () => {
      throw boom;
    })
  );
  assertEquals(thrown, boom);
  assert("likes" in timer.segments());
});

Deno.test("計時 log：時鐘丟例外或讀到的不是數字時，那一段不記；工作的結果與例外原封不動，也不多出沒人接的 rejected promise（主審第 1 輪 P2-1）", async () => {
  const down = (): number => {
    throw new Error("clock down");
  };
  // 一開始就讀不到：照樣建得起來；結果與例外照原樣交回，什麼都不記，總時間是 null。
  for (const clock of [down, () => Number.NaN]) {
    const timer = newCircleTimer({ clock });
    assertEquals(await timer.time("threads", () => Promise.resolve(7)), 7);
    await assertRejects(
      () => timer.time("likes", () => Promise.reject(new Error("boom"))),
      Error,
      "boom",
    );
    assertEquals(timer.timeSync("assemble", () => "ok"), "ok");
    assertThrows(
      () =>
        timer.timeSync("assemble", () => {
          throw new Error("sync boom");
        }),
      Error,
      "sync boom",
    );
    assertEquals(timer.segments(), {});
    assertEquals(timer.elapsedMs(), null);
  }
  // 開始讀得到、結束才讀不到：結束時的失敗蓋不掉結果或例外。
  let reads = 0;
  const flaky = newCircleTimer({
    clock: () => {
      reads += 1;
      if (reads > 2) throw new Error("clock down");
      return reads;
    },
  });
  assertEquals(
    await flaky.time("threads", () => Promise.resolve("value")),
    "value",
  );
  await assertRejects(
    () => flaky.time("likes", () => Promise.reject(new Error("boom"))),
    Error,
    "boom",
  );
  assertEquals(flaky.timeSync("assemble", () => "ok"), "ok");
  assertEquals(flaky.segments(), {});
});

Deno.test("計時 log：生成結果只留代碼與次數，貼文鍵不記；代碼只看冒號前面那段，不在白名單上的一律記成 other", () => {
  assertEquals(
    circleOutcomeCounts({
      fuseBlown: false,
      outcomes: [
        { key: `c:pb_001:${TODAY}:0`, outcome: "committed" },
        { key: `c:pb_002:${TODAY}:0#w0`, outcome: "committed" },
        { key: `c:pb_003:${TODAY}:0#w1`, outcome: "deadline" },
        { key: "d", outcome: "invalid_draft:circle_length_out_of_range" },
        { key: "e", outcome: "viral_slot_taken" },
        // 格式像代碼、但不在白名單上（舊的格式檢查會放行）：資料庫回了沒見過的原因、物件內建的名字。
        { key: "f", outcome: "viral_new_reason" },
        { key: "g", outcome: "constructor" },
        { key: "a", outcome: "viral_Some Reason" },
        { key: "b", outcome: "https://example.test/x" },
        { key: "c", outcome: "" },
        { key: "h", outcome: undefined as unknown as string },
      ],
    }),
    {
      committed: 2,
      deadline: 1,
      invalid_draft: 1,
      viral_slot_taken: 1,
      other: 6,
    },
  );
  assertEquals(circleOutcomeCounts(null), {});
  assertEquals(circleOutcomeCounts({ fuseBlown: true, outcomes: [] }), {});
});

Deno.test("計時 log：白名單上的生成結果代碼，都是生成那邊真的寫得出來的（爆文原因對資料庫函式）", async () => {
  const source = await Deno.readTextFile(
    new URL("./circle_generate.ts", import.meta.url),
  );
  const migration = await Deno.readTextFile(
    new URL(
      "../../migrations/20261130140000_practice_circle_global.sql",
      import.meta.url,
    ),
  );
  // 爆文：資料庫函式只回這三種原因，生成那邊寫成 `viral_${reason}`。
  const reasons = new Set(
    [...migration.matchAll(/reason := '([a-z_]+)'/g)].map((m) => m[1]),
  );
  assertEquals(
    reasons,
    new Set(["published", "already_published", "slot_taken"]),
  );
  assert(source.includes("`viral_${result.reason}`"), "爆文原因的代碼寫法");
  // 草稿不合格：`invalid_draft:細節`，log 只記冒號前面那段。
  assert(source.includes("`invalid_draft:${"), "草稿不合格的代碼寫法");
  for (const code of CIRCLE_OUTCOME_CODES) {
    const fromReason = code.startsWith("viral_") &&
      reasons.has(code.slice("viral_".length));
    assert(
      fromReason || code === "invalid_draft" ||
        source.includes(`"${code}"`),
      `白名單上的 ${code} 在 circle_generate.ts 找不到`,
    );
  }
});

Deno.test("計時 log：動態每個請求記一行（各段毫秒、筆數、生成結果、有沒有排背景）；背景補完另記一行，請求碼對得起來；不記帳號、貼文鍵與網址", async () => {
  const tasks: Promise<void>[] = [];
  const { result: res, lines } = await withLogs(async () => {
    const res = await call(
      "practice_circle_feed",
      {},
      { ...BASIC, generation: true },
      (supabase) => ({
        generation: generationDeps(supabase, generationModel()),
        waitUntil: (task) => tasks.push(task),
      }),
    );
    // 背景那一行在回應之後才印：等它補完再一起看。
    await Promise.all(tasks);
    return res;
  });
  assertEquals(res.status, 200);
  const keys: string[] = res.json.items.map((i: { key: string }) => i.key);
  assert(keys.length > 0);
  const [timing, ...more] = eventsOf(lines, "practice_circle_timing");
  assertEquals(more, [], "一個請求一行");
  assertTimingShape(timing, TIMING_KEYS, keys, "動態");
  assertEquals(
    [timing.mode, timing.status, timing.tab, timing.page, timing.topic],
    ["feed", 200, "for_you", "first", false],
  );
  assertEquals(timing.items, keys.length);
  assertEquals([timing.background, timing.fuseBlown], [true, false]);
  assertEquals(Object.keys(timing.ms as Row).sort(), [
    "assemble",
    "candidates",
    "herPosts",
    "likes",
    "personal",
    "phase1",
    "postFill",
    "threadFill",
    "threads",
    "userState",
  ]);
  const ms = timing.ms as Record<string, number>;
  assert((timing.totalMs as number) >= ms.phase1, "整段至少跟第一段一樣長");
  // 平行段的外層至少跟裡面每一段一樣長（P2-2；單調時鐘下每次都成立）。
  for (const segment of ["herPosts", "postFill", "userState"]) {
    assert(ms.phase1 >= ms[segment], `phase1 ≥ ${segment}`);
  }
  assert("committed" in (timing.postGen as Row), "請求內補了貼文");
  assert("committed" in (timing.threadGen as Row), "請求內補了串");
  // 直接叫生活圈（沒有經過 handler）：沒有身分驗證與冷啟動的欄位。
  for (const key of ["isolateRequest", "cold", "authMs", "preMs"]) {
    assert(!(key in timing), key);
  }

  const [background, ...moreBackground] = eventsOf(
    lines,
    "practice_circle_background_timing",
  );
  assertEquals(moreBackground, []);
  assertTimingShape(background, BACKGROUND_TIMING_KEYS, keys, "背景");
  assertEquals([background.rid, background.mode], [timing.rid, "feed"]);
  assert(Number.isInteger(background.targets) && (background.targets as number) > 0);
  assertEquals(background.fuseBlown, false);
  assertOutcomeCounts(background.threadGen, "背景的生成結果");
});

Deno.test("計時 log：串詳情也記一行（找貼文、請求內補串、一起讀的各段、按讚）；放不進死線的長串交給背景，補完另記一行", async () => {
  const tasks: Promise<void>[] = [];
  const { result: res, lines } = await withLogs(async () => {
    const res = await call(
      "practice_circle_thread",
      { postKey: String(V11_ROW.post_key) },
      { circlePosts: [V11_ROW], herPosts: [], generation: true },
      (supabase) => ({
        // 用正式的時間預算：爆文第一波要 9 秒以上，請求內給 2 秒放不下。
        generation: generationDeps(supabase, generationModel(), {
          timeBudget: undefined,
        }),
        requestDeadlineMs: 2_000,
        waitUntil: (task) => tasks.push(task),
      }),
    );
    await Promise.all(tasks);
    return res;
  });
  assertEquals(res.status, 200);
  const forbidden = [String(V11_ROW.post_key), V11.authorId];
  const [timing, ...more] = eventsOf(lines, "practice_circle_timing");
  assertEquals(more, []);
  assertTimingShape(timing, TIMING_KEYS, forbidden, "串詳情");
  assertEquals([timing.mode, timing.status], ["thread", 200]);
  assertEquals(Object.keys(timing.ms as Row).sort(), [
    "findPost",
    "likes",
    "reads",
    "threadFill",
    "threads",
    "userState",
  ]);
  assertEquals(timing.threadGen, { deadline: 1 });
  assertEquals([timing.background, timing.fuseBlown], [true, false]);
  assertEquals(timing.comments, res.json.comments.length);
  // 一起讀的外層至少跟裡面每一段一樣長（P2-2）。
  const threadMs = timing.ms as Record<string, number>;
  for (const segment of ["threads", "userState"]) {
    assert(threadMs.reads >= threadMs[segment], `reads ≥ ${segment}`);
  }

  const [background] = eventsOf(lines, "practice_circle_background_timing");
  assertTimingShape(background, BACKGROUND_TIMING_KEYS, forbidden, "背景");
  assertEquals(
    [background.rid, background.mode, background.targets, background.threadGen],
    [timing.rid, "thread", 1, { committed: 1 }],
  );
});

Deno.test("計時 log：錯誤與提早回的請求也記一行（帶狀態碼與已經量到的段）；追蹤中、翻頁與篩話題記在情境欄位", async () => {
  const cases: Array<
    [string, CircleTestMode, Row, FakeOptions, Partial<CircleHandlerDeps>, Row]
  > = [
    ["貼文鍵格式不對", "practice_circle_thread", { postKey: "nope" }, BASIC, {}, {
      mode: "thread",
      status: 400,
      ms: {},
    }],
    [
      "找不到貼文",
      "practice_circle_thread",
      { postKey: `c:pb_099:${TODAY}:1` },
      BASIC,
      {},
      { mode: "thread", status: 404 },
    ],
    ["生活圈貼文讀不到", "practice_circle_feed", {}, {
      ...BASIC,
      circlePostsError: true,
    }, {}, { mode: "feed", status: 500, tab: "for_you", page: "first" }],
    [
      "用被靜音的話題篩選（直接回空的一頁）",
      "practice_circle_feed",
      { topic: "D12" },
      { ...BASIC, muted: { topics: ["D12"] } },
      REPORTS_ON,
      { mode: "feed", status: 200, topic: true },
    ],
    ["追蹤中", "practice_circle_feed", { tab: "following" }, BASIC, {}, {
      mode: "feed",
      status: 200,
      tab: "following",
      page: "first",
      topic: false,
    }],
    [
      "翻頁",
      "practice_circle_feed",
      {
        cursor: encodeCircleCursor({
          postedAt: NOW.toISOString(),
          key: `c:pb_100:${TODAY}:1`,
        }),
      },
      BASIC,
      {},
      { mode: "feed", status: 200, page: "more" },
    ],
  ];
  for (const [label, mode, body, options, overrides, expected] of cases) {
    const { result: res, lines } = await withLogs(() =>
      call(mode, body, options, overrides)
    );
    assertEquals(res.status, expected.status, label);
    const timings = eventsOf(lines, "practice_circle_timing");
    assertEquals(timings.length, 1, label);
    assertTimingShape(timings[0], TIMING_KEYS, [], label);
    for (const [key, value] of Object.entries(expected)) {
      assertEquals(timings[0][key], value, `${label}：${key}`);
    }
  }
  // 找不到貼文：找貼文那一段量到了；追蹤中不撈生活圈貼文、也不補貼文。
  const { lines: notFound } = await withLogs(() =>
    call("practice_circle_thread", { postKey: `c:pb_099:${TODAY}:1` }, BASIC)
  );
  assertEquals(
    Object.keys(eventsOf(notFound, "practice_circle_timing")[0].ms as Row),
    ["findPost"],
  );
  const { lines: following } = await withLogs(() =>
    call("practice_circle_feed", { tab: "following" }, BASIC)
  );
  const followingMs = eventsOf(following, "practice_circle_timing")[0].ms as Row;
  assert(!("candidates" in followingMs) && !("postFill" in followingMs));
});

/** 跑一次，寫計時那兩種行時 console.log 會丟例外（故障注入）；其他行照收。 */
async function withBrokenTimingLog<T>(
  run: () => Promise<T>,
): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = [];
  const log = console.log;
  const warn = console.warn;
  console.log = (line: string) => {
    const text = String(line);
    if (
      text.includes('"practice_circle_timing"') ||
      text.includes('"practice_circle_background_timing"')
    ) {
      throw new Error("log down");
    }
    lines.push(text);
  };
  console.warn = (line: string) => lines.push(String(line));
  try {
    return { result: await run(), lines };
  } finally {
    console.log = log;
    console.warn = warn;
  }
}

Deno.test("計時 log：寫計時 log 失敗時，回應跟寫得出來時一樣（200 與 400 照回）；背景補串照樣補完，不會記成補串失敗；只多一行不帶內容的警告（主審第 1 輪 P2-1）", async () => {
  // 動態：跟 log 寫得出來時一模一樣。
  const { result: normal } = await withLogs(() =>
    call("practice_circle_feed", {}, BASIC)
  );
  const { result: broken, lines } = await withBrokenTimingLog(() =>
    call("practice_circle_feed", {}, BASIC)
  );
  assertEquals(broken.status, 200);
  assertEquals(broken.json, normal.json);
  assertEquals(eventsOf(lines, "practice_circle_timing_log_failed"), [{
    level: "warn",
    event: "practice_circle_timing_log_failed",
    line: "practice_circle_timing",
  }]);
  // 貼文鍵格式不對：照樣回 400。
  const { result: bad } = await withBrokenTimingLog(() =>
    call("practice_circle_thread", { postKey: "nope" }, BASIC)
  );
  assertEquals([bad.status, bad.json], [400, { error: "invalid_post_key" }]);
  // 串詳情的長串交給背景：背景那一行寫不出來，排程器收到的工作照樣成功結束。
  const tasks: Promise<void>[] = [];
  const { result: thread, lines: threadLines } = await withBrokenTimingLog(
    async () => {
      const res = await call(
        "practice_circle_thread",
        { postKey: String(V11_ROW.post_key) },
        { circlePosts: [V11_ROW], herPosts: [], generation: true },
        (supabase) => ({
          generation: generationDeps(supabase, generationModel(), {
            timeBudget: undefined,
          }),
          requestDeadlineMs: 2_000,
          waitUntil: (task) => tasks.push(task),
        }),
      );
      await Promise.all(tasks);
      return res;
    },
  );
  assertEquals(thread.status, 200);
  assertEquals(tasks.length, 1, "照樣排了背景");
  const failed = eventsOf(threadLines, "practice_circle_timing_log_failed");
  assertEquals(failed.map((l) => l.line), [
    "practice_circle_timing",
    "practice_circle_background_timing",
  ]);
  assertEquals(
    eventsOf(threadLines, "practice_circle_background_threads_failed"),
    [],
  );
});

Deno.test("計時 log：按讚、留言、回報、活動頁與個人頁不記", async () => {
  const cases: Array<[CircleTestMode, Row, Partial<CircleHandlerDeps>]> = [
    ["practice_circle_profile", { authorId: "pb_001" }, {}],
    [
      "practice_circle_like",
      { targetKey: POST_KEY, targetKind: "post", liked: true },
      LIKES_ON,
    ],
    ["practice_circle_report", LIST_MUTES, REPORTS_ON],
    ["practice_circle_activity", {}, REPLIES_ON],
    ["practice_circle_reply", {}, REPLIES_ON],
  ];
  for (const [mode, body, overrides] of cases) {
    const { lines } = await withLogs(() => call(mode, body, BASIC, overrides));
    assertEquals(eventsOf(lines, "practice_circle_timing"), [], mode);
    assertEquals(eventsOf(lines, "practice_circle_background_timing"), [], mode);
  }
});

Deno.test("計時 log：從 HTTP 進來時多記身分驗證與進生活圈前的毫秒，和這是 isolate 的第幾個請求（第 1 個是冷啟動）；不記帳號、email 與權杖", async () => {
  const fake = makeFake({
    env: { MOMENT_CIRCLE_ENABLED: "true" },
    drawEvents: [],
  });
  const { lines } = await withLogs(async () => {
    for (
      const body of [
        { mode: "practice_circle_feed" },
        { mode: "practice_circle_thread", postKey: "nope" },
      ]
    ) {
      const response = await fake.handler(makeRequest(body));
      await response.text();
    }
  });
  const timings = eventsOf(lines, "practice_circle_timing");
  assertEquals(
    timings.map((t) => [t.mode, t.status, t.isolateRequest, t.cold]),
    [["feed", 200, 1, true], ["thread", 400, 2, false]],
  );
  for (const timing of timings) {
    assertTimingShape(timing, TIMING_KEYS, [
      "user-1",
      "user@example.com",
      "test-token",
    ], String(timing.mode));
    assert(isWholeMs(timing.authMs) && isWholeMs(timing.preMs));
    assert((timing.preMs as number) >= (timing.authMs as number), "進生活圈前的時間含身分驗證");
  }
});

// ── 新版讀取（「她們的動態」載入優化 PR-3，規格 4.1–4.4、7.1 的 B01–B08）──────────────

/** 新版讀取的開關開著（`MOMENT_CIRCLE_FAST_READ_ENABLED` 是 "true"，或測試帳號的 "test"）。 */
const FAST: Partial<CircleHandlerDeps> = { fastReadEnabled: true };
const READ_MODE_OF = {
  practice_circle_feed: "practice_circle_feed_read",
  practice_circle_thread: "practice_circle_thread_read",
} as const;
const YESTERDAY = addDaysToIsoDate(TODAY, -1);
const TEST_ACCOUNT = { id: "user-1", email: "vibesync.test@gmail.com" };
const NORMAL_ACCOUNT = { id: "user-1", email: "user@example.com" };

/** 新版回應拿掉新版才有的欄位（`readVersion`、`refreshAfterMs`、`features` 的兩個新開關）；剩下的要跟舊流程一模一樣。 */
function withoutV2(body: unknown): unknown {
  const {
    readVersion: _version,
    refreshAfterMs: _refresh,
    features,
    ...rest
  } = body as Row;
  if (features === undefined) return rest;
  const { feedCache: _cache, feedPrefetch: _prefetch, ...legacyFeatures } =
    features as Row;
  return { ...rest, features: legacyFeatures };
}

/**
 * 手動放行的閘（規格 7.1 的測試方式）：工作走到這裡就停住，`open()` 之後才繼續。`waiting` 是走到過
 * 這裡的次數（確認工作真的已經在等，不靠固定的延遲去猜）。
 */
function manualGate() {
  let release!: () => void;
  const opened = new Promise<void>((resolve) => (release = resolve));
  const gate = {
    waiting: 0,
    async pass<T>(work: () => Promise<T>): Promise<T> {
      gate.waiting += 1;
      await opened;
      return await work();
    },
    open: () => release(),
  };
  return gate;
}
type ManualGate = ReturnType<typeof manualGate>;

/** 讓出事件迴圈，直到條件成立（最多 200 輪）。 */
async function until(condition: () => boolean, label: string): Promise<void> {
  for (let round = 0; round < 200; round++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`等不到：${label}`);
}

/** 等 `ms` 毫秒（慢的查詢、慢的補文用）。 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 讓出事件迴圈幾輪（確認「什麼都沒發生」時用）。 */
async function settle(rounds = 20): Promise<void> {
  for (let round = 0; round < rounds; round++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** 背景工作（含工作裡再排的）全部跑完。 */
async function drain(tasks: Promise<void>[]): Promise<void> {
  for (let seen = 0; seen < tasks.length;) {
    const batch = tasks.slice(seen);
    seen = tasks.length;
    await Promise.all(batch);
  }
}

/** 同 `drain`，但最多等 `ms` 毫秒：背景工作該在期限內結束時用，沒結束就直接失敗，不讓測試一直等。 */
async function drainWithin(
  tasks: Promise<void>[],
  ms: number,
  label: string,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), ms);
  });
  try {
    const done = drain(tasks).then(() => "done" as const);
    if (await Promise.race([done, late]) === "late") {
      throw new Error(`等不到：${label}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/** 全域生成的假模型，每次呼叫都先走過閘（記錄同 `generationModel`，放行之後才記）。 */
function gatedGenerationModel(
  gate: ManualGate,
): ReturnType<typeof generationModel> {
  const model = generationModel();
  return {
    calls: model.calls,
    call: (args: DeepSeekArgs) => gate.pass(() => model.call(args)),
  };
}

const MOMENT_BODY = "今天的第一杯咖啡比鬧鐘有用多了，終於覺得自己醒著";

/**
 * 她的貼文補位開著（有金鑰）的 moments 依賴：模型回一則合格的貼文（`text` 可以換成別的），給了閘就先
 * 走過閘。死線放寬，閘關著的時候不會先逾時。`calls` 在走到閘之前就記。
 */
function momentsFill(
  gate?: ManualGate,
  extra: Partial<MomentsHandlerDeps> = {},
  text = JSON.stringify({ text: MOMENT_BODY, imageId: null }),
) {
  const calls: DeepSeekArgs[] = [];
  const answer = () => Promise.resolve(text);
  let tokens = 0;
  const momentDeps: MomentsHandlerDeps = {
    apiKey: "test-key",
    callDeepSeek: (args) => {
      calls.push(args);
      return gate ? gate.pass(answer) : answer();
    },
    fillDeadlineMs: 5_000,
    randomToken: () => `moment-token-${++tokens}`,
    storagePublicUrlBase: BASE,
    ...extra,
  };
  return { calls, moments: { deps: momentDeps, isTestAccount: false } };
}

/** 跟 handler 的 `threadTarget` 一樣，從路人貼文的列組出補串的目標（熱度與則數只看這些欄位）。 */
function passerbyTarget(row: Row): CircleThreadTarget {
  return {
    postKey: String(row.post_key),
    kind: "passerby",
    authorId: String(row.author_id),
    topicTag: row.topic_tag as CircleThreadTarget["topicTag"],
    format: row.format as CircleThreadTarget["format"],
    threadRules: [],
    postedAt: new Date(String(row.posted_at)),
    body: String(row.body),
  };
}

function firstWaveOf(
  target: CircleThreadTarget,
): { heat: number; size: number } {
  const heat = circleThreadHeat(target);
  return { heat, size: circleThreadWaveSize(target, heat, 0) };
}

/** 規格 4.1 的算法，直接照寫（不經過被測的函式）：3,000＋300×則數＋（熱度 2 以上加 3,000）＋1,000。 */
function specThreadRefresh(target: CircleThreadTarget): number {
  const { heat, size } = firstWaveOf(target);
  const ms = CIRCLE_TIME_BUDGET.generationMinMs +
    CIRCLE_TIME_BUDGET.perCommentMs * size +
    (heat >= 2 ? CIRCLE_TIME_BUDGET.reviewMs : 0) + 1_000;
  return Math.min(CIRCLE_REFRESH_MAX_MS, Math.max(CIRCLE_REFRESH_MIN_MS, ms));
}

/**
 * 還在等第一波留言的路人貼文（第一波規劃有留言、還沒有串），都在 7 天內、比現在早，作者各不相同。
 * 作者從名冊第 51 位起（跟 BASIC、WEIGHT 與 `weekOfCirclePosts` 的鍵不會撞）。
 */
function pendingRows(count: number, topic = "D12"): Row[] {
  const rows: Row[] = [];
  for (const [i, passerby] of CIRCLE_PASSERSBY.slice(50).entries()) {
    const row = circleRow({
      author: passerby.id,
      date: addDaysToIsoDate(TODAY, -(i % 7)),
      slot: i % 2,
      hour: 8 + (i % 10),
      topic,
    });
    if (firstWaveOf(passerbyTarget(row)).size > 0) rows.push(row);
    if (rows.length === count) return rows;
  }
  throw new Error(`只找到 ${rows.length} 則還在等第一波的貼文`);
}

/** 同一個假資料庫上發好幾個請求（認領與背景工作共用同一份狀態）。 */
function sharedCircle(
  options: FakeOptions,
  overrides: (supabase: CircleHandlerSupabase) => Partial<CircleHandlerDeps>,
) {
  const fake = fakeSupabase(options);
  const circleDeps = deps(fake.client, overrides(fake.client));
  return {
    calls: fake.calls,
    selects: fake.selects,
    request: async (mode: CircleTestMode, body: Row) => {
      const result = await handlePracticeCircle({
        mode,
        body,
        userId: USER,
        now: NOW,
        deps: circleDeps,
      });
      // deno-lint-ignore no-explicit-any
      return { status: result.status, json: result.body as any };
    },
  };
}

/** 純讀取可以打的 RPC（全部是讀）：認領、寫入、記帳、限流、標記已讀與發布都不在這裡。 */
const CIRCLE_READ_RPCS = new Set([
  "list_practice_moment_posts",
  "list_practice_circle_posts",
  "list_practice_circle_threads",
  "list_practice_circle_thread_states",
  "list_practice_circle_likes",
  "list_practice_circle_branch",
  "get_practice_circle_user_state",
  "list_practice_circle_interactions",
]);
/** 純讀取可以讀的表。 */
const CIRCLE_READ_TABLES = new Set([
  "practice_profile_draw_events",
  "subscriptions",
  "practice_relationship_threads",
]);

/**
 * 計時 log：新版的請求多 `readVersion` 與 `refreshAfterMs`，動態走平行讀取時多 `parallelRead`（載入優化 PR-9）；
 * 舊流程沒有，`TIMING_KEYS` 照舊。
 */
const V2_TIMING_KEYS = new Set([
  ...TIMING_KEYS,
  "readVersion",
  "refreshAfterMs",
  // 平行讀取（載入優化 PR-9）。
  "parallelRead",
]);
/** 新版讀取排進背景的生成做完時的那一行（重讀了這一頁時多 `newTargets`，#219 第 2 項）。 */
const JOB_TIMING_KEYS = new Set([
  ...BACKGROUND_TIMING_KEYS,
  "readVersion",
  "newTargets",
  "ms",
  "herGen",
  "postGen",
  "threadGen2",
]);

/** 每一行 log 的事件名（不是 JSON 的行照原樣）。 */
function logEvents(lines: string[]): string[] {
  return lines.map((line) => {
    try {
      return String((JSON.parse(line) as Row).event);
    } catch {
      return line;
    }
  });
}

function committedOf(counts: unknown): number {
  return ((counts ?? {}) as Record<string, number>).committed ?? 0;
}

Deno.test("新版讀取：兩個純讀取的 mode 在 CIRCLE_MODES 裡、isCircleMode 認得，isCircleReadMode 只認這兩個；版本只認整數 2", () => {
  for (
    const mode of ["practice_circle_feed_read", "practice_circle_thread_read"]
  ) {
    assert((CIRCLE_MODES as readonly string[]).includes(mode), mode);
    assert(isCircleMode(mode) && isCircleReadMode(mode), mode);
  }
  for (
    const mode of [
      ...CIRCLE_MODES.filter((m) => !m.endsWith("_read")),
      "practice_circle_feed_read ",
      "PRACTICE_CIRCLE_FEED_READ",
      null,
      2,
    ]
  ) {
    assert(!isCircleReadMode(mode), String(mode));
  }
  assertEquals(CIRCLE_READ_VERSION, 2);
});

Deno.test('handler：新版讀取的開關不是 "true"、也不是測試帳號的 "test" 時，兩個純讀取的 mode 跟不存在的 mode 逐位元組一樣（400 invalid_mode，走一樣的路）；帶 readVersion 的動態與串詳情跟沒帶時逐位元組一樣（B06）', async () => {
  const reads = [
    { mode: "practice_circle_feed_read", readVersion: 2, tab: "for_you" },
    { mode: "practice_circle_thread_read", readVersion: 2, postKey: POST_KEY },
  ];
  const opens = [
    { mode: "practice_circle_feed", tab: "for_you" },
    { mode: "practice_circle_thread", postKey: POST_KEY },
  ];
  const cases: Array<
    [string | undefined, { id: string; email: string }]
  > = [
    ...[undefined, "", "1", "TRUE", " true", "true ", "false", "TEST", " test"]
      .map((flag): [string | undefined, { id: string; email: string }] => [
        flag,
        NORMAL_ACCOUNT,
      ]),
    // "test" 只開測試帳號。
    ["test", NORMAL_ACCOUNT],
    [" test", TEST_ACCOUNT],
    ["TEST", TEST_ACCOUNT],
  ];
  for (const [flag, user] of cases) {
    const label = `${String(flag)}／${user.email}`;
    const options = {
      env: {
        MOMENT_CIRCLE_ENABLED: "true",
        MOMENT_CIRCLE_FAST_READ_ENABLED: flag,
        MOMENT_CIRCLE_FEED_CACHE: "true",
        MOMENT_CIRCLE_FEED_PREFETCH: "true",
      },
      drawEvents: [],
      user,
    };
    for (const body of reads) {
      const read = makeFake(options);
      const { result: readResponse, lines: readLines } = await withLogs(() =>
        read.handler(makeRequest(body))
      );
      const base = makeFake(options);
      const { result: baseResponse, lines: baseLines } = await withLogs(() =>
        base.handler(
          makeRequest({ ...body, mode: "practice_circle_no_such_mode" }),
        )
      );
      assertEquals(
        [readResponse.status, await readResponse.text()],
        [400, '{"error":"invalid_mode"}'],
        `${label} ${body.mode}`,
      );
      assertEquals([baseResponse.status, await baseResponse.text()], [
        400,
        '{"error":"invalid_mode"}',
      ]);
      assertEquals(
        handlerTrace(read.state),
        handlerTrace(base.state),
        `${label} ${body.mode}：資料庫、RPC 與模型的呼叫也跟基準一樣`,
      );
      // 根本沒有進生活圈（handler 入口就擋下）：log 也跟基準一樣，沒有生活圈計時那一行。
      assertEquals(
        logEvents(readLines),
        logEvents(baseLines),
        `${label} ${body.mode}：log 也跟基準一樣`,
      );
      assertEquals(read.state.backgroundTasks, []);
    }
    for (const body of opens) {
      const versioned = makeFake(options);
      const versionedResponse = await versioned.handler(
        makeRequest({ ...body, readVersion: 2 }),
      );
      const plain = makeFake(options);
      const plainResponse = await plain.handler(makeRequest(body));
      const versionedText = await versionedResponse.text();
      assertEquals(
        [versionedResponse.status, versionedText],
        [plainResponse.status, await plainResponse.text()],
        `${label} ${body.mode}`,
      );
      assert(!versionedText.includes("readVersion"), label);
      assert(!versionedText.includes("feedCache"), label);
      assertEquals(
        handlerTrace(versioned.state),
        handlerTrace(plain.state),
        `${label} ${body.mode}`,
      );
      assertEquals(
        versioned.state.backgroundTasks.length,
        plain.state.backgroundTasks.length,
      );
    }
  }
});

Deno.test('handler：新版讀取的開關是 "true"（所有人）或 "test"（測試帳號）時，兩個純讀取的 mode 真的進到生活圈：回應帶 readVersion 2 與 features 的兩個新開關、沒有 refreshAfterMs；版本不對回 400 invalid_read_version；沒帶版本的舊 App 跟開關關著時逐位元組一樣（B06）', async () => {
  const offEnv = { MOMENT_CIRCLE_ENABLED: "true" };
  for (
    const [flag, user] of [["true", NORMAL_ACCOUNT], [
      "test",
      TEST_ACCOUNT,
    ]] as const
  ) {
    const env = {
      MOMENT_CIRCLE_ENABLED: "true",
      MOMENT_CIRCLE_FAST_READ_ENABLED: flag,
    };
    const feed = await run({ env, drawEvents: [], user }, {
      mode: "practice_circle_feed_read",
      readVersion: 2,
    });
    assertEquals(feed.response.status, 200, flag);
    assertEquals(feed.json.readVersion, 2);
    assertEquals(feed.json.features, {
      circle: true,
      replies: false,
      dmQuote: false,
      feedCache: false,
      feedPrefetch: false,
    });
    assert(!("refreshAfterMs" in feed.json), "純讀取不帶補查的等待");
    assertEquals(feed.state.backgroundTasks, []);
    const thread = await run({ env, drawEvents: [], user }, {
      mode: "practice_circle_thread_read",
      readVersion: 2,
      postKey: POST_KEY,
    });
    assertEquals(
      [thread.response.status, thread.json],
      [404, { error: "post_not_found" }],
      "真的去找貼文（不是 invalid_mode）",
    );
    for (const readVersion of [undefined, "2", 1, 3, null]) {
      for (
        const mode of [
          "practice_circle_feed_read",
          "practice_circle_thread_read",
        ]
      ) {
        const bad = await run({ env, drawEvents: [], user }, {
          mode,
          postKey: POST_KEY,
          ...(readVersion === undefined ? {} : { readVersion }),
        });
        assertEquals(
          [bad.response.status, bad.json],
          [400, { error: "invalid_read_version" }],
          `${flag} ${mode} ${String(readVersion)}`,
        );
        assertEquals(
          bad.state.rpcCalls.filter((c) =>
            c.fn.includes("circle") || c.fn.includes("moment")
          ),
          [],
        );
        assert(
          !bad.state.selects.some((s) =>
            s.table === "practice_profile_draw_events"
          ),
        );
      }
    }
    // 舊 App（沒帶版本）的動態與串詳情：跟開關關著時逐位元組一樣。
    for (
      const body of [
        { mode: "practice_circle_feed" },
        { mode: "practice_circle_thread", postKey: POST_KEY },
      ]
    ) {
      const oldApp = makeFake({ env, drawEvents: [], user });
      const oldResponse = await oldApp.handler(makeRequest(body));
      const off = makeFake({ env: offEnv, drawEvents: [], user });
      const offResponse = await off.handler(makeRequest(body));
      assertEquals(
        [oldResponse.status, await oldResponse.text()],
        [offResponse.status, await offResponse.text()],
        `${flag} ${body.mode}`,
      );
      assertEquals(handlerTrace(oldApp.state), handlerTrace(off.state));
    }
    // 帶版本的正式開啟：新版回應，拿掉新版的欄位跟舊流程一樣。
    const open = await run({ env, drawEvents: [], user }, {
      mode: "practice_circle_feed",
      readVersion: 2,
    });
    assertEquals(open.json.readVersion, 2);
    const legacy = await run({ env: offEnv, drawEvents: [], user }, {
      mode: "practice_circle_feed",
    });
    assertEquals(withoutV2(open.json), legacy.json);
  }
  // 生活圈的總開關關著：新版讀取開著也不進來，照舊 400，跟不存在的 mode 一樣。
  for (const circle of [undefined, "false"]) {
    const env = {
      MOMENT_CIRCLE_ENABLED: circle,
      MOMENT_CIRCLE_FAST_READ_ENABLED: "true",
    };
    for (
      const mode of ["practice_circle_feed_read", "practice_circle_thread_read"]
    ) {
      const body = { mode, readVersion: 2, postKey: POST_KEY };
      const read = makeFake({ env, drawEvents: [] });
      const response = await read.handler(makeRequest(body));
      const base = makeFake({ env, drawEvents: [] });
      await (await base.handler(
        makeRequest({ ...body, mode: "practice_circle_no_such_mode" }),
      )).text();
      assertEquals([response.status, await response.text()], [
        400,
        '{"error":"invalid_mode"}',
      ]);
      assertEquals(
        handlerTrace(read.state),
        handlerTrace(base.state),
        `${String(circle)} ${mode}`,
      );
    }
  }
});

Deno.test('handler：features.feedCache、feedPrefetch 只看 MOMENT_CIRCLE_FEED_CACHE、MOMENT_CIRCLE_FEED_PREFETCH（"true" 所有人、"test" 只有測試帳號，其他值都是關）；只出現在新版讀取的回應', async () => {
  const cases: Array<
    [string | undefined, { id: string; email: string }, boolean]
  > = [
    [undefined, NORMAL_ACCOUNT, false],
    ["", NORMAL_ACCOUNT, false],
    ["1", NORMAL_ACCOUNT, false],
    ["TRUE", NORMAL_ACCOUNT, false],
    ["false", NORMAL_ACCOUNT, false],
    ["test", NORMAL_ACCOUNT, false],
    [" test", TEST_ACCOUNT, false],
    ["true", NORMAL_ACCOUNT, true],
    ["true", TEST_ACCOUNT, true],
    ["test", TEST_ACCOUNT, true],
  ];
  const names = [
    ["MOMENT_CIRCLE_FEED_CACHE", "feedCache", "feedPrefetch"],
    ["MOMENT_CIRCLE_FEED_PREFETCH", "feedPrefetch", "feedCache"],
  ] as const;
  for (const [flag, user, expected] of cases) {
    for (const [name, key, other] of names) {
      const label = `${name}=${String(flag)}／${user.email}`;
      const env: Record<string, string | undefined> = {
        MOMENT_CIRCLE_ENABLED: "true",
        MOMENT_CIRCLE_FAST_READ_ENABLED: "true",
        [name]: flag,
      };
      for (
        const body of [
          { mode: "practice_circle_feed_read", readVersion: 2 },
          { mode: "practice_circle_feed", readVersion: 2 },
        ]
      ) {
        const res = await run({ env, drawEvents: [], user }, body);
        assertEquals(res.json.features[key], expected, `${label} ${body.mode}`);
        assertEquals(res.json.features[other], false, label);
      }
      // 舊流程（沒帶版本）的回應完全沒有這兩個欄位。
      const legacy = await run({ env, drawEvents: [], user }, {
        mode: "practice_circle_feed",
      });
      assert(
        !(key in legacy.json.features) && !("readVersion" in legacy.json),
        label,
      );
    }
  }
});

Deno.test("純讀取：readVersion 不是整數 2（沒帶、null、字串、1、3、2.5、true、陣列、物件）回 400 invalid_read_version，什麼都不讀、不寫、不排背景；新版讀取關著時直接呼叫也回 400 invalid_mode（B06）", async () => {
  const tasks: Promise<void>[] = [];
  const model = generationModel();
  const overrides =
    (fastReadEnabled: boolean | undefined) =>
    (supabase: CircleHandlerSupabase): Partial<CircleHandlerDeps> => ({
      fastReadEnabled,
      generation: generationDeps(supabase, model),
      waitUntil: (task) => tasks.push(task),
    });
  for (
    const mode of [
      "practice_circle_feed_read",
      "practice_circle_thread_read",
    ] as const
  ) {
    for (
      const readVersion of [undefined, null, "2", 1, 3, 2.5, true, [2], {
        v: 2,
      }]
    ) {
      const body: Row = {
        postKey: POST_KEY,
        ...(readVersion === undefined ? {} : { readVersion }),
      };
      const res = await call(
        mode,
        body,
        { ...BASIC, generation: true },
        overrides(true),
      );
      assertEquals(
        [res.status, res.json],
        [400, { error: "invalid_read_version" }],
        `${mode} ${JSON.stringify(readVersion)}`,
      );
      assertEquals([res.calls, res.selects], [[], []]);
    }
    for (const fastReadEnabled of [undefined, false]) {
      const res = await call(
        mode,
        { readVersion: 2, postKey: POST_KEY },
        { ...BASIC, generation: true },
        overrides(fastReadEnabled),
      );
      assertEquals([res.status, res.json], [400, { error: "invalid_mode" }]);
      assertEquals([res.calls, res.selects], [[], []]);
    }
  }
  await settle();
  assertEquals([model.calls, tasks], [[], []]);
});

Deno.test("正式開啟：readVersion 不是整數 2（字串、1、3、null），或新版讀取關著時帶 2，都照舊流程：回應、讀寫與請求內的同步補生成都跟沒帶時一模一樣（B06）", async () => {
  for (
    const mode of ["practice_circle_feed", "practice_circle_thread"] as const
  ) {
    const body: Row = mode === "practice_circle_thread"
      ? { postKey: POST_KEY }
      : {};
    const options: FakeOptions = {
      ...BASIC,
      threads: [threadRow(`c:pb_002:${TODAY}:0`, 0, COMMENTS)],
      generation: true,
    };
    const run = async (extra: Row, overrides: Partial<CircleHandlerDeps>) => {
      const model = generationModel();
      const tasks: Promise<void>[] = [];
      const res = await call(
        mode,
        { ...body, ...extra },
        options,
        (supabase) => ({
          ...overrides,
          generation: generationDeps(supabase, model),
          waitUntil: (task) => tasks.push(task),
        }),
      );
      // 請求內的同步補生成：回應回來時已經打過模型（舊流程）。
      const modelCallsAtResponse = model.calls.length;
      await drain(tasks);
      return { res, modelCallsAtResponse, tasks: tasks.length };
    };
    const legacy = await run({}, {});
    assert(legacy.modelCallsAtResponse > 0, `${mode}：舊流程在請求內補`);
    const cases: Array<[unknown, Partial<CircleHandlerDeps>]> = [
      ["2", FAST],
      [3, FAST],
      [1, FAST],
      [null, FAST],
      [2, {}],
      [2, { fastReadEnabled: false }],
    ];
    for (const [readVersion, overrides] of cases) {
      const label = `${mode} ${JSON.stringify(readVersion)} ${
        JSON.stringify(overrides)
      }`;
      const res = await run({ readVersion }, overrides);
      assertEquals([res.res.status, res.res.json], [
        legacy.res.status,
        legacy.res.json,
      ], label);
      assertEquals(res.res.calls, legacy.res.calls, label);
      assertEquals(res.res.selects, legacy.res.selects, label);
      assertEquals(
        [res.modelCallsAtResponse, res.tasks],
        [legacy.modelCallsAtResponse, legacy.tasks],
        label,
      );
    }
  }
});

/** 同一份資料、同一個時刻，舊流程、帶版本的正式開啟與純讀取各讀一次（全域生成關著，比讀到的內容）。 */
async function readThreeWays(
  mode: "practice_circle_feed" | "practice_circle_thread",
  body: Row,
  options: FakeOptions,
  overrides: Partial<CircleHandlerDeps> = {},
) {
  const legacy = await call(mode, body, options, overrides);
  const open = await call(mode, { ...body, readVersion: 2 }, options, {
    ...overrides,
    ...FAST,
  });
  const pure = await call(
    READ_MODE_OF[mode],
    { ...body, readVersion: 2 },
    options,
    {
      ...overrides,
      ...FAST,
    },
  );
  return { legacy, open, pure };
}

function assertSameRead(
  three: Awaited<ReturnType<typeof readThreeWays>>,
  label: string,
) {
  const { legacy, open, pure } = three;
  for (const [name, res] of [["正式開啟", open], ["純讀取", pure]] as const) {
    assertEquals(res.status, legacy.status, `${label}：${name}的狀態碼`);
    if (legacy.status === 200) {
      assertEquals(res.json.readVersion, 2, `${label}：${name}`);
      assertEquals(
        withoutV2(res.json),
        legacy.json,
        `${label}：${name}讀到的跟舊流程一樣`,
      );
      assertEquals(res.json.features, {
        ...legacy.json.features,
        feedCache: false,
        feedPrefetch: false,
      });
    } else {
      assertEquals(res.json, legacy.json, `${label}：${name}的錯誤照原樣回`);
    }
  }
}

/**
 * B04 的動態情況（預設推薦、追蹤中、話題、7 天邊界、還沒到時間、已抽與未抽、停用的爆文、靜音、重複的列、
 * 按讚與留言）。新舊流程比，平行讀取（載入優化 PR-9）也拿同一份跟依序讀比。
 */
function feedReadCases(): Array<
  [string, Row, FakeOptions, Partial<CircleHandlerDeps>]
> {
  const week = weekOfCirclePosts();
  const her = weekOfHerPosts();
  const boundary: FakeOptions = {
    circlePosts: [
      ...week,
      // 第 8 天（範圍外）與還沒到時間的。
      circleRow({
        author: "pb_001",
        date: addDaysToIsoDate(TODAY, -7),
        hour: 23,
        topic: "D12",
      }),
      {
        ...circleRow({ author: "pb_002", hour: 23, topic: "D12" }),
        posted_at: "2026-12-10T15:59:00.000Z",
      },
      // 重複的列（同一則讀到兩次）。
      week[0],
    ],
    herPosts: [
      ...her,
      herRow(DRAWN_THREE[0], addDaysToIsoDate(TODAY, -7), 0),
      herRow(DRAWN_THREE[1], addDaysToIsoDate(TODAY, 1), 0),
      her[0],
    ],
    drawn: DRAWN_THREE,
  };
  const social: FakeOptions = {
    ...MUTE_THREADS,
    likedKeys: [POST_KEY, `${POST_KEY}#w0.1`],
    branchRows: wideBranch(),
    interactions: [interaction(POST_KEY)],
  };
  const muted: FakeOptions = {
    ...MUTE_THREADS,
    muted: { authors: ["pb_002", DRAWN], topics: ["D13"] },
  };
  const cases: Array<[string, Row, FakeOptions, Partial<CircleHandlerDeps>]> = [
    ["預設推薦（停用的爆文）", {}, BASIC, { config: HIDDEN_CONFIG }],
    ["追蹤中", { tab: "following" }, BASIC, {}],
    ["話題", { topic: "D12" }, BASIC, {}],
    ["沒有這個話題（照為你推薦）", { topic: "D99" }, BASIC, {}],
    ["7 天邊界、還沒到時間、重複的列", {}, boundary, {}],
    ["7 天邊界（追蹤中）", { tab: "following" }, boundary, {}],
    ["什麼都沒有", {}, { circlePosts: [], herPosts: [], drawn: [] }, {}],
    ["追蹤中還沒抽到她", { tab: "following" }, { ...BASIC, drawn: [] }, {}],
    ["靜音", {}, muted, REPORTS_ON],
    ["靜音（追蹤中）", { tab: "following" }, muted, REPORTS_ON],
    ["用被靜音的話題篩選", { topic: "D13" }, muted, REPORTS_ON],
    ["按讚、留言、分支與互動話題", {}, social, {
      ...LIKES_ON,
      ...REPLIES_ON,
      ...REPORTS_ON,
    }],
    ["私訊引用開著", {}, BASIC, { dmQuoteEnabled: true }],
  ];
  return cases;
}

Deno.test("新舊流程讀到的一樣（B04）：預設推薦、追蹤中、話題、7 天邊界、還沒到時間、已抽與未抽、停用的爆文、靜音、重複的列、按讚與留言——可見內容、排序、鍵與游標都一致", async () => {
  for (const [label, body, options, overrides] of feedReadCases()) {
    assertSameRead(
      await readThreeWays("practice_circle_feed", body, options, overrides),
      label,
    );
  }
});

Deno.test("新舊流程一路翻到底都一樣（B04）：每一頁的鍵、排序與游標一致，新版也不跳漏、不重複", async () => {
  const options: FakeOptions = {
    circlePosts: weekOfCirclePosts(),
    herPosts: weekOfHerPosts(),
    drawn: DRAWN_THREE,
  };
  for (const tab of ["for_you", "following"] as const) {
    let cursor: string | null = null;
    const keys: string[] = [];
    for (let page = 0; page < 30; page++) {
      const body: Row = cursor ? { tab, cursor } : { tab };
      const three = await readThreeWays("practice_circle_feed", body, options);
      assertSameRead(three, `${tab} 第 ${page + 1} 頁`);
      keys.push(...three.pure.json.items.map((i: { key: string }) => i.key));
      cursor = three.pure.json.nextCursor;
      if (!cursor) break;
    }
    assertEquals(cursor, null, `${tab} 要翻得到底`);
    assertEquals(keys, await walkFeed(tab, options), tab);
    assertEquals(keys.length, new Set(keys).size, `${tab} 不重複`);
  }
});

Deno.test("新舊流程讀到的單篇一樣（B04）：路人與她的貼文、留言、被靜音帳號的留言、你的分支與額度、超過 7 天的舊貼文、找不到與格式不對", async () => {
  const old = circleRow({
    author: "pb_001",
    date: addDaysToIsoDate(TODAY, -9),
    hour: 9,
    topic: "D12",
  });
  const social: FakeOptions = {
    ...MUTE_THREADS,
    likedKeys: [POST_KEY, `${POST_KEY}#w0.1`],
    branchRows: wideBranch(),
    muted: { authors: ["pb_003"] },
  };
  const cases: Array<[string, Row, FakeOptions, Partial<CircleHandlerDeps>]> = [
    ["有留言的路人貼文", { postKey: POST_KEY }, MUTE_THREADS, {}],
    ["還在等第一波的", { postKey: `c:pb_002:${TODAY}:0` }, BASIC, {}],
    ["她的貼文", { postKey: `g:${DRAWN}:${TODAY}:0` }, BASIC, {}],
    ["沒抽到的她", { postKey: `g:${UNDRAWN}:${TODAY}:0` }, BASIC, {}],
    ["被靜音帳號的留言、分支、按讚與額度", { postKey: POST_KEY }, social, {
      ...LIKES_ON,
      ...REPLIES_ON,
      ...REPORTS_ON,
    }],
    ["被靜音作者的正文（從連結打開）", { postKey: POST_KEY }, {
      ...MUTE_THREADS,
      muted: { authors: ["pb_001"] },
    }, REPORTS_ON],
    ["超過 7 天的舊貼文", { postKey: String(old.post_key) }, {
      circlePosts: [old],
      herPosts: [],
    }, {}],
    ["找不到", { postKey: `c:pb_099:${TODAY}:1` }, BASIC, {}],
    ["格式不對", { postKey: "nope" }, BASIC, {}],
    ["沒帶鍵", {}, BASIC, {}],
  ];
  for (const [label, body, options, overrides] of cases) {
    assertSameRead(
      await readThreeWays("practice_circle_thread", body, options, overrides),
      label,
    );
  }
});

/**
 * B05 的動態讀不到或卡住（`stall` 一直不放行，期限到了才放棄）。新舊流程比，平行讀取（載入優化 PR-9）也拿
 * 同一份跟依序讀比。
 */
function feedFailureCases(
  stall: LikesStall,
): Array<[string, Row, FakeOptions, Partial<CircleHandlerDeps>]> {
  return [
    [
      "靜音名單讀不到",
      {},
      { ...MUTE_THREADS, muteReadError: true },
      REPORTS_ON,
    ],
    ["靜音名單卡住", {}, { ...MUTE_THREADS, muteReadStall: stall }, {
      ...REPORTS_ON,
      muteReadDeadlineMs: 20,
    }],
    ["生活圈貼文讀不到", {}, { ...BASIC, circlePostsError: true }, {}],
    ["抽卡紀錄讀不到", {}, { ...BASIC, drawError: true }, {}],
    ["抽卡紀錄讀不到（追蹤中）", { tab: "following" }, {
      ...BASIC,
      drawError: true,
    }, {}],
    ["串讀不到", {}, { ...MUTE_THREADS, threadsError: true }, {}],
    ["按讚讀不到", {}, {
      ...BASIC,
      likesReadError: true,
      likedKeys: [POST_KEY],
    }, LIKES_ON],
    ["分支讀不到", {}, { ...WIDE, branchError: true }, REPLIES_ON],
    ["分支卡住", {}, { ...WIDE, branchStall: stall }, {
      ...REPLIES_ON,
      personalReadDeadlineMs: 20,
    }],
    ["互動清單卡住", {}, {
      ...WEIGHT,
      interactions: [interaction(P1)],
      interactionsStall: stall,
    }, { ...REPLIES_ON, personalReadDeadlineMs: 20 }],
    ["互動清單讀不到", {}, {
      ...WEIGHT,
      interactions: [interaction(P1)],
      interactionsError: true,
    }, REPLIES_ON],
    ["話題查詢讀不到", {}, {
      ...WEIGHT,
      interactions: [interaction(`c:pb_010:${OLD_DAY}:0`)],
      authorPostsError: true,
    }, REPLIES_ON],
  ];
}

Deno.test("新舊流程讀不到時一樣（B05）：靜音名單、生活圈貼文、抽卡紀錄讀不到回同樣的錯誤（不回殘缺的一頁、不洩漏被靜音的內容）；按讚、分支、互動話題讀不到或卡住照原本的降級規則回", async () => {
  let release!: () => void;
  const stall: LikesStall = {
    release: new Promise<void>((resolve) => {
      release = resolve;
    }),
    honorsAbort: true,
    aborted: false,
  };
  try {
    const feedCases = feedFailureCases(stall);
    for (const [label, body, options, overrides] of feedCases) {
      assertSameRead(
        await readThreeWays("practice_circle_feed", body, options, overrides),
        `動態：${label}`,
      );
    }
    const threadCases: Array<
      [string, FakeOptions, Partial<CircleHandlerDeps>]
    > = [
      ["靜音名單讀不到", { ...MUTE_THREADS, muteReadError: true }, REPORTS_ON],
      // 單篇的分支讀取沒有期限（舊流程也一樣，必要的資料），所以只測讀不到。
      ["你的分支讀不到", { ...WIDE, branchError: true }, REPLIES_ON],
      ["串讀不到", { ...MUTE_THREADS, threadsError: true }, {}],
      ["方案讀不到", { ...WIDE, subscriptionsError: true }, REPLIES_ON],
      ["找貼文讀不到", { ...BASIC, authorPostsError: true }, {}],
    ];
    for (const [label, options, overrides] of threadCases) {
      assertSameRead(
        await readThreeWays(
          "practice_circle_thread",
          { postKey: POST_KEY },
          options,
          overrides,
        ),
        `單篇：${label}`,
      );
    }
  } finally {
    release();
  }
});

/**
 * 每個開關都開著、每一種會觸發生成的情況都在（B02）：缺她的貼文與配圖、缺生活圈貼文、串還沒補、
 * 還在等 AI 回你。記下所有會花錢或寫入的呼叫。
 */
function everythingOn() {
  const model = generationModel();
  const reply = replyModel();
  const tasks: Promise<void>[] = [];
  const momentTasks: Promise<void>[] = [];
  const sideEffects: string[] = [];
  const record = (what: string) => {
    sideEffects.push(what);
    return Promise.reject(new Error(`${what}: off in test`));
  };
  const moments = momentsFill(undefined, {
    waitUntil: (task) => momentTasks.push(task),
    imageGen: {
      falApiKey: "fal-key",
      deepSeekApiKey: "test-key",
      callDeepSeek: () => record("image_deepseek"),
      uploadImage: () => record("image_upload"),
      removeImage: () => record("image_remove"),
      fetch: () => record("image_fetch"),
    },
    imageSweep: {
      removeImages: () => record("sweep_remove"),
      listImages: () => record("sweep_list"),
      listPrefixes: () => record("sweep_prefixes"),
    },
  });
  const mine = branchRow(replyIdOf(1), { created_at: "2026-12-10T15:00:00Z" });
  const options: FakeOptions = {
    circlePosts: [...MUTE_THREADS.circlePosts!, V11_ROW],
    // 她最新的一則是昨天的（動態太久沒更新，要補位），配圖還在等。
    herPosts: [{
      ...herRow(DRAWN, YESTERDAY),
      image_id: "coffee_01",
      image_status: "pending",
    }],
    // 第二位抽到的還沒有任何貼文（缺位）。
    drawn: [DRAWN, GIRL_PROFILES[2].profileId],
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    generation: true,
    momentsClaim: true,
    likedKeys: [POST_KEY],
    branchRows: [mine],
    pendingAiReplies: [{
      id: NODE,
      post_key: POST_KEY,
      attempt_count: 0,
      claimable: true,
      visible_at: "2026-12-10T16:00:00Z",
    }],
    aiReplies: {
      [NODE]: {
        post_key: POST_KEY,
        parent_ref: `u:${mine.id}`,
        author_kind: "passerby",
        author_id: "pb_001",
        depth: 0,
      },
    },
    interactions: [interaction(POST_KEY)],
  };
  const overrides = (
    supabase: CircleHandlerSupabase,
  ): Partial<CircleHandlerDeps> => ({
    ...replyGenOn(reply, tasks)(supabase),
    ...LIKES_ON,
    ...REPORTS_ON,
    dmQuoteEnabled: true,
    fastReadEnabled: true,
    feedCacheEnabled: true,
    feedPrefetchEnabled: true,
    generation: generationDeps(supabase, model),
    moments: moments.moments,
  });
  return {
    model,
    reply,
    moments,
    tasks,
    momentTasks,
    sideEffects,
    options,
    overrides,
  };
}

Deno.test("純讀取完全不生成（B02）：每個開關都開著、缺文缺圖、串還沒補、還在等 AI 回你——模型、認領、額度、記帳、配圖、清理與背景排程（含 EdgeRuntime）都是 0 次，只打讀的 RPC，讀取照常", async () => {
  const edgeTasks: Promise<void>[] = [];
  const g = globalThis as unknown as { EdgeRuntime?: unknown };
  const previous = g.EdgeRuntime;
  g.EdgeRuntime = { waitUntil: (task: Promise<void>) => edgeTasks.push(task) };
  try {
    const on = everythingOn();
    const requests: Array<[CircleTestMode, Row]> = [
      ["practice_circle_feed_read", {}],
      ["practice_circle_feed_read", { tab: "following" }],
      ["practice_circle_feed_read", { topic: "D12" }],
      ["practice_circle_feed_read", {
        cursor: encodeCircleCursor({
          postedAt: NOW.toISOString(),
          key: `c:pb_100:${TODAY}:1`,
        }),
      }],
      ["practice_circle_thread_read", { postKey: POST_KEY }],
      ["practice_circle_thread_read", { postKey: String(V11_ROW.post_key) }],
      ["practice_circle_thread_read", { postKey: `c:pb_002:${TODAY}:0` }],
      ["practice_circle_thread_read", { postKey: `g:${DRAWN}:${YESTERDAY}:0` }],
    ];
    for (const [mode, body] of requests) {
      const label = `${mode} ${JSON.stringify(body)}`;
      const res = await call(
        mode,
        { ...body, readVersion: 2 },
        on.options,
        on.overrides,
      );
      assertEquals(res.status, 200, label);
      assertEquals(res.json.readVersion, 2, label);
      assert(!("refreshAfterMs" in res.json), `${label}：純讀取不帶補查`);
      for (const c of res.calls) {
        assert(CIRCLE_READ_RPCS.has(c.fn), `${label}：不該打 ${c.fn}`);
      }
      for (const s of res.selects) {
        assert(CIRCLE_READ_TABLES.has(s.table), `${label}：不該讀 ${s.table}`);
      }
      if (mode === "practice_circle_feed_read" && !("topic" in body)) {
        assert(res.json.items.length > 0, `${label}：讀取照常`);
      }
    }
    await settle();
    assertEquals(on.model.calls, [], "全域生成");
    assertEquals(on.moments.calls, [], "她的貼文補位");
    assertEquals(on.reply.calls, [], "AI 回覆");
    assertEquals(on.sideEffects, [], "配圖與清理");
    assertEquals(
      [on.tasks, on.momentTasks, edgeTasks],
      [[], [], []],
      "背景排程",
    );

    // 對照：同一份資料與開關，舊流程（沒帶版本）真的會生成、補位、排配圖清理與懶補。
    const legacy = everythingOn();
    const feed = await call(
      "practice_circle_feed",
      {},
      legacy.options,
      legacy.overrides,
    );
    const thread = await call(
      "practice_circle_thread",
      { postKey: POST_KEY },
      legacy.options,
      legacy.overrides,
    );
    assertEquals([feed.status, thread.status], [200, 200]);
    assert(legacy.model.calls.length > 0, "對照：舊流程補了生活圈");
    assert(legacy.moments.calls.length > 0, "對照：舊流程補了她的貼文");
    assert(legacy.momentTasks.length > 0, "對照：舊流程排了配圖與清理");
    assert(legacy.tasks.length > 0, "對照：舊流程排了背景補串或懶補");
    await drain(legacy.tasks);
    await drain(legacy.momentTasks);
    assert(legacy.reply.calls.length > 0, "對照：舊流程懶補了 AI 回覆");
    assert(legacy.sideEffects.length > 0, "對照：配圖與清理的記錄器真的接得到");
    assertEquals(edgeTasks, [], "注入的排程器優先");
  } finally {
    g.EdgeRuntime = previous;
  }
});

Deno.test("handler：全域生成、配圖與新版讀取都開著時，純讀取也不排背景、不打模型、不寫入；同一個帳號的舊流程與正式開啟照樣排（B02）", async () => {
  const env = {
    MOMENT_CIRCLE_ENABLED: "true",
    MOMENT_CIRCLE_GEN_ENABLED: "true",
    MOMENT_CIRCLE_FAST_READ_ENABLED: "true",
    MOMENT_CIRCLE_FEED_CACHE: "true",
    MOMENT_CIRCLE_FEED_PREFETCH: "true",
    // 按讚、留言與回報的開關在上面那個測試開（假 handler 的 RPC 回不出使用者狀態）。
    MOMENT_IMAGE_GEN_ENABLED: "true",
    FAL_API_KEY: "fal-key",
    SUPABASE_URL: "https://example.test",
  };
  const drawEvents = [{
    profile_id: DRAWN,
    created_at: "2026-06-01T00:00:00Z",
  }];
  const writes =
    /^(reserve|commit|release|claim|increment|add|set|insert|mark|publish|record|update)_/;
  for (
    const body of [
      { mode: "practice_circle_feed_read", readVersion: 2 },
      { mode: "practice_circle_feed_read", readVersion: 2, tab: "following" },
      {
        mode: "practice_circle_thread_read",
        readVersion: 2,
        postKey: `g:${DRAWN}:2026-06-28:0`,
      },
    ]
  ) {
    const pure = makeFake({ env, drawEvents });
    const response = await pure.handler(makeRequest(body));
    const json = await response.json();
    assert(
      [200, 404].includes(response.status),
      `${JSON.stringify(body)}：${response.status}`,
    );
    if (response.status === 200) assertEquals(json.readVersion, 2);
    await settle();
    assertEquals(pure.state.backgroundTasks, [], JSON.stringify(body));
    assertEquals([pure.state.deepSeekCalls, pure.state.claudeCalls], [[], []]);
    assertEquals([pure.state.inserts, pure.state.updates, pure.state.upserts], [
      [],
      [],
      [],
    ]);
    for (const c of pure.state.rpcCalls) {
      assert(!writes.test(c.fn), `不該打 ${c.fn}`);
    }
  }
  for (
    const body of [
      { mode: "practice_circle_feed" },
      { mode: "practice_circle_feed", readVersion: 2 },
    ]
  ) {
    const fake = makeFake({ env, drawEvents });
    await (await fake.handler(makeRequest(body))).text();
    assert(
      fake.state.backgroundTasks.length > 0,
      `${JSON.stringify(body)}：照樣排`,
    );
    await drain(fake.state.backgroundTasks);
  }
});

Deno.test("正式開啟動態先回已經寫好的（B01）：她的補文、生活圈貼文與這一頁的串的模型都卡住時，回應照樣先到、內容跟生成關著時一樣；放行之後才寫進去，下一次讀得到補好的串", async () => {
  const genGate = manualGate();
  const momentGate = manualGate();
  const model = gatedGenerationModel(genGate);
  const moments = momentsFill(momentGate);
  const tasks: Promise<void>[] = [];
  const data: FakeOptions = { ...BASIC, herPosts: [herRow(DRAWN, YESTERDAY)] };
  const circle = sharedCircle(
    { ...data, generation: true, claimOnce: true, momentsClaim: true },
    (supabase) => ({
      ...FAST,
      generation: generationDeps(supabase, model),
      moments: moments.moments,
      waitUntil: (task) => tasks.push(task),
    }),
  );
  const written = await call("practice_circle_feed", {}, data);
  const res = await circle.request("practice_circle_feed", { readVersion: 2 });
  assertEquals(res.status, 200);
  assertEquals(withoutV2(res.json), written.json, "回的是已經寫好的內容");
  assert(res.json.items.length > 0);
  assert(!("refreshAfterMs" in res.json), "第一頁有內容：不帶補查");
  assertEquals(tasks.length, 1, "排了一個背景工作");
  // 背景真的開始做了、而且卡在模型那裡：這時候還沒寫進任何東西。
  await until(
    () => genGate.waiting >= 1 && momentGate.waiting >= 1,
    "背景走到她的補文與生活圈貼文的模型",
  );
  const commits = () => circle.calls.filter((c) => c.fn.startsWith("commit_"));
  assertEquals(commits(), []);
  genGate.open();
  momentGate.open();
  await drain(tasks);
  const committed = new Set(commits().map((c) => c.fn));
  for (
    const fn of [
      "commit_practice_moment_post",
      "commit_practice_circle_post",
      "commit_practice_circle_thread",
    ]
  ) {
    assert(committed.has(fn), `放行之後寫進去：${fn}`);
  }
  // 下一次純讀取：補好的串讀得到（ready）。
  const filled = new Set(
    circle.calls.filter((c) => c.fn === "commit_practice_circle_thread").map((
      c,
    ) => String(c.params.p_post_key)),
  );
  const after = await circle.request("practice_circle_feed_read", {
    readVersion: 2,
  });
  const readyNow = after.json.items.filter((i: { key: string }) =>
    filled.has(i.key)
  );
  assert(readyNow.length > 0);
  for (const item of readyNow) {
    assertEquals(item.thread.status, "ready", item.key);
  }
});

Deno.test("正式開啟單篇先回已經寫好的（B01、B07）：這一串的模型卡住時，先回正文（pending、沒有留言、帶補查的等待）；放行之後寫進去，純讀取讀得到 ready、不帶補查", async () => {
  const gate = manualGate();
  const model = gatedGenerationModel(gate);
  const tasks: Promise<void>[] = [];
  const [row] = pendingRows(1);
  const postKey = String(row.post_key);
  const circle = sharedCircle(
    {
      circlePosts: [row],
      herPosts: [],
      drawn: [],
      generation: true,
      claimOnce: true,
    },
    (supabase) => ({
      ...FAST,
      generation: generationDeps(supabase, model),
      waitUntil: (task) => tasks.push(task),
    }),
  );
  const res = await circle.request("practice_circle_thread", {
    readVersion: 2,
    postKey,
  });
  assertEquals(res.status, 200);
  assertEquals([res.json.post.key, res.json.post.body], [postKey, row.body]);
  assertEquals(res.json.post.thread.status, "pending");
  assertEquals(res.json.comments, []);
  assertEquals(res.json.refreshAfterMs, specThreadRefresh(passerbyTarget(row)));
  assertEquals(tasks.length, 1);
  await until(() => gate.waiting >= 1, "背景走到這一串的模型");
  assertEquals(
    circle.calls.filter((c) => c.fn === "commit_practice_circle_thread"),
    [],
  );
  gate.open();
  await drain(tasks);
  const after = await circle.request("practice_circle_thread_read", {
    readVersion: 2,
    postKey,
  });
  assertEquals(after.json.post.thread.status, "ready");
  assert(after.json.comments.length > 0);
  assert(!("refreshAfterMs" in after.json));
});

Deno.test("正式開啟動態在背景做的工作跟舊流程一樣（B01）：為你推薦補貼文、沒篩話題的第一頁補她的貼文、這一頁的串補兩段；追蹤中不補貼文，篩話題與翻頁不補她的貼文", async () => {
  const data: FakeOptions = {
    ...BASIC,
    circlePosts: [...BASIC.circlePosts!, ...pendingRows(6)],
    herPosts: [herRow(DRAWN, YESTERDAY)],
    generation: true,
    claimOnce: true,
    momentsClaim: true,
  };
  const workOf = (calls: Array<{ fn: string; params: Row }>) => {
    const keysOf = (fn: string) =>
      calls.filter((c) => c.fn === fn).map((c) => {
        const { p_generation_token: _token, ...params } = c.params;
        return JSON.stringify(params);
      }).sort();
    return {
      posts: keysOf("reserve_practice_circle_post"),
      moments: keysOf("reserve_practice_moment_slot"),
      threads: keysOf("reserve_practice_circle_thread"),
    };
  };
  const cursor = encodeCircleCursor({
    postedAt: NOW.toISOString(),
    key: `c:pb_100:${TODAY}:1`,
  });
  // threads：這一頁至少補幾串（為你推薦超過 4 串，要兩段；追蹤中只有她那一則）。
  const cases: Array<
    [string, Row, { posts: boolean; moments: boolean; threads: number }]
  > = [
    ["為你推薦第一頁", {}, { posts: true, moments: true, threads: 5 }],
    ["追蹤中", { tab: "following" }, {
      posts: false,
      moments: true,
      threads: 1,
    }],
    ["篩話題", { topic: "D12" }, { posts: true, moments: false, threads: 5 }],
    ["翻頁", { cursor }, { posts: true, moments: false, threads: 5 }],
  ];
  for (const [label, body, expected] of cases) {
    const runOnce = async (request: Row) => {
      const tasks: Promise<void>[] = [];
      const momentTasks: Promise<void>[] = [];
      // 她的補文這次沒寫出合格的貼文（認領與模型照常）：舊流程請求內補出的新貼文會出現在同一頁、
      // 也排進補串，新版要下一次讀取才有（下一個測試），這裡讓兩邊的這一頁一樣，比工作本身。
      const moments = momentsFill(undefined, {
        waitUntil: (task) => momentTasks.push(task),
      }, "not json");
      const res = await call(
        "practice_circle_feed",
        request,
        data,
        (supabase) => ({
          ...FAST,
          generation: generationDeps(supabase, generationModel()),
          moments: moments.moments,
          waitUntil: (task) => tasks.push(task),
        }),
      );
      await drain(tasks);
      await drain(momentTasks);
      return workOf(res.calls);
    };
    const legacy = await runOnce(body);
    const open = await runOnce({ ...body, readVersion: 2 });
    assertEquals(open, legacy, `${label}：同樣的工作`);
    assertEquals(open.posts.length > 0, expected.posts, `${label}：補貼文`);
    assertEquals(
      open.moments.length > 0,
      expected.moments,
      `${label}：補她的貼文`,
    );
    assert(
      open.threads.length >= expected.threads,
      `${label}：補了 ${open.threads.length} 串`,
    );
  }
});

Deno.test("正式開啟動態：她的補文在背景寫，要下一次讀取才看得到（舊流程請求內補出的會出現在同一個回應）；補位的量一樣", async () => {
  const data: FakeOptions = {
    circlePosts: [],
    herPosts: [herRow(DRAWN, YESTERDAY)],
    momentsClaim: true,
  };
  const herKeys = (items: Array<{ key: string }>) =>
    items.map((i) => i.key).filter((k) => k.startsWith("g:")).sort();
  const legacyMoments = momentsFill();
  const legacy = await call("practice_circle_feed", {}, data, {
    moments: legacyMoments.moments,
  });
  const tasks: Promise<void>[] = [];
  const openMoments = momentsFill();
  const open = await call("practice_circle_feed", { readVersion: 2 }, data, {
    ...FAST,
    moments: openMoments.moments,
    waitUntil: (task) => tasks.push(task),
  });
  const filled = legacy.calls.filter((c) =>
    c.fn === "commit_practice_moment_post"
  );
  assert(filled.length > 0, "舊流程請求內補了");
  assertEquals(
    herKeys(open.json.items),
    [`g:${DRAWN}:${YESTERDAY}:0`],
    "新版先回已經有的",
  );
  assertEquals(
    herKeys(legacy.json.items).length,
    1 + filled.length,
    "舊流程同一個回應就有新補的",
  );
  assertEquals(openMoments.calls.length, 0, "回應之前沒有打模型");
  await drain(tasks);
  assertEquals(
    open.calls.filter((c) => c.fn === "commit_practice_moment_post").length,
    filled.length,
    "背景補了一樣多",
  );
  assertEquals(openMoments.calls.length, legacyMoments.calls.length);
});

Deno.test("補查的等待（B07）：單篇是 3,000＋300×第一波則數＋（熱度 2 以上加 3,000）＋1,000——熱度 0 到 3、她的貼文與爆文都對得上；規格的例子 4,600、8,800、11,800；列表空的第一頁 7,000、9,000，兩個都排取大的；都在 3,000–12,000", () => {
  assertEquals(CIRCLE_TIME_BUDGET, {
    generationMinMs: 3_000,
    reviewMs: 3_000,
    perCommentMs: 300,
  });
  assertEquals([CIRCLE_REFRESH_MIN_MS, CIRCLE_REFRESH_MAX_MS], [3_000, 12_000]);
  const target = (
    postKey: string,
    kind: CircleThreadTarget["kind"],
    format: string,
    topicTag: string,
  ): CircleThreadTarget => ({
    postKey,
    kind,
    authorId: postKey.split(":")[1],
    topicTag: topicTag as CircleThreadTarget["topicTag"],
    format: format as CircleThreadTarget["format"],
    threadRules: [],
    postedAt: NOW,
    body: "x",
  });
  const targets: CircleThreadTarget[] = [];
  for (let d = 0; d < 120; d++) {
    const date = addDaysToIsoDate(TODAY, -d);
    for (const slot of [0, 1]) {
      for (const author of ["pb_001", "pb_002", "pb_003"]) {
        for (const format of ["F02", "F04", "F10"]) {
          targets.push(
            target(`c:${author}:${date}:${slot}`, "passerby", format, "D12"),
          );
        }
      }
      targets.push(
        target(
          `c:${V11.authorId}:${date}:${slot}`,
          "viral",
          "viral",
          V11.topicTag,
        ),
      );
      targets.push(target(`g:${DRAWN}:${date}:${slot}`, "her", "her", "D23"));
    }
  }
  const seen = new Set<string>();
  const examples = new Map<string, number>();
  for (const t of targets) {
    const { heat, size } = firstWaveOf(t);
    if (size === 0) continue; // 第一波 0 則一開始就是 ready，不會是 pending。
    const ms = circleThreadRefreshAfterMs(t);
    assertEquals(
      ms,
      specThreadRefresh(t),
      `${t.postKey} ${t.kind} 熱度 ${heat}、${size} 則`,
    );
    assert(Number.isInteger(ms) && ms >= 3_000 && ms <= 12_000, String(ms));
    seen.add(`${t.kind}:${heat}`);
    examples.set(`${t.kind === "viral" ? "viral" : heat}:${size}`, ms);
  }
  for (const heat of [0, 1, 2, 3]) {
    assert(seen.has(`passerby:${heat}`), `熱度 ${heat}`);
  }
  assert(seen.has("viral:3") && seen.has("her:0") && seen.has("her:1"));
  assertEquals(examples.get("0:2"), 4_600, "熱度 0、2 則");
  assertEquals(examples.get("2:6"), 8_800, "熱度 2、6 則");
  assertEquals(examples.get("viral:16"), 11_800, "爆文 16 則");

  assertEquals(circleFeedRefreshAfterMs({ posts: true, her: false }), 7_000);
  assertEquals(circleFeedRefreshAfterMs({ posts: false, her: true }), 9_000);
  assertEquals(circleFeedRefreshAfterMs({ posts: true, her: true }), 9_000);
  assertEquals(circleFeedRefreshAfterMs({ posts: false, her: false }), null);
  assertEquals(
    circleFeedRefreshAfterMs({ posts: true, her: false }),
    CIRCLE_TIME_BUDGET.generationMinMs + CIRCLE_TIME_BUDGET.reviewMs + 1_000,
  );
  assertEquals(
    circleFeedRefreshAfterMs({ posts: false, her: true }),
    MOMENT_FILL_DEADLINE_MS + 1_000,
  );
});

Deno.test("單篇的補查等待（B07）：還在等第一波、而且排進背景補串時才帶（路人、她的貼文、爆文）；已經有留言、超過 7 天、全域生成關著、排不進背景與純讀取都不帶", async () => {
  const [row] = pendingRows(1);
  const her = herRow(DRAWN);
  const old = circleRow({
    author: "pb_001",
    date: addDaysToIsoDate(TODAY, -8),
    hour: 9,
    topic: "D12",
  });
  const options: FakeOptions = {
    circlePosts: [row, V11_ROW, old, ...MUTE_THREADS.circlePosts!],
    herPosts: [her],
    threads: [threadRow(POST_KEY, 0, COMMENTS)],
    generation: true,
    claimOnce: true,
  };
  const herTarget: CircleThreadTarget = {
    postKey: `g:${DRAWN}:${TODAY}:0`,
    kind: "her",
    authorId: DRAWN,
    topicTag: "D23",
    format: "her",
    threadRules: [],
    postedAt: NOW,
    body: "x",
  };
  const viralTarget: CircleThreadTarget = {
    ...passerbyTarget(V11_ROW),
    kind: "viral",
    format: "viral",
  };
  // setup："scheduler" 有排程器、"none" 沒有排程器、"off" 全域生成關著（排程器照樣有）。
  const cases: Array<
    [
      string,
      CircleTestMode,
      string,
      "scheduler" | "none" | "off",
      number | null,
    ]
  > = [
    [
      "路人",
      "practice_circle_thread",
      String(row.post_key),
      "scheduler",
      specThreadRefresh(passerbyTarget(row)),
    ],
    [
      "她的貼文",
      "practice_circle_thread",
      String(herTarget.postKey),
      "scheduler",
      specThreadRefresh(herTarget),
    ],
    [
      "爆文",
      "practice_circle_thread",
      String(V11_ROW.post_key),
      "scheduler",
      specThreadRefresh(viralTarget),
    ],
    [
      "已經有留言（ready）",
      "practice_circle_thread",
      POST_KEY,
      "scheduler",
      null,
    ],
    [
      "超過 7 天",
      "practice_circle_thread",
      String(old.post_key),
      "scheduler",
      null,
    ],
    [
      "排不進背景",
      "practice_circle_thread",
      String(row.post_key),
      "none",
      null,
    ],
    [
      "全域生成關著",
      "practice_circle_thread",
      String(row.post_key),
      "off",
      null,
    ],
    [
      "純讀取",
      "practice_circle_thread_read",
      String(row.post_key),
      "scheduler",
      null,
    ],
  ];
  for (const [label, mode, postKey, setup, expected] of cases) {
    const tasks: Promise<void>[] = [];
    const res = await call(
      mode,
      { readVersion: 2, postKey },
      options,
      (supabase) => ({
        ...FAST,
        generation: setup === "off"
          ? null
          : generationDeps(supabase, generationModel()),
        ...(setup !== "none"
          ? { waitUntil: (task: Promise<void>) => tasks.push(task) }
          : {}),
      }),
    );
    assertEquals(res.status, 200, label);
    assertEquals(res.json.refreshAfterMs, expected ?? undefined, label);
    assertEquals("refreshAfterMs" in res.json, expected !== null, label);
    if (expected !== null) {
      assertEquals(res.json.post.thread.status, "pending", label);
      assert(expected >= 3_000 && expected <= 12_000);
    }
    await drain(tasks);
  }
  assertEquals(
    specThreadRefresh(viralTarget) >= 3_000 + 300 * 10 + 3_000 + 1_000,
    true,
    "爆文至少 10 則、要審稿",
  );
});

Deno.test("動態的補查等待（B07）：第一頁確實沒有內容、排了補文時才帶——只排生活圈貼文 7,000、只排她的補文 9,000、兩個都排 9,000；篩話題、全部被靜音、有內容、翻頁、追蹤中還沒抽到她、全域生成關著又沒抽到她、純讀取與排不進背景都不帶", async () => {
  const empty: FakeOptions = {
    circlePosts: [],
    herPosts: [],
    drawn: [],
    generation: true,
  };
  const cursor = encodeCircleCursor({
    postedAt: NOW.toISOString(),
    key: `c:pb_100:${TODAY}:1`,
  });
  const allMuted: FakeOptions = {
    circlePosts: [circleRow({ author: "pb_001", hour: 9, topic: "D12" })],
    herPosts: [],
    drawn: [],
    generation: true,
    muted: { authors: ["pb_001"] },
  };
  // setup："scheduler" 有排程器、"none" 沒有排程器、"off" 全域生成關著（排程器照樣有）。
  type Setup = "scheduler" | "none" | "off";
  const cases: Array<
    [
      string,
      CircleTestMode,
      Row,
      FakeOptions,
      Setup,
      Partial<CircleHandlerDeps>,
      number | null,
    ]
  > = [
    [
      "只排生活圈貼文",
      "practice_circle_feed",
      {},
      empty,
      "scheduler",
      {},
      7_000,
    ],
    [
      "只排她的補文（追蹤中）",
      "practice_circle_feed",
      { tab: "following" },
      { ...empty, drawn: [DRAWN] },
      "scheduler",
      {},
      9_000,
    ],
    [
      "只排她的補文（全域生成關著）",
      "practice_circle_feed",
      {},
      { ...empty, drawn: [DRAWN] },
      "off",
      {},
      9_000,
    ],
    [
      "兩個都排",
      "practice_circle_feed",
      {},
      { ...empty, drawn: [DRAWN] },
      "scheduler",
      {},
      9_000,
    ],
    [
      "篩話題",
      "practice_circle_feed",
      { topic: "D12" },
      empty,
      "scheduler",
      {},
      null,
    ],
    [
      "全部被靜音",
      "practice_circle_feed",
      {},
      allMuted,
      "scheduler",
      REPORTS_ON,
      null,
    ],
    [
      "有內容",
      "practice_circle_feed",
      {},
      { ...BASIC, generation: true },
      "scheduler",
      {},
      null,
    ],
    [
      "翻頁",
      "practice_circle_feed",
      { cursor },
      { ...empty, drawn: [DRAWN] },
      "scheduler",
      {},
      null,
    ],
    [
      "追蹤中還沒抽到她",
      "practice_circle_feed",
      { tab: "following" },
      empty,
      "scheduler",
      {},
      null,
    ],
    [
      "全域生成關著又沒抽到她",
      "practice_circle_feed",
      {},
      empty,
      "off",
      {},
      null,
    ],
    [
      "排不進背景",
      "practice_circle_feed",
      {},
      { ...empty, drawn: [DRAWN] },
      "none",
      {},
      null,
    ],
    [
      "純讀取",
      "practice_circle_feed_read",
      {},
      { ...empty, drawn: [DRAWN] },
      "scheduler",
      {},
      null,
    ],
  ];
  for (
    const [label, mode, body, options, setup, overrides, expected] of cases
  ) {
    const tasks: Promise<void>[] = [];
    const res = await call(
      mode,
      { ...body, readVersion: 2 },
      options,
      (supabase) => ({
        ...FAST,
        ...overrides,
        generation: setup === "off"
          ? null
          : generationDeps(supabase, generationModel()),
        ...(setup !== "none"
          ? { waitUntil: (task: Promise<void>) => tasks.push(task) }
          : {}),
      }),
    );
    assertEquals(res.status, 200, label);
    assertEquals(res.json.readVersion, 2, label);
    assertEquals(res.json.refreshAfterMs, expected ?? undefined, label);
    assertEquals("refreshAfterMs" in res.json, expected !== null, label);
    if (label === "全部被靜音") {
      assertEquals(
        res.json.items,
        [],
        "全部被靜音時這一頁確實是空的",
      );
    }
    if (expected !== null) assertEquals(tasks.length, 1, `${label}：真的排了`);
    await drain(tasks);
  }
});

Deno.test("正式開啟動態的背景補串分兩段（B08）：第一段（8 秒）最多 4 串、第二段（25 秒）再最多 4 串；第一段放不下的爆文長串在第二段補上", async () => {
  // 11 則還在等第一波的路人貼文，加上最新的一則爆文（V11：10–16 則、要審稿，放不進第一段的 8 秒）。
  const rows = pendingRows(11);
  const model = generationModel();
  const tasks: Promise<void>[] = [];
  const { result: res, lines } = await withLogs(async () => {
    const res = await call(
      "practice_circle_feed",
      { readVersion: 2 },
      {
        circlePosts: [V11_ROW, ...rows],
        herPosts: [],
        drawn: [],
        generation: true,
        claimOnce: true,
      },
      (supabase) => ({
        ...FAST,
        // 用正式的時間預算。
        generation: generationDeps(supabase, model, { timeBudget: undefined }),
        waitUntil: (task) => tasks.push(task),
      }),
    );
    await drain(tasks);
    return res;
  });
  assertEquals(res.status, 200);
  const keys = res.json.items.map((i: { key: string }) => i.key);
  assert(
    keys.includes(V11_ROW.post_key) && keys.length === 12,
    "12 則都在這一頁",
  );
  const [job] = eventsOf(lines, "practice_circle_background_timing");
  assertEquals(job.targets, 12);
  const first = committedOf(job.threadGen);
  const second = committedOf(job.threadGen2);
  assertEquals([first, second], [4, 4], "兩段各 4 串，合計 8 串");
  assert(
    ((job.threadGen as Record<string, number>).deadline ?? 0) >= 1,
    "第一段有放不下而跳過的長串",
  );
  const commits = res.calls.filter((c) =>
    c.fn === "commit_practice_circle_thread"
  );
  assertEquals(commits.length, 8);
  // 爆文在第一段沒有認領（放不下），第一段的 4 串都寫進去之後，第二段才認領它、寫進去。
  const reserveV11 = res.calls.findIndex((c) =>
    c.fn === "reserve_practice_circle_thread" &&
    c.params.p_post_key === V11_ROW.post_key
  );
  const lastFirstCommit = res.calls.indexOf(commits[first - 1]);
  assert(reserveV11 > lastFirstCommit, "爆文在第二段才認領");
  assert(
    commits.some((c) => c.params.p_post_key === V11_ROW.post_key),
    "爆文補上了",
  );
  // 第一段的模型逾時在 8 秒以內，第二段的超過（25 秒的死線）。
  const threadCalls = model.calls.filter((c) => c.kind === "thread");
  assertEquals(threadCalls.length, 8);
  assertEquals(threadCalls.filter((c) => c.args.timeoutMs <= 8_000).length, 4);
  assertEquals(threadCalls.filter((c) => c.args.timeoutMs > 8_000).length, 4);
});

Deno.test("正式開啟動態的背景補串（B08）：第一段就超支時不做第二段（兩段共用同一個停止狀態），不再打模型", async () => {
  const model = generationModel();
  const tasks: Promise<void>[] = [];
  const { result: res, lines } = await withLogs(async () => {
    // 追蹤中：不補貼文，第一批就是串。假 DB 的記帳每筆回 0.001，第一筆就跨過 0.0005 的預算。
    const res = await call(
      "practice_circle_feed",
      { tab: "following", readVersion: 2 },
      {
        herPosts: weekOfHerPosts(),
        drawn: DRAWN_THREE,
        generation: true,
        claimOnce: true,
      },
      (supabase) => ({
        ...FAST,
        generation: generationDeps(supabase, model, {
          config: config({ enabled: true, costBudgetUsd: 0.0005 }),
        }),
        waitUntil: (task) => tasks.push(task),
      }),
    );
    await drain(tasks);
    return res;
  });
  assertEquals(res.status, 200);
  assert(res.json.items.length > 8, "這一頁的串超過 8 串");
  const [job] = eventsOf(lines, "practice_circle_background_timing");
  assertEquals(job.fuseBlown, true);
  assert(committedOf(job.threadGen) > 0, "第一段照常補");
  assert(!("threadGen2" in job), "第二段沒做");
  assert(!("threadFill2" in (job.ms as Row)));
  const threadCalls = model.calls.filter((c) => c.kind === "thread");
  assert(
    threadCalls.length > 0 && threadCalls.length <= 4,
    String(threadCalls.length),
  );
  assert(threadCalls.every((c) => c.args.timeoutMs <= 8_000), "都是第一段的");
});

/** 這次寫進去的貼文鍵：生活圈貼文（`c:`）與她的貼文（`g:`）。 */
function committedPostKeys(
  calls: Array<{ fn: string; params: Row }>,
): string[] {
  return [
    ...calls.filter((c) => c.fn === "commit_practice_circle_post").map((c) =>
      `c:${c.params.p_author_id}:${c.params.p_post_date}:${c.params.p_slot}`
    ),
    ...calls.filter((c) => c.fn === "commit_practice_moment_post").map((c) =>
      `g:${c.params.p_profile_id}:${c.params.p_post_date}:${c.params.p_slot}`
    ),
  ];
}

/** 認領到的串的貼文鍵（每一波一筆）。 */
function reservedThreadKeys(
  calls: Array<{ fn: string; params: Row }>,
): string[] {
  return calls.filter((c) => c.fn === "reserve_practice_circle_thread").map((
    c,
  ) => String(c.params.p_post_key));
}

Deno.test("正式開啟動態（#219 第 2 項）：寫進了新貼文時先重讀這一頁，兩段的串都從重讀的這一頁挑——每則新貼文的第一波都在同一次打開補（空的第一頁也補），挑的串跟舊流程一樣", async () => {
  // 一開始什麼都沒有：抽到的她還沒有貼文，生活圈今天的貼文也還沒寫。commit 進去的之後讀得到。
  const data: FakeOptions = {
    circlePosts: [],
    herPosts: [],
    generation: true,
    claimOnce: true,
    momentsClaim: true,
    commitsVisible: true,
  };
  const runOnce = async (body: Row) => {
    const tasks: Promise<void>[] = [];
    const moments = momentsFill(undefined, {
      waitUntil: (task) => tasks.push(task),
    });
    const { result: res, lines } = await withLogs(async () => {
      const res = await call(
        "practice_circle_feed",
        body,
        data,
        (supabase) => ({
          ...FAST,
          generation: generationDeps(supabase, generationModel()),
          moments: moments.moments,
          waitUntil: (task) => tasks.push(task),
        }),
      );
      await drain(tasks);
      return res;
    });
    return {
      res,
      lines,
      posts: committedPostKeys(res.calls),
      threads: reservedThreadKeys(res.calls),
    };
  };

  const open = await runOnce({ readVersion: 2 });
  assertEquals(open.res.status, 200);
  assertEquals(open.res.json.items, [], "先回已經有的：什麼都還沒有");
  assert(open.posts.some((k) => k.startsWith("c:")), "背景補了生活圈貼文");
  assert(open.posts.some((k) => k.startsWith("g:")), "背景補了她的貼文");
  // 生活圈貼文一批最多 4 則、她的補文最多 3 則：不超過兩段合計的 8 串。
  assert(open.posts.length > 4 && open.posts.length <= 8, String(open.posts));
  const [job] = eventsOf(open.lines, "practice_circle_background_timing");
  assertEquals(job.targets, 0, "回應前那一頁是空的");
  assert("reread" in (job.ms as Row), "重讀了這一頁");
  assertEquals(job.newTargets, open.posts.length, "重讀的這一頁就是新貼文");
  assertEquals(
    [...open.threads].sort(),
    [...open.posts].sort(),
    "每則新貼文的第一波都在同一次打開補（她的貼文也是）",
  );
  assertEquals(
    [committedOf(job.threadGen), committedOf(job.threadGen2)],
    [4, open.posts.length - 4],
    "第一段先補 4 串，其餘第二段補",
  );

  // 舊流程先補貼文、再讀這一頁才挑串：挑的串一模一樣。
  const legacy = await runOnce({});
  assertEquals([...open.threads].sort(), [...legacy.threads].sort());
});

Deno.test("正式開啟動態（#219 第 2 項預審 P2-1）：寫進的貼文之後讀得到時（正式的資料庫就是這樣），第一段補新貼文的第一波，第一段放不下的爆文長串照樣在第二段補上；兩段補的串都跟舊流程一樣", async () => {
  // 同 B08 的資料：11 則還在等第一波的路人貼文，加上一則放不進第一段的爆文（V11）；生活圈貼文
  // 今天還沒寫，背景會寫進一批。
  const rows = pendingRows(11);
  const runOnce = async (body: Row) => {
    const model = generationModel();
    const tasks: Promise<void>[] = [];
    const { result: res, lines } = await withLogs(async () => {
      const res = await call(
        "practice_circle_feed",
        body,
        {
          circlePosts: [V11_ROW, ...rows],
          herPosts: [],
          drawn: [],
          generation: true,
          claimOnce: true,
          commitsVisible: true,
        },
        (supabase) => ({
          ...FAST,
          generation: generationDeps(supabase, model, {
            timeBudget: undefined,
          }),
          waitUntil: (task) => tasks.push(task),
        }),
      );
      await drain(tasks);
      return res;
    });
    return {
      res,
      lines,
      posts: committedPostKeys(res.calls),
      // 寫進去的串，照寫進去的先後：前 4 串是第一段（舊流程是請求內），後面的是第二段（背景）。
      commits: res.calls.filter((c) => c.fn === "commit_practice_circle_thread")
        .map((c) => String(c.params.p_post_key)),
    };
  };

  const open = await runOnce({ readVersion: 2 });
  assertEquals(open.res.status, 200);
  assertEquals(open.posts.length, 4, "背景寫進了一批生活圈貼文");
  const [job] = eventsOf(open.lines, "practice_circle_background_timing");
  assert("reread" in (job.ms as Row), "重讀了這一頁");
  assertEquals(job.newTargets, 4);
  assertEquals([committedOf(job.threadGen), committedOf(job.threadGen2)], [
    4,
    4,
  ]);
  assertEquals(
    [...open.commits.slice(0, 4)].sort(),
    [...open.posts].sort(),
    "第一段補的是新貼文的第一波",
  );
  assert(
    open.commits.slice(4).includes(String(V11_ROW.post_key)),
    "爆文長串在第二段補上，沒有被新貼文擠掉",
  );

  const legacy = await runOnce({});
  assertEquals(
    [...open.commits.slice(0, 4)].sort(),
    [...legacy.commits.slice(0, 4)].sort(),
    "第一段跟舊流程請求內補的一樣",
  );
  assertEquals(
    [...open.commits.slice(4)].sort(),
    [...legacy.commits.slice(4)].sort(),
    "第二段跟舊流程背景補的一樣",
  );
});

Deno.test("正式開啟動態（#219 第 2 項預審第 2 輪 P2）：重讀很慢時（生活圈貼文的查詢慢了 2 秒，還在重讀的期限內），重讀的時間不算在第一段裡——第一段照樣補新貼文的第一波，爆文長串照樣在第二段補上，兩段都跟舊流程一樣", async () => {
  // 同 B08 的資料，寫進的貼文之後讀得到。第一段的期限縮到 5 秒，重讀時生活圈貼文的查詢慢了 2 秒（重讀
  // 不讀按讚，主審第 1 輪 P1）：重讀的時間照算的話，第一段只剩不到 3.3 秒，連最短的串都放不下。
  const rows = pendingRows(11);
  const options = (): FakeOptions => ({
    circlePosts: [V11_ROW, ...rows],
    herPosts: [],
    drawn: [],
    generation: true,
    claimOnce: true,
    commitsVisible: true,
  });
  const timing: Partial<CircleHandlerDeps> = {
    ...FAST,
    requestDeadlineMs: 5_000,
  };
  const threadCommits = (calls: Array<{ fn: string; params: Row }>) =>
    calls.filter((c) => c.fn === "commit_practice_circle_thread").map((c) =>
      String(c.params.p_post_key)
    );

  // 新版：回應前那一頁照常讀；生活圈貼文的模型停在閘前時才讓那一頁的查詢變慢，只有重讀會等。
  const gate = manualGate();
  const data = options();
  const tasks: Promise<void>[] = [];
  const { result: open, lines } = await withLogs(async () => {
    const res = await call(
      "practice_circle_feed",
      { readVersion: 2 },
      data,
      (supabase) => ({
        ...timing,
        generation: generationDeps(supabase, gatedGenerationModel(gate), {
          timeBudget: undefined,
        }),
        waitUntil: (task) => tasks.push(task),
      }),
    );
    await until(() => gate.waiting > 0, "生活圈貼文的模型");
    data.circlePostsStall = {
      release: sleep(2_000),
      honorsAbort: true,
      aborted: false,
    };
    gate.open();
    await drain(tasks);
    return res;
  });
  assertEquals(open.status, 200);
  const [job] = eventsOf(lines, "practice_circle_background_timing");
  const rereadMs = Number((job.ms as Row).reread);
  assert(rereadMs >= 1_800, `重讀等了生活圈貼文的慢查詢：${rereadMs}`);
  assertEquals(
    data.circlePostsStall?.aborted,
    false,
    "還在重讀的期限內，沒有取消",
  );
  assertEquals(job.newTargets, 4, "重讀讀到了，不是退回原本那一頁");
  assertEquals([committedOf(job.threadGen), committedOf(job.threadGen2)], [
    4,
    4,
  ]);
  const posts = committedPostKeys(open.calls);
  const commits = threadCommits(open.calls);
  assertEquals(
    [...commits.slice(0, 4)].sort(),
    [...posts].sort(),
    "第一段照樣補新貼文的第一波",
  );
  assert(
    commits.slice(4).includes(String(V11_ROW.post_key)),
    "爆文長串照樣在第二段補上",
  );

  // 舊流程，同樣的期限。
  const legacyTasks: Promise<void>[] = [];
  const { result: legacy } = await withLogs(async () => {
    const res = await call(
      "practice_circle_feed",
      {},
      options(),
      (supabase) => ({
        ...timing,
        generation: generationDeps(supabase, generationModel(), {
          timeBudget: undefined,
        }),
        waitUntil: (task) => legacyTasks.push(task),
      }),
    );
    await drain(legacyTasks);
    return res;
  });
  const legacyCommits = threadCommits(legacy.calls);
  assertEquals(
    [...commits.slice(0, 4)].sort(),
    [...legacyCommits.slice(0, 4)].sort(),
  );
  assertEquals(
    [...commits.slice(4)].sort(),
    [...legacyCommits.slice(4)].sort(),
  );
});

Deno.test("正式開啟動態（#219 第 2 項主審第 1 輪 P1）：重讀時生活圈貼文、她的貼文或抽卡紀錄的查詢一直不回，過了重讀的期限就取消查詢、記一筆，兩段照原本那一頁補（4＋4，同 main）；查詢不理會取消、之後才回來時，結果沒有人用，不會再補串。重讀不讀按讚", async () => {
  // 同 B08 的資料，另外抽到過一位她（重讀也讀她的貼文）：回應前那一頁有爆文與 11 則等第一波，背景寫進
  // 4 則新貼文、開始重讀。重讀的期限縮到 300 毫秒。
  const rows = pendingRows(11);
  const threadCommits = (calls: Array<{ fn: string; params: Row }>) =>
    calls.filter((c) => c.fn === "commit_practice_circle_thread").map((c) =>
      String(c.params.p_post_key)
    );
  const open = async (
    stalls: Partial<FakeOptions> | null,
    commitsVisible: boolean,
  ) => {
    const gate = manualGate();
    const model = gatedGenerationModel(gate);
    const data: FakeOptions = {
      circlePosts: [V11_ROW, ...rows],
      herPosts: [],
      drawn: [DRAWN],
      generation: true,
      claimOnce: true,
      commitsVisible,
    };
    const tasks: Promise<void>[] = [];
    const { result, lines } = await withLogs(async () => {
      const res = await call(
        "practice_circle_feed",
        { readVersion: 2 },
        data,
        (supabase) => ({
          ...FAST,
          ...LIKES_ON,
          rereadDeadlineMs: 300,
          generation: generationDeps(supabase, model, {
            timeBudget: undefined,
          }),
          waitUntil: (task) => tasks.push(task),
        }),
      );
      // 回應前那一頁照常讀，她的補文（沒有金鑰，讀完就回）也讀完了；生活圈貼文的模型停在閘前時才讓
      // 查詢卡住，只有重讀會等。
      await until(() => gate.waiting > 0, "生活圈貼文的模型");
      if (stalls) Object.assign(data, stalls);
      gate.open();
      // 重讀的期限是 300 毫秒：背景工作沒在幾秒內結束，就是重讀沒照期限停（直接失敗，不一直等）。
      await drainWithin(tasks, 5_000, "背景工作在重讀的期限之後照樣結束");
      return res;
    });
    const [job] = eventsOf(lines, "practice_circle_background_timing");
    return { result, lines, job, model };
  };
  const segments = (job: Row) => [
    committedOf(job.threadGen),
    committedOf(job.threadGen2),
  ];

  // 對照：寫進的貼文重讀時讀不到，重讀的這一頁就是原本那一頁，兩段挑的串同 main。重讀排好這一頁就回，
  // 按讚只有回應前那一次讀。
  const main = await open(null, false);
  assert("reread" in (main.job.ms as Row));
  assertEquals(segments(main.job), [4, 4]);
  assertEquals(
    main.result.calls.filter((c) => c.fn === "list_practice_circle_likes")
      .length,
    1,
    "重讀不讀按讚",
  );
  const mainCommits = threadCommits(main.result.calls);

  // 查詢支援取消（同 supabase-js）：哪一個卡住都一樣，過了期限就取消，兩段照原本那一頁補。
  for (
    const key of ["circlePostsStall", "herPostsStall", "drawsStall"] as const
  ) {
    const stall: LikesStall = {
      release: new Promise<void>(() => {}),
      honorsAbort: true,
      aborted: false,
    };
    const stuck = await open({ [key]: stall }, true);
    assertEquals(stuck.result.status, 200, key);
    assert(stall.aborted, `${key}：過了期限，卡住的查詢被取消`);
    const rereadMs = Number((stuck.job.ms as Row).reread);
    assert(
      rereadMs >= 300 && rereadMs < 2_000,
      `${key}：重讀等到期限就不等（${rereadMs}）`,
    );
    assert(!("newTargets" in stuck.job), `${key}：退回原本那一頁`);
    assertEquals(
      eventsOf(stuck.lines, "practice_circle_reread_timeout").map((l) =>
        l.deadlineMs
      ),
      [300],
      key,
    );
    for (
      const event of [
        "practice_circle_posts_unavailable",
        "practice_circle_her_posts_unavailable",
      ]
    ) {
      assertEquals(
        eventsOf(stuck.lines, event),
        [],
        `${key}：被取消的不算讀不到`,
      );
    }
    assertEquals(committedPostKeys(stuck.result.calls).length, 4, key);
    assertEquals(segments(stuck.job), [4, 4], key);
    const commits = threadCommits(stuck.result.calls);
    assertEquals(
      [...commits.slice(0, 4)].sort(),
      [...mainCommits.slice(0, 4)].sort(),
      `${key}：第一段照原本那一頁挑（同 main）`,
    );
    assertEquals(
      [...commits.slice(4)].sort(),
      [...mainCommits.slice(4)].sort(),
      `${key}：第二段照原本那一頁挑（同 main）`,
    );
  }

  // 查詢不理會取消、之後才回來：照樣過了期限就補串。結果晚到時沒有人用，不再認領、不再叫模型。
  let release!: () => void;
  const late: LikesStall = {
    release: new Promise<void>((resolve) => (release = resolve)),
    honorsAbort: false,
    aborted: false,
  };
  const slow = await open({ circlePostsStall: late }, true);
  assert(!("newTargets" in slow.job));
  assertEquals(segments(slow.job), [4, 4]);
  const counts = () => ({
    reserved: reservedThreadKeys(slow.result.calls).length,
    commits: threadCommits(slow.result.calls).length,
    model: slow.model.calls.length,
  });
  const before = counts();
  release();
  await settle(50);
  assertEquals(counts(), before, "晚到的結果不會再觸發補串");
});

Deno.test("正式開啟動態（#219 第 2 項主審第 1 輪 P2）：她的補文慢、又沒寫出新貼文時，第一段補串可用的時間照樣跟 main 一樣（從生活圈貼文做完起算）——追蹤中 5 則等第一波，第一段照樣補滿 4 串，兩段補的串跟她的補文馬上回時（同 main）一樣；她的補文慢過第一段的期限就不等她，先照原本那一頁補，她晚寫進的貼文下一次打開再補", async () => {
  // 時間縮成十分之一：第一段的期限 800 毫秒，她的貼文的第一波要 300＋30×則數 毫秒。
  const timeBudget = { generationMinMs: 300, reviewMs: 300, perCommentMs: 30 };
  const twoDaysAgo = addDaysToIsoDate(TODAY, -2);
  const herPosts = [
    herRow(DRAWN_THREE[0], YESTERDAY),
    herRow(DRAWN_THREE[1], YESTERDAY),
    herRow(DRAWN_THREE[2], YESTERDAY),
    herRow(DRAWN_THREE[0], twoDaysAgo),
    herRow(DRAWN_THREE[1], twoDaysAgo),
  ];
  const pageKeys = herPosts.map((r) =>
    `g:${r.profile_id}:${r.post_date}:${r.slot}`
  ).sort();
  const following = async (herMs: number, text: string) => {
    const tasks: Promise<void>[] = [];
    const moments = momentsFill(undefined, {
      waitUntil: (task) => tasks.push(task),
      callDeepSeek: () => sleep(herMs).then(() => text),
    });
    const { result, lines } = await withLogs(async () => {
      const res = await call(
        "practice_circle_feed",
        { tab: "following", readVersion: 2 },
        {
          herPosts,
          drawn: DRAWN_THREE,
          generation: true,
          claimOnce: true,
          momentsClaim: true,
          commitsVisible: true,
        },
        (supabase) => ({
          ...FAST,
          requestDeadlineMs: 800,
          generation: generationDeps(supabase, generationModel(), {
            timeBudget,
          }),
          moments: moments.moments,
          waitUntil: (task) => tasks.push(task),
        }),
      );
      await drain(tasks);
      return res;
    });
    const [job] = eventsOf(lines, "practice_circle_background_timing");
    return {
      status: result.status,
      job,
      posts: committedPostKeys(result.calls),
      threads: reservedThreadKeys(result.calls),
    };
  };

  const segments = (job: Row) => [
    committedOf(job.threadGen),
    committedOf(job.threadGen2),
  ];

  // 對照（同 main）：她的補文馬上回、輸出不合格，第一段一開始就有完整的 800 毫秒。5 則的第一波都補了：
  // 第一段補滿 4 串，第二段補剩下的（含已經到期的下一波）。
  const fast = await following(0, "not json");
  assertEquals(fast.status, 200);
  assertEquals(fast.posts, []);
  assertEquals(committedOf(fast.job.threadGen), 4);
  assert(committedOf(fast.job.threadGen2) >= 1);
  for (const key of pageKeys) {
    assert(fast.threads.includes(key), `第一波補了：${key}`);
  }

  // 她的補文花 500 毫秒、輸出不合格：沒有新貼文、不重讀。第一段等了她，補串可用的時間照樣有 800 毫秒：
  // 第一段照樣補滿 4 串，兩段補的串跟對照一樣（不延的話第一段只剩 300 毫秒，一串都放不下）。
  const slow = await following(500, "not json");
  assertEquals(slow.status, 200);
  assertEquals(slow.posts, [], "沒有寫進新貼文");
  assert(Number((slow.job.ms as Row).herFill) >= 500, "她的補文確實慢");
  assert(!("reread" in (slow.job.ms as Row)), "沒有新貼文，不重讀");
  assertEquals(segments(slow.job), segments(fast.job));
  assertEquals([...slow.threads].sort(), [...fast.threads].sort());

  // 她的補文花 1,200 毫秒（慢過第一段的期限），最後寫進了新貼文：第一段不等她，照原本那一頁補；她晚寫進
  // 的貼文不重讀，第一波下一次打開再補（同 main）。兩段補的串跟對照一樣。
  const late = await following(
    1_200,
    JSON.stringify({ text: MOMENT_BODY, imageId: null }),
  );
  assertEquals(late.status, 200);
  assert(
    late.posts.length > 0 && late.posts.every((k) => k.startsWith("g:")),
    `她的補文最後寫進了新貼文：${late.posts}`,
  );
  assert(!("reread" in (late.job.ms as Row)), "過了第一段的期限才寫進的不重讀");
  assert(
    Number((late.job.herGen as Row | undefined)?.generated) > 0,
    "第二段照 main 等她的補文做完，這一行記得到她寫了幾則",
  );
  assertEquals(segments(late.job), segments(fast.job));
  assertEquals([...late.threads].sort(), [...fast.threads].sort());
  for (const key of late.posts) {
    assert(!late.threads.includes(key), `她晚寫進的貼文下一次打開再補：${key}`);
  }
});

Deno.test("正式開啟動態（#219 第 2 項）：沒有寫進新貼文、翻頁時不重讀；重讀讀不到時，兩段照原本那一頁補", async () => {
  const jobOf = (lines: string[]) =>
    eventsOf(lines, "practice_circle_background_timing")[0];

  // 追蹤中、她的補文沒寫出合格的貼文：沒有新貼文，不重讀。
  {
    const tasks: Promise<void>[] = [];
    const moments = momentsFill(undefined, {
      waitUntil: (task) => tasks.push(task),
    }, "not json");
    const { result: res, lines } = await withLogs(async () => {
      const res = await call(
        "practice_circle_feed",
        { tab: "following", readVersion: 2 },
        {
          herPosts: [herRow(DRAWN, YESTERDAY)],
          generation: true,
          claimOnce: true,
          momentsClaim: true,
          commitsVisible: true,
        },
        (supabase) => ({
          ...FAST,
          generation: generationDeps(supabase, generationModel()),
          moments: moments.moments,
          waitUntil: (task) => tasks.push(task),
        }),
      );
      await drain(tasks);
      return res;
    });
    assertEquals(committedPostKeys(res.calls), [], "沒有新貼文");
    const job = jobOf(lines);
    assertEquals((job.herGen as Row).generated, 0);
    assert(!("reread" in (job.ms as Row)), "沒有新貼文：不重讀");
    assert(!("newTargets" in job));
  }

  // 翻頁：生活圈貼文照樣補（同舊流程），但新貼文在第一頁，不重讀。
  {
    const tasks: Promise<void>[] = [];
    const cursor = encodeCircleCursor({
      postedAt: NOW.toISOString(),
      key: `c:pb_100:${TODAY}:1`,
    });
    const { result: res, lines } = await withLogs(async () => {
      const res = await call(
        "practice_circle_feed",
        { cursor, readVersion: 2 },
        {
          ...BASIC,
          circlePosts: [...BASIC.circlePosts!, ...pendingRows(6)],
          generation: true,
          claimOnce: true,
          commitsVisible: true,
        },
        (supabase) => ({
          ...FAST,
          generation: generationDeps(supabase, generationModel()),
          waitUntil: (task) => tasks.push(task),
        }),
      );
      await drain(tasks);
      return res;
    });
    assert(
      committedPostKeys(res.calls).some((k) => k.startsWith("c:")),
      "翻頁照樣補生活圈貼文",
    );
    const job = jobOf(lines);
    assert(!("reread" in (job.ms as Row)), "翻頁：不重讀");
    assert(!("newTargets" in job));
  }

  // 重讀讀不到（生活圈貼文讀不到，重讀回 500）：兩段照原本那一頁補，不補新貼文。
  {
    const tasks: Promise<void>[] = [];
    const gate = manualGate();
    const data: FakeOptions = {
      ...BASIC,
      circlePosts: [...BASIC.circlePosts!, ...pendingRows(6)],
      generation: true,
      claimOnce: true,
      commitsVisible: true,
    };
    const { result: res, lines } = await withLogs(async () => {
      const res = await call(
        "practice_circle_feed",
        { readVersion: 2 },
        data,
        (supabase) => ({
          ...FAST,
          generation: generationDeps(supabase, gatedGenerationModel(gate)),
          waitUntil: (task) => tasks.push(task),
        }),
      );
      // 回應前那一頁已經讀完、生活圈貼文的模型停在閘前：之後的讀取讀不到生活圈貼文。
      await until(() => gate.waiting > 0, "第一段的模型");
      data.circlePostsError = true;
      gate.open();
      await drain(tasks);
      return res;
    });
    assertEquals(res.status, 200);
    const page: string[] = res.json.items.map((i: { key: string }) => i.key);
    const posts = committedPostKeys(res.calls);
    assert(posts.length > 0, "第一段寫進了新貼文");
    const job = jobOf(lines);
    assert("reread" in (job.ms as Row), "試著重讀了");
    assert(!("newTargets" in job), "重讀讀不到：沒有新的串");
    assert("threadGen2" in job, "第二段照做");
    const threads = reservedThreadKeys(res.calls);
    assert(threads.length > 0);
    for (const key of threads) {
      assert(!posts.includes(key), `不補新貼文的串：${key}`);
    }
    assert(
      threads.every((key) =>
        page.includes(key) ||
        data.circlePosts!.some((row) => row.post_key === key)
      ),
      "補的都是原本那一頁的串",
    );
  }
});

Deno.test("正式開啟動態（#219 第 2 項預審 P3-1）：只有她的補文寫進了新貼文時也重讀（追蹤中，不補生活圈貼文），她的新貼文的第一波在同一次打開補，挑的串跟舊流程一樣；已經超支時不重讀", async () => {
  // 追蹤中：她昨天有一則，今天的還沒寫；她的補文寫進去的之後讀得到。
  const following = async (body: Row) => {
    const tasks: Promise<void>[] = [];
    const moments = momentsFill(undefined, {
      waitUntil: (task) => tasks.push(task),
    });
    const { result: res, lines } = await withLogs(async () => {
      const res = await call(
        "practice_circle_feed",
        body,
        {
          herPosts: [herRow(DRAWN, YESTERDAY)],
          generation: true,
          claimOnce: true,
          momentsClaim: true,
          commitsVisible: true,
        },
        (supabase) => ({
          ...FAST,
          generation: generationDeps(supabase, generationModel()),
          moments: moments.moments,
          waitUntil: (task) => tasks.push(task),
        }),
      );
      await drain(tasks);
      return res;
    });
    return {
      res,
      lines,
      posts: committedPostKeys(res.calls),
      threads: reservedThreadKeys(res.calls),
    };
  };
  const open = await following({ tab: "following", readVersion: 2 });
  assertEquals(open.res.status, 200);
  assert(
    open.posts.length > 0 && open.posts.every((k) => k.startsWith("g:")),
    `只寫進了她的貼文：${open.posts}`,
  );
  const [job] = eventsOf(open.lines, "practice_circle_background_timing");
  assert(!("postGen" in job), "追蹤中不補生活圈貼文");
  assert("reread" in (job.ms as Row), "她的補文寫進了新貼文：重讀");
  assertEquals(job.newTargets, open.posts.length);
  for (const key of open.posts) {
    assert(open.threads.includes(key), `她的新貼文的第一波補了：${key}`);
  }
  const legacy = await following({ tab: "following" });
  assertEquals([...open.threads].sort(), [...legacy.threads].sort());

  // 今天的生活圈預算已經用完：她的補文照樣寫（不歸生活圈的預算管），但不重讀、不補串、不打模型。
  {
    const fake = fakeSupabase({
      ...BASIC,
      herPosts: [herRow(DRAWN, YESTERDAY)],
      generation: true,
      claimOnce: true,
      momentsClaim: true,
      commitsVisible: true,
    });
    withLedger(fake, 1);
    const model = generationModel();
    const tasks: Promise<void>[] = [];
    const moments = momentsFill(undefined, {
      waitUntil: (task) => tasks.push(task),
    });
    const { result, lines } = await withLogs(async () => {
      const result = await handlePracticeCircle({
        mode: "practice_circle_feed",
        body: { readVersion: 2 },
        userId: USER,
        now: NOW,
        deps: deps(fake.client, {
          ...FAST,
          generation: generationDeps(fake.client, model, {
            config: config({ enabled: true, costBudgetUsd: 1 }),
          }),
          moments: moments.moments,
          waitUntil: (task) => tasks.push(task),
        }),
      });
      await drain(tasks);
      return result;
    });
    assertEquals(result.status, 200);
    const posts = committedPostKeys(fake.calls);
    assert(
      posts.length > 0 && posts.every((k) => k.startsWith("g:")),
      `只寫進了她的貼文：${posts}`,
    );
    const [job] = eventsOf(lines, "practice_circle_background_timing");
    assertEquals(job.fuseBlown, true);
    assert(!("reread" in (job.ms as Row)), "已經超支：不重讀");
    assert(!("newTargets" in job));
    assertEquals(reservedThreadKeys(fake.calls), []);
    assertEquals(model.calls.length, 0, "生活圈的模型一次都沒打");
  }
});

Deno.test("正式開啟單篇（B08）：只補這一篇自己那一串（25 秒），不補貼文、不補別的串", async () => {
  const rows = pendingRows(5);
  const model = generationModel();
  const tasks: Promise<void>[] = [];
  const res = await call(
    "practice_circle_thread",
    { readVersion: 2, postKey: String(rows[2].post_key) },
    {
      circlePosts: rows,
      herPosts: [],
      drawn: [],
      generation: true,
      claimOnce: true,
    },
    (supabase) => ({
      ...FAST,
      generation: generationDeps(supabase, model),
      waitUntil: (task) => tasks.push(task),
    }),
  );
  assertEquals(res.status, 200);
  await drain(tasks);
  assertEquals(
    [
      ...new Set(
        res.calls.filter((c) => c.fn.startsWith("reserve_")).map((c) =>
          `${c.fn} ${c.params.p_post_key}`
        ),
      ),
    ],
    [`reserve_practice_circle_thread ${rows[2].post_key}`],
  );
  const threadCalls = model.calls.filter((c) => c.kind === "thread");
  assertEquals(threadCalls.length, 1);
  assert(threadCalls[0].args.timeoutMs > 8_000, "直接給 25 秒");
});

Deno.test("排不進背景就不做、記一筆（B03）：沒有排程器、排程器丟例外時，照樣先回內容（不帶補查），工作完全沒有開始（不認領、不打模型），也不退回請求內同步補", async () => {
  const g = globalThis as unknown as { EdgeRuntime?: unknown };
  const previous = g.EdgeRuntime;
  g.EdgeRuntime = undefined;
  try {
    const [row] = pendingRows(1);
    const options: FakeOptions = {
      circlePosts: [row],
      herPosts: [herRow(DRAWN, YESTERDAY)],
      generation: true,
    };
    const schedulers: Array<[string, Partial<CircleHandlerDeps>, string]> = [
      ["沒有排程器", {}, "practice_circle_background_unavailable"],
      ["排程器丟例外", {
        waitUntil: () => {
          throw new Error("scheduler down");
        },
      }, "practice_circle_background_schedule_failed"],
    ];
    for (const [label, scheduler, event] of schedulers) {
      for (
        const [mode, body] of [
          ["practice_circle_feed", {}],
          ["practice_circle_feed", { tab: "following" }],
          ["practice_circle_thread", { postKey: String(row.post_key) }],
        ] as Array<["practice_circle_feed" | "practice_circle_thread", Row]>
      ) {
        const model = generationModel();
        const moments = momentsFill();
        const { result: res, lines } = await withLogs(async () => {
          const res = await call(
            mode,
            { ...body, readVersion: 2 },
            options,
            (supabase) => ({
              ...FAST,
              ...scheduler,
              generation: generationDeps(supabase, model),
              moments: moments.moments,
            }),
          );
          await settle();
          return res;
        });
        const where = `${label} ${mode} ${JSON.stringify(body)}`;
        assertEquals(res.status, 200, where);
        assert(!("refreshAfterMs" in res.json), where);
        assert(eventsOf(lines, event).length === 1, `${where}：記 ${event}`);
        assertEquals(
          [model.calls, moments.calls],
          [[], []],
          `${where}：沒有開始`,
        );
        assert(!res.calls.some((c) => c.fn.startsWith("reserve_")), where);
        const [timing] = eventsOf(lines, "practice_circle_timing");
        assertEquals(timing.background, false, where);
      }
    }
  } finally {
    g.EdgeRuntime = previous;
  }
});

Deno.test("背景工作出錯不影響已經送出的回應（B03）：生成丟例外時每一步各記一筆，其他步照做，工作照樣結束；沒有注入排程器時用 EdgeRuntime.waitUntil", async () => {
  const tasks: Promise<void>[] = [];
  const g = globalThis as unknown as { EdgeRuntime?: unknown };
  const previous = g.EdgeRuntime;
  g.EdgeRuntime = { waitUntil: (task: Promise<void>) => tasks.push(task) };
  try {
    const moments = momentsFill();
    const data: FakeOptions = {
      ...BASIC,
      herPosts: [herRow(DRAWN, YESTERDAY)],
      generation: true,
      momentsClaim: true,
    };
    const written = await call("practice_circle_feed", {}, data);
    const { result: res, lines } = await withLogs(async () => {
      const res = await call(
        "practice_circle_feed",
        { readVersion: 2 },
        data,
        (supabase) => ({
          ...FAST,
          generation: generationDeps(supabase, generationModel(), {
            now: () => {
              throw new Error("clock down");
            },
          }),
          moments: moments.moments,
        }),
      );
      assertEquals(tasks.length, 1, "排進 EdgeRuntime");
      await drain(tasks);
      return res;
    });
    assertEquals(res.status, 200);
    assertEquals(withoutV2(res.json), written.json);
    const failed = eventsOf(lines, "practice_circle_background_step_failed")
      .map((l) => l.step);
    assertEquals(failed, ["postFill", "threadFill", "threadFill2"]);
    assert(moments.calls.length > 0, "她的補文照做");
    const [job] = eventsOf(lines, "practice_circle_background_timing");
    assertEquals(job.readVersion, 2);
    assert("herGen" in job && !("postGen" in job) && !("threadGen" in job));
    assertEquals(eventsOf(lines, "practice_circle_background_job_failed"), []);
  } finally {
    g.EdgeRuntime = previous;
  }
});

Deno.test("同一串同時從列表、單篇、另一台裝置與舊 App 打開（B03）：每一波只有一個認領得到、只生成一次；認領不到的不打模型", async () => {
  const rows = pendingRows(3);
  const model = generationModel();
  const tasks: Promise<void>[] = [];
  // 每個請求讀到的都是「還沒有人補」（同時打開），只有認領本身是原子的。
  const circle = sharedCircle(
    {
      circlePosts: rows,
      herPosts: [],
      drawn: [],
      generation: true,
      claimOnce: true,
      staleThreadReads: true,
    },
    (supabase) => ({
      ...FAST,
      generation: generationDeps(supabase, model),
      waitUntil: (task) => tasks.push(task),
    }),
  );
  const postKey = String(rows[0].post_key);
  const responses = await Promise.all([
    circle.request("practice_circle_feed", { readVersion: 2 }),
    circle.request("practice_circle_thread", { readVersion: 2, postKey }),
    circle.request("practice_circle_thread", { readVersion: 2, postKey }),
    circle.request("practice_circle_thread", { postKey }),
  ]);
  for (const res of responses) assertEquals(res.status, 200);
  await drain(tasks);
  const commits = circle.calls.filter((c) =>
    c.fn === "commit_practice_circle_thread"
  );
  const perWave = new Map<string, number>();
  for (const c of commits) {
    const key = `${c.params.p_post_key}#${c.params.p_wave}`;
    perWave.set(key, (perWave.get(key) ?? 0) + 1);
  }
  assert(perWave.has(`${postKey}#0`));
  for (const [key, n] of perWave) assertEquals(n, 1, key);
  const reserves = circle.calls.filter((c) =>
    c.fn === "reserve_practice_circle_thread" && c.params.p_post_key === postKey
  );
  assert(reserves.length >= 4, `每個請求都試著認領（${reserves.length} 次）`);
  assertEquals(
    model.calls.filter((c) => c.kind === "thread").length,
    commits.length,
    "只有認領得到的生成",
  );
});

Deno.test("認領失敗（B03）：背景補串認領報錯時不打模型、記一筆；已經送出的回應不受影響", async () => {
  const [row] = pendingRows(1);
  const fake = fakeSupabase({
    circlePosts: [row],
    herPosts: [],
    drawn: [],
    generation: true,
  });
  const rpc = fake.client.rpc.bind(fake.client);
  (fake.client as unknown as { rpc: unknown }).rpc = (
    name: string,
    params: Row,
  ) =>
    name === "reserve_practice_circle_thread"
      ? Promise.resolve({ data: null, error: { message: "boom" } })
      : rpc(name, params);
  const model = generationModel();
  const tasks: Promise<void>[] = [];
  const { result: res, lines } = await withLogs(async () => {
    const res = await handlePracticeCircle({
      mode: "practice_circle_thread",
      body: { readVersion: 2, postKey: String(row.post_key) },
      userId: USER,
      now: NOW,
      deps: deps(fake.client, {
        ...FAST,
        generation: generationDeps(fake.client, model),
        waitUntil: (task) => tasks.push(task),
      }),
    });
    await drain(tasks);
    return res;
  });
  assertEquals(res.status, 200);
  assertEquals(
    (res.body as { post: { thread: { status: string } } }).post.thread.status,
    "pending",
  );
  assertEquals(model.calls, []);
  assertEquals(
    eventsOf(lines, "practice_circle_thread_reserve_error").length,
    1,
  );
});

Deno.test("新版計時 log：正式開啟動態一個請求一行（帶 readVersion 與有沒有排背景，沒有請求內生成的段與結果）；背景工作做完另記一行（同一個請求碼、各段毫秒、她的補文的狀態與筆數、生成結果）；都不記帳號、貼文鍵與網址", async () => {
  const tasks: Promise<void>[] = [];
  const moments = momentsFill();
  const data: FakeOptions = {
    ...BASIC,
    herPosts: [herRow(DRAWN, YESTERDAY)],
    generation: true,
    claimOnce: true,
    momentsClaim: true,
  };
  const { result: res, lines } = await withLogs(async () => {
    const res = await call(
      "practice_circle_feed",
      { readVersion: 2 },
      data,
      (supabase) => ({
        ...FAST,
        generation: generationDeps(supabase, generationModel()),
        moments: moments.moments,
        waitUntil: (task) => tasks.push(task),
      }),
    );
    // 背景那一行在回應之後才印：等它做完再一起看。
    await drain(tasks);
    return res;
  });
  assertEquals(res.status, 200);
  const keys: string[] = res.json.items.map((i: { key: string }) => i.key);
  assert(keys.length > 0);
  const forbidden = [...keys, DRAWN, MOMENT_BODY];
  const [timing, ...more] = eventsOf(lines, "practice_circle_timing");
  assertEquals(more, [], "一個請求一行");
  assertTimingShape(timing, V2_TIMING_KEYS, forbidden, "新版動態");
  assertEquals(
    [timing.mode, timing.status, timing.readVersion, timing.background],
    ["feed", 200, 2, true],
  );
  assertEquals([timing.tab, timing.page, timing.topic], [
    "for_you",
    "first",
    false,
  ]);
  assertEquals(timing.items, keys.length);
  for (const key of ["postGen", "threadGen", "fuseBlown", "refreshAfterMs"]) {
    assert(!(key in timing), `請求內沒有 ${key}`);
  }
  assertEquals(Object.keys(timing.ms as Row).sort(), [
    "assemble",
    "candidates",
    "herPosts",
    "likes",
    "personal",
    "phase1",
    "threads",
    "userState",
  ]);

  const [job, ...moreJobs] = eventsOf(
    lines,
    "practice_circle_background_timing",
  );
  assertEquals(moreJobs, [], "背景工作一行");
  assertTimingShape(job, JOB_TIMING_KEYS, forbidden, "背景工作");
  assertEquals(
    [job.rid, job.mode, job.readVersion, job.fuseBlown],
    [timing.rid, "feed", 2, false],
  );
  // 同舊流程：交給補串的是這一頁排好的貼文（組不出卡片的也在裡面），至少跟顯示的一樣多。
  assert((job.targets as number) >= keys.length, "交給背景的是這一頁的串");
  // 第一段寫進了新貼文：重讀這一頁（#219 第 2 項）。這個假資料庫讀不到剛寫進去的貼文，重讀的這一頁
  // 跟原本一樣，沒有多出來的串（新貼文進第二段的情況在後面的測試）。
  assertEquals(Object.keys(job.ms as Row).sort(), [
    "herFill",
    "postFill",
    "reread",
    "threadFill",
    "threadFill2",
  ]);
  assertEquals(job.newTargets, 0, "重讀的這一頁沒有新的串");
  assert((job.totalMs as number) >= (job.ms as Record<string, number>).herFill);
  const herGen = job.herGen as Row;
  assertEquals(Object.keys(herGen).sort(), ["generated", "pending", "status"]);
  assertEquals(herGen.status, 200);
  assert(
    isWholeMs(herGen.generated) && isWholeMs(herGen.pending),
    "筆數是非負整數",
  );
  assert(
    moments.calls.length > 0 && (herGen.generated as number) > 0,
    "她的補文寫進去了",
  );
  assert(committedOf(job.postGen) > 0, "補了貼文");
  assert(committedOf(job.threadGen) > 0, "補了串");
  assert("threadGen2" in job, "沒有超支：第二段照做");
});

Deno.test("新版計時 log：正式開啟單篇一行（帶 readVersion、排了背景、補查的等待跟回應一樣）；背景補串做完另記一行（targets 1、只有 threadFill 一段）", async () => {
  const tasks: Promise<void>[] = [];
  const [row] = pendingRows(1);
  const postKey = String(row.post_key);
  const { result: res, lines } = await withLogs(async () => {
    const res = await call(
      "practice_circle_thread",
      { readVersion: 2, postKey },
      {
        circlePosts: [row],
        herPosts: [],
        drawn: [],
        generation: true,
        claimOnce: true,
      },
      (supabase) => ({
        ...FAST,
        generation: generationDeps(supabase, generationModel()),
        waitUntil: (task) => tasks.push(task),
      }),
    );
    await drain(tasks);
    return res;
  });
  assertEquals(res.status, 200);
  const forbidden = [postKey, String(row.author_id)];
  const [timing, ...more] = eventsOf(lines, "practice_circle_timing");
  assertEquals(more, []);
  assertTimingShape(timing, V2_TIMING_KEYS, forbidden, "新版單篇");
  assertEquals(
    [timing.mode, timing.status, timing.readVersion, timing.background],
    ["thread", 200, 2, true],
  );
  assert(
    Number.isInteger(res.json.refreshAfterMs),
    "還在等第一波：帶補查的等待",
  );
  assertEquals(timing.refreshAfterMs, res.json.refreshAfterMs);
  assertEquals(timing.comments, 0);
  for (const key of ["threadGen", "fuseBlown"]) {
    assert(!(key in timing), `請求內沒有 ${key}`);
  }
  assertEquals(Object.keys(timing.ms as Row).sort(), [
    "findPost",
    "likes",
    "reads",
    "threads",
    "userState",
  ]);

  const [job, ...moreJobs] = eventsOf(
    lines,
    "practice_circle_background_timing",
  );
  assertEquals(moreJobs, []);
  assertTimingShape(job, JOB_TIMING_KEYS, forbidden, "單篇的背景工作");
  assertEquals(
    [job.rid, job.mode, job.readVersion, job.targets, job.fuseBlown],
    [timing.rid, "thread", 2, 1, false],
  );
  assertEquals(Object.keys(job.ms as Row), ["threadFill"]);
  assertEquals(job.threadGen, { committed: 1 });
  for (const key of ["herGen", "postGen", "threadGen2"]) {
    assert(!(key in job), `單篇沒有 ${key}`);
  }
});

Deno.test("新版計時 log：兩個純讀取的 mode 記成 feed_read、thread_read（帶 readVersion，沒有補查的等待），不排背景、沒有背景那一行；版本不對的也記一行（400、不帶 readVersion）", async () => {
  const tasks: Promise<void>[] = [];
  const [row] = pendingRows(1);
  const postKey = String(row.post_key);
  const data: FakeOptions = {
    ...BASIC,
    circlePosts: [...BASIC.circlePosts!, row],
    generation: true,
  };
  const overrides = (
    supabase: CircleHandlerSupabase,
  ): Partial<CircleHandlerDeps> => ({
    ...FAST,
    generation: generationDeps(supabase, generationModel()),
    waitUntil: (task) => tasks.push(task),
  });
  const cases: Array<[CircleTestMode, Row, Row]> = [
    ["practice_circle_feed_read", { readVersion: 2 }, {
      mode: "feed_read",
      status: 200,
      readVersion: 2,
    }],
    ["practice_circle_thread_read", { readVersion: 2, postKey }, {
      mode: "thread_read",
      status: 200,
      readVersion: 2,
    }],
    ["practice_circle_feed_read", {}, { mode: "feed_read", status: 400 }],
    ["practice_circle_thread_read", { readVersion: "2", postKey }, {
      mode: "thread_read",
      status: 400,
    }],
  ];
  for (const [mode, body, expected] of cases) {
    const where = `${mode} ${JSON.stringify(body)}`;
    const { result: res, lines } = await withLogs(async () => {
      const res = await call(mode, body, data, overrides);
      await settle();
      return res;
    });
    assertEquals(res.status, expected.status, where);
    const [timing, ...more] = eventsOf(lines, "practice_circle_timing");
    assertEquals(more, [], where);
    assertTimingShape(timing, V2_TIMING_KEYS, [postKey], where);
    assertEquals(
      {
        mode: timing.mode,
        status: timing.status,
        readVersion: timing.readVersion,
      },
      { readVersion: undefined, ...expected },
      where,
    );
    assert(!("refreshAfterMs" in timing), `${where}：沒有補查的等待`);
    assert(timing.background !== true, `${where}：沒有排背景`);
    for (const key of ["postGen", "threadGen", "fuseBlown", "replyFill"]) {
      assert(!(key in timing), `${where}：沒有 ${key}`);
    }
    assertEquals(
      eventsOf(lines, "practice_circle_background_timing"),
      [],
      where,
    );
  }
  assertEquals(tasks, [], "純讀取什麼都沒排");
});

// ── #214 主審第 1 輪 P1：正式開啟單篇時，AI 回覆的懶補排在這一篇的補串之後 ─────────────

/**
 * 共用的每日帳本（記憶體）：讀台北日那一列回目前的累計，`add_practice_circle_cost` 加上去、回加完的累計。
 * 全域生成與 AI 回覆的生成讀寫的是同一份（同正式環境的 `practice_circle_daily_cost`）。
 */
function withLedger(fake: ReturnType<typeof fakeSupabase>, spentUsd: number) {
  const ledger = { spent: spentUsd };
  const client = fake.client as unknown as {
    from: (table: string) => unknown;
    rpc: (name: string, params: Row) => Promise<unknown>;
  };
  const from = client.from.bind(client);
  const rpc = client.rpc.bind(client);
  client.from = (table: string) =>
    table === CIRCLE_COST_TABLE
      ? {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({
                data: { spent_usd: ledger.spent },
                error: null,
              }),
          }),
        }),
      }
      : from(table);
  client.rpc = (name: string, params: Row) => {
    if (name !== CIRCLE_COST_RPC) return rpc(name, params);
    fake.calls.push({ fn: name, params });
    ledger.spent += Number(params.p_usd);
    return Promise.resolve({ data: ledger.spent, error: null });
  };
  return ledger;
}

/**
 * 還在等第一波、熱度 0–1（補串只叫一次模型、不審稿）的路人貼文，加上你在這篇的一則回覆與一則還在等的
 * AI 回覆（懶補會叫一次模型）。
 */
function replyFillThread(): {
  row: Row;
  postKey: string;
  options: FakeOptions;
} {
  const row = pendingRows(20).find((r) =>
    firstWaveOf(passerbyTarget(r)).heat < 2
  );
  assert(row, "找得到熱度 0–1 的貼文");
  const postKey = String(row.post_key);
  const mine = branchRow(replyIdOf(1), {
    post_key: postKey,
    parent_ref: postKey,
  });
  return {
    row,
    postKey,
    options: {
      circlePosts: [row],
      herPosts: [],
      drawn: [],
      generation: true,
      branchRows: [mine],
      pendingAiReplies: [{
        id: NODE,
        post_key: postKey,
        attempt_count: 0,
        claimable: true,
        visible_at: "2026-12-10T16:00:00Z",
      }],
      aiReplies: {
        [NODE]: {
          post_key: postKey,
          parent_ref: `u:${mine.id}`,
          author_kind: "passerby",
          author_id: "pb_001",
          depth: 0,
        },
      },
    },
  };
}

/** 單篇：全域生成、留言與 AI 回覆的生成都開，兩種生成用同一份預算（null＝保險絲關）。 */
async function openWithReplyFill(opts: {
  body: Row;
  options: FakeOptions;
  budgetUsd: number | null;
  spentUsd?: number;
  overrides?: Partial<CircleHandlerDeps>;
  /** 全域生成的依賴另外要換的（例如讓補串丟例外）。 */
  generation?: Partial<CircleGenerationDeps>;
  scheduler?: boolean;
}) {
  const fake = fakeSupabase(opts.options);
  const ledger = withLedger(fake, opts.spentUsd ?? 0);
  const threadModel = generationModel();
  const reply = replyModel();
  const tasks: Promise<void>[] = [];
  const { result, lines } = await withLogs(async () => {
    const result = await handlePracticeCircle({
      mode: "practice_circle_thread",
      body: opts.body,
      userId: USER,
      now: NOW,
      deps: deps(fake.client, {
        ...REPLIES_ON,
        generation: generationDeps(fake.client, threadModel, {
          config: config({ enabled: true, costBudgetUsd: opts.budgetUsd }),
          ...opts.generation,
        }),
        replyGeneration: {
          supabase: fake.client,
          callDeepSeek: reply.call,
          apiKey: "test-key",
          costBudgetUsd: opts.budgetUsd,
          countUserUsage: true,
          replyStyleEnabled: false,
          randomToken: () => "token-1",
          now: () => NOW.getTime(),
        },
        ...(opts.scheduler === false
          ? {}
          : { waitUntil: (task: Promise<void>) => tasks.push(task) }),
        ...opts.overrides,
      }),
    });
    await drain(tasks);
    return result;
  });
  return {
    status: result.status,
    calls: fake.calls,
    ledger,
    tasks,
    lines,
    threadCalls: threadModel.calls.length,
    replyCalls: reply.calls.length,
  };
}

Deno.test("正式開啟單篇（#214 主審第 1 輪 P1）：共用的每日帳本只剩一次呼叫的預算時，跟舊流程一樣只叫一次模型——AI 回覆的懶補排在這一篇的補串之後，補串記了帳才讀預算", async () => {
  const { postKey, options } = replyFillThread();
  // 預算 1 美元，已經花到只差半次呼叫：再叫一次就到頂。
  const budgetUsd = 1;
  const spentUsd = budgetUsd - CIRCLE_COST_MISSING_USAGE_USD / 2;
  const legacy = await openWithReplyFill({
    body: { postKey },
    options,
    budgetUsd,
    spentUsd,
  });
  const open = await openWithReplyFill({
    body: { postKey, readVersion: 2 },
    options,
    budgetUsd,
    spentUsd,
    overrides: FAST,
  });
  assertEquals([legacy.status, open.status], [200, 200]);
  assertEquals(
    [legacy.threadCalls, legacy.replyCalls],
    [1, 0],
    "舊流程：請求內補串叫一次、記了帳就到頂，懶補看到超支不叫",
  );
  assertEquals(
    [open.threadCalls, open.replyCalls],
    [1, 0],
    "新版：一樣只叫一次",
  );
  assertEquals(open.ledger.spent, spentUsd + CIRCLE_COST_MISSING_USAGE_USD);
  assertEquals(open.tasks.length, 1, "補串與懶補在同一個背景工作裡");
  // 補串做完（寫入、記帳）之後，懶補才去讀等著的回覆。
  const order = open.calls.map((c) => c.fn);
  const pending = order.indexOf("list_practice_circle_pending_ai_replies");
  for (const fn of ["commit_practice_circle_thread", CIRCLE_COST_RPC]) {
    const at = order.indexOf(fn);
    assert(
      at >= 0 && at < pending,
      `${fn} 在讀等著的回覆之前：${order.join(", ")}`,
    );
  }
  assertEquals(
    eventsOf(open.lines, "practice_circle_reply_gen").map((l) => l.outcome),
    ["fuse_blown"],
  );
});

Deno.test("正式開啟單篇（#214 主審第 1 輪 P1）：預算夠時補完串接著補 AI 回覆；全域生成關著時懶補照舊自己排；排不進背景時兩個都不做；補串那一步出錯就不補回覆", async () => {
  const { postKey, options } = replyFillThread();
  const body = { postKey, readVersion: 2 };
  const timingOf = (lines: string[]) =>
    eventsOf(lines, "practice_circle_timing")[0];

  // 預算夠（保險絲關）：同一個背景工作裡先補串、再補回覆，兩個都寫進去。
  const both = await openWithReplyFill({
    body,
    options,
    budgetUsd: null,
    overrides: FAST,
  });
  assertEquals(both.status, 200);
  assertEquals([both.tasks.length, both.threadCalls, both.replyCalls], [
    1,
    1,
    1,
  ]);
  const order = both.calls.map((c) => c.fn);
  assert(
    order.indexOf("commit_practice_circle_thread") <
        order.indexOf("reserve_practice_circle_ai_reply") &&
      order.includes("commit_practice_circle_ai_reply"),
    order.join(", "),
  );
  assertEquals(
    [timingOf(both.lines).background, timingOf(both.lines).replyFill],
    [true, true],
  );

  // 全域生成關著：沒有補串，懶補照舊流程自己排一個背景工作。
  const replyOnly = await openWithReplyFill({
    body,
    options,
    budgetUsd: null,
    overrides: { ...FAST, generation: null },
  });
  assertEquals([
    replyOnly.tasks.length,
    replyOnly.threadCalls,
    replyOnly.replyCalls,
  ], [1, 0, 1]);
  assertEquals(
    [timingOf(replyOnly.lines).background, timingOf(replyOnly.lines).replyFill],
    [false, true],
  );

  // 排不進背景（沒有排程器）：不補串、也不補回覆，不退回請求內同步做。
  const g = globalThis as unknown as { EdgeRuntime?: unknown };
  const previous = g.EdgeRuntime;
  g.EdgeRuntime = undefined;
  try {
    const none = await openWithReplyFill({
      body,
      options,
      budgetUsd: null,
      overrides: FAST,
      scheduler: false,
    });
    assertEquals(none.status, 200);
    assertEquals([none.threadCalls, none.replyCalls], [0, 0]);
    assertEquals(genCallsOf(none.calls), []);
    assertEquals(
      [timingOf(none.lines).background, timingOf(none.lines).replyFill],
      [false, false],
    );
  } finally {
    g.EdgeRuntime = previous;
  }

  // 補串那一步丟例外：帳不一定記到了，這次不補回覆（下次打開再補）。
  const failed = await openWithReplyFill({
    body,
    options,
    budgetUsd: null,
    overrides: FAST,
    generation: {
      now: () => {
        throw new Error("clock down");
      },
    },
  });
  assertEquals(failed.status, 200);
  assertEquals(
    eventsOf(failed.lines, "practice_circle_background_step_failed").map((l) =>
      l.step
    ),
    ["threadFill"],
  );
  assertEquals(failed.replyCalls, 0);
  assertEquals(genCallsOf(failed.calls), [], "沒有讀等著的回覆、也沒有認領");
});

Deno.test("背景工作裡寫警告也失敗時（#214 主審第 1 輪 P2）：不留下沒接住的拒絕，工作照樣做完、計時照樣記", async () => {
  const tasks: Promise<void>[] = [];
  const lines: string[] = [];
  const log = console.log;
  const warn = console.warn;
  try {
    const res = await call(
      "practice_circle_feed",
      { readVersion: 2 },
      { ...BASIC, generation: true },
      (supabase) => ({
        ...FAST,
        generation: generationDeps(supabase, generationModel(), {
          now: () => {
            throw new Error("clock down");
          },
        }),
        waitUntil: (task) => tasks.push(task),
      }),
    );
    assertEquals(res.status, 200);
    // 回應送出之後才讓 console.warn 壞掉：背景裡每一步都會丟例外、每一筆警告都寫不出來。
    console.log = (line: string) => lines.push(String(line));
    console.warn = () => {
      throw new Error("warn down");
    };
    await drain(tasks);
    await settle();
  } finally {
    console.log = log;
    console.warn = warn;
  }
  const [job] = eventsOf(lines, "practice_circle_background_timing");
  assertEquals(
    [job.mode, job.readVersion],
    ["feed", 2],
    "工作照樣做完，計時那一行照樣記",
  );
});

// ── 平行讀取（首頁載入優化規格 v2 第 4.3 節 S1，載入優化 PR-9）─────────────────────────────

/** 平行讀取開著（`MOMENT_CIRCLE_PARALLEL_READ_ENABLED` 是 "true"，或測試帳號的 "test"）。 */
const PARALLEL: Partial<CircleHandlerDeps> = {
  ...FAST,
  parallelReadEnabled: true,
};

type RpcCall = { fn: string; params: Row };

/** 動態那一頁的生活圈貼文（沒有指定作者的 list_practice_circle_posts）。 */
function isPagePosts(c: RpcCall): boolean {
  return c.fn === "list_practice_circle_posts" && c.params.p_author_id === null;
}

/** 每一次讀留言串的貼文鍵。 */
function threadReadKeys(calls: readonly RpcCall[]): string[][] {
  return calls.filter((c) => c.fn === "list_practice_circle_threads").map((c) =>
    c.params.p_post_keys as string[]
  );
}

/** 照字串排好的 JSON：一起送的查詢（與它們的 log）誰先誰後不固定，比內容與次數。 */
function sortedJson(values: readonly unknown[]): string[] {
  return values.map((value) => JSON.stringify(value)).sort();
}

/**
 * 新版讀取的動態讀一次：回應、查詢、讀的表、計時那一行與計時以外的 log。`wrap` 先改假的資料庫（例如讓某個
 * 查詢回錯誤，#227）。
 */
async function readFeedV2(
  mode: "practice_circle_feed" | "practice_circle_feed_read",
  body: Row,
  options: FakeOptions,
  overrides: Partial<CircleHandlerDeps>,
  wrap?: (supabase: CircleHandlerSupabase) => void,
) {
  const { result, lines } = await withLogs(() =>
    call(
      mode,
      { ...body, readVersion: 2 },
      options,
      wrap
        ? (supabase) => {
          wrap(supabase);
          return overrides;
        }
        : overrides,
    )
  );
  const events = lines.map((line) => JSON.parse(line) as Row);
  return {
    ...result,
    timing: events.filter((e) => e.event === "practice_circle_timing"),
    logs: events.filter((e) => e.event !== "practice_circle_timing"),
  };
}

/** 同一份資料依序讀、平行讀取各讀一次；正式開啟與純讀取都讀。`wrap` 同 `readFeedV2`。 */
async function readSequentialAndParallel(
  body: Row,
  options: FakeOptions,
  overrides: Partial<CircleHandlerDeps> = {},
  wrap?: (supabase: CircleHandlerSupabase) => void,
) {
  const runs = [];
  for (
    const mode of ["practice_circle_feed", "practice_circle_feed_read"] as const
  ) {
    runs.push({
      mode,
      sequential: await readFeedV2(mode, body, options, {
        ...overrides,
        ...FAST,
      }, wrap),
      parallel: await readFeedV2(mode, body, options, {
        ...overrides,
        ...PARALLEL,
      }, wrap),
    });
  }
  return runs;
}

/**
 * 平行讀取跟依序讀一樣（規格 v2 第 4.3 節的驗收）：狀態碼、回應逐欄、計時以外的 log、讀的表與其他查詢（同樣
 * 的查詢、同樣的參數、同樣的次數；先後不算）。只差三處：留言串照排序前那幾則讀（比這一頁多，這一頁的都在
 * 裡面）；那幾則整批讀不到時，多一次用這一頁的鍵重讀（`retried`，#227）；依序讀撈生活圈貼文之前就回的
 * （第一段讀不到、用被靜音的話題篩選），平行讀取已經撈了一次（取消）。計時那一行多記 `parallelRead`，
 * 形狀照新版的白名單。
 */
function assertSameAsSequential(
  runs: Awaited<ReturnType<typeof readSequentialAndParallel>>,
  label: string,
  retried = false,
) {
  for (const { mode, sequential, parallel } of runs) {
    const where = `${label}（${mode}）`;
    assertEquals(parallel.status, sequential.status, `${where}：狀態碼`);
    assertEquals(parallel.json, sequential.json, `${where}：回應逐欄一樣`);
    assertEquals(
      sortedJson(parallel.logs),
      sortedJson(sequential.logs),
      `${where}：計時以外的 log 一樣`,
    );
    assertEquals(
      sortedJson(parallel.selects),
      sortedJson(sequential.selects),
      `${where}：讀的表一樣`,
    );
    const others = (calls: readonly RpcCall[]) =>
      calls.filter((c) =>
        c.fn !== "list_practice_circle_threads" && !isPagePosts(c)
      );
    assertEquals(
      sortedJson(others(parallel.calls)),
      sortedJson(others(sequential.calls)),
      `${where}：其他查詢一樣`,
    );
    const sequentialPage = sequential.calls.filter(isPagePosts);
    const parallelPage = parallel.calls.filter(isPagePosts);
    if (sequentialPage.length > 0) {
      assertEquals(
        parallelPage,
        sequentialPage,
        `${where}：生活圈貼文同一個查詢`,
      );
    } else {
      assert(parallelPage.length <= 1, `${where}：先撈的最多一次`);
    }
    const sequentialThreads = threadReadKeys(sequential.calls);
    const parallelThreads = threadReadKeys(parallel.calls);
    // 多讀的那批整批讀不到時，用這一頁的鍵重讀一次（#227 第 2 項）：跟依序讀同一個查詢。有沒有重讀由測試
    // 案例明訂（`retried`），不看受測程式自己記的計時（#228 主審第 1 輪建議）；計時要跟著對。
    assertEquals(
      "threadsRetry" in (parallel.timing[0]?.ms as Row ?? {}),
      retried,
      `${where}：${retried ? "有" : "沒有"}重讀`,
    );
    assertEquals(
      parallelThreads.length,
      sequentialThreads.length + (retried ? 1 : 0),
      `${where}：留言串讀一樣多次（重讀另算）`,
    );
    for (const [i, keys] of sequentialThreads.entries()) {
      for (const key of keys) {
        assert(parallelThreads[i].includes(key), `${where}：${key} 的串有讀`);
      }
      if (retried) {
        assertEquals(parallelThreads[i + 1], keys, `${where}：重讀這一頁的鍵`);
      }
    }
    assertEquals(
      [sequential.timing.length, parallel.timing.length],
      [1, 1],
      `${where}：一個請求一行`,
    );
    assertTimingShape(parallel.timing[0], V2_TIMING_KEYS, [], where);
    assertEquals(parallel.timing[0].parallelRead, true, where);
    assert(!("parallelRead" in sequential.timing[0]), where);
  }
}

/**
 * 有條件領域開著（D06 是熱門話題、D08 不是）：排序前 8 則（含她的），一頁最多 3 則有條件領域、其中熱門最多
 * 1 則，排序拿掉一則 D06、一則 D08。每一則都按過讚。留言串照 `threaded` 隔一則給一串（排序不看串）：拿掉的
 * 那幾則在一種版本有串（多讀的串與讚不能漏進回應），在另一種版本沒有串（串的狀態也只能讀這一頁的）。
 */
function pacedFixture(threaded: "even" | "odd" = "even"): {
  options: FakeOptions;
  overrides: Partial<CircleHandlerDeps>;
} {
  const rows = [
    circleRow({ author: "pb_001", hour: 8, topic: "D12" }),
    circleRow({ author: "pb_002", hour: 9, topic: "D06" }),
    circleRow({ author: "pb_003", hour: 10, topic: "D06" }),
    circleRow({ author: "pb_004", hour: 11, topic: "D08" }),
    circleRow({ author: "pb_005", hour: 12, topic: "D08" }),
    circleRow({ author: "pb_006", hour: 13, topic: "D08" }),
    circleRow({ author: "pb_007", hour: 14, topic: "D13" }),
  ];
  return {
    options: {
      circlePosts: rows,
      herPosts: [herRow(DRAWN)],
      threads: rows.filter((_, i) => i % 2 === (threaded === "even" ? 0 : 1))
        .map((row) => threadRow(String(row.post_key), 0, COMMENTS)),
      likedKeys: rows.flatMap((row) => [
        String(row.post_key),
        `${row.post_key}#w0.1`,
      ]),
    },
    overrides: {
      config: config({ enabledConditionalDomains: ["D06", "D08"] }),
      ...LIKES_ON,
    },
  };
}

/**
 * 還在等第一波的串（讀串的狀態：一則已經放棄、一則還在生成）、你的分支，以及按過讚的貼文與串預覽裡的
 * 留言（含分支接上的子串）。
 */
function waitingFixture(): FakeOptions {
  const pending = pendingRows(2);
  return {
    ...WIDE,
    circlePosts: [...WIDE.circlePosts!, ...pending],
    threadStates: [
      {
        post_key: String(pending[0].post_key),
        wave: 0,
        status: "exhausted",
        claimable: false,
      },
      {
        post_key: String(pending[1].post_key),
        wave: 0,
        status: "generating",
        claimable: false,
      },
    ],
    likedKeys: [
      POST_KEY,
      `${POST_KEY}#w0.2`,
      `${POST_KEY}#w0.4`,
      String(pending[0].post_key),
    ],
  };
}

Deno.test("平行讀取（載入優化 PR-9）跟依序讀一樣：B04 的每一種情況，加上排序拿掉幾則有條件領域的貼文（多讀的串與讚不會漏進回應）、還在等第一波的串（串的狀態）、串預覽裡按過讚的留言——回應逐欄、log 與讀的查詢都一樣", async () => {
  const paced = pacedFixture("even");
  const pacedOdd = pacedFixture("odd");
  const cases: Array<[string, Row, FakeOptions, Partial<CircleHandlerDeps>]> = [
    ...feedReadCases(),
    ["排序拿掉幾則有條件領域的貼文", {}, paced.options, paced.overrides],
    [
      "排序拿掉幾則有條件領域的貼文（串換一半）",
      {},
      pacedOdd.options,
      pacedOdd.overrides,
    ],
    ["還在等第一波的串、分支、串預覽裡按過讚的留言", {}, waitingFixture(), {
      ...LIKES_ON,
      ...REPLIES_ON,
    }],
    ["還在等第一波的串（追蹤中）", { tab: "following" }, waitingFixture(), {
      ...LIKES_ON,
      ...REPLIES_ON,
    }],
  ];
  for (const [label, body, options, overrides] of cases) {
    assertSameAsSequential(
      await readSequentialAndParallel(body, options, overrides),
      label,
    );
  }

  // 排序拿掉幾則的那一種：平行讀取真的多讀了串（排序前比這一頁多），多讀的那幾則不在回應裡。
  const [run] = await readSequentialAndParallel(
    {},
    paced.options,
    paced.overrides,
  );
  const [pageKeys] = threadReadKeys(run.sequential.calls);
  const [windowKeys] = threadReadKeys(run.parallel.calls);
  assertEquals(windowKeys.length, pageKeys.length + 2, "排序拿掉兩則");
  const shown = new Set(
    run.parallel.json.items.map((i: { key: string }) => i.key),
  );
  assertEquals(shown.size, pageKeys.length);
  for (const key of windowKeys.filter((k) => !pageKeys.includes(k))) {
    assert(!shown.has(key), `${key} 被排序拿掉了，不在回應裡`);
  }
  // 按讚只讀這一頁的鍵（同依序讀）：被拿掉的那兩則不讀。
  const [likes] = callsOf(run.parallel.calls, "list_practice_circle_likes");
  for (const key of windowKeys.filter((k) => !pageKeys.includes(k))) {
    assert(!(likes.params.p_target_keys as string[]).includes(key), key);
  }
  // 還在等第一波的：一則已經放棄（ready）、一則還在生成（pending），跟依序讀一樣。
  const [waiting] = await readSequentialAndParallel({}, waitingFixture(), {
    ...LIKES_ON,
    ...REPLIES_ON,
  });
  const statuses = waiting.parallel.json.items.map((
    i: { thread: { status: string } },
  ) => i.thread.status);
  assert(statuses.includes("pending") && statuses.includes("ready"));
  assert(
    callsOf(waiting.parallel.calls, "list_practice_circle_thread_states")
      .length > 0,
    "讀了串的狀態",
  );
});

Deno.test("平行讀取（載入優化 PR-9）跟依序讀一路翻到底都一樣：每一頁的鍵、排序與游標一致", async () => {
  const options: FakeOptions = {
    circlePosts: weekOfCirclePosts(),
    herPosts: weekOfHerPosts(),
    drawn: DRAWN_THREE,
  };
  for (const tab of ["for_you", "following"] as const) {
    let cursor: string | null = null;
    let pages = 0;
    for (; pages < 30; pages++) {
      const body: Row = cursor ? { tab, cursor } : { tab };
      const runs = await readSequentialAndParallel(body, options);
      assertSameAsSequential(runs, `${tab} 第 ${pages + 1} 頁`);
      cursor = runs[1].parallel.json.nextCursor;
      if (!cursor) break;
    }
    assertEquals(cursor, null, `${tab} 要翻得到底`);
    assert(pages > 0, `${tab} 不只一頁`);
  }
});

Deno.test("平行讀取（載入優化 PR-9）讀不到時跟依序讀一樣：B05 的每一種讀不到或卡住，加上她的貼文或靜音名單跟生活圈貼文都讀不到——錯誤的先後不變（照樣先回 practice_circle_failed、不記生活圈貼文讀不到），回應、log 與讀的查詢都一樣", async () => {
  let release!: () => void;
  const stall: LikesStall = {
    release: new Promise<void>((resolve) => {
      release = resolve;
    }),
    honorsAbort: true,
    aborted: false,
  };
  try {
    const cases: Array<
      [string, Row, FakeOptions, Partial<CircleHandlerDeps>]
    > = [
      ...feedFailureCases(stall),
      ["抽卡紀錄與生活圈貼文都讀不到", {}, {
        ...BASIC,
        drawError: true,
        circlePostsError: true,
      }, {}],
      ["靜音名單與生活圈貼文都讀不到", {}, {
        ...MUTE_THREADS,
        muteReadError: true,
        circlePostsError: true,
      }, REPORTS_ON],
      ["生活圈貼文讀不到（話題）", { topic: "D12" }, {
        ...BASIC,
        circlePostsError: true,
      }, {}],
      ["串讀不到（還在等第一波的、按過讚的）", {}, {
        ...waitingFixture(),
        threadsError: true,
      }, { ...LIKES_ON, ...REPLIES_ON }],
      // 平行讀取時這兩個一起送（預審 P3-1）：按讚過了期限、串的狀態讀不到，各自照原本的降級規則回。
      ["按讚卡住（還在等第一波的）", {}, {
        ...waitingFixture(),
        likesReadStall: stall,
      }, { ...LIKES_ON, ...REPLIES_ON, likesReadDeadlineMs: 20 }],
      ["串的狀態讀不到（按過讚的）", {}, {
        ...waitingFixture(),
        threadStatesError: true,
      }, { ...LIKES_ON, ...REPLIES_ON }],
    ];
    for (const [label, body, options, overrides] of cases) {
      // 留言串讀不到的案例：多讀的那批讀不到，平行讀取用這一頁的鍵重讀一次（#227 第 2 項）。
      assertSameAsSequential(
        await readSequentialAndParallel(body, options, overrides),
        label,
        options.threadsError === true,
      );
    }
    const [both] = await readSequentialAndParallel({}, {
      ...BASIC,
      drawError: true,
      circlePostsError: true,
    });
    assertEquals(
      both.parallel.logs.map((l) => l.event),
      ["practice_circle_her_posts_unavailable"],
      "先回她的貼文讀不到，不記生活圈貼文讀不到",
    );
  } finally {
    release();
  }
});

/** 發一個新版讀取的動態，先不等它（看查詢送出的先後）。 */
function startFeedRead(
  options: FakeOptions,
  overrides: Partial<CircleHandlerDeps>,
) {
  const fake = fakeSupabase(options);
  const done = handlePracticeCircle({
    mode: "practice_circle_feed_read",
    body: { readVersion: 2 },
    userId: USER,
    now: NOW,
    deps: deps(fake.client, overrides),
  });
  return { calls: fake.calls, done };
}

function heldStall(honorsAbort = false): {
  stall: LikesStall;
  release: () => void;
} {
  let release!: () => void;
  const stall: LikesStall = {
    release: new Promise<void>((resolve) => {
      release = resolve;
    }),
    honorsAbort,
    aborted: false,
  };
  return { stall, release };
}

Deno.test("平行讀取（載入優化 PR-9）：查詢真的一起送——生活圈貼文跟抽卡紀錄一起撈、留言串跟你的分支一起讀、按讚跟串的狀態一起讀；依序讀時都等前一輪讀完才送。放行之後回應一樣", async () => {
  const pending = waitingFixture();
  const rounds: Array<
    [
      string,
      (stall: LikesStall) => FakeOptions,
      Partial<CircleHandlerDeps>,
      string,
    ]
  > = [
    [
      "抽卡紀錄還沒回",
      (stall) => ({ ...BASIC, drawsStall: stall }),
      {},
      "list_practice_circle_posts",
    ],
    [
      "你的分支還沒回",
      (stall) => ({ ...WIDE, branchStall: stall }),
      REPLIES_ON,
      "list_practice_circle_threads",
    ],
    ["串的狀態還沒回", (stall) => ({ ...pending, threadStatesStall: stall }), {
      ...LIKES_ON,
      ...REPLIES_ON,
    }, "list_practice_circle_likes"],
  ];
  for (const [label, optionsOf, overrides, rpc] of rounds) {
    const results = [];
    for (const parallel of [false, true]) {
      const { stall, release } = heldStall();
      const { result } = await withLogs(async () => {
        const read = startFeedRead(optionsOf(stall), {
          ...overrides,
          ...(parallel ? PARALLEL : FAST),
        });
        if (parallel) {
          await until(
            () => read.calls.some((c) => c.fn === rpc),
            `${label}：平行讀取已經送了 ${rpc}`,
          );
        } else {
          await settle();
          assert(
            !read.calls.some((c) => c.fn === rpc),
            `${label}：依序讀還沒送 ${rpc}`,
          );
        }
        release();
        return await read.done;
      });
      results.push(result);
    }
    assertEquals(results[0].status, 200, label);
    assertEquals(results[1], results[0], `${label}：放行之後回應一樣`);
  }
});

Deno.test("平行讀取（載入優化 PR-9）：第一段讀不到、用被靜音的話題篩選時，回應跟依序讀一樣，先撈的生活圈貼文取消、不等它（查詢不理會取消、一直不回也照樣回）、不記讀不到；第一段丟例外也一樣先取消，照樣回 practice_circle_failed", async () => {
  const cases: Array<[string, Row, FakeOptions, Partial<CircleHandlerDeps>]> = [
    ["抽卡紀錄讀不到", {}, { ...BASIC, drawError: true }, {}],
    [
      "靜音名單讀不到",
      {},
      { ...MUTE_THREADS, muteReadError: true },
      REPORTS_ON,
    ],
    ["用被靜音的話題篩選", { topic: "D13" }, {
      ...MUTE_THREADS,
      muted: { topics: ["D13"] },
    }, REPORTS_ON],
  ];
  for (const [label, body, options, overrides] of cases) {
    for (const honorsAbort of [true, false]) {
      const mode = honorsAbort ? "查詢理會取消" : "查詢不理會取消";
      const where = `${label}（${mode}）`;
      // 生活圈貼文的查詢一直不回（不放行）。
      const sequentialStall = heldStall(honorsAbort).stall;
      const sequential = await readFeedV2(
        "practice_circle_feed_read",
        body,
        { ...options, circlePostsStall: sequentialStall },
        { ...overrides, ...FAST },
      );
      const parallelStall = heldStall(honorsAbort).stall;
      const parallel = await within(
        readFeedV2(
          "practice_circle_feed_read",
          body,
          { ...options, circlePostsStall: parallelStall },
          { ...overrides, ...PARALLEL },
        ),
        2_000,
      );
      assert(parallel !== "timeout", `${where}：不等先撈的查詢`);
      assertEquals(
        [parallel.status, parallel.json],
        [sequential.status, sequential.json],
        where,
      );
      assertEquals(
        sortedJson(parallel.logs),
        sortedJson(sequential.logs),
        where,
      );
      assert(!sequential.calls.some(isPagePosts), `${where}：依序讀還沒撈`);
      assertEquals(
        parallel.calls.filter(isPagePosts).length,
        1,
        `${where}：平行讀取已經撈了`,
      );
      assertEquals(parallelStall.aborted, honorsAbort, `${where}：取消了`);
      assertEquals(
        eventsOf(
          parallel.logs.map((l) => JSON.stringify(l)),
          "practice_circle_posts_unavailable",
        ),
        [],
        where,
      );
    }
  }

  // 第一段丟例外（她的貼文的查詢同步丟出）：依序讀與平行讀取都回 practice_circle_failed、記一筆。
  const throwing = (stall: LikesStall) => {
    const fake = fakeSupabase({ ...BASIC, circlePostsStall: stall });
    const inner = fake.client as unknown as {
      from(table: string): unknown;
      rpc(fn: string, params: Row): unknown;
    };
    const client = {
      from: (table: string) => inner.from(table),
      rpc: (fn: string, params: Row) => {
        if (fn === "list_practice_moment_posts") throw new Error("boom");
        return inner.rpc(fn, params);
      },
    } as unknown as CircleHandlerSupabase;
    return { client, calls: fake.calls };
  };
  const outcomes = [];
  for (const overrides of [FAST, PARALLEL]) {
    const { stall } = heldStall(true);
    const fake = throwing(stall);
    const { result, lines } = await withLogs(() =>
      handlePracticeCircle({
        mode: "practice_circle_feed_read",
        body: { readVersion: 2 },
        userId: USER,
        now: NOW,
        deps: deps(fake.client, overrides),
      })
    );
    outcomes.push({
      result,
      unexpected: eventsOf(lines, "practice_circle_unexpected"),
      aborted: stall.aborted,
      pagePosts: fake.calls.filter(isPagePosts).length,
    });
  }
  assertEquals(outcomes[0].result, {
    body: { error: "practice_circle_failed" },
    status: 500,
  });
  assertEquals(outcomes[1].result, outcomes[0].result);
  assertEquals(outcomes[1].unexpected, outcomes[0].unexpected);
  assertEquals(outcomes[0].unexpected.length, 1);
  assertEquals([outcomes[0].pagePosts, outcomes[0].aborted], [0, false]);
  assertEquals(
    [outcomes[1].pagePosts, outcomes[1].aborted],
    [1, true],
    "平行讀取先撈的取消了",
  );
});

Deno.test("平行讀取（載入優化 PR-9）只看新版讀取的動態：舊流程的動態、串詳情（舊流程、正式開啟、純讀取）、個人頁與活動頁開著旗標時，查詢逐一照同樣的先後、回應一樣，計時沒有 parallelRead", async () => {
  const options: FakeOptions = {
    ...WIDE,
    likedKeys: [POST_KEY, `${POST_KEY}#w0.2`],
    muted: { authors: ["pb_003"] },
    interactions: [interaction(POST_KEY)],
  };
  const overrides: Partial<CircleHandlerDeps> = {
    ...LIKES_ON,
    ...REPLIES_ON,
    ...REPORTS_ON,
    ...FAST,
  };
  const cases: Array<[CircleTestMode, Row]> = [
    ["practice_circle_feed", {}],
    ["practice_circle_feed", { tab: "following" }],
    ["practice_circle_feed", { topic: "D12" }],
    ["practice_circle_thread", { postKey: POST_KEY }],
    ["practice_circle_thread", { postKey: POST_KEY, readVersion: 2 }],
    ["practice_circle_thread_read", { postKey: POST_KEY, readVersion: 2 }],
    ["practice_circle_profile", { authorId: "pb_001" }],
    ["practice_circle_activity", {}],
  ];
  for (const [mode, body] of cases) {
    const where = `${mode} ${JSON.stringify(body)}`;
    const off = await withLogs(() => call(mode, body, options, overrides));
    const on = await withLogs(() =>
      call(mode, body, options, { ...overrides, parallelReadEnabled: true })
    );
    assertEquals(
      [on.result.status, on.result.json],
      [off.result.status, off.result.json],
      where,
    );
    assertEquals(on.result.calls, off.result.calls, `${where}：查詢的先後一樣`);
    assertEquals(on.result.selects, off.result.selects, where);
    assertEquals(logEvents(on.lines), logEvents(off.lines), where);
    for (const timing of eventsOf(on.lines, "practice_circle_timing")) {
      assert(!("parallelRead" in timing), where);
    }
  }
});

Deno.test("平行讀取（載入優化 PR-9）：正式開啟排的背景重讀照舊依序讀（只排到這一頁、不讀留言串）；寫進的貼文、挑的串與背景那一行都跟旗標關著時一樣", async () => {
  const data: FakeOptions = {
    circlePosts: [],
    herPosts: [],
    generation: true,
    claimOnce: true,
    momentsClaim: true,
    commitsVisible: true,
  };
  const runOnce = async (overrides: Partial<CircleHandlerDeps>) => {
    const tasks: Promise<void>[] = [];
    const moments = momentsFill(undefined, {
      waitUntil: (task) => tasks.push(task),
    });
    const { result: res, lines } = await withLogs(async () => {
      const res = await call(
        "practice_circle_feed",
        { readVersion: 2 },
        data,
        (supabase) => ({
          ...overrides,
          generation: generationDeps(supabase, generationModel()),
          moments: moments.moments,
          waitUntil: (task) => tasks.push(task),
        }),
      );
      await drain(tasks);
      return res;
    });
    const [job] = eventsOf(lines, "practice_circle_background_timing");
    return {
      res,
      job,
      posts: committedPostKeys(res.calls).sort(),
      threads: reservedThreadKeys(res.calls).sort(),
      threadReads: threadReadKeys(res.calls).map((keys) => [...keys].sort()),
    };
  };
  const off = await runOnce(FAST);
  const on = await runOnce(PARALLEL);
  assertEquals(on.res.status, 200);
  assertEquals(on.res.json, off.res.json);
  assert("reread" in (off.job.ms as Row), "重讀了這一頁");
  assert("reread" in (on.job.ms as Row), "重讀了這一頁");
  assertEquals(
    [on.job.targets, on.job.newTargets],
    [off.job.targets, off.job.newTargets],
  );
  assertEquals(on.posts, off.posts, "寫進的貼文一樣");
  assertEquals(on.threads, off.threads, "挑的串一樣");
  // 重讀只排到這一頁就回，不讀留言串：平行讀取走進去的話，排序前那幾則的串會多讀一次。
  assertEquals(on.threadReads, off.threadReads, "讀留言串的次數與鍵一樣");
});

/**
 * #226 主審第 1 輪 P1 的資料：今天 20 則路人貼文，第一波都已經補好（第二波要隔一天才到），背景不會替它們
 * 補串；另一則昨天的路人貼文還在等第一波（`waiting`），時間最舊。`late` 是今天最新的那一則，留給「另一個
 * 請求晚一點補進來」：它不在時第一頁正好 20 則、`waiting` 排第 20；它一進來，`waiting` 就被擠到第 21 則、
 * 不在第一頁。
 */
function crowdedFixture(): {
  rows: Row[];
  threads: Row[];
  waiting: Row;
  late: Row;
} {
  const authors = CIRCLE_PASSERSBY.map((p) => p.id);
  const waitingAt = authors.findIndex((author) =>
    firstWaveOf(passerbyTarget(
      circleRow({ author, date: YESTERDAY, hour: 9, topic: "D12" }),
    )).size > 0
  );
  assert(waitingAt >= 0, "找不到第一波有留言的路人");
  const waiting = circleRow({
    author: authors[waitingAt],
    date: YESTERDAY,
    hour: 9,
    topic: "D12",
  });
  const quiet = authors.filter((_, i) => i !== waitingAt).slice(0, 20).map((
    author,
    i,
  ) => circleRow({ author, hour: 1 + i, topic: "D12" }));
  assertEquals(quiet.length, 20);
  const threads = quiet.map((row) =>
    threadRow(String(row.post_key), 0, COMMENTS)
  );
  const late = quiet.pop()!;
  return { rows: [...quiet, waiting], threads, waiting, late };
}

/**
 * 正式開啟動態一次（帶版本、全域生成開著），背景跑完才回。這次背景補文不寫新貼文（讀不到生活圈貼文的
 * 計畫），所以不重讀，背景照回應的那一頁補串（主審的情境）。`late` 什麼時候進來：`before` 一開始就在、
 * `race` 在抽卡紀錄還沒回的時候由另一個請求補進來、`none` 不進來。
 */
async function crowdedOpen(
  overrides: Partial<CircleHandlerDeps>,
  late: "before" | "race" | "none",
) {
  const fixture = crowdedFixture();
  const circlePosts = late === "before"
    ? [...fixture.rows, fixture.late]
    : [...fixture.rows];
  const { stall, release } = heldStall();
  const fake = fakeSupabase({
    circlePosts,
    threads: fixture.threads,
    herPosts: [],
    drawn: [],
    drawsStall: late === "race" ? stall : undefined,
    generation: true,
    claimOnce: true,
    commitsVisible: true,
  });
  const rpc = fake.client.rpc.bind(fake.client);
  (fake.client as unknown as { rpc: unknown }).rpc = (
    name: string,
    params: Row,
  ) =>
    name === "list_practice_circle_post_states"
      ? Promise.resolve({ data: null, error: { message: "boom" } })
      : rpc(name, params);
  const model = generationModel();
  const tasks: Promise<void>[] = [];
  let pageReadBeforeDraws = false;
  const { result, lines } = await withLogs(async () => {
    const pending = handlePracticeCircle({
      mode: "practice_circle_feed",
      body: { readVersion: 2 },
      userId: USER,
      now: NOW,
      deps: deps(fake.client, {
        ...overrides,
        // 有每日預算才記帳（同正式環境），比得到記帳的次數。
        generation: generationDeps(fake.client, model, {
          config: config({ enabled: true, costBudgetUsd: 1 }),
        }),
        waitUntil: (task) => tasks.push(task),
      }),
    });
    if (late === "race") {
      await settle();
      pageReadBeforeDraws = fake.calls.some(isPagePosts);
      circlePosts.push(fixture.late);
      release();
    }
    const result = await pending;
    await drain(tasks);
    return result;
  });
  const events = lines.map((line) => JSON.parse(line) as Row);
  const [job] = eventsOf(lines, "practice_circle_background_timing");
  return {
    status: result.status,
    json: result.body,
    pageReadBeforeDraws,
    claims: reservedThreadKeys(fake.calls).sort(),
    model: model.calls.map((c) => c.kind).sort(),
    ledger: fake.calls.filter((c) => c.fn === "add_practice_circle_cost")
      .length,
    commits: fake.calls.filter((c) =>
      c.fn.startsWith("commit_practice_circle_")
    )
      .map((c) => `${c.fn} ${c.params.p_post_key}`).sort(),
    targets: job?.targets,
    reread: job ? "reread" in (job.ms as Row) : null,
    logs: sortedJson(
      events.filter((e) =>
        e.event !== "practice_circle_timing" &&
        e.event !== "practice_circle_background_timing"
      ),
    ),
  };
}

Deno.test("平行讀取（#226 主審第 1 輪 P1）：正式開啟動態、全域生成開著，抽卡紀錄還沒回的時候另一個請求補進一則貼文，把還在等第一波的那一則擠出第一頁；開關開著也照依序讀的時間點撈生活圈貼文，回應、認領、叫模型、記帳與提交都跟關著時一樣，不替擠出去的那一則補串", async () => {
  const key = String(crowdedFixture().waiting.post_key);
  // 情境本身：沒有晚到的那一則時，背景替等第一波的那一則補第一波（認領、叫模型、記帳、提交）。
  const without = await crowdedOpen(FAST, "none");
  assertEquals(without.status, 200);
  assertEquals(
    without.claims,
    [key],
    "沒有晚到的貼文：背景替等第一波的那一則補串",
  );
  assert(without.model.includes("thread"), "叫了模型");
  assert(without.ledger > 0, "記了帳");
  assert(
    without.commits.includes(`commit_practice_circle_thread ${key}`),
    "提交了這一波",
  );
  assertEquals(without.reread, false, "這次背景沒寫新貼文，不重讀");
  // 晚到的那一則一開始就在：等第一波的那一則不在第一頁，背景什麼都不補。
  const before = await crowdedOpen(FAST, "before");
  assertEquals(before.status, 200);
  assert(
    !JSON.stringify(before.json).includes(key),
    "第一頁沒有等第一波的那一則",
  );
  assertEquals(
    [before.claims, before.model, before.ledger, before.commits],
    [[], [], 0, []],
    "背景什麼都不補",
  );
  for (
    const [label, overrides] of [
      ["開關關著", FAST],
      ["開關開著", PARALLEL],
    ] as const
  ) {
    const race = await crowdedOpen(overrides, "race");
    assertEquals(
      race.pageReadBeforeDraws,
      false,
      `${label}：抽卡紀錄回來之前不撈生活圈貼文`,
    );
    assertEquals(
      {
        status: race.status,
        json: race.json,
        claims: race.claims,
        model: race.model,
        ledger: race.ledger,
        commits: race.commits,
        targets: race.targets,
        reread: race.reread,
        logs: race.logs,
      },
      {
        status: before.status,
        json: before.json,
        claims: before.claims,
        model: before.model,
        ledger: before.ledger,
        commits: before.commits,
        targets: before.targets,
        reread: before.reread,
        logs: before.logs,
      },
      `${label}：跟晚到的那一則一開始就在時一樣`,
    );
  }
});

Deno.test("平行讀取（#226 主審第 1 輪 P1）：只有這一頁不會拿去排生成時才提早撈生活圈貼文。純讀取、沒有全域生成的正式開啟照樣跟抽卡紀錄一起撈；全域生成開著的正式開啟等抽卡紀錄回來才撈（背景照這一頁補串）；開關關著時都不提早", async () => {
  const cases: Array<
    [
      string,
      "practice_circle_feed" | "practice_circle_feed_read",
      boolean,
      Partial<CircleHandlerDeps>,
      boolean,
    ]
  > = [
    ["純讀取", "practice_circle_feed_read", false, PARALLEL, true],
    ["純讀取、全域生成開著", "practice_circle_feed_read", true, PARALLEL, true],
    ["沒有全域生成的正式開啟", "practice_circle_feed", false, PARALLEL, true],
    ["全域生成開著的正式開啟", "practice_circle_feed", true, PARALLEL, false],
    ["純讀取（開關關著）", "practice_circle_feed_read", false, FAST, false],
    [
      "全域生成開著的正式開啟（開關關著）",
      "practice_circle_feed",
      true,
      FAST,
      false,
    ],
  ];
  for (const [label, mode, withGeneration, overrides, early] of cases) {
    const { stall, release } = heldStall();
    const fake = fakeSupabase({
      ...BASIC,
      drawsStall: stall,
      generation: withGeneration,
    });
    const tasks: Promise<void>[] = [];
    const { result } = await withLogs(async () => {
      const pending = handlePracticeCircle({
        mode,
        body: { readVersion: 2 },
        userId: USER,
        now: NOW,
        deps: deps(fake.client, {
          ...overrides,
          ...(withGeneration
            ? { generation: generationDeps(fake.client, generationModel()) }
            : {}),
          waitUntil: (task) => tasks.push(task),
        }),
      });
      await settle();
      const sent = fake.calls.some(isPagePosts);
      release();
      const response = await pending;
      await drain(tasks);
      return { sent, status: response.status };
    });
    assertEquals(result.sent, early, label);
    assertEquals(result.status, 200, label);
  }
});

// ── 開開關之前（#227）：多讀的那批串整批讀不到時重讀、讀到一半有寫入時的新鮮度 ─────────────────────

/**
 * 讀留言串時，鍵符合 `poisoned` 的那一次回錯誤（#227 第 2 項，主審第 1 輪的故障注入）。照樣經過假的
 * 資料庫，查詢照樣記下來。
 */
function failingThreads(
  poisoned: (keys: readonly string[]) => boolean,
): (supabase: CircleHandlerSupabase) => void {
  return (supabase) => {
    const rpc = supabase.rpc.bind(supabase);
    (supabase as unknown as { rpc: unknown }).rpc = (
      name: string,
      params: Row,
    ) => {
      const reply = rpc(name, params);
      return name === "list_practice_circle_threads" &&
          poisoned(params.p_post_keys as string[])
        ? Promise.resolve(reply).then(() => ({
          data: null,
          error: { message: "boom" },
        }))
        : reply;
    };
  };
}

Deno.test("平行讀取（#227 第 2 項）：多讀的那批留言串整批讀不到時，用這一頁的鍵再讀一次。只有被排序拿掉的貼文讀不到時（主審第 1 輪的故障注入），這一頁的留言照樣在、回應跟依序讀逐欄一樣；整個讀不到時兩邊都當成還沒有串。重讀的就是依序讀那一個查詢、只多一次，計時多 threadsRetry", async () => {
  const { options, overrides } = pacedFixture("even");
  const plain = await readSequentialAndParallel({}, options, overrides);
  assertSameAsSequential(plain, "都讀得到");
  const pageKeys = new Set(
    plain[0].sequential.json.items.map((i: Row) => String(i.key)),
  );
  const windowKeys = threadReadKeys(plain[0].parallel.calls)[0];
  const dropped = windowKeys.filter((key) => !pageKeys.has(key));
  assert(dropped.length > 0, "排序拿掉了幾則：多讀的那批比這一頁多");
  assert(
    plain[0].sequential.json.items.some((i: Row) =>
      (i.thread as { preview: unknown[] }).preview.length > 0
    ),
    "這一頁有留言（讀不到時才看得出差別）",
  );
  const cases: Array<[string, (keys: readonly string[]) => boolean]> = [
    [
      "只有被排序拿掉的貼文讀不到",
      (keys) => keys.some((key) => dropped.includes(key)),
    ],
    ["整個讀不到", () => true],
  ];
  for (const [label, poisoned] of cases) {
    const runs = await readSequentialAndParallel(
      {},
      options,
      overrides,
      failingThreads(poisoned),
    );
    assertSameAsSequential(runs, label, true);
    for (const [i, { mode, sequential, parallel }] of runs.entries()) {
      const where = `${label}（${mode}）`;
      assertEquals(
        threadReadKeys(parallel.calls),
        [windowKeys, ...threadReadKeys(sequential.calls)],
        `${where}：先讀多的那批，讀不到再用這一頁的鍵讀一次`,
      );
      if (label === "只有被排序拿掉的貼文讀不到") {
        assertEquals(
          parallel.json,
          plain[i].sequential.json,
          `${where}：這一頁的留言都在，跟都讀得到時一樣`,
        );
      }
    }
  }
});

/**
 * 讀留言串：第一次（多讀的那批）回錯誤，第二次（重讀這一頁）照 `kind` 卡住（#228 主審第 1 輪 P1）。照樣經過
 * 假的資料庫，查詢照樣記下來。
 * - `abortable`：一直不回；接上取消（`.abortSignal()`，同 supabase-js）時，取消就回錯誤並記下 `aborted`。
 * - `ignoresAbort`：一直不回，接上取消也不理。
 * - `rejectsLate`：不理取消，過了 `lateMs` 才拒絕（丟例外）；`late` 在拒絕之後完成。
 *
 * 第三次起直接回錯誤，不卡住測試：有沒有第三次看查詢的次數。
 */
function stalledRetry(
  kind: "abortable" | "ignoresAbort" | "rejectsLate",
  lateMs: number,
) {
  const state = { signalled: false, aborted: false, late: Promise.resolve() };
  const wrap = (supabase: CircleHandlerSupabase) => {
    const rpc = supabase.rpc.bind(supabase);
    let reads = 0;
    (supabase as unknown as { rpc: unknown }).rpc = (
      name: string,
      params: Row,
    ) => {
      const reply = rpc(name, params);
      if (name !== "list_practice_circle_threads") return reply;
      reads++;
      if (reads !== 2) {
        return Promise.resolve(reply).then(() => ({
          data: null,
          error: { message: "boom" },
        }));
      }
      let answer!: (value: StallReply) => void;
      let fail!: (error: Error) => void;
      const pending = new Promise<StallReply>((resolve, reject) => {
        answer = resolve;
        fail = reject;
      });
      if (kind === "rejectsLate") {
        state.late = new Promise<void>((done) =>
          setTimeout(() => {
            fail(new Error("late boom"));
            done();
          }, lateMs)
        );
      }
      const query = {
        then: pending.then.bind(pending),
        abortSignal(signal: AbortSignal) {
          state.signalled = true;
          if (kind === "abortable") {
            signal.addEventListener("abort", () => {
              state.aborted = true;
              answer({ data: null, error: { message: "AbortError" } });
            });
          }
          return query;
        },
      };
      return query;
    };
  };
  return { wrap, state };
}

/** 在 `ms` 內等到就回它的值，等不到回 "hung"（卡住的請求不拖住測試）；計時器一定清掉。 */
async function withinMs<T>(work: Promise<T>, ms: number): Promise<T | "hung"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<"hung">((resolve) => {
        timer = setTimeout(() => resolve("hung"), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

Deno.test("平行讀取（#228 主審第 1 輪 P1）：重讀這一頁的留言串有期限。第二次查詢一直不回（會理取消）、不理取消、過了期限才拒絕，正式開啟與純讀取都如期回應：跟依序讀讀不到串時逐欄一樣，留言串只讀兩次（沒有第三次），記一筆 practice_circle_threads_retry_timeout、計時有 threadsRetry，沒有沒人接的 rejection；會理取消的那一種真的被取消", async () => {
  const { options, overrides } = pacedFixture("even");
  const deadlineMs = 30;
  const unhandled: unknown[] = [];
  const onUnhandled = (event: PromiseRejectionEvent) => {
    unhandled.push(event.reason);
    event.preventDefault();
  };
  globalThis.addEventListener("unhandledrejection", onUnhandled);
  try {
    for (
      const mode of [
        "practice_circle_feed",
        "practice_circle_feed_read",
      ] as const
    ) {
      // 依序讀、留言串讀不到：照讀不到回，串當成還沒有。
      const unreadable = await readFeedV2(mode, {}, options, {
        ...overrides,
        ...FAST,
      }, failingThreads(() => true));
      assertEquals(unreadable.status, 200, mode);
      const [pageKeys, ...rest] = threadReadKeys(unreadable.calls);
      assertEquals(rest, [], `${mode}：依序讀只讀一次`);
      for (
        const kind of ["abortable", "ignoresAbort", "rejectsLate"] as const
      ) {
        const where = `${kind}（${mode}）`;
        const { wrap, state } = stalledRetry(kind, deadlineMs * 3);
        const started = performance.now();
        const run = await withinMs(
          readFeedV2(mode, {}, options, {
            ...overrides,
            ...PARALLEL,
            threadsRetryDeadlineMs: deadlineMs,
          }, wrap),
          2_000,
        );
        assert(run !== "hung", `${where}：第二次查詢不回，也照樣回應`);
        assert(performance.now() - started < 1_000, `${where}：如期回應`);
        assertEquals(run.status, 200, where);
        assertEquals(
          run.json,
          unreadable.json,
          `${where}：跟依序讀讀不到串時一樣`,
        );
        const reads = threadReadKeys(run.calls);
        assertEquals(
          reads.length,
          2,
          `${where}：多讀的那批一次、重讀一次，沒有第三次`,
        );
        assertEquals(reads[1], pageKeys, `${where}：重讀這一頁的鍵`);
        assert("threadsRetry" in (run.timing[0].ms as Row), where);
        const timeout = "practice_circle_threads_retry_timeout";
        assertEquals(
          run.logs.filter((l) => l.event === timeout),
          [{
            level: "warn",
            event: timeout,
            keys: pageKeys.length,
            deadlineMs,
          }],
          `${where}：記一筆`,
        );
        assertEquals(
          sortedJson(run.logs.filter((l) => l.event !== timeout)),
          sortedJson(unreadable.logs),
          `${where}：其他 log 一樣`,
        );
        assert(state.signalled, `${where}：取消有接到查詢上`);
        assertEquals(
          state.aborted,
          kind === "abortable",
          `${where}：會理取消的真的取消`,
        );
        await state.late;
      }
    }
    await settle();
    assertEquals(unhandled, [], "沒有沒人接的 rejection");
  } finally {
    globalThis.removeEventListener("unhandledrejection", onUnhandled);
  }
});

/**
 * 讀到一半有寫入（#227 第 1 項）：`stallKey` 那個查詢送出之後卡住，等它真的送出了，另一個請求寫進去
 * （`write` 改 `options` 裡的資料），再放行。回傳這一次的回應，以及寫完之後再讀一次的回應。
 */
async function readAcrossWrite(
  mode: "practice_circle_feed" | "practice_circle_feed_read",
  options: FakeOptions,
  overrides: Partial<CircleHandlerDeps>,
  stallKey: "branchStall" | "threadStatesStall" | "drawsStall",
  write: (options: FakeOptions) => void,
) {
  const { stall, release } = heldStall();
  const { result } = await withLogs(async () => {
    const reading = call(
      mode,
      { readVersion: 2 },
      { ...options, [stallKey]: stall },
      overrides,
    );
    await until(() => stall.started === true, `${stallKey} 的查詢送出了`);
    write(options);
    release();
    const during = await reading;
    const next = await call(mode, { readVersion: 2 }, options, overrides);
    return { during, next };
  });
  return result;
}

Deno.test("平行讀取（#227 第 1 項）：讀到一半另一個請求寫進去——寫進留言（讀你的分支時）、同一個帳號按讚（讀串的狀態時）、補進一則新貼文（抽卡紀錄還沒回時；只有純讀取與全域生成關著的正式開啟會提早撈）。依序讀這一次就讀得到；平行讀取這一次讀不到，回的是寫入之前的樣子（跟寫入之前依序讀的回應逐欄一樣，不報錯），重新讀同一頁就跟上", async () => {
  const waiting = waitingFixture().threadStates!.find((r) =>
    r.status === "generating"
  )!;
  const waitingKey = String(waiting.post_key);
  const newcomer =
    CIRCLE_PASSERSBY.find((p) =>
      !BASIC.circlePosts!.some((r) => r.author_id === p.id)
    )!.id;
  const liking = { ...LIKES_ON, ...REPLIES_ON };
  const notLiked = await readFeedV2(
    "practice_circle_feed",
    {},
    waitingFixture(),
    { ...liking, ...FAST },
  );
  const likeKey = String(
    notLiked.json.items.find((i: Row) => i.likedByMe === false).key,
  );
  const cases: Array<{
    label: string;
    fixture: () => FakeOptions;
    write: (options: FakeOptions) => void;
    stallKey: "branchStall" | "threadStatesStall" | "drawsStall";
    overrides: Partial<CircleHandlerDeps>;
  }> = [
    {
      label: "讀你的分支時，另一個請求寫進第一波留言（主審第 1 輪的例子一）",
      fixture: () => {
        const options = waitingFixture();
        return {
          ...options,
          threads: [...(options.threads ?? [])],
          threadStates: options.threadStates!.map((r) => ({ ...r })),
        };
      },
      write: (options) => {
        options.threads!.push(threadRow(waitingKey, 0, COMMENTS));
        options.threadStates!.find((r) => r.post_key === waitingKey)!.status =
          "ready";
      },
      stallKey: "branchStall",
      overrides: liking,
    },
    {
      label: "讀串的狀態時，同一個帳號按讚（例子二）",
      fixture: () => waitingFixture(),
      write: (options) => {
        options.likedKeys!.push(likeKey);
      },
      stallKey: "threadStatesStall",
      overrides: liking,
    },
    {
      label: "抽卡紀錄還沒回時，另一個請求補進一則新貼文（主審第 2 輪）",
      fixture: () => ({ ...BASIC, circlePosts: [...BASIC.circlePosts!] }),
      write: (options) => {
        options.circlePosts!.push(
          circleRow({ author: newcomer, hour: 23, topic: "D12" }),
        );
      },
      stallKey: "drawsStall",
      overrides: {},
    },
  ];
  for (const { label, fixture, write, stallKey, overrides } of cases) {
    for (
      const mode of [
        "practice_circle_feed",
        "practice_circle_feed_read",
      ] as const
    ) {
      const where = `${label}（${mode}）`;
      const before = await readFeedV2(mode, {}, fixture(), {
        ...overrides,
        ...FAST,
      });
      const written = fixture();
      write(written);
      const after = await readFeedV2(mode, {}, written, {
        ...overrides,
        ...FAST,
      });
      assertEquals([before.status, after.status], [200, 200], where);
      assert(
        JSON.stringify(after.json) !== JSON.stringify(before.json),
        `${where}：寫入之後回應不一樣（看得出讀到沒有）`,
      );
      const sequential = await readAcrossWrite(
        mode,
        fixture(),
        { ...overrides, ...FAST },
        stallKey,
        write,
      );
      assertEquals(
        sequential.during.json,
        after.json,
        `${where}：依序讀這一次就讀得到`,
      );
      const parallel = await readAcrossWrite(
        mode,
        fixture(),
        { ...overrides, ...PARALLEL },
        stallKey,
        write,
      );
      assertEquals(parallel.during.status, 200, where);
      assertEquals(
        parallel.during.json,
        before.json,
        `${where}：平行讀取這一次讀不到，回寫入之前的樣子`,
      );
      assertEquals(
        parallel.next.json,
        after.json,
        `${where}：重新讀同一頁就跟上`,
      );
    }
  }
});

Deno.test('handler（載入優化 PR-9）：平行讀取只看 MOMENT_CIRCLE_PARALLEL_READ_ENABLED（"true" 所有人、"test" 只有測試帳號，其他值都是關）；開著時新版讀取的動態記 parallelRead、回應跟關著時一樣（這個假資料庫沒有生活圈貼文，有內容的逐欄比對在前面幾則）', async () => {
  const cases: Array<
    [string | undefined, { id: string; email: string }, boolean]
  > = [
    [undefined, NORMAL_ACCOUNT, false],
    ["", NORMAL_ACCOUNT, false],
    ["1", NORMAL_ACCOUNT, false],
    ["TRUE", NORMAL_ACCOUNT, false],
    [" true", NORMAL_ACCOUNT, false],
    ["false", NORMAL_ACCOUNT, false],
    ["test", NORMAL_ACCOUNT, false],
    [" test", TEST_ACCOUNT, false],
    ["TEST", TEST_ACCOUNT, false],
    ["true", NORMAL_ACCOUNT, true],
    ["true", TEST_ACCOUNT, true],
    ["test", TEST_ACCOUNT, true],
  ];
  for (const [flag, user, expected] of cases) {
    for (
      const body of [
        { mode: "practice_circle_feed_read", readVersion: 2 },
        { mode: "practice_circle_feed", readVersion: 2 },
        { mode: "practice_circle_feed" },
      ]
    ) {
      const label = `${String(flag)}／${user.email} ${JSON.stringify(body)}`;
      const env = {
        MOMENT_CIRCLE_ENABLED: "true",
        MOMENT_CIRCLE_FAST_READ_ENABLED: "true",
        MOMENT_CIRCLE_PARALLEL_READ_ENABLED: flag,
      };
      const on = makeFake({ env, drawEvents: [], user });
      const { result: response, lines } = await withLogs(() =>
        on.handler(makeRequest(body))
      );
      const text = await response.text();
      const off = makeFake({
        env: { ...env, MOMENT_CIRCLE_PARALLEL_READ_ENABLED: undefined },
        drawEvents: [],
        user,
      });
      const offResponse = await off.handler(makeRequest(body));
      assertEquals(
        [response.status, text],
        [offResponse.status, await offResponse.text()],
        label,
      );
      const [timing, ...more] = eventsOf(lines, "practice_circle_timing");
      assertEquals(more, [], label);
      // 舊流程（沒帶版本）不看旗標。
      const versioned = "readVersion" in body;
      assertEquals(
        timing.parallelRead === true,
        expected && versioned,
        label,
      );
    }
  }
});

Deno.test("計時 log（載入優化 PR-9 第 0 步）：經過 handler 時記 Edge 的區域（SB_REGION）；格式不對或沒設就不記。circleRegionOf 只收小寫英文、數字與連字號、最多 32 字", async () => {
  for (const good of ["ap-northeast-1", "us-east-1", "a".repeat(32)]) {
    assertEquals(circleRegionOf(good), good);
  }
  for (
    const bad of [
      undefined,
      "",
      "AP-NORTHEAST-1",
      "ap_northeast_1",
      "ap northeast",
      " ap-northeast-1",
      "ap-northeast-1\n",
      "a".repeat(33),
      "ap-northeast-1;x",
      "https://example.test",
      "東京",
    ]
  ) {
    assertEquals(circleRegionOf(bad), null, JSON.stringify(bad));
  }
  const cases: Array<[string | undefined, string | undefined]> = [
    ["ap-northeast-1", "ap-northeast-1"],
    [undefined, undefined],
    ["", undefined],
    ["Tokyo Region", undefined],
    ["https://example.test", undefined],
  ];
  for (const [value, expected] of cases) {
    const label = JSON.stringify(value);
    const fake = makeFake({
      env: { MOMENT_CIRCLE_ENABLED: "true", SB_REGION: value },
      drawEvents: [],
    });
    const { lines } = await withLogs(async () => {
      for (
        const body of [
          { mode: "practice_circle_feed" },
          { mode: "practice_circle_thread", postKey: "nope" },
        ]
      ) {
        const response = await fake.handler(makeRequest(body));
        await response.text();
      }
    });
    const timings = eventsOf(lines, "practice_circle_timing");
    assertEquals(timings.length, 2, label);
    for (const timing of timings) {
      assertTimingShape(timing, TIMING_KEYS, [
        "user-1",
        "user@example.com",
        "test-token",
      ], label);
      assertEquals(timing.region, expected, label);
      assertEquals("region" in timing, expected !== undefined, label);
    }
  }
});
