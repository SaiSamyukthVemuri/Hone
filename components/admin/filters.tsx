"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { PERIODS, type PeriodKey } from "@/lib/admin/business/period";
import { FOCUS_RING, NAV_ROW_FEEDBACK, cx } from "@/components/ui/control-base";
import { actionClass } from "./kit";

const DROPPED = ["period", "from", "to", "currency", "page"];

export function Menu({ label, name, trigger, children }: { label: ReactNode; name: string; trigger?: string; children: ReactNode }) {
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent | KeyboardEvent) => {
      const menu = box.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        menu.open = false;
        menu.querySelector("summary")?.focus();
      } else if (!menu.contains(event.target as Node)) menu.open = false;
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", close); };
  }, []);
  return (
    <details ref={box} name="admin-filters" className="group relative" onClick={(e) => { if ((e.target as HTMLElement).closest("a")) box.current!.open = false; }}>
      <summary aria-label={typeof label === "string" ? `${name}: ${label}` : undefined} className={cx(trigger ?? actionClass("light", "px-7"), "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>
        {label}<span aria-hidden="true" className="group-open:rotate-180">↓</span>
      </summary>
      <div className="absolute left-0 z-30 mt-1.5 w-60 rounded-lg border border-line-strong bg-surface p-1.5 shadow-lg sm:left-auto sm:right-0">{children}</div>
    </details>
  );
}

export const ITEM = cx("flex min-h-[44px] items-center rounded-md px-3 text-sm pointer-fine:min-h-9", NAV_ROW_FEEDBACK);
const FIELD = cx("mt-1 block min-h-[44px] w-full rounded-md border border-line-strong bg-surface px-2 text-sm pointer-fine:min-h-9", FOCUS_RING);

export type FilterState = { withMoney?: boolean; period: PeriodKey; from: string; to: string; currency: string; currencies: string[]; today: string };
export function PageFilters({ withMoney = true, period, from, to, currency, currencies, today }: FilterState) {
  const pathname = usePathname();
  const search = useSearchParams();
  const href = (next: Record<string, string>) => {
    const q = new URLSearchParams([...(search ?? [])].filter(([name]) => !DROPPED.includes(name)));
    const all: Record<string, string> = { period, currency, ...next };
    if (all.period !== "mtd") q.set("period", all.period!);
    if (all.period === "custom") { q.set("from", from); q.set("to", to); }
    if (all.currency !== "USD") q.set("currency", all.currency!);
    return q.size > 0 ? `${pathname}?${q}` : pathname;
  };
  const kept = [...(search ?? [])].filter(([name]) => !["period", "from", "to", "page"].includes(name));
  const mark = (here: boolean) => ({ "aria-current": here ? "true" as const : undefined, className: cx(ITEM, here && "font-bold") });
  return (
    <>
      {withMoney ? <Menu name="Currency" label={`Amounts in ${currency}`}>
        <p className="px-3 pb-2 pt-1.5 text-[0.8125rem] leading-5 text-fg-muted">Money is shown in one currency at a time and never added together. Numbers of studios and users count every currency.</p>
        <ul>{currencies.map((c) => <li key={c}><Link href={href({ currency: c })} {...mark(c === currency)}>{c}</Link></li>)}</ul>
      </Menu> : null}
      <Menu name="Period" label={PERIODS.find((p) => p.key === period)!.label}>
        <ul>{PERIODS.filter((p) => p.key !== "custom").map((p) => <li key={p.key}><Link href={href({ period: p.key })} {...mark(p.key === period)}>{p.label}</Link></li>)}</ul>
        <form action={pathname} className="mt-1 border-t border-line px-3 pb-2 pt-3 text-sm">
          <p className="font-bold">Custom range</p>
          {kept.map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
          <input type="hidden" name="period" value="custom" />
          <label className="mt-2 block">From<input type="date" name="from" required min="2025-01-01" max={today} defaultValue={from} className={FIELD} /></label>
          <label className="mt-2 block">To<input type="date" name="to" required min="2025-01-01" max={today} defaultValue={to} className={FIELD} /></label>
          <button type="submit" className={cx(actionClass("dark", "px-3"), "mt-3 w-full")}>Show</button>
        </form>
      </Menu>
    </>
  );
}
