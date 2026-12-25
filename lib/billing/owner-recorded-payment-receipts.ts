import { receiptRegistration, type TaxRegistrationSnapshot } from "./tax/receipt-registration";
import "server-only";

import { addDays, localDateString } from "@/lib/booking/tz";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { balanceBillsFollow, readOpeningPayments } from "@/lib/billing/opening-payment";
import { EXTERNALLY_COLLECTED_METHODS } from "@/lib/billing/settlement-types";
import type { ReceiptPeriod } from "@/lib/billing/receipt-period";
import type {
  RecordedPaymentDetails,
  RecordedPaymentReference,
  RecordedPaymentSource,
  RecordedPaymentSummary,
  RecordedPaymentTax,
} from "@/lib/billing/recorded-payment-receipt";
import { chunkIds } from "@/lib/dashboard/in-chunks";
import { fetchAllRows } from "@/lib/export/paginate";
import { insurerPaymentIds } from "@/lib/insurance/insurer-payments";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createClient } from "@/lib/supabase/server";

const SOURCES = ["settlement", "visit_external_payment"] as const;
const SETTLEMENT_RECEIPT_METHODS = [...EXTERNALLY_COLLECTED_METHODS, "waived"] as const;
const RECENT_LIMIT = 10;
const MAX_ROWS = 10_000;
const PAGE_SIZE = 500;
const TAX_COLUMNS = "tax_settings_id, tax_date, subtotal_cents, tax_cents";

type Scope = { viewer: { role: string | null }; studioId: string; clientId: string };
type SignedInClient = Awaited<ReturnType<typeof createClient>>;
type FailedRead = { ok: false; reason: "not_authorized" | "not_found" | "not_viewable" | "read_failed" | "too_many" };
type PaymentRead = { ok: true; payment: RecordedPaymentDetails } | FailedRead;
type ListRead = { ok: true; rows: RecordedPaymentSummary[] } | FailedRead;

type PaymentRow = {
  id: string;
  studio_id: string;
  appointment_id: string;
  appointment: { id: string; studio_id: string; client_id: string; service?: { name: string | null } | null } | null;
  method: string;
  amount_cents: number;
  currency: string;
  recorded_at: string;
  confirmed_at?: string | null;
  received_at?: string | null;
  corrects_payment_id?: string | null;
  state?: string;
  voided_at?: string | null;
  superseded_at?: string | null;
};

type TaxRow = TaxRegistrationSnapshot & { tax_settings_id: string | null; tax_date: string | null; subtotal_cents: number | null; tax_cents: number | null };
type BillRow = TaxRow & { supersedes_id: string | null; id: string; studio_id: string; appointment_id: string; currency: string; total_cents: number; opening_settlement_id?: string | null };
type TaxLineRow = { id: string; label: string; rate_milli_pct: number; tax_cents: number };
type RefundRow = {
  id: string;
  currency: string;
  status: string;
  amount_cents: number;
  reversed_tax_cents: number | null;
  confirmed_at: string | null;
};

function isOwnerScope(scope: Scope): boolean {
  return scope.viewer.role === "owner" && isReceiptRouteId(scope.studioId) && isReceiptRouteId(scope.clientId);
}

function readFailed(code: string): FailedRead {
  console.error(JSON.stringify({ event: "owner_recorded_payment_receipts_read_failed", code }));
  return { ok: false, reason: "read_failed" };
}

function paymentQuery(
  supabase: SignedInClient,
  scope: Scope,
  source: RecordedPaymentSource,
  options: { details?: boolean; count?: boolean } = {},
) {
  const isLegacy = source === "settlement";
  const table = isLegacy ? "appointment_settlements" : "visit_external_payments";
  const appointmentFk = isLegacy
    ? "appointment_settlements_appointment_same_studio_fk"
    : "visit_external_payments_appointment_fk";
  const sourceColumns = isLegacy ? "superseded_at, received_at" : "confirmed_at, state, voided_at, corrects_payment_id";
  const sourcesForDetails = isLegacy ? `${TAX_COLUMNS}, receipt_settings:studio_tax_settings!appointment_settlements_tax_settings_fk(id,studio_id,registration_number)`
    : `bill_id, bill:visit_bills!visit_external_payments_bill_id_fkey!inner(id, studio_id, appointment_id, supersedes_id, total_cents, currency, opening_settlement_id, ${TAX_COLUMNS}, receipt_settings:studio_tax_settings!visit_bills_tax_settings_fk(id,studio_id,registration_number))`;
  const service = options.details ? ", service:services!appointments_service_same_studio_fk(name)" : "";
  const columns = [
    "id, studio_id, appointment_id, method, amount_cents, currency, recorded_at",
    `appointment:appointments!${appointmentFk}!inner(id, studio_id, client_id${service})`,
    sourceColumns,
    ...(options.details ? [sourcesForDetails] : []),
  ].join(", ");

  const query = supabase.from(table)
    .select(columns, options.count ? { count: "exact" } : undefined)
    .eq("studio_id", scope.studioId)
    .eq("appointment.studio_id", scope.studioId)
    .eq("appointment.client_id", scope.clientId);
  // Constraint: a waiver records the amount forgiven, and a $0 waiver of a $0 service is a truthful record.
  if (isLegacy) return query.in("method", SETTLEMENT_RECEIPT_METHODS).or("amount_cents.gt.0,method.eq.waived").is("superseded_at", null);
  const confirmed = query.in("method", EXTERNALLY_COLLECTED_METHODS).gt("amount_cents", 0)
    .eq("state", "confirmed").is("voided_at", null).not("confirmed_at", "is", null);
  return options.details ? confirmed.eq("bill.studio_id", scope.studioId) : confirmed;
}

function timestamp(value: string | null | undefined): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validCents(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value >= 0;
}

function toSummary(scope: Scope, source: RecordedPaymentSource, row: PaymentRow): RecordedPaymentSummary | null {
  const methods = source === "settlement" ? SETTLEMENT_RECEIPT_METHODS : EXTERNALLY_COLLECTED_METHODS;
  const method = methods.find((item) => item === row.method);
  if (!method || !isReceiptRouteId(row.id) || !isReceiptRouteId(row.appointment_id)
    || row.studio_id !== scope.studioId || row.appointment?.studio_id !== scope.studioId
    || row.appointment?.client_id !== scope.clientId || row.appointment?.id !== row.appointment_id
    || !validCents(row.amount_cents) || (row.amount_cents === 0 && method !== "waived") || !timestamp(row.recorded_at)
    || (row.currency !== "cad" && row.currency !== "usd")) {
    return null;
  }
  let confirmedAt: string | null = null;
  if (source === "settlement") {
    if (row.superseded_at !== null) return null;
  } else {
    if (row.state !== "confirmed" || row.voided_at !== null || !timestamp(row.confirmed_at)
      // Constraint: only a payment recorded again to correct it was received before it was recorded.
      || (Date.parse(row.confirmed_at) < Date.parse(row.recorded_at) && !row.corrects_payment_id)) return null;
    confirmedAt = row.confirmed_at;
  }
  return {
    source,
    id: row.id,
    appointmentId: row.appointment_id,
    method,
    amountCents: row.amount_cents,
    currency: row.currency,
    recordedAt: row.received_at ?? row.recorded_at,
    confirmedAt,
  };
}

type Page<T> = { data: T[] | null; error: { message: string } | null; count: number | null };

async function readComplete<T extends { id: string }>(
  read: (from: number, to: number) => PromiseLike<Page<T>>,
): Promise<{ ok: true; rows: T[] } | FailedRead> {
  let expectedCount: number | null = null;
  let tooMany = false;
  const { data, error } = await fetchAllRows(async (from, to) => {
    const page = await read(from, to);
    if (page.error || !page.data) return { data: null, error: { message: "Receipt page unavailable", code: dbErrorCode(page.error) } };
    if (from === 0) {
      expectedCount = page.count;
      if (page.count === null || page.count > MAX_ROWS) {
        tooMany = page.count !== null;
        return { data: null, error: { message: "Receipt range unavailable" } };
      }
    }
    return { data: page.data, error: null };
  }, { pageSize: PAGE_SIZE, maxPages: Math.ceil(MAX_ROWS / PAGE_SIZE) + 1, rowKey: (row) => row.id });
  if (tooMany) return { ok: false, reason: "too_many" };
  return !data || error || data.length !== expectedCount || new Set(data.map((row) => row.id)).size !== expectedCount
    ? readFailed(dbErrorCode(error))
    : { ok: true, rows: data };
}

// Constraint: a corrected first payment moves tax to or from the balance (0622).
async function taxMovedByCorrection(supabase: SignedInClient, studioId: string, appointmentId: string, firstOpeningId: string): Promise<number | null> {
  const live = await supabase.from("visit_bills").select("opening_settlement_id")
    .eq("studio_id", studioId).eq("appointment_id", appointmentId).is("superseded_at", null).maybeSingle();
  const liveId = live.data?.opening_settlement_id;
  if (live.error || typeof liveId !== "string") return null;
  if (liveId === firstOpeningId) return 0;
  const read = await readOpeningPayments(supabase, studioId, [firstOpeningId, liveId]);
  if (!read.ok) return null;
  return (read.byId.get(firstOpeningId)?.tax?.taxCents ?? 0) - (read.byId.get(liveId)?.tax?.taxCents ?? 0);
}

async function readTax(
  supabase: SignedInClient,
  studioId: string,
  saleKind: "settlement" | "visit_bill",
  saleId: string,
  row: TaxRow,
  totalCents: number,
): Promise<{ ok: true; tax: RecordedPaymentTax | null } | FailedRead> {
  const { tax_settings_id, tax_date, subtotal_cents, tax_cents } = row;
  if (tax_settings_id === null && tax_date === null && subtotal_cents === null && tax_cents === null) {
    return { ok: true, tax: null };
  }
  if (!isReceiptRouteId(tax_settings_id) || !tax_date || !timestamp(tax_date) || !validCents(subtotal_cents)
    || !validCents(tax_cents) || subtotal_cents + tax_cents !== totalCents) {
    return { ok: false, reason: "not_viewable" };
  }
  const result = await readComplete<TaxLineRow>((from, to) => supabase.from("sale_tax_lines")
    .select("id, label, rate_milli_pct, tax_cents", from === 0 ? { count: "exact" } : undefined)
    .eq("studio_id", studioId).eq("sale_kind", saleKind).eq("sale_id", saleId)
    .eq("tax_date", tax_date).order("id").range(from, to));
  if (!result.ok) return result;
  const lines: RecordedPaymentTax["lines"][number][] = [];
  for (const line of result.rows) {
    if (!line.label?.trim() || !Number.isSafeInteger(line.rate_milli_pct) || line.rate_milli_pct <= 0
      || !validCents(line.tax_cents)) return { ok: false, reason: "not_viewable" };
    lines.push({ label: line.label, rateMilliPct: line.rate_milli_pct, taxCents: line.tax_cents });
  }
  if (lines.length > 0 && lines.reduce((sum, line) => sum + line.taxCents, 0) !== tax_cents) {
    return { ok: false, reason: "not_viewable" };
  }
  return { ok: true, tax: { subtotalCents: subtotal_cents, taxCents: tax_cents, taxDate: tax_date, registration: receiptRegistration(row, studioId, tax_settings_id), lines } };
}

async function readRefunds(supabase: SignedInClient, studioId: string, payment: RecordedPaymentSummary) {
  const result = await readComplete<RefundRow>((from, to) => supabase.from("payment_refunds")
    .select("id, currency, status, amount_cents, reversed_tax_cents, confirmed_at", from === 0 ? { count: "exact" } : undefined)
    .eq("studio_id", studioId).eq("appointment_id", payment.appointmentId).eq("external_payment_id", payment.id)
    .order("confirmed_at").order("id").range(from, to));
  if (!result.ok) return result;
  const refunds: RecordedPaymentDetails["refunds"][number][] = [];
  for (const row of result.rows) {
    if (!isReceiptRouteId(row.id) || row.currency !== payment.currency || row.status !== "succeeded"
      || !validCents(row.amount_cents) || row.amount_cents === 0 || !timestamp(row.confirmed_at)
      || Date.parse(row.confirmed_at) < Date.parse(payment.confirmedAt ?? payment.recordedAt)
      || (row.reversed_tax_cents !== null && (!validCents(row.reversed_tax_cents) || row.reversed_tax_cents > row.amount_cents))) {
      return { ok: false, reason: "not_viewable" } as const;
    }
    refunds.push({ id: row.id, amountCents: row.amount_cents, reversedTaxCents: row.reversed_tax_cents, confirmedAt: row.confirmed_at });
  }
  return { ok: true, refunds } as const;
}

async function readRecordedPayment(supabase: SignedInClient, scope: Scope, { source, id }: RecordedPaymentReference): Promise<PaymentRead> {
  const { data, error } = await paymentQuery(supabase, scope, source, { details: true }).eq("id", id).maybeSingle();
  if (error) return readFailed(dbErrorCode(error));
  if (!data) return { ok: false, reason: "not_found" };
  const row = data as unknown as PaymentRow & TaxRow & { bill?: BillRow; bill_id?: string };
  if (row.method === "paid_other_external" && source === "visit_external_payment" && (await insurerPaymentIds(supabase, scope.studioId, [id])).size > 0) return { ok: false, reason: "not_found" };
  const found = toSummary(scope, source, row);
  if (!found || found.id !== id) return { ok: false, reason: "not_viewable" };
  const summary = { ...found, serviceName: row.appointment?.service?.name ?? null };

  if (source === "settlement") {
    const result = await readTax(supabase, scope.studioId, source, id, row, summary.amountCents);
    if (!result.ok) return result;
    if (summary.method === "waived" && result.tax !== null) return { ok: false, reason: "not_viewable" };
    return { ok: true, payment: { ...summary, tax: result.tax, visitBill: null, refunds: [], refundedCents: 0, netCents: summary.amountCents } };
  }

  const bill = row.bill;
  if (!bill || !isReceiptRouteId(bill.id) || bill.id !== row.bill_id || bill.studio_id !== scope.studioId
    || bill.appointment_id !== summary.appointmentId || bill.currency !== summary.currency
    || !validCents(bill.total_cents) || bill.total_cents < summary.amountCents) {
    return { ok: false, reason: "not_viewable" };
  }
  const [tax, refunds] = await Promise.all([
    readTax(supabase, scope.studioId, "visit_bill", bill.id, bill, bill.total_cents),
    readRefunds(supabase, scope.studioId, summary),
  ]);
  if (!tax.ok) return tax;
  if (!refunds.ok) return refunds;
  const refundedCents = refunds.refunds.reduce((sum, refund) => sum + refund.amountCents, 0);
  const reversedTaxCents = refunds.refunds.reduce((sum, refund) => sum + (refund.reversedTaxCents ?? 0), 0);
  // Constraint: A failed card reduction can restore sale tax after the payment-time snapshot.
  let taxLimit = tax.tax?.taxCents ?? 0;
  if (reversedTaxCents > 0 && tax.tax && (bill.supersedes_id || bill.opening_settlement_id)) {
    const { data: sale, error: saleError } = await supabase.from("visit_bills")
      .select("id, currency, total_cents, subtotal_cents, tax_cents, tax_date, tax_settings_id, opening_settlement_id")
      .eq("studio_id", scope.studioId).eq("appointment_id", summary.appointmentId)
      .is("supersedes_id", null).maybeSingle();
    if (saleError) return readFailed(dbErrorCode(saleError));
    if (!sale || sale.currency !== bill.currency || sale.tax_settings_id !== bill.tax_settings_id
      || sale.tax_date !== bill.tax_date || !validCents(sale.tax_cents) || !validCents(sale.subtotal_cents)
      || sale.subtotal_cents + sale.tax_cents !== sale.total_cents) {
      return { ok: false, reason: "not_viewable" };
    }
    const moved = sale.opening_settlement_id ? await taxMovedByCorrection(supabase, scope.studioId, summary.appointmentId, sale.opening_settlement_id) : 0;
    if (moved === null) return readFailed("tax_correction_unreadable");
    taxLimit = sale.tax_cents + moved;
  }
  if (refundedCents > summary.amountCents || reversedTaxCents > taxLimit
    || (tax.tax === null && refunds.refunds.some((refund) => refund.reversedTaxCents !== null))) {
    return { ok: false, reason: "not_viewable" };
  }
  return {
    ok: true,
    payment: {
      ...summary,
      visitBill: { id: bill.id, totalCents: bill.total_cents, ...(bill.opening_settlement_id ? { balance: true as const } : {}) },
      tax: tax.tax,
      refunds: refunds.refunds,
      refundedCents,
      netCents: summary.amountCents - refundedCents,
    },
  };
}

// Constraint: a live settlement beside bill payments is refused unless the bill is that settlement's balance.
async function oneVisitsMoney(supabase: SignedInClient, studioId: string, payments: readonly RecordedPaymentSummary[]): Promise<boolean> {
  const billed = new Set(payments.filter((payment) => payment.source === "visit_external_payment").map((payment) => payment.appointmentId));
  const both = payments.filter((payment) => payment.source === "settlement" && billed.has(payment.appointmentId));
  return balanceBillsFollow(supabase, studioId, new Map(both.map((payment) => [payment.appointmentId, payment.id])));
}

function isRecordedPaymentReference({ source, id }: RecordedPaymentReference): boolean {
  return SOURCES.includes(source) && isReceiptRouteId(id);
}

export async function loadOwnerRecordedPaymentReceipt(
  args: Scope & { reference: RecordedPaymentReference },
): Promise<PaymentRead> {
  if (!isOwnerScope(args)) return { ok: false, reason: "not_authorized" };
  if (!isRecordedPaymentReference(args.reference)) return { ok: false, reason: "not_found" };
  try {
    return await readRecordedPayment(await createClient(), args, args.reference);
  } catch (error) {
    return readFailed(dbErrorCode(error));
  }
}

export async function loadOwnerRecordedPaymentCollection(
  args: Scope & { references: readonly RecordedPaymentReference[] },
): Promise<{ ok: true; payments: RecordedPaymentDetails[] } | FailedRead> {
  if (!isOwnerScope(args)) return { ok: false, reason: "not_authorized" };
  if (!args.references.every(isRecordedPaymentReference)) return { ok: false, reason: "not_found" };
  try {
    const references = new Map<string, RecordedPaymentReference>();
    for (const reference of args.references) {
      const id = reference.id.toLowerCase();
      references.set(`${reference.source}:${id}`, { source: reference.source, id });
    }
    const supabase = await createClient();
    const payments: RecordedPaymentDetails[] = [];
    for (const chunk of chunkIds([...references.values()], 8)) {
      const batch = await Promise.all(chunk.map((reference) => readRecordedPayment(supabase, args, reference)));
      for (const result of batch) {
        if (!result.ok) return result;
        payments.push(result.payment);
      }
    }
    if (!(await oneVisitsMoney(supabase, args.studioId, payments))) return { ok: false, reason: "not_viewable" };
    return { ok: true, payments };
  } catch (error) {
    return readFailed(dbErrorCode(error));
  }
}

export async function loadOwnerRecordedPaymentReceipts(
  args: Scope & { period: ReceiptPeriod; studioTimezone: string; appointmentIds?: readonly string[] },
): Promise<ListRead> {
  const { appointmentIds } = args;
  if (!isOwnerScope(args) || (appointmentIds && (!appointmentIds.length || !appointmentIds.every(isReceiptRouteId)))) {
    return { ok: false, reason: "not_authorized" };
  }
  try {
    const supabase = await createClient();
    const period = args.period;
    const rows: RecordedPaymentSummary[] = [];
    for (const source of SOURCES) {
      const dateColumn = source === "settlement" ? "recorded_at" : "confirmed_at";
      const read = (withCount = false, corrected?: boolean) => {
        let query = paymentQuery(supabase, args, source, { count: withCount });
        if (appointmentIds) query = query.in("appointment_id", appointmentIds);
        if ("startLocal" in period) {
          const from = `${addDays(period.startLocal, -1)}T00:00:00Z`, to = `${addDays(period.endLocalExclusive, 1)}T00:00:00Z`;
          query = source === "settlement"
            ? query.or(`and(received_at.is.null,recorded_at.gte.${from},recorded_at.lt.${to}),and(received_at.gte.${from},received_at.lt.${to})`)
            : query.gte(dateColumn, from).lt(dateColumn, to);
        }
        if (corrected !== undefined) query = corrected ? query.not("received_at", "is", null) : query.is("received_at", null);
        return query.order(corrected ? "received_at" : dateColumn, { ascending: false }).order("id", { ascending: false });
      };
      const newest = async (corrected?: boolean) => {
        const { data, error } = await read(false, corrected).limit(RECENT_LIMIT).overrideTypes<PaymentRow[], { merge: false }>();
        return error || !data ? readFailed(dbErrorCode(error)) : { ok: true as const, rows: data };
      };
      // Constraint: a corrected payment ranks by the day the money was received, so each kind has its own limit.
      const newestSettlements = async () => {
        const [first, corrected] = await Promise.all([newest(false), newest(true)]);
        return !first.ok ? first : !corrected.ok ? corrected : { ok: true as const, rows: [...first.rows, ...corrected.rows] };
      };
      const result = period.kind === "recent"
        ? await (source === "settlement" ? newestSettlements() : newest())
        : await readComplete((from, to) => read(from === 0).range(from, to).overrideTypes<PaymentRow[], { merge: false }>());
      if (!result.ok) return result;
      const seen = new Set<string>();
      const others = source === "visit_external_payment" ? result.rows.filter((row) => row.method === "paid_other_external").map((row) => row.id) : [];
      const fromInsurer = await insurerPaymentIds(supabase, args.studioId, others);
      for (const row of result.rows) {
        const summary = toSummary(args, source, row);
        if (!summary || seen.has(summary.id)) return { ok: false, reason: "not_viewable" };
        seen.add(summary.id);
        if (fromInsurer.has(summary.id)) continue;
        if ("startLocal" in period) {
          const date = localDateString(new Date(summary.confirmedAt ?? summary.recordedAt), args.studioTimezone);
          if (date < period.startLocal || date >= period.endLocalExclusive) continue;
        }
        rows.push(summary);
      }
    }
    if (!(await oneVisitsMoney(supabase, args.studioId, rows))) return { ok: false, reason: "not_viewable" };
    rows.sort((a, b) => Date.parse(b.confirmedAt ?? b.recordedAt) - Date.parse(a.confirmedAt ?? a.recordedAt)
      || b.id.localeCompare(a.id) || b.source.localeCompare(a.source));
    return { ok: true, rows: period.kind === "recent" ? rows.slice(0, RECENT_LIMIT) : rows };
  } catch (error) {
    return readFailed(dbErrorCode(error));
  }
}
