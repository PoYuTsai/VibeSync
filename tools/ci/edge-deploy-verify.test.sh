#!/usr/bin/env bash
# edge-deploy-verify.sh 的離線測試：不連網、不需要任何權杖。 bash tools/ci/edge-deploy-verify.test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; script="$here/edge-deploy-verify.sh"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
pass=0; failed=0
expect() { # <描述> <期望的 exit code> <指令...>
  local name="$1" want="$2"; shift 2
  "$@" > "$tmp/out" 2> "$tmp/err"; local got=$?
  if [ "$got" -eq "$want" ]; then pass=$((pass + 1)); else failed=$((failed + 1)); echo "FAIL: $name (exit $got, want $want)"; cat "$tmp/out" "$tmp/err"; fi
}
json() { printf '%s' "$2" > "$tmp/$1"; }
json before.json '[{"slug":"practice-chat","version":431,"updated_at":"a"},{"slug":"coach-chat","version":10,"updated_at":"a"}]'
json same.json   '[{"slug":"practice-chat","version":431,"updated_at":"a"},{"slug":"coach-chat","version":10,"updated_at":"a"}]'
json bumped.json '[{"slug":"practice-chat","version":432,"updated_at":"b"},{"slug":"coach-chat","version":10,"updated_at":"a"}]'
json other.json  '[{"slug":"practice-chat","version":431,"updated_at":"a"},{"slug":"coach-chat","version":11,"updated_at":"b"}]'
json gone.json   '[{"slug":"coach-chat","version":11,"updated_at":"b"}]'
json newfn.json  '[{"slug":"practice-chat","version":432,"updated_at":"b"},{"slug":"coach-chat","version":10,"updated_at":"a"},{"slug":"brand-new","version":1,"updated_at":"b"}]'
printf 'supabase/functions/practice-chat/index.ts\n' > "$tmp/own.txt"
printf 'supabase/functions/_shared/x.ts\n' > "$tmp/shared.txt"
printf 'UNKNOWN\n' > "$tmp/unknown.txt"
: > "$tmp/empty.txt"
v() { bash "$script" verify "$@"; }

expect "2026-09-06 的坑：自己目錄有改但 version 沒變 → 失敗" 1 v "$tmp/before.json" "$tmp/same.json" push "$tmp/own.txt" practice-chat coach-chat
expect "自己目錄有改、version 變大 → 通過"                     0 v "$tmp/before.json" "$tmp/bumped.json" push "$tmp/own.txt" practice-chat coach-chat
expect "自己目錄有改，但變大的是別支 → 失敗"                   1 v "$tmp/before.json" "$tmp/other.json" push "$tmp/own.txt" practice-chat coach-chat
expect "只改 _shared、沒有任何一支變大 → 失敗"                 1 v "$tmp/before.json" "$tmp/same.json" push "$tmp/shared.txt" practice-chat coach-chat
expect "只改 _shared、有一支變大 → 通過"                       0 v "$tmp/before.json" "$tmp/other.json" push "$tmp/shared.txt" practice-chat coach-chat
expect "拿不到差異（UNKNOWN）、沒有變大 → 失敗"                1 v "$tmp/before.json" "$tmp/same.json" push "$tmp/unknown.txt" practice-chat coach-chat
expect "拿不到差異（UNKNOWN）、有變大 → 通過"                  0 v "$tmp/before.json" "$tmp/bumped.json" push "$tmp/unknown.txt" practice-chat coach-chat
expect "部署後函式不見 → 失敗"                                 1 v "$tmp/before.json" "$tmp/gone.json" push "$tmp/empty.txt" practice-chat coach-chat
expect "部署前不存在的新函式算有變大 → 通過"                   0 v "$tmp/before.json" "$tmp/newfn.json" push "$tmp/empty.txt" brand-new coach-chat
expect "report 模式：version 沒變也不判失敗"                   0 v "$tmp/before.json" "$tmp/same.json" report "$tmp/own.txt" practice-chat coach-chat
expect "report 模式：函式不見仍然失敗"                         1 v "$tmp/before.json" "$tmp/gone.json" report "$tmp/empty.txt" practice-chat
expect "沒給函式名 → 用法錯誤"                                 2 v "$tmp/before.json" "$tmp/same.json" push "$tmp/own.txt"
expect "模式寫錯 → 用法錯誤"                                   2 v "$tmp/before.json" "$tmp/same.json" maybe "$tmp/own.txt" practice-chat
expect "snapshot 沒有權杖 → 失敗，而且不連網"                  1 env -u SUPABASE_ACCESS_TOKEN -u SUPABASE_PROJECT_REF bash "$script" snapshot "$tmp/s.json"
expect "未知子指令 → 用法錯誤"                                 2 bash "$script" nope

# changed：在一個臨時 repo 裡驗證過濾規則
repo="$tmp/repo"; mkdir -p "$repo/supabase/functions/practice-chat" "$repo/supabase/functions/_shared"
( cd "$repo" && git init -q && git config user.email t@example.invalid && git config user.name t \
  && echo a > supabase/functions/practice-chat/index.ts && git add -A && git commit -qm base \
  && echo b > supabase/functions/practice-chat/index.ts && echo t > supabase/functions/practice-chat/index_test.ts \
  && echo d > supabase/functions/_shared/README.md && echo o > outside.txt && git add -A && git commit -qm change )
base="$(git -C "$repo" rev-parse HEAD~1)"; head="$(git -C "$repo" rev-parse HEAD)"
got="$(cd "$repo" && bash "$script" changed "$base" "$head")"
if [ "$got" = "supabase/functions/practice-chat/index.ts" ]; then pass=$((pass + 1)); else failed=$((failed + 1)); echo "FAIL: changed 過濾（得到：$got）"; fi
for bad in "0000000000000000000000000000000000000000 $head" "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef $head" " $head"; do
  # shellcheck disable=SC2086
  got="$(cd "$repo" && bash "$script" changed $bad)"
  if [ "$got" = "UNKNOWN" ]; then pass=$((pass + 1)); else failed=$((failed + 1)); echo "FAIL: changed 應回 UNKNOWN（$bad → $got）"; fi
done

# 部署清單與核對清單要一致：兩邊都從 workflow 檔讀出來比。
wf="$here/../../.github/workflows/deploy-edge-function.yml"
deployed="$(grep -E '^[[:space:]]+supabase functions deploy [a-z0-9-]+' "$wf" | awk '{print $4}' | sort | tr '\n' ' ')"
verified="$(grep -A1 'edge-deploy-verify.sh verify' "$wf" | tail -1 | sed -E 's/; then$//' | tr ' ' '\n' | grep -E '^[a-z0-9-]+$' | sort | tr '\n' ' ')"
if [ -n "$deployed" ] && [ "$deployed" = "$verified" ]; then pass=$((pass + 1)); else failed=$((failed + 1)); echo "FAIL: 部署清單與核對清單不一致"; echo " deploy: $deployed"; echo " verify: $verified"; fi

echo "edge-deploy-verify tests: pass=$pass fail=$failed"
[ "$failed" -eq 0 ]
