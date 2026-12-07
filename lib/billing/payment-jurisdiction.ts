export type PaymentCountry = "CA" | "US";
export type PaymentCurrency = "cad" | "usd";

export type StudioPaymentJurisdiction = {
  country: PaymentCountry;
  currency: PaymentCurrency;
};

export function parseJurisdiction(row: {
  payment_country?: unknown;
  payment_currency?: unknown;
} | null | undefined): StudioPaymentJurisdiction | null {
  if (!row) return null;
  const { payment_country: country, payment_currency: currency } = row;
  if (country === "CA" && currency === "cad") return { country, currency };
  if (country === "US" && currency === "usd") return { country, currency };
  return null;
}

export function currencyLabel(currency: PaymentCurrency): "CAD" | "USD" {
  return currency === "usd" ? "USD" : "CAD";
}

export function currencyName(currency: PaymentCurrency): "Canadian dollars" | "US dollars" {
  return currency === "usd" ? "US dollars" : "Canadian dollars";
}

export function parsePaymentCurrency(value: unknown): PaymentCurrency | null {
  return value === "cad" || value === "usd" ? value : null;
}

export function checkDisplayedCurrency(
  serverCurrency: unknown,
  postedCurrency: unknown,
): "ok" | "unverified" | "changed" {
  const server = parsePaymentCurrency(serverCurrency);
  if (server === null) return "unverified";
  return parsePaymentCurrency(postedCurrency) === server ? "ok" : "changed";
}

export function formatMoney(cents: number, currency: PaymentCurrency | null): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const amount = `${sign}$${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  return currency === null ? `${amount} (currency unknown)` : `${amount} ${currencyLabel(currency)}`;
}

export type AccountCountryVerdict =
  | "match"
  // Stripe reported a different country. Fails closed everywhere.
  | "mismatch"
  // Stripe reported the account in two different countries (0214 persists
  // the later one as stripe_account_country_conflict). Neither report is
  // trusted, whichever matches the studio. Fails closed everywhere.
  | "conflict"
  // Never observed, on a Canadian studio: every account created before #824
  // was created in CA, so this is the legacy case and stays chargeable.
  | "unobserved_legacy_ca"
  // Never observed, on a non-Canadian studio: refused until observed.
  | "unobserved_refused";

export function accountCountryVerdict(
  studioCountry: PaymentCountry,
  observedAccountCountry: string | null | undefined,
  conflictingAccountCountry: string | null | undefined,
): AccountCountryVerdict {
  if (conflictingAccountCountry != null && conflictingAccountCountry !== "") {
    return "conflict";
  }
  if (observedAccountCountry == null || observedAccountCountry === "") {
    return studioCountry === "CA" ? "unobserved_legacy_ca" : "unobserved_refused";
  }
  return observedAccountCountry === studioCountry ? "match" : "mismatch";
}

export function accountCountryChargeable(verdict: AccountCountryVerdict): boolean {
  return verdict === "match" || verdict === "unobserved_legacy_ca";
}

export function accountCountryBlockingReason(
  verdict: AccountCountryVerdict,
): string | null {
  switch (verdict) {
    case "mismatch":
      return "The studio's Stripe account is registered in a different country than the studio's payment settings. No charge can be prepared until Hone support resolves it.";
    case "conflict":
      return "Stripe has reported conflicting countries for the studio's Stripe account. No charge can be prepared until Hone support resolves it.";
    case "unobserved_refused":
      return "Hone has not yet confirmed the country of the studio's Stripe account. Refresh the Stripe status in Settings, then try again.";
    default:
      return null;
  }
}

export const JURISDICTION_UNVERIFIED_REASON =
  "The studio's payment country and currency could not be verified. Refresh and try again.";
