import { POLICY_PUBLISHED_ON, policyPublished } from "@/lib/legal/policy-dates";
import { billingMode } from "./billing-mode";
import type { SubscriptionEnv } from "./plans";

export const POLICY_CONSENT_REQUIRED = "Please confirm you agree to the current Terms of Service and Privacy Policy.";
export const POLICY_NOT_IN_FORCE =
  "Hone's new Terms of Service are not in effect yet, so you can't subscribe today. You were not charged. Please try again later or email hello@hone.care.";

export function policyConsentGiven(value: FormDataEntryValue | null): boolean {
  return value === "on" || value === "true";
}

// Constraint: only a test key may buy before the publish day, so the purchase can be rehearsed without real money.
export function policyInForce(env: SubscriptionEnv, at: Date = new Date()): boolean {
  try {
    if (billingMode(env) === "test") return true;
  } catch {
    return false;
  }
  return policyPublished(at);
}

export class PolicyVersionNotSaved extends Error {}

type SavedRows = { data: { kind: string }[] | null; error: unknown };
export interface RowFilter extends PromiseLike<SavedRows> {
  eq(column: string, value: string): RowFilter;
  is(column: string, value: null): RowFilter;
}
// Constraint: "unknown", because Supabase's builder type is too deep for the compiler to match.
export type ConsentRows = { from(table: string): { select(columns: string): unknown } };

// Constraint: the database names the version it saves (0596), so only its own rows prove what this buyer accepted.
export async function requireCurrentPolicySaved(db: ConsentRows, of: { attempt: string; user: string; restart: string | null }): Promise<void> {
  const rows = (db.from("hone_checkout_consents").select("kind") as RowFilter)
    .eq("attempt_id", of.attempt).eq("user_id", of.user).eq("text_version", POLICY_PUBLISHED_ON);
  const { data, error } = await (of.restart === null ? rows.is("request_id", null) : rows.eq("request_id", of.restart));
  if (error || !data) throw new Error("consent_not_recorded");
  const kinds = new Set(data.map((row) => row.kind));
  if (kinds.has("terms") && kinds.has("privacy")) return;
  console.error(JSON.stringify({ event: "billing_policy_version_not_in_force", expected: POLICY_PUBLISHED_ON, timestamp: new Date().toISOString() }));
  throw new PolicyVersionNotSaved("policy_version_not_saved");
}
