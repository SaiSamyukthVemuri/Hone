import Link from "next/link";
import { AdminHeader, actionClass, Choice, FIELD, Notice, Pager, SectionHead, TABLE, Tag, TD, TH } from "@/components/admin/kit";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { actionLabel, AREAS, AUDIT_PAGE, auditHref, detailRows, isFiltered, OUTCOMES, whoText, type AuditQuery, type Outcome } from "@/lib/admin/audit-list";
import { countText } from "@/lib/admin/business/format";
import type { AdminActionEventRow, AuditPage } from "@/lib/audit/admin-actions";

export function AuditView({ query, found, sample }: { query: AuditQuery; found: AuditPage | null; sample: boolean }) {
  const filtered = isFiltered(query);
  const total = found?.total ?? 0;
  return (
    <>
      <AdminHeader title="Audit history" facts={["Changes made in Admin, and the owners' answers to them", "Entries cannot be changed or removed here"]} />
      {sample ? <Notice tone="info" title="These are the test site's own records.">The sample data does not cover this page.</Notice> : null}
      <Search query={query} filtered={filtered} />
      {found === null ? <Notice tone="danger" title="The audit history could not be read.">Nothing is known about earlier changes right now. Reload the page to try again.</Notice> : (
        <section aria-label="Changes" className="mt-6">
          <SectionHead title={filtered ? countText(total, "change") + " found" : countText(total, "change")} />
          {found.rows.length === 0 ? (filtered
            ? <EmptyState title="No change matches" description="Change the search or a filter." action={<Link href="/admin/audit" className={actionClass("light")}>Show all changes</Link>} />
            : <EmptyState title="No changes yet" description="The first change made in Admin shows here." />) : (
            <div className="overflow-x-auto">
              <table className={cx(TABLE, "min-w-[54rem]")}>
                <thead><tr>{["When", "What", "Studio", "Who", "Result"].map((name) => <th key={name} scope="col" className={TH}>{name}</th>)}</tr></thead>
                <tbody>{found.rows.map((row) => <Row key={row.id} row={row} studio={row.studioId ? found.names?.get(row.studioId) ?? null : null} />)}</tbody>
              </table>
            </div>
          )}
          <Pager page={found.page} pages={Math.ceil(total / AUDIT_PAGE)} href={(page) => auditHref({ ...query, page })} label="Pages" />
        </section>
      )}
    </>
  );
}

function Search({ query, filtered }: { query: AuditQuery; filtered: boolean }) {
  const day = (name: "from" | "to", label: string) => <label className="min-w-0 text-sm font-bold">{label}<input type="date" name={name} defaultValue={query[name]} className={cx(FIELD, "mt-1 block h-11 w-full px-3 font-normal")} /></label>;
  return (
    <form action="/admin/audit" role="search" className="mt-6 grid grid-cols-2 items-end gap-3 lg:grid-cols-[minmax(0,2fr)_repeat(4,minmax(0,1fr))_auto]">
      {query.studio ? <input type="hidden" name="studio" value={query.studio} /> : null}
      <label className="col-span-2 text-sm font-bold lg:col-span-1">Search
        <input type="search" name="q" defaultValue={query.q} maxLength={100} placeholder="Administrator, studio or action" className={cx(FIELD, "mt-1 block h-11 w-full font-normal")} />
      </label>
      <Choice name="area" label="About" value={query.area} any="Everything" options={Object.entries(AREAS)} />
      <Choice name="outcome" label="Result" value={query.outcome} any="Any" options={Object.entries(OUTCOMES).map(([key, { label }]) => [key, label])} />
      {day("from", "From")}{day("to", "To")}
      <div className="col-span-2 flex items-center gap-2 lg:col-span-1">
        <button type="submit" className={actionClass("light", "px-5")}>Search</button>
        {filtered ? <Link href="/admin/audit" className={cx("inline-flex min-h-[44px] items-center rounded-sm px-2 text-sm font-bold text-fg-muted hover:text-fg", FOCUS_RING)}>Clear</Link> : null}
      </div>
    </form>
  );
}

function Row({ row, studio }: { row: AdminActionEventRow; studio: string | null }) {
  const outcome = Object.hasOwn(OUTCOMES, row.outcome) ? OUTCOMES[row.outcome as Outcome] : { label: row.outcome, tone: "neutral" as const };
  const details: [string, string][] = [...detailRows(row.metadata), ["Record", [row.targetType, row.targetId].filter(Boolean).join(" ")], ["Action name", row.action], ["Entry", row.id]];
  return (
    <tr className="align-top">
      <td className={cx(TD, "whitespace-nowrap text-sm text-fg-muted")}><FormattedDateTime iso={row.createdAt} /></td>
      <th scope="row" className={cx(TD, "text-left font-normal")}>
        <span className="font-bold">{actionLabel(row.action)}</span>
        <details className="text-sm">
          <summary className={cx("flex min-h-[44px] w-fit cursor-pointer items-center rounded-sm text-fg-muted hover:text-fg sm:min-h-7", FOCUS_RING)}>Details</summary>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 pb-2 pt-1">
            {details.map(([name, value], i) => <div key={name + i} className="contents"><dt className="text-fg-muted">{name}</dt><dd className="m-0 wrap-anywhere">{value}</dd></div>)}
          </dl>
        </details>
      </th>
      <td className={cx(TD, "text-sm")}>{row.studioId ? <Link href={`/admin/studios/${row.studioId}`} className={cx("rounded-sm hover:underline", FOCUS_RING, studio ? "font-bold" : "admin-mono text-fg-muted")}>{studio ?? row.studioId.slice(0, 8)}</Link> : <span className="text-fg-muted">None</span>}</td>
      <td className={cx(TD, "break-words text-sm")}>{whoText(row)}</td>
      <td className={TD}><Tag tone={outcome.tone}>{outcome.label}</Tag></td>
    </tr>
  );
}
