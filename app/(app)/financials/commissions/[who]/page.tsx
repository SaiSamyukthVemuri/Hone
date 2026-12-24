import Link from "next/link";
import { notFound } from "next/navigation";

import { buttonClasses } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { formatLocalDateLabel } from "@/lib/booking/tz";
import { draftStatement, total, totals, type Entry } from "@/lib/commissions/book";
import { periodLabel } from "@/lib/commissions/periods";
import { csvLink, currencies, filterQuery, nextPeriod, readFilters, shown, sums } from "@/lib/commissions/report";
import { loadClientNames } from "@/lib/commissions/server";
import { COMMISSION_SETTINGS_PATH, COMMISSIONS_PATH, money } from "@/lib/commissions/words";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { AdjustmentForm, FinalizeStatement, UndoAdjustment } from "../forms";
import { Filters } from "../Filters";
import { loadOwnerPage } from "../load";
import { Entries, OwnerOnly, Section, StatementRows, Totals } from "../parts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Commission breakdown" };

const LIMIT = 200;

export default async function PractitionerCommissionPage({ params, searchParams }: { params: Promise<{ who: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const page = await loadOwnerPage(await requirePractitionerWithStudio());
  if (!page) return <OwnerOnly />;
  const { studio, source, book, services, names, serviceOf } = page;
  const { who } = await params;
  const name = names.get(who);
  if (!name) notFound();
  const base = `${COMMISSIONS_PATH}/${who}`;
  const f = { ...readFilters(await searchParams, source.today, { practitioners: [], services: services.map((s) => s.id) }), practitioner: who };
  const statements = new Map(source.statements.map((s) => [s.id, s]));
  const visits = new Map(source.visits.map((v) => [v.id, v]));
  const all = currencies(source, book).filter((c, i) => i === 0 || book.entries.some((e) => e.practitioner === who && e.currency === c));
  const lists = all.map((currency) => ({ currency, entries: shown(source, book, currency, f).reverse() }));
  const clients = await loadClientNames(studio.id, lists.flatMap((l) => l.entries.slice(0, LIMIT)).map((e) => (e.visit ? visits.get(e.visit)?.client_id ?? null : null)));
  const undone = new Set(source.adjustments.map((a) => a.reverses_id).filter(Boolean));
  const waiting = new Set(book.reviews.filter((r) => { const v = visits.get(r.visit); return r.practitioner === who || v?.booked === who || v?.chart.some((p) => p.who === who) || v?.set?.people.some((p) => p.who === who); }).map((r) => r.visit)).size;

  const extra = (e: Entry) => {
    const v = e.visit ? visits.get(e.visit) : undefined;
    if (v) {
      return (
        <p className="flex flex-wrap gap-x-4">
          {v.client_id && <Link href={`/clients/${v.client_id}`} className="inline-flex min-h-[44px] items-center underline">{clients.get(v.client_id) ?? "Open client"}</Link>}
          <Link href={`${COMMISSIONS_PATH}/review?visit=${v.id}`} className="inline-flex min-h-[44px] items-center underline">Change who did this visit</Link>
        </p>
      );
    }
    const a = source.adjustments.find((x) => e.key.startsWith(`adjustment:${x.id}|`));
    return a && a.reverses_id === null && !undone.has(a.id) ? <UndoAdjustment who={who} currency={a.currency} kind={a.kind} cents={a.amount_cents} on={source.today} id={a.id} /> : null;
  };

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link href={`${COMMISSIONS_PATH}${filterQuery({ ...f, practitioner: null })}`} className="inline-flex min-h-[44px] items-center text-sm font-medium text-fg underline">All commissions</Link>
        <PageHeader title={name} action={<Link href={`${COMMISSION_SETTINGS_PATH}/${who}`} className={buttonClasses()}>Change rate</Link>} />
      </div>
      {waiting > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warning-surface px-4 py-3 text-sm text-warning-fg">
          <span>{waiting === 1 ? "1 visit needs an answer from you. It isn't in these amounts." : `${waiting} visits need an answer from you. They aren't in these amounts.`}</span>
          <Link href={`${COMMISSIONS_PATH}/review`} className={buttonClasses({ size: "sm" })}>Review visits</Link>
        </div>
      )}
      <Filters base={base} filters={{ ...f, practitioner: null }} services={services} />

      {lists.map(({ currency, entries }) => {
        const s = sums(entries);
        const t = totals(source, book, currency, f.period, who);
        const next = nextPeriod(source, book, who, currency);
        const ended = next.end < source.today;
        const period = ended ? next : { start: next.start, end: source.today };
        const d = draftStatement(source, book, who, currency, period);
        const code = currency.toUpperCase();
        const upToDate = next.start > source.today;
        const later = total(book.entries.filter((e) => e.practitioner === who && e.currency === currency && e.pending && e.on <= period.end));
        return (
          <div key={currency} className="flex flex-col gap-8">
            <Section id={`totals-${currency}`} title={`${periodLabel(f.period)}${all.length > 1 ? `, ${code}` : ""}`}>
              <Totals label={`Totals for ${name}`} facts={[
                { label: "Commission", value: money(s.commission, currency), strong: true, note: code },
                { label: "Counts toward commission", value: money(s.qualifying, currency), note: "After discounts, refunds and tax" },
                { label: "Adjustments and refunds", value: money(s.adjustments, currency), note: "Already in the commission" },
                { label: "Pending", value: money(s.pending, currency), note: "Not finished or not confirmed" },
                { label: "Paid", value: money(t.paid, currency), note: f.service || f.state ? "In these dates, all services" : "In these dates" },
                { label: "Still to pay", value: money(t.outstanding, currency), note: t.overpaid ? `${money(t.overpaid, currency)} comes off later pay` : "All dates" },
              ]} />
            </Section>

            <Section id={`next-${currency}`} title="Next statement">
              <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 text-sm" data-testid={`next-statement-${currency}`}>
                <p className="text-fg">{upToDate ? "The last statement covers everything up to today." : ended ? periodLabel(d.period) : `${formatLocalDateLabel(d.period.start)} to today. This pay period ends ${formatLocalDateLabel(next.end)}.`}</p>
                <dl className="flex max-w-md flex-col gap-1">
                  <Row label="Earned" value={money(d.earned, currency)} />
                  <Row label="Adjustments, refunds and corrections" value={money(d.adjustments, currency)} />
                  {d.broughtForward !== 0 && <Row label="Left over from earlier statements" value={money(d.broughtForward, currency)} />}
                  <Row label="To pay" value={money(d.due, currency)} strong />
                </dl>
                {later > 0 && <p className="text-fg-muted">{money(later, currency)} is pending and isn&apos;t included. It goes into a later statement once the visit is finished and the money is confirmed.</p>}
                {waiting > 0 && <p className="text-warning-fg">Visits that need an answer aren&apos;t included. They go into a later statement once you answer.</p>}
                {upToDate || d.entries.length === 0
                  ? <p className="text-fg-muted">{upToDate ? "You can make the next one from tomorrow." : "There is nothing to put in a statement yet."}</p>
                  : <FinalizeStatement who={who} name={name} currency={currency} start={d.period.start} end={d.period.end} label={periodLabel(d.period)} early={!ended} due={d.due} dueText={money(d.due, currency)} fingerprint={source.fingerprint ?? ""} />}
              </div>
            </Section>

            <Section id={`entries-${currency}`} title="How it was worked out" action={<a href={csvLink(COMMISSIONS_PATH, filterQuery(f), studio.id)} className="inline-flex min-h-[44px] items-center text-sm font-medium text-fg underline">Download CSV</a>}>
              <p className="text-sm text-fg-muted">Select a line to see its calculation.</p>
              <Entries entries={entries.slice(0, LIMIT)} currency={currency} serviceOf={serviceOf} statements={statements} extra={extra} />
              {entries.length > LIMIT && <p className="text-sm text-fg-muted">Showing the latest {LIMIT} of {entries.length}. The totals and the CSV include all of them. Choose shorter dates to see the rest here.</p>}
            </Section>
          </div>
        );
      })}

      <Section id="adjust" title="Add an adjustment">
        <AdjustmentForm who={who} today={source.today} currencies={all} />
      </Section>
      <Section id="statements" title="Statements">
        <StatementRows statements={source.statements.filter((s) => s.practitioner_id === who).sort((a, b) => (a.period_end < b.period_end ? 1 : -1))} />
      </Section>
    </div>
  );
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return <div className={`flex justify-between gap-4 ${strong ? "border-t border-line pt-1 font-medium text-fg" : "text-fg-muted"}`}><dt>{label}</dt><dd className="tabular-nums text-fg">{value}</dd></div>;
}
