import {
  currencyLabel,
  currencyName,
  parseJurisdiction,
  type PaymentCountry,
  type StudioPaymentJurisdiction,
} from "@/lib/billing/payment-jurisdiction";
import { CONTACT_EMAIL } from "@/lib/marketing/content";

export const COUNTRY_CURRENCY_PATH = "/settings/payments/country";

export const COUNTRY_OPTIONS: ReadonlyArray<StudioPaymentJurisdiction & { label: string }> = [
  { country: "CA", currency: "cad", label: "Canada" },
  { country: "US", currency: "usd", label: "United States" },
];

export function parseCountry(value: unknown): PaymentCountry | null {
  return value === "CA" || value === "US" ? value : null;
}

export function countryLabel(country: PaymentCountry): string {
  return country === "US" ? "United States" : "Canada";
}

export function jurisdictionFor(country: PaymentCountry): StudioPaymentJurisdiction {
  return country === "US" ? { country, currency: "usd" } : { country, currency: "cad" };
}

export function describeJurisdiction({ country, currency }: StudioPaymentJurisdiction): string {
  return `${countryLabel(country)} · ${currencyName(currency)} (${currencyLabel(currency)})`;
}

export type CountryChangeBlock = "payment_account" | "payment_history" | "unlisted_money_table" | "tax_collection_on";

export type StudioCountryView = {
  saved: StudioPaymentJurisdiction | null;
  hasPrices: boolean;
  blocked: CountryChangeBlock | null;
};

const BLOCKS: ReadonlySet<string> = new Set(["payment_account", "payment_history", "unlisted_money_table", "tax_collection_on"]);

export function parseStudioCountryView(row: unknown): StudioCountryView | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const saved = parseJurisdiction(r);
  if (!saved && (r.payment_country != null || r.payment_currency != null)) return null;
  if (typeof r.has_prices !== "boolean") return null;
  if (r.change_blocked != null && (typeof r.change_blocked !== "string" || !BLOCKS.has(r.change_blocked))) return null;
  return { saved, hasPrices: r.has_prices, blocked: (r.change_blocked as CountryChangeBlock | null) ?? null };
}

export const OWNER_COUNTRY_RESULTS = [
  "initialized",
  "changed",
  "unchanged",
  "stale",
  "not_owner",
  "invalid_input",
  "prices_unconfirmed",
  "refused_payment_account",
  "refused_payment_history",
  "refused_tax_collection_on",
  "refused_currency_history",
  "refused_account_mismatch",
  "refused_account_unobserved",
  "refused_needs_review",
] as const;

export type OwnerCountryResult = (typeof OWNER_COUNTRY_RESULTS)[number];

export function parseOwnerCountryResult(value: unknown): OwnerCountryResult | null {
  return (OWNER_COUNTRY_RESULTS as readonly unknown[]).includes(value) ? (value as OwnerCountryResult) : null;
}

export type CountryFix = "taxes" | "payment_setup";

type Refusal = { message: (chosen: string) => string; support: boolean; fix?: CountryFix };

export const COUNTRY_REFUSALS: Readonly<Record<Exclude<OwnerCountryResult, "initialized" | "changed" | "unchanged">, Refusal>> = {
  stale: { message: () => "The country was changed in another window. Refresh to see the current setting.", support: false },
  not_owner: { message: () => "Only the studio owner can set the country and currency.", support: false },
  invalid_input: { message: () => "Choose Canada or the United States.", support: false },
  prices_unconfirmed: { message: () => "Confirm the currency of your existing prices before saving.", support: false },
  refused_payment_account: {
    message: () => "Your studio is connected to Stripe, so its country can't be changed here.",
    support: true,
  },
  refused_payment_history: {
    message: () => "Your studio already has payments recorded, so its country can't be changed here.",
    support: true,
  },
  refused_tax_collection_on: {
    message: () => "Turn off tax collection before you change the country.",
    support: false,
    fix: "taxes",
  },
  refused_currency_history: {
    message: (chosen) => `Your recorded payments are in another currency, so the studio can't be set to ${chosen} here.`,
    support: true,
  },
  refused_account_mismatch: {
    message: (chosen) => `Your Stripe account is registered in another country, so the studio can't be set to ${chosen} here.`,
    support: true,
  },
  refused_account_unobserved: {
    message: () => "Stripe hasn't confirmed your account's country yet. Refresh your Stripe status in Payment setup, then save again.",
    support: false,
    fix: "payment_setup",
  },
  refused_needs_review: {
    message: () => "Hone support needs to review your studio's payment records before the country can be set.",
    support: true,
  },
};

export const SUPPORT_NOTIFIED = "Hone support has been told and will contact you.";
export const SUPPORT_CONTACT = `Email ${CONTACT_EMAIL} and Hone support will sort it out.`;
export const SAVE_FAILED = "We couldn't save the country. Please try again.";

export const COUNTRY_BLOCK_MESSAGES: Readonly<Record<CountryChangeBlock, string>> = {
  payment_account: `Your studio is connected to Stripe, so its country can't be changed here. Email ${CONTACT_EMAIL} to change it.`,
  payment_history: `Your studio already has payments recorded in this currency, so its country can't be changed here. Email ${CONTACT_EMAIL} to change it.`,
  unlisted_money_table: `Hone support needs to review your studio's payment records before the country can be changed. Email ${CONTACT_EMAIL}.`,
  tax_collection_on: "Turn off tax collection in Taxes before you change the country.",
};
