"use server";

import { ACCOUNT_MISMATCH_MESSAGE } from "@/lib/stripe/studio-platform";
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

function sanitizeForUser(err: unknown): string {
  if (err instanceof Error && SAFE_USER_FACING_MESSAGES.has(err.message)) {
    return err.message;
  }
  return GENERIC_STRIPE_ERROR;
}

function isNextRedirect(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const digest = (err as Record<string, unknown>).digest;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

export async function startStripeConnectOnboardingAction(): Promise<void> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    throw new Error("Only the studio owner can connect Stripe.");
  }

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
    throw new Error(sanitizeForUser(err));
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
    throw new Error(sanitizeForUser(err));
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

export async function openStripeDashboardAction(): Promise<void> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    throw new Error("Only the studio owner can open the Stripe dashboard.");
  }

  const admin = createAdminClient();
  const { data: settings } = await admin
    .from("studio_payment_settings")
    .select("stripe_account_id, stripe_charges_enabled, stripe_payouts_enabled")
    .eq("studio_id", studio.id)
    .eq("stripe_livemode", inferStripeLivemode())
    .maybeSingle();
  if (!settings?.stripe_account_id) {
    throw new Error("No Stripe account yet. Complete onboarding first.");
  }
  if (!settings.stripe_charges_enabled && !settings.stripe_payouts_enabled) {
    throw new Error(
      "Stripe dashboard is available after onboarding is complete.",
    );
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
    throw new Error(sanitizeForUser(err));
  }

  redirect(url);
}
