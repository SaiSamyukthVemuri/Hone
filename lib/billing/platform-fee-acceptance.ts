import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { PLATFORM_FEE_BPS, platformFeeNotInstalled, platformFeeOn, withinPlatformFeeReadLimit } from "@/lib/billing/platform-fee";
import { PLATFORM_FEE_ACCEPT_FIRST, PLATFORM_FEE_CHECK_FAILED, PLATFORM_FEE_WORDING_VERSION, platformFeeWordingRefused } from "@/lib/billing/platform-fee-copy";

type FeeCurrency = "usd" | "cad";
// Constraint: required = no live payment without the fee: US, and Canada before the first card payment.
export type PlatformFeeStatus =
  // Constraint: nothing is shown to an exempt studio, nor to a paying Canadian one until its fee is prepared.
  | { kind: "hidden" }
  // Constraint: told before it connects Stripe that payments are refused; it is never kept from connecting.
  | { kind: "not_open" }
  | { kind: "unreadable"; currency: FeeCurrency; required: boolean }
  | { kind: "needs_acceptance"; currency: FeeCurrency; required: boolean; startsNow: boolean }
  | { kind: "accepted"; currency: FeeCurrency; required: boolean; acceptedAt: string; enabled: boolean };

// Constraint: an unknown answer counts as "it did", so a studio that takes payments today is never held up here.
async function neverTookCardPayment(studioId: string): Promise<boolean> {
  try {
    const { data, error } = await withinPlatformFeeReadLimit(createAdminClient().rpc("studio_took_card_payment", { p_studio_id: studioId }));
    return !error && data === false;
  } catch {
    return false;
  }
}

async function readExempt(studioId: string): Promise<boolean | "unreadable"> {
  try {
    const { data, error } = await withinPlatformFeeReadLimit(
      createAdminClient().from("studio_platform_fee_exemptions").select("exempt").eq("studio_id", studioId).order("position", { ascending: false }).limit(1).maybeSingle(),
    );
    if (platformFeeNotInstalled(error)) return false;
    return error ? "unreadable" : data?.exempt === true;
  } catch {
    return "unreadable";
  }
}

// Security: the studio id comes from the server-resolved studio of an owner.
export async function readPlatformFeeStatus(studioId: string): Promise<PlatformFeeStatus> {
  const read = await withinPlatformFeeReadLimit(getStudioPaymentJurisdiction(studioId)).catch(() => null);
  if (!read?.ok) return { kind: "hidden" };
  const currency = read.jurisdiction.currency as FeeCurrency;
  // Constraint: the switch off reads nothing more for a Canadian studio.
  if (!platformFeeOn() && currency !== "usd") return { kind: "hidden" };
  const exempt = await readExempt(studioId);
  if (exempt === true) return { kind: "hidden" };
  // Constraint: an exemption that cannot be read is never shown as "not open".
  if (!platformFeeOn()) return { kind: exempt === "unreadable" ? "hidden" : "not_open" };
  const isNew = await neverTookCardPayment(studioId);
  const required = currency === "usd" || isNew;
  const notPrepared: PlatformFeeStatus = { kind: required ? "not_open" : "hidden" };
  const refused = platformFeeWordingRefused(PLATFORM_FEE_WORDING_VERSION);
  // Constraint: a new studio's own acceptance also switches the fee on (0666); the others wait for Hone.
  const ask: PlatformFeeStatus = { kind: "needs_acceptance", currency, required, startsNow: isNew };
  // Constraint: a failed fee read changes nothing for a Canadian studio that already takes card payments.
  const failed: PlatformFeeStatus = required ? { kind: "unreadable", currency, required } : { kind: "hidden" };
  if (exempt === "unreadable") return failed;
  try {
    const admin = createAdminClient();
    const setting = await withinPlatformFeeReadLimit(
      admin.from("studio_platform_fee_settings").select("enabled, fee_bps, wording_version, terms_set_at").eq("studio_id", studioId).maybeSingle(),
    );
    if (platformFeeNotInstalled(setting.error)) return notPrepared;
    if (setting.error) return failed;
    if (isNew && !refused && !setting.data) return ask;
    if (setting.data?.fee_bps !== PLATFORM_FEE_BPS) return notPrepared;
    const acceptance = await withinPlatformFeeReadLimit(
      admin.from("studio_platform_fee_acceptances").select("accepted_at").eq("studio_id", studioId).eq("fee_bps", PLATFORM_FEE_BPS)
        // Constraint: an acceptance from before the last change of rate or wording does not count.
        .eq("wording_version", setting.data.wording_version).gte("accepted_at", setting.data.terms_set_at).order("accepted_at").limit(1).maybeSingle(),
    );
    if (acceptance.error) return failed;
    if (acceptance.data) return { kind: "accepted", currency, required, acceptedAt: String(acceptance.data.accepted_at), enabled: setting.data.enabled === true };
    // Constraint: only the wording this build shows can be accepted here.
    return setting.data.wording_version === PLATFORM_FEE_WORDING_VERSION && !refused ? ask : notPrepared;
  } catch {
    return failed;
  }
}

// Constraint: a Canadian studio that already takes card payments is never held; the others accept first.
export async function platformFeeHoldsStripeSetup(studioId: string): Promise<string | null> {
  if (!platformFeeOn()) return null;
  const status = await readPlatformFeeStatus(studioId);
  if (!("required" in status) || !status.required) return null;
  if (status.kind === "unreadable") return PLATFORM_FEE_CHECK_FAILED;
  return status.kind === "needs_acceptance" ? PLATFORM_FEE_ACCEPT_FIRST : null;
}
