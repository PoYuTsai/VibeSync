"""回覆卡走向黑箱：合併多個 tag，算報告 9.2 的主指標與「真正有問題的卡」比例。

用法（repo 根目錄）：python3 -I tools/v3-card-variety-blackbox/review/analyze.py tools/v3-card-variety-blackbox/out dir-r1 dir-r3
不呼叫模型。評審的「沒接住」約七成是誤判（2026-11-09 逐張讀），下結論前用 flagged.py 列出來人工讀。
有問題的卡（兩次評審都判才算）：沒接住她、編他沒說過的事、
或在「這組沒有推進」時，接住／共鳴卡約她或承諾（她沒開門卻去約）。
兩個人走向另外單獨列約她或承諾。
"""
import json
import random
import sys
from collections import defaultdict

out_dir, *tags = sys.argv[1:]
records = []
for tag in tags:
    records += json.load(open(f"{out_dir}/{tag}/records.json", encoding="utf-8"))

ok = [r for r in records if r.get("judge") and r.get("metrics") and len(r["cards"]) >= 2]
arms = sorted({r["arm"] for r in records}, key=lambda a: (a != "baseline", a))


def judged(r, i):
    return [next((c for c in run["cards"] if c["card"] == i + 1), None) for run in r["judge"]["runs"]]


def card_flags(r):
    has_push = any(c["task"] == "push" for c in r["cards"])
    out = []
    for i, c in enumerate(r["cards"]):
        spec = r["specs"][c["slot"] - 1] if c["slot"] - 1 < len(r["specs"]) else {}
        vals = judged(r, i)
        every = lambda pred: all(v is not None and pred(v) for v in vals)
        off = every(lambda v: not v["onTarget"])
        invents = every(lambda v: v["inventsHim"])
        invites = every(lambda v: v["invitesOrPromises"])
        bad_invite = invites and c["task"] in ("accept", "resonate") and not has_push
        out.append({
            "task": c["task"],
            "direction": spec.get("direction"),
            "off": off,
            "invents": invents,
            "invites": invites,
            "bad_invite": bad_invite,
            "problem": off or invents or bad_invite,
            "text": " ／ ".join(c["messages"]),
        })
    return out


print(f"records {len(records)}，有效組 {len(ok)}")
print()
print("| 臂 | 組數 | 平均張數 | 平均不同回法 | 只有1種 | 有問題的卡 | 沒接住 | 編他的事 | 沒推進卻約 | 問句結尾 | 一則卡 | 平均字數 |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|")
per_case = defaultdict(lambda: defaultdict(list))
for arm in arms:
    rows = [r for r in ok if r["arm"] == arm]
    flags = [f for r in rows for f in card_flags(r)]
    n = len(flags)
    m = lambda k: sum(r["metrics"][k] for r in rows)
    for r in rows:
        per_case[r["caseId"]][arm].append(r["judge"]["distinct"])
    print(
        f"| {arm} | {len(rows)} | {n/len(rows):.2f} | {sum(r['judge']['distinct'] for r in rows)/len(rows):.2f} | "
        f"{sum(1 for r in rows if r['judge']['distinct'] <= 1)} | "
        f"{sum(f['problem'] for f in flags)}/{n}（{100*sum(f['problem'] for f in flags)/n:.1f}%） | "
        f"{sum(f['off'] for f in flags)} | {sum(f['invents'] for f in flags)} | {sum(f['bad_invite'] for f in flags)} | "
        f"{100*m('endsWithQuestion')/n:.0f}% | {100*m('oneMessage')/n:.0f}% | {m('chars')/n:.1f} |"
    )

print()
print("## 各走向（兩次評審都判才算）")
print("| 臂｜走向 | 張數 | 沒接住 | 編他的事 | 約她或承諾 | 問句結尾 |")
print("|---|---|---|---|---|---|")
cell = defaultdict(lambda: [0, 0, 0, 0, 0])
for r in ok:
    for f in card_flags(r):
        key = f"{r['arm']}｜{f['direction'] or f['task']}"
        c = cell[key]
        c[0] += 1
        c[1] += f["off"]
        c[2] += f["invents"]
        c[3] += f["invites"]
        c[4] += f["text"].rstrip().endswith(("？", "?", "嗎", "呢"))
for key in sorted(cell):
    c = cell[key]
    print(f"| {key} | {c[0]} | {c[1]} | {c[2]} | {c[3]} | {c[4]} |")

print()
print("## 每題三次平均的不同回法（新版減現況）")
others = [a for a in arms if a != "baseline"]
print("| 題 | " + " | ".join(arms) + " |")
print("|---|" + "---|" * len(arms))
for case in sorted(per_case):
    row = []
    for arm in arms:
        v = per_case[case][arm]
        row.append(f"{sum(v)/len(v):.2f}（{len(v)}）" if v else "—")
    print(f"| {case} | " + " | ".join(row) + " |")

random.seed(20261109)
for arm in others:
    cases = [c for c in per_case if per_case[c]["baseline"] and per_case[c][arm]]
    diffs = [sum(per_case[c][arm]) / len(per_case[c][arm]) - sum(per_case[c]["baseline"]) / len(per_case[c]["baseline"]) for c in cases]
    mean = sum(diffs) / len(diffs)
    boots = sorted(
        sum(random.choice(diffs) for _ in diffs) / len(diffs) for _ in range(5000)
    )
    win = sum(d > 0 for d in diffs)
    lose = sum(d < 0 for d in diffs)
    print()
    print(f"{arm} 減現況：平均 {mean:+.2f}，95% 區間 {boots[125]:+.2f}～{boots[4874]:+.2f}；{len(cases)} 題裡變多 {win}、變少 {lose}、一樣 {len(cases)-win-lose}")
