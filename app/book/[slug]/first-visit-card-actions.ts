"use server";

import { getFirstVisitCapability } from "@/lib/booking/first-visit-capability";
import { loadFirstVisitCardConfig } from "@/lib/booking/first-visit-card";
import { getCardAuthorizationStatus } from "@/lib/consent/current-card-authorization";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createCardOnFileSetupIntent, getOrCreateStripeCustomerForCardOnFile } from "@/lib/stripe/setup-intent";
import { requireStripeForStudio } from "@/lib/stripe/studio-platform";

type Start =
  | { kind: "not_required" }
  | { kind: "ready"; resume: boolean; clientSecret: string; setupIntentId: string; stripeAccountId: string }
  | { kind: "waiting"; setupIntentId: string }
  | { kind: "error"; message: string };

const retry = { kind: "error", message: "We couldn’t verify your card. Your visit is not confirmed. Please try again." } as const;
const expired = { kind: "error", message: "Your reservation is no longer available. Please choose a time again." } as const;

async function disabledHoldAllowed(scope: { studioId: string; clientId: string; holdId: string }) {
  const result = await createAdminClient().rpc("booking_card_requirement_met", {
    p_studio_id: scope.studioId, p_client_id: scope.clientId, p_hold_id: scope.holdId,
  });
  return !result.error && result.data === true;
}

export async function beginFirstVisitCard(expectedHold: string): Promise<Start> {
  try {
    const scope = await getFirstVisitCapability();
    if (!scope || scope.holdId !== expectedHold) return expired;
    const { clientId, studioId, holdId, sessionId } = scope;
    const config = await loadFirstVisitCardConfig(studioId);
    if (config.kind === "disabled") return await disabledHoldAllowed(scope) ? { kind: "not_required" } : retry;
    if (config.kind !== "ready") return retry;
    const { stripeAccountId } = config;
    const stripeLivemode = inferStripeLivemode();
    const card = await getCardAuthorizationStatus({ studioId, clientId });
    if (card.kind !== "signed_current") {
      return { kind: "error", message: "Review and sign the current card authorization before saving a card." };
    }
    const admin = createAdminClient();
    const binding = {
      p_studio_id: studioId, p_client_id: clientId, p_hold_id: holdId, p_session_id: sessionId,
      p_account: stripeAccountId, p_live: stripeLivemode, p_signature: card.signatureId,
    };
    const claim = await admin.rpc("reserve_first_visit_card", binding);
    if (claim.error || !claim.data) return retry;
    const customer = await getOrCreateStripeCustomerForCardOnFile({
      admin, studioId, clientId, stripeAccountId, stripeLivemode, bookingSessionId: sessionId,
    });
    if (!customer.ok) return retry;
    let intentId = claim.data.intent;
    if (!intentId) {
      const setup = await createCardOnFileSetupIntent({
        studioId, clientId, stripeAccountId, stripeCustomerId: customer.stripeCustomerId,
        cardAuthorizationSignatureId: card.signatureId, bookingHoldId: holdId,
      });
      if (!setup.ok || setup.stripeLivemode !== stripeLivemode) return retry;
      intentId = setup.setupIntentId;
    }
    const stripe = await requireStripeForStudio(studioId, "existing_account", { accountId: stripeAccountId, livemode: stripeLivemode });
    const intent = await stripe.setupIntents.retrieve(intentId, {}, { stripeAccount: stripeAccountId });
    if (!intent.metadata || intent.id !== intentId || intent.livemode !== stripeLivemode || intent.customer !== customer.stripeCustomerId ||
        intent.metadata.hone_client_id !== clientId || intent.metadata.hone_studio_id !== studioId ||
        intent.metadata.hone_card_authorization_signature_id !== card.signatureId ||
        intent.metadata.hone_booking_hold_id !== holdId || intent.usage !== "off_session") return retry;
    if (intent.status === "canceled") {
      return { kind: "error", message: "This card setup was canceled. Choose a time again to start a new reservation." };
    }
    const bound = await admin.rpc("reserve_first_visit_card", { ...binding, p_intent: intent.id });
    if (bound.error || bound.data?.intent !== intent.id) return retry;
    if (intent.status === "succeeded" || intent.status === "processing") {
      return { kind: "waiting", setupIntentId: intent.id };
    }
    if (!intent.client_secret) return retry;
    return { kind: "ready", resume: intent.status === "requires_action", clientSecret: intent.client_secret, setupIntentId: intent.id, stripeAccountId };
  } catch { return retry; }
}

export async function checkFirstVisitCard(setupIntentId: string, expectedHold: string): Promise<"not_required" | "pending" | "saved" | "rejected"> {
  if (typeof setupIntentId !== "string" || !/^seti_[a-zA-Z0-9]{1,120}$/.test(setupIntentId)) return "rejected";
  try {
    const scope = await getFirstVisitCapability();
    if (!scope || scope.holdId !== expectedHold) return "rejected";
    const config = await loadFirstVisitCardConfig(scope.studioId);
    if (config.kind === "disabled") return await disabledHoldAllowed(scope) ? "not_required" : "rejected";
    if (config.kind !== "ready") return "rejected";
    const admin = createAdminClient();
    const attempt = await admin.from("first_visit_card_attempts").select("hold_id,stripe_livemode")
      .eq("hold_id", scope.holdId).eq("studio_id", scope.studioId).eq("client_id", scope.clientId)
      .eq("stripe_livemode", inferStripeLivemode()).eq("setup_intent_id", setupIntentId).maybeSingle();
    if (attempt.error) return "pending";
    if (!attempt.data) return "rejected";
    const result = await admin.rpc("booking_card_requirement_met", {
      p_studio_id: scope.studioId, p_client_id: scope.clientId, p_hold_id: scope.holdId,
    });
    if (result.error) return "pending";
    if (result.data === true) return "saved";
    const rejected = await admin.from("stripe_events").select("id")
      .eq("event_type", "setup_intent.succeeded").not("processed_at", "is", null)
      .eq("payload_summary->>terminalRejection", "true")
      .eq("payload_summary->>setupIntentId", setupIntentId)
      .eq("payload_summary->>stripeAccountId", config.stripeAccountId)
      .eq("payload_summary->>stripeLivemode", String(attempt.data.stripe_livemode))
      .limit(1);
    return !rejected.error && rejected.data?.length ? "rejected" : "pending";
  } catch { return "pending"; }
}
