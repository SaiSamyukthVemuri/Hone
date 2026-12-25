import { COLLECTED_KINDS } from "@/lib/finance/statement";
import { FEE_REASON_COPY, isLocalDate, keptCents, type DocumentVisit, type StatementDocument } from "@/lib/finance/statement-document";
import { SHORT_METHOD_LABEL } from "@/lib/finance/statement-methods";
import { STATEMENTS_BASE } from "@/lib/finance/statement-screen";

export type ReimbursementRange = { startLocal: string; endLocalInclusive: string };
export type RangeResult = { ok: true; range: ReimbursementRange } | { ok: false; message: string };

export const RANGE_REFUSED = "Choose a first and last date. The last date cannot be before the first date or after today.";

export function resolveReimbursementRange(from: string | string[] | undefined, to: string | string[] | undefined, today: string): RangeResult {
  if (from === undefined && to === undefined) return { ok: true, range: { startLocal: `${today.slice(0, 4)}-01-01`, endLocalInclusive: today } };
  if (!isLocalDate(from) || !isLocalDate(to) || from > to || to > today) return { ok: false, message: RANGE_REFUSED };
  return { ok: true, range: { startLocal: from, endLocalInclusive: to } };
}

export function reimbursementReceiptHref(clientId: string, range?: ReimbursementRange): string {
  const base = `${STATEMENTS_BASE}/${encodeURIComponent(clientId)}/reimbursement`;
  return range ? `${base}?from=${range.startLocal}&to=${range.endLocalInclusive}` : base;
}

export type LeftOutReason = "not_confirmed" | "not_fully_paid" | "refunded" | "nothing_paid" | "no_service" | "includes_fee" | "insurer_paid";

export const LEFT_OUT_COPY: Record<LeftOutReason, string> = {
  not_confirmed: "Payment not confirmed",
  not_fully_paid: "Not fully paid",
  refunded: "Refunded",
  nothing_paid: "Nothing was paid",
  no_service: "No service recorded",
  includes_fee: "Includes a cancellation or no-show fee",
  insurer_paid: "An insurer already paid part of this visit. Use the superbill",
};

export type VisitSale = { totalCents: number; taxCents: number; registration: string | null };
export type ReceiptPractitioner = { id: string; name: string | null };
export type VisitRecord = { serviceName: string | null; practitioners: ReceiptPractitioner[] };

export type ReimbursementVisit = {
  appointmentId: string;
  localDate: string;
  serviceName: string;
  bookedMinutes: number | null;
  practitioners: ReceiptPractitioner[];
  payments: Array<{ label: string; cents: number }>;
  refundedCents: number;
  earlierRefundCents: number;
  waivedCents: number;
  paidCents: number;
  taxCents: number | null;
  taxRegistration: string | null;
};

export type ReimbursementStudio = { name: string; legalName: string | null; address: string | null; contactEmail: string | null };
export type ReimbursementClient = { id: string; documentName: string; dateOfBirth: string | null };

export type ReimbursementReceipt = {
  studio: ReimbursementStudio;
  client: ReimbursementClient;
  range: ReimbursementRange;
  preparedOn: string;
  visits: ReimbursementVisit[];
  leftOut: Array<{ appointmentId: string; localDate: string; why: string }>;
};

type RefundKind = "refunded_partial" | "refunded_card_session" | "refunded_card_fee";
const sumOf = (v: DocumentVisit, kind: RefundKind) => v.lines.reduce((n, l) => n + (l.kind === kind ? l.cents ?? 0 : 0), 0);
const treatmentRefundCents = (v: DocumentVisit) => v.refundedCents - sumOf(v, "refunded_card_fee");

function leaveOutReason(v: DocumentVisit, serviceName: string | null, insurerPaid: boolean): LeftOutReason | null {
  if (insurerPaid) return "insurer_paid";
  if (v.lines.some((l) => l.kind === "collected_card_fee")) return "includes_fee";
  if (treatmentRefundCents(v) > 0 && keptCents(v) <= 0 && v.reasons.every((r) => r === "refund_credit_unverified")) return "refunded";
  if (v.state === "unknown") return "not_confirmed";
  if (v.state === "confirmed_unpaid") return "not_fully_paid";
  if (v.state !== "paid" || keptCents(v) <= 0) return "nothing_paid";
  return serviceName === null ? "no_service" : null;
}

function includedTax(v: DocumentVisit, paidCents: number, sale: VisitSale | undefined): Pick<ReimbursementVisit, "taxCents" | "taxRegistration"> {
  if (!sale || treatmentRefundCents(v) > 0 || v.waivedCents > 0 || sale.totalCents !== paidCents) return { taxCents: null, taxRegistration: null };
  return { taxCents: sale.taxCents, taxRegistration: sale.taxCents > 0 ? sale.registration : null };
}

export function buildReimbursementReceipt(args: {
  document: Pick<StatementDocument, "visits" | "feeItems" | "preparedOn">;
  range: ReimbursementRange;
  studio: ReimbursementStudio;
  client: ReimbursementClient;
  records: ReadonlyMap<string, VisitRecord>;
  sales: ReadonlyMap<string, VisitSale>;
  insurerPaid?: ReadonlySet<string>;
}): ReimbursementReceipt {
  const visits: ReimbursementVisit[] = [];
  const leftOut: ReimbursementReceipt["leftOut"] = [];
  for (const v of args.document.visits) {
    const { serviceName = null, practitioners = [] } = args.records.get(v.appointmentId) ?? {};
    const reason = leaveOutReason(v, serviceName, args.insurerPaid?.has(v.appointmentId) ?? false);
    if (reason !== null || serviceName === null) {
      leftOut.push({ appointmentId: v.appointmentId, localDate: v.localDate, why: LEFT_OUT_COPY[reason ?? "no_service"] });
      continue;
    }
    const paidCents = keptCents(v);
    visits.push({
      appointmentId: v.appointmentId,
      localDate: v.localDate,
      serviceName,
      bookedMinutes: v.scheduledMinutes,
      practitioners,
      payments: v.lines.flatMap((l) => (COLLECTED_KINDS.includes(l.kind) && l.cents ? [{ label: SHORT_METHOD_LABEL[l.kind] ?? "Other", cents: l.cents }] : [])),
      refundedCents: sumOf(v, "refunded_partial"),
      earlierRefundCents: sumOf(v, "refunded_card_session"),
      waivedCents: v.waivedCents,
      paidCents,
      ...includedTax(v, paidCents, args.sales.get(v.appointmentId)),
    });
  }
  for (const f of args.document.feeItems) {
    if (f.paidCents > 0) leftOut.push({ appointmentId: f.appointmentId, localDate: f.localDate, why: FEE_REASON_COPY[f.reason] });
  }
  leftOut.sort((a, b) => a.localDate.localeCompare(b.localDate) || a.appointmentId.localeCompare(b.appointmentId));
  return { studio: args.studio, client: args.client, range: args.range, preparedOn: args.document.preparedOn, visits, leftOut };
}

export function receiptTotals(visits: readonly ReimbursementVisit[]): { paidCents: number; taxCents: number | null } {
  return {
    paidCents: visits.reduce((n, v) => n + v.paidCents, 0),
    taxCents: visits.length > 0 && visits.every((v) => v.taxCents !== null) ? visits.reduce((n, v) => n + (v.taxCents ?? 0), 0) : null,
  };
}

export function receiptProviders(visits: readonly ReimbursementVisit[]): Array<{ id: string; name: string }> {
  const byId = new Map<string, string>();
  for (const v of visits) for (const p of v.practitioners) if (p.name) byId.set(p.id, p.name);
  return [...byId].map(([id, name]) => ({ id, name }));
}

export function receiptTaxRegistrations(visits: readonly ReimbursementVisit[]): string[] {
  return [...new Set(visits.flatMap((v) => v.taxRegistration ?? []))];
}
