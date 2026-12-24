"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { NAV_ROW_FEEDBACK, cx } from "@/components/ui/control-base";

const PAGES = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/studios", label: "Studios" },
  { href: "/admin/onboarding", label: "Onboarding" },
  { href: "/admin/subscriptions", label: "Subscriptions" },
  { href: "/admin/revenue", label: "Revenue" },
  { href: "/admin/taxes", label: "Taxes" },
  { href: "/admin/ops-alerts", label: "Operations" },
  { href: "/admin/texting-requests", label: "Texting requests" },
  { href: "/admin/terms-notice", label: "Terms notice" },
  { href: "/admin/leads", label: "Leads" },
  { href: "/admin/rollouts", label: "Feature rollouts" },
  { href: "/admin/audit", label: "Audit log" },
] as const;

const ROW = cx("flex min-h-[44px] items-center rounded-md px-3 text-sm pointer-fine:min-h-9", NAV_ROW_FEEDBACK);

export function currentAdminPage(pathname: string): string {
  if (pathname.startsWith("/admin/studios/new") || /^\/admin\/studios\/[^/]+\/offer/.test(pathname)) return "/admin/onboarding";
  if (pathname.startsWith("/admin/payments")) return "/admin/ops-alerts";
  return PAGES.findLast((page) => pathname === page.href || pathname.startsWith(page.href + "/"))?.href ?? "/admin";
}

export function AdminNav({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const current = currentAdminPage(pathname);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls="admin-nav"
        onClick={() => setOpenOn(open ? null : pathname)}
        className={cx(ROW, "ml-auto cursor-pointer border border-line-strong font-medium lg:hidden")}
      >
        {open ? "Close" : "Menu"}
      </button>
      <nav
        id="admin-nav"
        aria-label="Admin"
        data-testid="admin-nav"
        className={cx(open ? "flex" : "hidden", "w-full flex-col gap-0.5 pb-2 lg:flex lg:flex-1 lg:pb-0")}
      >
        {PAGES.map(({ href, label }) => (
          <Link
            key={href}
            href={href}
            aria-current={current === href ? "page" : undefined}
            className={cx(ROW, current === href ? "bg-surface-sunken font-medium text-fg" : "text-fg-muted")}
          >
            {label}
          </Link>
        ))}
        {children}
      </nav>
    </>
  );
}