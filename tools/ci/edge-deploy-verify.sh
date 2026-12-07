#!/usr/bin/env bash
# 部署後核對：Edge 函式在正式環境的版本真的換了。
#
# 坑（2026-09-06）：`supabase functions deploy` 印了 Deployed、run 也綠，但 Management API
# 回的還是舊 version，端到端驗到的是舊程式。換版的證據是 functions API 的 version，不是 run 綠。
#
# 這支腳本只判一件有把握的事：這次 push 改到某支函式「自己目錄」的原始碼，部署後它的
# version 卻沒有變大 → 失敗。其餘情況只印表並標明「未核對」，不判失敗：
#   - 只改共用程式（supabase/functions/_shared）：哪幾支用到它，這裡不分析。
#   - 拿不到這次 push 的差異（UNKNOWN）。
#   - 手動觸發（report 模式）。
# 所以 run 綠只代表「有改自己目錄的函式都換版了」，表裡標「未核對」的要自己看。
#
# 用法：
#   edge-deploy-verify.sh snapshot <輸出.json>
#       讀 Management API 的函式清單，驗過格式後存檔。需要 SUPABASE_ACCESS_TOKEN 與 SUPABASE_PROJECT_REF。
#   edge-deploy-verify.sh changed <before-sha> <head-sha>
#       印出這次 push 動到的 supabase/functions 路徑（測試檔與文件不算；搬檔會列出來源與目的）。
#       拿不到差異時印 UNKNOWN。沒有相關改動時不印任何東西。
#   edge-deploy-verify.sh verify <before.json> <after.json> <push|report> <changed 檔> <函式名...>
#       印出每支函式部署前後的 version 並照上面的規則判定。
#   edge-deploy-verify.sh live <before.json> <push|report> <changed 檔> <函式名...>
#       部署後用：重新讀清單再 verify，讀取或核對失敗就隔一會兒重試，最多三次。
#
# 結束碼：0 通過；1 核對失敗或 API 讀取失敗；2 用法或輸入格式錯誤。
# 已知限制：Supabase 對內容完全相同的 bundle 會不會換 version 沒有實測過。這裡只對「自己目錄
# 有非測試、非文件改動」的函式要求換版，但若那些改動其實沒進 bundle，仍可能誤判失敗；
# 那時部署本身已完成，處理方式是查表、必要時手動重派這支 workflow。
set -euo pipefail

usage() { echo "usage: edge-deploy-verify.sh snapshot|changed|verify|live ..." >&2; exit 2; }

# 函式清單必須是陣列，每筆有字串 slug 與整數 version；否則不能當證據。
valid_list() {
  # -s：整個輸入必須恰好是一份 JSON（多份文件時 jq 只看最後一份的結果）。
  jq -s -e 'length == 1 and (.[0] | type == "array" and all(.[]; (.slug | type == "string") and (.version | type == "number") and (.version == (.version | floor))))' "$1" > /dev/null 2>&1
}

snapshot() {
  local out="$1" raw
  raw="$(mktemp)"
  if [ -n "${EDGE_VERIFY_URL:-}" ]; then
    # 只給離線測試用：改讀指定位址，而且不送權杖。
    curl --fail --silent --show-error --max-time 60 "$EDGE_VERIFY_URL" > "$raw" || { rm -f "$raw"; return 1; }
  else
    : "${SUPABASE_ACCESS_TOKEN:?SUPABASE_ACCESS_TOKEN is required}"
    : "${SUPABASE_PROJECT_REF:?SUPABASE_PROJECT_REF is required}"
    # 權杖只走標頭，不印出來。
    curl --fail --silent --show-error --max-time 60 \
      -H "Authorization: Bearer ${SUPABASE_ACCESS_TOKEN}" \
      "https://api.supabase.com/v1/projects/${SUPABASE_PROJECT_REF}/functions" > "$raw" || { rm -f "$raw"; return 1; }
  fi
  if ! valid_list "$raw"; then
    rm -f "$raw"
    echo "snapshot: the functions API did not return a list of {slug, integer version}" >&2
    return 1
  fi
  # 寫檔失敗（例如磁碟滿）也算讀取失敗，讓 live 重試，不要留下截斷的檔。
  if ! jq -c '[.[] | {slug, version}]' "$raw" > "$out"; then rm -f "$raw" "$out"; return 1; fi
  rm -f "$raw"
}

changed() {
  local before="$1" head="$2" files
  if [ -z "$before" ] || [ -z "$head" ] || [[ "$before" =~ ^0+$ ]] \
     || ! git cat-file -e "${before}^{commit}" 2> /dev/null || ! git cat-file -e "${head}^{commit}" 2> /dev/null; then
    echo "UNKNOWN"; return 0
  fi
  # --no-renames：跨函式搬檔要同時列出來源（刪除）與目的（新增）。
  # core.quotepath=false：中文檔名照原樣印，不加引號與跳脫，下面的路徑比對才對得上。
  if ! files="$(git -c core.quotepath=false diff --no-renames --name-only "$before" "$head" -- supabase/functions)"; then
    echo "UNKNOWN"; return 0
  fi
  printf '%s\n' "$files" | grep -Ev '^$|(_test\.ts|\.test\.ts|\.md)$|/(fixtures|__tests__|testdata)/' || true
}

verify() {
  local before="$1" after="$2" mode="$3" changed_file="$4"; shift 4
  [ "$#" -gt 0 ] || { echo "verify: no function names given" >&2; return 2; }
  [ "$mode" = push ] || [ "$mode" = report ] || { echo "verify: mode must be push or report" >&2; return 2; }
  [ -f "$changed_file" ] || { echo "verify: changed file not found" >&2; return 2; }
  valid_list "$before" || { echo "verify: the before snapshot is not a valid function list" >&2; return 2; }
  valid_list "$after" || { echo "verify: the after snapshot is not a valid function list" >&2; return 2; }
  local why_unverified=""
  if [ "$mode" = report ]; then why_unverified="not verified (manual run)"
  elif grep -qx 'UNKNOWN' "$changed_file"; then why_unverified="not verified (changes unknown)"
  elif grep -q '^supabase/functions/_shared/' "$changed_file"; then why_unverified="not verified (shared code changed)"
  fi
  local fail=0 unverified=0 fn b a note
  ver() { jq -r --arg s "$2" '([.[] | select(.slug == $s) | .version] | first) // "none"' "$1"; }
  printf '%-22s %-8s %-8s %s\n' function before after note
  for fn in "$@"; do
    b="$(ver "$before" "$fn")"; a="$(ver "$after" "$fn")"; note=""
    if [ "$a" = none ]; then
      note="MISSING after deploy"
      if [ "$mode" = push ]; then fail=1; fi
    elif [ "$mode" = push ] && grep -q "^supabase/functions/${fn}/" "$changed_file"; then
      if [ "$b" = none ] || [ "$a" -gt "$b" ]; then
        note="source changed, version advanced"
      else
        note="source changed but version did not advance"; fail=1
      fi
    elif [ -n "$why_unverified" ]; then
      note="$why_unverified"; unverified=1
    fi
    printf '%-22s %-8s %-8s %s\n' "$fn" "$b" "$a" "$note"
  done
  if [ "$unverified" -ne 0 ]; then
    echo "::warning title=Edge deploy::Some functions were not verified (${why_unverified#not verified }). Read the version table before trusting this run."
  fi
  if [ "$fail" -ne 0 ]; then
    echo "Edge deploy verification FAILED: production does not show the new version. Check the table, then re-run this workflow by hand if needed." >&2
    return 1
  fi
  echo "Edge deploy verification finished without a failure (mode: $mode)."
}

live() {
  local before="$1" mode="$2" changed_file="$3"; shift 3
  local after attempt rc=1
  after="$(mktemp)"
  for attempt in 1 2 3; do
    if snapshot "$after"; then
      rc=0; verify "$before" "$after" "$mode" "$changed_file" "$@" || rc=$?
      # 0 通過；2 是輸入或用法錯誤，重試沒有用。
      if [ "$rc" -ne 1 ]; then break; fi
    else
      rc=1; echo "live: could not read the functions list (attempt $attempt of 3)" >&2
    fi
    if [ "$attempt" -lt 3 ]; then sleep "${EDGE_VERIFY_SLEEP:-20}"; fi
  done
  rm -f "$after"
  return "$rc"
}

cmd="${1:-}"; [ "$#" -gt 0 ] && shift
case "$cmd" in
  snapshot) [ "$#" -eq 1 ] || usage; snapshot "$1" ;;
  changed)  changed "${1:-}" "${2:-}" ;;
  verify)   [ "$#" -ge 4 ] || usage; verify "$@" ;;
  live)     [ "$#" -ge 3 ] || usage; live "$@" ;;
  *) usage ;;
esac
