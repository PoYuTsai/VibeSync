# 台灣生活圈（docs/plans/2026-11-27-practice-moments-taiwan-circle-spec.md 第 11A 節）的成本模型。
#
# 用法：python3 tools/circle-cost-model/model.py
# 這支腳本只做算術，不打任何 API。規格 11A 的每一張表都由它算出；改假設（單價、token、
# 使用量、尖峰比例、快取命中）時，整張表一起重算，不要只改一格。
#
# 單價：deepseek-flash（V4.1-Flash）取 2026-11 第三方價格頁的一致數字（官方頁當時無法直接開啟），
# Haiku 4.5 取 supabase/functions/_shared/model_pricing.ts。開工前要在 DeepSeek 主控台核對。
# Cost model for the Taiwan-circle feed spec. All money in USD unless noted.
FX = 33.0  # TWD per USD (late-Nov 2026 ~32.9)
PRICE = {  # deepseek-flash (V4.1-Flash), USD per 1M tokens, third-party consensus Nov 2026
    "off":  {"miss": 0.15, "hit": 0.003, "out": 0.60},
    "peak": {"miss": 0.30, "hit": 0.006, "out": 1.20},
}
HAIKU_IN = 1.0  # USD/M input (repo _shared/model_pricing.ts)

def unit(p_peak):
    o, k = PRICE["off"], PRICE["peak"]
    return {x: (1 - p_peak) * o[x] + p_peak * k[x] for x in o}

def call_cost(tin, tout, p_peak, hit_share):
    u = unit(p_peak)
    return (tin * ((1 - hit_share) * u["miss"] + hit_share * u["hit"]) + tout * u["out"]) / 1e6

CALLS = {  # (input tokens, output tokens)
    "post_normal": (1300, 100), "post_long": (1300, 260),
    "thread_avg": (1600, 400), "thread_hot": (1800, 700),
    "review": (900, 40), "reply": (1300, 60), "girl_post": (1050, 70),
}

def mix_post(p, h):
    return 0.85 * call_cost(*CALLS["post_normal"], p, h) + 0.15 * call_cost(*CALLS["post_long"], p, h)

def mix_thread(p, h):
    return 0.8 * call_cost(*CALLS["thread_avg"], p, h) + 0.2 * call_cost(*CALLS["thread_hot"], p, h)

def global_daily(p, h, posts=50, threads=143, reviews=45):  # 修訂三：路人 40＋城市 4 則／天
    return posts * mix_post(p, h) + threads * mix_thread(p, h) + reviews * call_cost(*CALLS["review"], p, h)

def worst_global_daily(p):
    # ledger caps, every call worst-sized, no cache
    # 修訂三帳本上限：貼文 132（44×3）、留言串 400、審稿 200
    return (132 * call_cost(*CALLS["post_long"], p, 0) + 400 * call_cost(*CALLS["thread_hot"], p, 0)
            + 200 * call_cost(*CALLS["review"], p, 0))

def reply_unit(p, h, review_share=0.25):
    return call_cost(*CALLS["reply"], p, h) + review_share * call_cost(*CALLS["review"], p, h)

def footprint_session(p, extra_tokens=150, turns=20, haiku_share=0.7):
    ds_in = unit(p)["miss"]
    return extra_tokens * turns * (haiku_share * HAIKU_IN + (1 - haiku_share) * ds_in) / 1e6

def scenario(dau, p=0.4, h_global=0.5, h_reply=0.4, replies_per_day=3, sessions_per_day=0.5):
    g = global_daily(p, h_global) * 30
    r = dau * replies_per_day * 30 * reply_unit(p, h_reply)
    f = dau * sessions_per_day * 30 * footprint_session(p)
    inv = dau * 18 * 30  # 修訂三：7 天窗，少了一直往下載
    edge = max(0, inv - 2_000_000) / 1e6 * 2.0
    egress_gb = dau * 0.15e-3 * 30  # 修訂三：150 KB/day
    storage_gb = dau * 90e-6 + 0.014  # 修訂三：全域保留 30 天
    return {"dau": dau, "global": g, "replies": r, "footprint": f, "edge": edge,
            "invocations_m": inv / 1e6, "egress_gb": egress_gb, "storage_gb": storage_gb,
            "total": g + r + f + edge}

if __name__ == "__main__":
    print("== per-call cost (USD) ==")
    for name, (tin, tout) in CALLS.items():
        row = [call_cost(tin, tout, p, 0) for p in (0, 0.4, 1)]
        print(f"{name:12s} in={tin:5d} out={tout:4d}  off={row[0]:.6f} blend={row[1]:.6f} peak={row[2]:.6f}  cached50%_blend={call_cost(tin, tout, 0.4, 0.5):.6f}")
    print("post mix blend nocache", round(mix_post(0.4, 0), 6), "thread mix blend nocache", round(mix_thread(0.4, 0), 6))
    print("== global daily ==")
    for label, p, h in (("off,nocache", 0, 0), ("blend,nocache", 0.4, 0), ("blend,cache50", 0.4, 0.5), ("peak,nocache", 1, 0)):
        d = global_daily(p, h)
        print(f"{label:14s} daily={d:.4f} monthly={d*30:.2f} USD = NT${d*30*FX:.0f}")
    for p in (0.4, 1):
        w = worst_global_daily(p)
        print(f"worst caps p={p}: daily={w:.3f} monthly={w*30:.2f} USD = NT${w*30*FX:.0f}")
    print("== per-reply unit ==")
    for label, p, h in (("blend,nocache", 0.4, 0), ("blend,cache40", 0.4, 0.4), ("peak,nocache", 1, 0)):
        print(f"{label:14s} reply_unit={reply_unit(p, h):.6f}")
    print("== per-user monthly reply cost by daily reply calls (blend, nocache / peak nocache) ==")
    for n in (1, 3, 5, 20, 40, 60):
        b = n * 30 * reply_unit(0.4, 0); pk = n * 30 * reply_unit(1, 0)
        print(f"{n:3d}/day  blend={b:.3f} USD (NT${b*FX:.1f})  peak={pk:.3f} USD (NT${pk*FX:.1f})")
    print("== footprint per session ==", round(footprint_session(0.4), 5), "peak", round(footprint_session(1), 5))
    print("== scenarios (blend p=0.4, cache 50%/40%, 3 replies/day, 0.5 sessions/day) ==")
    for d in (300, 3000, 30000):
        s = scenario(d)
        print({k: (round(v, 2) if isinstance(v, float) else v) for k, v in s.items()}, "TWD", round(s["total"] * FX))
    print("== scenarios conservative (peak, no cache) ==")
    for d in (300, 3000, 30000):
        s = scenario(d, p=1.0, h_global=0, h_reply=0)
        print({k: (round(v, 2) if isinstance(v, float) else v) for k, v in s.items()}, "TWD", round(s["total"] * FX))

def footprint_session_cached(p, extra_tokens=150, turns=20, haiku_share=0.7):
    # Haiku: first Haiku turn writes cache (1.25x), later Haiku turns read (0.1x); DeepSeek turns hit disk cache.
    h_turns = round(turns * haiku_share)
    d_turns = turns - h_turns
    haiku = extra_tokens * (1.25 * HAIKU_IN + max(0, h_turns - 1) * 0.1 * HAIKU_IN) / 1e6
    ds = extra_tokens * (unit(p)["miss"] + max(0, d_turns - 1) * unit(p)["hit"]) / 1e6
    return haiku + ds

def scenario2(dau, p=0.4, h_global=0.5, h_reply=0.4, replies_per_day=3, sessions_per_day=0.5, cached_fp=True):
    s = scenario(dau, p, h_global, h_reply, replies_per_day, sessions_per_day)
    fp_unit = footprint_session_cached(p) if cached_fp else footprint_session(p)
    s["footprint"] = dau * sessions_per_day * 30 * fp_unit
    s["total"] = s["global"] + s["replies"] + s["footprint"] + s["edge"]
    return s

if __name__ == "__main__":
    print("footprint cached per session", round(footprint_session_cached(0.4), 6))
    for d in (300, 3000, 30000):
        s = scenario2(d)
        print("recommended", {k: (round(v, 2) if isinstance(v, float) else v) for k, v in s.items()}, "TWD", round(s["total"] * FX), "per-DAU-month TWD", round(s["total"] * FX / d, 2))
    for d in (300, 3000, 30000):
        s = scenario2(d, p=1.0, h_global=0, h_reply=0, cached_fp=False)
        print("conservative", {k: (round(v, 2) if isinstance(v, float) else v) for k, v in s.items()}, "TWD", round(s["total"] * FX), "per-DAU-month TWD", round(s["total"] * FX / d, 2))
    # heavy usage: everyone at Essential cap
    for d in (3000,):
        s = scenario2(d, replies_per_day=40)
        print("all-at-essential-cap", round(s["total"], 2), "USD", round(s["total"] * FX), "TWD")
