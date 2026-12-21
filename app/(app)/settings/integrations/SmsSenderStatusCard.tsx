import type { SenderStatusView } from "@/lib/sms/sender-status";
import type { OwnerTextingProjection } from "@/lib/sms/owner-texting-state";


const TONE_CLASSES: Record<SenderStatusView["tone"], string> = {
  none: "border-neutral-300 dark:border-neutral-700",
  working: "border-blue-300 dark:border-blue-800",
  live: "border-emerald-300 dark:border-emerald-800",
  attention: "border-amber-300 dark:border-amber-800",
  retired: "border-neutral-300 dark:border-neutral-700",
  unknown: "border-neutral-300 dark:border-neutral-700",
};

const TONE_LABEL: Record<SenderStatusView["tone"], string> = {
  none: "Not configured",
  working: "In progress",
  live: "Number connected",
  attention: "Needs attention",
  retired: "Released",
  unknown: "Unavailable",
};

export function SmsSenderStatusCard({ view, owner }: { view: SenderStatusView; owner?: OwnerTextingProjection }) {
  return (
    <div
      data-testid="sms-sender-status"
      data-sender-status={view.status ?? view.tone}
      data-sender-tone={view.tone}
      data-sender-error-code={view.errorCode ?? undefined}
      className={`rounded-lg border p-5 ${TONE_CLASSES[view.tone]}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Text messages (SMS)</h3>
        <span className="text-xs font-medium text-neutral-500">
          {TONE_LABEL[view.tone]}
        </span>
      </div>

      {owner ? (
        <div data-testid="sms-owner-state" data-owner-state={owner.state} className="mt-2">
          <p className="text-sm font-semibold">{owner.label}</p>
          <p className="text-sm">{owner.instruction}</p>
        </div>
      ) : null}

      <p className="mt-2 text-sm font-medium">{view.headline}</p>
      <p className="mt-1 text-sm text-neutral-500">{view.detail}</p>

      {view.phoneNumber ? (
        <dl className="mt-3 text-sm">
          <dt className="text-neutral-500">Number</dt>
          <dd className="font-medium tabular-nums" data-testid="sms-sender-number">
            {view.phoneNumber}
          </dd>
        </dl>
      ) : null}

      {view.errorCode && view.status !== "error" ? (
        <p className="mt-3 text-xs text-neutral-500">
          Reported reason:{" "}
          <code data-testid="sms-sender-error-code">{view.errorCode}</code>
        </p>
      ) : null}

      {view.recovery === "support" && view.status !== "error" ? (
        <p className="mt-3 text-xs text-neutral-500" data-testid="sms-sender-support">
          Contact Hone support about this number.
        </p>
      ) : null}
    </div>
  );
}
