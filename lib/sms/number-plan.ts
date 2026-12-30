import type { SupabaseClient } from "@supabase/supabase-js";
import { readOwnNumberPlan } from "./own-number-plan";
import { numberInScope, numberPlanException } from "./studio-allowlist";

export type NumberPlan = "ok" | "no_plan" | "unreadable";

const PAID: ReadonlySet<unknown> = new Set(["active", "canceling"]);
const NOT_PAID: ReadonlySet<unknown> = new Set(["past_due", "paused", "canceled"]);

// Constraint: a new number needs a paid subscription today; free access and days of grace buy nothing.
export async function planForNewNumber(admin: SupabaseClient, studioId: string, now: Date = new Date()): Promise<NumberPlan> {
  if (!numberInScope(studioId)) return "no_plan";
  if (numberPlanException(studioId)) return "ok";
  try {
    const { data, error } = await admin.rpc("hone_admin_subscriptions", { p_studio: studioId });
    if (error || !Array.isArray(data) || data.length > 1) return "unreadable";
    const [plan] = data as { studio_id?: unknown; status?: unknown; cancel_at?: unknown }[];
    if (!plan) return "no_plan";
    if (plan.studio_id !== studioId) return "unreadable";
    if (NOT_PAID.has(plan.status)) return "no_plan";
    if (!PAID.has(plan.status)) return "unreadable";
    if (plan.cancel_at == null) return "ok";
    const ends = Date.parse(String(plan.cancel_at));
    return Number.isNaN(ends) ? "unreadable" : ends > now.getTime() ? "ok" : "no_plan";
  } catch {
    return "unreadable";
  }
}

// Constraint: a number that exists already follows 0722, the rule its texts follow.
export async function planForHeldNumber(admin: SupabaseClient, studioId: string): Promise<NumberPlan> {
  const plan = await readOwnNumberPlan(admin, studioId);
  return plan === "runs" ? "ok" : plan === "no_plan" ? "no_plan" : "unreadable";
}
