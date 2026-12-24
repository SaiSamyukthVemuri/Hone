import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { COVER_LINK, INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { PageHeader } from "@/components/ui/page-header";
import { StatusPill } from "@/components/ui/status-pill";
import type { Attention } from "@/lib/admin/attention";
import { loadOverview } from "@/lib/admin/attention-reads";
import { directoryHref, planGroup, type DirectoryQuery } from "@/lib/admin/studio-directory";
import type { StudioRecord } from "@/lib/admin/studios";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { LIST, Unread } from "./studio-parts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Overview · Admin", robots: { index: false, follow: false } };

const FIRST_SHOWN = 12;
const URGENCY = { danger: { label: "Urgent", tone: "danger" }, warning: { label: "Soon", tone: "warning" }, info: null } as const;

export default async function AdminIndexPage() {
  await requirePlatformAdmin();
  const { studios, attention, unread } = await loadOverview();
  const rest = attention.slice(FIRST_SHOWN);
  return (
    <div className="flex flex-col gap-8">
      <PageHeader title="Overview" description="What needs you today, and every studio in numbers." />
      <Unread what={unread} />
      <section>
        <h2 className="mb-3 flex items-baseline gap-2 text-lg font-semibold tracking-tight">
          Needs attention{attention.length > 0 ? <span className="text-sm font-normal tabular-nums text-fg-muted">{attention.length}</span> : null}
        </h2>
        {attention.length === 0 ? <p className="text-sm text-fg-muted">{unread.length > 0 ? "Nothing in what could be read." : "Nothing right now."}</p> : <Items list={attention.slice(0, FIRST_SHOWN)} />}
        {rest.length > 0 ? (
          <details className="mt-3">
            <summary className="flex min-h-[44px] cursor-pointer items-center text-sm font-medium">{rest.length} more</summary>
            <Items list={rest} />
          </details>
        ) : null}
      </section>
      <section>
        <h2 className="mb-3 text-lg font-semibold tracking-tight">Studios</h2>
        <Numbers studios={studios} />
      </section>
    </div>
  );
}

function Items({ list }: { list: Attention[] }) {
  return (
    <ul className={LIST}>
      {list.map((item) => {
        const urgency = URGENCY[item.tone];
        return (
          <li key={item.key} className={cx("relative flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm", INTERACTIVE_ROW)}>
            <Link href={item.href} className={cx("min-w-0 flex-1 truncate font-medium", COVER_LINK)}>{item.title}</Link>
            <span className={cx("order-last flex basis-full flex-wrap gap-x-4 text-fg-muted sm:order-none sm:basis-auto", item.facts.length === 0 && "hidden")}>
              {item.facts.map((fact) => <span key={fact.text}>{fact.text}{fact.at ? <> <FormattedDateTime iso={fact.at} format="date" /></> : null}</span>)}
            </span>
            {urgency ? <StatusPill tone={urgency.tone}>{urgency.label}</StatusPill> : null}
          </li>
        );
      })}
    </ul>
  );
}

function Numbers({ studios }: { studios: StudioRecord[] }) {
  const lost = { status: studios.filter((s) => s.lifecycle.key === "unknown").length, plan: studios.filter((s) => s.kind.key === "unreadable").length };
  const cards: { label: string; value: number; unknown: number; query: Partial<DirectoryQuery> }[] = [
    { label: "All", value: studios.length, unknown: 0, query: {} },
    { label: "Active", value: studios.filter((s) => s.lifecycle.key === "active").length, unknown: lost.status, query: { status: "active" } },
    { label: "Invited", value: studios.filter((s) => s.lifecycle.key === "invited").length, unknown: lost.status, query: { status: "invited" } },
    { label: "Paying", value: studios.filter((s) => planGroup(s.kind.key) === "paid").length, unknown: lost.plan, query: { plan: "paid" } },
    { label: "Free access", value: studios.filter((s) => planGroup(s.kind.key) === "free").length, unknown: lost.plan, query: { plan: "free" } },
  ];
  return (
    <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3 lg:grid-cols-5">
      {cards.map(({ label, value, unknown, query }) => (
        <li key={label} className={cx("relative bg-surface px-4 py-3 first:col-span-2 sm:first:col-span-1", INTERACTIVE_ROW)}>
          <Link href={directoryHref(query)} className={cx("block text-sm text-fg-muted", COVER_LINK)}>{label}</Link>
          <span className="text-2xl font-semibold tabular-nums">{unknown > 0 && unknown === studios.length ? "Unknown" : value}</span>
          {unknown > 0 && unknown < studios.length ? <span className="ml-2 text-xs text-fg-muted">{unknown} unknown</span> : null}
        </li>
      ))}
    </ul>
  );
}
