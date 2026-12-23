import type { Metadata } from "next";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { StudioClockProvider } from "@/components/studio-clock";
import { studioClockTable } from "@/lib/booking/studio-clock-table";
import { PublicPolicyReminderCard } from "@/app/_components/PublicPolicyReminderCard";
import {
  buildPolicySnapshot,
  hasAnyPolicy,
} from "@/lib/booking/policy-acknowledgement";
import {
  FREE_CONSULT_WAITLIST_ONLY_CANCEL_HEADING,
  FREE_CONSULT_WAITLIST_ONLY_CANCEL_WARNING,
} from "@/lib/booking/free-consult-reschedule-policy";
import { fetchAppointmentForCancelAction } from "./actions";
import { CancelForm } from "./CancelForm";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function CancelAppointmentPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const result = await fetchAppointmentForCancelAction(token);

  return (
    <main
      style={{
        backgroundColor: PALETTE.bg,
        color: PALETTE.ink,
        fontFeatureSettings: '"cv11"',
      }}
      className="min-h-screen font-[var(--font-inter)]"
    >
      <section className="px-6 py-20 md:px-12 lg:px-16">
        <div className="mx-auto max-w-[640px] flex flex-col gap-10">
          {result.ok ? (
            <StudioClockProvider clock={studioClockTable(result.summary.studioTimezone)}>
              <div>
                <h1
                  className="font-[var(--font-fraunces)] text-[36px] font-bold leading-tight md:text-[48px]"
                  style={{ letterSpacing: "-0.025em" }}
                >
                  Cancel appointment
                </h1>
                <p className="mt-4 text-[16px] leading-relaxed text-[#0A0A0A]">
                  If you cancel, the studio will be notified.
                </p>
              </div>

              <dl
                className="flex flex-col gap-3 p-6"
                style={{
                  backgroundColor: "#FAFAF7",
                  border: "1px solid #E5E2D9",
                }}
              >
                <SummaryRow label="Service">
                  {result.summary.serviceName}
                </SummaryRow>
                <SummaryRow label="When">
                  <FormattedDateTime iso={result.summary.startsAt} timeZone={result.summary.studioTimezone} />
                </SummaryRow>
                <SummaryRow label="Where">
                  {result.summary.studioName}
                </SummaryRow>
              </dl>

              <PublicPolicyReminderCard
                cancellationPolicyText={result.summary.cancellationPolicyText}
                noShowPolicyText={result.summary.noShowPolicyText}
                studioName={result.summary.studioName}
              />

              {result.summary.freeConsultationWaitlistOnly && (
                <div
                  className="flex flex-col gap-2 p-6"
                  style={{
                    backgroundColor: "#FAFAF7",
                    border: "1px solid #E5E2D9",
                  }}
                >
                  <h2
                    className="font-[var(--font-fraunces)] text-[20px] font-bold leading-tight"
                    style={{ letterSpacing: "-0.02em" }}
                  >
                    {FREE_CONSULT_WAITLIST_ONLY_CANCEL_HEADING}
                  </h2>
                  <p className="text-[15px] leading-relaxed text-[#0A0A0A]">
                    {FREE_CONSULT_WAITLIST_ONLY_CANCEL_WARNING}
                  </p>
                </div>
              )}

              <CancelForm
                token={token}
                presentedPolicyHash={
                  buildPolicySnapshot({
                    cancellationPolicyText:
                      result.summary.cancellationPolicyText,
                    noShowPolicyText: result.summary.noShowPolicyText,
                  }).policySnapshotHash
                }
                requiresAcknowledgement={hasAnyPolicy({
                  cancellationPolicyText:
                    result.summary.cancellationPolicyText,
                  noShowPolicyText: result.summary.noShowPolicyText,
                })}
                freeConsultationWaitlistOnly={
                  result.summary.freeConsultationWaitlistOnly
                }
                waitlistBookingSlug={result.summary.waitlistBookingSlug}
                rescheduleEnabled={result.summary.rescheduleEnabled}
                portalHref={result.summary.portalHref}
              />
            </StudioClockProvider>
          ) : result.code === "cancellation_disabled" ? (
            <UnavailableMessage
              eyebrow="Cancel appointment"
              headline="Online cancellation isn't available."
              body={result.error}
            />
          ) : (
            <UnavailableMessage
              eyebrow="Cancel appointment"
              headline="This cancellation link can't be used right now."
              body="If you already cancelled, rescheduled, or the appointment has passed, no action is needed. You can contact the studio if you still need help."
            />
          )}
        </div>
      </section>
      <MarketingFooter />
    </main>
  );
}

function SummaryRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
      <dt
        className="flex-none text-[11px] font-medium uppercase sm:w-20"
        style={{ letterSpacing: "0.18em", color: "#6B6B6B" }}
      >
        {label}
      </dt>
      <dd className="text-[15px] text-[#0A0A0A]">{children}</dd>
    </div>
  );
}

function UnavailableMessage({
  eyebrow,
  headline,
  body,
}: {
  eyebrow: string;
  headline: string;
  body: string;
}) {
  return (
    <div>
      <EyebrowCaption>{eyebrow}</EyebrowCaption>
      <h1
        className="font-[var(--font-fraunces)] mt-8 text-[28px] font-bold leading-tight md:text-[36px]"
        style={{ letterSpacing: "-0.02em" }}
      >
        {headline}
      </h1>
      <p className="mt-4 text-[16px] leading-relaxed text-[#0A0A0A]">{body}</p>
    </div>
  );
}
