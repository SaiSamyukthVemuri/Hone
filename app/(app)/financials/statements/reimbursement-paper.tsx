"use client";

import { useState } from "react";

import { PendingLink } from "@/components/pending-link";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";
import { receiptProviders, receiptTaxRegistrations, receiptTotals, type ReimbursementVisit } from "@/lib/finance/reimbursement-receipt";
import type { ReimbursementRead } from "@/lib/finance/reimbursement-receipt-read";
import { formatLocalDate } from "@/lib/finance/statement-document";
import { formatStatementMoney, splitCurrency } from "@/lib/finance/statement-money";

const CHECK = "size-5 accent-accent";

function paymentText(v: ReimbursementVisit, amount: (cents: number) => string): string[] {
  const out = v.payments.map((p) => `${p.label} ${amount(p.cents)}`);
  if (v.refundedCents > 0) out.push(`Refunded ${amount(v.refundedCents)}`);
  if (v.waivedCents > 0) out.push(`Waived by the studio ${amount(v.waivedCents)}`);
  if (v.earlierRefundCents > 0) out.push(`Another card payment of ${amount(v.earlierRefundCents)} was refunded in full and is not counted`);
  if (v.taxCents !== null && v.taxCents > 0) out.push(`Includes ${amount(v.taxCents)} tax`);
  return out;
}

function practitionerText(v: ReimbursementVisit): string {
  return v.practitioners.flatMap((p) => p.name ?? []).join(", ") || "Practitioner name not recorded";
}

function bookedText(v: ReimbursementVisit): string {
  if (!v.bookedMinutes || new RegExp(`(?<![\\d.])${v.bookedMinutes}[\\s-]*min`, "i").test(v.serviceName)) return "";
  return `, ${v.bookedMinutes} min booked`;
}

export function ReimbursementPaper({ result }: { result: ReimbursementRead }) {
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [licences, setLicences] = useState<Readonly<Record<string, string>>>({});
  const [memberNumber, setMemberNumber] = useState("");
  const [withBirthDate, setWithBirthDate] = useState(false);
  // Constraint: it stays mounted with nothing to show, so typed details survive a change of dates.
  if (!result.ok || result.receipt.visits.length === 0) return null;

  const { receipt, currency } = result;
  const amount = (cents: number) => splitCurrency(formatStatementMoney(cents, currency)).amount;
  const chosen = receipt.visits.filter((v) => !skipped.has(v.appointmentId));
  const totals = receiptTotals(chosen);
  const providers = receiptProviders(chosen);
  const registrations = receiptTaxRegistrations(chosen);
  const { studio, client } = receipt;
  const toggle = (id: string) => setSkipped((now) => {
    const next = new Set(now);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  return (
    <div className="space-y-6">
      <div data-print-hide>
        <Panel title="Details an insurer may ask for" aside="Optional">
          <p className="text-sm text-fg-muted">These are printed on this receipt only. Hone does not save them.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {receiptProviders(receipt.visits).map((p) => (
              <FieldLabel key={p.id} label={`Licence or registration number, ${p.name}`}>
                <input type="text" autoComplete="off" maxLength={60} value={licences[p.id] ?? ""} onChange={(e) => setLicences((now) => ({ ...now, [p.id]: e.target.value }))} className={fieldControlClass()} />
              </FieldLabel>
            ))}
            <FieldLabel label="Client's plan or member number">
              <input type="text" autoComplete="off" maxLength={60} value={memberNumber} onChange={(e) => setMemberNumber(e.target.value)} className={fieldControlClass()} />
            </FieldLabel>
          </div>
          {client.dateOfBirth ? (
            <label className="flex min-h-[44px] items-center gap-3 text-sm">
              <input type="checkbox" checked={withBirthDate} onChange={(e) => setWithBirthDate(e.target.checked)} className={CHECK} />
              Show the client&apos;s date of birth
            </label>
          ) : null}
          {studio.address ? null : (
            <p className="text-sm text-fg-muted">
              Your studio address is missing. <PendingLink href="/settings/studio/details" className="inline-flex min-h-[44px] items-center underline underline-offset-4">Add it in Settings</PendingLink>
            </p>
          )}
        </Panel>
      </div>

      <article aria-label="Itemized treatment receipt" className="space-y-5 rounded-xl border border-line bg-surface p-4 text-sm sm:p-8 print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <header data-statement-header className="grid gap-5 border-b border-line pb-5 sm:grid-cols-2">
          <div className="space-y-1">
            <h2 className="text-2xl font-semibold tracking-tight">Itemized treatment receipt</h2>
            <p>{formatLocalDate(receipt.range.startLocal)} to {formatLocalDate(receipt.range.endLocalInclusive)}</p>
            <p className="text-fg-muted">Prepared {formatLocalDate(receipt.preparedOn)}</p>
          </div>
          <div className="space-y-1">
            <p className="font-semibold">{studio.name}</p>
            {studio.legalName && studio.legalName !== studio.name ? <p>{studio.legalName}</p> : null}
            {studio.address ? <p className="whitespace-pre-line">{studio.address}</p> : null}
            {studio.contactEmail ? <p className="break-words">{studio.contactEmail}</p> : null}
            {registrations.length > 0 ? <p className="break-words">Tax registration: {registrations.join(", ")}</p> : null}
          </div>
          <dl className="space-y-1">
            <div><dt className="inline text-fg-muted">Client: </dt><dd className="inline font-semibold">{client.documentName}</dd></div>
            {withBirthDate && client.dateOfBirth ? <div><dt className="inline text-fg-muted">Date of birth: </dt><dd className="inline">{formatLocalDate(client.dateOfBirth)}</dd></div> : null}
            {memberNumber.trim() ? <div><dt className="inline text-fg-muted">Plan or member number: </dt><dd className="inline break-words">{memberNumber.trim()}</dd></div> : null}
          </dl>
          {providers.length > 0 ? (
            <ul aria-label="Practitioners" className="space-y-1">
              {providers.map((p) => (
                <li key={p.id}>
                  {p.name}
                  {licences[p.id]?.trim() ? <span className="block break-words text-fg-muted">Licence or registration number: {licences[p.id].trim()}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </header>

        <table className="w-full">
          <caption className="sr-only">Paid visits for {client.documentName}</caption>
          <thead>
            <tr className="text-left font-semibold">
              <th scope="col" data-print-hide className="w-11 py-2"><span className="sr-only">On the receipt</span></th>
              <th scope="col" className="py-2 pr-3">Date</th>
              <th scope="col" className="py-2 pr-3">Treatment</th>
              <th scope="col" className="py-2 text-right">Paid</th>
            </tr>
          </thead>
          <tbody>
            {receipt.visits.map((v) => {
              const off = skipped.has(v.appointmentId);
              const date = formatLocalDate(v.localDate);
              return (
                <tr key={v.appointmentId} {...(off ? { "data-print-hide": true } : {})} className={off ? "border-t border-line align-top text-fg-muted line-through" : "border-t border-line align-top"}>
                  <td data-print-hide className="py-1">
                    <label className="flex size-11 items-center">
                      <input type="checkbox" checked={!off} onChange={() => toggle(v.appointmentId)} aria-label={`Put ${v.serviceName} on ${date} on the receipt`} className={CHECK} />
                    </label>
                  </td>
                  <td className="py-3 pr-3"><span className="block min-w-14 sm:whitespace-nowrap">{date}</span></td>
                  <td className="py-3 pr-3">
                    <span className="block font-medium">{v.serviceName}{bookedText(v)}</span>
                    <span className="block text-fg-muted">{practitionerText(v)}</span>
                    {v.practitioners.length > 1 ? <span data-print-hide className="block">The charts for this visit name more than one practitioner. Check them before you print.</span> : null}
                    {paymentText(v, amount).map((line, i) => <span key={i} className="block text-fg-muted">{line}</span>)}
                  </td>
                  <td className="py-3 text-right tabular-nums">{amount(v.paidCents)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-t border-line-strong pt-3" aria-live="polite">
          <p className="font-semibold">Total paid, {chosen.length} {chosen.length === 1 ? "visit" : "visits"}</p>
          <p data-testid="reimbursement-total" className="text-xl font-semibold tabular-nums">{formatStatementMoney(totals.paidCents, currency)}</p>
          {totals.taxCents !== null && totals.taxCents > 0 ? <p className="w-full text-right text-fg-muted">Includes {amount(totals.taxCents)} tax</p> : null}
        </div>

        <div className="space-y-1 text-xs text-fg-muted">
          <p>Amounts are what the client paid, less any refund. Tax is shown only where it could be matched to the payment.</p>
          <p>This is a receipt, not an insurance claim. The insurer decides what it will pay.</p>
        </div>
        <div className="hidden grid-cols-2 gap-8 pt-10 print:grid">
          <p className="border-t border-line-strong pt-1">Signed for {studio.name}</p>
          <p className="border-t border-line-strong pt-1">Date</p>
        </div>
      </article>

      <div data-print-hide className="flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={chosen.length === 0} onClick={() => window.print()}>Print or save as PDF</Button>
        {chosen.length === 0 ? <p role="status" className="text-sm text-fg-muted">Tick at least one visit.</p> : null}
      </div>
    </div>
  );
}
