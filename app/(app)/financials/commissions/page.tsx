import Link from "next/link";

import { buttonClasses } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { StatusPill } from "@/components/ui/status-pill";
import { formatLocalDateLabel } from "@/lib/booking/tz";
import { total, type Statement } from "@/lib/commissions/book";
import { agreementOn } from "@/lib/commissions/rules";
import { byPerson, byService, csvLink, currencies, filterQuery, readFilters, shown, stateOf, type PersonRow } from "@/lib/commissions/report";
import { COMMISSION_SETTINGS_PATH, COMMISSIONS_PATH, describePay, money } from "@/lib/commissions/words";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { Filters } from "./Filters";
import { loadOwnerPage } from "./load";
import { More, OwnerOnly, StatementRows, TABLE, TABLE_BOX, TD, TD_NUM, TH, TH_NUM, Unlinked } from "./parts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Commissions" };

const STATEMENTS = 24;
const toPay = (s: Statement) => s.due_cents > 0 && !s.payment;
const NOTHING = { qualifying: 0, earned: 0, adjustments: 0, commission: 0, pending: 0, paid: 0, outstanding: 0, overpaid: 0 };

export default async function CommissionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const page = await loadOwnerPage(await requirePractitionerWithStudio());
  if (!page) return <OwnerOnly />;
  const { studio, source, book, team, services, names } = page;
  const f = readFilters(await searchParams, source.today, { practitioners: team.map((p) => p.id), services: services.map((s) => s.id) });
  const notSetUp = new Set(team.filter((p) => p.active && !source.agreements.some((a) => a.practitioner_id === p.id || a.practitioner_id === null)).map((p) => p.id));
  const waiting = new Set(book.reviews.filter((r) => r.reason !== "no_agreement" || !notSetUp.has(r.practitioner ?? "")).map((r) => r.visit)).size;
  const all = currencies(source, book);
  const byId = new Map(source.statements.map((s) => [s.id, s]));
  const statements = source.statements.filter((s) => !f.practitioner || s.practitioner_id === f.practitioner)
    .sort((a, b) => Number(toPay(b)) - Number(toPay(a)) || (a.period_end < b.period_end ? 1 : a.period_end > b.period_end ? -1 : 0));
  const rateOf = (id: string) => agreementOn(source.agreements, id, source.today)?.rules ?? null;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Commissions" action={<Link href={COMMISSION_SETTINGS_PATH} className={buttonClasses({ variant: "quiet" })}>Settings</Link>} />
      {waiting > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warning-surface px-4 py-3 text-sm text-warning-fg" data-testid="commission-review-notice">
          <span>{waiting === 1 ? "1 visit needs an answer from you. Its commission isn't counted yet." : `${waiting} visits need an answer from you. Their commission isn't counted yet.`}</span>
          <Link href={`${COMMISSIONS_PATH}/review`} className={buttonClasses({ size: "sm" })}>Review visits</Link>
        </div>
      )}
      <Filters base={COMMISSIONS_PATH} filters={f} people={team} services={services} />

      {all.map((currency, n) => {
        const entries = shown(source, book, currency, f);
        const found = new Map(byPerson(source, book, currency, entries, f.period).map((r) => [r.id, r]));
        const rows: PersonRow[] = team.filter((p) => (!f.practitioner || p.id === f.practitioner) && (found.has(p.id) || (n === 0 && p.active))).map((p) => found.get(p.id) ?? { id: p.id, ...NOTHING });
        const lastPaid = (id: string) => source.statements.filter((s) => s.practitioner_id === id && s.currency === currency && s.payment).map((s) => s.payment!.paid_on).sort().at(-1);
        const elsewhere = (r: PersonRow) => r.outstanding - total(book.entries.filter((e) => e.practitioner === r.id && e.currency === currency && !e.pending && e.on >= f.period.start && e.on <= f.period.end && stateOf(e, byId) !== "paid"));
        const code = all.length > 1 ? ` (${currency.toUpperCase()})` : "";
        const status = (r: PersonRow) => {
          const rate = rateOf(r.id);
          const later = source.agreements.filter((a) => a.practitioner_id === r.id && a.effective_from > source.today).map((a) => a.effective_from).sort()[0];
          if (rate === null && later) return <span className="text-fg-muted">Starts {formatLocalDateLabel(later)}</span>;
          if (rate === null) return <Link href={`${COMMISSION_SETTINGS_PATH}/${r.id}`} aria-label={`Set commission for ${names.get(r.id)}`} className={buttonClasses({ size: "sm" })}>Set commission</Link>;
          if (r.outstanding > 0) return <StatusPill>Not paid yet</StatusPill>;
          if (r.overpaid > 0) return <span className="text-fg-muted">{money(r.overpaid, currency)} comes off later pay</span>;
          const paid = lastPaid(r.id);
          if (paid) return <StatusPill tone="success">Paid {formatLocalDateLabel(paid)}</StatusPill>;
          return <span className="text-fg-muted">{rate.every((x) => x.pay.type === "none") ? describePay({ type: "none" }, currency) : "Nothing earned yet"}</span>;
        };
        return (
          <div key={currency} className="flex flex-col gap-4" data-testid={`commissions-${currency}`}>
            <div className={TABLE_BOX}>
              <table className={TABLE}>
                <caption className="sr-only">Commission by practitioner{code}</caption>
                <thead><tr className="border-b border-line">
                  <th scope="col" className={TH}>Practitioner</th>
                  <th scope="col" className={`${TH_NUM} max-md:hidden`}>Collected{code}</th>
                  <th scope="col" className={TH_NUM}>Earned{code}</th>
                  <th scope="col" className={TH_NUM}>To pay{code}</th>
                  <th scope="col" className={`${TH} max-md:hidden`}>Status</th>
                </tr></thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r) => {
                    const other = r.outstanding > 0 ? elsewhere(r) : 0;
                    const none = rateOf(r.id) === null && !found.has(r.id);
                    return (
                      <tr key={r.id}>
                        <th scope="row" className={`${TD} font-medium`}><Link href={`${COMMISSIONS_PATH}/${r.id}${filterQuery(f, { practitioner: null })}`} className="inline-flex min-h-[44px] items-center underline">{names.get(r.id) ?? "Former practitioner"}</Link><div className="font-normal md:hidden">{status(r)}</div></th>
                        <td className={`${TD_NUM} max-md:hidden`}>{none ? "" : money(r.qualifying, currency)}</td>
                        <td className={TD_NUM}>{none ? "" : money(r.commission, currency)}{r.pending > 0 && <span className="block text-xs text-fg-muted">{money(r.pending, currency)} pending</span>}</td>
                        <td className={`${TD_NUM} font-medium`}>{none ? "" : money(r.outstanding, currency)}{other > 0 && <span className="block text-xs font-normal text-fg-muted">{money(other, currency)} from other dates</span>}</td>
                        <td className={`${TD} max-md:hidden`}>{status(r)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <Unlinked list={source.unlinked} currency={currency} period={f.period} />

            {entries.length > 0 && (
              <More label={`By service${code}`}>
                <div className={TABLE_BOX}>
                  <table className={TABLE}>
                    <thead><tr className="border-b border-line">
                      <th scope="col" className={TH}>Service</th>
                      <th scope="col" className={TH_NUM}>Collected</th>
                      <th scope="col" className={TH_NUM}>Earned</th>
                    </tr></thead>
                    <tbody className="divide-y divide-line">
                      {byService(source, entries).map((r) => (
                        <tr key={r.name}><th scope="row" className={`${TD} break-words font-normal`}>{r.name}</th><td className={TD_NUM}>{money(r.qualifying, currency)}</td><td className={`${TD_NUM} font-medium`}>{money(r.commission, currency)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </More>
            )}
          </div>
        );
      })}

      <div>
        {statements.length > 0 && (
          <More label="Statements">
            <StatementRows names={names} statements={statements.slice(0, STATEMENTS)} />
            {statements.length > STATEMENTS && <p className="text-sm text-fg-muted">Showing {STATEMENTS} of {statements.length}, the ones to pay first. Open a practitioner to see all of theirs.</p>}
          </More>
        )}
        <a href={csvLink(COMMISSIONS_PATH, filterQuery(f), studio.id)} className="inline-flex min-h-[44px] items-center text-sm font-medium text-fg underline">Download CSV</a>
      </div>
    </div>
  );
}
