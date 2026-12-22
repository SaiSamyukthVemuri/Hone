import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type { RunOutcome } from "./assess";
import { PHOTO_COUNT_LIMIT, type DailyJobKey } from "./jobs";

export type JobResult = { status: number; body: unknown };
export type Measured = { outcome: RunOutcome; left: number | null };

type Body = Record<string, unknown>;

const asBody = (v: unknown): Body => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Body) : {});
const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
const sum = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);

function plainOutcome(status: number, body: Body): RunOutcome {
  if (status >= 500) return "failed";
  if (body.skipped === true) return "off";
  return body.ok === false ? "failed" : "ok";
}

async function photosWaiting(): Promise<number | null> {
  const { data, error } = await createAdminClient().rpc("pending_client_id_photo_object_deletions", { p_limit: PHOTO_COUNT_LIMIT });
  return error || !Array.isArray(data) ? null : data.length;
}

async function leadEmailsWaiting(): Promise<number | null> {
  const { count: waiting, error } = await createAdminClient()
    .from("platform_lead_alerts")
    .select("id", { count: "exact", head: true })
    .in("status", ["pending", "sending"]);
  return error ? null : count(waiting);
}

function leadEmailsFailed(body: Body): boolean {
  const some = (v: unknown) => (count(v) ?? 0) > 0;
  return some(body.failed) || some(body.blockedAlerts) || (some(body.retryScheduled) && !some(body.accepted));
}

async function calendarSync(result: { status: number; body: Body }): Promise<Measured> {
  const { status, body } = result;
  const ranOutOfTime = body.outcome === "degraded" && body.timed_out === true && body.record_rejected === 0;
  const outcome = ranOutOfTime ? "ok" : plainOutcome(status, body);
  const admin = createAdminClient();
  const control = await admin.from("calendar_sync_control").select("worker_enabled").eq("id", true).maybeSingle();
  if (!control.error && control.data?.worker_enabled !== true) return { outcome: outcome === "ok" ? "off" : outcome, left: null };
  const { data, error } = await admin.from("calendar_sync_queue_health").select("eligible_pending");
  if (error || !Array.isArray(data)) return { outcome, left: null };
  return { outcome, left: data.reduce<number | null>((total, row) => sum(total, count(Number(row.eligible_pending))), 0) };
}

function calendarReconcile({ status, body }: { status: number; body: Body }): Measured | null {
  if (body.outcome === "skipped_held") return null;
  const left = sum(count(body.studios_deferred), count(body.studios_truncated));
  const broke =
    body.coordinator_skipped || body.coordinator_lost || body.cursor_read_failed || body.cursor_persist_failed ||
    body.intent_verify_failed !== 0 || body.studios_continuation_failed !== 0 ||
    !["completed", "deferred"].includes(String(asBody(body.dead_row).outcome));
  const onlyRanOutOfTime = body.outcome === "degraded" && !broke && (left ?? 0) > 0;
  return { outcome: onlyRanOutOfTime ? "ok" : plainOutcome(status, body), left };
}

function waitlistAnswers({ status, body }: { status: number; body: Body }): Measured {
  const retention = asBody(body.retention);
  const unsent = count(body.failed);
  const noneSent = (unsent ?? 0) > 0 && body.sent === 0;
  const failed = retention.ok === false || retention.partialFailure === true || noneSent;
  const answers = retention.skipped === "not_installed" ? 0 : count(retention.remaining);
  return { outcome: failed ? "failed" : plainOutcome(status, body), left: sum(answers, sum(count(body.remaining), unsent)) };
}

export function outcomeOf(result: JobResult | null): RunOutcome {
  return result ? plainOutcome(result.status, asBody(result.body)) : "failed";
}

export async function measureRun(key: DailyJobKey, result: JobResult | null): Promise<Measured | null> {
  const outcome = outcomeOf(result);
  if (!result) return { outcome, left: null };
  const run = { status: result.status, body: asBody(result.body) };
  try {
    switch (key) {
      case "calendar-reconcile":
        return calendarReconcile(run);
      case "calendar-sync":
        return await calendarSync(run);
      case "waitlist-decline-owner-email":
        return waitlistAnswers(run);
      case "drain-profile-photo-deletions":
        return { outcome, left: outcome === "off" ? null : await photosWaiting() };
      case "lead-alerts":
        return { outcome: leadEmailsFailed(run.body) ? "failed" : outcome, left: await leadEmailsWaiting() };
      case "materialize-recurring-breaks":
      case "stuck-fee-sweep":
      case "sweep-note-drafts":
        return { outcome, left: null };
    }
  } catch {
    return { outcome, left: null };
  }
}
