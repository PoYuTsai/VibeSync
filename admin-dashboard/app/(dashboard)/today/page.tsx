"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  showCount,
  showUsd,
  totalTrackedCostUsd,
  type DailyView,
} from "@/lib/operations/daily-snapshot";

// 手機上點開就能看的「今日」頁：每日摘要存下來的日帳，最新一天放最上面。
// 版面以手機為主（單欄、大字），電腦上自動變成多欄。

type Day = DailyView & { warnings: string[] };

interface DailyResponse {
  days?: Day[];
  staleWarning?: string | null;
  error?: string;
}

function weekday(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime())
    ? ""
    : `（${"日一二三四五六"[date.getUTCDay()]}）`;
}

function daysSince(
  received: number | null,
  iso: string | null,
  day: string
): string {
  // 付款通知那一塊整個拿不到時，不能說成「從未收到」。
  if (received === null) return "未取得";
  if (!iso) return "從未收到";
  const last = new Date(iso).getTime();
  const end = new Date(`${day}T16:00:00Z`).getTime();
  if (!Number.isFinite(last) || !Number.isFinite(end)) return "未取得";
  const days = Math.floor((end - last) / 86_400_000);
  return days <= 0 ? "當天有收到" : `${days} 天前`;
}

function Figure({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-gray-500">{label}</div>
      <div
        className={`mt-0.5 text-2xl font-bold tabular-nums ${
          value === "未取得" ? "text-amber-600" : "text-gray-900"
        }`}
      >
        {value}
      </div>
      {hint ? <div className="mt-0.5 text-xs text-gray-500">{hint}</div> : null}
    </div>
  );
}

export default function TodayPage() {
  const [days, setDays] = useState<Day[]>([]);
  const [staleWarning, setStaleWarning] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/daily", {
        credentials: "same-origin",
      });
      const payload = (await response.json()) as DailyResponse;
      if (!response.ok) throw new Error(payload.error ?? "讀取日帳失敗");
      setDays(payload.days ?? []);
      setStaleWarning(payload.staleWarning ?? null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "讀取日帳失敗");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const latest = days[0] ?? null;
  // 日帳過期的警告放最前面：下面的數字是舊的那一天。
  const warnings = latest
    ? [...(staleWarning ? [staleWarning] : []), ...latest.warnings]
    : [];

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold md:text-3xl">今日</h1>
          <p className="mt-1 text-sm text-gray-500">
            {latest
              ? `${latest.day}${weekday(latest.day)}一整天的數字，台北時間`
              : "每天早上 9 點左右會算出前一天的數字"}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => void load()}
          disabled={loading}
          className="shrink-0"
        >
          <RefreshCcw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          <span className="ml-2">重新整理</span>
        </Button>
      </div>

      {error ? (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="p-4 text-sm text-red-700">{error}</CardContent>
        </Card>
      ) : null}

      {!error && !loading && !latest ? (
        <Card className="border-amber-300 bg-amber-50">
          <CardContent className="p-4 text-sm font-medium text-amber-900">
            {staleWarning ?? "還沒有任何一天的資料。"}
          </CardContent>
        </Card>
      ) : null}

      {latest ? (
        <>
          <Card
            className={
              warnings.length > 0
                ? "border-amber-300 bg-amber-50"
                : "border-emerald-200 bg-emerald-50"
            }
          >
            <CardContent className="p-4">
              {warnings.length > 0 ? (
                <div className="flex gap-3">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                  <ul className="space-y-1 text-sm font-medium text-amber-900">
                    {warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="flex items-center gap-3 text-sm font-medium text-emerald-800">
                  <CheckCircle2 className="h-5 w-5 shrink-0" />
                  沒有需要處理的事
                </div>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">收入（正式環境）</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-4">
                <Figure label="當天" value={showUsd(latest.revenue.grossUsd)} />
                <Figure
                  label="本月累計"
                  value={showUsd(latest.revenue.monthToDateUsd)}
                />
                <Figure
                  label="新購買"
                  value={showCount(latest.revenue.purchases)}
                />
                <Figure label="續訂" value={showCount(latest.revenue.renewals)} />
                <Figure
                  label="取消"
                  value={showCount(latest.revenue.cancellations)}
                  hint={`其中退款 ${showCount(latest.revenue.refunds)}`}
                />
                <Figure
                  label="扣款失敗"
                  value={showCount(latest.revenue.billingIssues)}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">付費用戶</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-4">
                <Figure
                  label="付費中"
                  value={showCount(latest.paid.total)}
                  hint={`Starter ${showCount(latest.paid.starter)}・Essential ${showCount(
                    latest.paid.essential
                  )}`}
                />
                <Figure
                  label="已取消、還沒到期"
                  value={showCount(latest.paid.cancelledNotExpired)}
                />
                <Figure
                  label="內部測試帳號"
                  value={showCount(latest.paid.internalAccounts)}
                  hint="掛付費方案，不算付費用戶"
                />
                <Figure
                  label="付款通知"
                  value={showCount(latest.webhook.received)}
                  hint={`最後一次：${daysSince(
                    latest.webhook.received,
                    latest.webhook.lastReceivedAt,
                    latest.day
                  )}`}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">用戶</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-3 gap-4">
                <Figure label="總數" value={showCount(latest.users.total)} />
                <Figure label="新註冊" value={showCount(latest.users.fresh)} />
                <Figure label="有使用" value={showCount(latest.users.active)} />
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">系統與花費</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-4">
                <Figure
                  label="AI 呼叫"
                  value={showCount(latest.ai.calls)}
                  hint={`失敗 ${showCount(latest.ai.failed)}・被擋 ${showCount(
                    latest.ai.filtered
                  )}`}
                />
                <Figure
                  label="排程"
                  value={showCount(latest.cron.runs)}
                  hint={`失敗 ${showCount(latest.cron.failed)}`}
                />
                <Figure
                  label="已記錄的花費"
                  value={showUsd(totalTrackedCostUsd(latest))}
                  hint="只含練習室與生活圈兩本帳"
                />
                <Figure
                  label="回饋"
                  value={showCount(latest.feedback.total)}
                  hint={`負評 ${showCount(latest.feedback.negative)}・檢舉 ${showCount(
                    latest.feedback.circleReports
                  )}`}
                />
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">最近幾天</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <ul className="divide-y">
                {days.map((day) => (
                  <li key={day.day} className="px-4 py-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="font-semibold tabular-nums">
                        {day.day.slice(5)}
                        <span className="ml-1 text-xs font-normal text-gray-500">
                          {weekday(day.day)}
                        </span>
                      </span>
                      <span className="text-right text-sm tabular-nums text-gray-700">
                        收入 {showUsd(day.revenue.grossUsd)}・付費{" "}
                        {showCount(day.paid.total)}・新註冊{" "}
                        {showCount(day.users.fresh)}・有使用{" "}
                        {showCount(day.users.active)}
                      </span>
                    </div>
                    {day.warnings.length > 0 ? (
                      <div className="mt-1 text-xs text-amber-700">
                        {day.warnings.join("；")}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <p className="px-1 text-xs text-gray-500">
            這些是每日摘要存下來的數字，跟 Discord 那一則相同，存下後不會再變。金額是
            RevenueCat 回報的美元價格，實際入帳以 Apple 財務報表為準。
          </p>
        </>
      ) : null}
    </div>
  );
}
