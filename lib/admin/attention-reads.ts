import "server-only";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { STUCK_PENDING_THRESHOLD_MINUTES } from "@/lib/billing/payment-manual-review";
import type { MessageState } from "@/lib/commercial/agreement";
import { loadUnsentEndings } from "@/lib/commercial/server";
import { computeReminderSchedulerStatus, readReminderHeartbeat } from "@/lib/cron/reminder-heartbeat";
import { fetchAllRows } from "@/lib/export/paginate";
import { dbErrorCode } from "@/lib/logging/error-class";
import { leadAlertConfigurationStatus } from "@/lib/platform-leads/alert-delivery";
import { listWaitingSharedNumberRequests } from "@/lib/sms/shared-number-requests";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { attentionList, type Attention, type AttentionInput } from "./attention";
import { readHeldPurchases } from "./console-reads";
import { loadStudios, type StudioRecord } from "./studios";

type Counted = { count: number | null; error: unknown };

async function read<T>(name: string, run: () => PromiseLike<T>): Promise<T | null> {
  try {
    return await run();
  } catch (error) {
    console.error(JSON.stringify({ event: "admin_overview_read_failed", read: name, reason: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return null;
  }
}
const counted = (name: string, run: () => PromiseLike<Counted>) => read(name, async () => {
  const { count, error } = await run();
  if (error || count === null) throw error ?? new Error("no_count");
  return count;
});

export async function loadOverview(): Promise<{ studios: StudioRecord[]; attention: Attention[]; unread: string[] }> {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const now = Date.now();
  const alertsOf = (severity: "critical" | "warning") => counted("alerts", () => admin.from("ops_alerts").select("id", { count: "exact", head: true }).eq("severity", severity).is("resolved_at", null));
  const [records, held, critical, warning, stuckPayments, demoRequests, failedLeadAlerts, unsentEndings, invitationMail, textingRequests, heartbeat] = await Promise.all([
    loadStudios(),
    readHeldPurchases(admin),
    alertsOf("critical"),
    alertsOf("warning"),
    counted("client payments", () => admin.from("payment_charge_attempts").select("id", { count: "exact", head: true })
      .eq("status", "pending_stripe").lt("updated_at", new Date(now - STUCK_PENDING_THRESHOLD_MINUTES * 60_000).toISOString())),
    counted("demo requests", () => admin.from("demo_requests").select("id", { count: "exact", head: true }).or("status.is.null,status.neq.contacted")),
    counted("lead emails", () => admin.from("platform_lead_alerts").select("id", { count: "exact", head: true }).eq("status", "failed")),
    read("access endings", () => loadUnsentEndings(admin)),
    read("invitation emails", async () => {
      const { data, error } = await fetchAllRows<{ id: string; studio_id: string; state: MessageState }>(async (from, to) => await admin.from("hone_studio_messages")
        .select("id, studio_id, state").eq("kind", "invitation").order("created_at").order("id").range(from, to), { rowKey: (row) => row.id });
      if (!data) throw error;
      return new Map(data.map((row) => [row.studio_id, row.state]));
    }),
    read("texting requests", async () => {
      const waiting = await listWaitingSharedNumberRequests(admin);
      if (waiting.kind === "not_available") return 0;
      if (waiting.kind === "failed" || waiting.unreadable > 0 || waiting.truncated) throw new Error("incomplete");
      return waiting.requests.length;
    }),
    readReminderHeartbeat(),
  ]);
  const input: AttentionInput = {
    studios: records.studios, held, invitationMail, unsentEndings, stuckPayments, demoRequests, failedLeadAlerts, textingRequests,
    leadEmailsOff: leadAlertConfigurationStatus().state === "blocked",
    alerts: critical === null || warning === null ? null : { critical, warning },
    scheduler: computeReminderSchedulerStatus(heartbeat, now),
  };
  const missing: [unknown, string][] = [
    [held, "payments on hold"], [input.alerts, "alerts"], [stuckPayments, "client payments"], [invitationMail, "invitation emails"],
    [unsentEndings, "notices of ending access"], [demoRequests, "demo requests"], [failedLeadAlerts, "lead emails"], [textingRequests, "texting requests"],
  ];
  return { studios: records.studios, attention: attentionList(input, now), unread: [...records.unread, ...missing.filter(([value]) => value === null).map(([, name]) => name)] };
}
