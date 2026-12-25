"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Notice,
  PageHeader,
  ReloadButton,
  Row,
  Section,
} from "@/components/ui/blocks";
import {
  halfUsd,
  monthTitle,
  type IncomeMonth,
} from "@/lib/operations/income";
import { showUsd } from "@/lib/operations/daily-snapshot";

// 「收入」：這個月收了多少、一人一半是多少。AI 費用各自負擔，不在這裡算。
interface Response {
  thisMonth?: IncomeMonth;
  months?: IncomeMonth[];
  truncated?: boolean;
  error?: string;
}

export default function IncomePage() {
  const [data, setData] = useState<Response | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/income", {
        credentials: "same-origin",
      });
      const payload = (await response.json()) as Response;
      if (!response.ok) throw new Error(payload.error ?? "讀取收入失敗");
      setData(payload);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "讀取收入失敗");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const current = data?.thisMonth ?? null;
  const earlier = (data?.months ?? []).filter(
    (row) => row.month !== current?.month
  );

  return (
    <>
      <PageHeader
        title="收入"
        note={current ? monthTitle(current.month) : undefined}
        action={<ReloadButton onClick={() => void load()} loading={loading} />}
      />

      {error ? <Notice tone="error">{error}</Notice> : null}

      {current ? (
        <>
          <Section note="以上為用戶支付金額，尚未扣除 Apple 抽成（15% 或 30%）。實際分潤以 Apple 每月撥款為準。">
            <Row label="本月收入" value={showUsd(current.usd)} strong />
            <Row
              label="新購買"
              value={`${current.purchases} 筆`}
            />
            <Row label="續訂" value={`${current.renewals} 筆`} />
          </Section>

          <Section title="分潤（各 50%）">
            <Row label="Eric" value={showUsd(halfUsd(current.usd))} />
            <Row label="Bruce" value={showUsd(halfUsd(current.usd))} />
          </Section>

          <Section
            title="歷史月份"
            note={data?.truncated ? "交易筆數較多，較早的月份未列出。" : undefined}
          >
            {earlier.length === 0 ? (
              <p className="py-2 text-[15px] text-neutral-500">
                尚無其他月份的收入。
              </p>
            ) : (
              earlier.map((row) => (
                <Row
                  key={row.month}
                  label={monthTitle(row.month)}
                  hint={`新購買 ${row.purchases} 筆、續訂 ${row.renewals} 筆`}
                  value={showUsd(row.usd)}
                />
              ))
            )}
          </Section>
        </>
      ) : null}
    </>
  );
}
