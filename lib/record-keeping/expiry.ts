export const SUPPLY_EXPIRING_WITHIN_DAYS = 30;

export type SupplyExpiryState = "expired" | "today" | "expiring" | "neutral";

export function supplyExpiryState(
  expiryDate: string | null | undefined,
  todayIso: string,
): SupplyExpiryState {
  if (!expiryDate) return "neutral";
  const exp = expiryDate.slice(0, 10);
  const today = todayIso.slice(0, 10);
  if (exp < today) return "expired";
  if (exp === today) return "today";
  const dExp = Date.parse(`${exp}T00:00:00Z`);
  const dToday = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(dExp) || Number.isNaN(dToday)) return "neutral";
  const days = Math.round((dExp - dToday) / 86_400_000);
  return days <= SUPPLY_EXPIRING_WITHIN_DAYS ? "expiring" : "neutral";
}

export function supplyExpiryLabel(state: SupplyExpiryState): string | null {
  switch (state) {
    case "expired":
      return "Expired";
    case "today":
      return "Expires today";
    case "expiring":
      return "Expires soon";
    default:
      return null;
  }
}

export function supplyExpiryPrintMarker(
  expiryDate: string | null | undefined,
  todayIso: string,
): string {
  const label = supplyExpiryLabel(supplyExpiryState(expiryDate, todayIso));
  return label ? ` (${label.toLowerCase()})` : "";
}

export function isSupplyDiscarded(
  dateDiscarded: string | null | undefined,
): boolean {
  return dateDiscarded != null && dateDiscarded !== "";
}

export function summarizeSupplyExpiry(
  items: ReadonlyArray<{
    expiry_date: string | null;
    date_discarded?: string | null;
    used_up_on?: string | null;
  }>,
  todayIso: string,
): { expired: number; expiring: number } {
  let expired = 0;
  let expiring = 0;
  for (const it of items) {
    if (isSupplyDiscarded(it.date_discarded) || it.used_up_on != null) continue;
    const s = supplyExpiryState(it.expiry_date, todayIso);
    if (s === "expired") expired += 1;
    else if (s === "today" || s === "expiring") expiring += 1;
  }
  return { expired, expiring };
}

export function supplyExpiryHorizon(
  todayIso: string,
  withinDays: number = SUPPLY_EXPIRING_WITHIN_DAYS,
): string {
  const dToday = Date.parse(`${todayIso.slice(0, 10)}T00:00:00Z`);
  return new Date(dToday + withinDays * 86_400_000).toISOString().slice(0, 10);
}
