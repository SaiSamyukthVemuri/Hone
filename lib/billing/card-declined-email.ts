import "server-only";

import { emailBookingReference, emailPaymentReference } from "@/lib/email/booking-reference";
import { clientCommunicationName } from "@/lib/clients/identity";
import { buildCardDeclinedEmail } from "@/lib/email/templates/card-declined";
import { chargeReasonLabel } from "@/lib/email/templates/payment-receipt";
import { clientEmailIdempotencyKey } from "@/lib/email/client-email-key";
import { studioClientContactEmail, studioEmailIdentity, type StudioEmailIdentity } from "@/lib/email/studio-identity";
import { clientSelfServicePolicyFromStudio } from "@/lib/booking/client-self-service-policy";
import { formatMoney, parsePaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { resolveStudioSetting } from "@/lib/studio/settings";
import { isMissingColumnError } from "@/lib/db/missing-column";
import { isTemporaryDbError } from "@/lib/db/temporary-error";
import { alertClientEmailNotSent, clientEmailGaveUp } from "@/lib/email/client-email-not-sent";

export const CARD_DECLINED_TEMPLATE_KEY = "card_declined";
export const CARD_DECLINED_SUPPRESS_SECONDS = 7 * 24 * 60 * 60;
const FEE_REASONS = new Set(["late_cancellation_fee", "no_show_fee"]);

export type CardDeclineSignal = {
  attemptId: string;
  studioId: string;
  paymentIntent: {
    status?: string | null;
    last_payment_error?: {
      type?: string | null;
      payment_method?: { id?: string | null; card?: { brand?: string | null; last4?: string | null } | null } | null;
    } | null;
  };
};

export type CardDeclineOutcome =
  | "sent"
  | "send_failed"
  | "send_retry"
  | "not_a_card_decline"
  | "not_a_fee_charge"
  | "not_recorded_failed"
  | "studio_switch_off"
  | "client_archived"
  | "no_recipient"
  | "unknown_currency"
  | "duplicate"
  | "suppressed"
  | "claim_failed"
  | "read_failed";

type Read = { data: Record<string, unknown> | null; error: unknown };
type Query = { select: (c: string) => Query; eq: (c: string, v: unknown) => Query; maybeSingle: () => PromiseLike<Read> };
type AdminLike = {
  from: (table: string) => Query;
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type CardDeclineDeps = {
  admin: AdminLike;
  appOrigin: string;
  send: (opts: { to: string; subject: string; html: string; text: string; studioIdentity?: StudioEmailIdentity; idempotencyKey: string }) => Promise<{ ok: boolean; retryable?: boolean }>;
};

class ReadFailed extends Error {
  constructor(table: string, readonly temporary: boolean) {
    super(table);
  }
}

async function readOne(admin: AdminLike, table: string, columns: string, filters: Array<[string, unknown]>) {
  let q = admin.from(table).select(columns);
  for (const [c, v] of filters) q = q.eq(c, v);
  const { data, error } = await q.maybeSingle();
  if (error || !data) throw new ReadFailed(table, isTemporaryDbError(error));
  return data;
}

function isCardDecline(pi: CardDeclineSignal["paymentIntent"]): boolean {
  return pi.status === "requires_payment_method" && pi.last_payment_error?.type === "card_error";
}

function cardLabel(pi: CardDeclineSignal["paymentIntent"]): string | null {
  const card = pi.last_payment_error?.payment_method?.card;
  const last4 = typeof card?.last4 === "string" && /^\d{4}$/.test(card.last4) ? card.last4 : null;
  if (!last4) return null;
  const brand = typeof card?.brand === "string" && /^[a-z_]{2,20}$/.test(card.brand)
    ? card.brand.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
    : "Card";
  return `${brand} ending in ${last4}`;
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

const STUDIO_COLUMNS = "id, name, slug, timezone, owner_email, postcare_contact_email, send_card_declined_email";
const STUDIO_SWITCH_COLUMNS = ["client_portal_enabled", "client_cancellation_enabled", "client_reschedule_enabled", "studio_managed_appointments"];

// Constraint: a self-service switch column may not exist yet; a missing switch keeps its default.
async function readStudio(admin: AdminLike, studioId: string): Promise<Record<string, unknown>> {
  const full = await admin.from("studios").select(`${STUDIO_COLUMNS}, ${STUDIO_SWITCH_COLUMNS.join(", ")}`).eq("id", studioId).maybeSingle();
  if (!full.error && full.data) return full.data;
  if (full.error && STUDIO_SWITCH_COLUMNS.some((c) => isMissingColumnError(full.error as { code?: string; message?: string }, c))) {
    return readOne(admin, "studios", STUDIO_COLUMNS, [["id", studioId]]);
  }
  throw new ReadFailed("studios", isTemporaryDbError(full.error));
}

export async function notifyClientOfCardDecline(
  signal: CardDeclineSignal,
  deps: CardDeclineDeps,
): Promise<CardDeclineOutcome> {
  if (!isCardDecline(signal.paymentIntent)) return "not_a_card_decline";
  const { admin } = deps;
  const studioId = signal.studioId;

  let attempt: Record<string, unknown>;
  let studio: Record<string, unknown>;
  let client: Record<string, unknown>;
  try {
    attempt = await readOne(admin, "payment_charge_attempts",
      "id, studio_id, client_id, appointment_id, charge_reason, status, amount_cents, currency",
      [["id", signal.attemptId], ["studio_id", studioId]]);
    if (!FEE_REASONS.has(String(attempt.charge_reason))) return "not_a_fee_charge";
    if (attempt.status !== "failed") return "not_recorded_failed";
    studio = await readStudio(admin, studioId);
    if (!resolveStudioSetting(studio as never, "send_card_declined_email")) return "studio_switch_off";
    client = await readOne(admin, "clients", "id, name, preferred_name, email, archived_at",
      [["id", String(attempt.client_id)], ["studio_id", studioId]]);
  } catch (e) {
    if (e instanceof ReadFailed) return e.temporary ? "send_retry" : "read_failed";
    throw e;
  }
  if (client.archived_at) return "client_archived";
  const to = typeof client.email === "string" ? client.email.trim() : "";
  if (!to) return "no_recipient";
  const currency = parsePaymentCurrency(attempt.currency);
  if (!currency || typeof attempt.amount_cents !== "number") return "unknown_currency";

  let appointmentDate: string | null = null;
  if (typeof attempt.appointment_id === "string") {
    try {
      const appt = await readOne(admin, "appointments", "id, starts_at",
        [["id", attempt.appointment_id], ["studio_id", studioId]]);
      appointmentDate = dateLabel(appt.starts_at, studio.timezone);
    } catch {
      appointmentDate = null;
    }
  }

  const pmId = signal.paymentIntent.last_payment_error?.payment_method?.id;
  const dedupeKey = `card_declined:${signal.attemptId}`;
  const claim = await admin.rpc("claim_client_email_send", {
    p_studio_id: studioId,
    p_template_key: CARD_DECLINED_TEMPLATE_KEY,
    p_dedupe_key: dedupeKey,
    p_suppress_key: typeof pmId === "string" && pmId ? `card:${pmId}` : `client:${String(attempt.client_id)}`,
    p_suppress_seconds: CARD_DECLINED_SUPPRESS_SECONDS,
  });
  if (claim.error) return isTemporaryDbError(claim.error) ? "send_retry" : "claim_failed";
  // Constraint: another sender holds the claim and may still fail, so this caller is asked to come back.
  if (claim.data === "in_flight") return "send_retry";
  if (claim.data === "duplicate" && (await clientEmailGaveUp(admin, studioId, CARD_DECLINED_TEMPLATE_KEY, dedupeKey))) return "send_failed";
  if (claim.data === "duplicate" || claim.data === "suppressed") return claim.data;
  if (claim.data !== "claimed") return "claim_failed";

  const slug = typeof studio.slug === "string" ? studio.slug.trim() : "";
  const portal = clientSelfServicePolicyFromStudio(studio).portal && slug
    ? `${deps.appOrigin}/portal/login?studio=${encodeURIComponent(slug)}`
    : null;
  const clientName = clientCommunicationName(client as { name?: string | null; preferred_name?: string | null });

  const email = buildCardDeclinedEmail({
    studioName: typeof studio.name === "string" ? studio.name : "",
    clientName,
    chargeLabel: chargeReasonLabel(String(attempt.charge_reason)),
    appointmentDateLabel: appointmentDate,
    amountLabel: formatMoney(attempt.amount_cents, currency),
    cardLabel: cardLabel(signal.paymentIntent),
    updateCardUrl: portal,
    studioContactEmail: studioClientContactEmail(studio as never),
    reference: typeof attempt.appointment_id === "string"
      ? emailBookingReference(attempt.appointment_id)
      : emailPaymentReference(signal.attemptId),
  });

  // Constraint: a timed-out send may have arrived; one provider key keeps its retry from sending twice.
  const idempotencyKey = clientEmailIdempotencyKey(studioId, CARD_DECLINED_TEMPLATE_KEY, dedupeKey);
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
    p_template_key: CARD_DECLINED_TEMPLATE_KEY,
    p_dedupe_key: dedupeKey,
    p_sent: sent,
  });
  // Constraint: an unrecorded result is not final; the redelivery reuses the provider key and records it.
  if (recorded.error || recorded.data !== true) return "send_retry";
  if (sent) return "sent";
  return retryable ? "send_retry" : "send_failed";
}

// Constraint: these outcomes are reached only with the studio's switch on, so an email that is off never alerts.
const NOT_SENT: ReadonlySet<CardDeclineOutcome> = new Set(["send_failed", "claim_failed", "unknown_currency"]);

export async function notifyClientOfCardDeclineSafely(signal: CardDeclineSignal, deps?: CardDeclineDeps): Promise<CardDeclineOutcome | "error"> {
  try {
    const outcome = await notifyClientOfCardDecline(signal, deps ?? (await defaultDeps()));
    if (NOT_SENT.has(outcome)) {
      await alertClientEmailNotSent({ studioId: signal.studioId, templateKey: CARD_DECLINED_TEMPLATE_KEY, paymentReference: signal.attemptId, outcome });
    }
    return outcome;
  } catch {
    return "error";
  }
}

async function defaultDeps(): Promise<CardDeclineDeps> {
  const [{ createAdminClient }, { sendEmailSafely }, { getRequiredAppOrigin }] = await Promise.all([
    import("@/lib/supabase/admin-server"),
    import("@/lib/email/send-appointment"),
    import("@/lib/app-origin"),
  ]);
  return { admin: createAdminClient() as unknown as AdminLike, appOrigin: getRequiredAppOrigin(), send: sendEmailSafely };
}
