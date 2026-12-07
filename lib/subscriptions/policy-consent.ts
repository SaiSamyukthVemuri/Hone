export const POLICY_CONSENT_REQUIRED = "Please confirm you agree to the current Terms of Service and Privacy Policy.";

export function policyConsentGiven(value: FormDataEntryValue | null): boolean {
  return value === "on" || value === "true";
}
