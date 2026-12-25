import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { currentWebhookPlatform, usWebhookStudioPlatform, webhookSecretVariable, webhookStripe } from "@/lib/stripe/webhook-platform";
import { PLATFORM_ENV } from "@/lib/stripe/platform-routing";
import { accountToStatusSnapshot, recordAccountJurisdiction } from "@/lib/stripe/account";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { captureServerEvent } from "@/lib/analytics/server";
import {
  handlePaymentIntentSucceeded,
  handlePaymentIntentPaymentFailed,
  handleChargeRefunded,
  handleRefundStatusEvent,
  handleChargeDisputeCreated,
  shouldIgnoreLiveModeEvent,
} from "@/lib/billing/payment-webhook-reconciliation";
import {
  ClientEmailRetryError,
  type AttemptRow,
  PaymentDeclineCleanupRetryError,
  PaymentOriginalBindingPendingError,
} from "@/lib/billing/payment-webhook-reconciliation";
import {
  PaymentWebhookMaintenanceDeferral,
  paymentWebhookMaintenanceOn,
} from "@/lib/billing/payment-webhook-maintenance";
import { PlatformFeeWaitingError, settlePlatformFeeForEvent } from "@/lib/billing/platform-fee-settlement";
import { ensureCardChangeNotification } from "@/lib/billing/card-change-notification";
import { boundedErrorLabel, dbErrorCode, stripeErrorFields, thrownErrorClass } from "@/lib/logging/error-class";
import { logInternalError as logInternal } from "@/lib/logging/internal-error-log";
import { notifyClientsOfStripeRefundEventSafely } from "@/lib/billing/refund-confirmation-email";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GENERIC_BAD_SIGNATURE = "Invalid signature.";

function getWebhookSecretOrFail(): string {
  const variable = webhookSecretVariable();
  const secret = process.env[variable];
  if (!secret) {
    throw new Error(`${variable} is not set`);
  }
  if (currentWebhookPlatform() === "US" && secret === process.env[PLATFORM_ENV.CA.webhookSecret]) {
    throw new Error("the US webhook secret must differ from the CA webhook secret");
  }
  return secret;
}

export async function POST(req: Request): Promise<Response> {
  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch (err) {
    logInternal("stripe_webhook_body_read_failed", {
      errorClass: thrownErrorClass(err),
    });
    return NextResponse.json({ error: GENERIC_BAD_SIGNATURE }, { status: 400 });
  }

  const signature = req.headers.get("stripe-signature");
  if (!signature) {
    logInternal("stripe_webhook_missing_signature_header", {});
    return NextResponse.json({ error: GENERIC_BAD_SIGNATURE }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    const stripe = webhookStripe();
    const webhookSecret = getWebhookSecretOrFail();
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (err) {
    logInternal("stripe_webhook_signature_verification_failed", {
      type:
        typeof err === "object" && err !== null && "type" in err
          ? (err as Record<string, unknown>).type
          : "unknown",
    });
    return NextResponse.json({ error: GENERIC_BAD_SIGNATURE }, { status: 400 });
  }

  const stripeAccountId = event.account ?? null;
  const livemode = event.livemode === true;

  let studioId: string | null = null;
  if (stripeAccountId) {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("studio_payment_settings")
      .select("studio_id, stripe_platform")
      .eq("stripe_account_id", stripeAccountId)
      .eq("stripe_livemode", livemode)
      .maybeSingle();
    if (error) {
      logInternal("stripe_webhook_studio_binding_read_failed", {
        eventId: event.id,
        eventType: event.type,
        code: dbErrorCode(error),
      });
      return NextResponse.json({ ok: false }, { status: 500 });
    }
    studioId = data?.studio_id ?? null;
    if (studioId) {
      const platform = await usWebhookStudioPlatform(studioId, data?.stripe_platform ?? null);
      if (platform === "read_failed") {
        logInternal("stripe_webhook_studio_platform_read_failed", { eventId: event.id, eventType: event.type });
        return NextResponse.json({ ok: false }, { status: 500 });
      }
      if (platform === "mismatch") {
        logInternal("stripe_webhook_studio_platform_mismatch", { eventId: event.id, eventType: event.type });
        studioId = null;
      }
    }
  }

  // Constraint: the event claim is idempotent; a duplicate delivery is acked 200 so Stripe stops retrying.
  const admin = createAdminClient();
  const { data: claimRows, error: claimErr } = await admin.rpc(
    "claim_stripe_event",
    {
      p_event_id: event.id,
      p_event_type: event.type,
      p_stripe_account_id: stripeAccountId ?? "",
      p_stripe_livemode: livemode,
      p_studio_id: studioId,
    },
  );
  if (claimErr) {
    logInternal("stripe_webhook_claim_failed", {
      eventId: event.id,
      eventType: event.type,
      code: dbErrorCode(claimErr),
    });
    return NextResponse.json({ ok: false }, { status: 500 });
  }
  const claim = Array.isArray(claimRows) ? claimRows[0] : claimRows;
  if (!claim) {
    logInternal("stripe_webhook_claim_empty", { eventId: event.id });
    return NextResponse.json({ ok: false }, { status: 500 });
  }
  if (claim.already_processed) {
    return NextResponse.json({ ok: true, alreadyProcessed: true });
  }
  if (claim.currently_processing_elsewhere) {
    return NextResponse.json({ ok: false, retry: true }, { status: 409 });
  }
  if (!claim.claimed_by_this_request || !claim.claim_token) {
    logInternal("stripe_webhook_claim_unexpected_shape", {
      eventId: event.id,
      claim,
    });
    return NextResponse.json({ ok: false }, { status: 500 });
  }
  const claimToken = claim.claim_token as string;

  try {
    const payloadSummary = await handleStripeEvent(event, {
      studioId,
      stripeAccountId,
      livemode,
    });

    const { error: markErr } = await admin.rpc("mark_stripe_event_processed", {
      p_event_id: event.id,
      p_claim_token: claimToken,
      p_payload_summary: payloadSummary,
    });
    if (markErr) {
      logInternal("stripe_webhook_mark_processed_failed", {
        eventId: event.id,
        code: dbErrorCode(markErr),
      });
      return NextResponse.json({ ok: false }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof PaymentWebhookMaintenanceDeferral) {
      logInternal("stripe_webhook_maintenance_deferred", { eventType: err.eventType });
    } else if (
      !(err instanceof PaymentOriginalBindingPendingError) &&
      !(err instanceof PaymentDeclineCleanupRetryError) &&
      !(err instanceof PlatformFeeWaitingError) &&
      !(err instanceof ClientEmailRetryError)
    ) {
      logInternal("stripe_webhook_handler_failed", {
        eventId: event.id,
        eventType: event.type,
        errorClass: thrownErrorClass(err),
        failureLabel: boundedErrorLabel(err),
        ...stripeErrorFields(err),
      });
      await recordOpsAlert({
        severity: "critical",
        event:
          event.type === "setup_intent.succeeded"
            ? "card_on_file_setup_failed"
            : "stripe_webhook_processing_failed",
        message: err instanceof Error ? err.message : String(err),
        studioId,
        stripeEventId: event.id,
        route: "app/api/stripe/webhook",
        safeDetails: {
          event_type: event.type,
          stripe_account_id: stripeAccountId,
          livemode,
          handler: event.type,
        },
      });
    }
    try {
      const { error: releaseErr } = await admin.rpc(
        "release_stripe_event_claim_with_error",
        {
          p_event_id: event.id,
          p_claim_token: claimToken,
          p_error: boundedErrorLabel(err),
        },
      );
      if (releaseErr) {
        logInternal("stripe_webhook_release_claim_failed", {
          code: dbErrorCode(releaseErr),
        });
      }
    } catch (releaseErr) {
      logInternal("stripe_webhook_release_claim_threw", {
        errorClass: thrownErrorClass(releaseErr),
      });
    }
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}

type EventCtx = { studioId: string | null; stripeAccountId: string | null; livemode: boolean };

async function withPlatformFee(
  event: Stripe.Event,
  ctx: EventCtx,
  handle: (ctx: EventCtx & { onAttempt: (row: AttemptRow) => void }) => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  let attempt: AttemptRow | null = null;
  const handled = await handle({ ...ctx, onAttempt: (row) => { attempt = row; } });
  const platformFee = await settlePlatformFeeForEvent(event, ctx, attempt);
  return platformFee === "no_fee" ? handled : { ...handled, platformFee };
}

async function handleStripeEvent(
  event: Stripe.Event,
  ctx: { studioId: string | null; stripeAccountId: string | null; livemode: boolean },
): Promise<Record<string, unknown>> {
  switch (event.type) {
    case "account.updated":
    case "capability.updated": {
      if (!ctx.studioId || !ctx.stripeAccountId) {
        return {
          eventType: event.type,
          unboundAccount: true,
        };
      }
      const accountObject = await resolveAccountFromEvent(event, ctx.stripeAccountId);
      if (!accountObject) {
        return { eventType: event.type, accountResolutionFailed: true };
      }
      const snapshot = accountToStatusSnapshot(accountObject);

      const admin = createAdminClient();
      const { data: existingSettings, error: existingSettingsErr } = await admin
        .from("studio_payment_settings")
        .select("stripe_onboarding_completed_at")
        .eq("studio_id", ctx.studioId)
        .eq("stripe_livemode", ctx.livemode)
        .maybeSingle();
      if (existingSettingsErr) {
        throw new Error(
          `studio_payment_settings preserve-first-completion read failed: ${dbErrorCode(existingSettingsErr)}`,
        );
      }
      const onboardingCompletedAtForRpc =
        existingSettings?.stripe_onboarding_completed_at != null
          ? null
          : snapshot.onboardingCompletedAt;

      const { error: syncErr } = await admin.rpc("sync_studio_account_status", {
        p_studio_id: ctx.studioId,
        p_stripe_account_id: ctx.stripeAccountId,
        p_stripe_livemode: ctx.livemode,
        p_status: snapshot.status,
        p_charges_enabled: snapshot.chargesEnabled,
        p_payouts_enabled: snapshot.payoutsEnabled,
        p_onboarding_completed_at: onboardingCompletedAtForRpc,
      });
      if (syncErr) {
        throw new Error(
          `sync_studio_account_status failed: ${dbErrorCode(syncErr)}`,
        );
      }

      const accountCountry = await recordAccountJurisdiction(admin, {
        studioId: ctx.studioId,
        stripeAccountId: ctx.stripeAccountId,
        livemode: ctx.livemode,
        account: accountObject,
      });

      if (snapshot.chargesEnabled) {
        // Constraint: an analytics failure must never 500 this webhook, or Stripe retries it.
        captureServerEvent({
          actor: { kind: "studio", id: ctx.studioId },
          event: "stripe_account_connected",
          properties: { studio_id: ctx.studioId, livemode: ctx.livemode },
        });
      }

      return {
        eventType: event.type,
        status: snapshot.status,
        chargesEnabled: snapshot.chargesEnabled,
        payoutsEnabled: snapshot.payoutsEnabled,
        requirementsCurrentlyDueCount: snapshot.requirementsCurrentlyDue.length,
        requirementsEventuallyDueCount: snapshot.requirementsEventuallyDue.length,
        accountCountryConfirmed: accountCountry.confirmed,
        accountCountryResult: accountCountry.result,
      };
    }

    case "setup_intent.succeeded": {
      return await handleSetupIntentSucceeded(event, ctx);
    }

    case "setup_intent.setup_failed": {
      const si = event.data.object as Stripe.SetupIntent;
      return {
        eventType: event.type,
        setupIntentId: si.id,
        lastSetupErrorCode: si.last_setup_error?.code ?? null,
      };
    }

    case "payment_intent.succeeded": {
      return await handlePaymentIntentSucceeded(event, ctx);
    }
    case "payment_intent.payment_failed": {
      if (paymentWebhookMaintenanceOn()) throw new PaymentWebhookMaintenanceDeferral(event.type);
      return await handlePaymentIntentPaymentFailed(event, ctx);
    }
    case "refund.created":
    case "refund.updated":
    case "refund.failed": {
      const handled = await withPlatformFee(event, ctx, (ctx) => handleRefundStatusEvent(event, ctx));
      await confirmRefundToClient(event, ctx.studioId);
      return handled;
    }
    case "charge.refunded": {
      if (paymentWebhookMaintenanceOn()) throw new PaymentWebhookMaintenanceDeferral(event.type);
      const handled = await withPlatformFee(event, ctx, (ctx) => handleChargeRefunded(event, ctx));
      await confirmRefundToClient(event, ctx.studioId);
      return handled;
    }
    case "charge.dispute.created": {
      return withPlatformFee(event, ctx, (ctx) => handleChargeDisputeCreated(event, ctx));
    }
    case "charge.dispute.closed": {
      return withPlatformFee(event, ctx, async () => ({ eventType: event.type, ignoredInPhase1: true }));
    }

    default:
      return {
        eventType: event.type,
        ignoredInPhase1: true,
      };
  }
}

// Constraint: the refund is already recorded; a retry only asks Stripe to redeliver, at most 3 sends (0514).
async function confirmRefundToClient(event: Stripe.Event, studioId: string | null): Promise<void> {
  const outcomes = await notifyClientsOfStripeRefundEventSafely(event, studioId);
  if (outcomes.includes("send_retry")) throw new ClientEmailRetryError();
}

async function terminalCardRejection(
  event: Stripe.Event,
  ctx: { studioId: string | null; stripeAccountId: string | null; livemode: boolean },
  si: Stripe.SetupIntent,
  reason: string,
): Promise<Record<string, unknown>> {
  const setupIntentId = si.id;
  const stripeCustomerId =
    typeof si.customer === "string" && si.customer.length > 0 ? si.customer : null;
  await recordOpsAlert({
    severity: "critical",
    event: "card_on_file_setup_rejected",
    message: `setup_intent.succeeded terminally rejected: ${reason}`,
    studioId: ctx.studioId,
    stripeEventId: event.id,
    route: "app/api/stripe/webhook",
    safeDetails: {
      event_type: event.type,
      reason,
      setup_intent_id: setupIntentId,
      stripe_customer_id: stripeCustomerId,
      stripe_account_id: ctx.stripeAccountId,
      livemode: ctx.livemode,
    },
  });
  return {
    eventType: event.type,
    setupIntentId,
    stripeCustomerId,
    stripeAccountId: ctx.stripeAccountId,
    stripeLivemode: ctx.livemode,
    rejected: reason,
    terminalRejection: true,
    opsAlertAttempted: true,
  };
}

async function handleSetupIntentSucceeded(
  event: Stripe.Event,
  ctx: { studioId: string | null; stripeAccountId: string | null; livemode: boolean },
): Promise<Record<string, unknown>> {
  const si = event.data.object as Stripe.SetupIntent;

  // Security: a live-mode event is ignored here while live mode is disabled.
  if (await shouldIgnoreLiveModeEvent(event, ctx, "setup_intent.succeeded")) {
    return {
      eventType: event.type,
      setupIntentId: si.id,
      livemodeEventIgnored: true,
    };
  }

  const meta = (si.metadata ?? {}) as Record<string, string>;
  const metaStudioId = meta.hone_studio_id;
  const metaClientId = meta.hone_client_id;
  const metaSignatureId = meta.hone_card_authorization_signature_id;
  if (!metaStudioId || !metaClientId || !metaSignatureId) {
    return await terminalCardRejection(event, ctx, si, "missing_metadata");
  }

  if (!ctx.stripeAccountId || !ctx.studioId) {
    return await terminalCardRejection(event, ctx, si, "missing_account_context");
  }
  if (ctx.studioId !== metaStudioId) {
    return await terminalCardRejection(event, ctx, si, "studio_metadata_mismatch");
  }

  const admin = createAdminClient();

  // Security: forged metadata studio or client ids fail this lineage check.
  if (typeof si.customer !== "string" || si.customer.length === 0) {
    return await terminalCardRejection(event, ctx, si, "missing_customer");
  }
  const { data: customerLineage, error: customerLineageErr } = await admin
    .from("client_stripe_customers")
    .select("client_id, studio_id, stripe_account_id, stripe_livemode")
    .eq("studio_id", metaStudioId)
    .eq("client_id", metaClientId)
    .eq("stripe_account_id", ctx.stripeAccountId)
    .eq("stripe_livemode", ctx.livemode)
    .eq("stripe_customer_id", si.customer)
    .maybeSingle();
  if (customerLineageErr) {
    throw new Error(
      `customer_lineage_lookup_failed:${dbErrorCode(customerLineageErr)}`,
    );
  }
  if (!customerLineage) {
    return await terminalCardRejection(event, ctx, si, "customer_lineage_mismatch");
  }

  // Security: a signature id from another studio or client is rejected.
  const { data: signature, error: signatureErr } = await admin
    .from("client_consent_signatures")
    .select("id")
    .eq("id", metaSignatureId)
    .eq("studio_id", metaStudioId)
    .eq("client_id", metaClientId)
    .maybeSingle();
  if (signatureErr) {
    throw new Error(
      `signature_lookup_failed:${dbErrorCode(signatureErr)}`,
    );
  }
  if (!signature) {
    return await terminalCardRejection(event, ctx, si, "signature_lineage_mismatch");
  }

  if (typeof event.id !== "string" || event.id.trim().length === 0
      || !Number.isSafeInteger(event.created) || event.created < 0) {
    throw new Error("card_setup_success_event_order_missing");
  }

  if (typeof si.payment_method !== "string" || si.payment_method.length === 0) {
    return await terminalCardRejection(event, ctx, si, "missing_payment_method");
  }
  const stripe = webhookStripe();
  let pm: Stripe.PaymentMethod;
  try {
    pm = await stripe.paymentMethods.retrieve(
      si.payment_method,
      undefined,
      { stripeAccount: ctx.stripeAccountId },
    );
  } catch (err) {
    throw new Error(
      `payment_method_retrieve_failed:${thrownErrorClass(err)}`,
    );
  }
  if (si.status !== "succeeded" || si.livemode !== ctx.livemode
      || pm.id !== si.payment_method || pm.livemode !== ctx.livemode
      || (typeof pm.customer === "string" ? pm.customer : pm.customer?.id) !== si.customer) {
    return terminalCardRejection(event, ctx, si, "payment_method_lineage_mismatch");
  }
  const card = pm.card;
  if (!card || !card.brand || !card.last4 || !card.exp_month || !card.exp_year) {
    return await terminalCardRejection(event, ctx, si, "non_card_payment_method");
  }

  // Constraint: persist the card in one transaction; separate writes could leave no active card.
  const { data: saveRows, error: saveErr } = await admin.rpc(
    "save_client_card_on_file_ordered",
    {
      p_success_event_id: event.id,
      p_success_event_created: event.created,
      p_studio_id: metaStudioId,
      p_client_id: metaClientId,
      p_stripe_account_id: ctx.stripeAccountId,
      p_stripe_livemode: ctx.livemode,
      p_stripe_customer_id: si.customer,
      p_stripe_payment_method_id: pm.id,
      p_stripe_setup_intent_id: si.id,
      p_brand: card.brand,
      p_last4: card.last4,
      p_exp_month: card.exp_month,
      p_exp_year: card.exp_year,
      p_card_authorization_signature_id: metaSignatureId,
    },
  );
  if (saveErr) {
    if (saveErr.code === "22023") {
      return await terminalCardRejection(
        event,
        ctx,
        si,
        `command_${saveErr.message.replace(/[^a-z_]/gi, "_").slice(0, 60)}`,
      );
    }
    throw new Error(
      `save_client_card_on_file_failed:${dbErrorCode(saveErr)}`,
    );
  }
  const saved = Array.isArray(saveRows) ? saveRows[0] : saveRows;
  if (saved?.outcome === "unknown_event_order") {
    throw new Error("card_setup_active_event_order_unverified");
  }
  if (saved?.outcome === "stale_event" || saved?.outcome === "ambiguous_event_order") {
    return terminalCardRejection(event, ctx, si, saved.outcome);
  }
  if (!saved || !["inserted", "idempotent"].includes(saved.outcome) || typeof saved.card_id !== "string") {
    throw new Error("save_client_card_on_file_returned_no_row");
  }
  const inserted = { id: saved.card_id as string };
  const wasIdempotent = saved.outcome === "idempotent";

  captureServerEvent({
    actor: { kind: "studio", id: metaStudioId },
    event: "card_on_file_saved",
    properties: { studio_id: metaStudioId, livemode: ctx.livemode },
  });

  const notif = await ensureCardChangeNotification(admin, {
    studioId: metaStudioId,
    clientId: metaClientId,
    livemode: ctx.livemode,
    setupIntentId: si.id,
  });

  return {
    eventType: event.type,
    setupIntentId: si.id,
    cardPaymentMethodId: pm.id,
    cardBrandPresent: true,
    insertedId: inserted?.id,
    idempotent: wasIdempotent,
    previousCardRetiredId: saved.previous_card_id ?? null,
    cardChangeNotification: notif.eventType,
    cardChangeNotificationDeduped: notif.deduped,
    cardChangeNotificationSkipped: notif.skipped ?? null,
  };
}

async function resolveAccountFromEvent(
  event: Stripe.Event,
  stripeAccountId: string,
): Promise<Stripe.Account | null> {
  const obj = event.data.object as Stripe.Account | Stripe.Capability;
  if (event.type === "account.updated") {
    return obj as Stripe.Account;
  }
  try {
    const stripe = webhookStripe();
    const account = await stripe.accounts.retrieve(stripeAccountId);
    if (account?.id !== stripeAccountId) {
      throw new Error("capability_updated_account_identity_unverified");
    }
    return account;
  } catch {
    logInternal("capability_updated_account_retrieve_failed", {
      stripeAccountId,
    });
    throw new Error("capability_updated_account_retrieve_failed");
  }
}
