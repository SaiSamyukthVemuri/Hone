import { divideHalfUp, percentOf } from "./money";
import { lastOfMonth } from "./periods";

export const COMMISSION_MODALITIES = ["electrolysis", "laser", "consultation"] as const;
export type CommissionModality = (typeof COMMISSION_MODALITIES)[number];

export type Tier = { from_cents: number; bps: number };
export type Pay =
  | { type: "percent"; bps: number }
  | { type: "tiers"; tiers: Tier[] }
  | { type: "fixed"; cents: number; earned: "completed" | "paid" }
  | { type: "none" };
export type AppliesTo = { all: true } | { services: string[] } | { modalities: CommissionModality[] };
export type Rule = { id: string; for: AppliesTo; pay: Pay };

export type Agreement = {
  id: string;
  practitioner_id: string | null;
  version: number;
  effective_from: string;
  effective_to: string | null;
  rules: Rule[];
  created_at?: string;
};

/** Commission on everything counted so far. A line is always this after the event less this before it. */
export function commissionOn(pay: Pay, counted: number): number {
  if (counted <= 0) return 0;
  if (pay.type === "percent") return percentOf(counted, pay.bps);
  // Paid out of what came in, so a set amount is never more than the money behind it.
  if (pay.type === "fixed") return Math.min(pay.cents, counted);
  if (pay.type === "none") return 0;
  let weighted = 0;
  pay.tiers.forEach((t, i) => {
    const slice = Math.min(counted, pay.tiers[i + 1]?.from_cents ?? Infinity) - t.from_cents;
    if (slice > 0) weighted += slice * t.bps;
  });
  return divideHalfUp(weighted, 10000);
}

/** A service rule beats a treatment-type rule, which beats the rule for everything else. */
export function ruleFor(rules: readonly Rule[], visit: { serviceId: string | null; modality: string | null }): Rule {
  const byService = visit.serviceId ? rules.find((r) => "services" in r.for && r.for.services.includes(visit.serviceId!)) : undefined;
  const byType = visit.modality ? rules.find((r) => "modalities" in r.for && (r.for.modalities as string[]).includes(visit.modality!)) : undefined;
  const rule = byService ?? byType ?? rules.find((r) => "all" in r.for);
  if (!rule) throw new Error("an agreement needs a rule for everything else");
  return rule;
}

/** The version that starts latest among those covering the day; so a temporary rate ends by itself and the earlier one returns. */
export function agreementOn(agreements: readonly Agreement[], practitionerId: string, day: string): Agreement | null {
  const pick = (who: string | null) =>
    agreements
      .filter((a) => a.practitioner_id === who && a.effective_from <= day && (a.effective_to === null || a.effective_to >= day))
      .sort((a, b) => (a.effective_from === b.effective_from ? b.version - a.version : a.effective_from < b.effective_from ? 1 : -1))[0] ?? null;
  return pick(practitionerId) ?? pick(null);
}

const whole = (n: unknown, max: number): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= max;

/** What is wrong with these rules, in words for the owner. Empty means they can be saved. The database checks the same things. */
export function ruleProblems(rules: readonly Rule[]): string[] {
  const out = new Set<string>();
  const seen = new Set<string>();
  if (rules.filter((r) => "all" in r.for).length !== 1) out.add("Choose one rate for everything else.");
  if (new Set(rules.map((r) => r.id)).size !== rules.length || rules.length > 50) out.add("These rules couldn't be read. Refresh and try again.");
  for (const r of rules) {
    const keys = "services" in r.for ? r.for.services.map((s) => `s:${s}`) : "modalities" in r.for ? r.for.modalities.map((m) => `m:${m}`) : [];
    if (!("all" in r.for) && keys.length === 0) out.add("Choose what each special rate covers.");
    for (const k of keys) {
      if (seen.has(k)) out.add("Two rates cover the same treatment. Keep one of them.");
      seen.add(k);
    }
    const p = r.pay;
    if (p.type === "percent" && !whole(p.bps, 10000)) out.add("A rate must be between 0% and 100%.");
    if (p.type === "fixed" && !whole(p.cents, 200000)) out.add("A set amount must be between $0 and $2,000.");
    if (p.type === "tiers") {
      if (p.tiers.length < 1 || p.tiers.length > 10 || p.tiers.some((t) => !whole(t.bps, 10000))) out.add("A rate must be between 0% and 100%.");
      if (p.tiers.some((t) => !whole(t.from_cents, 100000000)) || p.tiers[0]?.from_cents !== 0 || p.tiers.some((t, i) => i > 0 && t.from_cents <= p.tiers[i - 1].from_cents))
        out.add("Each step must start at a higher amount than the one before.");
    }
  }
  return [...out];
}

/** Steps count a calendar month, so an agreement with steps covers whole months. */
export function monthProblem(rules: readonly Rule[], from: string, to: string | null): string | null {
  if (!hasTiers(rules)) return null;
  if (from.slice(8) !== "01") return "Rates with steps count a whole month. Start on the 1st.";
  return to !== null && to !== lastOfMonth(to) ? "Rates with steps count a whole month. End on the last day of a month." : null;
}

export const hasTiers = (rules: readonly Rule[]) => rules.some((r) => r.pay.type === "tiers");
