#!/usr/bin/env bash
# 抽卡額度改版第二刀 PG 併發 smoke（2026-11-03，規格 docs/plans/2026-11-03-draw-quota-scarcity-spec.md §5.5）。
# 自己起一個 scratch PG16（initdb 在暫存目錄、只聽 unix socket），只建抽卡相關的最小 schema，依序套歷史
# migration，先在舊函式下寫一筆 5 則加抽，再套 20261103160000_practice_draw_essential_extra.sql，用真交易
# 驗上限、併發、冪等、舊呼叫相容。不連任何遠端資料庫。
#
#   bash docs/plans/2026-11-03-draw-essential-extra-pg-smoke.sh
#
# 環境變數：PGBIN（預設 /usr/lib/postgresql/16/bin）、PORT（預設 54331）、WORK（預設 mktemp -d）。
set -u
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
PORT=${PORT:-54331}
WORK=${WORK:-$(mktemp -d)}
SOCK=$WORK/s
D=$WORK/data
mkdir -p "$SOCK"
"$PGBIN/initdb" -D "$D" -U postgres --auth=trust -E UTF8 --locale=C.UTF-8 >/dev/null
"$PGBIN/pg_ctl" -D "$D" -o "-k $SOCK -p $PORT -c listen_addresses=''" -l "$WORK/log" -w start >/dev/null
trap '"$PGBIN/pg_ctl" -D "$D" -m fast stop >/dev/null 2>&1' EXIT
P="psql -U postgres -h $SOCK -p $PORT -d postgres -qtA"
PS="$P -v ON_ERROR_STOP=1"
PASS=0; FAIL=0
ok(){ echo "PASS: $1"; PASS=$((PASS+1)); }
bad(){ echo "FAIL: $1"; FAIL=$((FAIL+1)); }

$PS >/dev/null <<'SQL'
create role anon; create role authenticated; create role service_role;
create schema auth;
create table auth.users (id uuid primary key);
create table public.subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  tier text not null default 'free',
  daily_messages_used integer not null default 0,
  monthly_messages_used integer not null default 0
);
SQL
for f in 20260626064403_practice_profile_draw_events.sql 20260802100000_practice_draw_bonuses.sql \
         20260802120000_claim_draw_bonus_atomic.sql 20260808155202_practice_sr_draw_tickets.sql \
         20260808155210_claim_draw_exclude_sr_ticket.sql 20260808155220_claim_sr_ticket_draw_rpc.sql \
         20260809120000_get_practice_draw_status.sql; do
  $PS -f "$REPO/supabase/migrations/$f" >/dev/null || { echo "setup failed at $f"; exit 2; }
done

W1='2026-11-03T04:00:00Z'
W2='2026-11-04T04:00:00Z'
seed(){ $P -c "insert into auth.users values ('$1'); insert into public.subscriptions (user_id,tier,daily_messages_used,monthly_messages_used) values ('$1','$2',${3:-0},${4:-0});" >/dev/null; }
# 新伺服器的呼叫（具名參數，含 p_extra_limit）：user req profile window allowance cost allow charge limit
claim(){ $P -c "select public.claim_practice_profile_draw(p_user_id=>'$1', p_request_id=>'$2', p_profile_id=>'$3', p_reset_window_start_at=>'$4', p_tier=>'essential', p_free_allowance=>$5, p_extra_cost=>$6, p_allow_paid_extra=>$7, p_daily_limit=>120, p_monthly_limit=>800, p_charge_quota=>$8, p_extra_limit=>$9);" 2>&1; }
# 舊伺服器（現行 practice-chat）的呼叫：不傳 p_extra_limit。user req profile window allowance cost allow
claim_old(){ $P -c "select public.claim_practice_profile_draw(p_user_id=>'$1', p_request_id=>'$2', p_profile_id=>'$3', p_reset_window_start_at=>'$4', p_tier=>'essential', p_free_allowance=>$5, p_extra_cost=>$6, p_allow_paid_extra=>$7, p_daily_limit=>120, p_monthly_limit=>800, p_charge_quota=>true);" 2>&1; }
jget(){ python3 -I -c "import json,sys; print(json.loads(sys.argv[1]).get(sys.argv[2]))" "$1" "$2" 2>/dev/null; }
events(){ $P -c "select count(*) from practice_profile_draw_events where user_id='$1' $2"; }
used(){ $P -c "select daily_messages_used from subscriptions where user_id='$1'"; }

U1=11111111-0000-0000-0000-000000000001; U2=11111111-0000-0000-0000-000000000002
U3=11111111-0000-0000-0000-000000000003; U4=11111111-0000-0000-0000-000000000004
U5=11111111-0000-0000-0000-000000000005; U6=11111111-0000-0000-0000-000000000006
U7=11111111-0000-0000-0000-000000000007; U8=11111111-0000-0000-0000-000000000008
for u in $U1 $U2 $U3 $U5 $U6 $U7 $U8; do seed $u essential; done
seed $U4 essential 110 0

# 套新 migration 之前：舊函式下的 5 則加抽（歷史資料），U6 本窗免費 2 次＋加抽 1 次。
claim_old $U6 pre1 practice_girl_001 $W1 2 5 true >/dev/null
claim_old $U6 pre2 practice_girl_002 $W1 2 5 true >/dev/null
R=$(claim_old $U6 pre3 practice_girl_003 $W1 2 5 true)
[ "$(jget "$R" cost_messages)" = "5" ] && ok "T0 套用前舊函式扣 5 則" || { bad "T0 pre"; echo "$R"; }

# 整支包在一個交易裡套（正式環境的套用方式也要是單一交易：中途失敗就整支回滾）。
$PS --single-transaction -f "$REPO/supabase/migrations/20261103160000_practice_draw_essential_extra.sql" >/dev/null \
  && ok "M 新 migration 單一交易套用成功" || { bad "M 套用失敗"; exit 1; }

# ── T0：schema 與權限 ──
DEF=$($P -c "select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.practice_profile_draw_events'::regclass and conname='practice_profile_draw_events_cost_messages_check'")
[ "$DEF" = "CHECK ((cost_messages = ANY (ARRAY[0, 5, 20])))" ] && ok "T0 CHECK 放寬成 (0, 5, 20)" || bad "T0 CHECK=$DEF"
N=$($P -c "select count(*) from pg_constraint where conrelid='public.practice_profile_draw_events'::regclass and pg_get_constraintdef(oid) like '%cost_messages%'")
[ "$N" = "1" ] && ok "T0 只剩一條 cost_messages CHECK" || bad "T0 cost CHECK 數=$N"
N=$($P -c "select count(*) from pg_proc where proname='claim_practice_profile_draw'")
[ "$N" = "1" ] && ok "T0 claim 只剩一個簽名" || bad "T0 簽名數=$N"
SIG="public.claim_practice_profile_draw(uuid,text,text,timestamptz,text,integer,integer,boolean,integer,integer,boolean,integer)"
PRIV=$($P -c "select has_function_privilege('anon','$SIG','EXECUTE')::text||has_function_privilege('authenticated','$SIG','EXECUTE')::text||has_function_privilege('service_role','$SIG','EXECUTE')::text")
[ "$PRIV" = "falsefalsetrue" ] && ok "T0 只有 service_role 能執行" || bad "T0 權限=$PRIV"
[ "$(events $U6 "and cost_messages=5")" = "1" ] && ok "T0 歷史 5 則事件保留" || bad "T0 歷史事件"

# ── T1：Essential 一窗：免費 2 次、加抽 1 次（20 則）、第 2 次加抽被上限擋 ──
R1=$(claim $U1 a1 practice_girl_001 $W1 2 20 true true 1)
R2=$(claim $U1 a2 practice_girl_002 $W1 2 20 true true 1)
[ "$(jget "$R1" cost_messages)$(jget "$R2" cost_messages)" = "00" ] && [ "$(jget "$R2" paid_extra_used)" = "0" ] \
  && ok "T1 前 2 抽免費、paid_extra_used 0" || { bad "T1 free"; echo "$R1 $R2"; }
R3=$(claim $U1 a3 practice_girl_003 $W1 2 20 true true 1)
[ "$(jget "$R3" cost_messages)" = "20" ] && [ "$(jget "$R3" paid_extra_used)" = "1" ] && [ "$(used $U1)" = "20" ] \
  && ok "T1 第 3 抽扣 20 則、paid_extra_used 1" || { bad "T1 extra"; echo "$R3"; }
R4=$(claim $U1 a4 practice_girl_004 $W1 2 20 true true 1)
echo "$R4" | grep -q PRACTICE_DRAW_EXTRA_LIMIT_REACHED && [ "$(events $U1 "")" = "3" ] && [ "$(used $U1)" = "20" ] \
  && ok "T1 第 4 抽上限擋下：沒寫事件、沒扣費" || { bad "T1 limit"; echo "$R4"; }

# ── T2：併發不同 requestId 搶最後一次加抽：恰好一筆 20 則 ──
claim $U2 b1 practice_girl_001 $W1 2 20 true true 1 >/dev/null
claim $U2 b2 practice_girl_002 $W1 2 20 true true 1 >/dev/null
(
  $P > "$WORK/t2a.out" 2>&1 <<EOF
begin;
select public.claim_practice_profile_draw(p_user_id=>'$U2', p_request_id=>'b3', p_profile_id=>'practice_girl_003', p_reset_window_start_at=>'$W1', p_tier=>'essential', p_free_allowance=>2, p_extra_cost=>20, p_allow_paid_extra=>true, p_daily_limit=>120, p_monthly_limit=>800, p_charge_quota=>true, p_extra_limit=>1);
select pg_sleep(2);
commit;
EOF
) &
A=$!
sleep 0.6
claim $U2 b4 practice_girl_004 $W1 2 20 true true 1 > "$WORK/t2b.out" 2>&1
wait $A
grep -q '"cost_messages": 20' "$WORK/t2a.out" && grep -q PRACTICE_DRAW_EXTRA_LIMIT_REACHED "$WORK/t2b.out" \
  && ok "T2 併發：先到的扣 20、後到的被上限擋" || { bad "T2"; cat "$WORK/t2a.out" "$WORK/t2b.out"; }
[ "$(events $U2 "and cost_messages=20")" = "1" ] && [ "$(used $U2)" = "20" ] \
  && ok "T2 帳本恰一筆 20 則、只扣 20" || bad "T2 帳本=$(events $U2 "and cost_messages=20") used=$(used $U2)"

# ── T3：上限已滿後，成功那筆的 requestId 重送 → 回放、不重扣 ──
R=$(claim $U1 a3 practice_girl_003 $W1 2 20 true true 1)
[ "$(jget "$R" idempotent_replay)" = "True" ] && [ "$(jget "$R" cost_messages)" = "20" ] && [ "$(jget "$R" paid_extra_used)" = "1" ] && [ "$(used $U1)" = "20" ] \
  && ok "T3 重送回放（不是上限錯誤）、不重扣" || { bad "T3"; echo "$R"; }
R=$(claim $U1 a3 practice_girl_003 $W1 2 20 false true 1)
[ "$(jget "$R" idempotent_replay)" = "True" ] && [ "$(used $U1)" = "20" ] \
  && ok "T3 重送沒帶同意也回放、不重扣" || { bad "T3b"; echo "$R"; }

# ── T3c：同一 requestId 併發 → 後到的在鎖後回放，只扣一次 ──
claim $U3 c1 practice_girl_001 $W1 2 20 true true 1 >/dev/null
claim $U3 c2 practice_girl_002 $W1 2 20 true true 1 >/dev/null
(
  $P > "$WORK/t3a.out" 2>&1 <<EOF
begin;
select public.claim_practice_profile_draw(p_user_id=>'$U3', p_request_id=>'c3', p_profile_id=>'practice_girl_003', p_reset_window_start_at=>'$W1', p_tier=>'essential', p_free_allowance=>2, p_extra_cost=>20, p_allow_paid_extra=>true, p_daily_limit=>120, p_monthly_limit=>800, p_charge_quota=>true, p_extra_limit=>1);
select pg_sleep(2);
commit;
EOF
) &
A=$!
sleep 0.6
claim $U3 c3 practice_girl_009 $W1 2 20 true true 1 > "$WORK/t3b.out" 2>&1
wait $A
grep -q '"idempotent_replay": true' "$WORK/t3b.out" && grep -q '"paid_extra_used": 1' "$WORK/t3b.out" && [ "$(used $U3)" = "20" ] && [ "$(events $U3 "")" = "3" ] \
  && ok "T3c 同 requestId 併發：後到回放、只扣一次" || { bad "T3c"; cat "$WORK/t3a.out" "$WORK/t3b.out"; }

# ── T4：舊伺服器呼叫（不傳上限、5 則）照舊沒有上限 ──
claim_old $U5 d1 practice_girl_001 $W1 2 5 true >/dev/null
claim_old $U5 d2 practice_girl_002 $W1 2 5 true >/dev/null
R1=$(claim_old $U5 d3 practice_girl_003 $W1 2 5 true)
R2=$(claim_old $U5 d4 practice_girl_004 $W1 2 5 true)
[ "$(jget "$R1" cost_messages)$(jget "$R2" cost_messages)" = "55" ] && [ "$(jget "$R2" paid_extra_used)" = "2" ] && [ "$(used $U5)" = "10" ] \
  && ok "T4 舊呼叫：5 則加抽沒有上限、回傳帶 paid_extra_used" || { bad "T4"; echo "$R1 $R2"; }

# ── T5：換窗 → 免費與加抽都恢復 ──
R1=$(claim $U1 e1 practice_girl_011 $W2 2 20 true true 1)
claim $U1 e2 practice_girl_012 $W2 2 20 true true 1 >/dev/null
R3=$(claim $U1 e3 practice_girl_013 $W2 2 20 true true 1)
[ "$(jget "$R1" cost_messages)" = "0" ] && [ "$(jget "$R1" paid_extra_used)" = "0" ] && [ "$(jget "$R3" cost_messages)" = "20" ] && [ "$(used $U1)" = "40" ] \
  && ok "T5 下一窗免費 2 次與加抽 1 次都恢復" || { bad "T5"; echo "$R1 $R3"; }

# ── T6：當日訊息額度不夠 20 則 → 額度錯誤、沒有事件 ──
claim $U4 f1 practice_girl_001 $W1 2 20 true true 1 >/dev/null
claim $U4 f2 practice_girl_002 $W1 2 20 true true 1 >/dev/null
R=$(claim $U4 f3 practice_girl_003 $W1 2 20 true true 1)
echo "$R" | grep -q PRACTICE_DRAW_QUOTA_EXCEEDED_DAILY && [ "$(events $U4 "and cost_messages>0")" = "0" ] && [ "$(used $U4)" = "110" ] \
  && ok "T6 額度不夠：QUOTA_EXCEEDED_DAILY、沒寫事件、沒扣" || { bad "T6"; echo "$R"; }

# ── T7：沒帶同意（p_allow_paid_extra=false）且免費用完 → UPGRADE_REQUIRED ──
R=$(claim $U4 f4 practice_girl_004 $W1 2 20 false true 1)
echo "$R" | grep -q PRACTICE_DRAW_UPGRADE_REQUIRED && ok "T7 不准扣 → UPGRADE_REQUIRED" || { bad "T7"; echo "$R"; }

# ── T8：參數驗證 ──
R=$(claim $U7 g0 practice_girl_001 $W1 2 7 true true 1)
echo "$R" | grep -q "invalid p_extra_cost" && ok "T8 價格 7 被拒" || { bad "T8 cost"; echo "$R"; }
R=$(claim $U7 g0 practice_girl_001 $W1 2 20 true true -1)
echo "$R" | grep -q "invalid p_extra_limit" && ok "T8 上限 -1 被拒" || { bad "T8 limit"; echo "$R"; }

# ── T9：CHECK 擋 7、收 20 ──
R=$($P -c "insert into practice_profile_draw_events (user_id,request_id,profile_id,tier_at_draw,reset_window_start_at,cost_messages) values ('$U8','h1','practice_girl_001','essential','$W1',7)" 2>&1)
echo "$R" | grep -q "practice_profile_draw_events_cost_messages_check" && ok "T9 CHECK 擋 cost 7" || { bad "T9"; echo "$R"; }

# ── T10：測試帳號（不扣額度）：記 20 則事件、不扣、上限照算 ──
claim $U7 i1 practice_girl_001 $W1 2 20 true false 1 >/dev/null
claim $U7 i2 practice_girl_002 $W1 2 20 true false 1 >/dev/null
R1=$(claim $U7 i3 practice_girl_003 $W1 2 20 true false 1)
R2=$(claim $U7 i4 practice_girl_004 $W1 2 20 true false 1)
[ "$(jget "$R1" cost_messages)" = "20" ] && [ "$(used $U7)" = "0" ] && echo "$R2" | grep -q PRACTICE_DRAW_EXTRA_LIMIT_REACHED \
  && ok "T10 測試帳號：記 20 則不扣、上限照算" || { bad "T10"; echo "$R1 $R2"; }

# ── T11：套用前的 5 則加抽也算本窗的加抽次數 ──
R=$(claim $U6 j1 practice_girl_004 $W1 2 20 true true 1)
echo "$R" | grep -q PRACTICE_DRAW_EXTRA_LIMIT_REACHED && [ "$(used $U6)" = "5" ] \
  && ok "T11 套用前的 5 則加抽算進上限" || { bad "T11"; echo "$R"; }

# ── T12：SR 限定翻牌券不佔免費、也不算加抽 ──
$PS -c "insert into public.practice_sr_draw_tickets (user_id,tier_at_grant) values ('$U8','essential');" >/dev/null \
  || { bad "T12 建券失敗"; exit 1; }
RS=$($PS -c "select public.claim_practice_sr_ticket_draw('$U8','k0','practice_girl_050','$W1','essential');" 2>&1) \
  || { bad "T12 券抽失敗"; echo "$RS"; exit 1; }
CONS=$($P -c "select consumed_at is not null from practice_sr_draw_tickets where user_id='$U8'")
SRC=$($P -c "select count(*) from practice_profile_draw_events where user_id='$U8' and bonus_source='subscription_sr'")
[ "$CONS" = "t" ] && [ "$SRC" = "1" ] && ok "T12 券抽成功：券已消耗、有一筆 subscription_sr 事件" || { bad "T12 券抽前置"; echo "$RS"; }
R1=$(claim $U8 k1 practice_girl_001 $W1 2 20 true true 1)
R2=$(claim $U8 k2 practice_girl_002 $W1 2 20 true true 1)
[ "$(jget "$R1" cost_messages)$(jget "$R2" cost_messages)" = "00" ] && [ "$(jget "$R2" paid_extra_used)" = "0" ] \
  && ok "T12 券抽之後免費 2 次照在、paid_extra_used 0" || { bad "T12"; echo "$R1 $R2"; }

# ── T13：同窗同一位、不同 requestId → PROFILE_CONFLICT（unique 路徑照舊）──
R=$(claim $U8 k3 practice_girl_001 $W1 2 20 true true 1)
echo "$R" | grep -q PRACTICE_DRAW_PROFILE_CONFLICT && ok "T13 同窗撞號照舊 PROFILE_CONFLICT" || { bad "T13"; echo "$R"; }

# ── T14：唯讀額度查詢照常 ──
R=$($P -c "select public.get_practice_draw_status('$U1','$W1',2);" 2>&1)
[ "$(jget "$R" free_used)" = "2" ] && [ "$(jget "$R" free_remaining)" = "0" ] \
  && ok "T14 get_practice_draw_status 照常（免費 2/2 用完）" || { bad "T14"; echo "$R"; }

# ── T15：重複套用會在第一步失敗、整支回滾、什麼都不改（不會誤套第二次）──
R=$($PS --single-transaction -f "$REPO/supabase/migrations/20261103160000_practice_draw_essential_extra.sql" 2>&1)
N=$($P -c "select count(*) from pg_proc where proname='claim_practice_profile_draw'")
DEF=$($P -c "select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.practice_profile_draw_events'::regclass and conname='practice_profile_draw_events_cost_messages_check'")
echo "$R" | grep -q "expected exactly one cost_messages IN (0, 5) check" && [ "$N" = "1" ] && [ "$DEF" = "CHECK ((cost_messages = ANY (ARRAY[0, 5, 20])))" ] \
  && ok "T15 重複套用在第一步失敗、函式與 CHECK 不變" || { bad "T15"; echo "$R"; }

echo "== PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ]
