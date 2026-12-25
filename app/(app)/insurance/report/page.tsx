import Link from "next/link";

import { InsuranceNav } from "@/components/insurance/nav";
import { Section } from "@/components/insurance/parts";
import { ErrorState } from "@/components/ui/feedback-state";
import { PageHeader } from "@/components/ui/page-header";
import { loadStatementView } from "@/lib/finance/statement-read";
import { isYearMonth } from "@/lib/finance/statement-period";
import { restToClient, withoutOwner } from "@/lib/insurance/claims";
import { loadClaims } from "@/lib/insurance/claims-server";
import { clientParts } from "@/lib/insurance/client-part";
import { moneyLabel } from "@/lib/insurance/input";
import { ownerInsurance } from "@/lib/insurance/page";
import { monthOf } from "@/lib/insurance/range";
import { insuranceReport } from "@/lib/insurance/report";
import { loadCountry, loadVisits } from "@/lib/insurance/server";
import { addDays } from "@/lib/insurance/status";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "Insurance report" };

export default async function InsuranceReportPage({ searchParams }: { searchParams: Promise<{ month?: string | string[] }> }) {
  const { studio, today } = await ownerInsurance(await requirePractitionerWithStudio());
  const asked = (await searchParams).month;
  const month = typeof asked === "string" && isYearMonth(asked) ? asked : today.slice(0, 7);
  const range = monthOf(`${month}-01`);
  const place = await loadCountry(studio.id);
  const [view, loaded, days] = await Promise.all([loadStatementView({ role: "owner" }, studio, month as Parameters<typeof loadStatementView>[2], place?.currency ?? null), loadClaims(studio.id, range), loadVisits(studio.id, range)]);
  const parts = await clientParts(await createClient(), studio.id, withoutOwner(loaded));
  const claims = loaded.map((c) => restToClient(c, parts));
  const step = (day: string) => `/insurance/report?month=${day.slice(0, 7)}`;
  const link = "inline-flex min-h-[44px] items-center underline underline-offset-2";
  const ok = view.access === "granted" && view.ok ? view : null;
  const r = ok ? insuranceReport(ok.statement.visits, claims, new Set(days.filter((v) => v.coverage === "insurance" && v.case).map((v) => v.id))) : null;
  const m = (n: number) => moneyLabel(n, place?.currency ?? "usd");
  const rows = (list: readonly (readonly [string, string, string?])[]) => (
    <dl className="flex flex-col divide-y divide-line">{list.map(([k, v, why]) => <div key={k} className="flex flex-wrap justify-between gap-x-6 py-2"><dt>{k}{why && <span className="block text-fg-muted">{why}</span>}</dt><dd className="tabular-nums">{v}</dd></div>)}</dl>
  );
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Insurance report" description={ok?.label} />
      <InsuranceNav now="/report" />
      <nav aria-label="Month" className="flex gap-5 text-sm"><Link className={link} href={step(addDays(range.from, -1))}>Earlier month</Link>{range.to < today && <Link className={link} href={step(addDays(range.to, 1))}>Later month</Link>}</nav>
      {!r ? <ErrorState title="We couldn't add this month up" description="Some payment records couldn't be read, so nothing is shown. Please try again." retry={{ href: step(range.from) }} /> : (
        <>
          <Section title="Money received" testId="report-received" aside={<Link className={link} href={`/financials/statement?month=${month}`}>Open the statement</Link>}>
            {rows([["From clients without insurance", m(r.selfPay)], ["From insured clients", m(r.clientOnInsured), "Copays and their share"], ["From insurers", m(r.insurer)], ["Total received", m(r.collected), "The same total as your statement, for visits in this month"]])}
          </Section>
          <Section title="Still open on insured visits" testId="report-open">
            {rows([["Waiting for insurers", m(r.waiting), "Expected, not received"], ["Clients owe", m(r.clientOwes)], ["Not assigned to anyone", m(r.unassigned)], ["Extra from insurers, to review", m(r.credit), "Not counted as income"]])}
          </Section>
          <Section title="For your records" testId="report-records">
            {rows([["Value of insured visits", m(r.serviceValue), r.visits === 1 ? "1 visit" : `${r.visits} visits`], ["Agreed write-offs", m(r.writtenOff)], ["Refunds to clients", m(r.refunded)], ["Denied claims", r.denied.count === 0 ? "None" : `${r.denied.count}, ${m(r.denied.charge)}`]])}
          </Section>
        </>
      )}
    </div>
  );
}
