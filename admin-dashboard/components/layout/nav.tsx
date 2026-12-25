"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { CalendarCheck, LogOut, Users, Wallet } from "lucide-react";
import { cn } from "@/lib/utils";

// 只有三個入口。手機固定在底部（存到主畫面後像 App 的分頁列），電腦在左邊。
const navItems = [
  { href: "/today", label: "今日", icon: CalendarCheck, also: ["/problems"] },
  { href: "/users", label: "用戶", icon: Users, also: [] as string[] },
  { href: "/income", label: "收入", icon: Wallet, also: [] as string[] },
];

async function logout(router: ReturnType<typeof useRouter>) {
  let done = false;
  let revoked = false;
  try {
    const response = await fetch("/api/auth/logout", { method: "POST" });
    done = response.ok;
    const body = (await response.json()) as { revoked?: boolean };
    revoked = done && body.revoked !== false;
  } catch {
    // 下面一起處理。
  }
  if (!done) {
    window.alert("登出沒有完成（可能是網路問題），這台裝置還是登入狀態。請再按一次登出。");
    return;
  }
  if (!revoked) {
    window.alert(
      "這台裝置已經登出。但沒辦法確認伺服器端的登入已作廢（可能是網路問題），" +
        "如果是因為手機遺失或借人才登出，請到 Supabase 後台把這個帳號的登入全部登出。"
    );
  }
  router.push("/login");
  router.refresh();
}

export function Nav() {
  const pathname = usePathname();
  const router = useRouter();

  const handleLogout = () => logout(router);

  const isActive = (item: (typeof navItems)[number]) =>
    pathname === item.href || item.also.includes(pathname);

  return (
    <>
      {/* 手機：底部分頁列，留出 iPhone 底部手勢區。 */}
      <nav
        aria-label="主要頁面"
        className="fixed inset-x-0 bottom-0 z-20 border-t border-neutral-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        <ul className="mx-auto flex max-w-xl">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isActive(item);
            return (
              <li key={item.href} className="flex-1">
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs",
                    active ? "font-semibold text-neutral-900" : "text-neutral-500"
                  )}
                >
                  <Icon className="h-5 w-5" strokeWidth={active ? 2.4 : 1.8} />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* 電腦：左側一欄。 */}
      <nav
        aria-label="主要頁面"
        className="hidden min-h-screen w-48 shrink-0 flex-col border-r border-neutral-200 bg-white p-4 md:flex"
      >
        <div className="mb-6 px-2 text-sm font-semibold text-neutral-900">
          VibeSync 後台
        </div>
        <ul className="flex-1 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isActive(item);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-3 rounded-md px-2 py-2 text-sm",
                    active
                      ? "bg-neutral-100 font-semibold text-neutral-900"
                      : "text-neutral-600 hover:bg-neutral-50"
                  )}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
        <button
          type="button"
          onClick={handleLogout}
          className="flex items-center gap-3 rounded-md px-2 py-2 text-sm text-neutral-500 hover:bg-neutral-50"
        >
          <LogOut className="h-4 w-4" />
          登出
        </button>
      </nav>
    </>
  );
}

/** 手機版每頁右上角的登出（電腦版在左側欄）。 */
export function MobileLogout() {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => logout(router)}
      className="text-sm text-neutral-500 md:hidden"
    >
      登出
    </button>
  );
}
