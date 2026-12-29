import type { SupabaseClient } from "@supabase/supabase-js";
import { FormattedDateTime } from "@/components/formatted-date-time";
import {
  describeLeadAlert,
  leadAlertMayHaveBeenSent,
  leadAlertReason,
  LEAD_ALERT_MAX_ATTEMPTS,
  type LeadAlertStatus,
  type PlatformLeadKind,
} from "@/lib/platform-leads/alert-status";
import type { LeadAlertConfigurationStatus } from "@/lib/platform-leads/alert-delivery";
import { retryLeadAlertAction } from "./actions";

export type LeadAlertRow = {
  id: string;
  lead_kind: PlatformLeadKind;
  demo_request_id: string | null;
  waitlist_id: string | null;
  status: LeadAlertStatus;
  attempt_count: number;
  send_generation: number;
  operator_received_at: string | null;
  last_provider_error: string | null;
  next_attempt_at: string;
  accepted_at: string | null;
  failed_at: string | null;
  last_error_code: string | null;
  last_error_at: string | null;
  created_at: string;
};

const ALERT_COLUMNS =
  "id, lead_kind, demo_request_id, waitlist_id, status, attempt_count, send_generation, operator_received_at, last_provider_error, next_attempt_at, accepted_at, failed_at, last_error_code, last_error_at, created_at";

export const FAILED_PAGE_SIZE = 10;

export function failedPageFrom(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n >= 1 && n <= 10_000 ? n : 1;
}

export type LeadAlertRetryNotice = { code: string; text: string };

const RETRY_NOTICES: Record<string, LeadAlertRetryNotice> = Object.fromEntries(
  (
    [
      ["requeued", "Retry queued. The alert will be sent again shortly."],
      ["not_failed", "Nothing was sent: this alert is no longer failed. It was already retried or sent."],
      ["possible_duplicate", "This alert may already have reached the operator inbox. Check the inbox and provider records before deciding."],
      ["received", "Receipt confirmed. No new email was sent."],
      ["stale_generation", "This alert changed since you opened the page. Check its current status before deciding again."],
      ["not_found", "Nothing was sent: that alert no longer exists."],
      ["invalid_input", "Nothing was sent: the retry request was not valid."],
      ["refused", "Nothing was sent: the database refused the retry."],
    ] as const
  ).map(([code, text]) => [code, { code, text }]),
);

export function leadAlertRetryNoticeFrom(raw: string | string[] | undefined): LeadAlertRetryNotice | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value !== undefined && Object.hasOwn(RETRY_NOTICES, value) ? RETRY_NOTICES[value] : null;
}

export type LeadAlertsView = {
  loadError: boolean;
  failedPage: number;
  byDemoRequest: Map<string, LeadAlertRow>;
  byWaitlist: Map<string, LeadAlertRow>;
  counts: Record<LeadAlertStatus, number>;
  failed: LeadAlertRow[];
  failedLeadNames: Map<string, string>;
};

function emptyView(loadError: boolean): LeadAlertsView {
  return {
    loadError,
    failedPage: 1,
    byDemoRequest: new Map(),
    byWaitlist: new Map(),
    counts: { pending: 0, sending: 0, accepted: 0, failed: 0 },
    failed: [],
    failedLeadNames: new Map(),
  };
}

type Rows<T> = { data: T[] | null; error: unknown };

export async function loadLeadAlerts(
  makeAdmin: () => SupabaseClient,
  demoRequestIds: string[],
  waitlistIds: string[],
  failedPage = 1,
): Promise<LeadAlertsView> {
  const from = (failedPage - 1) * FAILED_PAGE_SIZE;
  try {
    const admin = makeAdmin();
    const forLeads = async (
      column: "demo_request_id" | "waitlist_id",
      ids: string[],
    ): Promise<Rows<LeadAlertRow>> =>
      ids.length === 0
        ? { data: [], error: null }
        : ((await admin
            .from("platform_lead_alerts")
            .select(ALERT_COLUMNS)
            .in(column, ids)) as Rows<LeadAlertRow>);
    const countOf = (status: LeadAlertStatus) =>
      admin
        .from("platform_lead_alerts")
        .select("id", { count: "exact", head: true })
        .eq("status", status);

    const [demo, waitlist, pending, sending, accepted, failed, failedRows] = await Promise.all([
      forLeads("demo_request_id", demoRequestIds),
      forLeads("waitlist_id", waitlistIds),
      countOf("pending"),
      countOf("sending"),
      countOf("accepted"),
      countOf("failed"),
      admin
        .from("platform_lead_alerts")
        .select(ALERT_COLUMNS)
        .eq("status", "failed")
        .order("failed_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, from + FAILED_PAGE_SIZE - 1),
    ]);
    if (
      demo.error || waitlist.error || pending.error || sending.error ||
      accepted.error || failed.error || failedRows.error
    ) {
      return emptyView(true);
    }

    const failedList = (failedRows.data ?? []) as LeadAlertRow[];
    const failedDemoIds = failedList.flatMap((a) => (a.demo_request_id ? [a.demo_request_id] : []));
    const failedWaitlistIds = failedList.flatMap((a) => (a.waitlist_id ? [a.waitlist_id] : []));
    const [demoNames, waitlistEmails] = await Promise.all([
      failedDemoIds.length === 0
        ? ({ data: [], error: null } as Rows<{ id: string; name: string }>)
        : ((await admin.from("demo_requests").select("id, name").in("id", failedDemoIds)) as Rows<{
            id: string;
            name: string;
          }>),
      failedWaitlistIds.length === 0
        ? ({ data: [], error: null } as Rows<{ id: string; email: string }>)
        : ((await admin.from("waitlist").select("id, email").in("id", failedWaitlistIds)) as Rows<{
            id: string;
            email: string;
          }>),
    ]);
    if (demoNames.error || waitlistEmails.error) return emptyView(true);

    const view = emptyView(false);
    for (const row of demo.data ?? []) {
      if (row.demo_request_id) view.byDemoRequest.set(row.demo_request_id, row);
    }
    for (const row of waitlist.data ?? []) {
      if (row.waitlist_id) view.byWaitlist.set(row.waitlist_id, row);
    }
    view.counts = {
      pending: pending.count ?? 0,
      sending: sending.count ?? 0,
      accepted: accepted.count ?? 0,
      failed: failed.count ?? 0,
    };
    view.failed = failedList;
    view.failedPage = failedPage;
    const nameByDemo = new Map((demoNames.data ?? []).map((r) => [r.id, r.name]));
    const emailByWaitlist = new Map((waitlistEmails.data ?? []).map((r) => [r.id, r.email]));
    for (const a of failedList) {
      const name = a.demo_request_id
        ? nameByDemo.get(a.demo_request_id)
        : a.waitlist_id
          ? emailByWaitlist.get(a.waitlist_id)
          : undefined;
      if (name) view.failedLeadNames.set(a.id, name);
    }
    return view;
  } catch {
    return emptyView(true);
  }
}

const TONE: Record<"ok" | "waiting" | "problem" | "none", string> = {
  ok: "bg-success-surface text-success-fg",
  waiting: "bg-warning-surface text-warning-fg",
  problem: "bg-danger-surface text-danger-fg",
  none: "bg-status-neutral-surface text-fg-muted",
};

export function LeadAlertCell({
  alert,
  loadError,
}: {
  alert: LeadAlertRow | undefined;
  loadError: boolean;
}) {
  if (loadError) {
    return <span className={`rounded px-1.5 py-0.5 text-xs ${TONE.problem}`}>Status unavailable</span>;
  }
  const badge = describeLeadAlert(
    alert
      ? {
          status: alert.status,
          attempt_count: alert.attempt_count,
          operator_received_at: alert.operator_received_at,
          last_error_code: alert.last_error_code,
        }
      : null,
  );
  return (
    <div className="flex flex-col gap-0.5">
      <span className={`w-fit rounded px-1.5 py-0.5 text-xs ${TONE[badge.tone]}`}>
        {badge.label}
      </span>
      {alert?.status === "accepted" && alert.accepted_at && (
        <span className="text-xs text-fg-muted">
          <FormattedDateTime iso={alert.accepted_at} />
        </span>
      )}
      {alert?.status === "pending" && alert.attempt_count > 0 && (
        <span className="text-xs text-fg-muted">
          Next try <FormattedDateTime iso={alert.next_attempt_at} />
        </span>
      )}
      {badge.detail && <span className="text-xs text-fg-muted">{badge.detail}</span>}
    </div>
  );
}

const BUTTON =
  "rounded-md border border-current/30 px-2 py-0.5 text-xs hover:bg-surface";

export function LeadAlertsCard({
  config,
  view,
  retryNotice = null,
}: {
  config: LeadAlertConfigurationStatus;
  view: LeadAlertsView;
  retryNotice?: LeadAlertRetryNotice | null;
}) {
  const blocked = config.state === "blocked";
  const problem = blocked || view.loadError || view.counts.failed > 0;
  const tone = problem
    ? "border-danger-fg/30 bg-danger-surface text-danger-fg"
    : "border-line";
  return (
    <section id="lead-alerts" className={`rounded-lg border p-5 ${tone}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-medium">Lead alerts</h2>
        <span className="rounded px-2 py-0.5 text-xs font-semibold uppercase tracking-wide ring-1 ring-current/30">
          {blocked ? "Not sending" : "On"}
        </span>
      </div>
      <p className="mt-2 max-w-prose text-sm">
        {config.state === "ready" ? (
          <>
            Each new demo request or early-access signup emails the operator
            inbox ({config.maskedRecipients.join(", ")}). Nothing is sent to the prospect.
          </>
        ) : (
          <>
            {leadAlertReason(config.code)} New leads are still saved and listed
            below. Their alerts wait, at most 72 hours, until this is fixed.
          </>
        )}
      </p>
      {view.loadError ? (
        <p className="mt-3 text-sm font-medium">
          Alert status could not be loaded. Do not assume alerts are being sent.
        </p>
      ) : (
        <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <div className="flex gap-2"><dt className="opacity-70">Waiting</dt><dd className="tabular-nums">{view.counts.pending}</dd></div>
          <div className="flex gap-2"><dt className="opacity-70">Sending</dt><dd className="tabular-nums">{view.counts.sending}</dd></div>
          <div className="flex gap-2"><dt className="opacity-70">Failed</dt><dd className="tabular-nums">{view.counts.failed}</dd></div>
          <div className="flex gap-2"><dt className="opacity-70">Accepted</dt><dd className="tabular-nums">{view.counts.accepted}</dd></div>
        </dl>
      )}
      {retryNotice && (
        <p role="status" className="mt-3 text-sm font-medium" data-testid="lead-alerts-retry-notice">
          {retryNotice.text}
        </p>
      )}
      <p className="mt-2 text-xs opacity-80">
        Accepted includes alerts confirmed by an operator. Provider acceptance alone does not
        confirm that it reached the inbox.
      </p>
      {!view.loadError && view.counts.failed > 0 && (
        <div className="mt-4" data-testid="lead-alerts-failed">
          <h3 className="text-sm font-medium">Failed alerts</h3>
          <FailedPager page={view.failedPage} shown={view.failed.length} total={view.counts.failed} />
          <ul className="mt-2 flex flex-col gap-2 text-sm">
            {view.failed.map((a) => {
              const kind = a.lead_kind === "demo_request" ? "Demo request" : "Early-access signup";
              const who = view.failedLeadNames.get(a.id);
              return (
                <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium">{who ? `${kind}: ${who}` : kind}</span>
                  <span className="text-xs opacity-80">
                    saved <FormattedDateTime iso={a.created_at} />
                  </span>
                  <span className="text-xs">
                    {leadAlertReason(a.last_error_code) ?? "Failed."} ({a.attempt_count} of{" "}
                    {LEAD_ALERT_MAX_ATTEMPTS} attempts)
                  </span>
                  <form action={retryLeadAlertAction}>
                    <input type="hidden" name="id" value={a.id} />
                    <input type="hidden" name="send_generation" value={a.send_generation} />
                    {leadAlertMayHaveBeenSent(a.last_error_code, a.attempt_count, a.last_provider_error) ? (
                      <fieldset className="flex flex-col items-start gap-2 text-sm">
                        <legend className="font-medium">Check delivery before sending again</legend>
                        <p className="max-w-prose text-xs">
                          This alert may already have reached the operator inbox. Check all operator inboxes
                          and provider records. If delivery is uncertain, leave this alert open.
                        </p>
                        {a.last_error_at && (
                          <span className="text-xs">Last error <FormattedDateTime iso={a.last_error_at} /></span>
                        )}
                        <label>
                          <input type="radio" name="decision" value="received" required />{" "}
                          I found this alert in an operator inbox. Close it without sending.
                        </label>
                        <label>
                          <input type="radio" name="decision" value="verified_unsent" required />{" "}
                          I verified the provider accepted no copies. Queue one new alert.
                        </label>
                        <button type="submit" className={BUTTON}>Save decision</button>
                      </fieldset>
                    ) : (
                      <button type="submit" name="decision" value="retry" className={BUTTON}>
                        Retry
                      </button>
                    )}
                  </form>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}

function FailedPager({ page, shown, total }: { page: number; shown: number; total: number }) {
  if (shown === 0 && page > 1) {
    return (
      <p className="mt-1 flex flex-wrap gap-3 text-xs opacity-80">
        <span>No failed alerts on this page.</span>
        <a className="underline" href="/admin/leads?leadAlertsFailedPage=1#lead-alerts">
          Back to the newest
        </a>
      </p>
    );
  }
  const first = shown === 0 ? 0 : (page - 1) * FAILED_PAGE_SIZE + 1;
  const last = (page - 1) * FAILED_PAGE_SIZE + shown;
  const hasOlder = last < total;
  return (
    <p className="mt-1 flex flex-wrap gap-3 text-xs opacity-80">
      <span>
        Showing {first}–{last} of {total}, most recent first.
      </span>
      {page > 1 && (
        <a className="underline" href={`/admin/leads?leadAlertsFailedPage=${page - 1}#lead-alerts`}>
          Newer
        </a>
      )}
      {hasOlder && (
        <a className="underline" href={`/admin/leads?leadAlertsFailedPage=${page + 1}#lead-alerts`}>
          Older
        </a>
      )}
    </p>
  );
}
