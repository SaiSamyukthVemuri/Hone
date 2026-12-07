"use client";

import { usePathname } from "next/navigation";
import { PendingLink } from "@/components/pending-link";
import { cx, NAV_ROW_FEEDBACK, NAV_ROW_FOCUS } from "@/components/ui/control-base";
import type { ReactNode } from "react";

export type NavMatch = "exact" | "section";

export function isCurrentSection(
  pathname: string | null,
  href: string,
  match: NavMatch,
): boolean {
  if (!pathname) return false;
  const norm = (p: string) => (p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p);
  const path = norm(pathname);
  const target = norm(href);
  if (path === target) return true;
  if (match === "exact") return false;
  return path.startsWith(`${target}/`);
}

const NAV_LINK_BASE = "rounded-md px-3 py-2";

export const NAV_LINK_CURRENT = `bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100 ${NAV_ROW_FOCUS}`;
const NAV_LINK_IDLE = NAV_ROW_FEEDBACK;

// Constraint: the App Router <Link> reads this at runtime; next/link's public types omit it.
export const PREFETCH_ON_INTENT = { unstable_dynamicOnHover: true } as Record<never, never>;

export function PrimaryNavLink({
  href,
  match = "section",
  pendingLabel,
  testId,
  children,
}: {
  href: string;
  match?: NavMatch;
  pendingLabel: string;
  testId: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const current = isCurrentSection(pathname, href, match);
  return (
    <PendingLink
      href={href}
      {...PREFETCH_ON_INTENT}
      data-testid={testId}
      pendingLabel={pendingLabel}
      aria-current={current ? "page" : undefined}
      className={cx(NAV_LINK_BASE, current ? NAV_LINK_CURRENT : NAV_LINK_IDLE)}
    >
      {children}
    </PendingLink>
  );
}
