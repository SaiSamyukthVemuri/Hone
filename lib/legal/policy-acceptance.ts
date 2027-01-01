import { POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON } from "./policy-dates";

export const PRIVACY_VERSION_HEADER = "x-hone-privacy-version";

// Security: only this constant is ever sent, after the form's value was found equal to it.
export const CURRENT_POLICY_HEADERS: Readonly<Record<string, string>> = { [PRIVACY_VERSION_HEADER]: PRIVACY_PUBLISHED_ON };

export const POLICY_ACCEPTED = `${POLICY_PUBLISHED_ON}.${PRIVACY_PUBLISHED_ON}`;

// Security: a page opened before a new text was published names the older one, and agrees to nothing new.
export function policyConsentGiven(value: FormDataEntryValue | null): boolean {
  return value === POLICY_ACCEPTED;
}

type Asked = { rpc(fn: string): PromiseLike<{ data: unknown; error?: unknown }> };

// Constraint: asked with the save's own headers, before any save, so no refusal leaves half behind.
export async function databaseSavesCurrentPolicy(db: Asked): Promise<boolean> {
  const [terms, privacy] = await Promise.all([db.rpc("current_terms_version"), db.rpc("current_privacy_version")]);
  if (!terms.error && !privacy.error && terms.data === POLICY_PUBLISHED_ON && privacy.data === PRIVACY_PUBLISHED_ON) return true;
  console.error(JSON.stringify({ event: "policy_version_not_in_force", terms: POLICY_PUBLISHED_ON, privacy: PRIVACY_PUBLISHED_ON, timestamp: new Date().toISOString() }));
  return false;
}
