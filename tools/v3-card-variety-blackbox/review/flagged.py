"""列出評審兩次都判「沒接住她」的卡，附她最新幾則，給人逐張讀。不呼叫模型。

用法（repo 根目錄）：先跑 context.ts 產 out/cases_ctx.json，再
  python3 -I tools/v3-card-variety-blackbox/review/flagged.py tools/v3-card-variety-blackbox/out dir-r3 directions 1
"""
import json, sys
OUT, tag, arm, rep = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
ctx = json.load(open(f"{OUT}/cases_ctx.json", encoding="utf-8"))
recs = [r for r in json.load(open(f"{OUT}/{tag}/records.json", encoding="utf-8")) if r["arm"] == arm and r["repeat"] == rep and r.get("judge")]
k = 0
for r in recs:
    hits = []
    for i, c in enumerate(r["cards"]):
        vals = [next((x for x in run["cards"] if x["card"] == i + 1), None) for run in r["judge"]["runs"]]
        if all(v and not v["onTarget"] for v in vals):
            spec = r["specs"][c["slot"] - 1]
            hits.append(f"  #{k+len(hits)+1} {spec.get('direction') or c['task']}｜{' ／ '.join(c['messages'])}")
    if hits:
        print(f"== {r['caseId']}｜她：{' ／ '.join(l[2:] for l in ctx[r['caseId']][-3:] if l.startswith('她'))}")
        print("\n".join(hits))
        k += len(hits)
print("total", k)
