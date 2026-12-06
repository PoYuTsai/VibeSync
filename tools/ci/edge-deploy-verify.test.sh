#!/usr/bin/env bash
# edge-deploy-verify.sh 的離線測試：不連網、不需要任何權杖。 bash tools/ci/edge-deploy-verify.test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; script="$here/edge-deploy-verify.sh"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
pass=0; failed=0
ok() { pass=$((pass + 1)); }
bad() { failed=$((failed + 1)); echo "FAIL: $*"; cat "$tmp/out" "$tmp/err" 2> /dev/null; }
expect() { # <描述> <期望的 exit code> <指令...>
  local name="$1" want="$2"; shift 2
  "$@" > "$tmp/out" 2> "$tmp/err"; local got=$?
  if [ "$got" -eq "$want" ]; then ok; else bad "$name (exit $got, want $want)"; fi
}
has() { if grep -q -- "$2" "$tmp/out"; then ok; else bad "$1 (輸出沒有：$2)"; fi; }
json() { printf '%s' "$2" > "$tmp/$1"; }
json before.json '[{"slug":"practice-chat","version":431},{"slug":"coach-chat","version":10}]'
json same.json   '[{"slug":"practice-chat","version":431},{"slug":"coach-chat","version":10}]'
json bumped.json '[{"slug":"practice-chat","version":432},{"slug":"coach-chat","version":10}]'
json other.json  '[{"slug":"practice-chat","version":431},{"slug":"coach-chat","version":11}]'
json gone.json   '[{"slug":"coach-chat","version":11}]'
json newfn.json  '[{"slug":"practice-chat","version":432},{"slug":"coach-chat","version":10},{"slug":"brand-new","version":1}]'
json badver.json '[{"slug":"practice-chat","version":"invalid"},{"slug":"coach-chat","version":10}]'
json object.json '{}'
json float.json  '[{"slug":"practice-chat","version":431.5}]'
printf '{}\n[]\n' > "$tmp/twodocs.json"
printf 'supabase/functions/practice-chat/index.ts\n' > "$tmp/own.txt"
printf 'supabase/functions/_shared/x.ts\n' > "$tmp/shared.txt"
printf 'supabase/functions/coach-chat/index.ts\nsupabase/functions/_shared/x.ts\n' > "$tmp/mixed.txt"
printf 'UNKNOWN\n' > "$tmp/unknown.txt"
: > "$tmp/empty.txt"
v() { bash "$script" verify "$@"; }

expect "2026-09-06 的坑：自己目錄有改但 version 沒變 → 失敗" 1 v "$tmp/before.json" "$tmp/same.json" push "$tmp/own.txt" practice-chat coach-chat
expect "自己目錄有改、version 變大 → 通過"                     0 v "$tmp/before.json" "$tmp/bumped.json" push "$tmp/own.txt" practice-chat coach-chat
expect "自己目錄有改，但變大的是別支 → 失敗"                   1 v "$tmp/before.json" "$tmp/other.json" push "$tmp/own.txt" practice-chat coach-chat
expect "只改 _shared：不判失敗"                                0 v "$tmp/before.json" "$tmp/same.json" push "$tmp/shared.txt" practice-chat coach-chat
has    "只改 _shared：表裡標未核對"   "not verified (shared code changed)"
has    "只改 _shared：有警告"         "::warning"
expect "混合：coach-chat 自己有改且升版，practice-chat 只吃到 _shared 沒升版 → 不判失敗但標未核對" 0 v "$tmp/before.json" "$tmp/other.json" push "$tmp/mixed.txt" practice-chat coach-chat
has    "混合：practice-chat 標未核對" "practice-chat .*not verified (shared code changed)"
has    "混合：coach-chat 標已升版"    "coach-chat .*source changed, version advanced"
expect "拿不到差異（UNKNOWN）→ 不判失敗"                       0 v "$tmp/before.json" "$tmp/same.json" push "$tmp/unknown.txt" practice-chat coach-chat
has    "UNKNOWN：標未核對"            "not verified (changes unknown)"
expect "只改測試或文件（過濾後沒有相關改動）、版本都沒變 → 通過" 0 v "$tmp/before.json" "$tmp/same.json" push "$tmp/empty.txt" practice-chat coach-chat
expect "部署後函式不見（push）→ 失敗"                          1 v "$tmp/before.json" "$tmp/gone.json" push "$tmp/empty.txt" practice-chat coach-chat
expect "部署前不存在的新函式出現在清單 → 通過"               0 v "$tmp/before.json" "$tmp/newfn.json" push "$tmp/empty.txt" brand-new coach-chat
expect "report 模式：version 沒變也不判失敗"                   0 v "$tmp/before.json" "$tmp/same.json" report "$tmp/own.txt" practice-chat coach-chat
has    "report：標未核對"             "not verified (manual run)"
expect "report 模式：函式不見只提示、不失敗"                   0 v "$tmp/before.json" "$tmp/gone.json" report "$tmp/empty.txt" practice-chat
has    "report：印出 MISSING"         "MISSING after deploy"
expect "部署後 version 不是整數 → 輸入錯誤，不能算通過"        2 v "$tmp/before.json" "$tmp/badver.json" push "$tmp/own.txt" practice-chat coach-chat
expect "部署前快照是 {} → 輸入錯誤，不能把既有函式當新增"       2 v "$tmp/object.json" "$tmp/bumped.json" push "$tmp/own.txt" practice-chat coach-chat
expect "version 是小數 → 輸入錯誤"                             2 v "$tmp/before.json" "$tmp/float.json" push "$tmp/own.txt" practice-chat
expect "部署後快照有兩份 JSON（{} 加 []）→ 輸入錯誤，不能讓缺席的函式通過" 2 v "$tmp/before.json" "$tmp/twodocs.json" push "$tmp/empty.txt" practice-chat coach-chat
expect "沒給函式名 → 用法錯誤"                                 2 v "$tmp/before.json" "$tmp/same.json" push "$tmp/own.txt"
expect "模式寫錯 → 用法錯誤"                                   2 v "$tmp/before.json" "$tmp/same.json" maybe "$tmp/own.txt" practice-chat
expect "未知子指令 → 用法錯誤"                                 2 bash "$script" nope
expect "snapshot 沒有權杖 → 失敗，而且不連網"                  1 env -u SUPABASE_ACCESS_TOKEN -u SUPABASE_PROJECT_REF -u EDGE_VERIFY_URL bash "$script" snapshot "$tmp/s.json"

# snapshot 的格式檢查（用 file:// 當來源，不送權杖）
snap() { env EDGE_VERIFY_URL="file://$1" bash "$script" snapshot "$tmp/snap.json"; }
expect "snapshot：合法清單 → 成功"            0 snap "$tmp/bumped.json"
expect "snapshot：回應是 {} → 失敗"           1 snap "$tmp/object.json"
expect "snapshot：version 不是整數 → 失敗"    1 snap "$tmp/badver.json"
expect "snapshot：回應有兩份 JSON → 失敗"     1 snap "$tmp/twodocs.json"
expect "snapshot：讀不到 → 失敗"              1 snap "$tmp/absent.json"

# live 的重試：第一次讀不到、之後讀得到 → 仍然完成核對
late="$tmp/late.json"; rm -f "$late"
( sleep 1; cp "$tmp/bumped.json" "$late" ) &
expect "live：第一次讀取失敗後重試成功" 0 env EDGE_VERIFY_URL="file://$late" EDGE_VERIFY_SLEEP=2 bash "$script" live "$tmp/before.json" push "$tmp/own.txt" practice-chat coach-chat
wait
expect "live：三次都讀不到 → 失敗"       1 env EDGE_VERIFY_URL="file://$tmp/never.json" EDGE_VERIFY_SLEEP=0 bash "$script" live "$tmp/before.json" push "$tmp/own.txt" practice-chat
expect "live：核對一直失敗 → 失敗"       1 env EDGE_VERIFY_URL="file://$tmp/same.json" EDGE_VERIFY_SLEEP=0 bash "$script" live "$tmp/before.json" push "$tmp/own.txt" practice-chat
expect "live：輸入格式錯誤不重試、回 2"  2 env EDGE_VERIFY_URL="file://$tmp/same.json" EDGE_VERIFY_SLEEP=0 bash "$script" live "$tmp/object.json" push "$tmp/own.txt" practice-chat

# changed：在臨時 repo 裡驗證過濾、搬檔與拿不到差異
repo="$tmp/repo"; mkdir -p "$repo/supabase/functions/practice-chat" "$repo/supabase/functions/_shared" "$repo/supabase/functions/coach-chat"
g() { git -C "$repo" -c user.email=t@example.invalid -c user.name=t "$@"; }
c() { ( cd "$repo" && bash "$script" changed "$@" ); }
g init -q
printf 'line one of helper\nline two of helper\nline three of helper\n' > "$repo/supabase/functions/practice-chat/helper.ts"
echo a > "$repo/supabase/functions/practice-chat/index.ts"; echo k > "$repo/supabase/functions/coach-chat/index.ts"
g add -A; g commit -qm base; base="$(g rev-parse HEAD)"
echo b > "$repo/supabase/functions/practice-chat/index.ts"; echo t > "$repo/supabase/functions/practice-chat/index_test.ts"
echo d > "$repo/supabase/functions/_shared/README.md"; echo o > "$repo/outside.txt"
g add -A; g commit -qm change; c1="$(g rev-parse HEAD)"
if [ "$(c "$base" "$c1")" = "supabase/functions/practice-chat/index.ts" ]; then ok; else bad "changed 過濾（得到：$(c "$base" "$c1")）"; fi
echo t2 > "$repo/supabase/functions/practice-chat/index_test.ts"; g add -A; g commit -qm tests-only; c2="$(g rev-parse HEAD)"
if [ -z "$(c "$c1" "$c2")" ]; then ok; else bad "只改測試應該沒有輸出（得到：$(c "$c1" "$c2")）"; fi
g mv supabase/functions/practice-chat/helper.ts supabase/functions/coach-chat/helper.ts; g commit -qm move; c3="$(g rev-parse HEAD)"
want="$(printf 'supabase/functions/coach-chat/helper.ts\nsupabase/functions/practice-chat/helper.ts')"
if [ "$(c "$c2" "$c3" | sort)" = "$want" ]; then ok; else bad "跨函式搬檔要列出兩邊（得到：$(c "$c2" "$c3"))"; fi
echo z > "$repo/supabase/functions/practice-chat/回覆.ts"; g add -A; g commit -qm cjk; c4="$(g rev-parse HEAD)"
if [ "$(c "$c3" "$c4")" = "supabase/functions/practice-chat/回覆.ts" ]; then ok; else bad "中文檔名要照原樣列出（得到：$(c "$c3" "$c4")）"; fi
for badpair in "0000000000000000000000000000000000000000 $c1" "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef $c1" "$base"; do
  # shellcheck disable=SC2086
  if [ "$(c $badpair)" = "UNKNOWN" ]; then ok; else bad "changed 應回 UNKNOWN（$badpair）"; fi
done

# 部署清單與核對清單要一致：兩邊都從 workflow 檔讀出來比。
wf="$here/../../.github/workflows/deploy-edge-function.yml"
deployed="$(grep -E '^[[:space:]]+supabase functions deploy [a-z0-9-]+' "$wf" | awk '{print $4}' | sort | tr '\n' ' ')"
verified="$(grep -A1 'edge-deploy-verify.sh live' "$wf" | tail -1 | tr ' ' '\n' | grep -E '^[a-z0-9-]+$' | sort | tr '\n' ' ')"
if [ -n "$deployed" ] && [ "$deployed" = "$verified" ]; then ok; else bad "部署清單與核對清單不一致（deploy: $deployed / verify: $verified）"; fi

echo "edge-deploy-verify tests: pass=$pass fail=$failed"
[ "$failed" -eq 0 ]
