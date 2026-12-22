"use client";

import { useTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { SaveStatus, useSaveFeedback } from "@/components/settings/save-status";
import { Button, buttonClasses } from "@/components/ui/button";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { Panel } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { SuccessCheck } from "@/components/ui/success-check";
import { actionFailureMessage, isActionFailure } from "@/lib/actions/action-result";
import {
  startStripeConnectOnboardingAction,
  refreshStripeStatusAction,
  openStripeDashboardAction,
} from "./actions";

export type StripeStatusView = {
  accountStatus: "not_connected" | "pending" | "restricted" | "enabled" | "rejected";
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  onboardingCompletedAt: string | null;
  livemode: boolean | null;
};

export type PaymentsSettingsProps = {
  status: StripeStatusView;
  runtimeMode: "test" | "live";
  banner: {
    tone: "ready" | "warning" | "info";
    headline: string;
    detail: string;
  };
  portalCardMessage: string;
  bookingCollection?: boolean;
  bookingCardMessage: string;
  paidServiceCount: number;
  hasCancellationPolicy: boolean;
  hasNoShowPolicy: boolean;
  view: "setup" | "card-on-file";
};

function statusCopy(status: StripeStatusView): {
  headline: string;
  detail: string;
} {
  switch (status.accountStatus) {
    case "not_connected":
      return {
        headline: "Not connected to Stripe yet",
        detail:
          "Connect your studio to Stripe to prepare for accepting payments. Setup takes a few minutes.",
      };
    case "pending":
      return {
        headline: "Stripe is reviewing your information",
        detail:
          "Stripe usually finishes verification in a few minutes. Refresh to check.",
      };
    case "restricted":
      return {
        headline: "Stripe needs a bit more information",
        detail:
          "A few details are still missing. Continue onboarding or open Stripe to finish bank and verification details.",
      };
    case "enabled":
      return {
        headline: "Connected to Stripe",
        detail:
          "Your studio is set up in Stripe. Review card requirements under Booking.",
      };
    case "rejected":
      return {
        headline: "Stripe declined this connection",
        detail:
          "Open Stripe for the specific reason and any next steps.",
      };
  }
}

export const ONBOARDING_FAILURE =
  "Could not start Stripe setup. Check your connection and try again. If it keeps happening, contact support.";
export const DASHBOARD_FAILURE =
  "Could not open the Stripe dashboard. Check your connection and try again. If it keeps happening, contact support.";

function isRedirectSignal(err: unknown): boolean {
  const digest = (err as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

export function PaymentsSettings({
  status,
  runtimeMode,
  banner,
  portalCardMessage,
  bookingCardMessage,
  bookingCollection = false,
  paidServiceCount,
  hasCancellationPolicy,
  hasNoShowPolicy,
  view,
}: PaymentsSettingsProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [running, setRunning] = useState<"connect" | "refresh" | "dashboard" | null>(null);
  const feedback = useSaveFeedback();

  function onConnect() {
    feedback.reset();
    setRunning("connect");
    startTransition(async () => {
      try {
        const refused = await startStripeConnectOnboardingAction();
        if (isActionFailure(refused)) feedback.failed(refused.error);
      } catch (err) {
        if (isRedirectSignal(err)) throw err;
        feedback.failed(actionFailureMessage(err, ONBOARDING_FAILURE));
      }
    });
  }

  function onRefresh() {
    feedback.reset();
    setRunning("refresh");
    startTransition(async () => {
      const r = await refreshStripeStatusAction();
      if (!r.ok) {
        feedback.failed(r.error);
        return;
      }
      feedback.saved();
      router.refresh();
    });
  }

  function onDashboard() {
    feedback.reset();
    setRunning("dashboard");
    startTransition(async () => {
      try {
        const refused = await openStripeDashboardAction();
        if (isActionFailure(refused)) feedback.failed(refused.error);
      } catch (err) {
        if (isRedirectSignal(err)) throw err;
        feedback.failed(actionFailureMessage(err, DASHBOARD_FAILURE));
      }
    });
  }

  const connected = status.accountStatus !== "not_connected";
  const connectLabel = connected
    ? "Continue Stripe setup"
    : "Connect with Stripe";
  const dashboardEnabled = status.chargesEnabled || status.payoutsEnabled;
  const copy = statusCopy(status);

  const bannerPill =
    banner.tone === "ready"
      ? { tone: "success", label: "Ready" } as const
      : banner.tone === "warning"
        ? { tone: "warning", label: "Needs attention" } as const
        : { tone: "neutral", label: "Not ready yet" } as const;

  return (
    <div className="flex flex-col gap-4">
      {view === "setup" && (
      <>
      <Panel title="Payments right now" headingLevel={3} aside={<StatusPill tone={bannerPill.tone}>{bannerPill.label}</StatusPill>}>
        <div>
          <p className="text-xl font-semibold tracking-tight text-fg">{banner.headline}</p>
          <p className="mt-1 text-sm text-fg-muted">{banner.detail}</p>
        </div>
      </Panel>

      <Panel title="Stripe connection" headingLevel={3} className="gap-4">
        <p className="text-sm text-fg-muted">
          <span className="font-medium text-fg">{copy.headline}.</span>{" "}
          {copy.detail}
        </p>

        <ul className="flex flex-col gap-2 text-sm">
          <ReadinessItem
            ok={status.chargesEnabled}
            okLabel="Stripe can accept payments for this studio"
            notYetLabel="Stripe cannot accept payments for this studio yet"
          />
          <ReadinessItem
            ok={status.payoutsEnabled}
            okLabel="Payouts are ready"
            notYetLabel="Payout setup still needs attention"
          />
          <ReadinessItem
            ok={status.onboardingCompletedAt != null}
            okLabel="Stripe setup completed"
            notYetLabel="Stripe setup not finished yet"
          />
        </ul>

        {status.accountStatus === "restricted" && (
          <div className="rounded-md bg-warning-surface p-3 text-sm text-warning-fg">
            <p className="font-medium">
              Stripe needs more information
            </p>
            <p className="mt-1">
              Continue onboarding to provide the missing details, or open
              Stripe to finish bank and verification info.
            </p>
          </div>
        )}

        {!status.payoutsEnabled && status.accountStatus !== "not_connected" && (
          <div className="rounded-md bg-surface-sunken p-3 text-sm">
            <p className="font-medium">Payout setup is not complete yet</p>
            <p className="mt-1 text-fg-muted">
              Continue onboarding to provide bank details, or open Stripe
              to finish payout setup. Without this, money cannot be
              transferred to your studio&apos;s bank account.
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={onConnect} disabled={pending} pending={pending && running === "connect"}>
            {connectLabel}
          </Button>
          <Button onClick={onRefresh} disabled={pending || !connected} pending={pending && running === "refresh"}>
            Refresh Stripe status
          </Button>
          <Button
            onClick={onDashboard}
            disabled={pending || !dashboardEnabled}
            pending={pending && running === "dashboard"}
            title={
              dashboardEnabled
                ? "Open the Stripe Express dashboard for this studio."
                : "Available after Stripe setup completes."
            }
          >
            Open Stripe dashboard
          </Button>
        </div>
        <SaveStatus state={feedback.state} savedLabel="Status refreshed from Stripe." />
      </Panel>

      </>
      )}

      {(view === "setup" || view === "card-on-file") && (
      <div className="rounded-xl border border-line bg-surface p-4 text-sm">
        <p className="font-medium">{portalCardMessage}</p>
        <p className="mt-1 text-fg-muted">
          {bookingCardMessage} Saving settings on this page never charges
          anyone.
        </p>
      </div>
      )}

      {view === "card-on-file" && (
      <CardOnFileReadiness
        bookingCollection={bookingCollection}
        connectComplete={
          status.chargesEnabled && status.onboardingCompletedAt != null
        }
        paidServiceCount={paidServiceCount}
        runtimeMode={runtimeMode}
        hasCancellationPolicy={hasCancellationPolicy}
        hasNoShowPolicy={hasNoShowPolicy}
      />
      )}

      {view === "setup" && (
      <details className="text-xs text-fg-muted">
        <summary className={cx("w-fit cursor-pointer select-none py-3.5 font-medium text-fg pointer-fine:py-1", FOCUS_RING)}>
          Technical details
        </summary>
        <dl className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Field label="Account status">
            <code className="font-mono">{status.accountStatus}</code>
          </Field>
          <Field label="Charges enabled">
            <code className="font-mono">
              {status.chargesEnabled ? "true" : "false"}
            </code>
          </Field>
          <Field label="Payouts enabled">
            <code className="font-mono">
              {status.payoutsEnabled ? "true" : "false"}
            </code>
          </Field>
          <Field label="Mode">
            <code className="font-mono">
              {status.livemode === null
                ? "n/a"
                : status.livemode
                  ? "live"
                  : "test"}
            </code>
          </Field>
          <Field label="Onboarding completed at">
            <code className="font-mono">
              {status.onboardingCompletedAt
                ? new Date(status.onboardingCompletedAt).toLocaleString()
                : "-"}
            </code>
          </Field>
        </dl>
      </details>
      )}
    </div>
  );
}

function ReadinessItem({
  ok,
  okLabel,
  notYetLabel,
}: {
  ok: boolean;
  okLabel: string;
  notYetLabel: string;
}) {
  return (
    <li className="flex items-start gap-2">
      {ok ? (
        <SuccessCheck still className="mt-0.5" />
      ) : (
        <span aria-hidden="true" className="mt-0.5 flex size-4 flex-none items-center justify-center">
          <span className="size-2 rounded-full border border-neutral-400" />
        </span>
      )}
      <span className={ok ? "text-fg" : "text-fg-muted"}>
        {ok ? okLabel : notYetLabel}
      </span>
    </li>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-fg-muted">
        {label}
      </dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

function CardOnFileReadiness({
  bookingCollection,
  connectComplete,
  paidServiceCount,
  runtimeMode,
  hasCancellationPolicy,
  hasNoShowPolicy,
}: {
  bookingCollection: boolean;
  connectComplete: boolean;
  paidServiceCount: number;
  runtimeMode: "test" | "live";
  hasCancellationPolicy: boolean;
  hasNoShowPolicy: boolean;
}) {
  const hasPaidService = paidServiceCount > 0;
  const hasBothPolicies = hasCancellationPolicy && hasNoShowPolicy;
  const isTestMode = runtimeMode !== "live";

  return (
    <Panel
      title="Card-on-file readiness"
      headingLevel={3}
      className="gap-4"
      aside={
        <StatusPill tone={bookingCollection ? "success" : "neutral"}>
          {bookingCollection ? "Booking collection enabled" : "Booking collection off"}
        </StatusPill>
      }
    >
        <p className="text-sm text-fg-muted">
          {!bookingCollection && "Public booking does not collect cards from clients. "}Card-on-file is
          available through the client portal: after a client signs the
          card-on-file authorization, they can save a card the studio may
          charge for authorized fees. This checklist tracks that readiness.
        </p>

      <ul className="flex flex-col gap-2 text-sm">
        <ReadinessItem
          ok={connectComplete}
          okLabel="Stripe Connect connected"
          notYetLabel="Stripe Connect not finished; see Stripe connection above"
        />
        <ReadinessItem
          ok={hasPaidService}
          okLabel={
            paidServiceCount === 1
              ? "1 paid service exists"
              : `${paidServiceCount} paid services exist`
          }
          notYetLabel="No paid services configured yet"
        />
        <ReadinessItem
          ok={true}
          okLabel="Saving a card for a free consultation never charges it"
          notYetLabel="Saving a card for a free consultation never charges it"
        />
        <ReadinessItem
          ok={hasBothPolicies}
          okLabel="Cancellation and no-show policy on file"
          notYetLabel={
            !hasCancellationPolicy && !hasNoShowPolicy
              ? "Cancellation and no-show policy needed before collecting cards later"
              : !hasCancellationPolicy
                ? "Cancellation policy still missing; no-show policy on file"
                : "No-show policy still missing; cancellation policy on file"
          }
        />
        <ReadinessItem
          ok
          okLabel={
            isTestMode ? "Test mode: no live charges" : "Live mode enabled"
          }
          notYetLabel=""
        />
        <ReadinessItem
          ok={bookingCollection}
          okLabel="Booking-time card collection enabled"
          notYetLabel="Booking-time card collection not enabled (portal card-on-file is separate and available)"
        />
      </ul>

      <div className="rounded-md bg-surface-sunken p-3 text-xs text-fg-muted">
        <p>
          Hone does not charge clients at booking. Manual
          no-show and late-cancellation fees are configuration only: money
          is never charged automatically, and a practitioner runs each fee
          explicitly against a saved, authorized card. During the supervised
          launch, run manual fees only if explicitly approved.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <a
          href="/settings/services"
          className={buttonClasses()}
        >
          Review services
        </a>
        <a
          href="/settings/forms/cancellation-policy"
          className={buttonClasses()}
        >
          Edit cancellation / no-show policy
        </a>
        <a
          href="mailto:support@hone.care?subject=Card-on-file%20questions"
          className={buttonClasses()}
        >
          Contact support
        </a>
      </div>
    </Panel>
  );
}
