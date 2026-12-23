import { SUPPORTED_JURISDICTIONS } from "@/lib/billing/jurisdiction-setup";
import type { PaymentCountry } from "@/lib/billing/payment-jurisdiction";

export const STUDIO_COUNTRY_OPTIONS: ReadonlyArray<{ country: PaymentCountry; label: string; currency: string }> = [
  { country: "CA", label: "Canada", currency: "CAD" },
  { country: "US", label: "United States", currency: "USD" },
];

export const STUDIO_COUNTRY_REQUIRED = "Choose whether your studio is in Canada or the United States.";

export function parseStudioCountry(value: FormDataEntryValue | null): PaymentCountry | null {
  return SUPPORTED_JURISDICTIONS.find((pair) => pair.country === value)?.country ?? null;
}
