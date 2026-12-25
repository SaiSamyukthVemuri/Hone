import { balanceOwingText, PART_PAID_LABEL } from "@/lib/billing/part-paid";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { saleTaxBreakdown, type AppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate";

export type VisitState = { done: boolean; label: string };

export type VisitStates = {
  appointment: VisitState | null;
  chart: VisitState;
  payment: VisitState | null;
};

const SETTLED = new Set(["Paid", "Waived", "No payment due"]);

function appointmentState(status: string | null): VisitState | null {
  if (status === null) return null;
  if (status === "completed") return { done: true, label: "Completed" };
  if (status === "cancelled") return { done: false, label: "Cancelled" };
  if (status === "no_show") return { done: false, label: "No-show" };
  return { done: false, label: "Not completed" };
}

export function visitStates(input: {
  appointmentStatus: string | null;
  chartedCount: number;
  chartComplete?: boolean;
  chartUnit: "block" | "entry";
  paymentBadge: string | null;
  amountDue: string | null;
  partOwedCents?: number | null;
}): VisitStates {
  const n = input.chartedCount;
  const unit = n === 1 ? input.chartUnit : input.chartUnit === "entry" ? "entries" : "blocks";
  const badge = input.paymentBadge;
  return {
    appointment: appointmentState(input.appointmentStatus),
    chart: input.chartComplete === true ? { done: true, label: `Chart complete · ${n} ${unit}` }
      : input.chartComplete === false && n > 0 ? { done: false, label: `Chart open · ${n} ${unit}` }
      : n > 0 ? { done: true, label: `Charted · ${n} ${unit}` } : { done: false, label: "Not charted yet" },
    payment: badge === null ? null
      : badge === "Payment due" && input.amountDue ? { done: false, label: `Due · ${input.amountDue}` }
      : badge === PART_PAID_LABEL && input.partOwedCents ? { done: false, label: `${badge} · ${balanceOwingText(input.partOwedCents)}` }
      : { done: SETTLED.has(badge), label: badge },
  };
}

export type PaymentDueSummary = {
  total: string;
  subtotal: string | null;
  tax: { label: string; amount: string } | null;
};

// Constraint: the same tax arithmetic as checkout (saleTaxBreakdown), so the chart never shows a different amount.
export function paymentDueSummary(input:
  | { subtotalCents: number; saleTax: AppointmentSaleTax | null; currency: PaymentCurrency }
  | { billedOwedCents: number; currency: PaymentCurrency },
): PaymentDueSummary | null {
  const money = (cents: number) => formatMoney(cents, input.currency);
  if ("billedOwedCents" in input) {
    return input.billedOwedCents > 0 ? { total: money(input.billedOwedCents), subtotal: null, tax: null } : null;
  }
  if (input.subtotalCents <= 0 || input.saleTax?.kind === "refused") return null;
  const b = saleTaxBreakdown(input.subtotalCents, input.saleTax ?? { kind: "off" });
  if (b.label === null || b.taxCents === 0) return { total: money(b.totalCents), subtotal: null, tax: null };
  return { total: money(b.totalCents), subtotal: money(b.subtotalCents), tax: { label: b.label, amount: money(b.taxCents) } };
}
