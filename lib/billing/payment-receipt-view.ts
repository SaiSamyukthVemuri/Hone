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
import { withRecordedCardRefunds, type CardReceiptRefundEvidence, type ReceiptRefundRow } from "@/lib/billing/receipt-refunds";
import { cardTaxSale, withFrozenCardTax, withRecordedCardTax, type CardReceiptTaxEvidence } from "@/lib/billing/card-receipt-tax";
import { receiptReferenceKey, withReceiptNumber, type ReceiptReference } from "@/lib/billing/receipt-number";
import { issueClientReceipts, issueReceipts } from "@/lib/billing/receipt-number-issue";
import { withFrozenFacts, type IssuedReceipt } from "@/lib/billing/receipt-snapshot";
import type { ReceiptTaxLine } from "@/lib/billing/receipt-tax-rows";
import { readSaleTaxLines } from "@/lib/billing/sale-tax-lines-read";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { PERIOD_RECEIPT_PDF_MAX_RECEIPTS } from "@/lib/billing/receipt-period";

export type PaymentReceiptViewer = { role: string | null };

type ReceiptRefusal = { ok: false; reason: "not_authorized" | "not_found" | "not_viewable" };

export type PaymentReceiptViewResult = { ok: true; document: ReceiptDocument } | ReceiptRefusal;

type ReceiptScope = { viewer: PaymentReceiptViewer; studioId: string; clientId: string; includeRefunds?: boolean };

type AttemptRow = CardReceiptRefundEvidence & CardReceiptTaxEvidence & {
  id: string;
  client_id: string;
  charge_reason: string | null;
  status: string;
  stripe_livemode: boolean;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  charged_at: string | null;
  client_payment_method_id: string | null;
  receipt_refunds?: ReceiptRefundRow[];
  open_refund_reviews?: { id: string }[];
  receipt_visit?: { service: { name: string | null } | null } | null;
};

const PAYMENT_FIELDS = "id, client_id, charge_reason, amount_cents, currency, status, stripe_livemode, stripe_payment_intent_id, stripe_charge_id, charged_at, client_payment_method_id";
const TAX_FIELDS = "tax_settings_id, tax_date, subtotal_cents, tax_cents";
const TAX_REGISTRATION = "receipt_settings:studio_tax_settings!payment_charge_attempts_tax_settings_fk(id,studio_id,registration_number)";
const CARD_TAX_FIELDS = `appointment_id, visit_bill_id, ${TAX_FIELDS}, ${TAX_REGISTRATION}, receipt_bill:visit_bills!payment_charge_attempts_visit_bill_id_fkey(id, studio_id, appointment_id, currency, total_cents, ${TAX_FIELDS}, receipt_settings:studio_tax_settings!visit_bills_tax_settings_fk(id,studio_id,registration_number)), receipt_visit:appointments!payment_charge_attempts_appointment_studio_fk(service:services!appointments_service_same_studio_fk(name))`;
const PORTAL_FIELDS = "appointment_id, visit_bill_id, refund_status, refund_amount_cents, stripe_refund_status, stripe_refund_id, stripe_charge_refund_event_id";
const REFUND_FIELDS = "refund_status, refund_amount_cents, stripe_refund_status, stripe_refund_id, stripe_charge_refund_event_id, receipt_refunds:payment_refunds!payment_refunds_attempt_id_fkey(id,currency,amount_cents,status), open_refund_reviews:payment_refund_reviews!payment_refund_reviews_attempt_id_fkey(id)";
const REFUND_ROW_LIMIT = 500;

async function readSignedInLegalName(clientId: string): Promise<string | null> {
  try {
    const read = await readLegalIdentity(await createSignedInClient(), clientId);
    if (!read.ok || !read.value) return null;
    return clientLegalName(read.value);
  } catch {
    return null;
  }
}

type ViewableAttempt = AttemptRow & { stripe_payment_intent_id: string; charged_at: string };

function isViewableAttempt(attempt: AttemptRow, mode: boolean): attempt is ViewableAttempt {
  return attempt.status === "succeeded" && Boolean(attempt.stripe_payment_intent_id && attempt.charged_at) && attempt.stripe_livemode === mode;
}

async function readReceiptIdentity(admin: ReturnType<typeof createAdminClient>, args: Pick<ReceiptScope, "studioId" | "clientId">) {
  const [{ data: clientRow }, { data: studioRow }] = await Promise.all([
    readWithPreferredName((withPreferred) =>
      admin
        .from("clients")
        .select(`id, name, ${preferredNameColumn(withPreferred)}studio_id`)
        .eq("id", args.clientId)
        .eq("studio_id", args.studioId)
        .maybeSingle(),
    ),
    admin
      .from("studios")
      .select("id, name, owner_email, postcare_contact_email")
      .eq("id", args.studioId)
      .maybeSingle(),
  ]);
  if (!clientRow || !studioRow) return null;
  const client = clientRow as unknown as { name: string; preferred_name?: string | null };
  const studio = studioRow as { name: string; owner_email: string | null; postcare_contact_email: string | null };

  return { client, studio };
}

async function readCardTaxLines(supabase: Awaited<ReturnType<typeof createSignedInClient>>, attempt: AttemptRow, studioId: string) {
  const sale = cardTaxSale(attempt);
  return sale ? readSaleTaxLines(supabase, { studioId, ...sale }) : [];
}

function buildCardDocument(attempt: ViewableAttempt, live: NonNullable<Awaited<ReturnType<typeof readReceiptIdentity>>>, last4: string | null, legalName: string | null, frozen: IssuedReceipt["snapshot"]): ReceiptDocument {
  const studio = frozen
    ? { ...live.studio, name: frozen.studio.name, postcare_contact_email: frozen.studio.postcareContactEmail, owner_email: frozen.studio.ownerEmail }
    : live.studio;
  const client = frozen ? { ...live.client, name: frozen.clientName, preferred_name: frozen.clientPreferredName } : live.client;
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
  return buildReceiptDocument({
    ...facts,
    clientName: clientCommunicationName({ name: client.name, preferred_name: client.preferred_name }),
    documentClientName: legalName,
  });
}

function buildViewDocument(attempt: ViewableAttempt, live: NonNullable<Awaited<ReturnType<typeof readReceiptIdentity>>>, last4: string | null, legalName: string | null, studioId: string, liveTaxLines: readonly ReceiptTaxLine[], issued: IssuedReceipt): ReceiptDocument | null {
  const frozen = issued.snapshot;
  const taxLines = frozen ? frozen.taxLines : liveTaxLines;
  const document = buildCardDocument(attempt, live, last4, legalName, frozen);
  const taxed = withRecordedCardTax(document, attempt, studioId, taxLines);
  return taxed && withFrozenFacts(withReceiptNumber(taxed, issued.number, frozen ? frozen.serviceName : attempt.receipt_visit?.service?.name), frozen, issued.state);
}

function receiptAttempts(db: ReturnType<typeof createAdminClient>, { studioId, clientId, includeRefunds }: ReceiptScope, realm: ReceiptRealm = "owner") {
  const columns = `${PAYMENT_FIELDS}, ${realm === "owner" ? CARD_TAX_FIELDS : PORTAL_FIELDS}`;
  const attempts = db
    .from("payment_charge_attempts")
    .select<string, AttemptRow>(includeRefunds ? `${columns}, ${REFUND_FIELDS}` : columns)
    .eq("studio_id", studioId)
    .eq("client_id", clientId);
  const query = realm === "owner" ? attempts.eq("receipt_bill.studio_id", studioId) : attempts;
  if (!includeRefunds) return query;
  return query
    .eq("receipt_refunds.studio_id", studioId)
    .eq("receipt_refunds.legacy", false)
    .eq("open_refund_reviews.studio_id", studioId)
    .is("open_refund_reviews.resolved_at", null)
    .limit(REFUND_ROW_LIMIT, { referencedTable: "receipt_refunds" })
    .limit(1, { referencedTable: "open_refund_reviews" });
}

function addRefunds(document: ReceiptDocument, attempt: AttemptRow): PaymentReceiptViewResult {
  const refunds = attempt.receipt_refunds;
  const reviews = attempt.open_refund_reviews;
  if (!Array.isArray(refunds) || refunds.length >= REFUND_ROW_LIMIT || !Array.isArray(reviews)) {
    return { ok: false, reason: "not_viewable" };
  }
  return { ok: true, document: withRecordedCardRefunds(document, attempt, refunds, reviews.length > 0) };
}

type CardViewArgs = ReceiptScope & { attemptId: string; legalNameReader?: (clientId: string) => Promise<string | null> };
type ReceiptRealm = "owner" | "portal";
type CardViewAccess = {
  realm: ReceiptRealm;
  db: ReturnType<typeof createAdminClient>;
  issue: (references: readonly ReceiptReference[]) => Promise<Map<string, IssuedReceipt> | null>;
};

export async function loadPaymentReceiptView(args: CardViewArgs): Promise<PaymentReceiptViewResult> {
  if (args.viewer.role !== "owner") return { ok: false, reason: "not_authorized" };
  return loadCardReceiptView(args, { realm: "owner", db: await createSignedInClient(), issue: (refs) => issueReceipts(args.studioId, refs) });
}

export async function loadPortalReceipt(attemptId: string): Promise<PaymentReceiptViewResult> {
  const { requirePortalSessionForAction } = await import("@/lib/portal/session");
  const auth = await requirePortalSessionForAction("Sign in again to view your receipt.");
  if (!auth.ok) return { ok: false, reason: "not_authorized" };
  const { studioId, clientId } = auth.session;
  const { getPortalIdentity } = await import("@/lib/portal/queries");
  if (!(await getPortalIdentity(studioId, clientId))) return { ok: false, reason: "not_authorized" };
  return loadCardReceiptView(
    { viewer: { role: null }, studioId, clientId, attemptId, legalNameReader: async () => null },
    { realm: "portal", db: createAdminClient(), issue: (refs) => issueClientReceipts(studioId, clientId, refs) },
  );
}

// Security: service_role cannot read the bill or refund rows, so the client's tax comes from the frozen receipt and refunds from SQL.
async function portalCardDocument(document: ReceiptDocument, attempt: ViewableAttempt, issued: IssuedReceipt, scope: ReceiptScope): Promise<ReceiptDocument | null> {
  const { snapshot } = issued;
  if (!snapshot || snapshot.clientId !== scope.clientId || snapshot.currency !== attempt.currency
    || snapshot.amountPaidCents !== attempt.amount_cents || (snapshot.bill?.id ?? null) !== (attempt.visit_bill_id ?? null)) return null;
  const taxed = withFrozenCardTax(document, snapshot);
  if (!taxed) return null;
  const { data, error } = await createAdminClient().rpc("client_card_receipt_refunds", {
    p_studio_id: scope.studioId, p_client_id: scope.clientId, p_attempt_id: attempt.id,
  });
  const recorded = data as { refunds?: unknown; under_review?: unknown } | null;
  if (error || !Array.isArray(recorded?.refunds) || typeof recorded.under_review !== "boolean") return null;
  const numbered = withFrozenFacts(withReceiptNumber(taxed, issued.number, snapshot.serviceName), snapshot, issued.state);
  return withRecordedCardRefunds(numbered, attempt, recorded.refunds as ReceiptRefundRow[], recorded.under_review);
}

async function loadCardReceiptView(args: CardViewArgs, access: CardViewAccess): Promise<PaymentReceiptViewResult> {
  const supabase = access.db;
  const { data: attemptRow, error: attemptError } = await receiptAttempts(supabase, args, access.realm)
    .eq("id", args.attemptId)
    .maybeSingle();
  if (attemptError || !attemptRow) return { ok: false, reason: "not_found" };
  const attempt = attemptRow;
  if (!isViewableAttempt(attempt, inferStripeLivemode())) return { ok: false, reason: "not_viewable" };
  const admin = createAdminClient();
  const identity = await readReceiptIdentity(admin, args);
  if (!identity) return { ok: false, reason: "not_found" };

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
  const [legalName, taxLines] = await Promise.all([
    (args.legalNameReader ?? readSignedInLegalName)(attempt.client_id),
    access.realm === "owner" ? readCardTaxLines(supabase, attempt, args.studioId) : [],
  ]);
  if (!taxLines) return { ok: false, reason: "not_viewable" };
  const reference = { source: "charge_attempt", id: attempt.id } as const;
  const issued = (await access.issue([reference]))?.get(receiptReferenceKey(reference));
  if (!issued) return { ok: false, reason: "not_viewable" };
  if (access.realm === "portal") {
    const base = buildCardDocument(attempt, identity, last4, legalName, issued.snapshot);
    const portalDocument = await portalCardDocument(base, attempt, issued, args);
    return portalDocument ? { ok: true, document: portalDocument } : { ok: false, reason: "not_viewable" };
  }
  const document = buildViewDocument(attempt, identity, last4, legalName, args.studioId, taxLines, issued);
  if (!document) return { ok: false, reason: "not_viewable" };
  return args.includeRefunds ? addRefunds(document, attempt) : { ok: true, document };
}

export async function loadPaymentReceiptCollectionView(args: ReceiptScope & { attemptIds: readonly string[] }):
  Promise<{ ok: true; documents: ReceiptDocument[] } | ReceiptRefusal | { ok: false; reason: "read_failed" }> {
  if (args.viewer.role !== "owner" || !isReceiptRouteId(args.studioId) || !isReceiptRouteId(args.clientId)) {
    return { ok: false, reason: "not_authorized" };
  }
  if (!args.attemptIds.length || args.attemptIds.length > PERIOD_RECEIPT_PDF_MAX_RECEIPTS || !args.attemptIds.every(isReceiptRouteId)) {
    return { ok: false, reason: "not_viewable" };
  }
  const ids = [...new Set(args.attemptIds.map((id) => id.toLowerCase()))];
  const clientId = args.clientId.toLowerCase();
  const supabase = await createSignedInClient();
  const attempts = await readInChunks<AttemptRow>(ids, (chunk) => receiptAttempts(supabase, args).in("id", chunk));
  if (!attempts.ok) return { ok: false, reason: "read_failed" };
  const rowsById = new Map(attempts.rows.map((row) => [row.id, row]));
  const mode = inferStripeLivemode();
  const ordered: ViewableAttempt[] = [];
  for (const id of ids) {
    const attempt = rowsById.get(id);
    if (!attempt || attempt.client_id !== clientId) return { ok: false, reason: "not_found" };
    if (!isViewableAttempt(attempt, mode)) return { ok: false, reason: "not_viewable" };
    ordered.push(attempt);
  }

  const admin = createAdminClient();
  const methodIds = [...new Set(ordered.flatMap((row) => row.client_payment_method_id ?? []))];
  const [identity, cards, legalName] = await Promise.all([
    readReceiptIdentity(admin, args),
    readInChunks<{ id: string; last4: string | null }>(methodIds, (chunk) => admin
      .from("client_payment_methods")
      .select("id, last4")
      .eq("studio_id", args.studioId)
      .eq("client_id", args.clientId)
      .eq("stripe_livemode", mode)
      .in("id", chunk)),
    readSignedInLegalName(args.clientId),
  ]);
  if (!identity) return { ok: false, reason: "not_found" };
  if (!cards.ok) return { ok: false, reason: "read_failed" };
  const last4ById = new Map(cards.rows.map((row) => [row.id, row.last4?.trim() || null]));
  const numbers = await issueReceipts(args.studioId, ordered.map((attempt) => ({ source: "charge_attempt" as const, id: attempt.id })));
  if (!numbers) return { ok: false, reason: "read_failed" };
  const documents: ReceiptDocument[] = [];
  for (const attempt of ordered) {
    const last4 = last4ById.get(attempt.client_payment_method_id ?? "") ?? null;
    const taxLines = await readCardTaxLines(supabase, attempt, args.studioId);
    if (!taxLines) return { ok: false, reason: "not_viewable" };
    const issued = numbers.get(receiptReferenceKey({ source: "charge_attempt", id: attempt.id }))!;
    const document = buildViewDocument(attempt, identity, last4, legalName, args.studioId, taxLines, issued);
    if (!document) return { ok: false, reason: "not_viewable" };
    const result = args.includeRefunds ? addRefunds(document, attempt) : { ok: true as const, document };
    if (!result.ok) return result;
    documents.push(result.document);
  }
  return { ok: true, documents };
}
