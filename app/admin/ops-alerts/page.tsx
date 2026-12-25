import { actionClass } from "@/components/admin/kit";
import { one } from "@/lib/admin/business/period";
import type { Sample } from "@/lib/admin/business/sample";
import { ALERTS_READ, loadIssues, PAST_PAGE, readClosedAlerts, readPastActions, readReceiptStates, readTechnical, type PastAction } from "@/lib/admin/issue-reads";
import { recordsOf } from "@/lib/admin/issues";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { computeReminderSchedulerStatus, readReminderHeartbeat } from "@/lib/cron/reminder-heartbeat";
import { loadPlatformPaymentSummary } from "@/lib/payments/admin-payment-status";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { PaymentsBanner, ReminderSchedulerCard } from "../system-cards";
import { sendTestCriticalAlertAction } from "./actions";
import { OperationsView, type OperationsQuery, type Past } from "./operations-view";

export const dynamic = "force-dynamic";

function samplePast({ issues }: Sample): Past {
  const rows = Object.entries(issues).flatMap(([cause, state]) => (state.history ?? []).map((entry, n, all): PastAction => ({
    id: n === all.length - 1 ? cause : cause + n, cause, action: entry.action, note: entry.note, count: 1, at: entry.at, by: entry.by, canReopen: n === all.length - 1 && !!state.closed,
  }))).sort((a, b) => b.at.localeCompare(a.at));
  return { rows, total: rows.length, single: 0, pages: 1, closed: [] };
}

async function readPast(page: number): Promise<Past> {
  const [past, closed] = await Promise.all([readPastActions(page), readClosedAlerts()]);
  return past && { ...past, pages: Math.max(1, Math.ceil(past.total / PAST_PAGE)), closed };
}

export default async function OperationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const params = await searchParams;
  const query: OperationsQuery = {
    show: one(params.show) === "resolved" ? "resolved" : "open", issue: one(params.issue), studio: one(params.studio), records: one(params.records) === "all",
    page: Math.max(1, Math.trunc(Number(one(params.page))) || 1), done: one(params.done),
  };
  const [data, summary, heartbeat] = await Promise.all([loadIssues(), loadPlatformPaymentSummary(admin), readReminderHeartbeat()]);
  const chosen = data.issues.find((issue) => issue.key === query.issue) ?? data.issues[0];
  const alerts = data.sample || query.show === "resolved" ? [] : chosen?.alerts ?? [];
  const reviewing = query.records || query.studio !== "";
  const [technical, receipts, past] = await Promise.all([
    readTechnical(alerts.slice(0, 10).map((alert) => alert.id)),
    chosen?.key === "receipts" && reviewing ? readReceiptStates(recordsOf(alerts).flatMap((record) => record.attempt ?? []).slice(0, 500)) : new Map(),
    query.show === "open" ? null : data.sample ? samplePast(data.sample) : readPast(query.page),
  ]);
  return (
    <OperationsView
      data={data} query={query} technical={technical} receipts={receipts} past={past} readLimit={ALERTS_READ}
      checks={<>
        <ReminderSchedulerCard status={computeReminderSchedulerStatus(heartbeat, Date.now())} />
        <PaymentsBanner summary={summary} />
        <form action={sendTestCriticalAlertAction}><button type="submit" className={actionClass("light", "px-5")}>Send test critical alert</button><p className="pt-1 text-sm text-fg-muted">This emails the operators of Hone and adds one test alert.</p></form>
      </>}
    />
  );
}
