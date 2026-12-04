import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { buildReceiptDocument, type ReceiptDocument } from "@/lib/billing/receipt-document";
import { toReceiptFacts, chargeReasonLabel } from "@/lib/email/templates/payment-receipt";
import { studioClientContactEmail } from "@/lib/email/studio-identity";
import { createClient as createSignedInClient } from "@/lib/supabase/server";
import { clientCommunicationName, clientLegalName } from "@/lib/clients/identity";
import { readLegalIdentity } from "@/lib/clients/legal-identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";

// ---------------------------------------------------------------------------
// HON-140. View a card payment's receipt inside Hone, WITHOUT sending it.
// ---------------------------------------------------------------------------
//
// Before this, the only way to see a Hone receipt was Send receipt, which emails
// the client. This loader builds the SAME canonical document the emailed
// receipt is built from (lib/billing/receipt-document.ts, via the email
// template's own toReceiptFacts), so the view cannot say anything the email
// does not: same approved wording, same detail rows, same mode branch.
//
// READ-ONLY BY CONSTRUCTION. It imports no email sender and no alert writer,
// it never claims or writes receipt_* (or anything else), and it needs no
// client email address. Sending stays the separate, deliberate Send receipt.
//
// WHO MAY VIEW follows the payment card it sits in. HON-44 (Sam decision 12):
// the payment card, card charges and Send receipt are owner-only. Any other
// viewer is refused BEFORE a single read, so a refusal reveals nothing about
// whether the attempt exists. The caller passes the server-derived role.
//
// WHICH ROWS HAVE A RECEIPT mirrors the sender's own preconditions in
// lib/billing/payment-receipt.ts: a succeeded charge with a PaymentIntent and a
// charged time, whose mode matches the deployment. The view never shows a
// receipt the sender would refuse to build.

export type PaymentReceiptViewer = { role: string | null };

export type PaymentReceiptViewResult =
  | { ok: true; document: ReceiptDocument }
  | { ok: false; reason: "not_authorized" | "not_found" | "not_viewable" };

type AttemptRow = {
  id: string;
  client_id: string;
  charge_reason: string | null;
  amount_cents: number;
  currency: string;
  status: string;
  stripe_livemode: boolean;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  charged_at: string | null;
  client_payment_method_id: string | null;
};

// HON-58: the legal name for the receipt block, read with the SIGNED-IN session,
// display-only and fail-closed, exactly as the sender reads it.
async function readSignedInLegalName(clientId: string): Promise<string | null> {
  try {
    const read = await readLegalIdentity(await createSignedInClient(), clientId);
    if (!read.ok || !read.value) return null;
    return clientLegalName(read.value);
  } catch {
    return null;
  }
}

export async function loadPaymentReceiptView(args: {
  viewer: PaymentReceiptViewer;
  studioId: string;
  clientId: string;
  attemptId: string;
  legalNameReader?: (clientId: string) => Promise<string | null>;
}): Promise<PaymentReceiptViewResult> {
  if (args.viewer.role !== "owner") return { ok: false, reason: "not_authorized" };

  const admin = createAdminClient();
  const { data: attemptRow } = await admin
    .from("payment_charge_attempts")
    .select(
      "id, client_id, charge_reason, amount_cents, currency, status, stripe_livemode, stripe_payment_intent_id, stripe_charge_id, charged_at, client_payment_method_id",
    )
    .eq("id", args.attemptId)
    .eq("studio_id", args.studioId)
    .eq("client_id", args.clientId)
    .maybeSingle();
  if (!attemptRow) return { ok: false, reason: "not_found" };
  const attempt = attemptRow as AttemptRow;
  if (
    attempt.status !== "succeeded" ||
    !attempt.stripe_payment_intent_id ||
    !attempt.charged_at ||
    attempt.stripe_livemode !== inferStripeLivemode()
  ) {
    return { ok: false, reason: "not_viewable" };
  }

  const [{ data: clientRow }, { data: studioRow }] = await Promise.all([
    readWithPreferredName((withPreferred) =>
      admin
        .from("clients")
        .select(`id, name, ${preferredNameColumn(withPreferred)}studio_id`)
        .eq("id", attempt.client_id)
        .eq("studio_id", args.studioId)
        .maybeSingle(),
    ),
    admin
      .from("studios")
      .select("id, name, owner_email, postcare_contact_email")
      .eq("id", args.studioId)
      .maybeSingle(),
  ]);
  if (!clientRow || !studioRow) return { ok: false, reason: "not_found" };
  const client = clientRow as unknown as { name: string; preferred_name?: string | null };
  const studio = studioRow as { name: string; owner_email: string | null; postcare_contact_email: string | null };

  // Display-only card last four, scoped exactly as the sender scopes it.
  let last4: string | null = null;
  if (attempt.client_payment_method_id) {
    const { data: cardRow } = await admin
      .from("client_payment_methods")
      .select("last4")
      .eq("id", attempt.client_payment_method_id)
      .eq("studio_id", args.studioId)
      .eq("client_id", attempt.client_id)
      .eq("stripe_livemode", attempt.stripe_livemode)
      .maybeSingle();
    const raw = (cardRow?.last4 as string | null | undefined)?.trim();
    last4 = raw ? raw : null;
  }

  const facts = toReceiptFacts({
    studioName: studio.name,
    studioContactEmail: studioClientContactEmail(studio),
    clientName: client.name,
    chargeReasonLabel: chargeReasonLabel(attempt.charge_reason),
    amountCents: attempt.amount_cents,
    currencyCode: attempt.currency,
    chargedAt: new Date(attempt.charged_at),
    stripePaymentIntentId: attempt.stripe_payment_intent_id,
    stripeChargeId: attempt.stripe_charge_id,
    last4,
    livemode: attempt.stripe_livemode,
  });
  const legalName = await (args.legalNameReader ?? readSignedInLegalName)(attempt.client_id);
  const document = buildReceiptDocument({
    ...facts,
    clientName: clientCommunicationName({ name: client.name, preferred_name: client.preferred_name }),
    documentClientName: legalName,
  });
  return { ok: true, document };
}
