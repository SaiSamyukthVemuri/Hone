import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import { buildReceiptDocument, type ReceiptDocument } from "@/lib/billing/receipt-document";
import { withFrozenCardTax } from "@/lib/billing/card-receipt-tax";
import { receiptReferenceKey, withReceiptNumber } from "@/lib/billing/receipt-number";
import { issueClientReceipts } from "@/lib/billing/receipt-number-issue";
import type { ReceiptSnapshot } from "@/lib/billing/receipt-snapshot";
import { renderReceiptPdf } from "@/lib/billing/receipt-pdf";
import { UnsupportedReceiptCharacterError } from "@/lib/billing/receipt-fonts";
import {
  resolveReplyTo,
  studioClientContactEmail,
} from "@/lib/email/studio-identity";
import { recordOpsAlert } from "@/lib/ops/alerts";
import {
  renderReceiptEmail,
  toReceiptFacts,
  chargeReasonLabel,
} from "@/lib/email/templates/payment-receipt";
import { createClient as createSignedInClient } from "@/lib/supabase/server";
import { clientCommunicationName, clientLegalName } from "@/lib/clients/identity";
import { readLegalIdentity } from "@/lib/clients/legal-identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";

export type SendPaymentChargeReceiptResult =
  | { ok: true; status: "sent"; emailTo: string }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_succeeded"
        | "missing_payment_intent"
        | "already_sent"
        | "in_flight"
        | "client_email_missing"
        | "studio_missing"
        | "send_failed_retryable"
        | "send_failed_terminal"
        | "send_failed_state_not_recorded"
        | "send_ambiguous_state_not_recorded"
        | "sent_but_record_update_failed"
        | "not_authorized"
        | "receipt_pdf_unavailable"
        | "blocked_by_refund"
        | "database_error";
      message: string;
      emailTo?: string;
      sentAt?: string | null;
    };

const ALREADY_SENT_MESSAGE = "Receipt has already been sent.";
const IN_FLIGHT_MESSAGE =
  "A receipt send is already in flight for this attempt.";
const BLOCKED_BY_REFUND_MESSAGE =
  "Automatic receipt delivery was skipped because refund activity exists for " +
  "this charge. Review the payment and refund state before sending a receipt " +
  "manually.";
const NOT_SUCCEEDED_MESSAGE =
  "Receipts can only be sent for a succeeded charge.";
const MISSING_PI_MESSAGE =
  "Charge is missing a PaymentIntent id; receipt cannot be built.";
const CLIENT_EMAIL_MISSING_MESSAGE =
  "Client has no email on file. Add one before sending the receipt.";
const STUDIO_MISSING_MESSAGE =
  "Studio details are missing for this attempt.";
const SEND_FAILED_TERMINAL_MESSAGE =
  "Receipt email failed and cannot be retried automatically.";
const SEND_FAILED_STATE_NOT_RECORDED_MESSAGE =
  "The receipt did not send, and Hone could not record that. This charge needs an operator to clear it before another attempt.";
const SEND_AMBIGUOUS_STATE_NOT_RECORDED_MESSAGE =
  "Hone could not confirm whether this receipt was delivered, and could not record the outcome. Check the email provider before clearing this charge or sending again -- the client may already have received it.";
const GENERIC_DB_MESSAGE =
  "We could not record the receipt send. Please try again.";

function logInternal(event: string, detail: unknown): void {
  try {
    console.error(
      JSON.stringify({
        event,
        detail,
        timestamp: new Date().toISOString(),
      }),
    );
  } catch {
    console.error(event, detail);
  }
}

function sanitiseSafe(s: string, max: number): string {
  return s.replace(/\s+/g, " ").trim().slice(0, max);
}

async function releaseAfterPdfFailure(args: {
  attempt: AttemptRow;
  studioId: string;
  admin: ReturnType<typeof createAdminClient>;
  error: unknown;
}): Promise<SendPaymentChargeReceiptResult> {
  const safeError = sanitiseSafe(
    args.error instanceof Error ? args.error.message : String(args.error),
    200,
  );
  const unsupported = args.error instanceof UnsupportedReceiptCharacterError;
  const { error: releaseErr } = await args.admin
    .from("payment_charge_attempts")
    .update({
      receipt_status: null,
      receipt_failure_code: null,
      receipt_failure_message_safe: null,
    })
    .eq("id", args.attempt.id)
    .eq("studio_id", args.studioId)
    .eq("receipt_status", "sending");

  if (releaseErr) {
    return await reportSettlementFailure({
      deliveryUnknown: false,
      reason: "send_failed_state_not_recorded",
      event: "payment_receipt_pdf_release_failed",
      message:
        "The receipt PDF could not be prepared, so NO email was sent, and Hone " +
        "could not release receipt_status back to null. The row is stuck in " +
        "'sending'. No client email went out; clear the row to allow a retry.",
      attempt: args.attempt,
      studioId: args.studioId,
      dbError: releaseErr,
      providerError: safeError,
    });
  }

  if (args.error instanceof ReceiptTaxUnavailableError) {
    logInternal("payment_receipt_tax_unavailable", { attemptId: args.attempt.id });
    await recordOpsAlert({
      severity: "warning",
      event: "payment_receipt_tax_unavailable",
      message:
        "The charge records tax but its frozen receipt tax could not be read, so no receipt email was sent. " +
        "The charge is unaffected; check the receipt record before sending it again.",
      studioId: args.studioId,
      clientId: args.attempt.client_id,
      route: "lib/billing/payment-receipt:releaseAfterPdfFailure",
      safeDetails: { attempt_id: args.attempt.id },
    });
    return {
      ok: false,
      reason: "receipt_pdf_unavailable",
      message:
        "Hone could not confirm the tax for this receipt, so no receipt was sent. The payment is unaffected. " +
        "Try sending the receipt again, or contact support if this continues.",
    };
  }
  logInternal("payment_receipt_pdf_failed", {
    attemptId: args.attempt.id,
    errorClass: thrownErrorClass(args.error),
  });
  await recordOpsAlert({
    severity: "warning",
    event: "payment_receipt_pdf_failed",
    message:
      "The receipt PDF could not be prepared, so no receipt email was sent. " +
      "The charge is unaffected and the receipt can be sent again manually.",
    studioId: args.studioId,
    clientId: args.attempt.client_id,
    route: "lib/billing/payment-receipt:releaseAfterPdfFailure",
    safeDetails: { attempt_id: args.attempt.id, error: safeError },
  });
  return {
    ok: false,
    reason: "receipt_pdf_unavailable",
    message: unsupported
      ? "Hone could not prepare the receipt PDF because the client or studio " +
        "name contains characters it cannot render, so no receipt was sent. " +
        "The payment is unaffected. Send the receipt manually, or contact " +
        "support to have the name updated."
      : "Hone could not prepare the receipt PDF, so no receipt was sent. The " +
        "payment is unaffected. Try sending the receipt again.",
  };
}

async function reportSettlementFailure(args: {
  event: string;
  message: string;
  attempt: AttemptRow;
  studioId: string;
  dbError: { code?: string | null; message?: string | null };
  providerError: string;
  deliveryUnknown: boolean;
  reason:
    | "send_failed_state_not_recorded"
    | "send_ambiguous_state_not_recorded";
}): Promise<SendPaymentChargeReceiptResult> {
  logInternal(args.event, {
    code: dbErrorCode(args.dbError),
    attemptId: args.attempt.id,
  });
  await recordOpsAlert({
    severity: "critical",
    event: args.event,
    message: args.message,
    studioId: args.studioId,
    clientId: args.attempt.client_id,
    route: "lib/billing/payment-receipt:sendPaymentChargeReceipt",
    safeDetails: {
      attempt_id: args.attempt.id,
      charge_reason: args.attempt.charge_reason,
      stuck_receipt_status: "sending",
      delivery: args.deliveryUnknown ? "unknown" : "not_delivered",
      provider_error: args.providerError,
      db_code: args.dbError.code ?? null,
    },
  });
  return {
    ok: false,
    reason: args.reason,
    message: args.deliveryUnknown
      ? SEND_AMBIGUOUS_STATE_NOT_RECORDED_MESSAGE
      : SEND_FAILED_STATE_NOT_RECORDED_MESSAGE,
  };
}

type AttemptRow = {
  id: string;
  studio_id: string;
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
  receipt_status: string | null;
  receipt_sent_at: string | null;
  receipt_email_to: string | null;
  tax_settings_id?: string | null;
  tax_cents?: number | null;
  visit_bill_id?: string | null;
};

class ReceiptTaxUnavailableError extends Error {
  constructor() {
    super("The charge records tax, but its frozen receipt tax could not be read.");
  }
}

type StudioRow = {
  id: string;
  name: string;
  owner_email: string | null;
  postcare_contact_email: string | null;
  timezone?: string | null;
};

type ClientRow = {
  id: string;
  studio_id: string;
  name: string;
  preferred_name?: string | null;
  email: string | null;
};

// Security: legal names are read with the signed-in session; no service role has a grant.
async function readSignedInLegalName(clientId: string): Promise<string | null> {
  try {
    const read = await readLegalIdentity(await createSignedInClient(), clientId);
    if (!read.ok || !read.value) return null;
    return clientLegalName(read.value);
  } catch {
    return null;
  }
}

// Security: the frozen legal name has no service_role grant, so the owner's own session reads it.
async function readFrozenLegalName(studioId: string, attemptId: string): Promise<string | null> {
  try {
    const { data, error } = await (await createSignedInClient())
      .from("payment_receipts").select("client_legal_name")
      .eq("studio_id", studioId).eq("source", "charge_attempt").eq("payment_id", attemptId).maybeSingle();
    return error ? null : ((data as { client_legal_name: string | null } | null)?.client_legal_name ?? null);
  } catch {
    return null;
  }
}

function resolveStudioContactEmail(studio: StudioRow): string | null {
  return studioClientContactEmail(studio);
}

type CardReceiptIssue = { number: string; snapshot: ReceiptSnapshot };

async function issuedCardReceipt(studioId: string, attempt: AttemptRow): Promise<CardReceiptIssue | null> {
  const reference = { source: "charge_attempt", id: attempt.id } as const;
  const issued = (await issueClientReceipts(studioId, attempt.client_id, [reference]))?.get(receiptReferenceKey(reference));
  if (!issued?.snapshot || issued.snapshot.clientId !== attempt.client_id) return null;
  return { number: issued.number, snapshot: issued.snapshot };
}

// Constraint: F32-04 and G1, a charge that records tax is emailed only with its frozen tax rows.
function asIssued(document: ReceiptDocument, attempt: AttemptRow, issued: CardReceiptIssue | null): ReceiptDocument {
  const recordsTax = attempt.tax_settings_id != null || attempt.tax_cents != null || attempt.visit_bill_id != null;
  const taxed = issued && withFrozenCardTax(document, issued.snapshot);
  if (!taxed && recordsTax) throw new ReceiptTaxUnavailableError();
  if (!issued) return document;
  // Security: the emailed card receipt names no treatment; the service and visit date stay on the signed-in copy.
  return withReceiptNumber(taxed ?? document, issued.number);
}

export type ReceiptClaimPolicy = "automatic" | "manual";

export async function sendPaymentChargeReceipt(args: {
  attemptId: string;
  studioId: string;
  practitionerId: string;
  claimPolicy?: ReceiptClaimPolicy;
  legalNameReader?: (clientId: string) => Promise<string | null>;
}): Promise<SendPaymentChargeReceiptResult> {
  const claimPolicy: ReceiptClaimPolicy = args.claimPolicy ?? "manual";
  const admin = createAdminClient();

  const { data: attemptRow } = await admin
    .from("payment_charge_attempts")
    .select(
      "id, studio_id, client_id, charge_reason, amount_cents, currency, status, stripe_livemode, stripe_payment_intent_id, stripe_charge_id, charged_at, client_payment_method_id, receipt_status, receipt_sent_at, receipt_email_to, tax_settings_id, tax_cents, visit_bill_id",
    )
    .eq("id", args.attemptId)
    .eq("studio_id", args.studioId)
    .maybeSingle();
  if (!attemptRow) {
    return {
      ok: false,
      reason: "not_found",
      message: "Charge attempt not found.",
    };
  }
  const attempt = attemptRow as AttemptRow;
  if (attempt.status !== "succeeded") {
    return {
      ok: false,
      reason: "not_succeeded",
      message: NOT_SUCCEEDED_MESSAGE,
    };
  }
  if (attempt.stripe_livemode !== inferStripeLivemode()) {
    return {
      ok: false,
      reason: "not_authorized",
      message: "Receipt mode does not match the deployment mode.",
    };
  }
  if (!attempt.stripe_payment_intent_id) {
    return {
      ok: false,
      reason: "missing_payment_intent",
      message: MISSING_PI_MESSAGE,
    };
  }
  if (!attempt.charged_at) {
    return {
      ok: false,
      reason: "missing_payment_intent",
      message: MISSING_PI_MESSAGE,
    };
  }

  if (attempt.receipt_status === "sent") {
    return {
      ok: false,
      reason: "already_sent",
      message: ALREADY_SENT_MESSAGE,
      emailTo: attempt.receipt_email_to ?? undefined,
      sentAt: attempt.receipt_sent_at,
    };
  }
  if (attempt.receipt_status === "failed" && claimPolicy === "automatic") {
    return {
      ok: false,
      reason: "in_flight",
      message: IN_FLIGHT_MESSAGE,
    };
  }
  if (attempt.receipt_status === "sending") {
    return {
      ok: false,
      reason: "in_flight",
      message: IN_FLIGHT_MESSAGE,
    };
  }

  const { data: clientRow } = await readWithPreferredName((withPreferred) =>
    admin
      .from("clients")
      .select(`id, studio_id, name, ${preferredNameColumn(withPreferred)}email`)
      .eq("id", attempt.client_id)
      .eq("studio_id", args.studioId)
      .maybeSingle(),
  );
  if (!clientRow) {
    return {
      ok: false,
      reason: "client_email_missing",
      message: CLIENT_EMAIL_MISSING_MESSAGE,
    };
  }
  const client = clientRow as unknown as ClientRow;
  const clientEmail = client.email?.trim() ?? "";
  if (clientEmail.length === 0) {
    return {
      ok: false,
      reason: "client_email_missing",
      message: CLIENT_EMAIL_MISSING_MESSAGE,
    };
  }

  const { data: studioRow } = await admin
    .from("studios")
    .select("id, name, owner_email, postcare_contact_email, timezone")
    .eq("id", args.studioId)
    .maybeSingle();
  if (!studioRow) {
    return {
      ok: false,
      reason: "studio_missing",
      message: STUDIO_MISSING_MESSAGE,
    };
  }
  const studio = studioRow as StudioRow;

  // Constraint: this conditional UPDATE is the atomic claim; a row already sending or sent refuses it.
  const claimQuery = admin
    .from("payment_charge_attempts")
    .update({
      receipt_status: "sending",
      receipt_failure_code: null,
      receipt_failure_message_safe: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", attempt.id)
    .eq("studio_id", args.studioId)
    .eq("status", "succeeded");
  const { data: claimedRows, error: claimErr } = await (claimPolicy ===
  "automatic"
    ? claimQuery.is("receipt_status", null).is("refund_status", null)
    : claimQuery.or("receipt_status.is.null,receipt_status.eq.failed")
  ).select("id");
  if (claimErr) {
    logInternal("payment_receipt_claim_failed", {
      code: dbErrorCode(claimErr),
      attemptId: attempt.id,
    });
    return {
      ok: false,
      reason: "database_error",
      message: GENERIC_DB_MESSAGE,
    };
  }
  if (!claimedRows || claimedRows.length === 0) {
    const { data: re } = await admin
      .from("payment_charge_attempts")
      .select("receipt_status, receipt_sent_at, receipt_email_to, refund_status")
      .eq("id", attempt.id)
      .maybeSingle();

    if (re?.receipt_status === "sent") {
      return {
        ok: false,
        reason: "already_sent",
        message: ALREADY_SENT_MESSAGE,
        emailTo: (re.receipt_email_to as string | null) ?? undefined,
        sentAt: (re.receipt_sent_at as string | null) ?? null,
      };
    }

    if (re?.receipt_status === "sending") {
      return { ok: false, reason: "in_flight", message: IN_FLIGHT_MESSAGE };
    }

    if (claimPolicy === "automatic" && typeof re?.refund_status === "string") {
      return {
        ok: false,
        reason: "blocked_by_refund",
        message: BLOCKED_BY_REFUND_MESSAGE,
      };
    }

    return {
      ok: false,
      reason: "in_flight",
      message: IN_FLIGHT_MESSAGE,
    };
  }

  let cardLast4: string | null = null;
  if (attempt.client_payment_method_id) {
    const { data: cardRow } = await admin
      .from("client_payment_methods")
      .select("last4")
      .eq("id", attempt.client_payment_method_id)
      .eq("studio_id", attempt.studio_id)
      .eq("client_id", attempt.client_id)
      .eq("stripe_livemode", attempt.stripe_livemode)
      .maybeSingle();
    const raw = (cardRow?.last4 as string | null | undefined)?.trim();
    cardLast4 = raw ? raw : null;
  }

  const issued = await issuedCardReceipt(args.studioId, attempt);
  const frozen = issued?.snapshot ?? null;
  const shownClient = frozen ? { name: frozen.clientName, preferred_name: frozen.clientPreferredName } : client;
  const greetingName = clientCommunicationName({
    name: shownClient.name,
    preferred_name: shownClient.preferred_name,
  });
  const legalName = issued
    ? await readFrozenLegalName(args.studioId, attempt.id)
    : await (args.legalNameReader ?? readSignedInLegalName)(attempt.client_id);

  const baseFacts = { ...toReceiptFacts({
    studioName: frozen ? frozen.studio.name : studio.name,
    studioContactEmail: frozen
      ? studioClientContactEmail({ postcare_contact_email: frozen.studio.postcareContactEmail, owner_email: frozen.studio.ownerEmail })
      : resolveStudioContactEmail(studio),
    clientName: shownClient.name,
    chargeReasonLabel: chargeReasonLabel(attempt.charge_reason),
    amountCents: attempt.amount_cents,
    currencyCode: attempt.currency,
    chargedAt: new Date(attempt.charged_at),
    stripePaymentIntentId: attempt.stripe_payment_intent_id,
    stripeChargeId: attempt.stripe_charge_id,
    last4: cardLast4,
    livemode: attempt.stripe_livemode,
  }), timezone: frozen ? frozen.studio.timezone : studio.timezone };
  const hon58Facts = { ...baseFacts, clientName: greetingName, documentClientName: legalName };
  const hon58NamesInPlay = greetingName !== shownClient.name || legalName !== null;

  let receiptPdf: Buffer;
  let pdfFileName: string;
  let receiptDoc: ReturnType<typeof buildReceiptDocument>;
  try {
    try {
      receiptDoc = asIssued(buildReceiptDocument(hon58Facts), attempt, issued);
      receiptPdf = Buffer.from(await renderReceiptPdf(receiptDoc));
    } catch (err) {
      if (!(hon58NamesInPlay && err instanceof UnsupportedReceiptCharacterError)) throw err;
      receiptDoc = asIssued(buildReceiptDocument(baseFacts), attempt, issued);
      receiptPdf = Buffer.from(await renderReceiptPdf(receiptDoc));
    }
    pdfFileName = receiptDoc.pdfFileName;
  } catch (err) {
    return await releaseAfterPdfFailure({
      attempt,
      studioId: args.studioId,
      admin,
      error: err,
    });
  }
  const { subject, html, text } = renderReceiptEmail(receiptDoc);

  const sendResult = await sendEmailSafely({
    studioIdentity: {
      displayName: studio.name,
      replyTo: resolveReplyTo(resolveStudioContactEmail(studio)),
    },
    to: clientEmail,
    subject,
    html,
    text,
    attachments: [{ filename: pdfFileName, content: receiptPdf }],
  });

  if (sendResult.ok) {
    const { error: writeErr } = await admin
      .from("payment_charge_attempts")
      .update({
        receipt_status: "sent",
        receipt_sent_at: new Date().toISOString(),
        receipt_email_to: clientEmail,
        receipt_failure_code: null,
        receipt_failure_message_safe: null,
      })
      .eq("id", attempt.id)
      .eq("studio_id", args.studioId)
      .eq("receipt_status", "sending");
    if (writeErr) {
      logInternal("payment_receipt_sent_record_update_failed", {
        code: dbErrorCode(writeErr),
        attemptId: attempt.id,
      });
      await recordOpsAlert({
        severity: "critical",
        event: "payment_receipt_sent_record_update_failed",
        message:
          "Receipt email may have been delivered, but Hone failed to persist receipt_status='sent'. Manual reconciliation required before retrying.",
        studioId: args.studioId,
        clientId: attempt.client_id,
        route: "lib/billing/payment-receipt:sendPaymentChargeReceipt",
        safeDetails: {
          attempt_id: attempt.id,
          charge_reason: attempt.charge_reason,
          receipt_email_to: clientEmail,
          db_code: writeErr.code ?? null,
        },
      });
      return {
        ok: false,
        reason: "sent_but_record_update_failed",
        message:
          "The receipt email may have been sent, but Hone could not record it. Do not send again until this is checked.",
        emailTo: clientEmail,
      };
    }
    return { ok: true, status: "sent", emailTo: clientEmail };
  }

  if (sendResult.retryable) {
    await recordOpsAlert({
      severity: "critical",
      event: "payment_receipt_send_ambiguous_claim_held",
      message:
        "Receipt delivery is UNKNOWN (retryable provider failure: timeout, network, empty response or 5xx, so the email may have been accepted). " +
        "receipt_status is deliberately LEFT AT 'sending' rather than released, so no automatic or manual caller can send a second receipt for this charge. " +
        "RECONCILE WITH THE EMAIL PROVIDER before clearing this row or sending again.",
      studioId: args.studioId,
      clientId: attempt.client_id,
      route: "lib/billing/payment-receipt:sendPaymentChargeReceipt",
      safeDetails: {
        attempt_id: attempt.id,
        charge_reason: attempt.charge_reason,
        claim_policy: claimPolicy,
        claim_released: false,
        delivery_unknown: true,
        error: sanitiseSafe(sendResult.error, 200),
      },
    });
    return {
      ok: false,
      reason: "send_ambiguous_state_not_recorded",
      message:
        "Receipt delivery is UNKNOWN and Hone has deliberately kept the receipt claim so nothing can send twice. Reconcile with the email provider before sending again.",
    };
  }

  const safeCode = sanitiseSafe("send_failed", 100);
  const safeMessage = sanitiseSafe(sendResult.error, 1000);
  const { error: terminalErr } = await admin
    .from("payment_charge_attempts")
    .update({
      receipt_status: "failed",
      receipt_failure_code: safeCode,
      receipt_failure_message_safe: safeMessage,
    })
    .eq("id", attempt.id)
    .eq("studio_id", args.studioId)
    .eq("receipt_status", "sending");
  if (terminalErr) {
    return await reportSettlementFailure({
      deliveryUnknown: false,
      reason: "send_failed_state_not_recorded",
      event: "payment_receipt_terminal_record_failed",
      message:
        "Receipt send failed terminally, but Hone could not persist receipt_status='failed'. The row is stuck in 'sending' and the receipt cannot be retried until an operator clears it.",
      attempt,
      studioId: args.studioId,
      dbError: terminalErr,
      providerError: safeMessage,
    });
  }
  await recordOpsAlert({
    severity: "critical",
    event: "payment_receipt_send_failed_terminal",
    message:
      "Receipt email failed with a non-retryable error. The row is parked as receipt_status='failed' for operator review.",
    studioId: args.studioId,
    clientId: attempt.client_id,
    route: "lib/billing/payment-receipt:sendPaymentChargeReceipt",
    safeDetails: {
      attempt_id: attempt.id,
      charge_reason: attempt.charge_reason,
      error: safeMessage,
    },
  });
  return {
    ok: false,
    reason: "send_failed_terminal",
    message: SEND_FAILED_TERMINAL_MESSAGE,
  };
}
