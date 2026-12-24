import Link from "next/link";
import { notFound } from "next/navigation";

import { buttonClasses } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { formatLocalDateLabel } from "@/lib/booking/tz";
import { draftStatement, total, totals, type Entry } from "@/lib/commissions/book";
import { periodLabel } from "@/lib/commissions/periods";
import { csvLink, currencies, filterQuery, nextPeriod, readFilters, shown, sums } from "@/lib/commissions/report";
import { agreementOn } from "@/lib/commissions/rules";
import { loadClientNames } from "@/lib/commissions/server";
import { COMMISSION_SETTINGS_PATH, COMMISSIONS_PATH, describeRules, money } from "@/lib/commissions/words";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { AdjustmentForm, FinalizeStatement, MarkPaid, UndoAdjustment } from "../forms";
import { Filters } from "../Filters";
import { loadOwnerPage } from "../load";
import { Entries, More, OwnerOnly, Section, StatementRows, Totals } from "../parts";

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

  const rate = agreementOn(source.agreements, who, source.today);
  const own = source.statements.filter((x) => x.practitioner_id === who).sort((a, b) => (a.period_end < b.period_end ? 1 : -1));

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href={`${COMMISSIONS_PATH}${filterQuery({ ...f, practitioner: null })}`} className="inline-flex min-h-[44px] items-center text-sm font-medium text-fg underline">All commissions</Link>
        <PageHeader title={name} description={rate ? describeRules(rate.rules, new Map(services.map((x) => [x.id, x.name])), source.currency ?? "cad").join(". ") : "No commission set"} action={<Link href={`${COMMISSION_SETTINGS_PATH}/${who}`} className={buttonClasses()}>{rate ? "Change" : "Set commission"}</Link>} />
      </div>
      {waiting > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warning-surface px-4 py-3 text-sm text-warning-fg">
          <span>{waiting === 1 ? "1 visit needs an answer from you. It isn't in these amounts." : `${waiting} visits need an answer from you. They aren't in these amounts.`}</span>
          <Link href={`${COMMISSIONS_PATH}/review`} className={buttonClasses({ size: "sm" })}>Review visits</Link>
        </div>
      )}

      {lists.map(({ currency }) => {
        const next = nextPeriod(source, book, who, currency);
        const ended = next.end < source.today;
        const d = draftStatement(source, book, who, currency, ended ? next : { start: next.start, end: source.today });
        const unpaid = own.filter((x) => x.currency === currency && x.due_cents > 0 && !x.payment).reverse();
        const open = next.start <= source.today && d.entries.length > 0;
        const later = total(book.entries.filter((e) => e.practitioner === who && e.currency === currency && e.pending && e.on <= d.period.end));
        const covers = ended ? periodLabel(d.period) : `${formatLocalDateLabel(d.period.start)} to today`;
        const period = { who, currency, start: d.period.start, end: d.period.end, fingerprint: source.fingerprint ?? "", due: d.due, early: !ended };
        return (
          <Section key={currency} id={`pay-${currency}`} title={all.length > 1 ? `To pay, ${currency.toUpperCase()}` : "To pay"}>
            {!open && unpaid.length === 0 ? <p className="text-sm text-fg-muted">Nothing to pay.</p> : (
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface text-sm">
                {unpaid.map((x, i) => {
                  const label = periodLabel({ start: x.period_start, end: x.period_end });
                  return (
                    <li key={x.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                      <Link href={`${COMMISSIONS_PATH}/statements/${x.id}`} className="inline-flex min-h-[44px] items-center font-medium text-fg underline">{label}</Link>
                      <MarkPaid statement={x.id} name={name} amount={money(x.due_cents, currency)} label={label} today={source.today} primary={i === 0} />
                    </li>
                  );
                })}
                {open && (
                  <li className="flex flex-wrap items-center justify-between gap-3 p-4" data-testid={`next-statement-${currency}`}>
                    <div className="min-w-0">
                      <p className="font-medium text-fg">{covers}</p>
                      {d.adjustments !== 0 && <p className="text-fg-muted">{money(d.earned, currency)} earned, {money(d.adjustments, currency)} in adjustments, refunds and corrections</p>}
                      {d.broughtForward !== 0 && <p className="text-fg-muted">{money(d.broughtForward, currency)} left over from earlier statements</p>}
                      {later > 0 && <p className="text-fg-muted">{money(later, currency)} is pending and goes into a later one</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <FinalizeStatement who={who} name={name} currency={currency} start={period.start} end={period.end} label={periodLabel(d.period)} early={!ended} due={d.due} dueText={money(d.due, currency)} fingerprint={period.fingerprint} />
                      {d.due > 0 ? <MarkPaid key={`${period.start}${period.fingerprint}`} period={period} name={name} amount={money(d.due, currency)} label={covers} today={source.today} primary={unpaid.length === 0} /> : <span className="tabular-nums text-fg">{money(d.due, currency)}</span>}
                    </div>
                  </li>
                )}
              </ul>
            )}
          </Section>
        );
      })}

      <Filters base={base} filters={{ ...f, practitioner: null }} services={services} />
      {lists.map(({ currency, entries }) => {
        const s = sums(entries);
        const t = totals(source, book, currency, f.period, who);
        return (
          <Section key={currency} id={`entries-${currency}`} title={`${periodLabel(f.period)}${all.length > 1 ? `, ${currency.toUpperCase()}` : ""}`}>
            <Totals label={`Totals for ${name}`} facts={[
              { label: "Collected", value: money(s.qualifying, currency) },
              s.adjustments !== 0 && { label: "Adjustments and refunds", value: money(s.adjustments, currency) },
              { label: "Earned", value: money(s.commission, currency), strong: true },
              s.pending !== 0 && { label: "Pending", value: money(s.pending, currency) },
              t.paid !== 0 && { label: "Paid", value: money(t.paid, currency) },
              t.overpaid > 0 && { label: "Comes off later pay", value: money(t.overpaid, currency) },
            ]} />
            <Entries entries={entries.slice(0, LIMIT)} currency={currency} serviceOf={serviceOf} statements={statements} extra={extra} />
            {entries.length > LIMIT && <p className="text-sm text-fg-muted">Showing the latest {LIMIT} of {entries.length}. The totals and the CSV include all of them. Choose shorter dates to see the rest here.</p>}
          </Section>
        );
      })}

      <div>
        <More label="Add an adjustment"><AdjustmentForm who={who} today={source.today} currencies={all} /></More>
        {own.length > 0 && <More label="Statements"><StatementRows statements={own} /></More>}
        <a href={csvLink(COMMISSIONS_PATH, filterQuery(f), studio.id)} className="inline-flex min-h-[44px] items-center text-sm font-medium text-fg underline">Download CSV</a>
      </div>
    </div>
  );
}
