import type { OpsAlertInput } from "@/lib/ops/alerts";

type PassStats = { attempted: number; failed: number };
type RunStats = Record<"reminder_24h" | "reminder_2h" | "sms_reminder_24h" | "sms_reminder_2h", PassStats>;

const SPIKE_MIN_FAILURES = 5;
const ROUTE = "/api/cron/appointment-reminders";

export function reminderFailureAlerts(stats: RunStats, textsWithoutDeliveryRecord: number): OpsAlertInput[] {
  const alerts: OpsAlertInput[] = [];
  for (const [key, pass] of Object.entries(stats) as Array<[keyof RunStats, PassStats]>) {
    if (pass.failed < SPIKE_MIN_FAILURES || pass.failed * 2 < pass.attempted) continue;
    alerts.push({
      severity: "critical",
      event: "reminder_send_failure_spike",
      message: "Most reminder sends in one pass failed. Check the provider and its credentials.",
      route: ROUTE,
      safeDetails: { channel: key.startsWith("sms") ? "sms" : "email", reminder_kind: key.endsWith("24h") ? "24h" : "2h", attempted: pass.attempted, failed: pass.failed },
    });
  }
  if (textsWithoutDeliveryRecord > 0) {
    alerts.push({
      severity: "warning",
      event: "sms_sent_without_delivery_record",
      message: "Reminder texts went out without a delivery record, so their delivery failures cannot be seen.",
      route: ROUTE,
      safeDetails: { texts_without_delivery_record: textsWithoutDeliveryRecord },
    });
  }
  return alerts;
}
