// Codex P2 4817689370 (#1878): a paid owner accepts the current Terms of Service and Privacy Policy before Checkout, exactly
// as an invited owner does on the acceptance page (app/(auth)/accept-invitation/actions.ts). The checkout server action
// refuses a purchase without it before anything is claimed, and the purchase command records the server's current versions
// on the open purchase (0430); the browser never sends a version. The box: components/billing/policy-consent.tsx.

export const POLICY_CONSENT_REQUIRED = "Please confirm you agree to the current Terms of Service and Privacy Policy.";

/** The box's own value ("on") or "true", as acceptInvitationAction accepts. */
export function policyConsentGiven(value: FormDataEntryValue | null): boolean {
  return value === "on" || value === "true";
}
