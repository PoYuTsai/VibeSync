# 生活圈「她怎麼回你的留言」機率表（docs/plans/2026-12-07-circle-her-attitude-spec.md 第 5 節，第二版）。
#
# 用法：python3 tools/circle-attitude-model/model.py
# 這支腳本只做算術，不打任何 API。規格第 5 節的表都由它算出；改任何一格時整張表一起重算。
# 第二版（2026-12-08）：個性分三組、已讀不回降 10–20 個百分點、不禮貌時回嗆。

TONES = ["cold", "normal", "warm", "hot"]
GROUPS = ["slow", "middle", "outgoing"]
GROUP_ZH = {"slow": "慢熱", "middle": "一般", "outgoing": "外向"}

# persona → 個性組（practice_persona.ts 的五種 persona，各 20 位）。
PERSONA_GROUP = {
    "slow_worker": "slow",
    "cool_rational": "slow",
    "clear_boundaries": "middle",
    "playful_extrovert": "outgoing",
    "teasing_humor": "outgoing",
}
PERSONA_ZH = {
    "clear_boundaries": "邊界感強型",
    "teasing_humor": "幽默吐槽型",
    "playful_extrovert": "外向愛玩型",
    "cool_rational": "高冷理性型",
    "slow_worker": "慢熱上班族",
}
GROUP_WEIGHT = {
    g: sum(1 for v in PERSONA_GROUP.values() if v == g) / len(PERSONA_GROUP)
    for g in GROUPS
}

ROW_ZH = {
    "guarded": "有保留", "stranger": "陌生", "familiar": "眼熟",
    "frozen": "很冷（0–20）", "cold": "偏冷（21–40）", "neutral": "普通（41–60）",
    "warm": "熱絡（61–80）", "hot": "很熱絡（81–100）",
}
BANDS = ["frozen", "cold", "neutral", "warm", "hot"]

# 每一列、每一組：(回覆機率, 不回時改按讚的機率)。
P_L = {
    "guarded":  {"slow": (0.10, 0.10), "middle": (0.10, 0.10), "outgoing": (0.10, 0.10)},
    "stranger": {"slow": (0.38, 0.44), "middle": (0.45, 0.44), "outgoing": (0.54, 0.44)},
    "familiar": {"slow": (0.53, 0.58), "middle": (0.60, 0.62), "outgoing": (0.70, 0.66)},
    "frozen":   {"slow": (0.17, 0.36), "middle": (0.22, 0.37), "outgoing": (0.28, 0.39)},
    "cold":     {"slow": (0.38, 0.49), "middle": (0.45, 0.50), "outgoing": (0.55, 0.50)},
    "neutral":  {"slow": (0.65, 0.66), "middle": (0.72, 0.71), "outgoing": (0.80, 0.75)},
    "warm":     {"slow": (0.78, 0.73), "middle": (0.83, 0.76), "outgoing": (0.88, 0.79)},
    "hot":      {"slow": (0.88, 0.75), "middle": (0.91, 0.78), "outgoing": (0.93, 0.79)},
}

# 回的話怎麼回：(回法比例, 回法上限)。比例加起來是 1。三組共用，外向組的兩列例外。
TONES_BY_ROW = {
    "guarded":  ({"cold": 1.0}, "cold"),
    "stranger": ({"cold": 0.30, "normal": 0.70}, "normal"),
    "familiar": ({"cold": 0.20, "normal": 0.65, "warm": 0.15}, "warm"),
    "frozen":   ({"cold": 1.0}, "hot"),
    "cold":     ({"cold": 0.60, "normal": 0.40}, "hot"),
    "neutral":  ({"cold": 0.15, "normal": 0.60, "warm": 0.25}, "hot"),
    "warm":     ({"cold": 0.05, "normal": 0.35, "warm": 0.45, "hot": 0.15}, "hot"),
    "hot":      ({"normal": 0.15, "warm": 0.45, "hot": 0.40}, "hot"),
}
# 外向組願意跟不熟的人閒聊：沒有私訊溫度的兩列，最多到稍微熱情（5.5 的分寸照守）。
OUTGOING_TONES = {
    "stranger": ({"cold": 0.15, "normal": 0.60, "warm": 0.25}, "warm"),
    "familiar": ({"cold": 0.10, "normal": 0.55, "warm": 0.35}, "warm"),
}

# 第一版（2026-12-07）的表，對照用。
V1 = {
    "guarded": (0.10, 0.10), "stranger": (0.35, 0.30), "familiar": (0.50, 0.40),
    "frozen": (0.15, 0.25), "cold": (0.35, 0.35), "neutral": (0.60, 0.45),
    "warm": (0.75, 0.55), "hot": (0.85, 0.60),
}
# 現在（main）的表，對照用。
CURRENT = {
    "陌生": (0.35, 0.30), "認識": (0.60, 0.45), "很熟": (0.75, 0.55), "有保留": (0.10, 0.10),
}
DEPTH = [1.0, 0.8, 0.6, 0.45, 0.3]  # circle_policy.ts 的 circleDepthFactor
WORKING = 0.6                         # circle_policy.ts 的 circleTimeFactor（她上班中）

# 回嗆（5.6）：7 天內第一次不禮貌時回嗆的比例；第二次減半；第三次起不回。
CLAPBACK = {
    "保守": {"clear_boundaries": 0.50, "teasing_humor": 0.45, "playful_extrovert": 0.35,
            "cool_rational": 0.25, "slow_worker": 0.20},
    "建議": {"clear_boundaries": 0.75, "teasing_humor": 0.70, "playful_extrovert": 0.55,
            "cool_rational": 0.40, "slow_worker": 0.30},
    "積極": {"clear_boundaries": 0.90, "teasing_humor": 0.85, "playful_extrovert": 0.70,
            "cool_rational": 0.55, "slow_worker": 0.50},
}
REAL_WORLD_CONFRONT = 0.19  # Pew 2014：最近一次被騷擾時，約 19% 當面在網路上回應對方


def tones_for(row, group):
    if group == "outgoing" and row in OUTGOING_TONES:
        return OUTGOING_TONES[row]
    return TONES_BY_ROW[row]


def capped(tones, top):
    """回法上限：比 top 熱的那份併進 top。"""
    out = {t: 0.0 for t in TONES}
    limit = TONES.index(top)
    for t, share in tones.items():
        out[TONES[min(TONES.index(t), limit)]] += share
    return out


def outcome(row, group, depth=0, working=False, low_familiarity=False):
    reply, like_if_not = P_L[row][group]
    tones, top = tones_for(row, group)
    if low_familiarity and row in BANDS and TONES.index(top) > TONES.index("warm"):
        top = "warm"  # 有私訊溫度、熟悉度不到 40：最多稍微熱情
    p = reply * DEPTH[min(depth, 4)] * (WORKING if working else 1.0)
    tones = capped(tones, top)
    out = {"ignore": (1 - p) * (1 - like_if_not), "like": (1 - p) * like_if_not}
    for t in TONES:
        out[t] = p * tones[t]
    return out


def v1_ignore(row):
    reply, like_if_not = V1[row]
    return (1 - reply) * (1 - like_if_not)


def fmt(x):
    return "—" if x < 0.0005 else f"{x * 100:.0f}%"


def pct(x):
    return f"{x * 100:.0f}"


def detail_table(group, title, **kw):
    print(f"\n{title}")
    print("| 列 | 已讀不回 | 只按讚 | 冷回 | 一般 | 稍微熱情 | 熱情 | 回覆合計 |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- |")
    for row in P_L:
        o = outcome(row, group, **kw)
        replied = sum(o[t] for t in TONES)
        cells = [fmt(o[k]) for k in ["ignore", "like", *TONES]]
        print(f"| {ROW_ZH[row]} | " + " | ".join(cells) + f" | {fmt(replied)} |")


def triple_table(title, **kw):
    """每格是「已讀不回／只按讚／回覆」三個百分比。"""
    print(f"\n{title}")
    print("| 列 | " + " | ".join(GROUP_ZH[g] for g in GROUPS) + " |")
    print("| --- | " + " | ".join("---" for _ in GROUPS) + " |")
    for row in P_L:
        cells = []
        for g in GROUPS:
            o = outcome(row, g, **kw)
            replied = sum(o[t] for t in TONES)
            cells.append(f"{pct(o['ignore'])}／{pct(o['like'])}／{pct(replied)}")
        print(f"| {ROW_ZH[row]} | " + " | ".join(cells) + " |")


def compare_table():
    print("\n表零：已讀不回，第一版 → 第二版（第一則留言、她沒在上班；括號是少了幾個百分點）")
    print("| 列 | 第一版 | 慢熱 | 一般 | 外向 | 平均 |")
    print("| --- | --- | --- | --- | --- | --- |")
    for row in P_L:
        before = v1_ignore(row)
        cells = []
        avg = 0.0
        for g in GROUPS:
            after = outcome(row, g)["ignore"]
            avg += GROUP_WEIGHT[g] * after
            cells.append(f"{pct(after)}%（−{pct(before - after)}）" if before - after >= 0.005
                         else f"{pct(after)}%")
        drop = before - avg
        avg_cell = f"{pct(avg)}%（−{pct(drop)}）" if drop >= 0.005 else f"{pct(avg)}%"
        print(f"| {ROW_ZH[row]} | {pct(before)}% | " + " | ".join(cells) + f" | {avg_cell} |")


def reply_volume_table():
    print("\n表五：她回覆（要叫模型寫字）的比例，第一版 → 第二版平均（五種 persona 各 20 位）")
    print("| 列 | 第一版 | 第二版平均 | 多幾成 |")
    print("| --- | --- | --- | --- |")
    for row in P_L:
        before = V1[row][0]
        after = sum(GROUP_WEIGHT[g] * P_L[row][g][0] for g in GROUPS)
        print(f"| {ROW_ZH[row]} | {pct(before)}% | {after * 100:.1f}% | "
              f"{(after / before - 1) * 100:+.0f}% |")


def clapback_rate(persona, prior, option="建議"):
    """7 天內他在她貼文底下已經不禮貌或越界幾次（不含這一則）。"""
    first = CLAPBACK[option][persona]
    if prior <= 0:
        return first
    if prior == 1:
        return first / 2
    return 0.0


def clapback_tables():
    print("\n表六：不禮貌時回嗆的比例（7 天內第幾次；第三次起一律不回）")
    print("| persona | 組 | 第一次（保守／建議／積極） | 第二次（建議） | 第三次起 |")
    print("| --- | --- | --- | --- | --- |")
    for persona in CLAPBACK["建議"]:
        firsts = "／".join(pct(CLAPBACK[o][persona]) + "%" for o in CLAPBACK)
        print(f"| {PERSONA_ZH[persona]} | {GROUP_ZH[PERSONA_GROUP[persona]]} | {firsts} | "
              f"{pct(clapback_rate(persona, 1))}% | 0% |")
    avgs = "／".join(
        pct(sum(CLAPBACK[o].values()) / len(CLAPBACK[o])) + "%" for o in CLAPBACK)
    second = sum(clapback_rate(p, 1) for p in CLAPBACK["建議"]) / len(CLAPBACK["建議"])
    print(f"| 平均 | — | {avgs} | {pct(second)}% | 0% |")
    print(f"\n（對照：Pew 2014，最近一次被騷擾時約 {pct(REAL_WORLD_CONFRONT)}% 在網路上直接回應對方。）")

    print("\n表七：陌生網友第一次不禮貌，她實際回嗆的比例（建議值）")
    print("| persona | 粗話／歧視字眼（送出時就認得出來） | 沒有粗話的不禮貌（決策閘說要回、模型才看得到） |")
    print("| --- | --- | --- |")
    for persona in CLAPBACK["建議"]:
        rate = clapback_rate(persona, 0)
        p = P_L["stranger"][PERSONA_GROUP[persona]][0]
        print(f"| {PERSONA_ZH[persona]} | {pct(rate)}% | {pct(p * rate)}% |")


def assert_seedwise(a, b, label):
    """b 不比 a 冷：回覆機率與按讚機率都不比 a 小，回法的累積比例逐格不比 a 大。
    兩顆骰子（回不回、按不按讚）與回法那顆都共用時，每一顆種子的結果只會一樣或更熱。"""
    (pa, la, ta), (pb, lb, tb) = a, b
    assert pb >= pa - 1e-12 and lb >= la - 1e-12, (label, a[:2], b[:2])
    sa = sb = 0.0
    for t in TONES[:-1]:
        sa += ta[t]
        sb += tb[t]
        assert sb <= sa + 1e-9, ("tone", label, t)


def spec(row, group):
    p, l = P_L[row][group]
    tones, top = tones_for(row, group)
    return (p, l, capped(tones, top))


def v1_spec(row):
    p, l = V1[row]
    tones, top = TONES_BY_ROW[row]
    return (p, l, capped(tones, top))


def run_checks():
    for row in P_L:
        for g in GROUPS:
            tones, _ = tones_for(row, g)
            assert abs(sum(tones.values()) - 1) < 1e-9, (row, g)
    for g in GROUPS:
        for a, b in zip(BANDS, BANDS[1:]):
            assert_seedwise(spec(a, g), spec(b, g), (g, a, b))
        assert_seedwise(spec("guarded", g), spec("stranger", g), (g, "guarded"))
        assert_seedwise(spec("stranger", g), spec("familiar", g), (g, "familiar"))
    for row in P_L:
        for a, b in zip(GROUPS, GROUPS[1:]):
            assert_seedwise(spec(row, a), spec(row, b), (row, a, b))
        for g in GROUPS:
            assert_seedwise(v1_spec(row), spec(row, g), (row, "v1", g))
    # 有保留不分個性、跟第一版一樣（邊界感）。
    for g in GROUPS:
        assert P_L["guarded"][g] == V1["guarded"], g
    # 已讀不回：第一版 20% 以上的列，每一組少 10–20 個百分點；不到 20% 的列至少減半左右。
    for row in P_L:
        if row == "guarded":
            continue
        before = v1_ignore(row)
        for g in GROUPS:
            after = outcome(row, g)["ignore"]
            if before >= 0.20:
                assert 0.10 - 1e-9 <= before - after <= 0.20 + 1e-9, (row, g, before, after)
            else:
                assert after <= before * 0.55, (row, g, before, after)
    # 有私訊溫度、熟悉度不到 40：熱情那份併進稍微熱情，回覆合計不變。
    for g in GROUPS:
        for row in BANDS:
            a, b = outcome(row, g), outcome(row, g, low_familiarity=True)
            assert b["hot"] == 0, (row, g)
            assert abs(a["warm"] + a["hot"] - b["warm"]) < 1e-12, (row, g)
            assert abs(sum(a[t] for t in TONES) - sum(b[t] for t in TONES)) < 1e-12, (row, g)
    # 回嗆：第二次減半、第三次起 0；保守 ≤ 建議 ≤ 積極。
    for option, rates in CLAPBACK.items():
        for persona, r in rates.items():
            assert 0 < r <= 1, (option, persona)
            assert clapback_rate(persona, 1, option) == r / 2
            assert clapback_rate(persona, 2, option) == 0
            assert clapback_rate(persona, 5, option) == 0
    for persona in PERSONA_GROUP:
        assert CLAPBACK["保守"][persona] <= CLAPBACK["建議"][persona] <= CLAPBACK["積極"][persona]
        for option in CLAPBACK:
            assert persona in CLAPBACK[option], (option, persona)


if __name__ == "__main__":
    run_checks()
    print("個性分組：" + "；".join(
        f"{GROUP_ZH[g]}＝" + "、".join(PERSONA_ZH[p] for p, v in PERSONA_GROUP.items() if v == g)
        + f"（{pct(GROUP_WEIGHT[g])}% 的她）" for g in GROUPS))
    compare_table()
    for g in GROUPS:
        detail_table(g, f"表一（{GROUP_ZH[g]}）：第一則留言（分支深度 0、她沒在上班）")
    triple_table("表二：她上班中（每格：已讀不回／只按讚／回覆，%）", working=True)
    triple_table("表三：這條分支她已經回過 3 次（每格：已讀不回／只按讚／回覆，%）", depth=3)
    reply_volume_table()
    clapback_tables()
    print("\n對照：現在（main）的表")
    print("| 關係 | 已讀不回 | 只按讚 | 回覆 |")
    print("| --- | --- | --- | --- |")
    for name, (reply, like_if_not) in CURRENT.items():
        print(f"| {name} | {fmt((1 - reply) * (1 - like_if_not))} | "
              f"{fmt((1 - reply) * like_if_not)} | {fmt(reply)} |")
    print("\n檢查：同一顆骰子，越熱的列、越外向的組、第二版比第一版，結果都不會變冷；"
          "有保留不變；已讀不回每組少 10–20 個百分點；熟悉度上限只把熱情併進稍微熱情；回嗆的階梯——通過。")
