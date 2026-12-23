import { Suspense, type ReactNode } from "react";
import { PortalProfile } from "./PortalProfile";
import { PortalNotifications } from "./PortalNotifications";
import { PortalOpenHoldNotice } from "./PortalOpenHoldNotice";
import { PortalDocuments } from "./PortalDocuments";
import { getRecentPortalVisits } from "@/lib/portal/visit-history";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PortalReviewedForm } from "./PortalReviewedForm";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { PortalHomeLayout } from "./PortalHomeLayout";
import { PortalIdentityUnavailable } from "./PortalIdentityUnavailable";
import { matchesAppointmentReturn } from "@/lib/portal/appointment-return";
import { PortalSwitchAccount } from "./PortalSwitchAccount";
import { getStudioBySlug } from "@/lib/booking/queries";
import { AppointmentReadFailure } from "./AppointmentReadFailure";
import { getPublishedPortalPresentation } from "@/lib/portal/presentation-server";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { StudioClockProvider } from "@/components/studio-clock";
import { studioClockTable } from "@/lib/booking/studio-clock-table";
import { MarkdownLiteBlock } from "@/app/_components/MarkdownLiteBlock";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { PortalRebookCard } from "./PortalRebookCard";
import { horizonRangeInStudioTz } from "@/lib/booking/horizon";
import { todayInTz } from "@/lib/booking/tz";
import {
  getPortalBookableServices,
  getPortalBookingReadiness,
  getPortalBookingWindow,
  getPortalIdentity,
  getPortalIntakeStatus,
  getPortalMessagesForClient,
  getPortalRepliesForClient,
  getPortalUpcomingAppointments,
  getPortalUpcomingPreCare,
} from "@/lib/portal/queries";
import { portalLogoutAction } from "./logout/actions";
import { markPortalMessageReviewedAction } from "./portal-message-actions";
import { PortalReplyForm } from "./PortalReplyForm";
import {
  type PortalSignatureSummary,
  checkActiveConsentTemplatesForPortal,
  getLatestSignaturesByTemplateForPortal,
  getLatestIntakeResponsesForPortal,
} from "@/lib/consent/queries";
import { consentFormOutstanding, intakeConsentAcceptances } from "@/lib/consent/outstanding-forms";
import { buildConsentTemplateSnapshot } from "@/lib/consent/template-snapshot";
import { PortalConsentForms } from "./PortalConsentForms";
import { TREATMENT_CONSENT_STATUS_LABEL, treatmentConsentState } from "@/lib/consent/signature-status";
import { withRenderedTemplateHash } from "@/lib/consent/template-snapshot";
import { readActiveCardForStudioClient } from "@/lib/payment-methods/queries";
import { readCardChargeInFlight } from "@/lib/payment-methods/in-flight-charge";
import { cardBrandLabel, cardExpiry, paymentMethodsState, type CardChangeBlock } from "@/lib/portal/payment-methods-state";
import { resolveStudioPublishableKey } from "@/lib/stripe/studio-publishable-key";
import { inferStripeLivemode } from "@/lib/stripe/server";
import {
  LIVE_SAVE_CARD_NOTE,
  LIVE_SIGN_CARD_NOTE,
} from "@/lib/payments/portal-card-copy";
import { PortalPaymentMethodForm } from "./PortalPaymentMethodForm";
import { PortalCardOnFileCard } from "./PortalCardOnFileCard";

export const metadata: Metadata = { title: "Client portal", robots: { index: false, follow: false } };

type PortalSearchParams = { arrival?: string | string[]; view?: string | string[]; studio?: string | string[] };

async function readCardState(studioId: string, clientId: string) {
  const activeCard = await readActiveCardForStudioClient(studioId, clientId).catch(() => undefined);
  return { activeCard, chargeInFlight: activeCard ? await readCardChargeInFlight(studioId, clientId) : false };
}

export default async function PortalHomePage({ searchParams }: { searchParams?: Promise<PortalSearchParams> }) {
  const params = (await searchParams) ?? {};
  const studioSlug = typeof params.studio === "string" ? params.studio.trim() : "";
  const loginUrl = studioSlug ? `/portal/login?studio=${encodeURIComponent(studioSlug)}` : "/portal/login";
  const access = await requirePortalSessionForAction("Please sign in to your portal.");
  if (!access.ok) {
    if (access.code === "unavailable") return <PortalIdentityUnavailable />;
    if (params.arrival !== undefined || (params.studio !== undefined && !studioSlug)) notFound();
    redirect(loginUrl);
  }

  const { session } = access;
  if (params.arrival !== undefined && (!studioSlug || !matchesAppointmentReturn(session, params.arrival))) {
    return <PortalSwitchAccount studio={null} />;
  }
  if (params.studio !== undefined && !studioSlug) return <PortalSwitchAccount studio={null} />;
  // Security: a studio-scoped link never renders a session from another studio.
  if (studioSlug) {
    const studio = await getStudioBySlug(studioSlug).catch(() => null);
    if (!studio || studio.id !== session.studioId) {
      return <PortalSwitchAccount studio={studio?.slug ? { slug: studio.slug, name: studio.name } : null} />;
    }
  }
  const identity = await getPortalIdentity(session.studioId, session.clientId).catch(() => undefined);
  if (identity === undefined) return <PortalIdentityUnavailable />;
  if (identity === null && params.arrival !== undefined) return <PortalSwitchAccount studio={null} />;
  if (identity === null) redirect(loginUrl);

  const [
    presentation,
    upcoming,
    intake,
    preCareEntries,
    messages,
    replies,
    consentTemplatesCheck,
    signatureRead,
    recentVisits,
    intakeRead,
    { activeCard, chargeInFlight },
    publishableKeyResolution,
    rebookServices,
    bookingWindow,
    rebookBookable,
  ] = await Promise.all([
    getPublishedPortalPresentation(session.studioId),
    getPortalUpcomingAppointments(session.studioId, session.clientId),
    getPortalIntakeStatus(session.studioId, session.clientId),
    getPortalUpcomingPreCare(session.studioId, session.clientId),
    getPortalMessagesForClient(session.studioId, session.clientId),
    getPortalRepliesForClient(session.studioId, session.clientId),
    checkActiveConsentTemplatesForPortal(session.studioId).catch(() => ({ status: "unavailable" as const })),
    getLatestSignaturesByTemplateForPortal(
      session.studioId,
      session.clientId,
    ).catch(() => null),
    getRecentPortalVisits(session.studioId, session.clientId),
    getLatestIntakeResponsesForPortal(session.studioId, session.clientId).catch(() => null),
    readCardState(session.studioId, session.clientId),
    resolveStudioPublishableKey(session.studioId),
    getPortalBookableServices(session.studioId, session.clientId),
    getPortalBookingWindow(session.studioId),
    getPortalBookingReadiness(session.studioId),
  ]);
  const consentFormsUnavailable =
    consentTemplatesCheck.status === "unavailable" || signatureRead == null || intakeRead == null;
  const consentSignaturesByTemplate = signatureRead ?? new Map<string, PortalSignatureSummary>();
  const consentTemplates = consentTemplatesCheck.status === "ok" && signatureRead != null && intakeRead != null
    ? consentTemplatesCheck.templates.map((template) => ({
        ...template,
        treatmentState: template.form_type === "treatment_consent"
          ? treatmentConsentState(template, consentSignaturesByTemplate.get(template.id))
          : undefined,
      })) : [];
  const outstandingInput = {
    signatures: [...consentSignaturesByTemplate.values()],
    intakeConsents: intakeConsentAcceptances(intakeRead?.responses ?? null),
  };
  const outstandingById = new Map(
    consentTemplates.map((t) => [
      t.id,
      consentFormOutstanding(
        { ...t, templateHash: buildConsentTemplateSnapshot({ title: t.title, body: t.body, version: t.version }).templateHash },
        outstandingInput,
      ),
    ]),
  );
  const unsignedConsentTemplates = consentTemplates.filter((t) => outstandingById.get(t.id) === true);
  const signedConsentTemplates = consentTemplates.filter((t) => outstandingById.get(t.id) === false);

  const cardAuthTemplate =
    consentTemplates.find((t) => t.form_type === "card_authorization") ??
    null;
  const cardAuthSignatureSummary =
    cardAuthTemplate != null
      ? consentSignaturesByTemplate.get(cardAuthTemplate.id) ?? null
      : null;
  const cardAuthSignedCurrent =
    cardAuthTemplate != null &&
    cardAuthSignatureSummary != null &&
    cardAuthSignatureSummary.template_version === cardAuthTemplate.version;
  const cardAuthOutOfDate =
    cardAuthTemplate != null &&
    cardAuthSignatureSummary != null &&
    cardAuthSignatureSummary.template_version !== cardAuthTemplate.version;
  const stripeLivemode = inferStripeLivemode();
  const repliesByMessageId = new Map<string, typeof replies>();
  for (const r of replies) {
    const list = repliesByMessageId.get(r.message_id) ?? [];
    list.push(r);
    repliesByMessageId.set(r.message_id, list);
  }

  const { client, studio } = identity;

  const postcareSections: ReadonlyArray<{
    heading: string;
    text: string;
  }> = [
    {
      heading: "Aftercare",
      text: studio.postcareAftercareText ?? "",
    },
    {
      heading: "Warning signs",
      text: studio.postcareWarningSignsText ?? "",
    },
    {
      heading: "Product recommendations",
      text: studio.postcareProductRecommendationsText ?? "",
    },
  ].filter((s) => s.text.trim().length > 0);

  const hasPreCare = preCareEntries.length > 0;
  const hasPostcare = postcareSections.length > 0;
  const showCareSection = hasPreCare || hasPostcare;

  const contactEmail = studio.postcareContactEmail?.trim() || null;
  const contactSubject = `Question about my ${studio.name} appointment`;
  const contactHref = contactEmail
    ? `mailto:${contactEmail}?subject=${encodeURIComponent(contactSubject)}`
    : null;

  const unreviewedMessages = messages.filter(
    (m) => m.client_reviewed_at == null,
  );
  const reviewedMessages = messages.filter(
    (m) => m.client_reviewed_at != null,
  );
  const hasIntakeAction = intake.kind === "outstanding";
  const hasUnsignedForms = unsignedConsentTemplates.length > 0;
  const hasUnreviewedMessages = unreviewedMessages.length > 0;
  const showAddCardInNeedsYou =
    cardAuthTemplate != null &&
    cardAuthSignedCurrent &&
    activeCard === null &&
    publishableKeyResolution.ok;
  const showCardAuthorizationNeeded =
    cardAuthTemplate != null &&
    cardAuthSignatureSummary == null &&
    activeCard === null;
  const showCardAuthorizationOutOfDate =
    cardAuthOutOfDate && activeCard === null;
  const hasCardTask = showAddCardInNeedsYou || showCardAuthorizationNeeded || showCardAuthorizationOutOfDate;
  const hasNeedsYou =
    hasIntakeAction
    || hasUnsignedForms
    || intake.kind === "unavailable"
    || consentFormsUnavailable
    || hasUnreviewedMessages
    || hasCardTask;

  const rebookReadFailed =
    rebookServices == null || bookingWindow == null || rebookBookable == null;
  const visitBookingHref = !rebookReadFailed && rebookBookable && rebookServices.length > 0
    ? bookingWindow.visitBookingHref : null;
  const rebookTimezone = bookingWindow?.timezone ?? studio.timezone;
  const rebookHorizon = horizonRangeInStudioTz(
    rebookTimezone,
    bookingWindow?.publicBookingHorizonMonths ?? null,
  );

  const lastServiceId = recentVisits?.find(visit => visit.status === "completed")?.serviceId;
  const repeatService = rebookServices?.find(service => service.id === lastServiceId);
  const nextAppointment = upcoming?.[0] ?? null;
  const laterAppointments = upcoming?.slice(1) ?? [];

  const classicHeader = (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <EyebrowCaption>{studio.name}</EyebrowCaption>
        <h1
          className="font-[var(--font-fraunces)] mt-8 text-[36px] font-bold leading-tight md:text-[44px]"
          style={{ letterSpacing: "-0.025em" }}
        >
          Hello, {client.firstName}.
        </h1>
      </div>
      <div className="flex flex-row items-center gap-4">
        {contactHref && (
          <a
            href={contactHref}
            className="px-5 py-2 text-[12px] font-medium uppercase"
            style={{
              border: "1px solid #0A0A0A",
              color: "#0A0A0A",
              letterSpacing: "0.1em",
            }}
          >
            Email {studio.name}
          </a>
        )}
        <form action={portalLogoutAction}>
          <button
            type="submit"
            className="text-[13px] underline"
            style={{ color: "#6B6B6B" }}
          >
            Sign out
          </button>
        </form>
      </div>
    </header>
  );

  const booking = (
    <section className="flex flex-col gap-2">
      {rebookReadFailed ? (
        <p
          data-testid="portal-rebook-unavailable"
          className="text-[13px]"
          style={{ color: "#3F3F3F" }}
        >
          We couldn&rsquo;t load booking right now. Please try again in a
          moment, or contact {studio.name}.
        </p>
      ) : !rebookBookable || rebookServices.length === 0 ? (
        <p
          data-testid="portal-rebook-no-services"
          className="text-[13px]"
          style={{ color: "#3F3F3F" }}
        >
          {studio.name} isn&rsquo;t taking online bookings at the moment.
          Please contact the studio directly.
        </p>
      ) : visitBookingHref ? (
        <Link prefetch={false} href={visitBookingHref} className="inline-flex min-h-11 w-fit items-center font-semibold underline underline-offset-4">
          Find a time
        </Link>
      ) : (
        <PortalRebookCard
          services={repeatService ? [repeatService, ...rebookServices.filter(service => service.id !== repeatService.id)] : rebookServices}
          timezone={rebookTimezone}
          minDate={todayInTz(rebookTimezone)}
          maxDate={rebookHorizon.maxDateStr}
          studioName={studio.name}
        />
      )}
    </section>
  );

  const tasks = (
    <>
      {hasNeedsYou ? (
        <section className="flex flex-col gap-5">
          <h2
            className="text-[12px] font-medium uppercase"
            style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
          >
            Needs you
          </h2>

          {hasIntakeAction && (
            <section className="flex flex-col gap-2">
              <p className="text-[15px] font-medium text-[#0A0A0A]">
                Complete intake
              </p>
              <p
                className="text-[14px] leading-relaxed"
                style={{ color: "#3F3F3F" }}
              >
                Please complete your intake before your appointment.
                Finishing it ahead of time helps {studio.name} prepare.
              </p>
              {intake.kind === "outstanding" && (
                <Link
                  href={intake.url}
                  className="self-start px-5 py-2 text-[12px] font-medium uppercase"
                  style={{
                    backgroundColor: "#0A0A0A",
                    color: "#FAFAF7",
                    letterSpacing: "0.1em",
                  }}
                >
                  Open intake form
                </Link>
              )}
            </section>
          )}

          {intake.kind === "unavailable" && (
            <p role="status">We couldn’t check your intake just now. Reload the page to try again.</p>
          )}

          {consentFormsUnavailable && (
            <p role="status" data-testid="portal-forms-unavailable" className="text-[13px] text-[#6B6B6B]">
              We couldn’t check for forms just now. Please reload this page to try again.
            </p>
          )}

          {hasUnsignedForms && (
            <section
              id="forms-to-sign"
              className="flex flex-col gap-2 scroll-mt-20"
            >
              <p className="text-[15px] font-medium text-[#0A0A0A]">
                Review and sign forms
              </p>
              <PortalConsentForms
                templates={unsignedConsentTemplates.map(
                  withRenderedTemplateHash,
                )}
              />
            </section>
          )}

          {hasUnreviewedMessages && (
            <section className="flex flex-col gap-3">
              <p className="text-[15px] font-medium text-[#0A0A0A]">
                Messages from {studio.name}
              </p>
              <ul className="flex flex-col gap-3">
                {unreviewedMessages.map((m) => {
                  const messageReplies =
                    repliesByMessageId.get(m.id) ?? [];
                  return (
                    <li key={m.id}>
                      <article
                        className="flex flex-col gap-3 p-5"
                        style={{
                          backgroundColor: "#FFFFFF",
                          border: "1px solid #0A0A0A",
                        }}
                      >
                        <header className="flex flex-wrap items-baseline justify-between gap-2">
                          <p className="text-[15px] font-medium text-[#0A0A0A]">
                            {m.subject}
                          </p>
                          <p
                            className="text-[12px]"
                            style={{ color: "#6B6B6B" }}
                          >
                            <FormattedDateTime iso={m.published_at} />
                          </p>
                        </header>
                        <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-[#0A0A0A]">
                          {m.body}
                        </p>
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <PortalReviewedForm action={markPortalMessageReviewedAction} messageId={m.id} />
                        </div>

                        {messageReplies.length > 0 && (
                          <ul
                            className="flex flex-col gap-2 border-t pt-3"
                            style={{ borderColor: "#E5E2D9" }}
                          >
                            {messageReplies.map((r) => (
                              <li
                                key={r.id}
                                className="flex flex-col gap-1 p-3"
                                style={{
                                  backgroundColor: "#F4F1EA",
                                  border: "1px solid #E5E2D9",
                                }}
                              >
                                <p
                                  className="text-[11px] font-medium uppercase"
                                  style={{
                                    letterSpacing: "0.18em",
                                    color: "#6B6B6B",
                                  }}
                                >
                                  Your reply
                                  {" · "}
                                  <FormattedDateTime iso={r.created_at} />
                                </p>
                                <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-[#0A0A0A]">
                                  {r.body}
                                </p>
                              </li>
                            ))}
                          </ul>
                        )}

                        <PortalReplyForm
                          messageId={m.id}
                          studioName={studio.name}
                          replyCount={messageReplies.length}
                        />
                      </article>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {showCardAuthorizationNeeded && (
            <section id="portal-card-task" className="flex flex-col gap-3">
              <p className="text-[15px] font-medium text-[#0A0A0A]">
                Card authorization needed before adding a card
              </p>
              <p
                className="text-[14px] leading-relaxed"
                style={{ color: "#3F3F3F" }}
              >
                Before you can add a card on file, please review and sign the card authorization form above.
              </p>
              <p
                className="text-[14px] leading-relaxed"
                style={{ color: "#3F3F3F" }}
              >
                Once that form is signed, the secure card form will appear here.{" "}
                {stripeLivemode
                  ? LIVE_SAVE_CARD_NOTE
                  : "No charge will be made when you add a card."}
              </p>
              <a
                href="#forms-to-sign"
                className="self-start text-[12px] font-medium uppercase"
                style={{
                  backgroundColor: "#0A0A0A",
                  color: "#FAFAF7",
                  letterSpacing: "0.1em",
                  padding: "10px 20px",
                }}
              >
                Review card authorization
              </a>
            </section>
          )}

          {showCardAuthorizationOutOfDate && (
            <section id="portal-card-task" className="flex flex-col gap-3">
              <p className="text-[15px] font-medium text-[#0A0A0A]">
                Card authorization was updated
              </p>
              <p
                className="text-[14px] leading-relaxed"
                style={{ color: "#3F3F3F" }}
              >
                The studio updated the card-on-file authorization. To keep using a card on file, please review and sign the new version.
              </p>
              <p
                className="text-[14px] leading-relaxed"
                style={{ color: "#3F3F3F" }}
              >
                Until you sign the new version, no new card can be added on file.{" "}
                {stripeLivemode
                  ? LIVE_SIGN_CARD_NOTE
                  : "No charge will be made when you sign or when you add a card."}
              </p>
              <a
                href="#forms-to-sign"
                className="self-start text-[12px] font-medium uppercase"
                style={{
                  backgroundColor: "#0A0A0A",
                  color: "#FAFAF7",
                  letterSpacing: "0.1em",
                  padding: "10px 20px",
                }}
              >
                Review updated authorization
              </a>
            </section>
          )}

          {showAddCardInNeedsYou && publishableKeyResolution.ok && (
            <section id="portal-card-task" className="flex flex-col gap-2">
              <p className="text-[15px] font-medium text-[#0A0A0A]">
                Add payment method
              </p>
              <p
                className="text-[14px] leading-relaxed"
                style={{ color: "#3F3F3F" }}
              >
                You have signed card authorization. You can now add a card on file.{" "}
                {stripeLivemode
                  ? LIVE_SAVE_CARD_NOTE
                  : "No charge will be made when you add a card."}
              </p>
              <a
                data-portal-nav
                href="/portal?view=payments#portal-payment"
                className="self-start text-[12px] font-medium uppercase"
                style={{
                  backgroundColor: "#0A0A0A",
                  color: "#FAFAF7",
                  letterSpacing: "0.1em",
                  padding: "10px 20px",
                }}
              >
                Add card in Payment methods
              </a>
            </section>
          )}
        </section>
      ) : (
        <p
          className="text-[14px]"
          style={{ color: "#6B6B6B" }}
        >
          You&rsquo;re all caught up.
        </p>
      )}
    </>
  );

  const classicAppointments = (
    <section className="flex flex-col gap-2">
      <h2
        className="text-[12px] font-medium uppercase"
        style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
      >
        Appointments
      </h2>
      <section className="flex flex-col gap-2">
        <h3
          className="text-[11px] font-medium uppercase"
          style={{ letterSpacing: "0.18em", color: "#6B6B6B" }}
        >
          Next appointment
        </h3>
        {upcoming === null ? (
            <AppointmentReadFailure />
          ) : nextAppointment == null ? (
          <p className="text-[15px] leading-relaxed text-[#0A0A0A]">
            No upcoming appointments
          </p>
        ) : (
          <>
            <div
              data-portal-appointment-id={nextAppointment.id}
              className="flex flex-col gap-2 p-6 sm:flex-row sm:items-baseline sm:justify-between"
              style={{
                backgroundColor: "#FAFAF7",
                border: "1px solid #E5E2D9",
              }}
            >
              <div className="flex flex-col gap-1 min-w-0">
                <p className="text-[15px] font-medium text-[#0A0A0A]">
                  {nextAppointment.serviceName}
                  <span style={{ color: "#6B6B6B" }}>
                    {" · "}
                    {nextAppointment.durationMinutes} min
                  </span>
                </p>
                <p
                  className="text-[14px]"
                  style={{ color: "#3F3F3F" }}
                >
                  <time dateTime={nextAppointment.startsAt}><FormattedDateTime iso={nextAppointment.startsAt} timeZone={studio.timezone} /></time>
                </p>
              </div>
              {nextAppointment.manageToken && (
                <Link
                  href={`/manage/${nextAppointment.manageToken}`}
                  className="self-start px-5 py-2 text-[12px] font-medium uppercase"
                  style={{
                    border: "1px solid #0A0A0A",
                    color: "#0A0A0A",
                    letterSpacing: "0.1em",
                  }}
                >
                  Manage
                </Link>
              )}
            </div>
            {laterAppointments.length > 0 && (
              <details className="text-[13px]">
                <summary
                  className="cursor-pointer"
                  style={{ color: "#6B6B6B" }}
                >
                  View {laterAppointments.length} more upcoming
                  {laterAppointments.length === 1
                    ? " appointment"
                    : " appointments"}
                </summary>
                <ul className="mt-2 flex flex-col gap-2">
                  {laterAppointments.map((appt) => (
                    <li
                      key={appt.id}
                      data-portal-appointment-id={appt.id}
                      className="flex flex-col gap-1 p-4 sm:flex-row sm:items-baseline sm:justify-between"
                      style={{
                        backgroundColor: "#FAFAF7",
                        border: "1px solid #E5E2D9",
                      }}
                    >
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <p className="text-[14px] font-medium text-[#0A0A0A]">
                          {appt.serviceName}
                          <span style={{ color: "#6B6B6B" }}>
                            {" · "}
                            {appt.durationMinutes} min
                          </span>
                        </p>
                        <p
                          className="text-[13px]"
                          style={{ color: "#3F3F3F" }}
                        >
                          <time dateTime={appt.startsAt}><FormattedDateTime iso={appt.startsAt} timeZone={studio.timezone} /></time>
                        </p>
                      </div>
                      {appt.manageToken && (
                        <Link
                          href={`/manage/${appt.manageToken}`}
                          className="self-start text-[12px] underline"
                          style={{ color: "#0A0A0A" }}
                        >
                          Manage
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>
    </section>
  );

  const care = (
    <>
      {showCareSection && (
        <section className="flex flex-col gap-2">
          <h2
            className="text-[12px] font-medium uppercase"
            style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
          >
            Care instructions
          </h2>
          <details open className="flex flex-col gap-2">
            <summary
              className="cursor-pointer text-[11px] font-medium uppercase"
              style={{
                letterSpacing: "0.18em",
                color: "#6B6B6B",
              }}
            >
              Review these before and after your appointment.
            </summary>
            <div className="mt-3 flex flex-col gap-3">
              {hasPreCare && (
                <div
                  className="flex flex-col gap-4 p-5"
                  style={{
                    backgroundColor: "#FAFAF7",
                    border: "1px solid #E5E2D9",
                  }}
                >
                  <h4
                    className="text-[11px] font-medium uppercase"
                    style={{
                      letterSpacing: "0.18em",
                      color: "#6B6B6B",
                    }}
                  >
                    Before your appointment
                  </h4>
                  {preCareEntries.map((entry) => (
                    <div
                      key={entry.serviceName}
                      className="flex flex-col gap-1.5"
                    >
                      <p className="text-[13px] font-medium text-[#0A0A0A]">
                        {entry.serviceName}
                      </p>
                      <div className="flex flex-col gap-2">
                        <MarkdownLiteBlock
                          text={entry.preCareText}
                          keyPrefix={`precare-${entry.serviceName}`}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {hasPostcare && (
                <div
                  className="flex flex-col gap-4 p-5"
                  style={{
                    backgroundColor: "#FAFAF7",
                    border: "1px solid #E5E2D9",
                  }}
                >
                  <h4
                    className="text-[11px] font-medium uppercase"
                    style={{
                      letterSpacing: "0.18em",
                      color: "#6B6B6B",
                    }}
                  >
                    After your appointment
                  </h4>
                  {postcareSections.map((s) => (
                    <div
                      key={s.heading}
                      className="flex flex-col gap-1.5"
                    >
                      <p className="text-[13px] font-medium text-[#0A0A0A]">
                        {s.heading}
                      </p>
                      <div className="flex flex-col gap-2">
                        <MarkdownLiteBlock
                          text={s.text}
                          keyPrefix={`postcare-${s.heading}`}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </details>
        </section>
      )}
    </>
  );

  const records = (
    <>
      {reviewedMessages.length > 0 && (
        <section className="flex flex-col gap-5">
          <h2
            className="text-[12px] font-medium uppercase"
            style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
          >
            Forms and records
          </h2>

          {reviewedMessages.length > 0 && (
            <section className="flex flex-col gap-2">
              <h3
                className="text-[11px] font-medium uppercase"
              style={{ letterSpacing: "0.18em", color: "#6B6B6B" }}
            >
              Past messages
            </h3>
            <ul className="flex flex-col gap-2">
              {reviewedMessages.map((m) => (
                <li
                  key={m.id}
                  className="flex flex-col gap-1 p-4"
                  style={{
                    backgroundColor: "#FAFAF7",
                    border: "1px solid #E5E2D9",
                  }}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-[14px] font-medium text-[#0A0A0A]">
                      {m.subject}
                    </p>
                    <p
                      className="text-[12px]"
                      style={{ color: "#6B6B6B" }}
                    >
                      <FormattedDateTime iso={m.published_at} />
                    </p>
                  </div>
                  <p
                    className="text-[11px] font-medium uppercase"
                    style={{
                      letterSpacing: "0.18em",
                      color: "#6B6B6B",
                    }}
                  >
                    Reviewed
                    {m.client_reviewed_at && (
                      <>
                        {" · "}
                        <FormattedDateTime iso={m.client_reviewed_at} />
                      </>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}

        </section>
      )}
    </>
  );

  const paymentState = paymentMethodsState({
    card: activeCard,
    authorization: consentFormsUnavailable ? "unknown"
      : cardAuthTemplate == null ? "none"
      : cardAuthSignatureSummary == null ? "unsigned"
      : cardAuthOutOfDate ? "out_of_date" : "current",
    publishableKeyReady: publishableKeyResolution.ok,
    chargeInFlight,
  });
  const cardBlockedCopy: Record<CardChangeBlock, ReactNode> = {
    forms_unavailable: "We couldn’t check your card authorization. Reload this page to try again.",
    not_offered: <>{studio.name} doesn’t take cards online yet. Contact the studio with any payment questions.</>,
    sign_authorization: <>Sign the card authorization first, then add your card here.{" "}
      <a data-portal-nav className="font-medium underline underline-offset-4" href="/portal?view=records#forms-to-sign">Review card authorization</a></>,
    authorization_updated: <>{studio.name} updated its card authorization. Sign the new version to add or replace a card.{" "}
      <a data-portal-nav className="font-medium underline underline-offset-4" href="/portal?view=records#forms-to-sign">Review updated authorization</a></>,
    charge_in_progress: "A payment on this card is still processing. You can replace the card once it finishes, and it stays on file until then.",
    charge_check_failed: "We couldn’t check for a payment in progress. Reload this page to try again before replacing your card.",
    studio_not_ready: <>{studio.name} hasn’t finished setting up online card payments, so cards can’t be added or replaced here yet. Contact the studio if you need to change your card.</>,
  };
  const payment = (
    <section id="portal-payment" data-testid="portal-payment-methods" className="flex flex-col gap-3 scroll-mt-20">
      <h2 className="font-serif text-2xl text-[#0A0A0A]">Payment methods</h2>
      {paymentState.kind === "read_failed" ? (
        <p role="status">We couldn’t check your saved card. Reload this page to try again.</p>
      ) : (
        <>
          {paymentState.card ? (
            <div data-testid="portal-saved-card" className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-[#E5E2D9] bg-[#FAFAF7] px-4 py-3">
              <p className="text-[15px] font-medium text-[#0A0A0A]">
                {cardBrandLabel(paymentState.card.brand)} ending in {paymentState.card.last4}
              </p>
              <p className="text-[14px] text-[#3F3F3F]">Expires {cardExpiry(paymentState.card)}</p>
            </div>
          ) : (
            <p className="text-[14px] text-[#3F3F3F]">No card on file.</p>
          )}
          {paymentState.blocked ? (
            <p className="text-[13px] leading-relaxed text-[#3F3F3F]" data-testid="portal-card-unavailable">
              {cardBlockedCopy[paymentState.blocked]}
            </p>
          ) : publishableKeyResolution.ok && paymentState.card ? (
            <PortalCardOnFileCard
              publishableKey={publishableKeyResolution.key}
              livemode={stripeLivemode}
              studioName={studio.name}
            />
          ) : publishableKeyResolution.ok ? (
            <>
              <p className="text-[13px] leading-relaxed text-[#3F3F3F]">
                {stripeLivemode
                  ? LIVE_SAVE_CARD_NOTE
                  : "No charge will be made when you add a card."}{" "}
                Your card is stored securely by Stripe. Hone does not store your full card number.
              </p>
              <PortalPaymentMethodForm
                publishableKey={publishableKeyResolution.key}
                livemode={stripeLivemode}
                studioName={studio.name}
              />
            </>
          ) : null}
        </>
      )}
    </section>
  );

  const profile = <Suspense fallback={<p>Loading your profile…</p>}><PortalProfile session={session} /></Suspense>;
  const openHold = <Suspense fallback={null}><PortalOpenHoldNotice studioId={session.studioId} clientId={session.clientId} /></Suspense>;
  const notifications = <Suspense fallback={<p>Loading your reminders…</p>}><PortalNotifications studioId={session.studioId} clientId={session.clientId} /></Suspense>;
  const documents = (kind: "forms" | "receipts") => (
    <Suspense fallback={<p>Loading {kind}…</p>}>
      <PortalDocuments kind={kind} studioId={session.studioId} clientId={session.clientId} timezone={studio.timezone} />
    </Suspense>
  );
  const signedTreatmentConsents = signedConsentTemplates.filter((t) => t.form_type === "treatment_consent");
  const signedTreatmentConsentSummary = signedTreatmentConsents.length > 0 && (
    <section className="rounded-xl border border-line bg-surface p-5">
      <h3 className="font-serif text-xl">Current treatment consent</h3>
      <ul className="mt-2 divide-y divide-line">
        {signedTreatmentConsents.map((template) => (
          <li key={template.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
            <span>{template.title}</span>
            <span>{TREATMENT_CONSENT_STATUS_LABEL.signed} · v{template.version}</span>
          </li>
        ))}
      </ul>
    </section>
  );
  if (presentation) {
    return (
      <StudioClockProvider clock={studioClockTable(studio.timezone)}>
      <PortalHomeLayout
        presentation={presentation}
        profile={profile}
        notifications={notifications}
        openHold={openHold}
        forms={<>{signedTreatmentConsentSummary}{documents("forms")}</>}
        receipts={documents("receipts")}
        recentVisits={recentVisits}
        repeatService={repeatService}
        intakeStatus={intake.kind === "not_requested" ? undefined : intake.kind}
        paymentSummary={activeCard === undefined ? "We couldn’t check your saved card." : activeCard ? `${activeCard.brand} ending in ${activeCard.last4}` : "No card on file"}
        cardReadFailed={activeCard === undefined}
        studioName={studio.name}
        timezone={studio.timezone}
        firstName={client.firstName}
        contactHref={contactHref}
        expiresAt={session.expiresAt}
        initialView={params.view}
        upcoming={upcoming}
        formsDue={unsignedConsentTemplates.length}
        signedFormsCount={consentFormsUnavailable ? null : signedConsentTemplates.length}
        unreadCount={unreviewedMessages.length}
        hasTasks={hasNeedsYou}
        hasCardTask={hasCardTask}
        hasCare={showCareSection}
        hasPayment={activeCard === undefined || Boolean(activeCard || cardAuthTemplate)}
        hasHistory={reviewedMessages.length > 0}
        preCare={preCareEntries}
        postCare={postcareSections}
        canBook={rebookReadFailed ? null : Boolean(rebookBookable && rebookServices.length)}
        visitBookingHref={visitBookingHref}
        booking={booking}
        tasks={tasks}
        records={records}
        payment={payment}
        cancellationPolicy={studio.cancellationPolicyText}
        noShowPolicy={studio.noShowPolicyText}
      />
      </StudioClockProvider>
    );
  }

  return (
    <StudioClockProvider clock={studioClockTable(studio.timezone)}>
    <main
      style={{
        backgroundColor: PALETTE.bg,
        color: PALETTE.ink,
        fontFeatureSettings: '"cv11"',
      }}
      className="min-h-screen font-[var(--font-inter)]"
    >
      <section className="px-6 py-16 md:px-12 lg:px-16">
        <div className="mx-auto max-w-[760px] flex flex-col gap-10">
          {classicHeader}
          {openHold}
          {booking}
          {tasks}
          {classicAppointments}
          {care}
          {records}
          {payment}
          {signedTreatmentConsentSummary}
          {documents("forms")}
          {documents("receipts")}
          {profile}
          {notifications}
          <p className="text-[12px]" style={{ color: "#6B6B6B" }}>
            Session expires{" "}
            <FormattedDateTime iso={session.expiresAt} clock="device" />. Sign out at
            any time to revoke this session.
          </p>
        </div>
      </section>
      <MarketingFooter />
    </main>
    </StudioClockProvider>
  );
}
