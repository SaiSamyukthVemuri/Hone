"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { NAV_ROW_FEEDBACK, cx } from "@/components/ui/control-base";

type Item = { href: string; label: string; no?: string; filters?: true };
const GROUPS: readonly { label: string; items: readonly Item[] }[] = [
  { label: "Business", items: [
    { no: "01", href: "/admin", label: "Overview", filters: true },
    { no: "02", href: "/admin/revenue", label: "Revenue", filters: true },
    { no: "03", href: "/admin/subscriptions", label: "Subscriptions", filters: true },
    { no: "04", href: "/admin/taxes", label: "Taxes", filters: true },
  ] },
  { label: "Workspace", items: [
    { no: "05", href: "/admin/studios", label: "Studios" },
    { no: "06", href: "/admin/onboarding", label: "Onboarding" },
  ] },
  { label: "Today", items: [{ no: "07", href: "/admin/ops-alerts", label: "Operations" }] },
];
const MORE: readonly Item[] = [
  { href: "/admin/leads", label: "Leads" },
  { href: "/admin/texting-requests", label: "Texting" },
  { href: "/admin/terms-notice", label: "Terms notice" },
  { href: "/admin/support-access", label: "Support access" },
  { href: "/admin/audit", label: "Audit history" },
  { href: "/admin/rollouts", label: "Feature rollouts" },
];
const PAGES = [...GROUPS.flatMap((g) => g.items), ...MORE];
const KEPT = ["period", "from", "to", "currency"];

export function currentAdminPage(pathname: string): string {
  if (pathname.startsWith("/admin/studios/new") || /^\/admin\/studios\/[^/]+\/offer/.test(pathname)) return "/admin/onboarding";
  if (pathname.startsWith("/admin/payments") || pathname.startsWith("/admin/job-health")) return "/admin/ops-alerts";
  if (/^\/admin\/studios\/[^/]+\/support/.test(pathname)) return "/admin/support-access";
  if (pathname.startsWith("/admin/users")) return "/admin/studios";
  return PAGES.findLast((page) => pathname === page.href || pathname.startsWith(page.href + "/"))?.href ?? "/admin";
}

export function AdminNav({ newStudio, badge, foot }: { newStudio: ReactNode; badge: ReactNode; foot: ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const current = currentAdminPage(pathname);
  const kept = new URLSearchParams([...(search ?? [])].filter(([name]) => KEPT.includes(name))).toString();
  const row = ({ href, label, no, filters }: Item) => {
    const here = current === href;
    return (
      <li key={href}>
        <Link
          href={filters && kept ? `${href}?${kept}` : href}
          aria-current={here ? "page" : undefined}
          className={cx(
            "relative flex items-center rounded-md px-3 lg:-mx-0.5",
            NAV_ROW_FEEDBACK,
            no ? "min-h-[2.75rem] text-[0.9375rem] lg:mb-1 lg:min-h-[2.75rem]" : "min-h-[44px] text-sm pointer-fine:min-h-9",
            here ? "bg-[#eaf0e9] font-bold text-fg before:absolute before:inset-y-1 before:left-0 before:w-[3px] before:bg-fg" : no ? "text-fg" : "text-fg-muted",
          )}
        >
          {no ? <span aria-hidden="true" className={cx("admin-mono w-[1.9375rem] shrink-0 text-xs font-normal", here ? "text-success-fg" : "text-fg-muted")}>{no}</span> : null}
          <span className="flex-1">{label}</span>
          {href === "/admin/ops-alerts" ? badge : null}
        </Link>
      </li>
    );
  };
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls="admin-nav"
        onClick={() => setOpenOn(open ? null : pathname)}
        className={cx("ml-auto flex min-h-[44px] cursor-pointer items-center rounded-md border border-line-strong px-4 text-sm font-bold lg:hidden", NAV_ROW_FEEDBACK)}
      >
        {open ? "Close" : "Menu"}
      </button>
      <div id="admin-nav" className={cx(open ? "flex" : "hidden", "w-full flex-col pb-3 pt-3 lg:flex lg:flex-1 lg:pb-0 lg:pt-6")}>
        {newStudio}
        <nav aria-label="Admin" data-testid="admin-nav" className="mt-4 lg:mt-[2.3125rem]">
          {GROUPS.map((group) => (
            <section key={group.label} aria-labelledby={"admin-nav-" + group.label} className={cx("mb-4 lg:mb-[1.5rem]", group.label === "Today" && "lg:mt-[4.4375rem]")}>
              <h2 id={"admin-nav-" + group.label} className="admin-mono mx-2.5 mb-2 border-b border-line pb-1.5 text-xs font-normal uppercase leading-5 text-fg-muted">{group.label}</h2>
              <ul>{group.items.map(row)}</ul>
            </section>
          ))}
          <details key={pathname} open={MORE.some((item) => item.href === current)} className="group">
            <summary className={cx("flex min-h-[44px] cursor-pointer list-none items-center justify-between rounded-md px-3 text-sm text-fg-muted pointer-fine:min-h-9 [&::-webkit-details-marker]:hidden", NAV_ROW_FEEDBACK)}>
              More <span aria-hidden="true" className="group-open:rotate-180">↓</span>
            </summary>
            <ul>{MORE.map(row)}</ul>
          </details>
        </nav>
        {foot}
      </div>
    </>
  );
}
