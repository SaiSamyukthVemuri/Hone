import { divRoundHalfUp } from "@/lib/billing/tax/engine";
import { TAX_HISTORY_UNKNOWN_MESSAGE, TAX_TIMEZONE_MISSING_MESSAGE, TAX_UNAVAILABLE_MESSAGE } from "@/lib/billing/tax/refusal-messages";

export type AppointmentSaleTax =
  | { kind: "off" }
  | { kind: "taxed"; label: string | null; rateMilliPct: number | null }
  | { kind: "refused"; message: string };

export type SaleTaxBreakdown = { subtotalCents: number; taxCents: number; totalCents: number; label: string | null };

type RpcClient = {
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

const REFUSED: AppointmentSaleTax = { kind: "refused", message: TAX_UNAVAILABLE_MESSAGE };

export async function loadAppointmentSaleTax(
  admin: RpcClient,
  studioId: string,
  appointmentId: string | null,
): Promise<AppointmentSaleTax> {
  try {
    const active = await admin.rpc("studio_tax_active", { p_studio: studioId });
    if (active.error || typeof active.data !== "boolean") return REFUSED;
    if (!active.data) return { kind: "off" };
    if (!appointmentId) return REFUSED;
    const rate = await admin.rpc("appointment_sale_tax_rate", { p_studio_id: studioId, p_appointment_id: appointmentId });
    if (rate.error) return REFUSED;
    const row = (Array.isArray(rate.data) ? rate.data[0] : rate.data) as
      | { result?: unknown; label?: unknown; rate_milli_pct?: unknown }
      | null
      | undefined;
    if (row?.result === "off") return { kind: "off" };
    if (row?.result === "timezone_missing") return { kind: "refused", message: TAX_TIMEZONE_MISSING_MESSAGE };
    if (row?.result === "tax_history_unknown") return { kind: "refused", message: TAX_HISTORY_UNKNOWN_MESSAGE };
    if (row?.result !== "assessed") return REFUSED;
    const label = typeof row.label === "string" ? row.label : null;
    const rateMilliPct = typeof row.rate_milli_pct === "number" ? row.rate_milli_pct : null;
    if ((label === null) !== (rateMilliPct === null)) return REFUSED;
    return { kind: "taxed", label, rateMilliPct };
  } catch {
    return REFUSED;
  }
}

export function saleTaxBreakdown(subtotalCents: number, tax: AppointmentSaleTax): SaleTaxBreakdown {
  if (tax.kind !== "taxed" || tax.rateMilliPct === null) {
    return { subtotalCents, taxCents: 0, totalCents: subtotalCents, label: null };
  }
  const taxCents = Number(divRoundHalfUp(BigInt(subtotalCents) * BigInt(tax.rateMilliPct), 100000n));
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents, label: tax.label };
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
