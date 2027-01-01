"use server";

import { ACCOUNT_MISMATCH_MESSAGE, StripePlatformUnavailableError, type StudioPlatformRefusal } from "@/lib/stripe/studio-platform";
import { actionFailed } from "@/lib/actions/action-result";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import {
  createOrLoadConnectedAccountForStudio,
  createConnectOnboardingLink,
  createExpressDashboardLoginLink,
  refreshAccountStatusFromStripe,
  type AccountStatusSnapshot,
} from "@/lib/stripe/account";
import { getAppOrigin, inferStripeLivemode } from "@/lib/stripe/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { platformFeeHoldsStripeSetup } from "@/lib/billing/platform-fee-acceptance";
import { dbErrorCode, thrownErrorClass, stripeErrorFields } from "@/lib/logging/error-class";

const GENERIC_STRIPE_ERROR =
  "Stripe could not complete that action. Please try again.";

const SAFE_USER_FACING_MESSAGES: ReadonlySet<string> = new Set([
  "Only the studio owner can connect Stripe.",
  "Only the studio owner can refresh Stripe status.",
  "Only the studio owner can open the Stripe dashboard.",
  "No Stripe account yet. Start onboarding first.",
  "No Stripe account yet. Complete onboarding first.",
  "Stripe dashboard is available after onboarding is complete.",
  "Stripe onboarding is already starting in another window. Refresh in a few seconds.",
  ACCOUNT_MISMATCH_MESSAGE,
]);

function logInternal(event: string, detail: unknown) {
  try {
    console.error(
      JSON.stringify({ event, detail, timestamp: new Date().toISOString() }),
    );
  } catch {
    console.error(event, detail);
  }
}

const COUNTRY_NOT_SET = "Your studio's country is not set yet. Set it in Settings, under Country & currency, then connect Stripe.";
const COUNTRY_UNCONFIRMED = "Hone could not confirm this studio's payment country. Contact Hone support.";
const COUNTRY_NOT_AVAILABLE = "Payments are not available for this studio's payment country yet. Contact Hone support.";

const PLATFORM_REFUSAL_MESSAGE: Record<StudioPlatformRefusal, string> = {
  missing: COUNTRY_NOT_SET,
  invalid: COUNTRY_UNCONFIRMED,
  jurisdiction_unverified: COUNTRY_UNCONFIRMED,
  platform_not_configured: COUNTRY_NOT_AVAILABLE,
  invalid_key: COUNTRY_NOT_AVAILABLE,
  platform_keys_identical: COUNTRY_NOT_AVAILABLE,
  mode_mismatch: COUNTRY_NOT_AVAILABLE,
  platform_mismatch: "This studio's payment country does not match its Stripe account. Contact Hone support.",
  account_mismatch: ACCOUNT_MISMATCH_MESSAGE,
  read_failed: "Hone could not check this studio's payment setup. Wait a moment, then try again.",
};

function knownRefusal(err: unknown): string | null {
  if (err instanceof StripePlatformUnavailableError) return PLATFORM_REFUSAL_MESSAGE[err.reason];
  return err instanceof Error && SAFE_USER_FACING_MESSAGES.has(err.message) ? err.message : null;
}

function sanitizeForUser(err: unknown): string {
  return knownRefusal(err) ?? GENERIC_STRIPE_ERROR;
}

function refuseOrThrow(err: unknown): StripeRedirectRefusal {
  const known = knownRefusal(err);
  if (known) return actionFailed(known);
  throw new Error(GENERIC_STRIPE_ERROR);
}

type StripeRedirectRefusal = { ok: false; error: string };

function isNextRedirect(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const digest = (err as Record<string, unknown>).digest;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

export async function startStripeConnectOnboardingAction(): Promise<StripeRedirectRefusal> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return actionFailed("Only the studio owner can connect Stripe.");
  }

  const feeHold = await platformFeeHoldsStripeSetup(studio.id);
  if (feeHold) return actionFailed(feeHold);

  let stripeAccountId: string;
  try {
    const result = await createOrLoadConnectedAccountForStudio(studio.id);
    stripeAccountId = result.stripeAccountId;
  } catch (err) {
    if (isNextRedirect(err)) throw err;
    logInternal("start_onboarding_create_or_load_failed", {
      studioId: studio.id,
      errorClass: thrownErrorClass(err),
      ...stripeErrorFields(err),
    });
    return refuseOrThrow(err);
  }

  let url: string;
  try {
    url = await createConnectOnboardingLink({
      studioId: studio.id,
      stripeAccountId,
      appOrigin: getAppOrigin(),
    });
  } catch (err) {
    if (isNextRedirect(err)) throw err;
    logInternal("start_onboarding_link_failed", {
      studioId: studio.id,
      errorClass: thrownErrorClass(err),
      ...stripeErrorFields(err),
    });
    return refuseOrThrow(err);
  }

  redirect(url);
}

export type RefreshStatusResult =
  | { ok: true; status: AccountStatusSnapshot }
  | { ok: false; error: string };

export async function refreshStripeStatusAction(): Promise<RefreshStatusResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return {
      ok: false,
      error: "Only the studio owner can refresh Stripe status.",
    };
  }

  const admin = createAdminClient();
  const { data: settings, error: settingsErr } = await admin
    .from("studio_payment_settings")
    .select("stripe_account_id")
    .eq("studio_id", studio.id)
    .eq("stripe_livemode", inferStripeLivemode())
    .maybeSingle();
  if (settingsErr) {
    logInternal("refresh_status_settings_lookup_failed", {
      code: dbErrorCode(settingsErr),
      studioId: studio.id,
    });
    return { ok: false, error: GENERIC_STRIPE_ERROR };
  }
  if (!settings?.stripe_account_id) {
    return {
      ok: false,
      error: "No Stripe account yet. Start onboarding first.",
    };
  }

  try {
    const snapshot = await refreshAccountStatusFromStripe({
      studioId: studio.id,
      stripeAccountId: settings.stripe_account_id,
    });
    revalidatePath("/settings/payments", "layout");
    return { ok: true, status: snapshot };
  } catch (err) {
    logInternal("refresh_status_call_failed", {
      studioId: studio.id,
      errorClass: thrownErrorClass(err),
      ...stripeErrorFields(err),
    });
    return { ok: false, error: sanitizeForUser(err) };
  }
}

export async function openStripeDashboardAction(): Promise<StripeRedirectRefusal> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return actionFailed("Only the studio owner can open the Stripe dashboard.");
  }

  const admin = createAdminClient();
  const { data: settings } = await admin
    .from("studio_payment_settings")
    .select("stripe_account_id, stripe_charges_enabled, stripe_payouts_enabled")
    .eq("studio_id", studio.id)
    .eq("stripe_livemode", inferStripeLivemode())
    .maybeSingle();
  if (!settings?.stripe_account_id) {
    return actionFailed("No Stripe account yet. Complete onboarding first.");
  }
  if (!settings.stripe_charges_enabled && !settings.stripe_payouts_enabled) {
    return actionFailed("Stripe dashboard is available after onboarding is complete.");
  }

  let url: string;
  try {
    url = await createExpressDashboardLoginLink(studio.id, settings.stripe_account_id);
  } catch (err) {
    if (isNextRedirect(err)) throw err;
    logInternal("open_dashboard_failed", {
      studioId: studio.id,
      errorClass: thrownErrorClass(err),
      ...stripeErrorFields(err),
    });
    return refuseOrThrow(err);
  }

  redirect(url);
}
