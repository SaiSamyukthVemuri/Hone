import { randomUUID } from "node:crypto";
import Link from "next/link";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  resolveOpsAlertAction,
  sendTestCriticalAlertAction,
} from "./actions";
import { dbErrorCode } from "@/lib/logging/error-class";
import { computeReminderSchedulerStatus, readReminderHeartbeat } from "@/lib/cron/reminder-heartbeat";
import { loadPlatformPaymentSummary } from "@/lib/payments/admin-payment-status";
import { PaymentsBanner, ReminderSchedulerCard } from "../system-cards";

export const dynamic = "force-dynamic";

type OpsAlertRow = {
  id: string;
  created_at: string;
  severity: "info" | "warning" | "critical";
  event: string;
  message: string;
  studio_id: string | null;
  appointment_id: string | null;
  client_id: string | null;
  stripe_event_id: string | null;
  stripe_payment_intent_id: string | null;
  manual_fee_attempt_id: string | null;
  route: string | null;
  safe_details: Record<string, unknown>;
  resolved_at: string | null;
  resolution_note: string | null;
};

const SEVERITY_ORDER: Record<OpsAlertRow["severity"], number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

function severityBadge(severity: OpsAlertRow["severity"]): string {
  if (severity === "critical") {
    return "bg-danger-surface text-danger-fg";
  }
  if (severity === "warning") {
    return "bg-warning-surface text-warning-fg";
  }
  return "bg-status-neutral-surface text-fg";
}

function idLines(alert: OpsAlertRow): Array<{ label: string; value: string }> {
  const lines: Array<{ label: string; value: string }> = [];
  if (alert.studio_id) lines.push({ label: "studio", value: alert.studio_id });
  if (alert.appointment_id)
    lines.push({ label: "appointment", value: alert.appointment_id });
  if (alert.client_id) lines.push({ label: "client", value: alert.client_id });
  if (alert.stripe_event_id)
    lines.push({ label: "stripe event", value: alert.stripe_event_id });
  if (alert.stripe_payment_intent_id)
    lines.push({ label: "payment intent", value: alert.stripe_payment_intent_id });
  if (alert.manual_fee_attempt_id)
    lines.push({ label: "fee attempt", value: alert.manual_fee_attempt_id });
  if (alert.route) lines.push({ label: "route", value: alert.route });
  return lines;
}

export default async function OpsAlertsPage() {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const [paymentSummary, heartbeat, unresolvedRes, resolvedRes] = await Promise.all([
    loadPlatformPaymentSummary(admin),
    readReminderHeartbeat(),
    admin
      .from("ops_alerts")
      .select("*")
      .is("resolved_at", null)
      .order("created_at", { ascending: false })
      .limit(200),
    admin
      .from("ops_alerts")
      .select("*")
      .not("resolved_at", "is", null)
      .order("resolved_at", { ascending: false })
      .limit(25),
  ]);
  if (unresolvedRes.error) {
    throw new Error(`Failed to load alerts: ${dbErrorCode(unresolvedRes.error)}`);
  }

  const unresolved = ((unresolvedRes.data ?? []) as OpsAlertRow[]).sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  );
  const resolved = (resolvedRes.data ?? []) as OpsAlertRow[];

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Operations</h1>
          <p className="mt-1 text-sm text-fg-muted">
            Unresolved first, critical on top. Resolve once handled; the row
            stays for history. Critical alerts also email the operators in
            OPS_ALERT_EMAILS.
          </p>
          <Link href="/admin/payments/manual-review" className="mt-2 inline-flex min-h-[44px] items-center text-sm underline underline-offset-2 pointer-fine:min-h-8">Payment manual review</Link>
        </div>
        <form action={sendTestCriticalAlertAction}>
          <input type="hidden" name="submission_id" value={randomUUID()} />
          <button
            type="submit"
            className="rounded-md border border-line-strong px-3 py-2 text-xs font-medium hover:bg-surface-sunken"
          >
            Send test critical alert
          </button>
        </form>
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-medium">
          Unresolved
          <span className="ml-2 text-sm font-normal text-fg-muted">
            {unresolved.length}
          </span>
        </h2>
        {unresolved.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line-strong bg-surface-sunken px-5 py-8 text-sm text-fg-muted">
            No unresolved alerts. Quiet is good.
          </div>
        ) : (
          <ul className="flex flex-col gap-3">
            {unresolved.map((alert) => (
              <li
                key={alert.id}
                className="rounded-lg border border-line bg-surface p-4 wrap-anywhere"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium uppercase ${severityBadge(alert.severity)}`}
                  >
                    {alert.severity}
                  </span>
                  <span className="font-mono text-sm font-medium">
                    {alert.event}
                  </span>
                  <span className="text-xs text-fg-muted">
                    {new Date(alert.created_at).toISOString()}
                  </span>
                </div>
                <p className="mt-2 text-sm text-fg">{alert.message}</p>
                {idLines(alert).length > 0 && (
                  <p className="mt-1.5 text-xs text-fg-muted">
                    {idLines(alert)
                      .map((l) => `${l.label}: ${l.value}`)
                      .join(" · ")}
                  </p>
                )}
                {Object.keys(alert.safe_details ?? {}).length > 0 && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs text-fg-muted hover:text-fg">
                      Details (redacted at write time)
                    </summary>
                    <pre className="mt-1 overflow-x-auto rounded bg-surface-sunken p-2 text-xs">
                      {JSON.stringify(alert.safe_details, null, 2)}
                    </pre>
                  </details>
                )}
                <form
                  action={resolveOpsAlertAction}
                  className="mt-3 flex flex-wrap items-center gap-2"
                >
                  <input type="hidden" name="alert_id" value={alert.id} />
                  <input
                    type="text"
                    name="resolution_note"
                    placeholder="Resolution note (optional)"
                    className="w-64 rounded-md border border-line-strong px-2 py-1.5 text-xs"
                  />
                  <button
                    type="submit"
                    className="rounded-md border border-line-strong px-3 py-1.5 text-xs font-medium hover:bg-surface-sunken"
                  >
                    Mark resolved
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ReminderSchedulerCard status={computeReminderSchedulerStatus(heartbeat, Date.now())} />
      <PaymentsBanner summary={paymentSummary} />

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-medium">
          Recently resolved
          <span className="ml-2 text-sm font-normal text-fg-muted">
            last {resolved.length}
          </span>
        </h2>
        {resolved.length === 0 ? (
          <p className="text-sm text-fg-muted">Nothing resolved yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {resolved.map((alert) => (
              <li
                key={alert.id}
                className="rounded-lg border border-line bg-surface-sunken p-3 text-sm text-fg-muted wrap-anywhere"
              >
                <span
                  className={`mr-2 rounded-full px-2 py-0.5 text-xs font-medium uppercase ${severityBadge(alert.severity)}`}
                >
                  {alert.severity}
                </span>
                <span className="font-mono">{alert.event}</span>
                <span className="ml-2 text-xs text-fg-muted">
                  resolved {alert.resolved_at ? new Date(alert.resolved_at).toISOString() : ""}
                </span>
                {alert.resolution_note && (
                  <p className="mt-1 text-xs text-fg-muted">
                    {alert.resolution_note}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
