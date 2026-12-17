import "server-only";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { getStripe, getStripeFor } from "@/lib/stripe/server";
import { routeStripePlatform, type PlatformRefusal, type StripePlatform } from "@/lib/stripe/platform-routing";
import { parseStripeSecretKey } from "@/lib/stripe/key-shape";

export type PlatformPurpose = "new_money" | "existing_account";

export type StudioPlatformRefusal = PlatformRefusal | "read_failed" | "missing" | "invalid" | "platform_mismatch" | "account_mismatch";

export type StudioPlatform = { ok: true; platform: StripePlatform } | { ok: false; reason: StudioPlatformRefusal };

const deploymentLivemode = (env: Readonly<Record<string, string | undefined>>): boolean =>
  parseStripeSecretKey(env.STRIPE_SECRET_KEY ?? "")?.mode === "live";

export type AccountBinding = "read_failed" | { bound: false } | { bound: true; accountId: string; recorded: StripePlatform | null };

export async function readAccountBinding(studioId: string, livemode: boolean): Promise<AccountBinding> {
  try {
    const { data, error } = await createAdminClient()
      .from("studio_payment_settings")
      .select("stripe_account_id, stripe_platform")
      .eq("studio_id", studioId)
      .eq("stripe_livemode", livemode)
      .not("stripe_account_id", "is", null)
      .limit(1);
    if (error) return "read_failed";
    const row = (Array.isArray(data) ? data[0] : null) as { stripe_account_id?: unknown; stripe_platform?: unknown } | null | undefined;
    if (!row) return { bound: false };
    if (typeof row.stripe_account_id !== "string" || !row.stripe_account_id) return "read_failed";
    if (row.stripe_platform == null) return { bound: true, accountId: row.stripe_account_id, recorded: null };
    if (row.stripe_platform === "CA" || row.stripe_platform === "US") return { bound: true, accountId: row.stripe_account_id, recorded: row.stripe_platform };
    return "read_failed";
  } catch {
    return "read_failed";
  }
}

export type PaymentIdentity = { accountId: string | null; livemode: boolean };

export async function resolveStudioPlatform(
  studioId: string,
  purpose: PlatformPurpose,
  env: Readonly<Record<string, string | undefined>> = process.env,
  payment?: PaymentIdentity,
): Promise<StudioPlatform> {
  const livemode = deploymentLivemode(env);
  const read = await getStudioPaymentJurisdiction(studioId);
  const binding = await readAccountBinding(studioId, livemode);
  if (binding === "read_failed") return { ok: false, reason: "read_failed" };
  if (payment && (payment.livemode !== livemode || !binding.bound || !payment.accountId || binding.accountId !== payment.accountId)) {
    return { ok: false, reason: "account_mismatch" };
  }
  const recorded: StripePlatform | null = binding.bound ? (binding.recorded ?? "CA") : null;

  const routeOwner = (owner: StripePlatform): StudioPlatform =>
    routeStripePlatform({ country: owner, currency: owner === "CA" ? "cad" : "usd" }, env);

  if (read.ok) {
    const byCountry = routeStripePlatform({ country: read.jurisdiction.country, currency: read.jurisdiction.currency }, env);
    if (!recorded) return byCountry;
    if (purpose === "existing_account") return routeOwner(recorded);
    if (read.jurisdiction.country !== recorded) return { ok: false, reason: "platform_mismatch" };
    return byCountry;
  }
  if (read.reason === "missing" && purpose === "existing_account" && binding.bound) {
    return routeOwner(binding.recorded ?? "CA");
  }
  return { ok: false, reason: read.reason };
}

export const ACCOUNT_MISMATCH_MESSAGE = "This payment was taken with a previous Stripe connection, so it can't be changed here. Contact support.";
const UNAVAILABLE_MESSAGE = "Payments are not available for this studio's payment country yet.";

export class StripePlatformUnavailableError extends Error {
  constructor(readonly reason: StudioPlatformRefusal) {
    super(reason === "account_mismatch" ? ACCOUNT_MISMATCH_MESSAGE : UNAVAILABLE_MESSAGE);
    this.name = "StripePlatformUnavailableError";
  }
}

export async function requireStripeForStudio(studioId: string, purpose: PlatformPurpose, payment?: PaymentIdentity): Promise<Stripe> {
  const route = await resolveStudioPlatform(studioId, purpose, process.env, payment);
  if (!route.ok) throw new StripePlatformUnavailableError(route.reason);
  if (route.platform === "CA") {
    const stripe = getStripe();
    return stripe;
  }
  const stripe = getStripeFor("US");
  return stripe;
}

export function stripeForStampedCountry(
  country: StripePlatform,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { ok: true; stripe: Stripe; platform: StripePlatform } | { ok: false; reason: StudioPlatformRefusal } {
  const route = routeStripePlatform({ country, currency: country === "CA" ? "cad" : "usd" }, env);
  if (!route.ok) return { ok: false, reason: route.reason };
  try {
    if (route.platform === "CA") {
      const stripe = getStripe();
      return { ok: true, stripe, platform: "CA" };
    }
    const stripe = getStripeFor("US");
    return { ok: true, stripe, platform: "US" };
  } catch {
    return { ok: false, reason: "platform_not_configured" };
  }
}
