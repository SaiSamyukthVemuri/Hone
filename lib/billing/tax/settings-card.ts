import { formatRatePercent } from "@/lib/billing/tax/engine";

export type StudioTaxRow = {
  label: string;
  rate_milli_pct: number;
  effective_from: string;
  effective_to: string | null;
};

export type TaxCardRow = { label: string; rate: string; starts: string | null };

function studioToday(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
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
      label: t.label,
      rate: `${formatRatePercent(t.rate_milli_pct)}%`,
      starts: t.effective_from > today ? `Starts ${formatCalendarDate(t.effective_from)}` : null,
    }));
}
