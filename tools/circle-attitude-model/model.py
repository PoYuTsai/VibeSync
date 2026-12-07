# 生活圈「她怎麼回你的留言」機率表（docs/plans/2026-12-07-circle-her-attitude-spec.md 第 5 節）。
#
# 用法：python3 tools/circle-attitude-model/model.py
# 這支腳本只做算術，不打任何 API。規格第 5 節的表都由它算出；改任何一格時整張表一起重算。

TONES = ["cold", "normal", "warm", "hot"]

# 列：(回覆機率, 不回時改按讚的機率, {回法: 比例}, 回法上限)。比例加起來是 1。
ROWS = {
    "guarded":  (0.10, 0.10, {"cold": 1.0}, "cold"),
    "stranger": (0.35, 0.30, {"cold": 0.30, "normal": 0.70}, "normal"),
    "familiar": (0.50, 0.40, {"cold": 0.20, "normal": 0.65, "warm": 0.15}, "warm"),
    "frozen":   (0.15, 0.25, {"cold": 1.0}, "hot"),
    "cold":     (0.35, 0.35, {"cold": 0.60, "normal": 0.40}, "hot"),
    "neutral":  (0.60, 0.45, {"cold": 0.15, "normal": 0.60, "warm": 0.25}, "hot"),
    "warm":     (0.75, 0.55, {"cold": 0.05, "normal": 0.35, "warm": 0.45, "hot": 0.15}, "hot"),
    "hot":      (0.85, 0.60, {"normal": 0.15, "warm": 0.45, "hot": 0.40}, "hot"),
}
ROW_ZH = {
    "guarded": "有保留", "stranger": "陌生", "familiar": "眼熟",
    "frozen": "很冷（0–20）", "cold": "偏冷（21–40）", "neutral": "普通（41–60）",
    "warm": "熱絡（61–80）", "hot": "很熱絡（81–100）",
}
BANDS = ["frozen", "cold", "neutral", "warm", "hot"]
# 現在（main）的表，對照用。
CURRENT = {
    "陌生": (0.35, 0.30), "認識": (0.60, 0.45), "很熟": (0.75, 0.55), "有保留": (0.10, 0.10),
}
DEPTH = [1.0, 0.8, 0.6, 0.45, 0.3]  # circle_policy.ts 的 circleDepthFactor
WORKING = 0.6                         # circle_policy.ts 的 circleTimeFactor（她上班中）


def capped(tones, top):
    """回法上限：比 top 熱的那份併進 top。"""
    out = {t: 0.0 for t in TONES}
    limit = TONES.index(top)
    for t, share in tones.items():
        out[TONES[min(TONES.index(t), limit)]] += share
    return out


def outcome(row, depth=0, working=False, low_familiarity=False):
    reply, like_if_not, tones, top = ROWS[row]
    if low_familiarity and row in BANDS and TONES.index(top) > TONES.index("warm"):
        top = "warm"  # 有私訊溫度、熟悉度不到 40：最多稍微熱情
    p = reply * DEPTH[min(depth, 4)] * (WORKING if working else 1.0)
    tones = capped(tones, top)
    out = {"ignore": (1 - p) * (1 - like_if_not), "like": (1 - p) * like_if_not}
    for t in TONES:
        out[t] = p * tones[t]
    return out


def fmt(x):
    return "—" if x < 0.0005 else f"{x * 100:.0f}%"


def table(title, **kw):
    print(f"\n{title}")
    print("| 列 | 已讀不回 | 只按讚 | 冷回 | 一般 | 稍微熱情 | 熱情 | 回覆合計 |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- |")
    for row in ROWS:
        o = outcome(row, **kw)
        replied = sum(o[t] for t in TONES)
        cells = [fmt(o[k]) for k in ["ignore", "like", *TONES]]
        print(f"| {ROW_ZH[row]} | " + " | ".join(cells) + f" | {fmt(replied)} |")


def assert_not_colder(a, b):
    """b 比 a 熱：同一顆骰子的結果只會一樣或更熱（累積分布逐格不增加）。"""
    keys = ["ignore", "like", *TONES]
    oa, ob = outcome(a), outcome(b)
    ca = cb = 0.0
    for k in keys[:-1]:
        ca += oa[k]
        cb += ob[k]
        assert cb <= ca + 1e-9, (a, b, k)
    ta, tb = capped(ROWS[a][2], ROWS[a][3]), capped(ROWS[b][2], ROWS[b][3])
    sa = sb = 0.0
    for t in TONES[:-1]:
        sa += ta[t]
        sb += tb[t]
        assert sb <= sa + 1e-9, ("tone", a, b, t)


if __name__ == "__main__":
    for row, (_, _, tones, _) in ROWS.items():
        assert abs(sum(tones.values()) - 1) < 1e-9, row
    table("表一：第一則留言（分支深度 0、她沒在上班）")
    table("表二：她上班中（回覆機率乘 0.6，扣掉的那份改成按讚或不回）", working=True)
    table("表三：這條分支她已經回過 3 次（深度係數 0.45）", depth=3)
    table("表四：有私訊溫度、熟悉度不到 40（最多稍微熱情）", low_familiarity=True)
    print("\n對照：現在（main）的表")
    print("| 關係 | 已讀不回 | 只按讚 | 回覆 |")
    print("| --- | --- | --- | --- |")
    for name, (reply, like_if_not) in CURRENT.items():
        print(f"| {name} | {fmt((1 - reply) * (1 - like_if_not))} | "
              f"{fmt((1 - reply) * like_if_not)} | {fmt(reply)} |")
    for a, b in zip(BANDS, BANDS[1:]):
        assert_not_colder(a, b)
    assert_not_colder("stranger", "familiar")
    assert_not_colder("guarded", "stranger")
    print("\n檢查：越熱的列，同一顆骰子的結果不會變冷——通過。")
