import { divRoundHalfUp } from "@/lib/billing/tax/engine";
import { TAX_TIMEZONE_MISSING_MESSAGE, TAX_UNAVAILABLE_MESSAGE } from "@/lib/billing/tax/refusal-messages";
import { displayTaxLabel } from "@/lib/billing/tax/tax-label";
import { dbFailureCode, failureCode } from "@/lib/logging/error-class";

export type AppointmentSaleTax =
  | { kind: "off" }
  | { kind: "taxed"; label: string | null; rateMilliPct: number | null }
  | { kind: "refused"; message: string };

export type SaleTaxBreakdown = { subtotalCents: number; taxCents: number; totalCents: number; label: string | null };

type RpcClient = {
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

const REFUSED: AppointmentSaleTax = { kind: "refused", message: TAX_UNAVAILABLE_MESSAGE };

const READ_RETRY_MS = [250, 750];
const READ_RETRY_WINDOW_MS = 5000;
const PASSING_FAILURE_RE = /^(fetch_failed|unknown|PGRST00\d)$/;

// Constraint: the client library repeats a dropped GET itself, but never an rpc; both rpcs here only read.
// Constraint: no try starts 5 seconds after the first, so a hanging connection is not waited for again.
async function readAgainIfDropped(read: () => ReturnType<RpcClient["rpc"]>): Promise<{ data: unknown; error: unknown }> {
  const startedAt = performance.now();
  let answer = await read();
  for (const wait of READ_RETRY_MS) {
    if (!answer.error || !PASSING_FAILURE_RE.test(dbFailureCode(answer.error))) return answer;
    if (performance.now() - startedAt + wait >= READ_RETRY_WINDOW_MS) return answer;
    await new Promise((resolve) => setTimeout(resolve, wait));
    answer = await read();
  }
  return answer;
}

function refusedRead(step: "active" | "rate", code: string): AppointmentSaleTax {
  console.error(JSON.stringify({ event: "sale_tax_read_refused", step, code }));
  return REFUSED;
}

export async function loadAppointmentSaleTax(
  admin: RpcClient,
  studioId: string,
  appointmentId: string | null,
): Promise<AppointmentSaleTax> {
  let step: "active" | "rate" = "active";
  try {
    const active = await readAgainIfDropped(() => admin.rpc("studio_tax_active", { p_studio: studioId }));
    if (active.error) return refusedRead(step, dbFailureCode(active.error));
    if (typeof active.data !== "boolean") return refusedRead(step, "unexpected_shape");
    if (!active.data) return { kind: "off" };
    if (!appointmentId) return REFUSED;
    step = "rate";
    const rate = await readAgainIfDropped(() =>
      admin.rpc("appointment_sale_tax_rate", { p_studio_id: studioId, p_appointment_id: appointmentId }),
    );
    if (rate.error) return refusedRead(step, dbFailureCode(rate.error));
    const row = (Array.isArray(rate.data) ? rate.data[0] : rate.data) as
      | { result?: unknown; label?: unknown; rate_milli_pct?: unknown }
      | null
      | undefined;
    if (row?.result === "off") return { kind: "off" };
    if (row?.result === "timezone_missing") return { kind: "refused", message: TAX_TIMEZONE_MISSING_MESSAGE };
    if (row?.result !== "assessed") return refusedRead(step, failureCode(null, row?.result, "unexpected_shape"));
    const label = typeof row.label === "string" ? row.label : null;
    const rateMilliPct = typeof row.rate_milli_pct === "number" ? row.rate_milli_pct : null;
    if ((label === null) !== (rateMilliPct === null)) return refusedRead(step, "unexpected_shape");
    return { kind: "taxed", label, rateMilliPct };
  } catch (error) {
    return refusedRead(step, dbFailureCode(error));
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
