import { type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { classifyVisit } from "@/lib/finance/statement-document";
import { assembleClientInputs } from "@/lib/finance/statement-document-assemble";
import { COLLECTED_KINDS, treatmentMoney } from "@/lib/finance/statement";
import type { MoneyRows } from "@/lib/finance/statement-money-read";
import { detectAnomalies, type ReviewMonth } from "./anomalies";
import { acquisitionChannels } from "./cohorts";
import type { ReviewVisit } from "./history";

export type Money = { kept: number | null; net: number; refunds: number };

export function visitAmounts(visits: readonly ReviewVisit[], rows: MoneyRows, currency: PaymentCurrency, timezone: string, now: Date) {
  const data = assembleClientInputs({
    appointments: visits, studioCurrency: currency, timezone, nowIso: now.toISOString(),
    serviceNames: new Map(), practitionerNames: new Map(), ...rows,
  });
  const { rowsIn, rowsClassified, rowsWithoutAppointment } = data.statement.reconciliation;
  if (rowsWithoutAppointment || rowsIn !== rowsClassified) return null;
  const amounts = new Map<string, Money>();
  const completed = new Map(data.visits.filter(v => v.eligibility === "treatment").map(v => [v.appointmentId, v]));
  const ledger = new Map(data.statement.visits.map(v => [v.appointmentId, v.lines]));
  for (const v of visits) {
    const lines = ledger.get(v.id) ?? [];
    if (lines.some(l => ["unresolved", "unreadable", "other_currency"].includes(l.kind))) continue;
    const treatment = completed.get(v.id);
    if (treatment) {
      const visit = classifyVisit(treatment);
      if (visit.state === "unknown" && !visit.reasons.includes("refund_credit_unverified")) continue;
    }
    const money = treatmentMoney(lines);
    let net = 0;
    for (const line of lines) {
      if (COLLECTED_KINDS.includes(line.kind)) net += line.cents!;
      if (line.kind === "refunded_partial") net -= line.cents!;
    }
    const refunds = money.refundedCents + money.feeRefundedCents;
    if (!Number.isSafeInteger(net) || net < 0 || !Number.isSafeInteger(refunds)) continue;
    const kept = money.keptCents;
    amounts.set(v.id, { net, refunds, kept: kept !== null && kept >= 0 && Number.isSafeInteger(kept) ? kept : null });
  }
  return amounts;
}

export function reviewReport(
  months: readonly string[], today: string,
  scope: { relevant: readonly ReviewVisit[]; sourceIds: string[]; acquired: ReadonlyMap<string, string> },
  sources: ReadonlyMap<string, string | null> | null, amounts: ReadonlyMap<string, Money> | null,
) {
  const calendar = new Map(months.map(month => {
    const row: ReviewMonth = { month, bookings: 0, cancelled: 0, refundedCents: 0, collectedCents: 0 };
    return [month, row];
  }));
  const cohort = [];
  let uncertainMoney = 0;
  for (const v of scope.relevant) {
    const row = calendar.get(v.date.slice(0, 7));
    const money = amounts?.get(v.id);
    if (!money || (v.status === "completed" && money.kept === null)) uncertainMoney++;
    if (row) {
      row.bookings++;
      if (v.status === "cancelled") row.cancelled++;
      if (!money || v.status === "confirmed" || row.refundedCents === null || row.collectedCents === null) {
        row.refundedCents = row.collectedCents = null;
      } else {
        row.refundedCents += money.refunds;
        row.collectedCents += money.net;
      }
    }
    if (scope.acquired.has(v.clientId) && v.status === "completed") {
      cohort.push({ clientId: v.clientId, date: v.date, source: sources?.get(v.id) ?? null, keptCents: money?.kept ?? null });
    }
  }
  const completeSources = sources && scope.sourceIds.every(id => sources.has(id));
  return {
    uncertainMoney: amounts ? uncertainMoney : null,
    missingSource: completeSources ? scope.sourceIds.filter(id => !sources.get(id)?.trim()).length : null,
    channels: completeSources ? acquisitionChannels(cohort, months.at(-1)!, today) : null,
    changes: detectAnomalies([...calendar.values()]),
  };
}
