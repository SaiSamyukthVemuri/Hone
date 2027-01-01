import { buildPostcareEmail } from "@/lib/email/templates/postcare";
import { emailBookingReference } from "@/lib/email/booking-reference";
import { PostcareSendButton } from "@/app/(app)/calendar/PostcareSendButton";
import { VisitAftercareControl } from "@/components/appointment/visit-aftercare-control";
import type { VisitAftercareView } from "@/lib/postcare/visit-aftercare";

export function PostcareSection(props: {
  appointmentId: string;
  studioName: string;
  studioEmail: string | null;
  studioTimezone: string;
  aftercareText: string | null;
  warningSignsText: string | null;
  productRecommendationsText: string | null;
  reviewUrl: string | null;
  reviewPromptText: string | null;
  clientName: string;
  serviceName: string | null;
  serviceModality: string | null;
  startsAt: string;
  practitionerName: string | null;
  postcareEmailSentAt: string | null;
  postcareEmailSendAttempts: number;
  postcareEmailClaimedAt: string | null;
  postcareEmailFailedAt: string | null;
  isOwner: boolean;
  clientEmail?: string | null;
  appointmentStatus: string | null;
  visit?: VisitAftercareView | null;
}) {
  const preview = buildPostcareEmail({
    clientName: props.clientName,
    studioName: props.studioName,
    studioEmail: props.studioEmail,
    practitionerName: props.practitionerName,
    serviceName: props.serviceName,
    startsAt: props.startsAt ? new Date(props.startsAt) : null,
    timezone: props.studioTimezone,
    aftercareText: props.aftercareText,
    warningSignsText: props.warningSignsText,
    productRecommendationsText: props.productRecommendationsText,
    reviewUrl: props.reviewUrl,
    reviewPromptText: props.reviewPromptText,
    bookingReference: emailBookingReference(props.appointmentId),
  });

  const aftercareConfigured =
    !!props.aftercareText && props.aftercareText.trim().length > 0;
  const hasClientEmail =
    props.clientEmail === undefined ||
    (!!props.clientEmail && props.clientEmail.trim().length > 0);
  const isConsultation = props.serviceModality === "consultation";

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
      <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
        Postcare email
      </h2>
      {isConsultation && (
        <p className="text-sm text-neutral-700 dark:text-neutral-300">
          Consultations sometimes include a short electrolysis test
          treatment. Send postcare only if treatment was performed.
        </p>
      )}
      {hasClientEmail && props.visit?.editable && !props.postcareEmailSentAt && (
        <VisitAftercareControl appointmentId={props.appointmentId} view={isConsultation ? { ...props.visit, autoSend: false } : props.visit} completed={props.appointmentStatus === "completed"} />
      )}
      {!hasClientEmail ? (
        <p
          data-testid="postcare-no-client-email"
          className="text-sm text-neutral-700 dark:text-neutral-300"
        >
          Postcare unavailable: no client email
        </p>
      ) : aftercareConfigured && props.appointmentStatus !== "completed" ? (
        <p
          data-testid="postcare-not-completed"
          className="text-sm text-neutral-700 dark:text-neutral-300"
        >
          Available after the appointment is completed.
        </p>
      ) : aftercareConfigured ? (
        <>
          <p className="text-xs text-neutral-500">
            {isConsultation
              ? "Preview the email before sending. You'll confirm that treatment was performed in the next step."
              : "Send the client your studio's aftercare information. Preview the email before sending."}
          </p>
          <PostcareSendButton
            appointmentId={props.appointmentId}
            alreadySentAt={props.postcareEmailSentAt}
            failedAt={props.postcareEmailFailedAt}
            sending={
              !!(
                props.postcareEmailClaimedAt &&
                !props.postcareEmailSentAt &&
                !props.postcareEmailFailedAt &&
                Date.now() - new Date(props.postcareEmailClaimedAt).getTime() <
                  5 * 60_000
              )
            }
            sendAttempts={props.postcareEmailSendAttempts}
            previewText={preview.preview}
            requiresConsultationConfirmation={isConsultation}
          />
        </>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-neutral-700 dark:text-neutral-300">
            Postcare email is not configured yet.
          </p>
          {props.isOwner ? (
            <a
              href="/settings/forms/postcare"
              className="self-start rounded-md border border-neutral-300 px-3 py-2 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
            >
              Configure postcare
            </a>
          ) : (
            <p className="text-xs text-neutral-500">
              Ask the studio owner to configure postcare instructions.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
