import "server-only";

import { emailBookingReference, emailPaymentReference } from "@/lib/email/booking-reference";
import { clientCommunicationName } from "@/lib/clients/identity";
import { buildRefundConfirmationEmail, type RefundMethod } from "@/lib/email/templates/refund-confirmation";
import { isTemporaryDbError } from "@/lib/db/temporary-error";
import { alertClientEmailNotSent, clientEmailGaveUp } from "@/lib/email/client-email-not-sent";
import { clientEmailIdempotencyKey } from "@/lib/email/client-email-key";
import { studioClientContactEmail, studioEmailIdentity, type StudioEmailIdentity } from "@/lib/email/studio-identity";
import { formatMoney, parsePaymentCurrency } from "@/lib/billing/payment-jurisdiction";

export const REFUND_CONFIRMATION_TEMPLATE_KEY = "refund_confirmation";

// Constraint: a refund settled longer ago than this (a backfilled row) never sends an email.
export const REFUND_CONFIRMATION_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

// Constraint: ships off; only an explicit "true" turns it on, which needs separate activation approval.
export function refundConfirmationEmailEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.HONE_CLIENT_REFUND_EMAIL_ENABLED === "true";
}

export function refundConfirmationDedupeKey(refundId: string): string {
  return `refund:${refundId}`;
}

export type RefundConfirmationOutcome =
  | "disabled"
  | "read_failed"
  | "not_settled"
  | "too_old"
  | "payment_unreadable"
  | "client_archived"
  | "no_recipient"
  | "unknown_currency"
  | "duplicate"
  | "suppressed"
  | "claim_failed"
  | "sent"
  | "send_failed"
  | "send_retry";

type Row = Record<string, unknown>;
type Read = { data: Row | null; error: unknown };
type Query = { select: (c: string) => Query; eq: (c: string, v: unknown) => Query; maybeSingle: () => PromiseLike<Read> };
type AdminLike = {
  from: (table: string) => Query;
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type RefundConfirmationDeps = {
  admin: AdminLike;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  send: (opts: { to: string; subject: string; html: string; text: string; studioIdentity?: StudioEmailIdentity; idempotencyKey: string }) => Promise<{ ok: boolean; retryable?: boolean }>;
};

class ReadFailed extends Error {
  constructor(table: string, readonly temporary: boolean) {
    super(table);
  }
}

async function readOne(admin: AdminLike, table: string, columns: string, filters: Array<[string, unknown]>): Promise<Row> {
  let q = admin.from(table).select(columns);
  for (const [c, v] of filters) q = q.eq(c, v);
  const { data, error } = await q.maybeSingle();
  if (error || !data) throw new ReadFailed(table, isTemporaryDbError(error));
  return data;
}

function methodOf(externalMethod: unknown): RefundMethod {
  if (externalMethod === "paid_cash") return "cash";
  if (externalMethod === "paid_e_transfer") return "e_transfer";
  return "other";
}

function dateLabel(startsAt: unknown, timezone: unknown): string | null {
  if (typeof startsAt !== "string") return null;
  const d = new Date(startsAt);
  if (Number.isNaN(d.getTime())) return null;
  const tz = typeof timezone === "string" && timezone ? timezone : "UTC";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric" }).format(d);
  } catch {
    return null;
  }
}

// Constraint: only a succeeded refund row sends; 0393 keeps that row final, so nothing contradicts it.
export async function notifyClientOfRefund(
  args: { studioId: string; refundId: string },
  deps: RefundConfirmationDeps,
): Promise<RefundConfirmationOutcome> {
  if (!refundConfirmationEmailEnabled(deps.env)) return "disabled";
  const { admin } = deps;
  const { studioId, refundId } = args;

  // Security: service_role holds nothing on payment_refunds (0393); 0557's studio-scoped read is the only way in.
  let refund: Row;
  try {
    const { data, error } = await admin.rpc("read_payment_refund_for_email", { p_studio_id: studioId, p_refund_id: refundId });
    const row = Array.isArray(data) ? (data[0] as Row | undefined) : undefined;
    if (error || !row) return isTemporaryDbError(error) ? "send_retry" : "read_failed";
    refund = row;
  } catch {
    return "read_failed";
  }
  if (refund.status !== "succeeded") return "not_settled";
  // Constraint: settled_at is null for a refund settled before 0557, which therefore never sends.
  const settledAt = typeof refund.settled_at === "string" ? Date.parse(refund.settled_at) : Number.NaN;
  const now = (deps.now ?? (() => new Date()))().getTime();
  if (!Number.isFinite(settledAt) || now - settledAt > REFUND_CONFIRMATION_MAX_AGE_MS) return "too_old";

  let payment: Row;
  let studio: Row;
  let client: Row;
  let appointment: Row | null = null;
  let method: RefundMethod;
  try {
    if (typeof refund.attempt_id === "string") {
      payment = await readOne(admin, "payment_charge_attempts", "id, client_id, appointment_id, amount_cents, currency, status",
        [["id", refund.attempt_id], ["studio_id", studioId]]);
      method = "card";
    } else if (typeof refund.external_payment_id === "string" && typeof refund.external_method === "string") {
      payment = { id: refund.external_payment_id, appointment_id: refund.external_appointment_id, method: refund.external_method,
        amount_cents: refund.external_amount_cents, currency: refund.external_currency };
      method = methodOf(payment.method);
    } else {
      return "payment_unreadable";
    }
    const appointmentId = typeof refund.appointment_id === "string" ? refund.appointment_id
      : typeof payment.appointment_id === "string" ? payment.appointment_id : null;
    if (appointmentId) {
      appointment = await readOne(admin, "appointments", "id, client_id, starts_at", [["id", appointmentId], ["studio_id", studioId]]);
    }
    const clientId = typeof payment.client_id === "string" ? payment.client_id
      : appointment && typeof appointment.client_id === "string" ? appointment.client_id : null;
    if (!clientId) return "payment_unreadable";
    studio = await readOne(admin, "studios", "id, name, timezone, owner_email, postcare_contact_email", [["id", studioId]]);
    client = await readOne(admin, "clients", "id, name, preferred_name, email, archived_at", [["id", clientId], ["studio_id", studioId]]);
  } catch (e) {
    if (e instanceof ReadFailed) return e.temporary ? "send_retry" : "payment_unreadable";
    throw e;
  }

  if (client.archived_at) return "client_archived";
  const to = typeof client.email === "string" ? client.email.trim() : "";
  if (!to || !to.includes("@")) return "no_recipient";
  const currency = parsePaymentCurrency(refund.currency);
  const refundCents = refund.amount_cents;
  const originalCents = payment.amount_cents;
  if (!currency || parsePaymentCurrency(payment.currency) !== currency
      || typeof refundCents !== "number" || typeof originalCents !== "number"
      || !Number.isSafeInteger(refundCents) || !Number.isSafeInteger(originalCents)
      || refundCents <= 0 || refundCents > originalCents) {
    return "unknown_currency";
  }

  const dedupeKey = refundConfirmationDedupeKey(refundId);
  const claim = await admin.rpc("claim_client_email_send", {
    p_studio_id: studioId,
    p_template_key: REFUND_CONFIRMATION_TEMPLATE_KEY,
    p_dedupe_key: dedupeKey,
    p_suppress_key: null,
    p_suppress_seconds: null,
  });
  if (claim.error) return isTemporaryDbError(claim.error) ? "send_retry" : "claim_failed";
  // Constraint: another sender holds the claim and may still fail, so this caller is asked to come back.
  if (claim.data === "in_flight") return "send_retry";
  if (claim.data === "duplicate" && (await clientEmailGaveUp(admin, studioId, REFUND_CONFIRMATION_TEMPLATE_KEY, dedupeKey))) return "send_failed";
  if (claim.data === "duplicate" || claim.data === "suppressed") return claim.data;
  if (claim.data !== "claimed") return "claim_failed";

  const email = buildRefundConfirmationEmail({
    studioName: typeof studio.name === "string" ? studio.name : "",
    clientName: clientCommunicationName(client as { name?: string | null; preferred_name?: string | null }),
    scope: refundCents === originalCents ? "full" : "partial",
    refundAmountLabel: formatMoney(refundCents, currency),
    originalAmountLabel: formatMoney(originalCents, currency),
    method,
    appointmentDateLabel: appointment ? dateLabel(appointment.starts_at, studio.timezone) : null,
    studioContactEmail: studioClientContactEmail(studio as never),
    reference: appointment && typeof appointment.id === "string"
      ? emailBookingReference(appointment.id)
      : emailPaymentReference(String(payment.id)),
  });

  // Constraint: a timed-out send may have arrived; one provider key keeps its retry from sending twice.
  const idempotencyKey = clientEmailIdempotencyKey(studioId, REFUND_CONFIRMATION_TEMPLATE_KEY, dedupeKey);
  let sent = false;
  let retryable = false;
  try {
    const result = await deps.send({ to, ...email, studioIdentity: studioEmailIdentity(studio as never), idempotencyKey });
    sent = result.ok === true;
    retryable = !sent && result.retryable === true;
  } catch {
    sent = false;
  }
  const recorded = await admin.rpc("record_client_email_result", {
    p_studio_id: studioId,
    p_template_key: REFUND_CONFIRMATION_TEMPLATE_KEY,
    p_dedupe_key: dedupeKey,
    p_sent: sent,
  });
  // Constraint: an unrecorded result is not final; the redelivery reuses the provider key and records it.
  if (recorded.error || recorded.data !== true) return "send_retry";
  if (sent) return "sent";
  return retryable ? "send_retry" : "send_failed";
}

async function defaultDeps(): Promise<RefundConfirmationDeps> {
  const [{ createAdminClient }, { sendEmailSafely }] = await Promise.all([
    import("@/lib/supabase/admin-server"),
    import("@/lib/email/send-appointment"),
  ]);
  return { admin: createAdminClient() as unknown as AdminLike, send: sendEmailSafely };
}

const NOT_SENT: ReadonlySet<string> = new Set(["send_failed", "claim_failed", "read_failed", "payment_unreadable", "unknown_currency", "error"]);

async function alertIfNotSent<T extends string>(studioId: string, paymentReference: string, outcome: T): Promise<T> {
  if (NOT_SENT.has(outcome)) {
    await alertClientEmailNotSent({ studioId, templateKey: REFUND_CONFIRMATION_TEMPLATE_KEY, paymentReference, outcome });
  }
  return outcome;
}

export async function notifyClientOfRefundSafely(
  args: { studioId: string; refundId: string },
  deps?: RefundConfirmationDeps,
): Promise<RefundConfirmationOutcome | "error"> {
  if (!refundConfirmationEmailEnabled(deps?.env)) return "disabled";
  let outcome: RefundConfirmationOutcome | "error";
  try {
    outcome = await notifyClientOfRefund(args, deps ?? (await defaultDeps()));
  } catch {
    outcome = "error";
  }
  return alertIfNotSent(args.studioId, args.refundId, outcome);
}

const EXTERNAL_RETRY_PAUSES_MS = [1000, 2000];

// Constraint: no Stripe event retries a cash or e-transfer refund email; false means staff tell the client.
export async function notifyClientOfExternalRefundSafely(
  args: { studioId: string; refundId: string },
  deps?: RefundConfirmationDeps,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<boolean> {
  if (!refundConfirmationEmailEnabled(deps?.env)) return true;
  let outcome: RefundConfirmationOutcome | "error";
  try {
    const d = deps ?? (await defaultDeps());
    outcome = await notifyClientOfRefund(args, d);
    for (const ms of EXTERNAL_RETRY_PAUSES_MS) {
      if (outcome !== "send_retry") break;
      await pause(ms);
      outcome = await notifyClientOfRefund(args, d);
    }
  } catch {
    outcome = "error";
  }
  if (outcome === "send_retry") outcome = "send_failed";
  await alertIfNotSent(args.studioId, args.refundId, outcome);
  return !NOT_SENT.has(outcome);
}

export function stripeRefundIdsOfEvent(event: { type: string; data: { object: unknown } }): string[] {
  const obj = event.data.object as { id?: unknown; object?: unknown; refunds?: { data?: Array<{ id?: unknown }> } | null };
  const ids = event.type.startsWith("refund.")
    ? [obj.object === "refund" ? obj.id : null]
    : event.type === "charge.refunded" ? (obj.refunds?.data ?? []).map((r) => r?.id) : [];
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && /^re_[A-Za-z0-9]{1,64}$/.test(id)))];
}

export async function notifyClientsOfStripeRefundEventSafely(
  event: { type: string; data: { object: unknown } },
  studioId: string | null,
  deps?: RefundConfirmationDeps,
): Promise<Array<RefundConfirmationOutcome | "error">> {
  if (!refundConfirmationEmailEnabled(deps?.env)) return [];
  return notifyClientsOfStripeRefundIdsSafely(studioId, stripeRefundIdsOfEvent(event), deps);
}

export async function notifyClientsOfStripeRefundIdsSafely(
  studioId: string | null,
  stripeRefundIds: ReadonlyArray<string | null | undefined>,
  deps?: RefundConfirmationDeps,
): Promise<Array<RefundConfirmationOutcome | "error">> {
  if (!refundConfirmationEmailEnabled(deps?.env)) return [];
  const ids = [...new Set(stripeRefundIds.filter((id): id is string => typeof id === "string" && /^re_[A-Za-z0-9]{1,64}$/.test(id)))];
  if (!studioId || ids.length === 0) return [];
  try {
    const d = deps ?? (await defaultDeps());
    const { data, error } = await d.admin.rpc("read_payment_refund_ids_for_email", { p_studio_id: studioId, p_stripe_refund_ids: ids });
    if (error || !Array.isArray(data)) {
      return [isTemporaryDbError(error) ? "send_retry" : await alertIfNotSent(studioId, ids[0], "read_failed")];
    }
    const out: Array<RefundConfirmationOutcome | "error"> = [];
    for (const row of data as Row[]) {
      if (typeof row.id !== "string") continue;
      out.push(await notifyClientOfRefundSafely({ studioId, refundId: row.id }, d));
    }
    return out;
  } catch {
    return [await alertIfNotSent(studioId, ids[0], "error")];
  }
}
