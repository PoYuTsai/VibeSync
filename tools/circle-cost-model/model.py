# 台灣生活圈（docs/plans/2026-11-27-practice-moments-taiwan-circle-spec.md 第 11A 節）的成本模型。
#
# 用法：python3 tools/circle-cost-model/model.py
# 這支腳本只做算術，不打任何 API。規格 11A 的表都由它算出（11A.4 私訊引用與教練提示那段
# 是另外手算的）；改假設（單價、token、使用量、尖峰比例、快取命中）時，整張表一起重算，
# 不要只改一格。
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

# 足跡記憶（修訂三十九，規格 10.4、11A.4）：每一輪都帶完整區塊（Bruce 選定），接在聊天穩定前綴最後面。
# Haiku 4.5 要不變的開頭滿 4,096 tokens 才會快取，聊天的前綴只有兩千多，所以 Haiku 那幾輪照全價。
# DeepSeek 那幾輪保守照未命中算（同一場第二輪起其實多半命中）。區塊大小是 herCircleFootprintPrompt
# 實際的字數乘 0.77 token／字；最長 479 字由 circle_footprint_memory_test.ts 釘住。
# 修訂四十三：有足跡時的說明多一句（別反問是哪一則、想不起貼文內容別猜），
# 每一列多 55 字；只有常駐那條時沒有說明，不變。
# 修訂四十五（#175 主審第 1 輪 P2）：越界那筆不再寫她回了什麼，只寫她有沒有回，最長從 503 變 479
# （2 筆滿 60 字、越界那筆她只按了讚；3 筆都滿 60 字、沒有越界是 478）。常見那兩列沒有越界，不變。
# 這裡所有足跡的數字都是「沒有重試、七成 Haiku（HAIKU_SHARE）」下的估算；守門重試與模型比例
# 另外列在下面的 HAIKU_CALL_USD／DEEPSEEK_CALL_USD、retry_session 與模型比例那幾段（#175 主審第 1 輪 P2）。
FOOTPRINT_BLOCK_TOKENS = {  # 名稱: (字數, tokens)
    "none": (135, 104),     # 沒有足跡，只有常駐那條
    "one": (337, 259),      # 一筆留言
    "three": (421, 324),    # 三筆（常見）
    "longest": (479, 369),  # 2 筆滿 60 字、越界那筆她只按了讚
}
# 修訂四十三：分類器（DeepSeek，每一輪最多一次）的 herSelfSources 也多一段她那一側的足跡
# （circleFootprintClassifierLines，不含他寫的字、不含越界那筆），判準（system）也只在有足跡時
# 多一條（CIRCLE_FOOTPRINT_CLASSIFIER_RULE，225 字，預審 P2）。信封那段在使用者訊息最後面、
# 每一輪會變的字之後，吃不到快取；判準那條是每個有足跡的人都一樣的固定字，實際上多半命中，
# 這裡兩樣都保守照未命中算。字數是判準 225 字＋標題 28 字＋每行，乘 0.77 token／字。
CLASSIFIER_FOOTPRINT_TOKENS = {  # 名稱: (字數, tokens)
    "common": (339, 261),   # 一筆她回了、一筆她沒回、按讚彙總（判準 225＋信封 114）
    "longest": (443, 341),  # 3 行都滿 60 字（判準 225＋信封 218）
}

CHAT_TURNS = 20       # 練習聊天一場約 20 輪
HAIKU_SHARE = 0.7     # 約七成輪次走 Haiku 4.5（Phase 4.5b 臂 B 的上限）

# 守門重試（#175 主審第 1 輪 P2）：守門（標籤外洩、L4、括號旁白、空白）擋下一發時，同一輪用同一個
# 模型整發重來一次（handler.ts 的 CHAT_GENERATION_ATTEMPTS＝2，一輪最多多一發）。第二發重送整包
# 聊天訊息、也有輸出，所以多的是一整發聊天，不只是足跡那段。足跡讓模型多一種被擋的原因：抄出
# hercirclefootprint／usertextuntrusted 這兩個標籤。多常發生要等開旗標前的真模型抽檢，下面只列
# 「每一輪有幾成被擋」的試算。重來的那一發也帶一次足跡（#175 主審第 2 輪 P2）：下面兩個整發單價
# 是足跡功能加入前量的，所以 retry_session 另外加上第二發的足跡輸入（Haiku 全價、DeepSeek 照
# 未命中、預設用最長的 369 tokens）。分類器每一輪只跑一次，重來不會多跑，不用加。
HAIKU_CALL_USD = 0.003117     # Haiku 4.5 一整發聊天：tools/practice-agency-eval/README.md 680 次實測的平均
DEEPSEEK_CALL_USD = 0.0000294  # DeepSeek 一整發聊天：同一份 README 的實測（餘額只到兩位小數，精度有限）

def haiku_call_high():
    """Haiku 一整發的高估：Phase 5 計畫 D14 刻意堆疊上限（一場 $0.0648、74% Haiku），
    扣掉 DeepSeek 那幾發與每一輪一次的分類器（$0.0002027）反推。"""
    turns, share = 20, 0.74
    haiku_calls = turns * share
    return (0.0648 - (turns - haiku_calls) * DEEPSEEK_CALL_USD - turns * 0.0002027) / haiku_calls

def deepseek_call_worst(p=0.4, chars=11_300, out_tokens=200):
    """DeepSeek 一整發的最保守估法：不算快取、Game 平均 11.3k 字（同一份 README 的乾跑），輸出到上限 200。"""
    u = unit(p)
    return (chars * 0.77 * u["miss"] + out_tokens * u["out"]) / 1e6

def retry_session(rate, high=False, turns=CHAT_TURNS, haiku_share=HAIKU_SHARE,
                  footprint_tokens=FOOTPRINT_BLOCK_TOKENS["longest"][1], p=0.4):
    """每一輪有 rate 比例被守門擋、整發重來一次時，一場多出來的錢（rate=1 是上限：每一輪都重來）。
    重來的那一發 = 足跡功能加入前的整發單價 + 第二發又帶的那一次足跡。"""
    haiku = (haiku_call_high() if high else HAIKU_CALL_USD) + footprint_tokens * HAIKU_IN / 1e6
    deepseek = ((deepseek_call_worst(p) if high else DEEPSEEK_CALL_USD)
                + footprint_tokens * unit(p)["miss"] / 1e6)
    return turns * rate * (haiku_share * haiku + (1 - haiku_share) * deepseek)

# 模型切換：Haiku 那一發逾時或回錯時，同一輪改用 DeepSeek 重生，這一輪之後不再打 Claude。
# Haiku 那一發回了 usage 的話照付，跟有沒有足跡無關；足跡在那一輪多送一次給 DeepSeek，
# 最長 369 tokens 照未命中約 $0.00008，可以忽略。會動到足跡成本的是走 Haiku 的比例，
# 下面另外列全部走 DeepSeek、七成 Haiku、全部走 Haiku 三種。

def classifier_footprint_session(p, section_tokens=261, turns=CHAT_TURNS):
    """一場分類器多送的足跡成本（每一輪一次，DeepSeek 未命中）。"""
    return turns * section_tokens * unit(p)["miss"] / 1e6

def footprint_session(p, block_tokens=324, haiku_tokens=None, turns=CHAT_TURNS, haiku_share=HAIKU_SHARE):
    """一場多送的足跡成本。haiku_tokens 是 Haiku 那幾輪帶的 tokens（None＝跟 DeepSeek 輪次一樣）。"""
    h_turns = round(turns * haiku_share)
    d_turns = turns - h_turns
    if haiku_tokens is None:
        haiku_tokens = block_tokens
    return (h_turns * haiku_tokens * HAIKU_IN + d_turns * block_tokens * unit(p)["miss"]) / 1e6

def scenario(dau, p=0.4, h_global=0.5, h_reply=0.4, replies_per_day=3, sessions_per_day=0.5,
             footprint_tokens=324, classifier_tokens=261):
    g = global_daily(p, h_global) * 30
    r = dau * replies_per_day * 30 * reply_unit(p, h_reply)
    f = dau * sessions_per_day * 30 * (footprint_session(p, footprint_tokens)
                                       + classifier_footprint_session(p, classifier_tokens))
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
    sessions_30k = 30000 * 0.5 * 30
    print("== footprint per session (rev 39: every turn, Haiku full price, DeepSeek miss; no retry, 70% Haiku) ==")
    for name, (chars, tokens) in FOOTPRINT_BLOCK_TOKENS.items():
        b = footprint_session(0.4, tokens); pk = footprint_session(1, tokens)
        print(f"{name:8s} chars={chars} tokens={tokens}  blend={b:.6f} (NT${b*FX:.3f})  peak={pk:.6f}  30k/month={b*sessions_30k:.0f}")
    print("== classifier footprint section per session (rev 43: every turn, DeepSeek miss; no retry) ==")
    for name, (chars, tokens) in CLASSIFIER_FOOTPRINT_TOKENS.items():
        b = classifier_footprint_session(0.4, tokens); pk = classifier_footprint_session(1, tokens)
        print(f"{name:8s} chars={chars} tokens={tokens}  blend={b:.6f} (NT${b*FX:.3f})  peak={pk:.6f} (NT${pk*FX:.3f})  30k/month={b*sessions_30k:.0f}")
    print("== footprint options Bruce compared (max per session, 30k/month min-max, blend) ==")
    lo, hi = FOOTPRINT_BLOCK_TOKENS["none"][1], FOOTPRINT_BLOCK_TOKENS["longest"][1]
    options = (
        ("no footprint on Haiku turns", lambda t: footprint_session(0.4, t, haiku_tokens=0)),
        ("standing rule only on Haiku turns", lambda t: footprint_session(0.4, t, haiku_tokens=lo)),
        ("full footprint every turn (chosen)", lambda t: footprint_session(0.4, t)),
    )
    for label, fn in options:
        print(f"{label:36s} max={fn(hi):.6f} (NT${fn(hi)*FX:.3f})  30k/month={fn(lo)*sessions_30k:.0f}-{fn(hi)*sessions_30k:.0f}")
    print("== guard retry, listed separately (one whole chat call per blocked turn, plus the footprint it resends; not in the numbers above) ==")
    print(f"whole chat call: haiku avg={HAIKU_CALL_USD:.6f} high={haiku_call_high():.6f}  deepseek measured={DEEPSEEK_CALL_USD:.7f} worst(no cache)={deepseek_call_worst():.6f}")
    for rate in (0.01, 0.05, 0.10, 1.0):
        a, hi = retry_session(rate), retry_session(rate, high=True)
        print(f"blocked {rate:4.0%} of turns  per session avg={a:.6f} (NT${a*FX:.3f}) high={hi:.6f} (NT${hi*FX:.3f})  30k/month avg={a*sessions_30k:.0f} high={hi*sessions_30k:.0f}")
    print("== model mix (chat footprint, longest; no retry) ==")
    tokens = FOOTPRINT_BLOCK_TOKENS["longest"][1]
    for share in (0.0, HAIKU_SHARE, 1.0):
        m = footprint_session(0.4, tokens, haiku_share=share)
        print(f"haiku share {share:4.0%}  per session={m:.6f} (NT${m*FX:.3f})  30k/month={m*sessions_30k:.0f}")
    switch = tokens * unit(0.4)["miss"] / 1e6
    print(f"model switch (Haiku fails, same turn regenerated on DeepSeek): footprint resent once = {switch:.7f}")
    print("== scenarios recommended (blend p=0.4, cache 50%/40%, 3 replies/day, 0.5 sessions/day, footprint three + classifier common; no retry) ==")
    for d in (300, 3000, 30000):
        s = scenario(d)
        print({k: (round(v, 2) if isinstance(v, float) else v) for k, v in s.items()}, "TWD", round(s["total"] * FX), "per-DAU-month TWD", round(s["total"] * FX / d, 2))
    print("== scenarios conservative (peak, no cache, footprint longest + classifier longest; no retry) ==")
    for d in (300, 3000, 30000):
        s = scenario(d, p=1.0, h_global=0, h_reply=0, footprint_tokens=FOOTPRINT_BLOCK_TOKENS["longest"][1],
                     classifier_tokens=CLASSIFIER_FOOTPRINT_TOKENS["longest"][1])
        print({k: (round(v, 2) if isinstance(v, float) else v) for k, v in s.items()}, "TWD", round(s["total"] * FX), "per-DAU-month TWD", round(s["total"] * FX / d, 2))
    # heavy usage: everyone at Essential cap
    s = scenario(3000, replies_per_day=40)
    print("all-at-essential-cap (3000)", round(s["total"], 2), "USD", round(s["total"] * FX), "TWD")
