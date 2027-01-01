import "server-only";

import { addDays, localDateString } from "@/lib/booking/tz";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { EXTERNALLY_COLLECTED_METHODS } from "@/lib/billing/settlement-types";
import type { ReceiptPeriod } from "@/lib/billing/receipt-period";
import { RECORDED_RECEIPT_SOURCES, type RecordedReceiptMethod, type RecordedReceiptSource } from "@/lib/billing/issued-receipt";
import { fetchAllRows } from "@/lib/export/paginate";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createClient } from "@/lib/supabase/server";

const METHODS: readonly RecordedReceiptMethod[] = [...EXTERNALLY_COLLECTED_METHODS, "waived"];
const RECENT_LIMIT = 10;
const MAX_ROWS = 10_000;
const PAGE_SIZE = 500;

type Scope = { viewer: { role: string | null }; studioId: string; clientId: string };
type SignedInClient = Awaited<ReturnType<typeof createClient>>;
type FailedRead = { ok: false; reason: "not_authorized" | "not_found" | "not_viewable" | "read_failed" | "too_many" };
type ListRead = { ok: true; rows: RecordedPaymentSummary[] } | FailedRead;

export type RecordedPaymentSummary = {
  source: RecordedReceiptSource;
  id: string;
  appointmentId: string;
  method: RecordedReceiptMethod;
  amountCents: number;
  currency: "cad" | "usd";
  recordedAt: string;
  confirmedAt: string | null;
};

type PaymentRow = {
  id: string;
  studio_id: string;
  appointment_id: string;
  appointment: { id: string; studio_id: string; client_id: string } | null;
  method: string;
  amount_cents: number;
  currency: string;
  recorded_at: string;
  confirmed_at?: string | null;
  state?: string;
  voided_at?: string | null;
  superseded_at?: string | null;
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
  source: RecordedReceiptSource,
  options: { count?: boolean } = {},
) {
  const isLegacy = source === "settlement";
  const table = isLegacy ? "appointment_settlements" : "visit_external_payments";
  const appointmentFk = isLegacy
    ? "appointment_settlements_appointment_same_studio_fk"
    : "visit_external_payments_appointment_fk";
  const sourceColumns = isLegacy ? "superseded_at" : "confirmed_at, state, voided_at";
  const columns = [
    "id, studio_id, appointment_id, method, amount_cents, currency, recorded_at",
    `appointment:appointments!${appointmentFk}!inner(id, studio_id, client_id)`,
    sourceColumns,
  ].join(", ");

  const query = supabase.from(table)
    .select(columns, options.count ? { count: "exact" } : undefined)
    .eq("studio_id", scope.studioId)
    .eq("appointment.studio_id", scope.studioId)
    .eq("appointment.client_id", scope.clientId)
    .in("method", METHODS)
    .gt("amount_cents", 0);
  if (isLegacy) return query.is("superseded_at", null);
  return query.eq("state", "confirmed").is("voided_at", null).not("confirmed_at", "is", null);
}

function timestamp(value: string | null | undefined): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validCents(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value >= 0;
}

function toSummary(scope: Scope, source: RecordedReceiptSource, row: PaymentRow): RecordedPaymentSummary | null {
  const method = METHODS.find((item) => item === row.method);
  if (!method || !isReceiptRouteId(row.id) || !isReceiptRouteId(row.appointment_id)
    || row.studio_id !== scope.studioId || row.appointment?.studio_id !== scope.studioId
    || row.appointment?.client_id !== scope.clientId || row.appointment?.id !== row.appointment_id
    || !validCents(row.amount_cents) || row.amount_cents === 0 || !timestamp(row.recorded_at)
    || (row.currency !== "cad" && row.currency !== "usd")) {
    return null;
  }
  let confirmedAt: string | null = null;
  if (source === "settlement") {
    if (row.superseded_at !== null) return null;
  } else {
    if (row.state !== "confirmed" || row.voided_at !== null || !timestamp(row.confirmed_at)
      || Date.parse(row.confirmed_at) < Date.parse(row.recorded_at)) return null;
    confirmedAt = row.confirmed_at;
  }
  return {
    source,
    id: row.id,
    appointmentId: row.appointment_id,
    method,
    amountCents: row.amount_cents,
    currency: row.currency,
    recordedAt: row.recorded_at,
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
    for (const source of RECORDED_RECEIPT_SOURCES) {
      const dateColumn = source === "settlement" ? "recorded_at" : "confirmed_at";
      const read = (withCount = false) => {
        let query = paymentQuery(supabase, args, source, { count: withCount });
        if (appointmentIds) query = query.in("appointment_id", appointmentIds);
        if ("startLocal" in period) {
          query = query.gte(dateColumn, `${addDays(period.startLocal, -1)}T00:00:00Z`)
            .lt(dateColumn, `${addDays(period.endLocalExclusive, 1)}T00:00:00Z`);
        }
        return query.order(dateColumn, { ascending: false }).order("id", { ascending: false });
      };
      const result = period.kind === "recent"
        ? await read().limit(RECENT_LIMIT).overrideTypes<PaymentRow[], { merge: false }>().then(({ data, error }) => (
          error || !data ? readFailed(dbErrorCode(error)) : { ok: true as const, rows: data }
        ))
        : await readComplete((from, to) => read(from === 0).range(from, to).overrideTypes<PaymentRow[], { merge: false }>());
      if (!result.ok) return result;
      const seen = new Set<string>();
      for (const row of result.rows) {
        const summary = toSummary(args, source, row);
        if (!summary || seen.has(summary.id)) return { ok: false, reason: "not_viewable" };
        seen.add(summary.id);
        if ("startLocal" in period) {
          const date = localDateString(new Date(summary.confirmedAt ?? summary.recordedAt), args.studioTimezone);
          if (date < period.startLocal || date >= period.endLocalExclusive) continue;
        }
        rows.push(summary);
      }
    }
    // Constraint: a visit cannot have both a live settlement and a bill, so refuse an overlapping read.
    const legacyAppointmentIds = new Set(rows.filter((row) => row.source === "settlement").map((row) => row.appointmentId));
    if (rows.some((row) => row.source === "visit_external_payment" && legacyAppointmentIds.has(row.appointmentId))) {
      return { ok: false, reason: "not_viewable" };
    }
    rows.sort((a, b) => Date.parse(b.confirmedAt ?? b.recordedAt) - Date.parse(a.confirmedAt ?? a.recordedAt)
      || b.id.localeCompare(a.id) || b.source.localeCompare(a.source));
    return { ok: true, rows: period.kind === "recent" ? rows.slice(0, RECENT_LIMIT) : rows };
  } catch (error) {
    return readFailed(dbErrorCode(error));
  }
}
