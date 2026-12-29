import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type { PaymentCountry } from "@/lib/billing/payment-jurisdiction";
import { inferStripeLivemode } from "./server";
import { requireStripeForStudio, resolveStudioPlatform, stripeForStampedCountry, StripePlatformUnavailableError } from "./studio-platform";
import { connectedAccountCreateParams, usAccountCreateParams } from "./account-create-params";
import { dbErrorCode, stripeErrorFields, thrownErrorClass } from "@/lib/logging/error-class";

function logInternalStripeError(event: string, detail: unknown) {
  try {
    console.error(
      JSON.stringify({ event, detail, timestamp: new Date().toISOString() }),
    );
  } catch {
    console.error(event, detail);
  }
}

export type CreateOrLoadResult = {
  stripeAccountId: string;
  livemode: boolean;
  alreadyProvisioned: boolean;
  accountCountryConfirmed?: boolean;
};

export async function createOrLoadConnectedAccountForStudio(
  studioId: string,
): Promise<CreateOrLoadResult> {
  const admin = createAdminClient();
  const livemode = inferStripeLivemode();

  const probe = await resolveStudioPlatform(studioId, "existing_account");
  if (!probe.ok && probe.reason === "read_failed") throw new Error("Could not start Stripe onboarding. Please try again.");
  if (!probe.ok) throw new StripePlatformUnavailableError(probe.reason);

  const { data: claimRows, error: claimErr } = await admin.rpc(
    "create_or_claim_stripe_account_provisioning",
    { p_studio_id: studioId, p_stripe_livemode: livemode },
  );
  if (claimErr) {
    logInternalStripeError("create_or_claim_provisioning_failed", {
      code: dbErrorCode(claimErr),
      studioId,
    });
    throw new Error("Could not start Stripe onboarding. Please try again.");
  }
  const claim = Array.isArray(claimRows) ? claimRows[0] : claimRows;
  if (!claim) {
    logInternalStripeError("create_or_claim_provisioning_empty", { studioId });
    throw new Error("Could not start Stripe onboarding. Please try again.");
  }

  if (claim.already_provisioned && claim.out_stripe_account_id) {
    return {
      stripeAccountId: claim.out_stripe_account_id,
      livemode: claim.out_stripe_livemode ?? livemode,
      alreadyProvisioned: true,
    };
  }

  if (!claim.should_execute_stripe_call) {
    if (claim.out_stripe_account_id) {
      return {
        stripeAccountId: claim.out_stripe_account_id,
        livemode: claim.out_stripe_livemode ?? livemode,
        alreadyProvisioned: false,
      };
    }
    throw new Error(
      "Stripe onboarding is already starting in another window. " +
        "Refresh in a few seconds.",
    );
  }

  const stamp = await readProvisioningStamp(admin, claim);
  if (!stamp || !stamp.country) {
    if (stamp?.fresh) await markProvisioningFailed(admin, claim, "payment_country_unverified", "payment_country_unverified");
    throw new Error(
      "Hone could not confirm the studio's payment country, so Stripe onboarding was not started.",
    );
  }

  const { country, fresh, created } = stamp;
  if (!claim.out_idempotency_key || Date.now() - created >= 20 * 60 * 60 * 1000) {
    logInternalStripeError("stripe_provisioning_needs_review", { attemptId: claim.attempt_id });
    throw new Error("Please contact support to check the previous Stripe setup before trying again.");
  }
  const platform = stripeForStampedCountry(country);
  if (!platform.ok) {
    if (fresh) await markProvisioningFailed(admin, claim, "payment_platform_unavailable", "payment_platform_unavailable");
    throw new StripePlatformUnavailableError(platform.reason);
  }
  const stripe = platform.stripe;

  // Constraint: create with the RPC-supplied idempotency key so retries collapse on Stripe's side.
  let accountId: string;
  let account: Stripe.Account | null = null;
  try {
    if (country === "CA") {
      account = await stripe.accounts.create(
        connectedAccountCreateParams("CA", studioId),
        { idempotencyKey: claim.out_idempotency_key ?? undefined },
      );
      accountId = account.id;
    } else {
      const created = await stripe.v2.core.accounts.create(usAccountCreateParams(studioId), {
        idempotencyKey: claim.out_idempotency_key ?? undefined,
      });
      accountId = created.id;
    }
  } catch (err) {
    logInternalStripeError("stripe_accounts_create_failed", {
      studioId,
      stripeError: extractStripeError(err),
    });
    // Constraint: after a lost response, only a pending lease preserves the Stripe key on takeover (0103).
    if (fresh && definitiveAccountRejection(err)) {
      await markProvisioningFailed(
        admin,
        claim,
        extractStripeErrorCode(err),
        "stripe_accounts_create_failed",
      );
    }
    throw new Error("Stripe could not create the connected account.");
  }

  const { error: completeErr } = await admin.rpc(
    "complete_stripe_account_provisioning",
    {
      p_attempt_id: claim.attempt_id,
      p_claim_token: claim.out_processing_claim_token,
      p_stripe_account_id: accountId,
      p_stripe_livemode: livemode,
      p_stripe_platform: platform.platform,
    },
  );
  if (completeErr) {
    logInternalStripeError("complete_provisioning_failed", {
      code: dbErrorCode(completeErr),
      studioId,
      stripeAccountId: accountId,
    });
    throw new Error(
      "Connected account created on Stripe but local binding failed. " +
        "Refresh status from Stripe to reconcile.",
    );
  }

  let accountCountryConfirmed = false;
  if (account === null) {
    try {
      account = await stripe.accounts.retrieve(accountId);
    } catch (readErr) {
      logInternalStripeError("us_account_retrieve_after_create_failed", { studioId, stripeAccountId: accountId, errorClass: thrownErrorClass(readErr) });
    }
  }
  try {
    if (account === null) throw new Error("account_view_unavailable");
    const recorded = await recordAccountJurisdiction(admin, {
      studioId,
      stripeAccountId: account.id,
      livemode,
      account,
    });
    accountCountryConfirmed = recorded.confirmed;
  } catch (recordErr) {
    logInternalStripeError("record_account_jurisdiction_after_create_failed", {
      studioId,
      stripeAccountId: accountId,
      errorClass: thrownErrorClass(recordErr),
    });
  }

  return {
    stripeAccountId: accountId,
    livemode,
    alreadyProvisioned: false,
    accountCountryConfirmed,
  };
}

type AdminClient = ReturnType<typeof createAdminClient>;
type ProvisioningClaim = {
  attempt_id: string;
  out_processing_claim_token: string | null;
};

async function readProvisioningStamp(
  admin: AdminClient,
  claim: ProvisioningClaim,
): Promise<{ country: PaymentCountry | null; fresh: boolean; created: number } | null> {
  const { data, error } = await admin
    .from("stripe_account_provisioning_attempts")
    .select("payment_country, created_at, processing_started_at")
    .eq("id", claim.attempt_id)
    .eq("processing_claim_token", claim.out_processing_claim_token)
    .maybeSingle();
  if (error) {
    logInternalStripeError("provisioning_payment_country_read_failed", {
      code: dbErrorCode(error),
      attemptId: claim.attempt_id,
    });
    return null;
  }
  const created = Date.parse(data?.created_at);
  const started = Date.parse(data?.processing_started_at);
  if (!Number.isFinite(created) || !Number.isFinite(started) || started < created) return null;
  // Constraint: 0103 stamps both times with now() only on the first lease.
  const fresh = created === started;
  const country = data?.payment_country;
  if (country === "CA" || country === "US") return { country, fresh, created };
  logInternalStripeError("provisioning_payment_country_unverified", {
    attemptId: claim.attempt_id,
    present: data != null,
  });
  return { country: null, fresh, created };
}

async function markProvisioningFailed(
  admin: AdminClient,
  claim: ProvisioningClaim,
  errorCode: string,
  errorMessage: string,
): Promise<void> {
  try {
    const { error: markErr } = await admin.rpc(
      "mark_stripe_account_provisioning_failed",
      {
        p_attempt_id: claim.attempt_id,
        p_claim_token: claim.out_processing_claim_token,
        p_error_code: errorCode,
        p_error_message: errorMessage,
      },
    );
    if (markErr) {
      logInternalStripeError("mark_provisioning_failed_failed", {
        code: dbErrorCode(markErr),
      });
    }
  } catch (markErr) {
    logInternalStripeError("mark_provisioning_failed_threw", {
      errorClass: thrownErrorClass(markErr),
      ...stripeErrorFields(markErr),
    });
  }
}

const PERSISTED_JURISDICTION_RESULTS = new Set(["recorded", "refreshed", "country_conflict"]);

export type AccountJurisdictionRecord = {
  confirmed: boolean;
  result: string;
};

export async function recordAccountJurisdiction(
  admin: AdminClient,
  params: {
    studioId: string;
    stripeAccountId: string;
    livemode: boolean;
    account: Pick<Stripe.Account, "id" | "country" | "default_currency">;
  },
): Promise<AccountJurisdictionRecord> {
  if (params.account.id !== params.stripeAccountId) {
    logInternalStripeError("record_account_jurisdiction_identity_unverified", {
      studioId: params.studioId,
      stripeAccountId: params.stripeAccountId,
    });
    throw new Error("record_stripe_account_jurisdiction refused: account identity unverified");
  }
  const { data, error } = await admin.rpc("record_stripe_account_jurisdiction", {
    p_studio_id: params.studioId,
    p_stripe_account_id: params.stripeAccountId,
    p_stripe_livemode: params.livemode,
    p_country: params.account.country ?? null,
    p_default_currency: params.account.default_currency ?? null,
  });
  if (error) {
    throw new Error(`record_stripe_account_jurisdiction failed: ${dbErrorCode(error)}`);
  }
  const row = (Array.isArray(data) ? data[0] : data) as
    | { out_result?: unknown; out_matches?: unknown }
    | null
    | undefined;
  const result = typeof row?.out_result === "string" ? row.out_result : "unreadable";
  if (!PERSISTED_JURISDICTION_RESULTS.has(result)) {
    logInternalStripeError("record_account_jurisdiction_not_persisted", {
      studioId: params.studioId,
      stripeAccountId: params.stripeAccountId,
      result,
    });
    throw new Error(`record_stripe_account_jurisdiction stored nothing: ${result}`);
  }
  const confirmed =
    (result === "recorded" || result === "refreshed") && row?.out_matches === true;
  if (!confirmed) {
    logInternalStripeError("record_account_jurisdiction_not_confirmed", {
      studioId: params.studioId,
      stripeAccountId: params.stripeAccountId,
      result,
    });
  }
  return { confirmed, result };
}

export async function createConnectOnboardingLink(params: {
  studioId: string;
  stripeAccountId: string;
  appOrigin: string;
}): Promise<string> {
  const stripe = await requireStripeForStudio(params.studioId, "existing_account");
  try {
    const link = await stripe.accountLinks.create({
      account: params.stripeAccountId,
      type: "account_onboarding",
      return_url: `${params.appOrigin}/settings/payments/return`,
      refresh_url: `${params.appOrigin}/settings/payments/refresh`,
    });
    return link.url;
  } catch (err) {
    logInternalStripeError("stripe_account_link_failed", {
      stripeAccountId: params.stripeAccountId,
      stripeError: extractStripeError(err),
    });
    throw new Error(
      "Could not start Stripe onboarding. Please try again in a moment.",
    );
  }
}

export const FULL_DASHBOARD_SIGN_IN_URL = "https://dashboard.stripe.com/login";

export async function createExpressDashboardLoginLink(
  studioId: string,
  stripeAccountId: string,
): Promise<string> {
  const route = await resolveStudioPlatform(studioId, "existing_account");
  if (route.ok && route.platform === "US") return FULL_DASHBOARD_SIGN_IN_URL;
  const stripe = await requireStripeForStudio(studioId, "existing_account");
  try {
    const link = await stripe.accounts.createLoginLink(stripeAccountId);
    return link.url;
  } catch (err) {
    logInternalStripeError("stripe_login_link_failed", {
      stripeAccountId,
      stripeError: extractStripeError(err),
    });
    throw new Error("Could not open the Stripe dashboard. Try again.");
  }
}

export type AccountStatusSnapshot = {
  status: "pending" | "restricted" | "enabled" | "rejected";
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  onboardingCompletedAt: string | null;
  requirementsCurrentlyDue: string[];
  requirementsEventuallyDue: string[];
};

export async function refreshAccountStatusFromStripe(params: {
  studioId: string;
  stripeAccountId: string;
}): Promise<AccountStatusSnapshot> {
  const stripe = await requireStripeForStudio(params.studioId, "existing_account");
  const livemode = inferStripeLivemode();

  let account: Stripe.Account;
  try {
    account = await stripe.accounts.retrieve(params.stripeAccountId);
    if (account?.id !== params.stripeAccountId) {
      throw new Error("stripe_account_refresh_identity_unverified");
    }
  } catch (err) {
    logInternalStripeError("stripe_accounts_retrieve_failed", {
      stripeAccountId: params.stripeAccountId,
      stripeError: extractStripeError(err),
    });
    throw new Error("Could not refresh status from Stripe. Try again.");
  }

  const snapshot = accountToStatusSnapshot(account);

  const admin = createAdminClient();

  const { data: existingSettings, error: existingSettingsErr } = await admin
    .from("studio_payment_settings")
    .select("stripe_onboarding_completed_at")
    .eq("studio_id", params.studioId)
    .eq("stripe_livemode", livemode)
    .maybeSingle();
  if (existingSettingsErr) {
    logInternalStripeError("studio_payment_settings_preserve_read_failed", {
      code: dbErrorCode(existingSettingsErr),
      studioId: params.studioId,
    });
    throw new Error(
      "Stripe status refresh could not verify local onboarding state. Try again.",
    );
  }
  const onboardingCompletedAtForRpc =
    existingSettings?.stripe_onboarding_completed_at != null
      ? null
      : snapshot.onboardingCompletedAt;

  const { error: syncErr } = await admin.rpc("sync_studio_account_status", {
    p_studio_id: params.studioId,
    p_stripe_account_id: params.stripeAccountId,
    p_stripe_livemode: livemode,
    p_status: snapshot.status,
    p_charges_enabled: snapshot.chargesEnabled,
    p_payouts_enabled: snapshot.payoutsEnabled,
    p_onboarding_completed_at: onboardingCompletedAtForRpc,
  });
  if (syncErr) {
    logInternalStripeError("sync_studio_account_status_failed", {
      code: dbErrorCode(syncErr),
      studioId: params.studioId,
    });
    throw new Error("Stripe status refresh succeeded but local sync failed.");
  }

  try {
    await recordAccountJurisdiction(admin, {
      studioId: params.studioId,
      stripeAccountId: params.stripeAccountId,
      livemode,
      account,
    });
  } catch (recordErr) {
    logInternalStripeError("record_account_jurisdiction_after_refresh_failed", {
      studioId: params.studioId,
      errorClass: thrownErrorClass(recordErr),
    });
    throw new Error("Stripe status refresh succeeded but local sync failed.");
  }

  return snapshot;
}

export function accountToStatusSnapshot(
  account: Stripe.Account,
): AccountStatusSnapshot {
  const chargesEnabled = account.charges_enabled === true;
  const payoutsEnabled = account.payouts_enabled === true;
  const requirementsCurrentlyDue = (account.requirements?.currently_due ?? []).slice();
  const requirementsEventuallyDue = (account.requirements?.eventually_due ?? []).slice();
  const disabledReason = account.requirements?.disabled_reason ?? null;

  let status: AccountStatusSnapshot["status"];
  if (disabledReason === "rejected.fraud" || disabledReason === "rejected.terms_of_service" || disabledReason === "rejected.other") {
    status = "rejected";
  } else if (chargesEnabled) {
    status = "enabled";
  } else if (requirementsCurrentlyDue.length > 0 || requirementsEventuallyDue.length > 0) {
    status = "restricted";
  } else {
    status = "pending";
  }

  const onboardingCompletedAt = chargesEnabled ? new Date().toISOString() : null;

  return {
    status,
    chargesEnabled,
    payoutsEnabled,
    onboardingCompletedAt,
    requirementsCurrentlyDue,
    requirementsEventuallyDue,
  };
}

function extractStripeError(err: unknown): Record<string, unknown> {
  if (typeof err === "object" && err !== null) {
    const anyErr = err as Record<string, unknown>;
    return {
      type: anyErr.type ?? null,
      code: anyErr.code ?? null,
      statusCode: anyErr.statusCode ?? null,
      requestId: anyErr.requestId ?? null,
    };
  }
  return { type: "unknown" };
}

function definitiveAccountRejection(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const { type, statusCode } = err as { type?: unknown; statusCode?: unknown };
  return (statusCode === 400 && type === "StripeInvalidRequestError") ||
    (statusCode === 402 && type === "StripeCardError");
}

function extractStripeErrorCode(err: unknown): string {
  if (typeof err === "object" && err !== null) {
    const code = (err as Record<string, unknown>).code;
    if (typeof code === "string") return code;
  }
  return "stripe_unknown";
}
