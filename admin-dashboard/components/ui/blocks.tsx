import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// 後台共用的幾個小積木：標題列、區塊、一行數字。刻意只有這幾種，整個後台長得一樣。

export function PageHeader({
  title,
  note,
  action,
}: {
  title: string;
  note?: string;
  action?: ReactNode;
}) {
  return (
    <header className="mb-4 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        {note ? <p className="mt-1 text-sm text-neutral-500">{note}</p> : null}
      </div>
      {action ? <div className="shrink-0 pt-1.5">{action}</div> : null}
    </header>
  );
}

export function Section({
  title,
  note,
  children,
  className,
}: {
  title?: string;
  note?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "mb-3 rounded-xl border border-neutral-200 bg-white p-4",
        className
      )}
    >
      {title ? (
        <h2 className="mb-2 text-sm font-semibold text-neutral-500">{title}</h2>
      ) : null}
      {children}
      {note ? <p className="mt-3 text-xs text-neutral-500">{note}</p> : null}
    </section>
  );
}

/** 一行：左邊是名稱，右邊是數字。「未取得」用提醒色，不會被看成 0。 */
export function Row({
  label,
  value,
  hint,
  strong,
}: {
  label: string;
  value: string;
  hint?: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-neutral-100 py-2 last:border-b-0">
      <div className="min-w-0">
        <div className="text-[15px] text-neutral-700">{label}</div>
        {hint ? <div className="text-xs text-neutral-500">{hint}</div> : null}
      </div>
      <div
        className={cn(
          "shrink-0 tabular-nums",
          strong ? "text-2xl font-semibold" : "text-[17px] font-medium",
          value === "未取得" ? "text-amber-600" : "text-neutral-900"
        )}
      >
        {value}
      </div>
    </div>
  );
}

export function Notice({
  tone,
  children,
}: {
  tone: "warn" | "ok" | "error";
  children: ReactNode;
}) {
  return (
    <div
      role={tone === "ok" ? "status" : "alert"}
      className={cn(
        "mb-3 rounded-xl border p-4 text-[15px] font-medium",
        tone === "warn" && "border-amber-300 bg-amber-50 text-amber-900",
        tone === "error" && "border-red-200 bg-red-50 text-red-800",
        tone === "ok" && "border-neutral-200 bg-white text-neutral-700"
      )}
    >
      {children}
    </div>
  );
}

export function ReloadButton({
  onClick,
  loading,
}: {
  onClick: () => void;
  loading: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      className="min-h-9 rounded-md border border-neutral-300 bg-white px-3 text-sm text-neutral-700 disabled:opacity-50"
    >
      {loading ? "讀取中…" : "重新整理"}
    </button>
  );
}
