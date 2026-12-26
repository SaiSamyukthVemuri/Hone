import { SUPPORTED_JURISDICTIONS } from "@/lib/billing/jurisdiction-setup";
import type { PaymentCountry } from "@/lib/billing/payment-jurisdiction";

export const STUDIO_COUNTRY_OPTIONS: ReadonlyArray<{ country: PaymentCountry; label: string; money: string }> = [
  { country: "CA", label: "Canada", money: "Your clients pay in CAD. Hone bills you in USD." },
  { country: "US", label: "United States", money: "Your clients and your Hone subscription use USD." },
];

export const STUDIO_COUNTRY_REQUIRED = "Choose whether your studio is in Canada or the United States.";

export function parseStudioCountry(value: FormDataEntryValue | null): PaymentCountry | null {
  return SUPPORTED_JURISDICTIONS.find((pair) => pair.country === value)?.country ?? null;
}
