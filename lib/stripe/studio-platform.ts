import "server-only";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { getStripe, getStripeFor } from "@/lib/stripe/server";
import { routeStripePlatform, type PlatformRefusal, type StripePlatform } from "@/lib/stripe/platform-routing";
import { parseStripeSecretKey } from "@/lib/stripe/key-shape";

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

export type StudioPlatformRefusal = PlatformRefusal | "read_failed" | "missing" | "invalid" | "platform_mismatch" | "account_mismatch";

export type StudioPlatform = { ok: true; platform: StripePlatform } | { ok: false; reason: StudioPlatformRefusal };

/** The deployment's Stripe mode, from the same key `inferStripeLivemode()` reads (a pure function of `env` so a caller can pass one). */
const deploymentLivemode = (env: Readonly<Record<string, string | undefined>>): boolean =>
  parseStripeSecretKey(env.STRIPE_SECRET_KEY ?? "")?.mode === "live";

/**
 * The studio's connected-account binding IN ONE MODE: the studio_payment_settings row for (studio, mode), which 0103 makes unique, so it
 * names at most one account. It reads that row only. It never reads, merges or compares the other mode's row (a studio may hold a CA-owned
 * test account and a US-owned live account at once), and there is no mode-less read anywhere.
 *   "read_failed"                                the read itself failed, or the row holds a value the check constraint forbids
 *   { bound: false }                             no account in THIS mode (a livemode-null placeholder row has no account and never matches)
 *   { bound: true, accountId, recorded }         an account exists; `recorded` is the platform that OWNS it (0402 stripe_platform), or null
 *                                                when none was recorded. A NULL means the account was bound before 0402/0404 by code that
 *                                                only ever used the CA platform (0402 backfilled the rows that existed; the gap until 0404
 *                                                can bind more). Since 0404 the bind itself records the owner, so no new NULL binding is
 *                                                made. NULL is therefore CA-owned (see the rule below)
 */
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
    return "read_failed"; // a value the check constraint forbids: do not guess
  } catch {
    return "read_failed";
  }
}

/** An existing payment being serviced: the account and mode it was made on. */
export type PaymentIdentity = { accountId: string | null; livemode: boolean };

/**
 * HON-90 (Codex P1): WHICH PLATFORM OWNS AN EXISTING ACCOUNT is a fact recorded when the account was created (studio_payment_settings
 * .stripe_platform, migration 0402), NOT something derived from the studio's business country. Before #1821 every account, whatever the
 * studio's country, was created on the CA platform, so a US-stamped studio can hold a CA-owned account.
 *
 * THE RULE (one key): resolve by (studio, THIS deployment's mode). That names exactly one settings row, and the platform is read from that
 * row only. The other mode's row, a placeholder row and a mode-less read never take part.
 *
 *   existing_account  (servicing) the RECORDED platform of this mode's row. A bound account with NO recorded platform is CA-owned (Codex P2,
 *                     deployment gap: pre-#1821 code created every account on the CA platform, whatever the studio's country), NEVER read
 *                     from the jurisdiction. The jurisdiction chooses a platform only when NO account is bound in this mode (a new account).
 *                     A studio with an account but no jurisdiction row resolves from the owner too.
 *   new_money         still REQUIRES a verified jurisdiction row, and refuses ("platform_mismatch") when this mode's recorded owner is a
 *                     different platform from the one the studio's country selects.
 *   `payment`         servicing an EXISTING payment: the payment's own account id and mode must equal this mode's row, otherwise a closed
 *                     refusal ("account_mismatch"). A payment is never sent through credentials resolved from a different account.
 */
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
  // A bound account with no recorded platform predates #1821's recording: it is CA-owned. Only an UNBOUND studio is routed by its country.
  const recorded: StripePlatform | null = binding.bound ? (binding.recorded ?? "CA") : null;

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
    return routeOwner(binding.recorded ?? "CA");
  }
  return { ok: false, reason: read.reason };
}

/** Fixed, truthful and id-free: a payment made through a Stripe connection the studio no longer has (a reconnect), so it cannot be serviced here. */
export const ACCOUNT_MISMATCH_MESSAGE = "This payment was taken with a previous Stripe connection, so it can't be changed here. Contact support.";
const UNAVAILABLE_MESSAGE = "Payments are not available for this studio's payment country yet.";

export class StripePlatformUnavailableError extends Error {
  constructor(readonly reason: StudioPlatformRefusal) {
    super(reason === "account_mismatch" ? ACCOUNT_MISMATCH_MESSAGE : UNAVAILABLE_MESSAGE);
    this.name = "StripePlatformUnavailableError";
  }
}

/** The Stripe client of the platform that owns this studio's connected account. Throws StripePlatformUnavailableError on a refusal. */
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
