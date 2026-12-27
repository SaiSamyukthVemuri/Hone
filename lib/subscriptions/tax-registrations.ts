import Stripe from "stripe";
import { TAX_PLACES, type TaxKind, type TaxPlace } from "./tax-places";

export type TaxRegistration = {
  id: string;
  place: TaxPlace | null;
  label: string;
  kind: TaxKind | null;
  state: "active" | "coming" | "ended";
  from: number;
  until: number | null;
};

export type TaxSettings = { ready: boolean; missing: string[]; office: { country: string; state: string | null } | null; code: string | null; behavior: string | null };

const STATE = { active: "active", scheduled: "coming", expired: "ended" } as const;

function taxRegistration(r: Stripe.Tax.Registration): TaxRegistration {
  const { ca, us } = r.country_options;
  const region = us?.type === "state_sales_tax" ? us.state : ca?.type === "province_standard" ? ca.province_standard?.province : null;
  const known = us ? us.type === "state_sales_tax" : ca !== undefined;
  const place = known ? TAX_PLACES.find((p) => p.country === r.country && p.region === (region ?? null)) ?? null : null;
  return {
    id: r.id, place, label: place?.name ?? [r.country, us?.state].filter(Boolean).join(" "),
    kind: ca?.type === "standard" || ca?.type === "simplified" ? ca.type : null,
    state: STATE[r.status], from: r.active_from, until: r.expires_at,
  };
}

function ours(r: Stripe.Tax.Registration, live: boolean) {
  if (r.livemode !== live) throw new Error("Unexpected tax registration");
  return taxRegistration(r);
}

export async function readTaxSettings(stripe: Stripe, live: boolean): Promise<TaxSettings> {
  const settings = await stripe.tax.settings.retrieve();
  if (settings.livemode !== live) throw new Error("Unexpected tax settings");
  const office = settings.head_office?.address;
  return {
    ready: settings.status === "active",
    missing: settings.status_details.pending?.missing_fields ?? [],
    office: office?.country ? { country: office.country, state: office.state } : null,
    code: settings.defaults.tax_code,
    behavior: settings.defaults.tax_behavior,
  };
}

export async function readTaxRegistrations(stripe: Stripe, live: boolean): Promise<TaxRegistration[]> {
  const all: TaxRegistration[] = [];
  for await (const r of stripe.tax.registrations.list({ status: "all", limit: 100 })) all.push(ours(r, live));
  return all;
}

export type NewTaxRegistration = { place: TaxPlace; kind: TaxKind | null; from: "now" | number };

export async function addTaxRegistration(stripe: Stripe, live: boolean, { place, kind, from }: NewTaxRegistration, key: string) {
  const options: Parameters<Stripe["tax"]["registrations"]["create"]>[0]["country_options"] = place.country === "US"
    ? { us: { state: place.region!, type: "state_sales_tax" } }
    : { ca: place.region ? { type: "province_standard", province_standard: { province: place.region } } : { type: kind! } };
  return ours(await stripe.tax.registrations.create({ country: place.country, country_options: options, active_from: from }, { idempotencyKey: key }), live);
}

export type TaxEnd = "now" | number | "before its start";
const CANCEL_LEAD_SECONDS = 20;

// Constraint: Stripe keeps a planned start and blocks its place until then, so it is moved up and lasts a second.
export async function endTaxRegistration(stripe: Stripe, live: boolean, id: string, at: TaxEnd, key: string) {
  const soon = Math.ceil(Date.now() / 1000) + CANCEL_LEAD_SECONDS;
  const [change, idempotencyKey] = at === "before its start" ? [{ active_from: soon, expires_at: soon + 1 }, `${key}-${soon}`] : [{ expires_at: at }, key];
  return ours(await stripe.tax.registrations.update(id, change, { idempotencyKey }), live);
}

export type StripeRefusal = { said: string };

// Constraint: only a refusal proves that nothing changed; a timeout or a server fault does not.
export function stripeRefusal(error: unknown): StripeRefusal | null {
  const { StripeInvalidRequestError, StripePermissionError, StripeAuthenticationError } = Stripe.errors;
  if (error instanceof StripeInvalidRequestError) return { said: error.message };
  if (error instanceof StripePermissionError || error instanceof StripeAuthenticationError) return { said: "Hone's key may not change tax settings." };
  return null;
}
