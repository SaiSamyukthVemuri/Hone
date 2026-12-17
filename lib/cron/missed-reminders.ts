import type { SupabaseClient } from "@supabase/supabase-js";
import type { OpsAlertInput } from "@/lib/ops/alerts";
import { REMINDER_WINDOW_MINUTES, type ReminderKind } from "@/lib/cron/reminder-schedule";

const MIN = 60_000;
const CRITICAL_AT = 10;

export function missedReminderSlice(kind: ReminderKind, nowMs: number, intervalMinutes: number) {
  const closesAt = nowMs + REMINDER_WINDOW_MINUTES[kind].start * MIN;
  return {
    fromIso: new Date(closesAt - intervalMinutes * MIN).toISOString(),
    untilIso: new Date(closesAt).toISOString(),
    createdBeforeIso: new Date(nowMs - 2 * intervalMinutes * MIN).toISOString(),
  };
}

export async function countMissedEmailReminders(
  admin: SupabaseClient,
  nowMs: number,
  intervalMinutes: number,
  signal: AbortSignal = AbortSignal.timeout(5_000),
): Promise<Record<ReminderKind, number> | null> {
  const counts: Partial<Record<ReminderKind, number>> = {};
  for (const kind of ["24h", "2h"] as const) {
    const slice = missedReminderSlice(kind, nowMs, intervalMinutes);
    const toggle = kind === "24h" ? "send_24h_reminders" : "send_2h_reminders";
    const { count, error } = await admin
      .from("appointments")
      .select(`id, studio:studios!inner(${toggle}), client:clients!inner(email, archived_at)`, { count: "exact", head: true })
      .eq("status", "confirmed")
      .eq(`studio.${toggle}`, true)
      .not("client.email", "is", null)
      .is("client.archived_at", null)
      .is(`reminder_${kind}_sent_at`, null)
      .gte("starts_at", slice.fromIso)
      .lt("starts_at", slice.untilIso)
      .lte("created_at", slice.createdBeforeIso)
      .abortSignal(signal);
    if (error || typeof count !== "number") return null;
    counts[kind] = count;
  }
  return counts as Record<ReminderKind, number>;
}

export function missedReminderAlert(missed: Record<ReminderKind, number>): OpsAlertInput | null {
  const total = missed["24h"] + missed["2h"];
  if (total === 0) return null;
  return {
    severity: total >= CRITICAL_AT ? "critical" : "warning",
    event: "reminder_missed",
    message: "Email reminders closed their send window without being sent.",
    route: "/api/cron/appointment-reminders",
    safeDetails: { reminder_24h_missed: missed["24h"], reminder_2h_missed: missed["2h"] },
  };
}
