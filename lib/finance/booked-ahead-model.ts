import { resolveAuthoritativeSessionPaymentAmount, type AuthoritativeCustomPricingInput, type AuthoritativeServiceInput } from "@/lib/billing/session-payment-amount";
import type { AheadWeek } from "@/lib/booking/reporting-period";
import { localDateString } from "@/lib/booking/tz";

export type AheadPrice = { known: true; cents: number } | { known: false; why: "none" | "unclear" };
export type AheadVisit = { id: string; startsAt: string; clientName: string; serviceName: string | null; practitionerId: string | null; minutes: number | null; price: AheadPrice };
export type AheadSum = { visits: number; cents: number | null; withoutPrice: number; minutes: number | null };
export type AheadDay = AheadSum & { date: string; list: AheadVisit[] };
export type Ahead = AheadSum & { week: AheadWeek; days: AheadDay[] };

// Constraint: the one price rule for work ahead, the same one a charge uses: the client's own, else the service's.
export function aheadPrice(service: AuthoritativeServiceInput, minutes: number | null, own: readonly AuthoritativeCustomPricingInput[], visitDay: string): AheadPrice {
  const found = resolveAuthoritativeSessionPaymentAmount({ service, appointmentDurationMinutes: minutes, customPricing: own, today: visitDay });
  if (found.kind === "resolved") return { known: true, cents: found.amountCents };
  if (found.kind === "free") return { known: true, cents: 0 };
  return { known: false, why: found.kind === "missing_price" || found.kind === "missing_service" ? "none" : "unclear" };
}

// Constraint: a visit without a price is counted and named, never added as zero.
export function sumOf(list: readonly Pick<AheadVisit, "price" | "minutes">[]): AheadSum {
  const priced = list.flatMap((v) => (v.price.known ? [v.price.cents] : []));
  const cents = priced.reduce((sum, n) => {
    if (n < 0 || !Number.isSafeInteger(n) || !Number.isSafeInteger(sum + n)) throw new Error("Invalid projected value");
    return sum + n;
  }, 0);
  return { visits: list.length, cents: list.length > 0 && priced.length === 0 ? null : cents, withoutPrice: list.length - priced.length, minutes: bookedMinutes(list) };
}

export function bookedMinutes(list: readonly { minutes: number | null }[]): number | null {
  let total = 0;
  for (const { minutes } of list) {
    if (minutes === null || minutes <= 0 || !Number.isSafeInteger(minutes) || !Number.isSafeInteger(total + minutes)) return null;
    total += minutes;
  }
  return total;
}

export function buildAhead(week: AheadWeek, days: readonly string[], visits: readonly AheadVisit[], timezone: string): Ahead {
  const sorted = [...visits].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id));
  const byDay = new Map<string, AheadVisit[]>(days.map((day) => [day, []]));
  for (const v of sorted) {
    const list = byDay.get(localDateString(new Date(v.startsAt), timezone));
    if (!list) throw new Error("A booked visit is outside the chosen days");
    list.push(v);
  }
  return { week, days: [...byDay].map(([date, list]) => ({ date, list, ...sumOf(list) })), ...sumOf(sorted) };
}
