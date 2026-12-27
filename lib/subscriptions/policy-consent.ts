import { POLICY_PUBLISHED_ON, policyPublished, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { billingMode } from "./billing-mode";
import type { SubscriptionEnv } from "./plans";

// Constraint: saved with the charge under its version, so new words here need a new CHARGE_CONSENT_VERSION.
export const COMMERCIAL_AGREEMENT =
  "I confirm that I am authorized to subscribe on behalf of this business. I agree to Hone's Terms of Service and acknowledge its Privacy Policy.";

export const POLICY_CONSENT_REQUIRED =
  "Please confirm that you may subscribe for this business and that you agree to the current Terms of Service.";
export const POLICY_NOT_IN_FORCE =
  "Hone's new Terms of Service are not in effect yet, so you can't subscribe today. You were not charged. Please try again later or email hello@hone.care.";

// Constraint: only a test key may buy before the publish day, so the purchase can be rehearsed without real money.
export function policyInForce(env: SubscriptionEnv, at: Date = new Date()): boolean {
  try {
    if (billingMode(env) === "test") return true;
  } catch {
    return false;
  }
  return policyPublished(at) && policyPublished(at, PRIVACY_PUBLISHED_ON);
}

export class PolicyVersionNotSaved extends Error {}

type SavedRows = { data: { kind: string; text_version: string }[] | null; error: unknown };
export interface RowFilter extends PromiseLike<SavedRows> {
  eq(column: string, value: string): RowFilter;
  is(column: string, value: null): RowFilter;
}
// Constraint: "unknown", because Supabase's builder type is too deep for the compiler to match.
export type ConsentRows = { from(table: string): { select(columns: string): unknown } };

// Constraint: the database names the version it saves (0596, 0664), so only its rows prove it.
export async function requireCurrentPolicySaved(db: ConsentRows, of: { attempt: string; user: string; restart: string | null }): Promise<void> {
  const rows = (db.from("hone_checkout_consents").select("kind, text_version") as RowFilter)
    .eq("attempt_id", of.attempt).eq("user_id", of.user);
  const { data, error } = await (of.restart === null ? rows.is("request_id", null) : rows.eq("request_id", of.restart));
  if (error || !data) throw new Error("consent_not_recorded");
  const saved = (kind: string, day: string) => data.some((row) => row.kind === kind && row.text_version === day);
  if (saved("terms", POLICY_PUBLISHED_ON) && saved("privacy", PRIVACY_PUBLISHED_ON)) return;
  console.error(JSON.stringify({ event: "billing_policy_version_not_in_force", terms: POLICY_PUBLISHED_ON, privacy: PRIVACY_PUBLISHED_ON, timestamp: new Date().toISOString() }));
  throw new PolicyVersionNotSaved("policy_version_not_saved");
}
