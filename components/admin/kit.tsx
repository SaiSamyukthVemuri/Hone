import type { ReactNode } from "react";
import Link from "next/link";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import type { StatusTone } from "@/components/ui/status-pill";

export type InkTone = "muted" | "good" | "warn" | "bad";
const INK: Record<InkTone, string> = { muted: "text-fg-muted", good: "text-success-fg", warn: "text-warning-fg", bad: "text-danger-fg" };
export const SERIES = { blue: "#2454de", green: "#0fa578", purple: "#bd9beb", orange: "#ff8a3d", brown: "#884115", grey: "#8f9891", yellow: "#ffe45e" } as const;
export type Series = keyof typeof SERIES;
export const PARTS: readonly Series[] = ["blue", "green", "purple", "orange", "yellow", "brown", "grey"];

export function AdminHeader({ title, facts, actions }: { title: string; facts: ReactNode[]; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
      <div className="min-w-0 flex-1 basis-80">
        <h1 className="text-[2.3125rem] font-bold leading-[2.75rem] tracking-[-0.022em]">{title}</h1>
        <p className="flex flex-wrap gap-x-3 pt-1 text-[0.9375rem] leading-[1.375rem] text-fg-muted">
          {facts.flatMap((fact, i) => [i > 0 ? <span key={"/" + i} aria-hidden="true">/</span> : null, <span key={i}>{fact}</span>])}
        </p>
      </div>
      {actions ? <div className="flex flex-wrap gap-3 pt-2">{actions}</div> : null}
    </header>
  );
}

const ACTION = "relative inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2.5 rounded-md text-sm font-bold sm:min-h-[2.625rem]";
const ACTION_COLORS = {
  dark: "bg-accent text-on-accent hover:bg-accent-hover active:bg-accent-active",
  light: "border border-line bg-surface text-fg hover:border-line-strong hover:bg-surface-sunken",
  red: "bg-danger-fg text-on-accent",
  "red-outline": "border border-danger-fg/40 bg-surface text-danger-fg hover:border-danger-fg hover:bg-surface-sunken",
} as const;
export const actionClass = (kind: keyof typeof ACTION_COLORS = "dark", space = "px-8") => cx(ACTION, space, FOCUS_RING, "hone-transition-press", ACTION_COLORS[kind]);

export function ArrowLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link href={href} className={cx("inline-flex min-h-[44px] items-center gap-2 rounded-sm text-sm font-bold text-success-fg hover:underline sm:min-h-0", FOCUS_RING, className)}>
      {children}<span aria-hidden="true">→</span>
    </Link>
  );
}

export type Stat = { label: string; value: string; unit?: string; note: ReactNode; tone?: InkTone; href?: string; trend?: { values: number[]; color: Series; label: string }; seats?: { used: number; limit: number } };
export function StatStrip({ stats }: { stats: Stat[] }) {
  return (
    <dl className="mt-[1.3125rem] grid rounded-lg border border-line bg-surface sm:grid-cols-2 xl:grid-cols-4">
      {stats.map((stat, i) => (
        <div key={stat.label} className={cx("relative border-line px-[1.0625rem] pb-[0.9375rem] pt-[0.8125rem]", i > 0 && "border-t", i === 1 && "sm:border-t-0", i > 1 && "xl:border-t-0",
          i > 0 && "xl:before:absolute xl:before:inset-y-3 xl:before:left-0 xl:before:w-px xl:before:bg-line", stat.href && "hover:bg-surface-sunken")}>
          <dt className="text-sm font-bold leading-5 text-fg-muted">
            {stat.href ? <Link href={stat.href} className="after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-focus-ring">{stat.label}</Link> : stat.label}
          </dt>
          <dd className="m-0">
            <span className="flex items-center justify-between gap-3 pr-1.5 pt-1">
              <span className="text-[2.0625rem] font-bold leading-[2.75rem] tracking-[-0.02em]">{stat.value}{stat.unit && stat.value !== "Unknown" ? <span className="ml-1.5 text-sm font-bold tracking-normal text-fg-muted">{stat.unit}</span> : null}</span>
              {stat.trend ? <Spark {...stat.trend} /> : stat.seats ? <SeatBar {...stat.seats} /> : null}
            </span>
            <span className={cx("block pt-[0.1875rem] text-[0.8125rem] leading-[1.375rem]", INK[stat.tone ?? "muted"])}>{stat.note}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function SeatBar({ used, limit }: { used: number; limit: number }) {
  return (
    <span aria-hidden="true" className="flex w-[4.1875rem] shrink-0 gap-[0.3125rem]">
      {Array.from({ length: Math.min(12, Math.max(limit, used)) }, (_, i) => <span key={i} className={cx("h-[0.5625rem] flex-1", i >= limit ? "bg-danger-fg" : i >= used && "bg-line-strong/50")} style={i < used && i < limit ? { backgroundColor: SERIES.green } : undefined} />)}
    </span>
  );
}

export function Spark({ values, color, label }: { values: number[]; color: Series; label: string }) {
  if (values.length < 2) return null;
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  const at = (v: number, i: number) => [3 + (74 * i) / (values.length - 1), 33 - (28 * (v - low)) / span] as const;
  const [x, y] = at(values.at(-1)!, values.length - 1);
  return (
    <svg viewBox="0 0 82 38" role="img" aria-label={label} className="h-[2.375rem] w-[5.125rem] shrink-0">
      <polyline points={values.map((v, i) => at(v, i).map((n) => n.toFixed(1)).join()).join(" ")} fill="none" stroke={SERIES[color]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x} cy={y} r={3} fill={SERIES[color]} />
    </svg>
  );
}

export function Card({ title, action, children, className }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cx("min-w-0 rounded-lg border border-line bg-surface px-4 pb-5 pt-[0.8125rem] sm:px-[1.375rem]", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h2 className="text-[1.3125rem] font-bold leading-8 tracking-[-0.01em]">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function SectionHead({ title, action, id }: { title: ReactNode; action?: ReactNode; id?: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 border-b-2 border-fg/60 pb-2">
      <h2 id={id} className="scroll-mt-4 text-[1.3125rem] font-bold leading-8 tracking-[-0.01em]">{title}</h2>
      {action}
    </div>
  );
}

const TAG: Record<StatusTone, string> = {
  neutral: "bg-status-neutral-surface text-status-neutral-fg", info: "bg-info-surface text-info-fg", success: "bg-success-surface text-success-fg",
  warning: "bg-warning-surface text-warning-fg", danger: "bg-danger-surface text-danger-fg",
};
export function Tag({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return <span className={cx("inline-flex h-fit w-fit shrink-0 items-center whitespace-nowrap rounded px-[0.6875rem] text-xs font-bold leading-[1.5625rem]", TAG[tone])}>{children}</span>;
}

export function Swatch({ color }: { color: Series }) {
  return <span aria-hidden="true" className="inline-block size-2.5 shrink-0" style={{ backgroundColor: SERIES[color] }} />;
}

export function ShareBar({ parts, label }: { parts: { key: string; value: number; color: Series }[]; label: string }) {
  const all = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0);
  return (
    <div role="img" aria-label={label} className="flex h-[0.8125rem] w-full bg-surface-sunken">
      {all > 0 ? parts.map((part) => <span key={part.key} style={{ width: `${(Math.max(0, part.value) / all) * 100}%`, backgroundColor: SERIES[part.color] }} />) : null}
    </div>
  );
}

export const TABLE = "w-full border-collapse text-[0.9375rem]";
export const TH = "admin-mono whitespace-nowrap border-b border-line py-2.5 pr-3 text-left align-bottom max-sm:whitespace-normal sm:pr-4 text-xs font-normal uppercase leading-[1.125rem] text-fg-muted last:pr-0.5";
export const TD = "border-b border-line py-2.5 pr-3 leading-6 sm:pr-4 last:pr-0.5";
export const NUM = "admin-mono text-right text-sm sm:text-base";

export function PhoneFacts({ facts }: { facts: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 text-sm font-normal leading-6 sm:hidden">
      {facts.map(([name, value]) => <div key={name} className="contents"><dt className="text-fg-muted">{name}</dt><dd className="admin-mono m-0 text-right">{value}</dd></div>)}
    </dl>
  );
}

export function Pager({ page, pages, href, label }: { page: number; pages: number; href: (page: number) => string; label: string }) {
  if (pages < 2) return null;
  const step = (to: number, text: string) => (to < 1 || to > pages ? <span className="min-w-24" /> : <Link href={href(to)} className={actionClass("light", "px-5")}>{text}</Link>);
  return <nav aria-label={label} className="flex items-center justify-between gap-4 pt-4">{step(page - 1, "Previous")}<span className="text-sm text-fg-muted">Page {page} of {pages}</span>{step(page + 1, "Next")}</nav>;
}

export const TAB = "relative -mb-px inline-flex min-h-[44px] items-center gap-2 border-b-[3px] text-[0.9375rem] hover:text-fg";
export type TabItem = { key: string; label: string; count: number | null; href: string; here: boolean };
export function Tabs({ tabs, label, more }: { tabs: TabItem[]; label: string; more?: ReactNode }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-x-9 gap-y-1 xl:gap-x-[3.0625rem]">
      {tabs.map((tab) => (
        <Link key={tab.key} href={tab.href} aria-current={tab.here ? "true" : undefined} className={cx(TAB, FOCUS_RING, tab.here ? "border-fg pr-3 font-bold" : "border-transparent text-fg-muted")}>
          {tab.label}{tab.count === null ? null : <span>{tab.count}</span>}
        </Link>
      ))}
      {more}
    </nav>
  );
}

export const FIELD = cx("rounded-md border border-line bg-surface px-[0.9375rem] text-[0.9375rem] placeholder:text-fg-muted hover:border-line-strong", FOCUS_RING);
export function SearchBox({ action, name = "q", value, placeholder, kept = {}, className, children }: { action: string; name?: string; value: string; placeholder: string; kept?: Record<string, string>; className?: string; children?: ReactNode }) {
  return (
    <form action={action} role="search" className={className}>
      {Object.entries(kept).map(([key, text]) => <input key={key} type="hidden" name={key} value={text} />)}
      <div className="flex gap-2">
        <input type="search" name={name} defaultValue={value} maxLength={100} placeholder={placeholder} aria-label={placeholder} className={cx(FIELD, "h-12 min-w-0 flex-1 border-line-strong")} />
        <button type="submit" className={actionClass("dark", "h-12 px-5")}>Search</button>
      </div>
      {children}
    </form>
  );
}

export function Choice({ name, label, value, any, options }: { name: string; label: string; value: string | null; any?: string; options: [string, string][] }) {
  return (
    <label className="min-w-0 text-sm font-bold">{label}
      <select name={name} defaultValue={value ?? ""} className={cx(FIELD, "mt-1 block h-11 w-full px-3 font-normal")}>
        {any ? <option value="">{any}</option> : null}
        {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
    </label>
  );
}

export function Notice({ tone = "warning", title, children }: { tone?: "warning" | "danger" | "info"; title: string; children?: ReactNode }) {
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cx("mt-5 rounded-lg px-4 py-3 text-sm", TAG[tone])}>
      <p className="font-bold">{title}</p>
      {children ? <div className="mt-1 text-fg">{children}</div> : null}
    </div>
  );
}

export function Meaning({ terms, children }: { terms: [string, string][]; children?: ReactNode }) {
  return (
    <details className="group mt-8 border-t border-line pt-2 text-sm text-fg-muted">
      <summary className={cx("flex min-h-[44px] w-fit cursor-pointer list-none items-center gap-2 rounded-sm font-bold text-fg [&::-webkit-details-marker]:hidden", FOCUS_RING)}>
        How these figures are counted <span aria-hidden="true" className="group-open:rotate-180">↓</span>
      </summary>
      <dl className="grid gap-x-8 gap-y-3 pb-2 md:grid-cols-2">
        {terms.map(([term, text]) => <div key={term}><dt className="font-bold text-fg">{term}</dt><dd className="m-0 max-w-[60ch] leading-relaxed">{text}</dd></div>)}
      </dl>
      {children}
    </details>
  );
}
