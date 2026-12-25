"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  Notice,
  PageHeader,
  ReloadButton,
  Row,
  Section,
} from "@/components/ui/blocks";
import { MobileLogout } from "@/components/layout/nav";
import {
  anthropicEstimateUsd,
  showCount,
  showUsd,
  type DailyView,
} from "@/lib/operations/daily-snapshot";

// 「今日」：打開第一眼先回答「有沒有需要處理的事」，再往下看數字。
// 主體是每日摘要存下來的日帳（昨天一整天）；今天到現在只即時數兩件事。
type Day = DailyView & { warnings: string[] };

interface DailyResponse {
  days?: Day[];
  soFar?: { newUsers: number | null; purchases: number | null };
  staleWarning?: string | null;
  error?: string;
}

function dayTitle(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  return `${date.getUTCMonth() + 1} 月 ${date.getUTCDate()} 日（${
    "日一二三四五六"[date.getUTCDay()]
  }）`;
}

function people(value: number | null): string {
  return value === null ? "未取得" : `${showCount(value)} 人`;
}

function times(value: number | null, unit = "筆"): string {
  return value === null ? "未取得" : `${showCount(value)} ${unit}`;
}

export default function TodayPage() {
  const [data, setData] = useState<DailyResponse | null>(null);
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
      setData(payload);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "讀取日帳失敗");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // 從背景切回來（主畫面 App 最常見的打開方式）就重讀一次。
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const days = data?.days ?? [];
  const latest = days[0] ?? null;
  const stale = data?.staleWarning ?? null;
  // 日帳過期的警告放最前面：下面的數字是舊的那一天。
  const warnings = [...(stale ? [stale] : []), ...(latest?.warnings ?? [])];
  const soFar = data?.soFar ?? null;

  return (
    <>
      <PageHeader
        title="今日"
        action={
          <div className="flex items-center gap-3">
            <MobileLogout />
            <ReloadButton onClick={() => void load()} loading={loading} />
          </div>
        }
      />

      {error ? <Notice tone="error">{error}</Notice> : null}

      {data && !error ? (
        warnings.length > 0 ? (
          <Notice tone="warn">
            <ul className="space-y-1">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </Notice>
        ) : (
          <Notice tone="ok">目前沒有待處理事項</Notice>
        )
      ) : null}

      {soFar ? (
        <Section title="今日截至目前">
          <Row label="新註冊" value={people(soFar.newUsers)} />
          <Row label="購買與續訂" value={times(soFar.purchases)} />
        </Section>
      ) : null}

      {latest ? (
        <>
          <Section title={`${dayTitle(latest.day)}全日`}>
            <Row label="使用人數" value={people(latest.users.active)} />
            <Row label="新註冊" value={people(latest.users.fresh)} />
            <Row
              label="收入"
              value={showUsd(latest.revenue.grossUsd)}
              hint={`新購買 ${times(latest.revenue.purchases)}、續訂 ${times(
                latest.revenue.renewals
              )}`}
            />
            {(latest.revenue.cancellations ?? 0) > 0 ? (
              <Row
                label="取消"
                value={times(latest.revenue.cancellations)}
                hint={`其中退款 ${times(latest.revenue.refunds)}`}
              />
            ) : null}
            {(latest.feedback.total ?? 0) > 0 ||
            (latest.feedback.circleReports ?? 0) > 0 ? (
              <Row
                label="用戶回饋"
                value={times(latest.feedback.total, "則")}
                hint={`負評 ${times(latest.feedback.negative, "則")}、檢舉 ${times(
                  latest.feedback.circleReports,
                  "則"
                )}`}
              />
            ) : null}
          </Section>

          <Section title="目前概況">
            <Row label="用戶" value={people(latest.users.total)} />
            <Row
              label="付費用戶"
              value={people(latest.paid.total)}
              hint={
                (latest.paid.cancelledNotExpired ?? 0) > 0
                  ? `其中 ${latest.paid.cancelledNotExpired} 人已取消續訂，到期前仍有效`
                  : undefined
              }
            />
            <Row
              label="本月收入"
              value={showUsd(latest.revenue.monthToDateUsd)}
            />
          </Section>

          <Section
            title="當日估計花費"
            note="依系統紀錄估算，實際金額以供應商帳單為準。尚未計入問教練、鍵盤功能與練習室的 DeepSeek 聊天。"
          >
            <Row
              label="Anthropic"
              hint="由 Eric 負擔"
              value={showUsd(anthropicEstimateUsd(latest))}
            />
            <Row
              label="DeepSeek（生活圈）"
              hint="由 Bruce 負擔"
              value={showUsd(latest.cost.circleUsd)}
            />
          </Section>

          <Section title="近期紀錄">
            {days.slice(0, 7).map((day) => (
              <Row
                key={day.day}
                label={dayTitle(day.day)}
                hint={
                  day.warnings.length > 0
                    ? `${day.warnings.length} 項待確認`
                    : undefined
                }
                value={`${showCount(day.users.active)} 人使用｜${showUsd(
                  day.revenue.grossUsd
                )}`}
              />
            ))}
          </Section>
        </>
      ) : null}

      {data && !error ? (
        <Link
          href="/problems"
          className="mb-3 flex min-h-12 items-center justify-between rounded-xl border border-neutral-200 bg-white px-4 text-[15px] text-neutral-700"
        >
          系統與登入問題
          <span aria-hidden className="text-neutral-400">
            ›
          </span>
        </Link>
      ) : null}
    </>
  );
}
