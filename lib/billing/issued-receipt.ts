import { localDateString } from "@/lib/booking/tz";
import { buildReceiptDocument, formatReceiptAmount, type ExternallyCollectedMethod, type ReceiptDetailRow, type ReceiptDocument } from "@/lib/billing/receipt-document";
import { withRecordedCardRefunds, type CardReceiptRefundEvidence } from "@/lib/billing/receipt-refunds";
import { displayTaxLabel } from "@/lib/billing/tax/tax-label";
import { clientCommunicationName } from "@/lib/clients/identity";
import { studioClientContactEmail } from "@/lib/email/studio-identity";
import { chargeReasonLabel } from "@/lib/email/templates/payment-receipt";

export const RECORDED_RECEIPT_SOURCES = ["settlement", "visit_external_payment"] as const;
export type RecordedReceiptSource = (typeof RECORDED_RECEIPT_SOURCES)[number];
export type ReceiptSource = RecordedReceiptSource | "charge_attempt";
export type ReceiptReference = { source: ReceiptSource; id: string };
export type RecordedReceiptMethod = ExternallyCollectedMethod | "waived";

const STATES = ["current", "corrected", "undone"] as const;
type ReceiptState = (typeof STATES)[number];

type Snapshot = {
  currency: "cad" | "usd";
  amountCents: number;
  feeCents: number | null;
  paidAt: Date;
  visitTotalCents: number | null;
  tax: { subtotalCents: number; taxCents: number; registration: string | null; lines: Array<{ label: string; rateMilliPct: number; taxCents: number }> } | null;
  appointmentStartsAt: Date | null;
  serviceName: string | null;
  clientName: string;
  clientLegalName: string | null;
  studio: { name: string; business: string | null; contactEmail: string | null; timezone: string };
};

type Refund = { id: string; currency: string; amount_cents: number; status: string; reversed_tax_cents: number | null };

type Payment =
  | { method: "card"; card: { reason: string | null; livemode: boolean; last4: string | null }; charge: Charge }
  | { method: RecordedReceiptMethod };

type Charge = Omit<CardReceiptRefundEvidence, "amount_cents" | "currency"> & {
  stripe_payment_intent_id: string;
  stripe_charge_id: string | null;
  under_review: boolean;
};

export type IssuedReceipt = ReceiptReference & { number: string; snapshot: Snapshot; payment: Payment; state: ReceiptState; refunds: Refund[] };

export const RECEIPT_METHOD_LABEL: Record<RecordedReceiptMethod | "card", string> = {
  card: "Card",
  paid_cash: "Cash",
  paid_e_transfer: "E-transfer",
  paid_other_external: "Other",
  waived: "Fee waiver",
};

export function isRecordedReceiptSource(value: unknown): value is RecordedReceiptSource {
  return RECORDED_RECEIPT_SOURCES.some((source) => source === value);
}

export function receiptKey({ source, id }: ReceiptReference): string {
  return `${source}:${id.toLowerCase()}`;
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : null);
const cents = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const text = (value: unknown): string | null => (typeof value === "string" && value.replace(/\s+/g, " ").trim()) || null;
const time = (value: unknown): Date | null => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value) : null);

function parseTax(raw: Json, totalCents: number): Snapshot["tax"] | undefined {
  const { subtotal_cents, tax_cents } = raw;
  if (subtotal_cents === null && tax_cents === null) return null;
  if (!cents(subtotal_cents) || !cents(tax_cents) || subtotal_cents + tax_cents !== totalCents || !Array.isArray(raw.tax_lines)) return undefined;
  const lines = [];
  for (const line of raw.tax_lines.map(record)) {
    const label = text(line?.label);
    if (!line || !label || !cents(line.rate_milli_pct) || !cents(line.tax_cents)) return undefined;
    lines.push({ label, rateMilliPct: line.rate_milli_pct, taxCents: line.tax_cents });
  }
  const registration = typeof raw.tax_registration === "string" && raw.tax_registration.length <= 50 && !/\p{Cc}/u.test(raw.tax_registration)
    ? raw.tax_registration : null;
  return { subtotalCents: subtotal_cents, taxCents: tax_cents, registration: tax_cents > 0 ? registration : null, lines };
}

function parseSnapshot(raw: Json): Snapshot | null {
  const studio = record(raw.studio);
  const paidAt = time(raw.paid_at);
  const clientName = text(raw.client_name);
  const studioName = text(studio?.name);
  const timezone = text(studio?.timezone);
  const visitTotalCents = raw.visit_total_cents ?? null;
  const feeCents = raw.fee_cents ?? null;
  if (raw.v !== "1" || (raw.currency !== "cad" && raw.currency !== "usd") || !cents(raw.amount_cents) || raw.amount_cents === 0
    || !paidAt || !studio || !clientName || !studioName || !timezone
    || (visitTotalCents !== null && !cents(visitTotalCents)) || (feeCents !== null && !cents(feeCents))) return null;
  const tax = parseTax(raw, visitTotalCents ?? raw.amount_cents);
  if (tax === undefined) return null;
  return {
    currency: raw.currency,
    amountCents: raw.amount_cents,
    feeCents,
    paidAt,
    visitTotalCents,
    tax,
    appointmentStartsAt: time(raw.appointment_starts_at),
    serviceName: text(raw.service_name),
    clientName: clientCommunicationName({ name: clientName, preferred_name: text(raw.client_preferred_name) }),
    clientLegalName: text(raw.client_legal_name),
    studio: {
      name: studioName,
      business: [text(studio.legal_entity_name), text(studio.address)].filter(Boolean).join(", ") || null,
      contactEmail: studioClientContactEmail({
        postcare_contact_email: text(studio.postcare_contact_email),
        owner_email: text(studio.owner_email),
      }),
      timezone,
    },
  };
}

function parsePayment(source: ReceiptSource, snapshot: Json, live: Json): Payment | null {
  if (source === "charge_attempt") {
    const card = record(snapshot.card);
    const charge = record(live.charge);
    if (snapshot.method !== "card" || typeof card?.livemode !== "boolean" || !text(charge?.stripe_payment_intent_id)
      || typeof charge?.under_review !== "boolean") return null;
    return { method: "card", card: { reason: text(card.reason), livemode: card.livemode, last4: text(card.last4) }, charge: charge as Charge };
  }
  const { method } = snapshot;
  if (method === "paid_cash" || method === "paid_e_transfer" || method === "paid_other_external") return { method };
  return method === "waived" && source === "settlement" ? { method } : null;
}

export function parseIssuedReceipt(raw: unknown): IssuedReceipt | null {
  const row = record(raw);
  const frozen = record(row?.snapshot);
  const live = record(row?.live);
  const source = row?.source === "charge_attempt" || isRecordedReceiptSource(row?.source) ? row?.source : null;
  const state = STATES.find((known) => known === live?.state);
  if (!row || !frozen || !live || !source || !state || !text(row.payment_id) || !cents(row.receipt_number) || row.receipt_number < 1
    || !Array.isArray(live.refunds)) return null;
  const snapshot = parseSnapshot(frozen);
  const payment = parsePayment(source, frozen, live);
  if (!snapshot || !payment) return null;
  return {
    source: source as ReceiptSource,
    id: row.payment_id as string,
    number: String(row.receipt_number).padStart(6, "0"),
    snapshot,
    payment,
    state,
    refunds: live.refunds as Refund[],
  };
}

const row = (label: string, value: string, monospace = false): ReceiptDetailRow => ({ label, value, monospace });
const localDate = (date: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { dateStyle: "long", timeZone }).format(date);

export function buildIssuedReceiptDocument(receipt: IssuedReceipt): ReceiptDocument | null {
  const { snapshot, payment } = receipt;
  const document = payment.method === "card" ? cardDocument(receipt, payment) : recordedDocument(receipt, payment.method);
  if (!document) return null;
  const { studio, clientLegalName, serviceName, appointmentStartsAt } = snapshot;
  return {
    ...document,
    detailRows: [
      row("Receipt number", receipt.number, true),
      row("Studio", studio.name),
      ...(studio.business ? [row("Business", studio.business)] : []),
      ...(clientLegalName ? [row("Client", clientLegalName)] : []),
      ...(serviceName ? [row("Service", serviceName)] : []),
      ...(appointmentStartsAt ? [row("Appointment date", localDate(appointmentStartsAt, studio.timezone))] : []),
      ...document.detailRows,
    ],
  };
}

function taxLineRows(tax: NonNullable<Snapshot["tax"]>, money: (cents: number) => string): ReceiptDetailRow[] {
  return tax.lines.map((line) => row(`${displayTaxLabel(line.label)} (${line.rateMilliPct / 1000}%)`, money(line.taxCents)));
}

function cardDocument({ snapshot, refunds }: IssuedReceipt, { card, charge }: Extract<Payment, { method: "card" }>): ReceiptDocument {
  const { studio, tax, visitTotalCents, currency } = snapshot;
  const money = (value: number) => formatReceiptAmount(value, currency);
  const base = buildReceiptDocument({
    studioName: studio.name,
    studioContactEmail: studio.contactEmail,
    clientName: snapshot.clientName,
    reasonLabel: chargeReasonLabel(card.reason),
    amountCents: snapshot.amountCents,
    currencyCode: currency,
    paidAt: snapshot.paidAt,
    livemode: card.livemode,
    settlement: { kind: "card", last4: card.last4, stripePaymentIntentId: charge.stripe_payment_intent_id, stripeChargeId: charge.stripe_charge_id },
  });
  const visit = visitTotalCents !== null;
  const detailRows = base.detailRows.filter((item) => item.label !== "Studio");
  if (tax) {
    if (visit) detailRows.push(row("Original visit total", money(visitTotalCents)));
    detailRows.push(
      row(visit ? "Visit subtotal" : "Subtotal", money(tax.subtotalCents)),
      row(visit ? "Visit tax" : "Tax", money(tax.taxCents)),
      ...taxLineRows(tax, money),
      ...(tax.registration ? [row("Tax registration", tax.registration)] : []),
    );
  }
  const document = {
    ...base,
    detailRows,
    taxDisclaimer: !tax ? base.taxDisclaimer
      : visit ? "Tax figures apply to the original visit bill as a whole." : "The tax shown is from the original charge record.",
  };
  return withRecordedCardRefunds(document, { ...charge, amount_cents: snapshot.amountCents, currency }, refunds, charge.under_review);
}

type Facts = { lead: string; rows: ReceiptDetailRow[]; taxNote: string };

function recordedDocument({ snapshot, state, refunds }: IssuedReceipt, method: RecordedReceiptMethod): ReceiptDocument | null {
  const { studio, paidAt } = snapshot;
  const waived = method === "waived";
  const title = waived ? "Fee waiver confirmation" : "Payment receipt";
  const heading = state === "current" ? title : `${title} (no longer valid)`;
  const money = (value: number) => formatReceiptAmount(value, snapshot.currency);
  const facts = state !== "current" ? withdrawnFacts(snapshot, waived, state, money)
    : waived ? waiverFacts(snapshot, money) : paymentFacts(snapshot, refunds, money);
  if (!facts) return null;
  return {
    subject: `${heading} from ${studio.name}`,
    headline: heading,
    greeting: `Hi ${snapshot.clientName},`,
    lead: facts.lead,
    detailRows: [
      ...(waived ? [] : [row("Payment method", RECEIPT_METHOD_LABEL[method])]),
      row("Date", localDate(paidAt, studio.timezone)),
      ...facts.rows,
    ],
    contact: studio.contactEmail ? { studioName: studio.name, email: studio.contactEmail, line: `Questions? Contact ${studio.name} at ${studio.contactEmail}.` } : null,
    taxDisclaimer: facts.taxNote,
    supportLine: studio.contactEmail ? "" : `Contact ${studio.name} with questions about this ${waived ? "waiver" : "payment"}.`,
    platformNote: null,
    footer: studio.name,
    studioDisplayName: studio.name,
    pdfHeading: heading,
    pdfFooter: "Powered by Hone",
    issuedAt: paidAt,
    pdfTitle: heading,
    pdfFileName: `${title.toLowerCase().replaceAll(" ", "-")}-${localDateString(paidAt, studio.timezone)}.pdf`,
  };
}

function withdrawnFacts(snapshot: Snapshot, waived: boolean, state: Exclude<ReceiptState, "current">, money: (cents: number) => string): Facts {
  const change = state === "undone" ? "removed" : state;
  return {
    lead: `${snapshot.studio.name} later ${change} this ${waived ? "fee waiver. This confirmation" : "payment record. This receipt"} is no longer valid.`,
    rows: [row(waived ? "Waiver first recorded" : "Amount first recorded", money(snapshot.amountCents))],
    taxNote: "",
  };
}

// Constraint: a waiver is not a payment, so it never shows a payment method or an amount paid.
function waiverFacts({ amountCents, feeCents, studio }: Snapshot, money: (cents: number) => string): Facts {
  const fee = feeCents !== null && feeCents >= amountCents ? feeCents : amountCents;
  const remaining = fee - amountCents;
  return {
    lead: remaining > 0
      ? `${studio.name} has waived ${money(amountCents)} of your ${money(fee)} fee. The remaining balance is ${money(remaining)}.`
      : `${studio.name} has waived your ${money(amountCents)} fee. No payment is required.`,
    rows: [row("Original fee", money(fee)), row("Amount waived", money(amountCents)), row("Remaining balance", money(remaining))],
    taxNote: "",
  };
}

function paymentFacts({ amountCents, currency, tax, visitTotalCents, studio }: Snapshot, refunds: Refund[], money: (cents: number) => string): Facts | null {
  const partOfVisit = visitTotalCents !== null && visitTotalCents > amountCents;
  const rows: ReceiptDetailRow[] = [];
  if (tax) {
    rows.push(row(partOfVisit ? "Visit subtotal" : "Subtotal", money(tax.subtotalCents)),
      ...(tax.lines.length > 0 ? taxLineRows(tax, money) : [row("Tax", money(tax.taxCents))]));
  }
  if (partOfVisit) rows.push(row("Visit total", money(visitTotalCents)));
  rows.push(row("Amount paid", money(amountCents)));

  let lead = `Thank you for your payment of ${money(amountCents)} to ${studio.name}.`;
  if (partOfVisit) lead += ` This payment is toward a visit total of ${money(visitTotalCents)}.`;
  let refunded = 0;
  let taxReturned = 0;
  for (const refund of refunds) {
    const reversed = refund.reversed_tax_cents ?? 0;
    if (refund.currency !== currency || refund.status !== "succeeded" || !cents(refund.amount_cents) || refund.amount_cents === 0
      || !cents(reversed) || reversed > refund.amount_cents) return null;
    refunded += refund.amount_cents;
    taxReturned += reversed;
  }
  if (refunded > amountCents) return null;
  if (refunded > 0) {
    lead += refunded === amountCents ? " This payment was refunded in full." : ` ${money(refunded)} of this payment was refunded.`;
    rows.push(row("Refunded", money(refunded)));
    if (refunds.some((refund) => refund.reversed_tax_cents !== null)) {
      rows.push(row("Tax refunded", money(taxReturned) + (refunds.every((refund) => refund.reversed_tax_cents !== null) ? "" : " (where recorded)")));
    }
    rows.push(row("Paid after refund", money(amountCents - refunded)));
  }
  if (tax?.registration) rows.push(row("Tax registration", tax.registration));
  return { lead, rows, taxNote: tax && partOfVisit ? "The tax shown is for the whole visit, not only this payment." : "" };
}
