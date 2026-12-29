import "server-only";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";
import { waitlistDeclineAnswersEnabled } from "@/lib/waitlist/decline-answers-gate";
import { declineOwnerEmailActivation } from "@/lib/waitlist/decline-owner-email-gate";

export const RETENTION_MISSED_AFTER_SECONDS = 93_600;
export const RETENTION_OVERDUE_AFTER_SECONDS = 86_400;
export const RETENTION_ALERT_DEDUPE_HOURS = 23;

export const RETENTION_EVENTS = {
  missed: "waitlist_answers_erase_missed",
  failed: "waitlist_answers_erase_failed",
  overdue: "waitlist_answers_erase_overdue",
  stuckEmail: "waitlist_owner_email_stuck",
  unavailable: "waitlist_retention_unavailable",
} as const;
export type RetentionAlertKind = keyof typeof RETENTION_EVENTS;
export const RETENTION_STUCK_EMAIL_AFTER_HOURS = 24;

export type RetentionHealth = {
  lastSuccessAt: string | null;
  lastRunAt: string | null;
  lastOutcome: string | null;
  lastErasedCount: number;
  lastFailedCount: number;
  overdueUnerasedCount: number;
  oldestOverdueAgeHours: number | null;
};

export type RetentionFinding = { kind: RetentionAlertKind; severity: "critical" | "warning"; message: string; details: Record<string, unknown> };
export type RetentionEvaluation = { findings: RetentionFinding[] };

const ms = (iso: string | null): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};
const round1 = (n: number) => Math.round(n * 10) / 10;

export function parseRetentionHealth(data: unknown): RetentionHealth | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (typeof row !== "object" || row === null) return null;
  const r = row as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const num = (v: unknown) => {
    const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
    return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
  };
  const counts = [num(r.last_erased_count), num(r.last_failed_count), num(r.overdue_unerased_count)];
  if (counts.some((c) => c === null)) return null;
  return {
    lastSuccessAt: str(r.last_success_at),
    lastRunAt: str(r.last_run_at),
    lastOutcome: str(r.last_outcome),
    lastErasedCount: counts[0] as number,
    lastFailedCount: counts[1] as number,
    overdueUnerasedCount: counts[2] as number,
    oldestOverdueAgeHours: num(r.oldest_overdue_age_hours),
  };
}

export function evaluateRetentionHealth(
  h: RetentionHealth,
  nowMs: number,
  ctx: { stuckOwnerEmails: number | null },
): RetentionEvaluation {
  const findings: RetentionFinding[] = [];
  const success = ms(h.lastSuccessAt);
  const ageSeconds = success === null ? null : Math.max(0, Math.round((nowMs - success) / 1000));
  const ageHours = ageSeconds === null ? null : round1(ageSeconds / 3600);

  if (success === null || (ageSeconds !== null && ageSeconds > RETENTION_MISSED_AFTER_SECONDS)) {
    findings.push({
      kind: "missed",
      severity: "critical",
      message:
        ageHours === null
          ? "The scheduled erase of overdue waitlist answers has no successful run on record."
          : `The scheduled erase of overdue waitlist answers has not succeeded for ${ageHours} hours.`,
      details: { hours_since_success: ageHours, threshold_hours: round1(RETENTION_MISSED_AFTER_SECONDS / 3600) },
    });
  }
  if (h.lastOutcome === "failed" || h.lastOutcome === "partial_failure") {
    findings.push({
      kind: "failed",
      severity: "critical",
      message:
        h.lastOutcome === "partial_failure"
          ? `The latest run of the scheduled erase of overdue waitlist answers finished with failures (${h.lastFailedCount} answers not erased; any other failure was a clean-up step).`
          : "The latest run of the scheduled erase of overdue waitlist answers failed.",
      details: { last_outcome: h.lastOutcome, failed_answers: h.lastFailedCount, erased_answers: h.lastErasedCount, hours_since_success: ageHours },
    });
  }
  const oldest = h.oldestOverdueAgeHours;
  if (h.overdueUnerasedCount > 0 && oldest !== null && oldest > RETENTION_OVERDUE_AFTER_SECONDS / 3600) {
    findings.push({
      kind: "overdue",
      severity: "critical",
      message: `${h.overdueUnerasedCount} waitlist answers are past their erase deadline and not yet erased; the oldest is ${round1(oldest)} hours overdue.`,
      details: { overdue_unerased_answers: h.overdueUnerasedCount, oldest_overdue_hours: round1(oldest) },
    });
  }
  if (ctx.stuckOwnerEmails !== null && ctx.stuckOwnerEmails > 0) {
    findings.push({
      kind: "stuckEmail",
      severity: "warning",
      message: `${ctx.stuckOwnerEmails} waitlist owner emails have been held or sending for more than ${RETENTION_STUCK_EMAIL_AFTER_HOURS} hours.`,
      details: { stuck_owner_emails: ctx.stuckOwnerEmails },
    });
  }
  return { findings };
}

export type RetentionCheckResult =
  | { status: "unavailable" }
  | { status: "checked"; findings: RetentionAlertKind[]; alerted: RetentionAlertKind[]; deduped: RetentionAlertKind[] };

async function alreadyAlerted(event: string, since: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().from("ops_alerts").select("id").eq("event", event).is("resolved_at", null).gte("created_at", since).limit(1);
    return !error && Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

export async function raiseRetentionAlert(
  kind: RetentionAlertKind,
  message: string,
  details: Record<string, unknown>,
  route: string,
  nowMs: number = Date.now(),
  severity: "critical" | "warning" = "critical",
): Promise<"alerted" | "deduped"> {
  const event = RETENTION_EVENTS[kind];
  const since = new Date(nowMs - RETENTION_ALERT_DEDUPE_HOURS * 3_600_000).toISOString();
  if (await alreadyAlerted(event, since)) return "deduped";
  const result = await recordOpsAlertDurably(
    { severity, event, message, route, safeDetails: details },
    { dedupeKey: { after: "resolution", expiredBefore: since } },
  );
  return result === "duplicate" ? "deduped" : "alerted";
}

async function countStuckOwnerEmails(since: Date, nowMs: number): Promise<number | null> {
  try {
    const older = new Date(nowMs - RETENTION_STUCK_EMAIL_AFTER_HOURS * 3_600_000).toISOString();
    const { count, error } = await createAdminClient()
      .from("waitlist_decline_owner_emails")
      .select("id", { count: "exact", head: true })
      .in("status", ["held", "sending"])
      .lt("created_at", older)
      .gte("created_at", since.toISOString());
    if (error) {
      console.warn(JSON.stringify({ event: "waitlist_stuck_owner_email_count_unreadable", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
      return null;
    }
    return typeof count === "number" ? count : null;
  } catch {
    return null;
  }
}

export async function alertRetentionUnavailable(reason: "not_installed" | "unavailable", route: string, nowMs: number = Date.now()): Promise<"alerted" | "deduped" | "quiet"> {
  let active = false;
  try {
    active = waitlistDeclineAnswersEnabled() || declineOwnerEmailActivation().enabled;
  } catch {
    active = false;
  }
  if (!active) {
    console.warn(JSON.stringify({ event: "waitlist_retention_not_active_yet", reason, route, timestamp: new Date().toISOString() }));
    return "quiet";
  }
  return raiseRetentionAlert(
    "unavailable",
    "The scheduled erase of waitlist answers cannot run: its database functions are missing or unreadable while answers are being collected or owner email is active.",
    { reason },
    route,
    nowMs,
  );
}

export async function checkRetentionHealthAndAlert(route: string, nowMs: number = Date.now()): Promise<RetentionCheckResult> {
  let health: RetentionHealth | null = null;
  try {
    const { data, error } = await createAdminClient().rpc("waitlist_retention_health");
    if (error) {
      console.warn(JSON.stringify({ event: "waitlist_retention_health_unreadable", code: dbErrorCode(error), route, timestamp: new Date().toISOString() }));
      await alertRetentionUnavailable("unavailable", route, nowMs);
      return { status: "unavailable" };
    }
    health = parseRetentionHealth(data);
  } catch {
    await alertRetentionUnavailable("unavailable", route, nowMs);
    return { status: "unavailable" };
  }
  if (!health) {
    await alertRetentionUnavailable("unavailable", route, nowMs);
    return { status: "unavailable" };
  }
  const activation = declineOwnerEmailActivation();
  const { findings } = evaluateRetentionHealth(health, nowMs, {
    stuckOwnerEmails: activation.enabled ? await countStuckOwnerEmails(activation.since, nowMs) : null,
  });
  const alerted: RetentionAlertKind[] = [];
  const deduped: RetentionAlertKind[] = [];
  for (const f of findings) {
    ((await raiseRetentionAlert(f.kind, f.message, f.details, route, nowMs, f.severity)) === "alerted" ? alerted : deduped).push(f.kind);
  }
  return { status: "checked", findings: findings.map((f) => f.kind), alerted, deduped };
}
