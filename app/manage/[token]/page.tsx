import type { Metadata } from "next";
import Link from "next/link";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { CLIENT_PRIMARY, CLIENT_SECONDARY, VisitFact, VisitFacts } from "@/components/booking/client-visit";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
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
      <section className="px-6 py-10 md:px-12 md:py-20 lg:px-16">
        <div className="mx-auto max-w-[640px] flex flex-col gap-6">
          {result.ok ? (
            <StudioClockProvider clock={studioClockTable(result.summary.studioTimezone)}>
              {textingName && <StudioLinkHeader studioName={textingName} purpose="appointment" />}
              <div>
                <h1
                  className="font-[var(--font-fraunces)] text-[30px] font-bold leading-tight md:text-[40px]"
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

              <VisitFacts>
                <VisitFact label="When" lead>
                  <FormattedDateTime iso={result.summary.startsAt} format="visit" timeZone={result.summary.studioTimezone} />
                </VisitFact>
                <VisitFact label="Service">{result.summary.serviceName}</VisitFact>
                <VisitFact label="Where">{result.summary.studioName}</VisitFact>
              </VisitFacts>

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
                    className={CLIENT_PRIMARY}
                  >
                    Reschedule appointment
                  </Link>
                )}
                {result.summary.cancellationEnabled && (
                  <Link
                    href={`/cancel/${token}`}
                    className={CLIENT_SECONDARY}
                  >
                    Cancel appointment
                  </Link>
                )}
              </div>

              {result.summary.portalHref && (
              <div className="pt-2">
                <Link
                  href={result.summary.portalHref}
                  className={cx("inline-flex min-h-11 items-center gap-2 rounded-sm text-[14px] font-medium underline underline-offset-4", FOCUS_RING)}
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
