import { buildReceiptDocument, formatReceiptAmount, formatReceiptTimestamp, type ExternallyCollectedMethod, type ReceiptDetailRow, type ReceiptDocument } from "@/lib/billing/receipt-document";
import { printableReceiptText, wholeReceiptText } from "@/lib/billing/receipt-fonts";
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
  clientName: string | null;
  clientLegalName: string | null;
  studio: { name: string; address: string | null; contactEmail: string | null; timezone: string };
};

type Refund = { id: string; currency: string; amount_cents: number; status: string; reversed_tax_cents: number | null };

type Payment =
  | { method: "card"; card: { reason: string | null; livemode: boolean; last4: string | null }; charge: Charge }
  | { method: RecordedReceiptMethod; recordedAt: Date };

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
  paid_other_external: "Other external",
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
  // Constraint: 0748 nulls the name only for an approved erasure; a missing or blank name is refused.
  const erased = raw.client_name === null;
  const clientName = text(raw.client_name);
  const studioName = text(studio?.name);
  const timezone = text(studio?.timezone);
  const visitTotalCents = raw.visit_total_cents ?? null;
  const feeCents = raw.fee_cents ?? null;
  if (raw.v !== "1" || (raw.currency !== "cad" && raw.currency !== "usd") || !cents(raw.amount_cents) || raw.amount_cents === 0
    || !paidAt || !studio || (!clientName && !erased) || !studioName || !timezone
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
    clientName: erased ? null : clientCommunicationName({ name: clientName, preferred_name: text(raw.client_preferred_name) }),
    clientLegalName: text(raw.client_legal_name),
    studio: {
      name: studioName,
      address: text(studio.address),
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
  const recordedAt = time(snapshot.recorded_at);
  if (!recordedAt) return null;
  if (method === "paid_cash" || method === "paid_e_transfer" || method === "paid_other_external") return { method, recordedAt };
  return method === "waived" && source === "settlement" ? { method, recordedAt } : null;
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

// Constraint: a frozen name must never stop its receipt, and no part of a person’s name is printed.
function printableSnapshot(snapshot: Snapshot): Snapshot {
  const { studio, tax, clientName } = snapshot;
  return {
    ...snapshot,
    clientName: clientName === null ? null : wholeReceiptText(clientName) ?? "",
    clientLegalName: wholeReceiptText(snapshot.clientLegalName),
    tax: tax && { ...tax, registration: wholeReceiptText(tax.registration) },
    studio: { ...studio, name: printableReceiptText(studio.name, "serifBold") || "Your studio" },
  };
}

export function buildIssuedReceiptDocument(issued: IssuedReceipt): ReceiptDocument | null {
  const receipt = { ...issued, snapshot: printableSnapshot(issued.snapshot) };
  const { snapshot, payment } = receipt;
  const document = payment.method === "card" ? cardDocument(receipt, payment) : recordedDocument(receipt, payment);
  if (!document) return null;
  const { studio, appointmentStartsAt } = snapshot;
  const address = printableReceiptText(studio.address ?? "");
  const serviceName = printableReceiptText(snapshot.serviceName ?? "");
  const client = snapshot.clientName === null ? "Name removed" : snapshot.clientLegalName;
  return {
    ...document,
    detailRows: [
      row("Receipt number", receipt.number, true),
      row("Studio", studio.name),
      ...(address ? [row("Address", address)] : []),
      ...(client ? [row("Client", client)] : []),
      ...(serviceName ? [row("Service", serviceName)] : []),
      ...(appointmentStartsAt ? [row("Appointment date", localDate(appointmentStartsAt, studio.timezone))] : []),
      ...document.detailRows,
    ],
  };
}

function taxRows(tax: Snapshot["tax"], visit: boolean, money: (cents: number) => string): ReceiptDetailRow[] {
  if (!tax) return [];
  return [
    row(visit ? "Visit subtotal" : "Subtotal", money(tax.subtotalCents)),
    ...(tax.lines.length > 0 ? [] : [row(visit ? "Visit tax" : "Tax", money(tax.taxCents))]),
    ...(tax.registration ? [row("Tax registration", tax.registration)] : []),
    ...tax.lines.map((line) =>
      row("Tax detail", `${printableReceiptText(displayTaxLabel(line.label)) || "Tax"}, ${line.rateMilliPct / 1000}% · ${money(line.taxCents)}`)),
  ];
}

function cardDocument({ snapshot, refunds }: IssuedReceipt, { card, charge }: Extract<Payment, { method: "card" }>): ReceiptDocument {
  const { studio, tax, visitTotalCents, currency } = snapshot;
  const money = (value: number) => formatReceiptAmount(value, currency);
  const base = buildReceiptDocument({
    studioName: studio.name,
    studioContactEmail: studio.contactEmail,
    clientName: snapshot.clientName ?? "",
    reasonLabel: chargeReasonLabel(card.reason),
    amountCents: snapshot.amountCents,
    currencyCode: currency,
    paidAt: snapshot.paidAt,
    livemode: card.livemode,
    settlement: { kind: "card", last4: card.last4, stripePaymentIntentId: charge.stripe_payment_intent_id, stripeChargeId: charge.stripe_charge_id },
  });
  const visit = visitTotalCents !== null;
  const detailRows = base.detailRows.filter((item) => item.label !== "Studio");
  if (visit) detailRows.push(row("Original visit total", money(visitTotalCents)));
  detailRows.push(...taxRows(tax, visit, money));
  const document = {
    ...base,
    detailRows,
    taxDisclaimer: !tax ? base.taxDisclaimer
      : visit ? "Tax figures apply to the original visit bill as a whole." : "The tax shown is from the original charge record.",
  };
  return withRecordedCardRefunds(document, { ...charge, amount_cents: snapshot.amountCents, currency }, refunds, charge.under_review);
}

type Facts = { lead: string; amounts: ReceiptDetailRow[]; rows: ReceiptDetailRow[]; taxNote: string };

// Constraint: the studio-recorded copy is a draft for owner receipts only; the portal switch keeps it from clients.
function recordedDocument(
  { snapshot, state, refunds }: IssuedReceipt, { method, recordedAt }: Extract<Payment, { method: RecordedReceiptMethod }>,
): ReceiptDocument | null {
  const { studio, paidAt } = snapshot;
  const waived = method === "waived";
  const title = waived ? "Fee waiver confirmation" : "Studio-recorded payment receipt";
  const heading = state === "current" ? title : `${title} (no longer valid)`;
  const money = (value: number) => formatReceiptAmount(value, snapshot.currency);
  const facts = state !== "current" ? withdrawnFacts(snapshot, waived, state, money)
    : waived ? waiverFacts(snapshot, money) : paymentFacts(snapshot, refunds, money);
  if (!facts) return null;
  return {
    subject: `${heading} from ${studio.name}`,
    headline: heading,
    greeting: `Hi ${snapshot.clientName || "there"},`,
    lead: facts.lead,
    detailRows: [
      ...facts.amounts,
      ...(waived ? [row("Date", localDate(paidAt, studio.timezone))] : [
        row("Payment method", RECEIPT_METHOD_LABEL[method]),
        row("Recorded", formatReceiptTimestamp(recordedAt)),
        ...(paidAt.getTime() === recordedAt.getTime() ? [] : [row("Confirmed", formatReceiptTimestamp(paidAt))]),
      ]),
      ...facts.rows,
    ],
    contact: studio.contactEmail ? { studioName: studio.name, email: studio.contactEmail, line: `Questions? Contact ${studio.name} at ${studio.contactEmail}.` } : null,
    taxDisclaimer: facts.taxNote,
    supportLine: studio.contactEmail ? "" : `Contact ${studio.name} with questions about this ${waived ? "waiver" : "payment"}.`,
    platformNote: null,
    footer: `${studio.name} via Hone`,
    studioDisplayName: studio.name,
    pdfHeading: heading,
    pdfFooter: "Powered by Hone",
    issuedAt: paidAt,
    pdfTitle: heading,
    pdfFileName: `${waived ? "fee-waiver-confirmation" : "recorded-payment-receipt"}-${paidAt.toISOString().slice(0, 10)}.pdf`,
  };
}

function withdrawnFacts(snapshot: Snapshot, waived: boolean, state: Exclude<ReceiptState, "current">, money: (cents: number) => string): Facts {
  const change = state === "undone" ? "removed" : state;
  return {
    lead: `${snapshot.studio.name} later ${change} this ${waived ? "fee waiver. This confirmation" : "payment record. This receipt"} is no longer valid.`,
    amounts: [row(waived ? "Waiver first recorded" : "Amount first recorded", money(snapshot.amountCents))],
    rows: [],
    taxNote: "",
  };
}

// Constraint: a waiver settles the visit, so it never shows a payment method, an amount paid or a balance.
function waiverFacts({ amountCents, feeCents, studio }: Snapshot, money: (cents: number) => string): Facts {
  const fee = Math.max(feeCents ?? 0, amountCents);
  return {
    lead: fee > amountCents
      ? `${studio.name} has waived ${money(amountCents)} of your ${money(fee)} fee.`
      : `${studio.name} has waived your ${money(amountCents)} fee. No payment is required.`,
    amounts: [row("Original fee", money(fee)), row("Amount waived", money(amountCents))],
    rows: [],
    taxNote: "",
  };
}

function paymentFacts({ amountCents, currency, tax, visitTotalCents, studio }: Snapshot, refunds: Refund[], money: (cents: number) => string): Facts | null {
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
  const rows: ReceiptDetailRow[] = [];
  let lead = `${studio.name} recorded receiving ${money(amountCents)} outside Hone.`;
  if (refunded > 0) {
    lead += ` The studio recorded a ${refunded === amountCents ? "full" : "partial"} refund.`;
    rows.push(row("Refunds recorded", money(refunded)), row("Amount retained", money(amountCents - refunded)));
    const withTax = refunds.filter((refund) => refund.reversed_tax_cents !== null).length;
    if (withTax > 0) rows.push(row("Tax returned", money(taxReturned) + (withTax === refunds.length ? "" : " (recorded portion)")));
  }
  const visit = visitTotalCents !== null;
  if (visit) rows.push(row("Original visit total", money(visitTotalCents)));
  rows.push(...taxRows(tax, visit, money));
  return {
    lead,
    amounts: [row("Amount recorded", money(amountCents))],
    rows,
    taxNote: !tax ? "Tax details are unavailable for this payment."
      : visit ? "Tax figures apply to the original visit bill as a whole." : "The tax shown is from the studio’s original payment record.",
  };
}
