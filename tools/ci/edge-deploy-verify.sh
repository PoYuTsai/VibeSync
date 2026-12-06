#!/usr/bin/env bash
# 部署後核對：Edge 函式在正式環境的版本真的換了。
#
# 坑（2026-09-06）：`supabase functions deploy` 印了 Deployed、run 也綠，但 Management API
# 回的還是舊 version，端到端驗到的是舊程式。換版的證據是 functions API 的 version，不是 run 綠。
#
# 用法：
#   edge-deploy-verify.sh snapshot <輸出.json>
#       讀 Management API 的函式清單存檔。需要 SUPABASE_ACCESS_TOKEN 與 SUPABASE_PROJECT_REF。
#   edge-deploy-verify.sh changed <before-sha> <head-sha>
#       印出這次 push 動到的 supabase/functions 路徑（測試檔與文件不算）。拿不到差異時印 UNKNOWN。
#   edge-deploy-verify.sh verify <before.json> <after.json> <push|report> <changed 檔> <函式名...>
#       印出每支函式部署前後的 version。push 模式下：
#         - 清單裡的函式在部署後不存在 → 失敗。
#         - 自己目錄有改動的函式，version 沒有變大 → 失敗。
#         - 沒有任何函式的自己目錄有改動（例如只改 _shared，或拿不到差異）→ 至少要有一支變大，否則失敗。
#       report 模式（手動觸發，沒有差異可比）只印表，不判失敗。
#
# 已知限制：只改到不會進 bundle 的檔（這裡排除了測試檔與 .md）時，Supabase 會不會換 version
# 沒有實測過；如果因此誤判失敗，run 會紅但部署本身已完成，處理方式是查表、必要時手動重派。
set -euo pipefail

cmd="${1:-}"
case "$cmd" in
  snapshot)
    out="${2:?usage: snapshot <out.json>}"
    : "${SUPABASE_ACCESS_TOKEN:?SUPABASE_ACCESS_TOKEN is required}"
    : "${SUPABASE_PROJECT_REF:?SUPABASE_PROJECT_REF is required}"
    # 權杖只走標頭，不印出來；curl 失敗就整步失敗。
    curl --fail --silent --show-error --max-time 60 \
      -H "Authorization: Bearer ${SUPABASE_ACCESS_TOKEN}" \
      "https://api.supabase.com/v1/projects/${SUPABASE_PROJECT_REF}/functions" \
      | jq -c '[.[] | {slug, version, updated_at}]' > "$out"
    jq -e 'type == "array"' "$out" > /dev/null
    ;;
  changed)
    before="${2:-}"; head="${3:-}"
    if [ -z "$before" ] || [ -z "$head" ] || [[ "$before" =~ ^0+$ ]] \
       || ! git cat-file -e "${before}^{commit}" 2> /dev/null || ! git cat-file -e "${head}^{commit}" 2> /dev/null; then
      echo "UNKNOWN"
      exit 0
    fi
    git diff --name-only "$before" "$head" -- supabase/functions \
      | grep -Ev '(_test\.ts|\.test\.ts|\.md)$|/(fixtures|__tests__|testdata)/' || true
    ;;
  verify)
    before="${2:?}"; after="${3:?}"; mode="${4:?}"; changed="${5:?}"; shift 5
    [ "$#" -gt 0 ] || { echo "verify: no function names given" >&2; exit 2; }
    [ "$mode" = push ] || [ "$mode" = report ] || { echo "verify: mode must be push or report" >&2; exit 2; }
    ver() { jq -r --arg s "$2" '([.[] | select(.slug == $s) | .version] | first) // "none"' "$1"; }
    fail=0; advanced=0; own_changed=0
    printf '%-22s %-8s %-8s %s\n' function before after note
    for fn in "$@"; do
      b="$(ver "$before" "$fn")"; a="$(ver "$after" "$fn")"; note=""
      if [ "$a" = none ]; then
        note="MISSING after deploy"; fail=1
      else
        if [ "$b" = none ] || [ "$a" -gt "$b" ]; then advanced=1; fi
        if grep -q "^supabase/functions/${fn}/" "$changed"; then
          own_changed=1
          if [ "$b" != none ] && [ "$a" -le "$b" ]; then
            note="source changed but version did not advance"
            [ "$mode" = push ] && fail=1
          else
            note="source changed"
          fi
        fi
      fi
      printf '%-22s %-8s %-8s %s\n' "$fn" "$b" "$a" "$note"
    done
    if [ "$mode" = push ] && [ "$own_changed" -eq 0 ] && [ "$advanced" -eq 0 ]; then
      echo "No deployed function advanced its version, although this push changed supabase/functions." >&2
      fail=1
    fi
    if [ "$fail" -ne 0 ]; then
      echo "Edge deploy verification FAILED: production does not show the new version. Check the table, then re-run this workflow by hand if needed." >&2
      exit 1
    fi
    echo "Edge deploy verification passed (mode: $mode)."
    ;;
  *)
    echo "usage: edge-deploy-verify.sh snapshot|changed|verify ..." >&2
    exit 2
    ;;
esac
