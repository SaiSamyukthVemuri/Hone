// Codex P2 4817689370 (#1878): the current-policies box on both purchase forms (the first studio on /no-access, another
// studio on /signup), with the acceptance page's wording and links (app/(auth)/accept-invitation/AcceptForm.tsx), unchecked
// by default. The server's refusal and its message: lib/subscriptions/policy-consent.ts.

export function PolicyConsentCheckbox() {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" name="consent" required className="mt-0.5 h-4 w-4" />
      <span>
        I agree to the current{" "}
        <a href="/terms" className="underline" target="_blank" rel="noreferrer">
          Terms of Service
        </a>{" "}
        and{" "}
        <a href="/privacy" className="underline" target="_blank" rel="noreferrer">
          Privacy Policy
        </a>
        .
      </span>
    </label>
  );
}
