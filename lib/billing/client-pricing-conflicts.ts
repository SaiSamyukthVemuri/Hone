import type { ClientPricing } from "@/lib/types/database";

export type ClientPricingConflict = { serviceName: string; effectiveFrom: string; pricesCents: number[] };

// Constraint: same tie rule as session-payment-amount.ts, which refuses the charge; the test compares both.
export function findBlockingPriceConflicts(
  rows: readonly Pick<ClientPricing, "service_name" | "effective_from" | "price_cents">[],
  today: string,
): ClientPricingConflict[] {
  const current = rows.filter((row) => row.effective_from <= today);
  const serviceKey = (name: string) => name.trim().toLowerCase();
  const conflicts: ClientPricingConflict[] = [];
  for (const key of new Set(current.map((row) => serviceKey(row.service_name)))) {
    const own = current.filter((row) => serviceKey(row.service_name) === key);
    const latest = own.reduce((max, row) => (row.effective_from > max ? row.effective_from : max), "");
    const newest = own.filter((row) => row.effective_from === latest);
    const pricesCents = [...new Set(newest.map((row) => row.price_cents))].sort((a, b) => a - b);
    if (pricesCents.length > 1) {
      conflicts.push({ serviceName: newest[0].service_name.trim(), effectiveFrom: latest, pricesCents });
    }
  }
  return conflicts;
}
