import { getCurrentPortalSessionState } from "@/lib/portal/session";
import { PortalLoginForm } from "@/app/portal/login/LoginForm";
import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import { smsWordingShown } from "@/lib/sms/shared-number-hold";
import { readBookingSmsOffer, readClientAvailability } from "@/lib/sms/client-sms-availability";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioBySlug } from "@/lib/booking/queries";
import { clientSelfServicePolicyFromStudio, studioManagesAppointments, clientOnlineBookingDisabledMessage } from "@/lib/booking/client-self-service-policy";
import { todayInTz } from "@/lib/booking/tz";
import { horizonRangeInStudioTz } from "@/lib/booking/horizon";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { PublicBookForm } from "./PublicBookForm";
import { SignedInChoice } from "./SignedInChoice";
import {
  getNewClientAdmissionMode,
  publicNewClientSurface,
} from "@/lib/booking/new-client-admission";
import type { ServiceMenuItem } from "@/lib/booking/format";
import { forPublicBookingPage } from "@/lib/booking/studio-location";
import {
  isPubliclyBookable,
  UNAVAILABLE_PUBLIC_BOOKING_MESSAGE,
} from "@/lib/booking/readiness";
import { dbErrorCode } from "@/lib/logging/error-class";
import { loadFirstVisitCardConfig } from "@/lib/booking/first-visit-card";
import { loadFirstVisitSetup } from "@/lib/booking/first-visit-setup";
import { AWAITING_REVIEW_ROBOTS, bookingPageAwaitingReview } from "@/lib/booking/page-review";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  return (await bookingPageAwaitingReview(slug)) ? { robots: AWAITING_REVIEW_ROBOTS } : {};
}


export default async function PublicBookingPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const studioRow = await getStudioBySlug(slug);
  if (!studioRow) notFound();
  const studio = forPublicBookingPage(studioRow);

  const admin = createAdminClient();
  const [servicesRes, availabilityRes] =
    await Promise.all([
      admin
        .from("services")
        .select("id,name,modality,sort_order,default_duration_minutes,price_cents")
        .eq("studio_id", studio.id)
        .eq("active", true)
        .order("sort_order", { ascending: true })
        .order("name")
        .order("id"),
      admin
        .from("studio_availability_default")
        .select("day_of_week,is_open,open_time,close_time")
        .eq("studio_id", studio.id)
        .eq("is_open", true),
    ]);
  if (servicesRes.error) {
    throw new Error(`Failed to load services: ${dbErrorCode(servicesRes.error)}`);
  }
  if (availabilityRes.error) {
    throw new Error(
      `Failed to load availability: ${dbErrorCode(availabilityRes.error)}`,
    );
  }
  const services: ServiceMenuItem[] = servicesRes.data ?? [];
  const openAvailabilityDaysCount = (availabilityRes.data ?? []).filter(
    (d) =>
      d.is_open === true &&
      typeof d.open_time === "string" &&
      typeof d.close_time === "string",
  ).length;

  const publicAdmission = await getNewClientAdmissionMode(studio);
  const [wording, scope] = await Promise.all([
    smsWordingShown(admin, studio.id, resolveStudioSmsName(admin, studio)),
    readClientAvailability(admin, studio.id),
  ]);
  const smsWording = await readBookingSmsOffer(admin, studio.id, wording, scope);

  const bookable = isPubliclyBookable({
    activeServicesCount: services.length,
    openAvailabilityDaysCount,
  });

  const admissionMode = publicAdmission.ok ? publicAdmission.mode : "unknown";
  const surface = publicNewClientSurface({
    mode: admissionMode,
    structurallyBookable: bookable,
  });
  const showAdmissionAwareForm = surface !== "setup_notice";

  const portalEnabled = clientSelfServicePolicyFromStudio(studio).portal;
  const canSignIn = bookable && portalEnabled && !studioManagesAppointments(studio);
  if (canSignIn) {
    const access = await getCurrentPortalSessionState({ recordVisit: false });
    if (access.kind === "active" && access.session.studioId === studio.id) {
      if (studio.booking_steps_v6_enabled !== true) redirect(`/portal?studio=${encodeURIComponent(studio.slug)}&view=booking`);
      return <SignedInChoice slug={studio.slug} studioName={studio.name} />;
    }
  }

  const firstVisitSetup = studio.booking_steps_v6_enabled === true ? await loadFirstVisitSetup(studio.id) : null;
  if (studio.booking_steps_v6_enabled === true && !firstVisitSetup) throw new Error("first_visit_setup_read_failed");

  if (firstVisitSetup?.cardAuthorization && firstVisitSetup.cardPolicy !== "disabled") {
    const card = await loadFirstVisitCardConfig(studio.id);
    if (card.kind === "ready" && card.policy === firstVisitSetup.cardPolicy) {
      firstVisitSetup.cardConnection = { stripeAccountId: card.stripeAccountId, publishableKey: card.publishableKey };
    }
  }

  const today = todayInTz(studio.timezone);
  const horizon = horizonRangeInStudioTz(
    studio.timezone,
    studio.public_booking_horizon_months,
  );

  return (
    <main
      style={{
        backgroundColor: PALETTE.bg,
        color: PALETTE.ink,
        fontFeatureSettings: '"cv11"',
      }}
      className="min-h-screen font-[var(--font-inter)]"
    >
      <section className="px-4 py-9 md:px-12 md:py-14 lg:px-16">
        <div className="mx-auto max-w-[860px] flex flex-col gap-10">
          <div>
            <EyebrowCaption>Book an appointment</EyebrowCaption>
            <h1
              className="font-[var(--font-fraunces)] mt-4 text-[40px] font-bold leading-[0.95] md:text-[56px]"
              style={{ letterSpacing: "-0.03em" }}
            >
              {studio.name}
            </h1>
            {studio.booking_description && (
              <p className="mt-6 max-w-[560px] text-[17px] leading-[1.6]">
                {studio.booking_description}
              </p>
            )}
            {studio.address && (
              <p className="mt-6 text-[14px] text-[#6B6B6B]">
                {studio.address}
              </p>
            )}
          </div>

          {studioManagesAppointments(studio) ? (
            <p className="text-[15px] leading-[1.6]">{clientOnlineBookingDisabledMessage(studio.name)}</p>
          ) : showAdmissionAwareForm ? (
            <PublicBookForm
              slug={studio.slug}
              studioName={studio.name}
              smsConsentText={smsWording.offered ? smsWording.consent : null}
              waitlistSmsLines={smsWording.offered ? smsWording.waitlistLines : null}
              structurallyBookable={bookable}
              newClientAdmission={admissionMode}
              clientPortalEnabled={portalEnabled}
              returningLogin={canSignIn ? <PortalLoginForm studioSlug={studio.slug} /> : null}
              timeZone={studio.timezone}
              stepsFirst={studio.booking_steps_v6_enabled === true}
              firstVisitSetup={firstVisitSetup}
              studioAddress={studio.address ?? null}
              services={services}
              defaultDate={today}
              minDate={horizon.minDateStr}
              maxDate={horizon.maxDateStr}
            />
          ) : (
            <p className="text-[15px] leading-[1.6]" style={{ color: PALETTE.muted }}>
              {UNAVAILABLE_PUBLIC_BOOKING_MESSAGE}
            </p>
          )}
        </div>
      </section>
      <MarketingFooter />
    </main>
  );
}
