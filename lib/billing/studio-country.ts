import {
  currencyLabel,
  currencyName,
  parseJurisdiction,
  type PaymentCountry,
  type StudioPaymentJurisdiction,
} from "@/lib/billing/payment-jurisdiction";
import type { JurisdictionRead } from "@/lib/billing/payment-jurisdiction-server";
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

function countryInText(country: PaymentCountry): string {
  return country === "US" ? "the United States" : "Canada";
}

export function countryNotSet(read: JurisdictionRead | null): boolean {
  return read?.ok === false && read.reason === "missing";
}

export function jurisdictionFor(country: PaymentCountry): StudioPaymentJurisdiction {
  return country === "US" ? { country, currency: "usd" } : { country, currency: "cad" };
}

export function describeJurisdiction({ country, currency }: StudioPaymentJurisdiction): string {
  return `${countryLabel(country)} · ${currencyName(currency)} (${currencyLabel(currency)})`;
}

const BLOCK_REFUSAL = {
  payment_account: "refused_payment_account",
  payment_history: "refused_payment_history",
  books_history: "refused_books_history",
  platform_fee_on: "refused_platform_fee_on",
  tax_collection_on: "refused_tax_collection_on",
  unlisted_money_table: "refused_needs_review",
} as const;

export type CountryChangeBlock = keyof typeof BLOCK_REFUSAL;

export type StudioCountryView = {
  saved: StudioPaymentJurisdiction | null;
  hasPrices: boolean;
  blocked: CountryChangeBlock | null;
};

function isBlock(value: unknown): value is CountryChangeBlock {
  return typeof value === "string" && Object.hasOwn(BLOCK_REFUSAL, value);
}

export function parseStudioCountryView(row: unknown): StudioCountryView | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const saved = parseJurisdiction(r);
  if (!saved && (r.payment_country != null || r.payment_currency != null)) return null;
  if (typeof r.has_prices !== "boolean") return null;
  const blocked = r.change_blocked ?? null;
  if (blocked !== null && !isBlock(blocked)) return null;
  return { saved, hasPrices: r.has_prices, blocked };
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
  "refused_books_history",
  "refused_platform_fee_on",
  "refused_tax_collection_on",
  "refused_plan_checkout_open",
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

type Refusal = { message: (chosen: PaymentCountry) => string; support: boolean; fix?: CountryFix };

const EMAIL_TO_CHANGE = `If it is wrong, email ${CONTACT_EMAIL}.`;

export const COUNTRY_REFUSALS: Readonly<Record<Exclude<OwnerCountryResult, "initialized" | "changed" | "unchanged">, Refusal>> = {
  stale: { message: () => "The country was changed after you opened this page. Refresh to see the current setting.", support: false },
  not_owner: { message: () => "Only the studio owner can set the country and currency.", support: false },
  invalid_input: { message: () => "Choose Canada or the United States.", support: false },
  prices_unconfirmed: { message: () => "Your studio has prices or fees. Refresh the page, then confirm their currency before saving.", support: false },
  refused_payment_account: {
    message: () => `Stripe setup has started for your studio, so its country can't be changed here. ${EMAIL_TO_CHANGE}`,
    support: true,
  },
  refused_payment_history: {
    message: () => `Your studio already has payments or bills, so its country can't be changed here. ${EMAIL_TO_CHANGE}`,
    support: true,
  },
  refused_books_history: {
    message: () => `Your Books already hold amounts, so your studio's country can't be changed here. ${EMAIL_TO_CHANGE}`,
    support: true,
  },
  refused_platform_fee_on: {
    message: () => `You accepted Hone's platform fee for this country, so it can't be changed here. ${EMAIL_TO_CHANGE}`,
    support: true,
  },
  refused_tax_collection_on: {
    message: () => `Turn off tax collection before you change the country. If you can't turn it off, email ${CONTACT_EMAIL}.`,
    support: false,
    fix: "taxes",
  },
  refused_plan_checkout_open: {
    message: () => "A payment page for your Hone plan is open for the other country. Wait 35 minutes without paying there, then save again.",
    support: false,
  },
  refused_currency_history: {
    message: (chosen) => `Some of your recorded payments or bills are not in ${currencyName(jurisdictionFor(chosen).currency)}, so your studio can't be set to ${countryInText(chosen)}. Choose the country they belong to, or email ${CONTACT_EMAIL}.`,
    support: true,
  },
  refused_account_mismatch: {
    message: (chosen) => `Your Stripe account is not confirmed for ${countryInText(chosen)}. Choose the country of your Stripe account, or email ${CONTACT_EMAIL}.`,
    support: true,
  },
  refused_account_unobserved: {
    message: () => "Stripe hasn't confirmed your account's country yet. Refresh your Stripe status in Payment setup, then save again.",
    support: false,
    fix: "payment_setup",
  },
  refused_needs_review: {
    message: () => `Hone needs to check your studio's payment records before the country can be set. Email ${CONTACT_EMAIL}.`,
    support: true,
  },
};

export const SAVE_FAILED = "We couldn't confirm that the country was saved. Refresh the page to check, then try again.";

export function countryBlock(blocked: CountryChangeBlock): { text: string; fix?: CountryFix } {
  const refusal: Refusal = COUNTRY_REFUSALS[BLOCK_REFUSAL[blocked]];
  return { text: refusal.message("CA"), fix: refusal.fix };
}
