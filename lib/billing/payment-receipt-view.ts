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

  return scopedReceipt(args);
}

export async function loadPortalReceipt(attemptId: string): Promise<PaymentReceiptViewResult> {
  const { requirePortalSessionForAction } = await import("@/lib/portal/session");
  const auth = await requirePortalSessionForAction("Sign in again to view your receipt.");
  if (!auth.ok) return { ok: false, reason: "not_authorized" };
  const { studioId, clientId } = auth.session;
  const { getPortalIdentity } = await import("@/lib/portal/queries");
  if (!(await getPortalIdentity(studioId, clientId))) return { ok: false, reason: "not_authorized" };
  return scopedReceipt({ studioId, clientId, attemptId, legalNameReader: async () => null });
}

async function scopedReceipt(args: Omit<Parameters<typeof loadPaymentReceiptView>[0], "viewer">): Promise<PaymentReceiptViewResult> {
  const admin = createAdminClient();
  const { data: attemptRow, error: attemptError } = await admin
    .from("payment_charge_attempts")
    .select(
      "id, client_id, charge_reason, amount_cents, currency, status, stripe_livemode, stripe_payment_intent_id, stripe_charge_id, charged_at, client_payment_method_id",
    )
    .eq("id", args.attemptId)
    .eq("studio_id", args.studioId)
    .eq("client_id", args.clientId)
    .maybeSingle();
  if (attemptError || !attemptRow) return { ok: false, reason: "not_found" };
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

  let last4: string | null = null;
  if (attempt.client_payment_method_id) {
    const { data: cardRow, error: cardError } = await admin
      .from("client_payment_methods")
      .select("last4")
      .eq("id", attempt.client_payment_method_id)
      .eq("studio_id", args.studioId)
      .eq("client_id", attempt.client_id)
      .eq("stripe_livemode", attempt.stripe_livemode)
      .maybeSingle();
    if (cardError) return { ok: false, reason: "not_viewable" };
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
