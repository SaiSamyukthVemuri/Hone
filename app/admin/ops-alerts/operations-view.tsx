import type { ReactNode } from "react";
import Link from "next/link";
import { AdminHeader, ArrowLink, actionClass, Meaning, Notice, Pager, SectionHead, SERIES, StatStrip, TABLE, Tabs, Tag, TD, TH, type Stat } from "@/components/admin/kit";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { countText } from "@/lib/admin/business/format";
import { dayOf, fullDay } from "@/lib/admin/business/period";
import type { ClosedAlert, Issues, PastAction, ReceiptState, Technical } from "@/lib/admin/issue-reads";
import { agoText, causeTitle, issueHref, momentText, NO_STUDIO, OPERATIONS, QUIET, recordsOf, type Bars, type Issue } from "@/lib/admin/issues";
import { ReopenForm, ResolveForm, SendAgain } from "./issue-forms";

export type OperationsQuery = { show: "open" | "resolved"; issue: string; studio: string; records: boolean; page: number; done: string };
export type Past = { rows: PastAction[]; total: number; single: number; pages: number; closed: ClosedAlert[] | null } | null;
export type OperationsProps = { data: Issues; query: OperationsQuery; technical: Technical[] | null; receipts: ReadonlyMap<string, ReceiptState> | null; past: Past; checks: ReactNode; readLimit: number };

export const RECORDS_PAGE = 25;
const TONE = { danger: ["danger", "Urgent"], warning: ["warning", "Soon"], info: ["neutral", "To know"] } as const;
const DONE: Record<string, [string, string]> = {
  resolved: ["The group is closed.", "A new alert of the same kind opens it again."],
  reopened: ["The group is open again.", ""],
  sent: ["The receipt was sent again.", "The payment was not touched."],
  "sent-open": ["The receipt was sent again.", "Its alert could not be closed. Close the group yourself."],
  sample: ["Sample data: no email was sent.", "With real data Hone sends the receipt once more and does not touch the payment."],
};

function HourBars({ bars, attempts }: { bars: Bars; attempts: string }) {
  const most = Math.max(...bars.values.map((v) => v.value), 1);
  const name = attempts.charAt(0).toUpperCase() + attempts.slice(1) + "s by " + bars.unit;
  return (
    <figure className="m-0 pt-2">
      <figcaption className="text-[0.8125rem] leading-6 text-fg-muted">{name}</figcaption>
      <ol className="flex list-none items-end gap-2 p-0 sm:gap-[0.9375rem]">
        {bars.values.map((bar) => (
          <li key={bar.label} className="min-w-0 max-w-[3.0625rem] flex-1 text-center text-xs leading-[1.125rem] text-fg-muted" title={`${bar.label}: ${bar.value}`}>
            <span className="sr-only">{bar.label}: </span>{bar.value}
            <span aria-hidden="true" className="block" style={bar.value ? { height: Math.round((36 * bar.value) / most), backgroundColor: SERIES.orange } : { height: 2, backgroundColor: "var(--color-line)" }} />
          </li>
        ))}
      </ol>
    </figure>
  );
}

function IssueCard({ issue, here, now }: { issue: Issue; here: boolean; now: string }) {
  const [tone, word] = TONE[issue.tone];
  const at = issue.latest ?? null;
  return (
    <li className={cx("relative rounded-xl border px-[1.375rem] py-[0.875rem]", here ? "border-success-fg bg-success-surface/25" : "border-line bg-surface hover:border-line-strong", issue.bars && "pb-4 pt-[1.3125rem]")}>
      <div className="flex items-center justify-between gap-3"><Tag tone={tone}>{word}</Tag>{at ? <span className="text-[0.8125rem] text-fg-muted">{agoText(at, now)}</span> : null}</div>
      <h2 className={cx("text-base font-bold leading-6", issue.bars ? "pt-[1.3125rem]" : "pt-2")}>
        <Link href={issueHref(issue.key)} scroll={false} aria-current={here ? "true" : undefined} className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-focus-ring">{issue.title}</Link>
      </h2>
      <p className="text-sm leading-6 text-fg-muted">{issue.summary}</p>
      {issue.bars ? <HourBars bars={issue.bars} attempts={issue.attempts} /> : null}
    </li>
  );
}

function TechnicalDetails({ issue, technical, sample }: { issue: Issue; technical: Technical[] | null; sample: boolean }) {
  return (
    <details className="group min-w-0 flex-1 text-sm">
      <summary className={cx("flex min-h-[44px] w-fit cursor-pointer list-none items-center gap-3 rounded-sm text-fg-muted hover:text-fg [&::-webkit-details-marker]:hidden", FOCUS_RING)}>Technical details <span aria-hidden="true" className="group-open:rotate-180">↓</span></summary>
      <dl className="grid gap-x-6 gap-y-1 pb-3 sm:grid-cols-[auto_1fr]">
        {([["First", issue.first && momentText(issue.first)], ["Latest", issue.latest && momentText(issue.latest)], ["Group", issue.key], ["Alerts", issue.alerts.length > 0 ? String(issue.alerts.length) : "None. Hone reads this from its own records."]] as const)
          .filter(([, text]) => text).map(([term, text]) => <div key={term} className="contents"><dt className="text-fg-muted">{term}</dt><dd className="m-0">{text}</dd></div>)}
      </dl>
      {issue.alerts.length === 0 ? null : sample ? <p className="text-fg-muted">Sample alerts have no technical text.</p> : technical === null ? <p className="text-danger-fg">The technical text could not be read.</p> : (
        <ol className="grid list-none gap-3 p-0">
          {technical.map((row) => (
            <li key={row.id} className="min-w-0 border-t border-line pt-2 wrap-anywhere">
              <p className="admin-mono text-xs">{row.event} · {momentText(row.at)}</p>
              <p className="pt-1">{row.message}</p>
              <pre className="mt-1 overflow-x-auto rounded bg-surface-sunken p-2 text-xs">{JSON.stringify({ route: row.route, ...row.details }, null, 2)}</pre>
            </li>
          ))}
          {issue.alerts.length > technical.length ? <li className="text-fg-muted">The newest {technical.length} of {issue.alerts.length} are shown.</li> : null}
        </ol>
      )}
    </details>
  );
}

const STATE: Record<Exclude<ReceiptState, "failed">, string> = { unknown: "It may have arrived. Ask the client first.", sent: "Sent since", none: "The studio can send it from the visit." };

function Records({ issue, props }: { issue: Issue; props: OperationsProps }) {
  const { query, data } = props;
  const all = recordsOf(issue.alerts).filter((r) => !query.studio || (r.studioId ?? NO_STUDIO) === query.studio);
  const pages = Math.max(1, Math.ceil(all.length / RECORDS_PAGE)), page = Math.min(query.page, pages);
  const receipts = issue.key === "receipts";
  const name = (id: string | null) => (id ? data.names.get(id) ?? "A studio that was removed" : "Not tied to one studio");
  const kept: Record<string, string> = query.studio ? { studio: query.studio } : { records: "all" };
  return (
    <>
      <div className="overflow-x-auto pt-2">
        <table className={TABLE}>
          <thead><tr><th className={TH}>Studio</th>{receipts ? null : <th className={TH}>What happened</th>}<th className={TH}>Latest</th><th className={cx(TH, "text-center!")}>{receipts ? "Attempts" : "Times"}</th><th className={cx(TH, "text-right")}>Next step</th></tr></thead>
          <tbody>
            {all.slice((page - 1) * RECORDS_PAGE, page * RECORDS_PAGE).map((record) => {
              const state = data.sample ? "failed" : record.attempt ? props.receipts?.get(record.attempt) ?? "none" : "none";
              return (
                <tr key={record.record}>
                  <td className={cx(TD, "font-bold")}>{name(record.studioId)}</td>
                  {receipts ? null : <td className={cx(TD, "text-sm")}>{record.events.join(", ")}</td>}
                  <td className={cx(TD, "whitespace-nowrap text-sm")}>{momentText(record.times.at(-1)!)}</td>
                  <td className={cx(TD, "text-center!")}>{record.times.length}</td>
                  <td className={cx(TD, "text-right text-sm")}>
                    {!receipts ? record.studioId && data.names.has(record.studioId) ? <ArrowLink href={"/admin/studios/" + record.studioId}>Open studio</ArrowLink> : null
                      : props.receipts === null && !data.sample ? "Its state could not be read" : state === "failed" ? <SendAgain record={record.record} studio={name(record.studioId)} /> : STATE[state]}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {all.length === 0 ? <p className="py-4 text-sm text-fg-muted">Nothing is open for this studio.</p> : null}
      <Pager page={page} pages={pages} label={"Pages of " + issue.noun[1]} href={(to) => issueHref(issue.key, { ...kept, page: String(to) })} />
      <div className="flex flex-wrap items-center gap-x-6 pt-4">
        <Link href={issueHref(issue.key)} scroll={false} className={cx("inline-flex min-h-[44px] items-center gap-2 rounded-sm text-sm font-bold hover:underline", FOCUS_RING)}><span aria-hidden="true">←</span>Back to the group</Link>
        {issue.action ? <ArrowLink href={issue.action.href}>{issue.action.label}</ArrowLink> : null}
      </div>
      <section aria-label="Close this group" className="mt-3 border-t border-line pt-4">
        <h3 className="pb-2 text-base font-bold">Close this group</h3>
        <p className="pb-3 text-sm leading-6 text-fg-muted">This closes all {countText(issue.alerts.length, "alert")} of the group, not only one studio. The history is kept.</p>
        <ResolveForm cause={issue.key} seen={issue.latest!} />
      </section>
    </>
  );
}

function Detail({ issue, props }: { issue: Issue; props: OperationsProps }) {
  const reviewing = issue.alerts.length > 0 && (props.query.records || props.query.studio !== "");
  const records = issue.alerts.length > 0 ? recordsOf(issue.alerts).length : 0;
  return (
    <section aria-label={issue.title} className="min-w-0 rounded-lg border border-line bg-surface px-4 pb-[1.1875rem] pt-[1.1875rem] sm:px-[1.625rem]">
      <h2 className="text-[1.3125rem] font-bold leading-8 tracking-[-0.01em]">{issue.title}</h2>
      <p className="text-[0.9375rem] leading-8 text-fg-muted">{issue.facts.join("\xa0 · \xa0")}</p>
      {issue.impact.title ? <div className="mt-3 rounded-lg bg-info-surface px-[1.0625rem] py-[0.8125rem]"><p className="text-[0.9375rem] font-bold leading-6" style={{ color: SERIES.blue }}>{issue.impact.title}</p><p className="text-sm leading-6">{issue.impact.text}</p></div> : null}
      {reviewing ? <Records issue={issue} props={props} /> : <>
        {issue.rows.length > 0 ? (
          <div className="overflow-x-auto pt-3">
            <table className={TABLE}>
              <thead><tr><th className={TH}>{issue.columns[0]}</th><th className={cx(TH, "text-center!")}>{issue.columns[1]}</th><th className={cx(TH, "text-right")}>Next step</th></tr></thead>
              <tbody>{issue.rows.map((row) => <tr key={row.key}><td className={cx(TD, "py-3.5 font-bold")}>{row.name}</td><td className={cx(TD, "text-center!")}>{row.cell}</td><td className={cx(TD, "text-right")}><ArrowLink href={row.href}>Review<span className="sr-only"> {row.name}</span></ArrowLink></td></tr>)}</tbody>
            </table>
          </div>
        ) : null}
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pt-[1.1875rem]">
          <TechnicalDetails issue={issue} technical={props.technical} sample={props.data.sample !== null} />
          {issue.alerts.length > 0 ? <Link href={issueHref(issue.key, { records: "all" })} scroll={false} className={actionClass("dark", "px-9")}>Review {countText(records, ...issue.noun)}</Link>
            : issue.action ? <Link href={issue.action.href} className={actionClass("dark", "px-9")}>{issue.action.label}</Link> : null}
        </div>
      </>}
    </section>
  );
}

function OpenIssues({ props }: { props: OperationsProps }) {
  const { data, query } = props;
  const real = data.issues.filter((i) => !QUIET.has(i.key)), quiet = data.issues.filter((i) => QUIET.has(i.key));
  const chosen = data.issues.find((i) => i.key === query.issue) ?? (query.issue ? null : real[0] ?? quiet[0] ?? null);
  const list = (issues: Issue[]) => <ul className="grid list-none grid-cols-[minmax(0,1fr)] content-start gap-[0.9375rem] p-0">{issues.map((issue) => <IssueCard key={issue.key} issue={issue} here={issue === chosen} now={data.now} />)}</ul>;
  return (
    <>
      {data.unread.length > 0 ? <Notice tone="danger" title={"Could not read: " + data.unread.join(", ")}>This list may be missing problems. Load the page again.</Notice> : null}
      {data.alertTotal !== null && data.alertTotal > props.readLimit ? <Notice title={`Only the newest ${props.readLimit} of ${data.alertTotal} open alerts are grouped here`}>Older ones appear when newer ones are closed.</Notice> : null}
      <div className="grid gap-5 pt-[1.625rem] xl:grid-cols-[minmax(0,27.125rem)_minmax(0,1fr)]">
        <div className="min-w-0">
          {real.length > 0 ? list(real) : <p className="rounded-lg border border-line bg-surface px-5 py-6 text-sm">{data.unread.length > 0 ? "No problem in what could be read." : "Nothing is wrong right now."}</p>}
          {quiet.length > 0 ? <><h2 className="pb-2 pt-6 text-sm font-bold text-fg-muted">Not counted as problems</h2>{list(quiet)}</> : null}
        </div>
        {chosen ? <Detail issue={chosen} props={props} /> : query.issue ? <p className="h-fit rounded-lg border border-line bg-surface px-5 py-6 text-sm">{causeTitle(query.issue)}: nothing is open. Look under Resolved for its history.</p> : null}
      </div>
    </>
  );
}

function ResolvedIssues({ past, page, names }: { past: Past; page: number; names: Issues["names"] }) {
  if (!past) return <Notice tone="danger" title="The history could not be read">Load the page again. Nothing was changed.</Notice>;
  return (
    <div className="pt-[1.625rem]">
      {past.rows.length === 0 ? <p className="rounded-lg border border-line bg-surface px-5 py-6 text-sm">No group was closed yet.</p> : (
        <ul className="grid list-none grid-cols-[minmax(0,1fr)] gap-3 p-0">
          {past.rows.map((row) => (
            <li key={row.id} className="rounded-lg border border-line bg-surface px-[1.375rem] py-4 wrap-anywhere">
              <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-base font-bold leading-6">{causeTitle(row.cause)}</h2><Tag tone={row.action === "resolved" ? "success" : "warning"}>{row.action === "resolved" ? "Resolved" : "Opened again"}</Tag></div>
              <p className="pt-1 text-sm leading-6">{row.note}</p>
              <p className="text-[0.8125rem] leading-6 text-fg-muted">{countText(row.count, "alert")} · {momentText(row.at)} · {row.by}</p>
              {row.canReopen ? <details className="text-sm"><summary className={cx("flex min-h-[44px] w-fit cursor-pointer items-center rounded-sm font-bold", FOCUS_RING)}>Open again</summary><ReopenForm action={row.id} /></details> : null}
            </li>
          ))}
        </ul>
      )}
      <Pager page={page} pages={past.pages} label="Pages of resolved groups" href={(to) => `${OPERATIONS}?show=resolved&page=${to}`} />
      {past.single > 0 ? (
        <details className="pt-6 text-sm">
          <summary className={cx("flex min-h-[44px] w-fit cursor-pointer items-center rounded-sm font-bold", FOCUS_RING)}>Every closed alert ({past.single})</summary>
          {past.closed === null ? <p className="text-danger-fg">They could not be read.</p> : <>
            {past.single > past.closed.length ? <p className="pb-2 text-fg-muted">The newest {past.closed.length} of {past.single} are shown.</p> : null}
            <ul className="grid list-none gap-0 p-0">{past.closed.map((row) => <li key={row.id} className="border-t border-line py-2 wrap-anywhere"><span className="admin-mono text-xs">{row.event}</span> · {row.studioId ? names.get(row.studioId) ?? "A studio that was removed" : "Not tied to one studio"} · closed {momentText(row.closedAt)}{row.note ? <span className="block text-fg-muted">{row.note}</span> : null}</li>)}</ul>
          </>}
        </details>
      ) : null}
    </div>
  );
}

function strip({ data }: OperationsProps): Stat[] {
  const real = data.issues.filter((i) => !QUIET.has(i.key));
  const urgent = real.filter((i) => i.tone === "danger").length;
  const mail = real.filter((i) => i.email), attempts = mail.reduce((sum, i) => sum + i.alerts.length, 0);
  const unread = data.unread.length > 0;
  const none = (text: string) => (unread ? "Some sources could not be read" : text);
  const figure = (key: string) => real.find((i) => i.key === key)?.figure;
  const due = figure("unpaid"), lapses = figure("lapses");
  return [
    { label: "Open groups", value: String(real.length), note: urgent > 0 ? urgent + " urgent" : none("None urgent"), tone: urgent > 0 ? "bad" : "muted" },
    { label: "Failed email attempts", value: data.alertTotal === null ? "Unknown" : String(attempts), note: attempts === 0 ? none("None open") : mail.length === 1 ? mail[0]!.brief.replace(" across ", " in ") : countText(mail.reduce((sum, i) => sum + recordsOf(i.alerts).length, 0), "email"), tone: attempts > 0 ? "warn" : "muted", href: mail[0] ? issueHref(mail[0].key) : undefined },
    { label: "Past due", value: due?.value ?? (unread ? "Unknown" : "$0"), note: due?.note ?? none("No studio is late"), tone: due ? "warn" : "muted", href: due ? issueHref("unpaid") : undefined },
    { label: "Expiring invites", value: lapses?.value ?? (unread ? "Unknown" : "0"), note: lapses?.note ?? none("None soon"), tone: lapses ? "warn" : "muted", href: lapses ? issueHref("lapses") : undefined },
  ];
}

export function OperationsView(props: OperationsProps) {
  const { data, query } = props;
  const count = data.issues.filter((i) => !QUIET.has(i.key)).length;
  const done = DONE[query.done];
  return (
    <>
      <AdminHeader title="Operations" facts={["Open issues grouped by cause", fullDay(dayOf(data.now))]} />
      <StatStrip stats={strip(props)} />
      {done ? <Notice tone="info" title={done[0]}>{done[1]}</Notice> : null}
      <div className="mt-[1.5625rem] border-b border-line">
        <Tabs label="Issues" tabs={[{ key: "open", label: "Open", count, href: OPERATIONS, here: query.show === "open" }, { key: "resolved", label: "Resolved", count: null, href: OPERATIONS + "?show=resolved", here: query.show === "resolved" }]} />
      </div>
      {query.show === "open" ? <OpenIssues props={props} /> : <ResolvedIssues past={props.past} page={query.page} names={data.names} />}
      <section aria-labelledby="checks" className="pt-10">
        <SectionHead id="checks" title="System checks" action={<ArrowLink href="/admin/payments/manual-review">Payment manual review</ArrowLink>} />
        <div className="grid gap-4 pt-4">{props.checks}</div>
      </section>
      <Meaning terms={[
        ["Group", "All open alerts with one cause, or one kind of problem in Hone's own records. The Overview and the number in the menu count the same groups."],
        ["Failed attempts", "Each failed try counts once. One receipt that failed three times is one receipt and three attempts."],
        ["Total or limit", `Counts are totals. Only above ${props.readLimit} open alerts does Hone group the newest ${props.readLimit}, and then it says so above the list.`],
        ["Test alerts", "Alerts from the test button stand apart and are not counted as problems."],
        ["Past due", "One month of each late studio's plan, before tax. This is money owed to Hone."],
        ["Closing", "A group made of alerts closes when you say so, with a note. A group from Hone's records closes by itself once the cause is gone."],
      ]} />
    </>
  );
}
