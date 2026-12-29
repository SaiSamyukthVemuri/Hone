import "server-only";
import { createHash } from "node:crypto";
import { stableUuidV8 } from "@/lib/db/stable-uuid";
import { safeLog } from "@/lib/logging/safe-log";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { routeOperatorOnly } from "@/lib/ops/operator-only";
import { notifyCriticalOpsAlert } from "@/lib/ops/alert-email";
import {
  redactOpsAlertMessage,
  redactOpsAlertDetails,
} from "@/lib/ops/redact";
import { dbErrorCode } from "@/lib/logging/error-class";

export type AlertSeverity = "info" | "warning" | "critical";

export type OpsAlertInput = {
  severity: AlertSeverity;
  event: string;
  message: string;
  studioId?: string | null;
  appointmentId?: string | null;
  clientId?: string | null;
  stripeEventId?: string | null;
  stripePaymentIntentId?: string | null;
  manualFeeAttemptId?: string | null;
  route?: string | null;
  safeDetails?: Record<string, unknown>;
  dedupeKey?: string;
};

const MAX_MESSAGE_LEN = 2000;

export const redactSafeDetails = redactOpsAlertDetails;

function truncate(str: string, max: number): string {
  if (str.length <= max) return str;
  return str.slice(0, max - 14) + "...[truncated]";
}

function dedupedAlertId(event: string, key: string): string {
  const h = createHash("sha256").update(`hone-ops-alert:${event}:${key}`, "utf8").digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function structuredConsoleLog(payload: Record<string, unknown>): void {
  try {
    safeLog.error(JSON.stringify(payload));
  } catch {
    try {
      safeLog.error("ops_alert_serialize_failed");
    } catch {
    }
  }
}

export async function recordOpsAlert(
  input: OpsAlertInput,
  opts: { signal?: AbortSignal | null } = {},
): Promise<void> {
  await recordOpsAlertDurably(input, opts);
}

type AlertOptions = { signal?: AbortSignal | null };
type AlertKey = string | { after: "resolution"; expiredBefore?: string };

async function alertId(
  admin: ReturnType<typeof createAdminClient>,
  input: OpsAlertInput,
  key: AlertKey,
): Promise<string | undefined> {
  if (typeof key === "string") return stableUuidV8("ops-alert", input.event, key);
  // Constraint: a competing insert is still open and must not start a new incident.
  const closed = key.expiredBefore
    ? `resolved_at.not.is.null,created_at.lt.${key.expiredBefore}`
    : "resolved_at.not.is.null";
  const { data, error } = await admin.from("ops_alerts").select("id")
    .eq("event", input.event).or(closed)
    .order("created_at", { ascending: false }).order("id", { ascending: false })
    .limit(1).maybeSingle();
  if (error) return undefined;
  return stableUuidV8("ops-alert", input.event, `${input.severity}:after:${data?.id ?? "initial"}`);
}

export function recordOpsAlertDurably(input: OpsAlertInput, opts: AlertOptions & { dedupeKey: AlertKey }): Promise<boolean | "duplicate">;
export function recordOpsAlertDurably(input: OpsAlertInput, opts?: AlertOptions): Promise<boolean>;
export async function recordOpsAlertDurably(
  input: OpsAlertInput,
  opts: AlertOptions & { dedupeKey?: AlertKey } = {},
): Promise<boolean | "duplicate"> {
  if (input.dedupeKey && opts.dedupeKey) return false;
  const result = await persistAndNotify(input, { ...opts, signal: opts.signal ?? null, once: false });
  if (opts.dedupeKey && result === "duplicate") return "duplicate";
  return result === "persisted";
}

export type OpsAlertClaim = "claimed" | "already_claimed" | "unrecorded";

// Constraint: for an event with a unique claim index, only the insert that wins it sends the critical email.
export async function claimOpsAlertOnce(input: OpsAlertInput): Promise<OpsAlertClaim> {
  const outcome = await persistAndNotify(input, { signal: null, once: true });
  return outcome === "persisted" ? "claimed" : outcome === "duplicate" ? "already_claimed" : "unrecorded";
}

async function persistAndNotify(
  input: OpsAlertInput,
  opts: { signal: AbortSignal | null; once: boolean; dedupeKey?: AlertKey },
): Promise<"persisted" | "duplicate" | "failed"> {
  const signal = opts.signal;
  let persisted = false;
  let duplicate = false;
  const redacted = redactSafeDetails(input.safeDetails);
  const message = truncate(
    redactOpsAlertMessage(input.message),
    MAX_MESSAGE_LEN,
  );

  structuredConsoleLog({
    event: input.event,
    ops_alert: true,
    severity: input.severity,
    message,
    studio_id: input.studioId ?? null,
    appointment_id: input.appointmentId ?? null,
    client_id: input.clientId ?? null,
    stripe_event_id: input.stripeEventId ?? null,
    stripe_payment_intent_id: input.stripePaymentIntentId ?? null,
    manual_fee_attempt_id: input.manualFeeAttemptId ?? null,
    route: input.route ?? null,
    safe_details: redacted,
    timestamp: new Date().toISOString(),
  });

  try {
    const admin = createAdminClient();
    const routed = routeOperatorOnly({ ...input, safeDetails: redacted });
    const id = opts.dedupeKey ? await alertId(admin, input, opts.dedupeKey) : undefined;
    const insert = admin.from("ops_alerts").insert({
      ...(input.dedupeKey ? { id: dedupedAlertId(input.event, input.dedupeKey) } : {}),
      ...(id ? { id } : {}),
      severity: input.severity,
      event: input.event,
      message,
      studio_id: routed.studioId,
      appointment_id: input.appointmentId ?? null,
      client_id: routed.clientId,
      stripe_event_id: input.stripeEventId ?? null,
      stripe_payment_intent_id: input.stripePaymentIntentId ?? null,
      manual_fee_attempt_id: input.manualFeeAttemptId ?? null,
      route: input.route ?? null,
      safe_details: routed.safeDetails,
    });
    const { error } = await (signal ? insert.abortSignal(signal) : insert);
    if (input.dedupeKey && error?.code === "23505") return opts.once ? "duplicate" : "persisted";
    if (id && error?.code === "23505") return "duplicate";
    persisted = !error;
    duplicate = error?.code === "23505";
    if (error) {
      structuredConsoleLog({
        event: "ops_alert_insert_failed",
        origin_event: input.event,
        code: typeof error.code === "string" && /^(?:[A-Z0-9]{5}|PGRST[0-9]{3})$/.test(error.code) ? dbErrorCode(error) : "unknown",
        timestamp: new Date().toISOString(),
      });
    }
  } catch {
    structuredConsoleLog({
      event: "ops_alert_insert_threw",
      origin_event: input.event,
      timestamp: new Date().toISOString(),
    });
  }

  if (opts.once && !persisted) return duplicate ? "duplicate" : "failed";
  if (input.severity === "critical") {
    try {
      await notifyCriticalOpsAlert({
        event: input.event,
        message,
        createdAtIso: new Date().toISOString(),
        studioId: input.studioId ?? null,
        appointmentId: input.appointmentId ?? null,
        clientId: input.clientId ?? null,
        stripeEventId: input.stripeEventId ?? null,
        stripePaymentIntentId: input.stripePaymentIntentId ?? null,
        route: input.route ?? null,
      });
    } catch {
      structuredConsoleLog({
        event: "ops_alert_email_dispatch_threw",
        origin_event: input.event,
        timestamp: new Date().toISOString(),
      });
    }
  }
  return persisted ? "persisted" : duplicate ? "duplicate" : "failed";
}
