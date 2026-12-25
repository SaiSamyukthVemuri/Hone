import type { ReceiptDetailRow, ReceiptDocument } from "@/lib/billing/receipt-document";
import type { ReceiptSource } from "@/lib/billing/receipt-number";
import {
  buildRecordedPaymentReceiptDocument,
  formatReceiptDate,
  type RecordedPaymentDetails,
  type RecordedPaymentIdentity,
  type RecordedPaymentReference,
  type RecordedReceiptMethod,
  type RecordedReceiptState,
} from "@/lib/billing/recorded-payment-receipt";
import type { ReceiptTaxLine } from "@/lib/billing/receipt-tax-rows";
import { clientCommunicationName } from "@/lib/clients/identity";
import { studioClientContactEmail } from "@/lib/email/studio-identity";

export type ReceiptState = RecordedReceiptState;

export type ReceiptSnapshot = {
  source: ReceiptSource;
  method: RecordedReceiptMethod | "card";
  currency: "cad" | "usd";
  amountPaidCents: number;
  waivedCents: number | null;
  feeCents: number | null;
  paidAt: string;
  taxScope: "payment" | "visit_bill";
  bill: { id: string; totalCents: number; balance?: true } | null;
  insured?: true;
  subtotalCents: number | null;
  taxCents: number | null;
  taxDate: string | null;
  taxRegistration: string | null;
  taxLines: ReceiptTaxLine[];
  appointmentId: string | null;
  appointmentStartsAt: string | null;
  serviceName: string | null;
  clientId: string;
  clientName: string;
  clientPreferredName: string | null;
  clientLegalName: string | null;
  studio: {
    name: string;
    legalEntityName: string | null;
    address: string | null;
    postcareContactEmail: string | null;
    ownerEmail: string | null;
    timezone: string;
  };
};

export type IssuedRefund = RecordedPaymentDetails["refunds"][number];
export type IssuedReceipt = { number: string; snapshot: ReceiptSnapshot | null; state: ReceiptState; refunds?: IssuedRefund[] };

export function parseIssuedRefunds(raw: unknown, currency: string): IssuedRefund[] | null {
  if (!Array.isArray(raw)) return null;
  const refunds: IssuedRefund[] = [];
  for (const row of raw as Array<Record<string, unknown>>) {
    if (!text(row?.id) || !cents(row.amount_cents) || row.amount_cents === 0 || !time(row.confirmed_at) || row.currency !== currency
      || (row.reversed_tax_cents !== null && !cents(row.reversed_tax_cents))) return null;
    refunds.push({ id: row.id as string, amountCents: row.amount_cents, reversedTaxCents: (row.reversed_tax_cents as number | null) ?? null,
      confirmedAt: row.confirmed_at as string });
  }
  return refunds;
}

const SOURCES = new Set(["charge_attempt", "visit_external_payment", "settlement"]);
const METHODS = new Set(["card", "paid_cash", "paid_e_transfer", "paid_other_external", "waived"]);
const cents = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const time = (v: unknown): string | null => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null);

export function parseReceiptSnapshot(raw: unknown): ReceiptSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const studio = (r.studio ?? {}) as Record<string, unknown>;
  const bill = r.bill as Record<string, unknown> | null | undefined;
  const lines = Array.isArray(r.tax_lines) ? r.tax_lines : null;
  const paidAt = time(r.paid_at);
  const startsAt = time(r.appointment_starts_at);
  if (r.v !== "1" || !SOURCES.has(r.source as string) || !METHODS.has(r.method as string)
    || (r.currency !== "cad" && r.currency !== "usd") || !cents(r.amount_paid_cents) || !paidAt
    || (r.source !== "charge_attempt" && (!startsAt || !text(r.appointment_id))) || !text(r.client_id) || !text(r.client_name) || !text(studio.name) || !text(studio.timezone)
    || !lines) return null;
  const taxLines: ReceiptTaxLine[] = [];
  for (const line of lines as Array<Record<string, unknown>>) {
    if (!text(line?.label) || !cents(line.rate_milli_pct) || !cents(line.tax_cents)) return null;
    taxLines.push({ label: line.label as string, rateMilliPct: line.rate_milli_pct as number, taxCents: line.tax_cents as number });
  }
  const taxCents = cents(r.tax_cents) ? r.tax_cents : null;
  // Constraint: 0461 revised bills have scalar tax and no lines; lines that exist must add up.
  if (taxCents && taxLines.length > 0 && taxLines.reduce((sum, line) => sum + line.taxCents, 0) !== taxCents) return null;
  return {
    source: r.source as ReceiptSource,
    method: r.method as ReceiptSnapshot["method"],
    currency: r.currency,
    amountPaidCents: r.amount_paid_cents,
    waivedCents: cents(r.waived_cents) ? r.waived_cents : null,
    feeCents: cents(r.fee_cents) ? r.fee_cents : null,
    paidAt,
    taxScope: r.tax_scope === "visit_bill" ? "visit_bill" : "payment",
    bill: bill && text(bill.id) && cents(bill.total_cents) ? { id: bill.id as string, totalCents: bill.total_cents as number, ...(cents(bill.earlier_paid_cents) && bill.earlier_paid_cents > 0 ? { balance: true as const } : {}) } : null,
    subtotalCents: cents(r.subtotal_cents) ? r.subtotal_cents : null,
    taxCents,
    taxDate: text(r.tax_date),
    taxRegistration: text(r.tax_registration),
    taxLines,
    appointmentId: text(r.appointment_id),
    appointmentStartsAt: startsAt,
    serviceName: text(r.service_name),
    clientId: r.client_id as string,
    clientName: r.client_name as string,
    clientPreferredName: text(r.client_preferred_name),
    clientLegalName: text(r.client_legal_name),
    studio: {
      name: studio.name as string,
      legalEntityName: text(studio.legal_entity_name),
      address: text(studio.address),
      postcareContactEmail: text(studio.postcare_contact_email),
      ownerEmail: text(studio.owner_email),
      timezone: studio.timezone as string,
    },
  };
}

export const namesBalance = (s: ReceiptSnapshot): boolean => s.bill?.balance === true || (s.method === "waived" && (s.feeCents ?? 0) > (s.waivedCents ?? 0));

export function frozenRecordedPayment(
  reference: RecordedPaymentReference,
  snapshot: ReceiptSnapshot,
  live: Pick<RecordedPaymentDetails, "refunds" | "refundedCents"> | null,
): RecordedPaymentDetails {
  const method = snapshot.method === "card" ? "paid_other_external" : snapshot.method;
  const amountCents = method === "waived" ? (snapshot.waivedCents ?? 0) : snapshot.amountPaidCents;
  const refunds = live?.refunds ?? [];
  const refundedCents = live?.refundedCents ?? 0;
  return {
    ...reference,
    appointmentId: snapshot.appointmentId ?? "",
    method,
    amountCents,
    currency: snapshot.currency,
    recordedAt: snapshot.paidAt,
    confirmedAt: null,
    serviceName: snapshot.serviceName,
    tax: snapshot.taxCents !== null && snapshot.subtotalCents !== null && snapshot.taxDate
      ? { registration: snapshot.taxRegistration, subtotalCents: snapshot.subtotalCents, taxCents: snapshot.taxCents,
          taxDate: snapshot.taxDate, lines: snapshot.taxLines }
      : null,
    originalFeeCents: snapshot.feeCents,
    visitBill: snapshot.bill,
    ...(snapshot.insured ? { insured: true as const } : {}),
    refunds,
    refundedCents,
    netCents: Math.max(0, amountCents - refundedCents),
  };
}

export function frozenIdentity(snapshot: ReceiptSnapshot): RecordedPaymentIdentity {
  return {
    studioName: snapshot.studio.name,
    studioContactEmail: studioClientContactEmail({
      postcare_contact_email: snapshot.studio.postcareContactEmail,
      owner_email: snapshot.studio.ownerEmail,
    }),
    clientName: clientCommunicationName({ name: snapshot.clientName, preferred_name: snapshot.clientPreferredName }),
    documentClientName: snapshot.clientLegalName,
    timezone: snapshot.studio.timezone,
  };
}

const ADJUSTMENT: Record<Exclude<ReceiptState, "current">, string> = {
  voided: "This was later voided by the studio.",
  superseded: "This was later corrected by the studio.",
};

export function withFrozenFacts(document: ReceiptDocument, snapshot: ReceiptSnapshot | null, state: ReceiptState): ReceiptDocument {
  if (!snapshot) return document;
  const rows: ReceiptDetailRow[] = [...document.detailRows];
  if (snapshot.appointmentStartsAt) {
    const date = formatReceiptDate(new Date(snapshot.appointmentStartsAt), snapshot.studio.timezone);
    const after = rows.findIndex((row) => row.label === "Service");
    rows.splice(after >= 0 ? after + 1 : Math.min(rows.length, 1), 0, { label: "Appointment date", value: date, monospace: false });
  }
  const business = [snapshot.studio.legalEntityName, snapshot.studio.address].filter((part): part is string => Boolean(part));
  if (business.length) rows.splice(1, 0, { label: "Business", value: business.join(", "), monospace: false });
  if (snapshot.taxRegistration && (snapshot.taxCents ?? 0) > 0 && !rows.some((row) => /registration/i.test(row.label))) {
    rows.push({ label: "Tax registration", value: snapshot.taxRegistration, monospace: false });
  }
  if (state !== "current") rows.push({ label: "Adjustment", value: ADJUSTMENT[state], monospace: false });
  return { ...document, detailRows: rows };
}

export function buildIssuedRecordedReceipt(
  reference: RecordedPaymentReference,
  issued: IssuedReceipt,
  live: RecordedPaymentDetails | null,
  liveIdentity: RecordedPaymentIdentity | null,
): ReceiptDocument | null {
  const details = issued.snapshot ? frozenRecordedPayment(reference, issued.snapshot, live) : live;
  const identity = issued.snapshot ? frozenIdentity(issued.snapshot) : liveIdentity;
  if (!details || !identity) return null;
  return withFrozenFacts(buildRecordedPaymentReceiptDocument(details, identity, issued.number, issued.state), issued.snapshot, issued.state);
}
