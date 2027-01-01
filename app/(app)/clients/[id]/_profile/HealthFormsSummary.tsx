import Link from "next/link";
import { ProfileKeyValue, ProfilePanel } from "@/components/profile-panel";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import type { ConsentSummary } from "@/lib/consent/signature-status";

export type IntakeSummaryStatus = "none" | "in_progress" | "submitted" | "reviewed";

const INTAKE_LABEL: Record<IntakeSummaryStatus, string> = {
  none: "Not submitted",
  in_progress: "In progress",
  submitted: "Needs review",
  reviewed: "Reviewed",
};

const INTAKE_TONE: Record<IntakeSummaryStatus, StatusTone> = {
  none: "neutral",
  in_progress: "neutral",
  submitted: "warning",
  reviewed: "success",
};

export function HealthFormsSummary({
  clientId,
  intakeStatus,
  fitzpatrickConfirmed,
  fitzpatrickSelfReported,
  consent,
  consentUnavailable,
}: {
  clientId: string;
  intakeStatus: IntakeSummaryStatus;
  fitzpatrickConfirmed: string;
  fitzpatrickSelfReported: string;
  consent: ConsentSummary;
  consentUnavailable: boolean;
}) {
  const consentLabel = consentUnavailable
    ? "Unavailable"
    : consent.total === 0
      ? "Not configured"
      : consent.needsAttention === 0
        ? `All ${consent.total} up to date`
        : `${consent.needsAttention} of ${consent.total} need attention`;
  return (
    <ProfilePanel side testId="profile-health-forms-summary" title="Health & forms">
      <dl className="flex flex-col gap-2.5">
        <ProfileKeyValue label="Intake">
          <StatusPill tone={INTAKE_TONE[intakeStatus]}>{INTAKE_LABEL[intakeStatus]}</StatusPill>
        </ProfileKeyValue>
        <ProfileKeyValue label="Fitzpatrick · confirmed">{fitzpatrickConfirmed}</ProfileKeyValue>
        <ProfileKeyValue label="Fitzpatrick · self-reported">{fitzpatrickSelfReported}</ProfileKeyValue>
        <ProfileKeyValue label="Consent forms">{consentLabel}</ProfileKeyValue>
      </dl>
      <div className="mt-3 border-t border-line pt-1">
        <Link href={`/clients/${clientId}?tab=health`} className="inline-flex min-h-[44px] items-center gap-1 text-[13px] font-medium text-fg hover:underline">
          View health &amp; forms <span aria-hidden>›</span>
        </Link>
      </div>
    </ProfilePanel>
  );
}
