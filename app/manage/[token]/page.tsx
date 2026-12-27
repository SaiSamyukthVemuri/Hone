import type { Metadata } from "next";
import Link from "next/link";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { StudioClockProvider } from "@/components/studio-clock";
import { studioClockTable } from "@/lib/booking/studio-clock-table";
import { PublicPolicyReminderCard } from "@/app/_components/PublicPolicyReminderCard";
import { FREE_CONSULT_WAITLIST_ONLY_HEADLINE } from "@/lib/booking/free-consult-reschedule-policy";
import { fetchAppointmentForManageAction } from "./actions";
import { StudioLinkHeader } from "@/components/sms/StudioLinkHeader";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};


export default async function ManageAppointmentPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const result = await fetchAppointmentForManageAction(token);
  const textingName = (result.ok ? result.summary.textingName : result.textingName) ?? null;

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
              {textingName && <StudioLinkHeader studioName={textingName} purpose="appointment" />}
              <div>
                <h1
                  className="font-[var(--font-fraunces)] text-[36px] font-bold leading-tight md:text-[48px]"
                  style={{ letterSpacing: "-0.025em" }}
                >
                  Manage appointment
                </h1>
                <p className="mt-4 text-[16px] leading-relaxed text-[#0A0A0A]">
                  {result.summary.freeConsultationWaitlistOnly
                    ?
                      "Review your appointment below. You can cancel from here."
                    : "Review your appointment below. You can reschedule or cancel from here."}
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

              {result.summary.freeConsultationWaitlistOnly &&
                result.summary.rescheduleEnabled &&
                result.summary.cancellationEnabled && (
                <p className="text-[15px] leading-relaxed text-[#0A0A0A]">
                  {FREE_CONSULT_WAITLIST_ONLY_HEADLINE}. You can cancel this
                  appointment below, then join the waitlist for the next
                  available consultation.
                </p>
              )}

              {(!result.summary.rescheduleEnabled ||
                !result.summary.cancellationEnabled) && (
                <p className="text-[15px] leading-relaxed text-[#0A0A0A]">
                  {!result.summary.rescheduleEnabled &&
                  !result.summary.cancellationEnabled
                    ? `To change or cancel this appointment, please contact ${result.summary.studioName} directly.`
                    : !result.summary.rescheduleEnabled
                      ? `To change the time of this appointment, please contact ${result.summary.studioName} directly.`
                      : `To cancel this appointment, please contact ${result.summary.studioName} directly.`}
                </p>
              )}

              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                {result.summary.rescheduleEnabled &&
                  !result.summary.freeConsultationWaitlistOnly && (
                  <Link
                    href={`/reschedule/${token}`}
                    className="inline-flex min-h-12 items-center justify-center rounded-full px-7 py-3 text-center text-[15px] font-medium"
                    style={{
                      backgroundColor: "#0A0A0A",
                      color: "#FAFAF7",
                    }}
                  >
                    Reschedule appointment
                  </Link>
                )}
                {result.summary.cancellationEnabled && (
                  <Link
                    href={`/cancel/${token}`}
                    className="inline-flex min-h-12 items-center justify-center rounded-full px-7 py-3 text-center text-[15px] font-medium"
                    style={{
                      border: "1px solid #cfd0c8",
                      color: "#0A0A0A",
                    }}
                  >
                    Cancel appointment
                  </Link>
                )}
              </div>

              {result.summary.portalHref && (
              <div className="pt-2">
                <Link
                  href={result.summary.portalHref}
                  className="inline-flex items-center gap-2 text-[13px] font-medium"
                  style={{
                    color: "#0A0A0A",
                    borderBottom: "1px solid #0A0A0A",
                    paddingBottom: "2px",
                  }}
                >
                  &larr; Back to client portal
                </Link>
              </div>
              )}
            </StudioClockProvider>
          ) : result.code === "manage_disabled" ? (
            <>
            {textingName && <StudioLinkHeader studioName={textingName} purpose="appointment" />}
            <UnavailableMessage
              eyebrow="Manage appointment"
              headline="Appointments are managed by the studio."
              body={result.error}
            />
            </>
          ) : (
            <UnavailableMessage
              eyebrow="Manage appointment"
              headline="This manage link can't be used right now."
              body="If you already changed this appointment, cancelled it, or the appointment has passed, no action is needed. You can contact the studio if you still need help."
            />
          )}
        </div>
      </section>
      <MarketingFooter variant={textingName ? "studio-link" : "default"} />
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
        className="flex-none text-[13px] font-medium sm:w-20"
        style={{ color: "#6B6B6B" }}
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
