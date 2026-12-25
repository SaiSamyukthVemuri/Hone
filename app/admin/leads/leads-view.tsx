import Link from "next/link";
import { AdminHeader, actionClass, Choice, FIELD, Notice, Pager, SectionHead, StatStrip, TABLE, Tabs, Tag, TD, TH } from "@/components/admin/kit";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { PendingButton } from "@/components/pending-button";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { countText } from "@/lib/admin/business/format";
import { LATE_DAYS, LEAD_VIEWS, leadHref, OUTCOMES, type findLeads, type Lead, type LeadList, type LeadQuery, type LeadView } from "@/lib/admin/leads";
import type { LeadAlertConfigurationStatus } from "@/lib/platform-leads/alert-delivery";
import { markDemoContactedAction } from "../actions";
import { LeadAlertCell, LeadAlertsCard, type LeadAlertRetryNotice, type LeadAlertsView } from "../lead-alerts";

export type LeadsProps = {
  query: LeadQuery; leads: LeadList; found: ReturnType<typeof findLeads>; studiosRead: boolean; alerts: LeadAlertsView;
  config: LeadAlertConfigurationStatus; retryNotice: LeadAlertRetryNotice | null; sample: boolean;
};
const NONE: Record<LeadView, string> = { open: "None to answer.", answered: "No answered requests yet.", waitlist: "Nobody has signed up yet." };

export function LeadsView({ query, leads, found, studiosRead, alerts, config, retryNotice, sample }: LeadsProps) {
  const { lists } = leads;
  const filtered = Boolean(query.q || query.became);
  const requests = lists.open.length + lists.answered.length;
  const trouble = config.state === "blocked" || alerts.loadError || alerts.counts.failed > 0 || retryNotice !== null;
  const card = <div className="mt-6"><LeadAlertsCard config={config} view={alerts} retryNotice={retryNotice} /></div>;
  return (
    <>
      <AdminHeader title="Leads" facts={[countText(requests, "demo request"), countText(lists.waitlist.length, "waitlist signup")]} />
      {sample ? <Notice tone="info" title="These are the test site's own leads.">The sample data does not cover this page.</Notice> : null}
      {studiosRead ? null : <Notice title="Which leads became studios could not be read.">Reload the page to try again.</Notice>}
      <StatStrip stats={[
        { label: "To answer", value: String(lists.open.length), note: leads.late > 0 ? `${leads.late} waiting ${LATE_DAYS} days or longer` : lists.open.length > 0 ? "All from the last two days" : "Nobody is waiting", tone: leads.late > 0 ? "warn" : "muted", href: leadHref({}) },
        { label: "New leads", value: String(leads.recent), note: "Last 30 days, with the waitlist" },
        { label: "Became studios", value: studiosRead ? String(leads.became) : "Unknown", note: "The same email address owns a studio" },
        { label: "Emails about new leads", value: alerts.loadError ? "Unknown" : config.state === "blocked" ? "Off" : alerts.counts.failed > 0 ? alerts.counts.failed + " failed" : "On", note: "Sent to Hone, never to the lead", tone: trouble && !retryNotice ? "bad" : "muted", href: "#lead-alerts" },
      ]} />
      {trouble ? card : null}
      <section id="demo-requests" aria-label="Leads" className="mt-6 scroll-mt-4">
        <Tabs label="Leads" tabs={(Object.keys(LEAD_VIEWS) as LeadView[]).map((key) => ({ key, label: LEAD_VIEWS[key], count: lists[key].length, href: leadHref({ view: key }), here: key === query.view }))} />
        <form action="/admin/leads" role="search" className="mt-4 grid grid-cols-2 items-end gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
          {query.view === "open" ? null : <input type="hidden" name="view" value={query.view} />}
          <label className="col-span-2 text-sm font-bold sm:col-span-1">Search
            <input type="search" name="q" defaultValue={query.q} maxLength={100} placeholder="Name, email, practice or place" className={cx(FIELD, "mt-1 block h-11 w-full font-normal")} />
          </label>
          {studiosRead ? <Choice name="became" label="Result" value={query.became} any="Any" options={Object.entries(OUTCOMES)} /> : <span />}
          <div className="flex items-center gap-2">
            <button type="submit" className={actionClass("light", "px-5")}>Search</button>
            {filtered ? <Link href={leadHref({ view: query.view })} className={cx("inline-flex min-h-[44px] items-center rounded-sm px-2 text-sm font-bold text-fg-muted hover:text-fg", FOCUS_RING)}>Clear</Link> : null}
          </div>
        </form>
        <div className="mt-6"><SectionHead title={filtered ? `${found.total} of ${lists[query.view].length}` : query.view === "waitlist" ? countText(found.total, "signup") : countText(found.total, "request")} /></div>
        {found.shown.length === 0 ? <EmptyState title={filtered ? "No lead matches" : NONE[query.view]} description={filtered ? "Change the search or the filter." : "New ones from the website show here."} /> : (
          <div className="overflow-x-auto">
            <table className={cx(TABLE, "min-w-[50rem]")}>
              <thead><tr>{[query.view === "waitlist" ? "Email" : "Person", "Practice", "Received", "Result", "Email to Hone"].map((name) => <th key={name} scope="col" className={TH}>{name}</th>)}</tr></thead>
              <tbody>{found.shown.map((lead) => <Row key={lead.id} lead={lead} view={query.view} alerts={alerts} studiosRead={studiosRead} />)}</tbody>
            </table>
          </div>
        )}
        <Pager page={found.page} pages={found.pages} href={(page) => leadHref({ ...query, page })} label="Pages" />
      </section>
      {trouble ? null : card}
    </>
  );
}

function Row({ lead, view, alerts, studiosRead }: { lead: Lead; view: LeadView; alerts: LeadAlertsView; studiosRead: boolean }) {
  return (
    <tr className="align-top">
      <th scope="row" className={cx(TD, "text-left font-normal")}>
        <span className="block break-words font-bold">{lead.name ?? lead.email}</span>
        {lead.name ? <a href={`mailto:${lead.email}`} className={cx("rounded-sm text-sm text-fg-muted hover:text-fg hover:underline", FOCUS_RING)}>{lead.email}</a> : null}
        {view === "open" ? <form action={markDemoContactedAction} className="whitespace-nowrap pt-1.5"><input type="hidden" name="id" value={lead.id} /><PendingButton busyLabel="Saving…">Mark contacted</PendingButton></form> : null}
      </th>
      <td className={cx(TD, "wrap-anywhere")}>{lead.practice || (lead.about ? null : <span className="text-fg-muted">Not given</span>)}{lead.about ? <span className="block text-sm text-fg-muted">{lead.about}</span> : null}</td>
      <td className={cx(TD, "text-sm")}><FormattedDateTime iso={lead.at} format="date" />{view === "open" ? <span className="block pt-1">{lead.days >= LATE_DAYS ? <Tag tone="warning">Waiting {lead.days} days</Tag> : <Tag tone="info">New</Tag>}</span> : null}</td>
      <td className={cx(TD, "text-sm")}>{!studiosRead ? <span className="text-fg-muted">Not known</span> : lead.studio ? <>Owns <Link href={`/admin/studios/${lead.studio.id}`} className={cx("rounded-sm font-bold hover:underline", FOCUS_RING)}>{lead.studio.name}</Link></> : <span className="text-fg-muted">No studio yet</span>}</td>
      <td className={TD}><LeadAlertCell alert={(view === "waitlist" ? alerts.byWaitlist : alerts.byDemoRequest).get(lead.id)} loadError={alerts.loadError} /></td>
    </tr>
  );
}
