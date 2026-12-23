import type { Metadata } from "next";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { StudioClockProvider } from "@/components/studio-clock";
import { studioClockTable } from "@/lib/booking/studio-clock-table";
import { PublicPolicyReminderCard } from "@/app/_components/PublicPolicyReminderCard";
import { hasAnyPolicy } from "@/lib/booking/policy-acknowledgement";
import { CLIENT_RESCHEDULE_DISABLED_CODE } from "@/lib/booking/client-self-service-policy";
import {
  FREE_CONSULT_WAITLIST_ONLY_BODY,
  FREE_CONSULT_WAITLIST_ONLY_CODE,
  FREE_CONSULT_WAITLIST_ONLY_EYEBROW,
  FREE_CONSULT_WAITLIST_ONLY_HEADLINE,
} from "@/lib/booking/free-consult-reschedule-policy";
import { fetchAppointmentForRescheduleAction } from "./actions";
import { RescheduleForm } from "./RescheduleForm";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function ReschedulePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const result = await fetchAppointmentForRescheduleAction(token);

  const isReschedulable =
    result.ok &&
    result.summary.status === "confirmed" &&
    new Date(result.summary.startsAt).getTime() > Date.now();

  const waitlistOnly =
    !result.ok && result.code === FREE_CONSULT_WAITLIST_ONLY_CODE;
  const rescheduleDisabled =
    !result.ok && result.code === CLIENT_RESCHEDULE_DISABLED_CODE;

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
        <div className="mx-auto max-w-[760px] flex flex-col gap-10">
          {isReschedulable && result.ok ? (
            <StudioClockProvider clock={studioClockTable(result.summary.studioTimezone)}>
              <div className="flex flex-col gap-6">
                <a
                  href={`/manage/${encodeURIComponent(token)}`}
                  className="inline-flex min-h-11 w-fit items-center gap-2 text-[14px] font-medium text-[#0A0A0A] underline underline-offset-4"
                >
                  <span aria-hidden="true">←</span> Back
                </a>
                <h1
                  className="font-[var(--font-fraunces)] text-[36px] font-bold leading-tight md:text-[48px]"
                  style={{ letterSpacing: "-0.025em" }}
                >
                  Reschedule appointment
                </h1>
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
                <SummaryRow label="Currently">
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

              <RescheduleForm
                token={token}
                durationMinutes={result.summary.durationMinutes}
                studioTimezone={result.summary.studioTimezone}
                studioPublicBookingHorizonMonths={
                  result.summary.studioPublicBookingHorizonMonths
                }
                requiresAcknowledgement={hasAnyPolicy({
                  cancellationPolicyText:
                    result.summary.cancellationPolicyText,
                  noShowPolicyText: result.summary.noShowPolicyText,
                })}
                presentedPolicyHash={result.summary.presentedPolicyHash}
              />
            </StudioClockProvider>
          ) : rescheduleDisabled && !result.ok ? (
            <div>
              <EyebrowCaption>Reschedule appointment</EyebrowCaption>
              <h1
                className="font-[var(--font-fraunces)] mt-8 text-[28px] font-bold leading-tight md:text-[36px]"
                style={{ letterSpacing: "-0.02em" }}
              >
                Online rescheduling isn&rsquo;t available.
              </h1>
              <p className="mt-4 text-[16px] leading-relaxed text-[#0A0A0A]">
                {result.error}
              </p>
            </div>
          ) : waitlistOnly ? (
            <div>
              <EyebrowCaption>
                {FREE_CONSULT_WAITLIST_ONLY_EYEBROW}
              </EyebrowCaption>
              <h1
                className="font-[var(--font-fraunces)] mt-8 text-[28px] font-bold leading-tight md:text-[36px]"
                style={{ letterSpacing: "-0.02em" }}
              >
                {FREE_CONSULT_WAITLIST_ONLY_HEADLINE}
              </h1>
              <p className="mt-4 text-[16px] leading-relaxed text-[#0A0A0A]">
                {FREE_CONSULT_WAITLIST_ONLY_BODY}
              </p>

              <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:items-center">
                <a
                  href={`/cancel/${encodeURIComponent(token)}`}
                  className="px-8 py-4 text-center text-[14px] font-medium uppercase"
                  style={{
                    backgroundColor: "#0A0A0A",
                    color: "#FAFAF7",
                    letterSpacing: "0.1em",
                  }}
                >
                  Cancel appointment
                </a>
                <a
                  href={`/manage/${encodeURIComponent(token)}`}
                  className="px-8 py-4 text-center text-[14px] font-medium uppercase"
                  style={{
                    border: "1px solid #0A0A0A",
                    color: "#0A0A0A",
                    letterSpacing: "0.1em",
                  }}
                >
                  Keep my appointment
                </a>
              </div>
            </div>
          ) : (
            <UnavailableMessage
              eyebrow="Reschedule appointment"
              headline="This reschedule link can't be used right now."
              body="If you already changed this appointment, cancelled it, or the appointment has passed, no action is needed. You can contact the studio if you still need help."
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
        className="flex-none text-[11px] font-medium uppercase sm:w-24"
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
