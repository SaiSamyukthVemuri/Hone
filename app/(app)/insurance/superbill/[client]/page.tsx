import Link from "next/link";
import { notFound } from "next/navigation";

import { PrintButton } from "@/app/(app)/financials/statements/print-button";
import { PRINT_CSS } from "@/app/(app)/financials/statements/statement-print-view";
import { PendingGetForm, PendingSubmit } from "@/components/pending-get-form";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { formatLocalDateLabel } from "@/lib/booking/tz";
import { lineText } from "@/lib/insurance/claims";
import { loadClaims } from "@/lib/insurance/claims-server";
import { isUuid, moneyLabel } from "@/lib/insurance/input";
import { ownerInsurance } from "@/lib/insurance/page";
import { monthEndFilter } from "@/lib/insurance/range";
import { superbills } from "@/lib/insurance/superbill";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";
export const metadata = { title: "Superbill" };

const PAGE_CSS = "@media print { @page { margin: 14mm; } [data-superbill] { break-inside: auto; } [data-superbill] + [data-superbill] { break-before: page; } }";

export default async function SuperbillPage({ params, searchParams }: { params: Promise<{ client: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { studio, today } = await ownerInsurance(await requirePractitionerWithStudio());
  const { client } = await params;
  if (!isUuid(client)) notFound();
  const f = monthEndFilter(await searchParams, today);
  const claims = (await loadClaims(studio.id, { from: f.from, to: f.to, client })).filter((c) => c.status !== "closed");
  const bills = superbills(claims);
  if (bills.length > 0) {
    // Security: the printout is written to the insurance history before it is shown.
    const noted = await (await createClient()).rpc("insurance_note_use", { p_studio_id: studio.id, p_subject: "insurance_superbill", p_id: client, p_action: "opened" });
    if (noted.error || noted.data !== "saved") throw new Error("The superbill couldn't be recorded as opened");
  }
  const unfinished = claims.filter((c) => c.lines.length === 0 || c.missing.includes("codes") || c.missing.includes("diagnosis")).length;
  return (
    <div className="flex flex-col gap-6 text-fg">
      <style>{PRINT_CSS + PAGE_CSS}</style>
      <div data-print-hide className="flex flex-col gap-4">
        <Link href={`/clients/${client}?tab=insurance`} className="inline-flex min-h-[44px] w-fit items-center text-sm text-fg-muted underline underline-offset-4">Back to client insurance</Link>
        {bills.length === 0 && <h1 className="text-2xl font-semibold tracking-tight">Superbill</h1>}
        <PendingGetForm action={`/insurance/superbill/${client}`} className="flex flex-wrap items-end gap-3" aria-label="Superbill dates">
          <FieldLabel label="From"><input type="date" name="from" required defaultValue={f.from} max={today} className={fieldControlClass({ fullWidth: false })} /></FieldLabel>
          <FieldLabel label="To"><input type="date" name="to" required defaultValue={f.to} className={fieldControlClass({ fullWidth: false })} /></FieldLabel>
          <PendingSubmit className={buttonClasses({ variant: "secondary" })}>Show</PendingSubmit>
          {bills.length > 0 && <PrintButton />}
        </PendingGetForm>
        {unfinished > 0 && <p role="status" className="text-sm text-warning-fg">{unfinished === 1 ? "1 visit has no code or diagnosis yet." : `${unfinished} visits have no code or diagnosis yet.`} Fill it in on the claim before you give this to the client.</p>}
      </div>
      {bills.length === 0 && <EmptyState title="No claims in these dates" description="A superbill is made from the claims you prepared for this client." />}
      {bills.map((b) => {
        const m = (n: number) => moneyLabel(n, b.currency);
        return (
          <article key={b.key} data-superbill className="flex flex-col gap-5 rounded-lg border border-line bg-surface p-5 text-sm sm:p-8 print:rounded-none print:border-0 print:p-0" aria-label={`Superbill, ${b.payer}`}>
            <header data-statement-header className="grid gap-5 border-b border-line pb-5 sm:grid-cols-2 print:grid-cols-2">
              <div><h1 className="text-2xl font-semibold tracking-tight">Superbill</h1><p>{b.from === b.to ? formatLocalDateLabel(b.from) : `${formatLocalDateLabel(b.from)} to ${formatLocalDateLabel(b.to)}`}</p><p className="text-fg-muted">Prepared {formatLocalDateLabel(today)}</p></div>
              <div>{b.practice.map((x, i) => <p key={x} className={i === 0 ? "font-semibold" : "break-words"}>{x}</p>)}</div>
              <div><h2 className="font-semibold">Client</h2>{b.client.map((x) => <p key={x} className="break-words">{x}</p>)}</div>
              <div><h2 className="font-semibold">Practitioner</h2>{b.practitioner.map((x) => <p key={x} className="break-words">{x}</p>)}</div>
            </header>
            {b.diagnoses.length > 0 && <section><h2 className="font-semibold">Diagnosis, as recorded</h2>{b.diagnoses.map((x) => <p key={x}>{x}</p>)}</section>}
            <table className="w-full">
              <caption className="sr-only">Services</caption>
              <thead><tr className="border-b border-line text-left"><th scope="col" className="py-2 pr-3">Date</th><th scope="col" className="py-2 pr-3">Service</th><th scope="col" className="py-2 text-right">Charge</th></tr></thead>
              <tbody className="divide-y divide-line">{b.visits.map((v) => (
                <tr key={v.id} className="align-top"><td className="py-3 pr-3 whitespace-nowrap">{formatLocalDateLabel(v.on)}</td>
                  <td className="py-3 pr-3">{v.lines.length > 0 ? v.lines.map((l, i) => <span key={i} className="block">{lineText(l)}</span>) : <span className="block">No code recorded</span>}{v.detail && <span className="block text-fg-muted">{v.detail}</span>}</td>
                  <td className="py-3 text-right tabular-nums">{m(v.charge)}</td></tr>))}</tbody>
            </table>
            <dl className="ml-auto w-full max-w-sm">
              {([["Charges", b.total.charge], ["Paid by the client", b.total.client], ["Paid by insurance", b.total.insurer], ["Adjustments", b.total.writtenOff]] as const).filter(([k, v]) => v > 0 || k === "Charges" || k === "Paid by the client").map(([k, v]) => <div key={k} className="flex justify-between py-1"><dt>{k}</dt><dd className="tabular-nums">{m(v)}</dd></div>)}
              <div className="flex justify-between border-t border-line pt-2 font-semibold"><dt>Balance</dt><dd className="tabular-nums" data-testid="superbill-balance">{m(b.total.open)}</dd></div>
            </dl>
            <p className="text-fg-muted">This lists services provided and payments received. It isn&apos;t a claim, and it doesn&apos;t promise that an insurer will pay.</p>
          </article>
        );
      })}
    </div>
  );
}
