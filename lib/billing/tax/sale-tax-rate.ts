import type { SupabaseClient } from "@supabase/supabase-js";
import { divRoundHalfUp } from "@/lib/billing/tax/engine";
import { TAX_ARCHIVED_STAFF_SERVICE_HINT, TAX_HIDDEN_SERVICE_HINT, TAX_NOT_IN_FORCE_MESSAGE, TAX_REPLACED_MESSAGE, TAX_TIMEZONE_MISSING_MESSAGE, TAX_UNAVAILABLE_MESSAGE } from "@/lib/billing/tax/refusal-messages";
import { displayTaxLabel } from "@/lib/billing/tax/tax-label";
import { localDateString } from "@/lib/booking/tz";
import { dbFailureCode } from "@/lib/logging/error-class";

export type AppointmentSaleTax =
  | { kind: "off" }
  | { kind: "taxed"; label: string | null; rateMilliPct: number | null }
  | { kind: "refused"; message: string };

export type SaleTaxBreakdown = { subtotalCents: number; taxCents: number; totalCents: number; label: string | null };

type RpcClient = Pick<SupabaseClient, "from"> & {
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

const REFUSED: AppointmentSaleTax = { kind: "refused", message: TAX_UNAVAILABLE_MESSAGE };

const READ_RETRY_MS = [250, 750];
const READ_RETRY_WINDOW_MS = 5000;
const TRANSIENT_READ_ERROR = /^(fetch_failed|PGRST00\d)$/;

function readFailureCode(error: unknown): string {
  if (error instanceof TypeError && error.message === "fetch failed") return "fetch_failed";
  return dbFailureCode(error);
}

// Constraint: the client library repeats a dropped GET itself, but never an rpc; both rpcs here only read.
// Constraint: no try starts 5 seconds after the first, so a hanging connection is not waited for again.
async function readAgainIfDropped(read: () => ReturnType<RpcClient["rpc"]>): Promise<{ data: unknown; failure: string | null }> {
  const startedAt = performance.now();
  const attempt = async () => {
    try {
      const { data, error } = await read();
      return error ? { data: null, failure: readFailureCode(error) } : { data, failure: null };
    } catch (error) {
      return { data: null, failure: readFailureCode(error) };
    }
  };
  let answer = await attempt();
  for (const wait of READ_RETRY_MS) {
    if (!answer.failure || !TRANSIENT_READ_ERROR.test(answer.failure)) return answer;
    if (performance.now() - startedAt + wait >= READ_RETRY_WINDOW_MS) return answer;
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (performance.now() - startedAt >= READ_RETRY_WINDOW_MS) return answer;
    answer = await attempt();
  }
  return answer;
}

function refusedRead(step: "active" | "rate" | "choice", code: string): AppointmentSaleTax {
  console.error(JSON.stringify({ event: "sale_tax_read_refused", step, code }));
  return REFUSED;
}

type VisitService = { active?: boolean; staff_booking?: string | null };
type VisitRow = {
  starts_at?: string;
  service_id?: string | null;
  service?: VisitService | VisitService[] | null;
  studio?: { timezone?: string | null } | Array<{ timezone?: string | null }> | null;
};
type TaxPeriod = { id: string; effective_from: string; effective_to: string | null };
const one = <T,>(row: T | T[] | null | undefined): T | null | undefined => (Array.isArray(row) ? row[0] : row);

// Constraint: a tax ended and not replaced means untaxed; otherwise another tax in force that day is a missed tax.
async function saleTaxWithoutRate(admin: RpcClient, studioId: string, appointmentId: string): Promise<AppointmentSaleTax> {
  const visit = await admin.from("appointments").select("starts_at, service_id, service:services(active, staff_booking), studio:studios(timezone)")
    .eq("studio_id", studioId).eq("id", appointmentId).maybeSingle();
  if (visit.error) return refusedRead("choice", readFailureCode(visit.error));
  const row = visit.data as VisitRow | null;
  if (!row?.service_id) return refusedRead("choice", "unexpected_shape");
  const chosen = await admin.from("studio_tax_services").select("choice, studio_tax_id").eq("studio_id", studioId).eq("service_id", row.service_id).maybeSingle();
  if (chosen.error) return refusedRead("choice", readFailureCode(chosen.error));
  const { choice, studio_tax_id: taxId } = (chosen.data ?? {}) as { choice?: unknown; studio_tax_id?: unknown };
  if (choice === "exempt") return { kind: "taxed", label: null, rateMilliPct: null };
  const timezone = one(row.studio)?.timezone;
  if (choice !== "named_tax" || !row.starts_at || !timezone) return refusedRead("choice", "unexpected_shape");

  const taxes = await admin.from("studio_taxes").select("id, effective_from, effective_to").eq("studio_id", studioId);
  if (taxes.error) return refusedRead("choice", readFailureCode(taxes.error));
  const periods = (taxes.data ?? []) as TaxPeriod[];
  const named = periods.find((tax) => tax.id === taxId);
  if (!named) return refusedRead("choice", "unexpected_shape");
  const day = localDateString(new Date(row.starts_at), timezone);
  const inForce = periods.filter((tax) => tax.effective_from <= day && (tax.effective_to === null || tax.effective_to >= day));
  const ended = named.effective_to !== null && named.effective_to < day;
  const missed = ended ? inForce.some((tax) => tax.effective_from > named.effective_from) : inForce.length > 0;
  if (!missed) return { kind: "taxed", label: null, rateMilliPct: null };
  const message = ended ? TAX_REPLACED_MESSAGE : TAX_NOT_IN_FORCE_MESSAGE;
  const service = one(row.service);
  const hint = service?.staff_booking === "archived" ? TAX_ARCHIVED_STAFF_SERVICE_HINT : service?.active === false && !service.staff_booking ? TAX_HIDDEN_SERVICE_HINT : "";
  return { kind: "refused", message: message + hint };
}

export async function loadAppointmentSaleTax(
  admin: RpcClient,
  studioId: string,
  appointmentId: string | null,
): Promise<AppointmentSaleTax> {
  let step: "active" | "rate" | "choice" = "active";
  try {
    const active = await readAgainIfDropped(() => admin.rpc("studio_tax_active", { p_studio: studioId }));
    if (active.failure) return refusedRead(step, active.failure);
    if (typeof active.data !== "boolean") return refusedRead(step, "unexpected_shape");
    if (!active.data) return { kind: "off" };
    if (!appointmentId) return REFUSED;
    step = "rate";
    const rate = await readAgainIfDropped(() =>
      admin.rpc("appointment_sale_tax_rate", { p_studio_id: studioId, p_appointment_id: appointmentId }),
    );
    if (rate.failure) return refusedRead(step, rate.failure);
    if (Array.isArray(rate.data) && rate.data.length !== 1) return refusedRead(step, "unexpected_shape");
    const row = (Array.isArray(rate.data) ? rate.data[0] : rate.data) as
      | { result?: unknown; label?: unknown; rate_milli_pct?: unknown }
      | null
      | undefined;
    if (row?.result === "off") {
      if (row.label !== null || row.rate_milli_pct !== null) return refusedRead(step, "unexpected_shape");
      return { kind: "off" };
    }
    if (row?.result === "timezone_missing") return { kind: "refused", message: TAX_TIMEZONE_MISSING_MESSAGE };
    if (row?.result === "not_found" || row?.result === "service_tax_undecided" || row?.result === "pricing_mode_unsupported") {
      return refusedRead(step, row.result);
    }
    if (row?.result !== "assessed") return refusedRead(step, "unexpected_shape");
    const { label, rate_milli_pct: rateMilliPct } = row;
    if (label === null && rateMilliPct === null) {
      step = "choice";
      return await saleTaxWithoutRate(admin, studioId, appointmentId);
    }
    if (
      typeof label !== "string" || !label || label.startsWith(" ") || label.endsWith(" ") || Array.from(label).length > 50 ||
      typeof rateMilliPct !== "number" || !Number.isInteger(rateMilliPct) || rateMilliPct < 1 || rateMilliPct > 30000
    ) return refusedRead(step, "unexpected_shape");
    return { kind: "taxed", label, rateMilliPct };
  } catch (error) {
    return refusedRead(step, readFailureCode(error));
  }
}

export function saleTaxBreakdown(subtotalCents: number, tax: AppointmentSaleTax): SaleTaxBreakdown {
  if (tax.kind !== "taxed" || tax.rateMilliPct === null) {
    return { subtotalCents, taxCents: 0, totalCents: subtotalCents, label: null };
  }
  const taxCents = Number(divRoundHalfUp(BigInt(subtotalCents) * BigInt(tax.rateMilliPct), 100000n));
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents, label: tax.label === null ? null : displayTaxLabel(tax.label) };
}

export function taxedTotalCents(subtotalCents: number, tax: AppointmentSaleTax): number {
  return saleTaxBreakdown(subtotalCents, tax).totalCents;
}

function dollars(cents: number): string {
  return `$${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

export function formatSaleTaxLine(breakdown: SaleTaxBreakdown): string | null {
  if (breakdown.label === null) return null;
  return `${dollars(breakdown.subtotalCents)} + ${dollars(breakdown.taxCents)} ${breakdown.label} = ${dollars(breakdown.totalCents)}`;
}
