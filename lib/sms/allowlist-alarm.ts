import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { claimOpsAlertOnce } from "@/lib/ops/alerts";
import { STUDIO_NOT_ALLOWLISTED, sharedSenderPermission } from "./studio-allowlist";
import { readStudioSmsPauseState } from "./studio-pause";

export const ALLOWLIST_ALARM_EVENT = "sms_active_studio_not_allowlisted";
export const ALLOWLIST_ALARM_MESSAGE =
  "A studio that sent texts in the last 30 days is refused only because it is missing from HONE_SMS_STUDIO_ALLOWLIST, so its texts are not sending. " +
  "Add the studio named in this alert's details back to the allowlist, or confirm it should stop texting.";

const RECENT_SEND_DAYS = 30;
// Constraint: "reached" is the provider-holds-it set that sms_outbound_messages_sid_when_reached_ck names.
const REACHED_STATUSES = ["accepted", "queued", "sending", "sent", "delivered", "undelivered", "failed"] as const;

export type AllowlistAlarmOutcome =
  | "alerted"
  | "already_alerted_today"
  | "allowlisted"
  | "not_production"
  | "texting_disabled"
  | "studio_paused"
  | "no_recent_sends"
  | "unreadable";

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
  try {
    const admin = createAdminClient();
    // Constraint: an operator pause also hides the studio's own number; that stop is intended, so it raises no outage alert.
    if ((await readStudioSmsPauseState(admin, input.studioId)) === "paused") return "studio_paused";
    const since = new Date(now.getTime() - RECENT_SEND_DAYS * 86_400_000).toISOString();
    const sent = await admin
      .from("sms_outbound_messages")
      .select("id")
      .eq("studio_id", input.studioId)
      .in("status", [...REACHED_STATUSES])
      .gte("created_at", since)
      .limit(1);
    if (sent.error || !Array.isArray(sent.data)) return "unreadable";
    if (sent.data.length === 0) return "no_recent_sends";
    const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
    const prior = await admin
      .from("ops_alerts")
      .select("id")
      .eq("event", ALLOWLIST_ALARM_EVENT)
      .eq("safe_details->>studio_id", input.studioId)
      .gte("created_at", dayStart)
      .limit(1);
    if (prior.error || !Array.isArray(prior.data)) return "unreadable";
    if (prior.data.length > 0) return "already_alerted_today";
    // Constraint: 0513's unique index makes the insert the claim; a concurrent loser gets 23505 and sends nothing.
    const claim = await claimOpsAlertOnce({
      severity: "critical",
      event: ALLOWLIST_ALARM_EVENT,
      message: ALLOWLIST_ALARM_MESSAGE,
      studioId: null,
      route: "lib/sms/allowlist-alarm",
      safeDetails: { studio_id: input.studioId, reason: STUDIO_NOT_ALLOWLISTED },
    });
    return claim === "claimed" ? "alerted" : claim === "already_claimed" ? "already_alerted_today" : "unreadable";
  } catch {
    return "unreadable";
  }
}
