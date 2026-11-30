// Stripe Connect Express account create-or-load + onboarding link.
// Phase 1: onboarding and status only. No charges, no SetupIntents,
// no PaymentIntents, no customer card collection.
//
// Identity discipline: every public function takes a server-resolved
// studioId. Callers MUST use getCurrentPractitionerWithStudio() (or an
// equivalent authenticated resolver) and pass that studio.id in. None
// of the helpers below trust browser-supplied IDs.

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

// ---------------------------------------------------------------------------
// createOrLoadConnectedAccountForStudio
// ---------------------------------------------------------------------------
//
// Uses the SECURITY DEFINER RPC `create_or_claim_stripe_account_provisioning`
// (migration 0032) to serialize concurrent calls. Stripe's accounts.create
// is invoked at most once per studio. A second concurrent call sees the
// in-flight or already-provisioned attempt and returns the existing
// stripe_account_id.
//
// Returns the canonical stripe account id for the studio.
// ---------------------------------------------------------------------------
export type CreateOrLoadResult = {
  stripeAccountId: string;
  livemode: boolean;
  alreadyProvisioned: boolean;
  // #1035 P1-B. True only when THIS call created the account and Hone recorded
  // its country as the studio's payment country. Absent when no Account object
  // was to hand (an existing or in-flight account); the next status refresh or
  // account webhook records it.
  accountCountryConfirmed?: boolean;
};

export async function createOrLoadConnectedAccountForStudio(
  studioId: string,
): Promise<CreateOrLoadResult> {
  const admin = createAdminClient();
  const livemode = inferStripeLivemode();

  // HON-90 (Insurance P2): a cheap, NON-AUTHORITATIVE availability probe BEFORE the claim. The claim leaves a provisioning attempt row even
  // when it is later marked failed, and 0214's set_studio_payment_jurisdiction treats ANY attempt as a payment trace and then refuses to
  // change the country (refused_payment_account). So a studio wrongly recorded as US, on a deployment with no US platform, must be refused
  // HERE, with no row and no Stripe call, or one press of Connect would freeze its wrong country for good. The probe only routes the studio's
  // CURRENT jurisdiction (no client is built). The post-claim stamped-country selection below stays the authority: the probe can only be
  // wrong if the country changes between the probe and the claim AND the new country's platform is also unavailable.
  // The probe uses "existing_account", NOT "new_money", on purpose. This function also LOADS: a legacy studio with no jurisdiction row
  // but an already-bound connected account resumes onboarding through the already-provisioned short-circuit below, and "new_money" (which
  // requires a verified row) would refuse it as "missing". The permissive purpose cannot create anything for such a studio: the 0214
  // trigger still raises payment_jurisdiction_missing on a provisioning-attempt INSERT without a row, so a studio with neither a row nor
  // an account is still stopped at the claim.
  const probe = await resolveStudioPlatform(studioId, "existing_account");
  // A transient read failure is not a country problem: it gets the generic retry sentence, not the payment-country wording.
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

  // Already-provisioned short-circuit. The studio's settings row holds
  // a stripe_account_id; reuse it.
  if (claim.already_provisioned && claim.out_stripe_account_id) {
    return {
      stripeAccountId: claim.out_stripe_account_id,
      livemode: claim.out_stripe_livemode ?? livemode,
      alreadyProvisioned: true,
    };
  }

  // If another worker is mid-claim we wait by returning the existing
  // in-flight account id (if Stripe has already issued one), Stripe's
  // accounts.create is idempotency-keyed below so the second worker's
  // retry collapses with the first.
  if (!claim.should_execute_stripe_call) {
    // The RPC told us not to call Stripe. If an account id is already
    // recorded against the attempt we can resolve immediately.
    if (claim.out_stripe_account_id) {
      return {
        stripeAccountId: claim.out_stripe_account_id,
        livemode: claim.out_stripe_livemode ?? livemode,
        alreadyProvisioned: false,
      };
    }
    // Otherwise the caller should retry later. We surface a clear
    // user-facing message and DO NOT call Stripe.
    throw new Error(
      "Stripe onboarding is already starting in another window. " +
        "Refresh in a few seconds.",
    );
  }

  // #1035 P1-A. The account's country is the one 0214 stamped on THIS claim
  // from the studio's payment jurisdiction, never the deployment-wide
  // STRIPE_CONNECT_COUNTRY. A connected account's country is immutable on
  // Stripe's side, so anything short of a readable CA/US stamp for this attempt
  // and this claim token stops here, before any Stripe call.
  const country = await readStampedPaymentCountry(admin, claim);
  if (!country) {
    await markProvisioningFailed(admin, claim, "payment_country_unverified", "payment_country_unverified");
    throw new Error(
      "Hone could not confirm the studio's payment country, so Stripe onboarding was not started.",
    );
  }

  // HON-90 (Codex P2): the platform is chosen from THIS claim's stamped country, after the claim, so the Stripe client and the account
  // payload come from one authoritative read. A lookup before the claim could see a different country than the one the claim stamps
  // (set_studio_payment_jurisdiction can run in between for a studio with no provisioning history), which would create the account on
  // one platform and bind it locally under the other. An unavailable platform refuses here, before any Stripe call.
  const platform = stripeForStampedCountry(country);
  if (!platform.ok) {
    await markProvisioningFailed(admin, claim, "payment_platform_unavailable", "payment_platform_unavailable");
    throw new StripePlatformUnavailableError(platform.reason);
  }
  const stripe = platform.stripe;

  // We own the claim. Call Stripe.accounts.create with the RPC-supplied
  // idempotency key so retries collapse on Stripe's side.
  // HON-90 (Codex P2): the connected account's id is persisted (the claim completed) as soon as Stripe has created it, BEFORE any follow-up read.
  // For a US studio the v1 view is fetched only after the binding exists, so a failed read there can never leave a created account unbound (which
  // would let a retry mint a SECOND account).
  let accountId: string;
  let account: Stripe.Account | null = null;
  try {
    if (country === "CA") {
      // Canada: the legacy v1 Express creation, unchanged and pinned byte-for-byte.
      account = await stripe.accounts.create(
        connectedAccountCreateParams("CA", studioId),
        { idempotencyKey: claim.out_idempotency_key ?? undefined },
      );
      accountId = account.id;
    } else {
      // US (HON-90 Option A): Accounts v2, then the v1 view of the same account, which is what the rest of Hone reads and records.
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
    // Mark the provisioning attempt failed so a future caller can retry.
    await markProvisioningFailed(
      admin,
      claim,
      extractStripeErrorCode(err),
      "stripe_accounts_create_failed",
    );
    throw new Error("Stripe could not create the connected account.");
  }

  const { error: completeErr } = await admin.rpc(
    "complete_stripe_account_provisioning",
    {
      p_attempt_id: claim.attempt_id,
      p_claim_token: claim.out_processing_claim_token,
      p_stripe_account_id: accountId,
      p_stripe_livemode: livemode,
    },
  );
  if (completeErr) {
    logInternalStripeError("complete_provisioning_failed", {
      code: dbErrorCode(completeErr),
      studioId,
      stripeAccountId: accountId,
    });
    // Stripe account exists on Stripe's side; the local binding failed
    // to install. Surface a clear error; the next call will see the
    // existing attempt row and reconcile.
    throw new Error(
      "Connected account created on Stripe but local binding failed. " +
        "Refresh status from Stripe to reconcile.",
    );
  }

  // 0402 (Codex P1): record WHICH PLATFORM owns the account, right after the binding exists, from the client that created it (never from a
  // later lookup of the studio's country). This is a separate write after complete_stripe_account_provisioning (the RPC does not take a
  // platform). Only a NULL is written, so a recorded owner is never overwritten.
  // A NULL platform means "created by pre-#1821 code, so CA-owned" (Codex P2, deployment gap). So for CA a failed write is harmless and is
  // logged only; for US a NULL would route a US-platform account to the CA platform, so the write is retried once and then FAILS LOUDLY
  // instead of leaving a mis-owned binding behind silently.
  let platformRecorded = false;
  for (let attempt = 0; attempt < 2 && !platformRecorded; attempt++) {
    try {
      const { error: platformErr } = await admin
        .from("studio_payment_settings")
        .update({ stripe_platform: platform.platform })
        .eq("studio_id", studioId)
        .eq("stripe_livemode", livemode)
        .eq("stripe_account_id", accountId)
        .is("stripe_platform", null);
      if (platformErr) {
        // Fixed event name and a code only: no studio or account id.
        logInternalStripeError("record_account_platform_failed", { code: dbErrorCode(platformErr) });
      } else {
        platformRecorded = true;
      }
    } catch (platformErr) {
      logInternalStripeError("record_account_platform_threw", { errorClass: thrownErrorClass(platformErr) });
    }
  }
  if (!platformRecorded && platform.platform !== "CA") {
    throw new Error("Connected account created and bound, but its owning Stripe platform could not be recorded. Contact support before using this account.");
  }

  // #1035 P1-B. Bound now, so the record can find the settings row. The
  // account exists and is bound whatever happens here, so a failure (including
  // a reply that stored nothing) is reported as unconfirmed rather than thrown: the eligibility verdict and the
  // 0214 charge guard already refuse an unconfirmed non-CA account.
  let accountCountryConfirmed = false;
  if (account === null) {
    // US: the binding is saved; now read the v1 view. A failure here is reported as unconfirmed (like a failed record), never thrown or rolled back.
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

// The stamped country for this attempt AND this claim token. A row a later
// claim has re-stamped no longer matches the token, so it reads as missing.
async function readStampedPaymentCountry(
  admin: AdminClient,
  claim: ProvisioningClaim,
): Promise<PaymentCountry | null> {
  const { data, error } = await admin
    .from("stripe_account_provisioning_attempts")
    .select("payment_country")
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
  const country = (data as { payment_country?: unknown } | null)?.payment_country;
  if (country === "CA" || country === "US") return country;
  logInternalStripeError("provisioning_payment_country_unverified", {
    attemptId: claim.attempt_id,
    present: data != null,
  });
  return null;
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

// ---------------------------------------------------------------------------
// recordAccountJurisdiction (#1035 P1-B)
// ---------------------------------------------------------------------------
//
// Records what Stripe says an account's country is, through 0214's
// record_stripe_account_jurisdiction. Call it wherever an AUTHORITATIVE Account
// object for the studio's bound account is in hand: after creation, after a
// status refresh, and from the account webhooks. Without it the observed
// country stays NULL and a US studio can never become chargeable.
//
// THROWS whenever no observation was stored, so each caller decides what a
// failed write means: an rpc error, not_bound, invalid_input, an empty or
// unreadable reply, or an Account that is not the bound one (#1035 Codex P2
// 4352568927 — resolving on those let a refresh report success and the webhook
// acknowledge an event that recorded nothing). Only a PERSISTED outcome
// resolves: recorded, refreshed, or country_conflict. A persisted mismatch or
// conflict is `confirmed: false`, and charging needs nothing more, because the
// eligibility verdict and the 0214 guard read the persisted state.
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
  // Only the bound account's own object may speak for it.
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

// ---------------------------------------------------------------------------
// createConnectOnboardingLink
// ---------------------------------------------------------------------------
//
// Creates a one-shot Stripe AccountLink. The returned URL is short-lived
// (currently ~5 minutes from Stripe) and must be redirected to from the
// server action that called this helper.
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// createExpressDashboardLoginLink
// ---------------------------------------------------------------------------
//
// Returns a Stripe-hosted login link to the Express dashboard for an
// already-onboarded connected account. Only call when
// charges_enabled || payouts_enabled is true; Stripe rejects login
// link requests for accounts that haven't completed onboarding.
// ---------------------------------------------------------------------------
export const FULL_DASHBOARD_SIGN_IN_URL = "https://dashboard.stripe.com/login";

export async function createExpressDashboardLoginLink(
  studioId: string,
  stripeAccountId: string,
): Promise<string> {
  // US accounts are Option A: a FULL Stripe Dashboard. Stripe has no Express login link for them (createLoginLink is refused), so the
  // studio signs in at Stripe directly. Canada is the unchanged Express login link below.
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

// ---------------------------------------------------------------------------
// refreshAccountStatusFromStripe
// ---------------------------------------------------------------------------
//
// Reads the connected account from Stripe and syncs the cached status
// columns onto studio_payment_settings via the sync_studio_account_status
// RPC. Returns the freshly synced status fields. Callers MUST already
// have a stripe_account_id bound for the studio (i.e. createOrLoad has
// been run at least once).
// ---------------------------------------------------------------------------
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
    // A response must belong to the bound account before any readiness or
    // completion fact is derived or synchronized onto that studio.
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

  // Preserve-first-completion semantics. sync_studio_account_status
  // uses `coalesce(p_onboarding_completed_at, sps.stripe_onboarding_completed_at)`
  // so a non-null timestamp overwrites the stored value. We never
  // want to bump the first-completion timestamp on subsequent
  // refreshes: that would forge the "when did onboarding finish"
  // record. We therefore SEND null to the RPC if the stored value
  // is already set; only the first observation of charges_enabled
  // (when the stored timestamp is still null) writes a real value.
  // Mode-scoped (0103): a studio can hold one settings row per Stripe mode;
  // read the CURRENT deployment mode's row only.
  const { data: existingSettings, error: existingSettingsErr } = await admin
    .from("studio_payment_settings")
    .select("stripe_onboarding_completed_at")
    .eq("studio_id", params.studioId)
    .eq("stripe_livemode", livemode)
    .maybeSingle();
  // PAY-READ-01 R-32. A FAILED READ IS NOT "no first completion recorded".
  // PostgREST leaves `data` null on failure, so the `!= null` test below could
  // not tell a timeout from a studio that has never onboarded, and answered
  // both by sending the CURRENT snapshot timestamp into the RPC. Because the
  // RPC coalesces, that OVERWRITES the stored value: the studio's historical
  // first-completion date silently became "now". This is the same collapse
  // #582 closed in the webhook route's equivalent block.
  //
  // We THROW rather than defaulting to null. Sending null would be safe against
  // overwriting, but it is not correct: when the stored value genuinely is null
  // and this refresh is the first observation of charges_enabled, null would
  // SUPPRESS a legitimate first-completion write and lose the fact entirely.
  // Neither branch of the conditional is answerable without a successful read,
  // so the only honest outcome is to refuse and let the caller retry.
  //
  // Nothing has been written at this point - the RPC below is the only writer -
  // so refusing here leaves local state stale, never corrupted.
  //
  // The message is deliberately generic and carries no database text. It is
  // also deliberately absent from SAFE_USER_FACING_MESSAGES in
  // app/(app)/settings/payments/actions.ts, so `sanitizeForUser` collapses it
  // to the existing retryable GENERIC_STRIPE_ERROR copy, exactly as it already
  // does for the two sibling throws in this function.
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

  // #1035 P1-B. This is the refresh the practitioner is told to run when a
  // US account's country is unconfirmed, so it must actually record it. A
  // failed write fails the refresh, with the same message as a failed sync.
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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
    // Avoid serializing the entire error (may contain raw key fragments).
    const anyErr = err as Record<string, unknown>;
    return {
      type: anyErr.type ?? null,
      code: anyErr.code ?? null,
      statusCode: anyErr.statusCode ?? null,
      requestId: anyErr.requestId ?? null,
      // Intentionally do NOT include err.raw or err.message that may
      // contain user-supplied fields.
    };
  }
  return { type: "unknown" };
}

function extractStripeErrorCode(err: unknown): string {
  if (typeof err === "object" && err !== null) {
    const code = (err as Record<string, unknown>).code;
    if (typeof code === "string") return code;
  }
  return "stripe_unknown";
}
