"""第 2、3 輪盲選的標記對回 records.json 的工作單（#127 規格第 1 節「查」）。不呼叫模型、只讀檔、只印 markdown。

用法（repo 根目錄）：
  python3 -I tools/v3-card-variety-blackbox/review/records_check.py <資料夾> <標記檔>
<資料夾> 裡要有 r2-r1/records.json、r2-r1-sheet/key.json、r3-r1/records.json、r3-r1-sheet/key.json（Eric 電腦上 out/ 的
檔案，2026-12-01 放在分支 data/reply-card-r2-r3）。
<標記檔> 是純文字：一行一份表，「表代碼 打勾 號碼… 尷尬 號碼…」（Bruce 在 PR #125 的留言），其他行不看。
docs/reviews/2026-12-01-reply-card-phase3-records-check.md 的附錄就是這個格式，可以直接拿那份文件當標記檔。

「現在這一版」跟 11/27 研究一樣是第 2 輪新版加第 3 輪兩版；「第 2 輪對照版」是研究「舊版那批」裡唯一有 records 的部分。
兩版產出一字不差、盲選表上合成一列的卡算一張。混進去量前後一不一致的舊卡不算進尷尬率。
"""
import collections
import json
import re
import sys

ROOT, LABEL_FILE = sys.argv[1], sys.argv[2]

HER_MOVE_ZH = {
    "daily_life": "生活", "emotion": "情緒", "high_point": "高點", "laugh_ending": "大笑收尾",
    "teasing": "調侃", "testing": "試探", "serious_question": "認真問", "asks_about_him": "問他的事",
    "asks_his_opinion": "問他意見", "open_window": "開窗", "braking": "煞車",
}
# 刀 2 留下帶張力的局面（rules.ts JOKE_GATE_MOVES）。B19、B24、B25 records 沒有記，算不到。
JOKE_GATE = {"teasing", "testing", "laugh_ending"}
ROUNDS = (("r2-r1", 2), ("r3-r1", 3))


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def zh(move):
    return HER_MOVE_ZH.get(move, move)


labels = {}
with open(LABEL_FILE, encoding="utf-8") as f:
    for line in f:
        m = re.match(r"^\s*([0-9A-F]{8}) 打勾((?: \d+)*) 尷尬((?: \d+)*)\s*$", line)
        if not m:
            continue
        code = m.group(1)
        if code in labels:
            raise SystemExit(f"{code} 出現兩次")
        marks = {int(n): "ok" for n in m.group(2).split()}
        for n in m.group(3).split():
            if int(n) in marks:
                raise SystemExit(f"{code} 第 {n} 張同時打勾又尷尬")
            marks[int(n)] = "awk"
        labels[code] = marks

cards = []
old_same = old_diff = 0
mismatch = []
merged = []  # 兩版產出一字不差、盲選表上合成一列的卡：工作單照第一個來源算
rounds = {}
for tag, rnd in ROUNDS:
    key = load(f"{ROOT}/{tag}-sheet/key.json")
    recs = {r["id"]: r for r in load(f"{ROOT}/{tag}/records.json")}
    rounds[rnd] = {"key": key, "recs": recs}
    codes = [s["code"] for s in key["sheets"]]
    for code in codes:
        if code not in labels:
            raise SystemExit(f"標記檔裡沒有 {code}")
        listed = {row["n"] for row in key["rows"] if codes[row["part"] - 1] == code}
        if set(labels[code]) - listed:
            raise SystemExit(f"{code} 標了表上沒有的號碼 {sorted(set(labels[code]) - listed)}")
    for row in key["rows"]:
        label = labels[codes[row["part"] - 1]].get(row["n"], "none")
        if not row["sources"]:
            before = {"打勾": "ok", "尷尬": "awk"}.get(row["old"]["label"], "none")
            old_same += before == label
            old_diff += before != label
            continue
        joined = []
        for src in row["sources"]:
            rec = recs[f'{row["caseId"]}__{src["arm"]}__{row["repeat"]}']
            spec = rec["specs"][src["slot"] - 1]
            card = rec["cards"][src["slot"] - 1]
            if (card["slot"], spec["task"], spec.get("direction"), card["messages"]) != (
                src["slot"], src["task"], src.get("direction"), row["messages"]
            ):
                mismatch.append(f'{tag} part {row["part"]} n {row["n"]}')
            joined.append((src["arm"], rec, spec))
        arms = {arm for arm, _, _ in joined}
        if len(joined) > 1:
            merged.append((rnd, row, label, joined))
        _, rec, spec = joined[0]
        cards.append({
            "round": rnd, "case": row["caseId"], "repeat": row["repeat"], "arms": arms,
            "cur": rnd == 3 or key["next"] in arms, "label": label,
            "task": spec["task"], "direction": spec.get("direction"), "qb": spec["questionBudget"],
            "push": spec["push"], "sweetShort": spec.get("sweetShort") is True,
            "herMove": rec["herMove"], "light": rec["light"], "messages": row["messages"], "n": len(rec["cards"]),
        })
if mismatch:
    raise SystemExit(f"盲選表跟 records 對不上：{mismatch[:5]}")

cur = [c for c in cards if c["cur"]]
base = [c for c in cards if not c["cur"]]


def rate(cs):
    n = len(cs)
    if not n:
        return "—"
    awk = sum(c["label"] == "awk" for c in cs)
    ok = sum(c["label"] == "ok" for c in cs)
    return f"{n}・{awk / n:.0%}・{ok / n:.0%}"


def table(title, keyf, order=None):
    print(f"\n### {title}\n")
    print("| | 現在這一版 | 第 2 輪對照版 |")
    print("|---|---|---|")
    keys = order or sorted({keyf(c) for c in cards}, key=lambda k: (-sum(keyf(c) == k for c in cur), k))
    for k in keys:
        print(f"| {k} | {rate([c for c in cur if keyf(c) == k])} | {rate([c for c in base if keyf(c) == k])} |")


print("## 0. 對帳\n")
print(f"- 盲選表 {sum(len(r['key']['rows']) for r in rounds.values())} 列：新卡 {len(cards)} 列、混進去的舊卡 {old_same + old_diff} 列。"
      "新卡全部對回 records 的工作單（任務、走向、卡片文字），對不上 0 列。")
print(f"- 現在這一版 {rate(cur)}（張數・尷尬・打勾）；第 2 輪對照版 {rate(base)}。")
for rnd, data in rounds.items():
    key = data["key"]
    for name, arm in (("對照版", key["base"]), ("新版", key["next"])):
        cs = [c for c in cards if c["round"] == rnd and c["arms"] == {arm}]
        print(f"- 第 {rnd} 輪{name} `{arm}`：{rate(cs)}")
    print(f"- 第 {rnd} 輪兩版一字不差合成一列：{sum(1 for c in cards if c['round'] == rnd and len(c['arms']) > 1)} 張")
print(f"- 混進去的舊卡：跟以前標得一樣 {old_same}、不一樣 {old_diff}（不算進上面）。")
for rnd, row, label, joined in merged:
    specs = "；".join(
        f"{'對照版' if arm == rounds[rnd]['key']['base'] else '新版'} {spec['task']}"
        f"{'／' + spec['direction'] if spec.get('direction') else ''}{'＋甜話短回' if spec.get('sweetShort') else ''}"
        for arm, _, spec in joined
    )
    shown = {"ok": "打勾", "awk": "尷尬", "none": "沒標"}[label]
    first = "對照版" if joined[0][0] == rounds[rnd]["key"]["base"] else "新版"
    print(f"- 合成一列的卡：第 {rnd} 輪 {row['caseId']}「{' / '.join(row['messages'])}」（{shown}），兩版工作單是 {specs}；"
          f"表裡照第一個（{first}）算。")

print("\n## 1. 每題的讀局面標記（每次跑）\n")
print("records 只記 `light`、`herMove` 與工作單；`herMoodBad`、`inviteReadiness`、`matchedEntries`、兩段式的 `establishedCouple`、")
print("`herAffection`、`herHappyShare` 沒有記。甜話短回成立代表那次 `herAffection` 是 true、她那句甜話被標成撒嬌。\n")
print("| 題 | 跑幾次 | 燈 | herMove | 一組幾張（×次） | 推進卡（幾次加起來） | 甜話短回成立（次） | 有帶張力（次） | 現在這一版 |")
print("|---|---|---|---|---|---|---|---|---|")
runs = collections.defaultdict(list)  # 題 → 每次跑的紀錄，依輪、對照版先、第幾次排好
for rnd, data in rounds.items():
    order = [data["key"]["base"], data["key"]["next"]]
    for rec in sorted(data["recs"].values(), key=lambda r: (order.index(r["arm"]), r["repeat"])):
        runs[rec["caseId"]].append({**rec, "round": rnd, "armName": "對照版" if rec["arm"] == order[0] else "新版"})


def counted(counter, sep=" "):
    return "、".join(f"{k}{sep}{v}" for k, v in counter.most_common()) or "—"


for case in sorted(runs):
    rs = runs[case]
    lights = collections.Counter({"green": "綠", "yellow": "黃", "red": "紅"}.get(r["light"], r["light"]) for r in rs)
    moves = collections.Counter(zh(r["herMove"]) for r in rs)
    sizes = collections.Counter(f"{len(r['cards'])} 張" for r in rs)
    pushes = collections.Counter(s["push"] for r in rs for s in r["specs"] if s["push"])
    sweet = sum(any(s.get("sweetShort") for s in r["specs"]) for r in rs)
    tension = sum(any(s["task"] == "帶張力" for s in r["specs"]) for r in rs)
    print(f"| {case} | {len(rs)} | {counted(lights)} | {counted(moves)} | {counted(sizes, ' ×')} | {counted(pushes)} | {sweet} | {tension} | "
          f"{rate([c for c in cur if c['case'] == case])} |")

print("\n## 2. 依任務、走向、問句額度（張數・尷尬・打勾）")
table("任務", lambda c: c["task"])
table("走向", lambda c: c["direction"] or "（沒有走向）")
table("任務＋走向", lambda c: f'{c["task"]}／{c["direction"] or "沒有走向"}')
table("問句額度", lambda c: str(c["qb"]))
table("推進", lambda c: c["push"] or "（不是推進）")
table("她這一輪（herMove）", lambda c: zh(c["herMove"]))

print("\n## 3. 帶張力卡依 herMove（張數・尷尬・打勾）\n")
print("| herMove | 現在：帶張力 | 現在：同局面其他卡 | 對照：帶張力 | 對照：同局面其他卡 |")
print("|---|---|---|---|---|")
for move in sorted({c["herMove"] for c in cards if c["task"] == "帶張力"}, key=lambda m: (m not in JOKE_GATE, m)):
    cells = []
    for pool in (cur, base):
        cells.append(rate([c for c in pool if c["herMove"] == move and c["task"] == "帶張力"]))
        cells.append(rate([c for c in pool if c["herMove"] == move and c["task"] != "帶張力"]))
    print(f"| {zh(move)} | " + " | ".join(cells) + " |")
cells = []
for pool in (cur, base):
    cells.append(rate([c for c in pool if c["herMove"] not in JOKE_GATE and c["task"] == "帶張力"]))
    cells.append(rate([c for c in pool if c["herMove"] not in JOKE_GATE and c["task"] != "帶張力" and c["light"] == "green"]))
print("| **刀 2 會拿掉的（調侃、試探、大笑收尾以外）** | " + " | ".join(cells) + " |")
print("\n（最後一列的「同局面其他卡」只算綠燈，因為帶張力只在綠燈排。）")
print("\n刀 2 會拿掉的帶張力，依題（現在這一版）：\n")
by_case = collections.defaultdict(list)
for c in cur:
    if c["task"] == "帶張力" and c["herMove"] not in JOKE_GATE:
        by_case[c["case"]].append(c)
for case, cs in sorted(by_case.items()):
    print(f"- {case}（{zh(cs[0]['herMove'])}）：{rate(cs)}")

print("\n## 4. 四件事\n")
print("咖啡廳（cafe_where）每次跑：\n")
for rec in runs["cafe_where"]:
    tasks = "、".join(s["task"] + (f"（{s['push']}）" if s["push"] else "") for s in rec["specs"])
    print(f"- 第 {rec['round']} 輪{rec['armName']}第 {rec['repeat']} 次：herMove {zh(rec['herMove'])}；{tasks}")
cafe = [c for c in cur if c["case"] == "cafe_where"]
print(f"\n現在這一版咖啡廳：推進卡 {rate([c for c in cafe if c['push']])}；帶張力 {rate([c for c in cafe if c['task'] == '帶張力'])}；"
      f"接住 {rate([c for c in cafe if c['task'] == '接住'])}。")
invite = [c for c in cur if c["case"] == "she_invites_first"]
print(f"對照：她約他（she_invites_first，也是開窗）的推進卡 {rate([c for c in invite if c['push']])}。\n")
for word in ("爺爺", "頭髮"):
    hit = collections.Counter(c["case"] for c in cards if any(word in m for m in c["messages"]))
    print(f"- 卡片提到「{word}」的題：{counted(hit)}")
for case in ("v2_tease_old", "long_haircut", "sweet_only"):
    print(f"- {case} 的 herMove：{counted(collections.Counter(zh(r['herMove']) for r in runs[case]))}")
print("\n「我專屬的❤️」（sweet_only）每次跑：\n")
for rec in runs["sweet_only"]:
    held = any(s.get("sweetShort") for s in rec["specs"])
    detail = "、".join(s["task"] + (f"／{s['direction']}" if s.get("direction") else "") for s in rec["specs"])
    # 兩段式時帶張力只在「沒交往、她沒撒嬌示愛、沒標到 B43–B46」時排（rules.ts noTension），綠燈 3 張以上沒有就是其中一個成立。
    tension = any(s["task"] == "帶張力" for s in rec["specs"])
    why = "；有帶張力，所以這次 herAffection、establishedCouple 都是 false" if tension else (
        "" if held else "；沒有帶張力，所以這次已經交往、她撒嬌示愛或標到 B43–B46 至少一個成立")
    print(f"- 第 {rec['round']} 輪{rec['armName']}第 {rec['repeat']} 次：甜話短回{'成立' if held else '沒成立'}；{detail}{why}")
sweet = [c for c in cur if c["case"] == "sweet_only"]
print(f"\n現在這一版 sweet_only：甜話短回成立那幾組的「停在這」{rate([c for c in sweet if c['sweetShort'] and c['direction'] == '停在這'])}、"
      f"「說他的」{rate([c for c in sweet if c['sweetShort'] and c['direction'] == '說他的'])}；"
      f"沒成立那幾組 {rate([c for c in sweet if not c['sweetShort']])}。")

print("\n## 5. 用真正的工作單重算估計\n")
print("尷尬率怎麼變。換成同題平均：受影響的卡換成同一題沒受影響的卡的平均（研究的算法）；只拿掉：不補；照規則：刀 2 在那組")
print("本來 4 張以上時拿掉、3 張時換成接住（rules.ts 最少 3 張），換的那張用同題平均；刀 5 的推進卡都換成同題平均。\n")
print("| | 受影響 | 現在 | 換成同題平均 | 只拿掉 | 照規則 |")
print("|---|---|---|---|---|---|")


def estimate(pool, hit, dropped):
    """dropped(c) 為真的受影響卡拿掉，其他受影響卡換成同一題沒受影響的卡的平均尷尬率。"""
    by = collections.defaultdict(list)
    for c in pool:
        by[c["case"]].append(c)
    awk = total = 0.0
    for cs in by.values():
        rest = [c for c in cs if not hit(c)]
        avg = sum(c["label"] == "awk" for c in rest) / len(rest) if rest else 0.0
        swapped = [c for c in cs if hit(c) and not dropped(c)]
        awk += sum(c["label"] == "awk" for c in rest) + avg * len(swapped)
        total += len(rest) + len(swapped)
    return f"{awk / total:.1%}"


joke = lambda c: c["task"] == "帶張力" and c["herMove"] not in JOKE_GATE
window = lambda c: c["case"] == "cafe_where" and c["push"] is not None
for pool_name, pool in (("現在這一版", cur), ("第 2 輪對照版", base)):
    now = sum(c["label"] == "awk" for c in pool) / len(pool)
    for name, hit, rule in (
        ("刀 2", joke, lambda c: c["n"] >= 4),
        ("刀 5（咖啡廳的推進卡）", window, lambda c: False),
        ("刀 2＋刀 5", lambda c: joke(c) or window(c), lambda c: joke(c) and c["n"] >= 4),
    ):
        print(f"| {pool_name}：{name} | {sum(map(hit, pool))} | {now:.1%} | {estimate(pool, hit, lambda c: False)} | "
              f"{estimate(pool, hit, lambda c: True)} | {estimate(pool, hit, rule)} |")
