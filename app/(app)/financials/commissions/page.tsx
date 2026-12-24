import Link from "next/link";

import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { totals, type Statement } from "@/lib/commissions/book";
import { periodLabel } from "@/lib/commissions/periods";
import { byPerson, byService, csvLink, currencies, filterQuery, readFilters, shown, sums } from "@/lib/commissions/report";
import { COMMISSION_SETTINGS_PATH, COMMISSIONS_PATH, money } from "@/lib/commissions/words";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { Filters } from "./Filters";
import { loadOwnerPage } from "./load";
import { OwnerOnly, Section, StatementRows, TABLE, TABLE_BOX, TD, TD_NUM, TH, TH_NUM, Totals, Unlinked } from "./parts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Commissions" };

const STATEMENTS = 24;
const toPay = (s: Statement) => s.due_cents > 0 && !s.payment;

export default async function CommissionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const page = await loadOwnerPage(await requirePractitionerWithStudio());
  if (!page) return <OwnerOnly />;
  const { studio, source, book, team, services, names } = page;
  const f = readFilters(await searchParams, source.today, { practitioners: team.map((p) => p.id), services: services.map((s) => s.id) });
  const waiting = new Set(book.reviews.map((r) => r.visit)).size;
  const query = filterQuery(f);
  const all = currencies(source, book);
  const narrowed = f.service !== null || f.state !== null;
  const statements = source.statements.filter((s) => !f.practitioner || s.practitioner_id === f.practitioner)
    .sort((a, b) => Number(toPay(b)) - Number(toPay(a)) || (a.period_end < b.period_end ? 1 : a.period_end > b.period_end ? -1 : 0));

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title="Commissions"
        description="Worked out from the payments recorded in Hone. Hone doesn't pay practitioners; you do, then mark it here."
        action={<Link href={COMMISSION_SETTINGS_PATH} className={buttonClasses()}>Change rates</Link>}
      />
      {waiting > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warning-surface px-4 py-3 text-sm text-warning-fg" data-testid="commission-review-notice">
          <span>{waiting === 1 ? "1 visit needs an answer from you. Its commission isn't counted yet." : `${waiting} visits need an answer from you. Their commission isn't counted yet.`}</span>
          <Link href={`${COMMISSIONS_PATH}/review`} className={buttonClasses({ size: "sm" })}>Review visits</Link>
        </div>
      )}
      <Filters base={COMMISSIONS_PATH} filters={f} people={team} services={services} />

      {all.map((currency) => {
        const entries = shown(source, book, currency, f);
        const s = sums(entries);
        const t = totals(source, book, currency, f.period, f.practitioner ?? undefined);
        const people = byPerson(source, book, currency, entries, f.period).filter((r) => !f.practitioner || r.id === f.practitioner).sort((a, b) => ((names.get(a.id) ?? "") < (names.get(b.id) ?? "") ? -1 : 1));
        const code = currency.toUpperCase();
        const label = `${periodLabel(f.period)}${all.length > 1 ? `, ${code}` : ""}`;
        return (
          <div key={currency} className="flex flex-col gap-8" data-testid={`commissions-${currency}`}>
            <Section id={`totals-${currency}`} title={label} action={<a href={csvLink(COMMISSIONS_PATH, query, studio.id)} className="inline-flex min-h-[44px] items-center text-sm font-medium text-fg underline">Download CSV</a>}>
              <Totals label={`Totals for ${label}`} facts={[
                { label: "Commission", value: money(s.commission, currency), strong: true, note: code },
                { label: "Counts toward commission", value: money(s.qualifying, currency), note: "After discounts, refunds and tax" },
                { label: "Adjustments and refunds", value: money(s.adjustments, currency), note: "Already in the commission" },
                { label: "Pending", value: money(s.pending, currency), note: "Not finished or not confirmed" },
                { label: "Paid to practitioners", value: money(t.paid, currency), note: narrowed ? "In these dates, all services" : "In these dates" },
                { label: "Still to pay", value: money(t.outstanding, currency), note: t.overpaid ? `All dates. Another ${money(t.overpaid, currency)} comes off later pay` : "All dates" },
              ]} />
            </Section>

            <Section id={`people-${currency}`} title="By practitioner">
              {people.length === 0 ? <EmptyState title="No commission in these dates" description="Commission shows here once a visit is finished and its payment is recorded." /> : (
                <div className={TABLE_BOX}>
                  <table className={TABLE}>
                    <thead><tr className="border-b border-line">
                      <th scope="col" className={TH}>Practitioner</th>
                      <th scope="col" className={`${TH_NUM} max-md:hidden`}>Counts toward</th>
                      <th scope="col" className={`${TH_NUM} max-md:hidden`}>Pending</th>
                      <th scope="col" className={TH_NUM}>Commission</th>
                      <th scope="col" className={`${TH_NUM} max-md:hidden`}>Paid</th>
                      <th scope="col" className={TH_NUM}>Still to pay</th>
                    </tr></thead>
                    <tbody className="divide-y divide-line">
                      {people.map((r) => (
                        <tr key={r.id}>
                          <th scope="row" className={`${TD} font-medium`}><Link href={`${COMMISSIONS_PATH}/${r.id}${filterQuery(f, { practitioner: null })}`} className="inline-flex min-h-[44px] items-center underline">{names.get(r.id) ?? "Former practitioner"}</Link></th>
                          <td className={`${TD_NUM} max-md:hidden`}>{money(r.qualifying, currency)}</td>
                          <td className={`${TD_NUM} max-md:hidden`}>{money(r.pending, currency)}</td>
                          <td className={`${TD_NUM} font-medium`}>{money(r.commission, currency)}</td>
                          <td className={`${TD_NUM} max-md:hidden`}>{money(r.paid, currency)}</td>
                          <td className={TD_NUM}>{money(r.outstanding, currency)}{r.overpaid > 0 && <span className="block text-xs text-fg-muted">{money(r.overpaid, currency)} to come off</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>

            <Unlinked list={source.unlinked} currency={currency} period={f.period} />

            {entries.length > 0 && (
              <Section id={`services-${currency}`} title="By service">
                <div className={TABLE_BOX}>
                  <table className={TABLE}>
                    <thead><tr className="border-b border-line">
                      <th scope="col" className={TH}>Service</th>
                      <th scope="col" className={TH_NUM}>Counts toward</th>
                      <th scope="col" className={TH_NUM}>Commission</th>
                    </tr></thead>
                    <tbody className="divide-y divide-line">
                      {byService(source, entries).map((r) => (
                        <tr key={r.name}><th scope="row" className={`${TD} break-words font-normal`}>{r.name}</th><td className={TD_NUM}>{money(r.qualifying, currency)}</td><td className={`${TD_NUM} font-medium`}>{money(r.commission, currency)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>
            )}
          </div>
        );
      })}

      <Section id="statements" title="Statements">
        <StatementRows names={names} statements={statements.slice(0, STATEMENTS)} />
        {statements.length > STATEMENTS && <p className="text-sm text-fg-muted">Showing {STATEMENTS} of {statements.length}, the ones to pay first. Open a practitioner to see all of theirs.</p>}
      </Section>
    </div>
  );
}
