import "server-only";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { getStripe, getStripeFor } from "@/lib/stripe/server";
import { routeStripePlatform, type PlatformRefusal, type StripePlatform } from "@/lib/stripe/platform-routing";

// HON-90. The ONE way server code gets a Stripe client for a STUDIO. The platform is resolved from the studio's own verified payment
// jurisdiction row (0214), read on the server by studio id -- never from the request, a form field, a header, or a connected-account id.
//
// TWO PURPOSES, because production holds studios whose connected account PREDATES jurisdiction rows (every pre-#824 account was created in
// Canada, and 0214 deliberately left such studios without a row until an operator verifies one):
//
//   * "new_money"       creating money or an account: a charge, a new connected account. REQUIRES a verified row. No row, no client.
//   * "existing_account" reading or servicing an account that ALREADY exists: status refresh, onboarding resume, dashboard link, card-on-file,
//                        and acting on an existing payment (refund, reconcile, cancel). A studio with NO row but an existing connected
//                        account keeps resolving to the CA platform, as it always has; that is the only case where an absent row means CA.
//
// A US platform is chosen ONLY by an explicit US row, under either purpose: never by default, never from a missing row. A row that is
// present but unreadable or invalid refuses under both. CA studios resolve to getStripe(), the existing client, unchanged.

export type PlatformPurpose = "new_money" | "existing_account";

export type StudioPlatformRefusal = PlatformRefusal | "read_failed" | "missing" | "invalid" | "platform_mismatch";

export type StudioPlatform = { ok: true; platform: StripePlatform } | { ok: false; reason: StudioPlatformRefusal };

/**
 * The studio's connected-account binding, read from studio_payment_settings (one row per account MODE).
 *   "read_failed"       the read itself failed
 *   { bound: false }    no account in any mode
 *   { bound: true, recorded }  an account exists; `recorded` is the platform that OWNS it (0402 stripe_platform), or null when none was
 *                       recorded (an account created by this code that crashed before recording it; never a legacy one, 0402 backfilled those to CA)
 *   "conflict"          the rows record two different platforms: refused, never guessed
 */
export type AccountBinding = "read_failed" | "conflict" | { bound: false } | { bound: true; recorded: StripePlatform | null };

export async function readAccountBinding(studioId: string): Promise<AccountBinding> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("studio_payment_settings")
      .select("stripe_account_id, stripe_platform")
      .eq("studio_id", studioId)
      .not("stripe_account_id", "is", null)
      .limit(10);
    if (error) return "read_failed";
    const rows = (Array.isArray(data) ? data : []) as Array<{ stripe_platform?: unknown }>;
    if (rows.length === 0) return { bound: false };
    const recorded = new Set<StripePlatform>();
    for (const r of rows) {
      if (r.stripe_platform === "CA" || r.stripe_platform === "US") recorded.add(r.stripe_platform);
      else if (r.stripe_platform != null) return "read_failed"; // a value the check constraint forbids: do not guess
    }
    if (recorded.size > 1) return "conflict";
    return { bound: true, recorded: recorded.size === 1 ? [...recorded][0] : null };
  } catch {
    return "read_failed";
  }
}

/**
 * HON-90 (Codex P1): WHICH PLATFORM OWNS AN EXISTING ACCOUNT is a fact recorded when the account was created (studio_payment_settings
 * .stripe_platform, migration 0402), NOT something derived from the studio's business country. Before #1821 every account, whatever the
 * studio's country, was created on the CA platform, so a US-stamped studio can hold a CA-owned account; routing it by its country would send
 * the account id through credentials that do not own it. 0402 backfilled every existing account to CA; an account created by this code records
 * its creating client's platform right after the binding. A NULL recorded platform falls back to the studio's verified jurisdiction.
 *
 *   existing_account  (servicing: refresh, onboarding, dashboard, card-on-file, refund, reconcile, cancel) uses the RECORDED platform when
 *                     there is one, else the jurisdiction (and CA for a studio with an account but no row, as before).
 *   new_money         still REQUIRES a verified jurisdiction row, and refuses ("platform_mismatch") when the recorded owner is a different
 *                     platform from the one the studio's country selects: new money is never sent to an account through the wrong platform.
 */
export async function resolveStudioPlatform(
  studioId: string,
  purpose: PlatformPurpose,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<StudioPlatform> {
  const read = await getStudioPaymentJurisdiction(studioId);
  const binding = await readAccountBinding(studioId);
  if (binding === "read_failed") return { ok: false, reason: "read_failed" };
  if (binding === "conflict") return { ok: false, reason: "platform_mismatch" };
  const recorded = binding.bound ? binding.recorded : null;

  const routeOwner = (owner: StripePlatform): StudioPlatform =>
    routeStripePlatform({ country: owner, currency: owner === "CA" ? "cad" : "usd" }, env);

  if (read.ok) {
    const byCountry = routeStripePlatform({ country: read.jurisdiction.country, currency: read.jurisdiction.currency }, env);
    if (!recorded) return byCountry;
    if (purpose === "existing_account") return routeOwner(recorded);
    // new_money: the studio's country and the account's owner must agree.
    if (read.jurisdiction.country !== recorded) return { ok: false, reason: "platform_mismatch" };
    return byCountry;
  }
  if (read.reason === "missing" && purpose === "existing_account" && binding.bound) {
    return routeOwner(recorded ?? "CA");
  }
  return { ok: false, reason: read.reason };
}

export class StripePlatformUnavailableError extends Error {
  constructor(readonly reason: StudioPlatformRefusal) {
    super("Payments are not available for this studio's payment country yet.");
    this.name = "StripePlatformUnavailableError";
  }
}

/** The Stripe client of the platform that owns this studio's connected account. Throws StripePlatformUnavailableError on a refusal. */
export async function requireStripeForStudio(studioId: string, purpose: PlatformPurpose): Promise<Stripe> {
  const route = await resolveStudioPlatform(studioId, purpose);
  if (!route.ok) throw new StripePlatformUnavailableError(route.reason);
  if (route.platform === "CA") {
    const stripe = getStripe();
    return stripe;
  }
  const stripe = getStripeFor("US");
  return stripe;
}

/**
 * The Stripe client for a country that is ALREADY authoritative: the country a provisioning claim stamped (0214). Used only where the
 * caller holds that stamp, so the platform and the payload of an account create can never come from two different reads of the studio's
 * jurisdiction. No database read, no purpose: the stamp is the verified pair (CA/cad or US/usd). A refusal never falls back to the other
 * platform.
 */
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
