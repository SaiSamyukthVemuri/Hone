import { STUDIO_COUNTRY_OPTIONS } from "@/lib/billing/signup-country";

export function StudioCountryChoice() {
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 font-medium">Where is your studio?</legend>
      {STUDIO_COUNTRY_OPTIONS.map(({ country, label, currency }) => (
        <label key={country} className="flex items-start gap-2 rounded border p-3">
          <input type="radio" name="country" value={country} required className="mt-1" />
          <span>
            <strong>{label}</strong>
            <span className="block text-sm">Your clients are charged in {currency}.</span>
          </span>
        </label>
      ))}
      <p className="text-sm">Your Hone subscription is billed in US dollars (USD) either way.</p>
    </fieldset>
  );
}
