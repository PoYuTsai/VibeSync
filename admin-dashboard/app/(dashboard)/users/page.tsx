"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Notice,
  PageHeader,
  ReloadButton,
  Row,
  Section,
} from "@/components/ui/blocks";
import { planLabel, type UserSummary } from "@/lib/operations/user-list";
import { cn } from "@/lib/utils";

// 「用戶」：外部用戶有幾個、誰在付費。一人一列，點開看細節。
type Filter = "outside" | "paying" | "internal";
type Response = UserSummary & { truncated?: boolean; error?: string };

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: "outside", label: "用戶" },
  { key: "paying", label: "付費中" },
  { key: "internal", label: "內部" },
];

function taipeiDate(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).format(date);
}

export default function UsersPage() {
  const [data, setData] = useState<UserSummary | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("outside");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  // 內部帳號的明細只有切到「內部」時才跟伺服器要。
  const scope = filter === "internal" ? "internal" : "outside";
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/users?scope=${scope}`, {
        credentials: "same-origin",
      });
      const payload = (await response.json()) as Response;
      if (!response.ok) throw new Error(payload.error ?? "讀取用戶失敗");
      setData({ counts: payload.counts, users: payload.users });
      setTruncated(Boolean(payload.truncated));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "讀取用戶失敗");
    } finally {
      setLoading(false);
    }
  }, [scope]);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (data?.users ?? []).filter((user) => {
      if (filter === "internal" ? !user.internal : user.internal) return false;
      if (filter === "paying" && user.paidTier === null) return false;
      return needle === "" || user.email.toLowerCase().includes(needle);
    });
  }, [data, filter, query]);

  return (
    <>
      <PageHeader
        title="用戶"
        note="不含內部與親友測試帳號"
        action={<ReloadButton onClick={() => void load()} loading={loading} />}
      />

      {error ? <Notice tone="error">{error}</Notice> : null}

      {data ? (
        <>
          <Section>
            <Row label="用戶" value={String(data.counts.outside)} strong />
            <Row
              label="最近 7 天新註冊"
              value={String(data.counts.newLast7Days)}
            />
            <Row
              label="付費用戶"
              value={String(data.counts.paying)}
              hint="正式購買且尚未到期"
            />
          </Section>

          <div className="mb-3 flex gap-2">
            {FILTERS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setFilter(item.key)}
                aria-pressed={filter === item.key}
                className={cn(
                  "min-h-10 flex-1 rounded-md border text-sm",
                  filter === item.key
                    ? "border-neutral-900 bg-neutral-900 font-semibold text-white"
                    : "border-neutral-300 bg-white text-neutral-700"
                )}
              >
                {item.label}
                {item.key === "internal" ? ` ${data.counts.internal}` : ""}
              </button>
            ))}
          </div>

          <input
            type="search"
            inputMode="email"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="以 email 搜尋"
            aria-label="以 email 搜尋"
            className="mb-3 min-h-11 w-full rounded-md border border-neutral-300 bg-white px-3 text-base"
          />

          <Section
            note={truncated ? "帳號數量較多，僅列出最新的 1,000 個。" : undefined}
          >
            {shown.length === 0 ? (
              <p className="py-2 text-[15px] text-neutral-500">
                {filter === "paying" ? "目前沒有付費用戶。" : "沒有符合的帳號。"}
              </p>
            ) : (
              <ul>
                {shown.map((user) => {
                  const open = openId === user.id;
                  return (
                    <li
                      key={user.id}
                      className="border-b border-neutral-100 last:border-b-0"
                    >
                      <button
                        type="button"
                        onClick={() => setOpenId(open ? null : user.id)}
                        aria-expanded={open}
                        className="flex w-full items-center justify-between gap-3 py-3 text-left"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-[15px] text-neutral-900">
                            {user.email || "（沒有 email）"}
                          </span>
                          <span className="block text-xs text-neutral-500">
                            {taipeiDate(user.createdAt)} 註冊
                          </span>
                        </span>
                        <span
                          className={cn(
                            "shrink-0 text-sm",
                            user.paidTier
                              ? "font-semibold text-neutral-900"
                              : "text-neutral-500"
                          )}
                        >
                          {user.paidTier
                            ? planLabel(user.paidTier)
                            : user.internal
                              ? "內部"
                              : "免費"}
                        </span>
                      </button>
                      {open ? (
                        <div className="pb-3">
                          <Row
                            label="方案"
                            value={
                              user.paidTier
                                ? `${planLabel(user.paidTier)}${user.cancelled ? "（已取消）" : ""}`
                                : user.planOnRecord === "free"
                                  ? "免費"
                                  : `${planLabel(user.planOnRecord)}（非正式購買或已到期）`
                            }
                          />
                          <Row label="到期日" value={taipeiDate(user.expiresAt)} />
                          <Row
                            label="本月用量"
                            value={`${user.monthlyUsed} 則`}
                          />
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
        </>
      ) : null}
    </>
  );
}
