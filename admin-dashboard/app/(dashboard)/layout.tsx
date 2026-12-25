// app/(dashboard)/layout.tsx
import { Nav } from "@/components/layout/nav";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen bg-neutral-50 text-neutral-900 md:flex-row">
      <Nav />
      {/* 手機：上方避開狀態列，下方留給底部分頁列與手勢區。 */}
      <main className="min-w-0 flex-1 px-4 pb-[calc(5rem+env(safe-area-inset-bottom))] pt-[calc(1rem+env(safe-area-inset-top))] md:p-8">
        <div className="mx-auto max-w-xl">{children}</div>
      </main>
    </div>
  );
}
