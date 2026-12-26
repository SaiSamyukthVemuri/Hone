import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { claimOpsAlertOnce } from "@/lib/ops/alerts";
import { readOwnNumberPlan } from "./own-number-plan";
import { STUDIO_NOT_ALLOWLISTED, sharedSenderPermission } from "./studio-allowlist";
import { readSharedTexting } from "./shared-texting";
import { readStudioSmsPauseState } from "./studio-pause";

export const ALLOWLIST_ALARM_EVENT = "sms_active_studio_not_allowlisted";
export const ALLOWLIST_ALARM_MESSAGE =
  "A studio that sent texts in the last 30 days is refused only because it is missing from HONE_SMS_STUDIO_ALLOWLIST, so its texts are not sending. " +
  "Add the studio named in this alert's details back to the allowlist, or confirm it should stop texting.";
export const RECENT_TEXTS_UNREADABLE = "recent_texts_unreadable";
export const ALLOWLIST_ALARM_UNREADABLE_MESSAGE =
  "Hone could not check whether a studio that is missing from HONE_SMS_STUDIO_ALLOWLIST sent texts in the last 30 days, because the read failed. " +
  "Its texts are not sending. Repair the read (the error code is in this alert's details), and add the studio back to the allowlist if it should text.";

const RECENT_SEND_DAYS = 30;
// Constraint: read here, not from sms_outbound_messages: 0206 lets no application role read that table.
const SENT_COLUMNS = ["sms_confirmation_sent_at", "sms_reminder_24h_sent_at", "sms_reminder_2h_sent_at"] as const;

export type AllowlistAlarmOutcome =
  | "alerted"
  | "already_alerted_today"
  | "allowlisted"
  | "ruled_by_0663"
  | "not_production"
  | "texting_disabled"
  | "studio_paused"
  | "own_number_without_plan"
  | "no_recent_sends"
  | "unrecorded";

// Constraint: one alert per studio per UTC day, claimed on ops_alerts so cold starts cannot repeat it.
export async function alarmActiveStudioNotAllowlisted(
  input: { studioId: string; textingEnabled: boolean },
  env: Record<string, string | undefined> = process.env,
  now: Date = new Date(),
): Promise<AllowlistAlarmOutcome> {
  if (sharedSenderPermission(input.studioId, env) === "allowed") return "allowlisted";
  // Security: previews share the production database; only production may raise this.
  if (env.VERCEL_ENV !== "production") return "not_production";
  if (!input.textingEnabled) return "texting_disabled";
  let reason: Record<string, string> = { reason: STUDIO_NOT_ALLOWLISTED };
  try {
    const admin = createAdminClient();
    if ((await readStudioSmsPauseState(admin, input.studioId)) === "paused") return "studio_paused";
    // Constraint: such a studio was never on the list; its texts end with its plan, which is no mistake.
    if ((await readSharedTexting(admin, input.studioId)).byItself) return "ruled_by_0663";
    if ((await readOwnNumberPlan(admin, input.studioId)) === "no_plan") return "own_number_without_plan";
    const since = new Date(now.getTime() - RECENT_SEND_DAYS * 86_400_000).toISOString();
    const sent = await admin
      .from("appointments")
      .select("id")
      .eq("studio_id", input.studioId)
      .or(SENT_COLUMNS.map((c) => `${c}.gte."${since}"`).join(","))
      .limit(1);
    // Constraint: a refused read is never "nothing to report"; the alarm goes out and says the check failed.
    if (sent.error || !Array.isArray(sent.data)) reason = { reason: RECENT_TEXTS_UNREADABLE, code: dbErrorCode(sent.error) };
    else if (sent.data.length === 0) return "no_recent_sends";
    const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
    const prior = await admin
      .from("ops_alerts")
      .select("id")
      .eq("event", ALLOWLIST_ALARM_EVENT)
      .eq("safe_details->>studio_id", input.studioId)
      .gte("created_at", dayStart)
      .limit(1);
    if (prior.data && prior.data.length > 0) return "already_alerted_today";
  } catch {
    reason = { reason: RECENT_TEXTS_UNREADABLE };
  }
  // Constraint: 0513's unique index makes the insert the claim; a concurrent loser gets 23505 and sends nothing.
  const claim = await claimOpsAlertOnce({
    severity: "critical",
    event: ALLOWLIST_ALARM_EVENT,
    message: reason.reason === STUDIO_NOT_ALLOWLISTED ? ALLOWLIST_ALARM_MESSAGE : ALLOWLIST_ALARM_UNREADABLE_MESSAGE,
    studioId: null,
    route: "lib/sms/allowlist-alarm",
    safeDetails: { studio_id: input.studioId, ...reason },
  });
  return claim === "claimed" ? "alerted" : claim === "already_claimed" ? "already_alerted_today" : "unrecorded";
}
