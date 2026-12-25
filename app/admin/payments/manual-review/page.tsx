import Link from "next/link";
import { actionClass, AdminHeader, Notice, SectionHead, Tag } from "@/components/admin/kit";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { AdminModeBadge } from "@/app/admin/mode-badge";
import { isAdmin } from "@/lib/admin";
import { FormattedDateTime } from "@/components/formatted-date-time";
import {
  STUCK_PENDING_THRESHOLD_MINUTES,
  MANUAL_REVIEW_NEXT_STEP,
  selectPaymentReviewAlerts,
  toStuckAttemptView,
  type StuckAttemptRow,
  type ReviewAlertRow,
  type StuckAttemptView,
  type ReviewAlertView,
} from "@/lib/billing/payment-manual-review";

export const dynamic = "force-dynamic";
export const metadata = { title: "Payment manual review · Admin", robots: { index: false, follow: false } };

const LIST = "divide-y divide-line border-b border-line";

const ATTEMPT_SELECT =
  "id, studio_id, client_id, session_id, appointment_id, charge_reason, amount_cents, currency, status, stripe_payment_intent_id, stripe_livemode, failure_code, created_at, updated_at, studio:studios(name)";
const ALERT_SELECT =
  "id, created_at, severity, event, message, studio_id, client_id, appointment_id, stripe_payment_intent_id, route, safe_details";

export default async function PaymentManualReviewPage() {
  const rls = await createClient();
  const {
    data: { user },
  } = await rls.auth.getUser();
  if (!user || !isAdmin(user)) notFound();

  const admin = createAdminClient();
  const cutoffIso = new Date(
    Date.now() - STUCK_PENDING_THRESHOLD_MINUTES * 60_000,
  ).toISOString();

  const { data: stuckRows, error: stuckErr } = await admin
    .from("payment_charge_attempts")
    .select(ATTEMPT_SELECT)
    .eq("status", "pending_stripe")
    .lt("updated_at", cutoffIso)
    .order("updated_at", { ascending: true })
    .limit(100);
  if (stuckErr) {
    throw new Error("Could not load the payment manual-review queue.");
  }
  const stuck = ((stuckRows ?? []) as unknown as StuckAttemptRow[]).map(
    toStuckAttemptView,
  );

  const { data: alertRows, error: alertErr } = await admin
    .from("ops_alerts")
    .select(ALERT_SELECT)
    .eq("severity", "critical")
    .is("resolved_at", null)
    .order("created_at", { ascending: false })
    .limit(200);
  if (alertErr) {
    throw new Error("Could not load the payment manual-review queue.");
  }
  const alerts = selectPaymentReviewAlerts(
    (alertRows ?? []) as unknown as ReviewAlertRow[],
  );

  return (
    <div>
      <AdminHeader title="Payment manual review" facts={["Client payments of studios that a person must check", "Nothing can be changed here"]}
        actions={<Link href="/admin/ops-alerts" className={actionClass("light")}>Go to Operations</Link>} />
      <Notice title={MANUAL_REVIEW_NEXT_STEP} />
      <section aria-label="Stuck payment attempts" className="mt-8">
        <SectionHead title={`Stuck payment attempts (${stuck.length})`} />
        <p className="max-w-[65ch] pt-3 text-sm text-fg-muted">Charges that Stripe has not answered for more than {STUCK_PENDING_THRESHOLD_MINUTES} minutes. This money belongs to the studios. It is never Hone revenue.</p>
        {stuck.length === 0 ? <p className="py-4 text-sm">No payment attempts stuck. Nothing to do.</p> : <ul className={LIST}>{stuck.map((a) => <StuckAttemptCard key={a.attemptId} attempt={a} />)}</ul>}
      </section>
      <section aria-label="Unresolved critical payment alerts" className="mt-8">
        <SectionHead title={`Unresolved critical payment alerts (${alerts.length})`} />
        {alerts.length === 0 ? <p className="py-4 text-sm">No unresolved critical payment alerts.</p> : <ul className={LIST}>{alerts.map((al) => <ReviewAlertCard key={al.alertId} alert={al} />)}</ul>}
        <p className="max-w-[65ch] pt-3 text-sm text-fg-muted">Close an alert in <Link href="/admin/ops-alerts" className="underline">Operations</Link> after it is right in Stripe and in Hone.</p>
      </section>
    </div>
  );
}

function IdLine({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <span className="text-xs text-fg-muted">
      {label}: <span className="font-mono">{value}</span>
    </span>
  );
}

function StuckAttemptCard({ attempt }: { attempt: StuckAttemptView }) {
  return (
    <li className="flex flex-col gap-1.5 py-4 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <Tag tone="warning">No answer from Stripe</Tag>
        <AdminModeBadge livemode={attempt.livemode} />
        {attempt.chargeReason && (
          <span className="text-sm font-medium">{attempt.chargeReason}</span>
        )}
        {attempt.amountLabel && (
          <span className="text-sm text-fg">
            {attempt.amountLabel}
          </span>
        )}
        <span className="text-xs text-fg-muted">
          updated <FormattedDateTime iso={attempt.updatedAt} />
        </span>
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5">
        <IdLine label="attempt" value={attempt.attemptId} />
        <IdLine label="payment intent" value={attempt.stripePaymentIntentId} />
        {attempt.studioName ? (
          <span className="text-xs text-fg-muted">
            studio: {attempt.studioName}
          </span>
        ) : (
          <IdLine label="studio" value={attempt.studioId} />
        )}
        <IdLine label="client" value={attempt.clientId} />
        <IdLine label="session" value={attempt.sessionId} />
        <IdLine label="appointment" value={attempt.appointmentId} />
        <IdLine label="failure" value={attempt.failureCode} />
      </div>
    </li>
  );
}

function ReviewAlertCard({ alert }: { alert: ReviewAlertView }) {
  return (
    <li className="flex flex-col gap-1.5 py-4 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <Tag tone="danger">Critical</Tag>
        <span className="font-mono text-sm font-medium">{alert.event}</span>
        <span className="text-xs text-fg-muted">
          <FormattedDateTime iso={alert.createdAt} />
        </span>
      </div>
      <p className="text-sm text-fg">
        {alert.message}
      </p>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5">
        <IdLine label="payment intent" value={alert.stripePaymentIntentId} />
        <IdLine label="studio" value={alert.studioId} />
        <IdLine label="client" value={alert.clientId} />
        <IdLine label="appointment" value={alert.appointmentId} />
        <IdLine label="route" value={alert.route} />
      </div>
    </li>
  );
}
