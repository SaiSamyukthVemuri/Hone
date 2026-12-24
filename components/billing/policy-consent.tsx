export function PolicyConsentCheckbox() {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" name="consent" required className="mt-0.5 h-4 w-4 shrink-0" />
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
