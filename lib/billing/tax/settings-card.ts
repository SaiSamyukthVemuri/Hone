import { formatRatePercent } from "@/lib/billing/tax/engine";

export type StudioTaxRow = {
  id: string;
  label: string;
  rate_milli_pct: number;
  effective_from: string;
  effective_to: string | null;
};

export type TaxCardRow = { id: string; label: string; rate: string; rateMilliPct: number; effectiveFrom: string; starts: string | null; withdrawable: boolean };

export function studioToday(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function studioYesterday(now: Date, timeZone: string): string {
  const [y, m, d] = studioToday(now, timeZone).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

export function isCalendarDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function formatCalendarDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(new Date(Date.UTC(y, m - 1, d)));
}

export function taxCardRows(taxes: readonly StudioTaxRow[], now: Date, timeZone: string): TaxCardRow[] {
  const today = studioToday(now, timeZone);
  return taxes
    .filter((t) => t.effective_to === null || t.effective_to >= today)
    .map((t) => ({
      id: t.id,
      label: t.label,
      rate: `${formatRatePercent(t.rate_milli_pct)}%`,
      rateMilliPct: t.rate_milli_pct,
      effectiveFrom: t.effective_from,
      starts: t.effective_from > today ? `Starts ${formatCalendarDate(t.effective_from)}` : null,
      withdrawable: t.effective_from >= today,
    }));
}
