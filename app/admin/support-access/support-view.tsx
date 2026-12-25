import Link from "next/link";
import { AdminHeader, actionClass, Notice, Pager, StatStrip, TABLE, Tabs, Tag, TD, TH } from "@/components/admin/kit";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { SUPPORT_GROUPS, SUPPORT_ROWS, supportHref, type SupportGroup, type SupportOverview, type SupportQuery, type SupportRow } from "@/lib/admin/support-list";
import { partList, SUPPORT_LENGTHS, SUPPORT_PARTS, SUPPORT_STATES } from "@/lib/support-access/support";

const GROUPS = Object.keys(SUPPORT_GROUPS) as SupportGroup[];
const NONE: Record<SupportGroup, [string, string]> = {
  open: ["Hone can look at no studio right now", "To look at one, open the studio and ask its owner."],
  waiting: ["No owner has to answer", "A request waits here for seven days."],
  ended: ["No access has run out yet", "Access that an owner allowed shows here after its time is over."],
  stopped: ["Nobody has stopped an access", "It shows here when an owner or Hone ends an access early."],
  not_allowed: ["No request was refused", "Refused, unanswered and withdrawn requests show here."],
};

export function SupportView({ query: { group, page }, found, sample }: { query: SupportQuery; found: SupportOverview | null; sample: boolean }) {
  const total = found?.counts[group] ?? 0;
  const value = (key: SupportGroup) => (found ? String(found.counts[key]) : "Unknown");
  return (
    <>
      <AdminHeader title="Support access" facts={["Hone looks at a studio only after its owner says yes", "Hone can look, never change, and sees no client records"]}
        actions={<Link href="/admin/studios" className={actionClass("light")}>Choose a studio</Link>} />
      {sample ? <Notice tone="info" title="These are the test site's own records.">The sample data does not cover this page.</Notice> : null}
      <StatStrip stats={[
        { label: "Open now", value: value("open"), note: "Ends by itself", tone: found && found.counts.open > 0 ? "warn" : "muted", href: supportHref({ group: "open" }) },
        { label: "Waiting for the owner", value: value("waiting"), note: "Nothing can be seen yet", href: supportHref({ group: "waiting" }) },
        { label: "Ended", value: value("ended"), note: "Allowed by the owner, time over", href: supportHref({ group: "ended" }) },
        { label: "Stopped early", value: value("stopped"), note: "By the owner or by Hone", href: supportHref({ group: "stopped" }) },
      ]} />
      {found === null ? <Notice tone="danger" title="Support access could not be read.">An access may still be open. Reload the page to try again.</Notice> : (
        <section aria-label="Support access" className="mt-6">
          <Tabs label="Support access" tabs={GROUPS.map((key) => ({ key, label: SUPPORT_GROUPS[key], count: found.counts[key], href: supportHref({ group: key }), here: key === group }))} />
          {found.rows.length === 0 ? <EmptyState title={page > 1 && total > 0 ? "Nothing on this page" : NONE[group][0]} description={page > 1 && total > 0 ? "Go back to the first page." : NONE[group][1]} action={page > 1 && total > 0 ? <Link href={supportHref({ group })} className={actionClass("light")}>First page</Link> : undefined} /> : (
            <div className="mt-2 overflow-x-auto">
              <table className={cx(TABLE, "min-w-[54rem]")}>
                <thead><tr>{["Studio", "State", "Asked", "Can see", "Answer"].map((name) => <th key={name} scope="col" className={TH}>{name}</th>)}</tr></thead>
                <tbody>{found.rows.map((row) => <Row key={row.id} row={row} />)}</tbody>
              </table>
            </div>
          )}
          <Pager page={page} pages={Math.ceil(total / SUPPORT_ROWS)} href={(to) => supportHref({ group, page: to })} label="Pages" />
        </section>
      )}
    </>
  );
}

const At = ({ iso }: { iso: string }) => <FormattedDateTime iso={iso} />;
function Row({ row }: { row: SupportRow }) {
  const { label, tone } = SUPPORT_STATES[row.state];
  return (
    <tr className="align-top">
      <th scope="row" className={cx(TD, "text-left font-normal")}><Link href={`/admin/studios/${row.studioId}/support`} className={cx("rounded-sm font-bold hover:underline", FOCUS_RING)}>{row.studio}</Link></th>
      <td className={TD}><Tag tone={tone}>{label}</Tag></td>
      <td className={cx(TD, "max-w-xs")}><span className="block break-words">{row.reason}</span><span className="block break-words text-sm text-fg-muted">{row.operator}, <At iso={row.askedAt} /></span></td>
      <td className={cx(TD, "text-sm")}>{partList(row.parts)}<span className="block text-fg-muted">For {SUPPORT_LENGTHS[row.minutes]}</span></td>
      <td className={cx(TD, "text-sm")}>
        {row.answeredAt ? <span className="block break-words">{row.state === "refused" ? "Refused" : "Allowed"} by {row.answeredBy}, <At iso={row.answeredAt} /></span> : row.state === "waiting" ? <span className="block">Until <At iso={row.answerBy} /></span> : <span className="block text-fg-muted">No answer</span>}
        {row.stoppedAt ? <span className="block break-words text-fg-muted">Stopped by {row.stoppedBy} for {row.stoppedSide === "studio" ? "the studio" : "Hone"}, <At iso={row.stoppedAt} /></span> : row.endsAt ? <span className="block text-fg-muted">{row.state === "open" ? "Ends" : "Ended"} <At iso={row.endsAt} /></span> : null}
        {row.views.length > 0 ? (
          <details><summary className={cx("flex min-h-[44px] w-fit cursor-pointer items-center rounded-sm font-bold sm:min-h-7", FOCUS_RING)}>Opened {row.views.length === 1 ? "once" : `${row.views.length} times`}</summary>
            <ul>{row.views.map((view, i) => <li key={i}>{SUPPORT_PARTS[view.part].label}, <span className="text-fg-muted"><At iso={view.at} /></span></li>)}</ul></details>
        ) : row.endsAt ? <span className="block text-fg-muted">Nothing was opened</span> : null}
      </td>
    </tr>
  );
}
