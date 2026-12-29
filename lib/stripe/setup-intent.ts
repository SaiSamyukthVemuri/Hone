import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { requireStripeForStudio } from "@/lib/stripe/studio-platform";
import { dbErrorCode, stripeErrorFields, thrownErrorClass } from "@/lib/logging/error-class";

export type StripeCustomerResolution =
  | {
      ok: true;
      stripeCustomerId: string;
    }
  | {
      ok: false;
      error:
        | "missing_email"
        | "provisioning_in_flight"
        | "provisioning_rpc_failed"
        | "stripe_customer_create_failed"
        | "complete_rpc_failed";
      detail?: string;
    };

function stripeFailureDetail(err: unknown): string {
  const { stripeType, stripeCode } = stripeErrorFields(err);
  return [thrownErrorClass(err), stripeType, stripeCode].filter(Boolean).join(":");
}

export const CUSTOMER_CREATE_PAYLOAD_VERSION = "opaque_ids_v2";

export function customerCreateIdempotencyKey(attemptKey: string): string {
  return `${attemptKey}:${CUSTOMER_CREATE_PAYLOAD_VERSION}`;
}

export async function getOrCreateStripeCustomerForCardOnFile(params: {
  admin: SupabaseClient;
  bookingSessionId?: string;
  studioId: string;
  clientId: string;
  stripeAccountId: string;
  stripeLivemode: boolean;
}): Promise<StripeCustomerResolution> {
  const { admin, studioId, clientId, stripeAccountId, stripeLivemode } = params;

  const customerScope = {
    p_client_id: clientId,
    p_studio_id: studioId,
    p_stripe_account_id: stripeAccountId,
    p_stripe_livemode: stripeLivemode,
  };
  const { data: claimRows, error: claimErr } = params.bookingSessionId
    ? await admin.rpc("claim_first_visit_stripe_customer", {
        ...customerScope, p_session_id: params.bookingSessionId,
      })
    : await admin.rpc("create_or_claim_stripe_customer_provisioning", customerScope);
  if (claimErr) {
    if (claimErr.code === "P0002") {
      return { ok: false, error: "missing_email", detail: dbErrorCode(claimErr) };
    }
    return {
      ok: false,
      error: "provisioning_rpc_failed",
      detail: dbErrorCode(claimErr),
    };
  }
  const claim = Array.isArray(claimRows) ? claimRows[0] : claimRows;
  if (!claim) {
    return { ok: false, error: "provisioning_rpc_failed", detail: "empty_rows" };
  }

  if (claim.already_provisioned === true && claim.out_stripe_customer_id) {
    return { ok: true, stripeCustomerId: claim.out_stripe_customer_id as string };
  }

  if (
    claim.should_execute_stripe_call !== true ||
    typeof claim.out_idempotency_key !== "string" ||
    !claim.out_idempotency_key ||
    typeof claim.attempt_id !== "string" ||
    !claim.attempt_id ||
    typeof claim.out_processing_claim_token !== "string"
  ) {
    return { ok: false, error: "provisioning_in_flight" };
  }

  // Security: description and metadata carry opaque ids only.
  const stripe = await requireStripeForStudio(studioId, "existing_account");
  let stripeCustomerId: string;
  try {
    const customer = await stripe.customers.create(
      {
        description: `Hone studio ${studioId} / client ${clientId}`,
        metadata: {
          hone_studio_id: studioId,
          hone_client_id: clientId,
          hone_source: "portal_card_on_file",
        },
      },
      {
        stripeAccount: stripeAccountId,
        idempotencyKey: customerCreateIdempotencyKey(
          claim.out_idempotency_key as string,
        ),
      },
    );
    stripeCustomerId = customer.id;
  } catch (err) {
    return {
      ok: false,
      error: "stripe_customer_create_failed",
      detail: stripeFailureDetail(err),
    };
  }

  const { error: completeErr } = await admin.rpc(
    "complete_stripe_customer_provisioning",
    {
      p_attempt_id: claim.attempt_id as string,
      p_claim_token: claim.out_processing_claim_token as string,
      p_stripe_customer_id: stripeCustomerId,
    },
  );
  if (completeErr) {
    return {
      ok: false,
      error: "complete_rpc_failed",
      detail: dbErrorCode(completeErr),
    };
  }

  return { ok: true, stripeCustomerId };
}

export type SetupIntentResult =
  | {
      ok: true;
      clientSecret: string;
      setupIntentId: string;
      stripeLivemode: boolean;
    }
  | { ok: false; error: string };

// Security: metadata carries the full identity tuple so the webhook can validate every dimension.
export async function createCardOnFileSetupIntent(params: {
  studioId: string;
  clientId: string;
  stripeAccountId: string;
  stripeCustomerId: string;
  cardAuthorizationSignatureId: string;
} & (
  | { bookingHoldId: string; submissionId?: never }
  | { bookingHoldId?: never; submissionId: string }
)): Promise<SetupIntentResult> {
  const stripe = await requireStripeForStudio(params.studioId, "existing_account");
  const livemode = inferStripeLivemode();
  try {
    const setupIntent = await stripe.setupIntents.create(
      {
        customer: params.stripeCustomerId,
        payment_method_types: ["card"],
        usage: "off_session",
        metadata: {
          hone_studio_id: params.studioId,
          hone_client_id: params.clientId,
          ...(params.bookingHoldId ? { hone_booking_hold_id: params.bookingHoldId } : {}),
          hone_card_authorization_signature_id:
            params.cardAuthorizationSignatureId,
          hone_source: "portal_card_on_file",
        },
      },
      {
        stripeAccount: params.stripeAccountId,
        idempotencyKey: params.bookingHoldId
          ? `first_visit_card:${params.bookingHoldId}:${params.cardAuthorizationSignatureId}`
          : `card_on_file:${params.studioId}:${params.clientId}:${params.submissionId}`,
      },
    );
    const clientSecret = setupIntent.client_secret;
    if (!clientSecret) {
      return { ok: false, error: "setup_intent_client_secret_missing" };
    }
    return {
      ok: true,
      clientSecret,
      setupIntentId: setupIntent.id,
      stripeLivemode: livemode,
    };
  } catch (err) {
    return { ok: false, error: `setup_intent_create_failed:${stripeFailureDetail(err)}` };
  }
}
