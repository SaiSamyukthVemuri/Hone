"use server";

import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getCurrentPortalSession } from "@/lib/portal/session";
import { portalPageOwner } from "@/lib/portal/page-owner";
import { PORTAL_PAGE_CHANGED } from "@/lib/portal/page-changed";
import {
  createCardOnFileSetupIntent,
  getOrCreateStripeCustomerForCardOnFile,
} from "@/lib/stripe/setup-intent";
import { getCardAuthorizationStatus } from "@/lib/consent/current-card-authorization";
import { dbErrorCode } from "@/lib/logging/error-class";
import { readCardChargeInFlight } from "@/lib/payment-methods/in-flight-charge";

export type CreateCardSetupIntentResult =
  | {
      ok: true;
      clientSecret: string;
      setupIntentId: string;
      stripeAccountId: string;
    }
  | { ok: false; error: string };

const ERR_SESSION_EXPIRED =
  "Your portal session has expired. Please sign in again.";
const ERR_CLIENT_ARCHIVED = "This account is no longer available.";
const ERR_NO_AUTHORIZATION_TEMPLATE =
  "Card-on-file authorization is not configured yet. Please contact the studio.";
const ERR_UNSIGNED_AUTHORIZATION =
  "Please review and sign the card-on-file authorization before adding a card.";
const ERR_AUTHORIZATION_OUT_OF_DATE =
  "The card-on-file authorization was updated. Please review and sign the new version before adding a card.";
const ERR_STUDIO_NOT_READY =
  "The studio has not finished setting up payments yet. Please contact the studio.";
const ERR_TRY_AGAIN = "Couldn't start the card setup. Please try again.";
const ERR_CHARGE_IN_PROGRESS =
  "A payment on your current card is still processing. You can replace your card once it finishes. Your current card stays on file.";

export async function createCardSetupIntentAction(pageOwner: string): Promise<CreateCardSetupIntentResult> {
  const session = await getCurrentPortalSession();
  if (!session) return { ok: false, error: ERR_SESSION_EXPIRED };
  // Security: a page rendered for another client never starts a card for this one.
  if (pageOwner !== portalPageOwner(session)) return { ok: false, error: PORTAL_PAGE_CHANGED };

  const admin = createAdminClient();

  const { data: client, error: clientErr } = await admin
    .from("clients")
    .select("id, archived_at")
    .eq("id", session.clientId)
    .eq("studio_id", session.studioId)
    .maybeSingle();
  if (clientErr) {
    console.error(
      JSON.stringify({
        event: "card_setup_client_lookup_failed",
        code: dbErrorCode(clientErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: ERR_TRY_AGAIN };
  }
  if (!client || client.archived_at != null) {
    return { ok: false, error: ERR_CLIENT_ARCHIVED };
  }

  const cardAuth = await getCardAuthorizationStatus({
    studioId: session.studioId,
    clientId: session.clientId,
  });
  if (cardAuth.kind === "authorization_unverified") {
    return { ok: false, error: ERR_TRY_AGAIN };
  }
  if (cardAuth.kind === "no_live_template") {
    return { ok: false, error: ERR_NO_AUTHORIZATION_TEMPLATE };
  }
  if (cardAuth.kind === "unsigned") {
    return { ok: false, error: ERR_UNSIGNED_AUTHORIZATION };
  }
  if (cardAuth.kind === "signed_out_of_date") {
    return { ok: false, error: ERR_AUTHORIZATION_OUT_OF_DATE };
  }

  const inFlight = await readCardChargeInFlight(session.studioId, session.clientId);
  if (inFlight === undefined) return { ok: false, error: ERR_TRY_AGAIN };
  if (inFlight) return { ok: false, error: ERR_CHARGE_IN_PROGRESS };

  const { data: settings, error: settingsErr } = await admin
    .from("studio_payment_settings")
    .select(
      "stripe_account_id, stripe_account_status, stripe_livemode, stripe_charges_enabled",
    )
    .eq("studio_id", session.studioId)
    .eq("stripe_livemode", inferStripeLivemode())
    .maybeSingle();
  if (settingsErr) {
    console.error(
      JSON.stringify({
        event: "card_setup_settings_lookup_failed",
        code: dbErrorCode(settingsErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: ERR_TRY_AGAIN };
  }
  if (
    !settings ||
    !settings.stripe_account_id ||
    settings.stripe_account_status !== "enabled" ||
    settings.stripe_livemode == null
  ) {
    return { ok: false, error: ERR_STUDIO_NOT_READY };
  }

  const customer = await getOrCreateStripeCustomerForCardOnFile({
    admin,
    studioId: session.studioId,
    clientId: session.clientId,
    stripeAccountId: settings.stripe_account_id as string,
    stripeLivemode: settings.stripe_livemode as boolean,
  });
  if (!customer.ok) {
    console.error(
      JSON.stringify({
        event: "card_setup_customer_failed",
        reason: customer.error,
        detail: customer.detail,
        studioId: session.studioId,
        clientId: session.clientId,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: ERR_TRY_AGAIN };
  }

  const setup = await createCardOnFileSetupIntent({
    studioId: session.studioId,
    clientId: session.clientId,
    stripeAccountId: settings.stripe_account_id as string,
    stripeCustomerId: customer.stripeCustomerId,
    cardAuthorizationSignatureId: cardAuth.signatureId,
  });
  if (!setup.ok) {
    console.error(
      JSON.stringify({
        event: "card_setup_intent_create_failed",
        error: setup.error,
        studioId: session.studioId,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: ERR_TRY_AGAIN };
  }

  return {
    ok: true,
    clientSecret: setup.clientSecret,
    setupIntentId: setup.setupIntentId,
    stripeAccountId: settings.stripe_account_id as string,
  };
}

export type ConfirmCardPersistedResult =
  | { ok: true; state: "saved"; last4: string; brand: string }
  | { ok: true; state: "rejected" }
  | { ok: true; state: "pending" }
  | { ok: false; error: string };

export async function confirmCardPersistedAction(
  setupIntentId: string,
  pageOwner: string,
): Promise<ConfirmCardPersistedResult> {
  const session = await getCurrentPortalSession();
  if (!session) return { ok: false, error: ERR_SESSION_EXPIRED };
  if (pageOwner !== portalPageOwner(session)) return { ok: false, error: PORTAL_PAGE_CHANGED };
  if (typeof setupIntentId !== "string" || !setupIntentId.startsWith("seti_")) {
    return { ok: false, error: ERR_TRY_AGAIN };
  }

  const admin = createAdminClient();

  const { data: card, error: cardErr } = await admin
    .from("client_payment_methods")
    .select("id, brand, last4")
    .eq("studio_id", session.studioId)
    .eq("client_id", session.clientId)
    .eq("stripe_setup_intent_id", setupIntentId)
    .eq("status", "active")
    .maybeSingle();
  if (cardErr) {
    console.error(
      JSON.stringify({
        event: "card_persist_confirm_lookup_failed",
        code: dbErrorCode(cardErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: ERR_TRY_AGAIN };
  }
  if (card) {
    return {
      ok: true,
      state: "saved",
      brand: card.brand as string,
      last4: card.last4 as string,
    };
  }

  const { data: rejections, error: rejectionErr } = await admin
    .from("stripe_events")
    .select("id, payload_summary")
    .eq("event_type", "setup_intent.succeeded")
    .not("processed_at", "is", null)
    .eq("payload_summary->>setupIntentId", setupIntentId)
    .eq("payload_summary->>terminalRejection", "true")
    .limit(5);
  if (rejectionErr) {
    console.error(
      JSON.stringify({
        event: "card_persist_rejection_lookup_failed",
        code: dbErrorCode(rejectionErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: true, state: "pending" };
  }

  for (const row of rejections ?? []) {
    const summary = (row.payload_summary ?? {}) as Record<string, unknown>;
    const customerId = summary.stripeCustomerId;
    const accountId = summary.stripeAccountId;
    const livemode = summary.stripeLivemode;
    if (
      typeof customerId !== "string" ||
      customerId.length === 0 ||
      typeof accountId !== "string" ||
      accountId.length === 0 ||
      typeof livemode !== "boolean"
    ) {
      continue;
    }
    const { data: owner, error: ownerErr } = await admin
      .from("client_stripe_customers")
      .select("client_id")
      .eq("stripe_account_id", accountId)
      .eq("stripe_livemode", livemode)
      .eq("stripe_customer_id", customerId)
      .eq("studio_id", session.studioId)
      .eq("client_id", session.clientId)
      .maybeSingle();
    if (ownerErr) {
      console.error(
        JSON.stringify({
          event: "card_persist_rejection_binding_failed",
          code: dbErrorCode(ownerErr),
          timestamp: new Date().toISOString(),
        }),
      );
      continue;
    }
    if (owner) return { ok: true, state: "rejected" };
  }

  return { ok: true, state: "pending" };
}
