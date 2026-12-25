"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  Notice,
  PageHeader,
  ReloadButton,
  Section,
} from "@/components/ui/blocks";

// 「系統與登入問題」：出事時 Eric 來這裡看最近失敗了什麼。平常不用看。
interface ErrorsResponse {
  last7Days?: number;
  errors?: Array<{ id: string; at: string; kind: string }>;
  error?: string;
}
interface LoginResponse {
  last7Days?: number;
  capped?: boolean;
  failures?: Array<{
    id: string;
    at: string;
    event: string;
    code: string;
    version: string;
    platform: string;
  }>;
  error?: string;
}

function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function Line({ at, main, sub }: { at: string; main: string; sub?: string }) {
  return (
    <li className="flex items-baseline justify-between gap-3 border-b border-neutral-100 py-2 last:border-b-0">
      <span className="min-w-0">
        <span className="block break-all text-[15px] text-neutral-900">
          {main}
        </span>
        {sub ? (
          <span className="block text-xs text-neutral-500">{sub}</span>
        ) : null}
      </span>
      <span className="shrink-0 text-xs tabular-nums text-neutral-500">
        {when(at)}
      </span>
    </li>
  );
}

export default function ProblemsPage() {
  const [errors, setErrors] = useState<ErrorsResponse | null>(null);
  const [logins, setLogins] = useState<LoginResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    const problems: string[] = [];
    const read = async <T extends { error?: string }>(
      url: string,
      label: string
    ): Promise<T | null> => {
      try {
        const response = await fetch(url, { credentials: "same-origin" });
        const payload = (await response.json()) as T;
        if (!response.ok) throw new Error(payload.error ?? label);
        return payload;
      } catch {
        problems.push(`無法讀取${label}`);
        return null;
      }
    };
    const [errorData, loginData] = await Promise.all([
      read<ErrorsResponse>("/api/admin/errors", "AI 失敗紀錄"),
      read<LoginResponse>("/api/admin/auth-diagnostics", "登入紀錄"),
    ]);
    setErrors(errorData);
    setLogins(loginData);
    setFailed(problems);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <Link href="/today" className="mb-2 inline-block text-sm text-neutral-500">
        ‹ 今日
      </Link>
      <PageHeader
        title="系統與登入問題"
        note="最近 7 天"
        action={<ReloadButton onClick={() => void load()} loading={loading} />}
      />

      {failed.map((message) => (
        <Notice key={message} tone="error">
          {message}
        </Notice>
      ))}

      {errors ? (
        <Section
          title={`AI 請求失敗 ${errors.last7Days ?? 0} 次`}
          note="僅涵蓋有留存紀錄的功能（例如對話分析）。"
        >
          {(errors.errors ?? []).length === 0 ? (
            <p className="py-2 text-[15px] text-neutral-500">沒有失敗紀錄。</p>
          ) : (
            <ul>
              {(errors.errors ?? []).map((row) => (
                <Line key={row.id} at={row.at} main={row.kind} />
              ))}
            </ul>
          )}
        </Section>
      ) : null}

      {logins ? (
        <Section
          title={`登入或註冊失敗 ${logins.last7Days ?? 0}${
            logins.capped ? "+" : ""
          } 次`}
        >
          {(logins.failures ?? []).length === 0 ? (
            <p className="py-2 text-[15px] text-neutral-500">沒有失敗紀錄。</p>
          ) : (
            <ul>
              {(logins.failures ?? []).map((row) => (
                <Line
                  key={row.id}
                  at={row.at}
                  main={row.code || row.event || "未知"}
                  sub={[row.event, row.platform, row.version]
                    .filter(Boolean)
                    .join("｜")}
                />
              ))}
            </ul>
          )}
        </Section>
      ) : null}
    </>
  );
}
