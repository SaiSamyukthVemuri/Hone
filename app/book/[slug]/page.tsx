import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioBySlug } from "@/lib/booking/queries";
import { clientSelfServicePolicyFromStudio, studioManagesAppointments, clientOnlineBookingDisabledMessage } from "@/lib/booking/client-self-service-policy";
import { todayInTz } from "@/lib/booking/tz";
import { studioIsSuspended } from "@/lib/studios/suspension";
import { horizonRangeInStudioTz } from "@/lib/booking/horizon";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { PublicBookForm } from "./PublicBookForm";
import {
  getNewClientAdmissionMode,
  publicNewClientSurface,
} from "@/lib/booking/new-client-admission";
import type { Service } from "@/lib/types/database";
import { forPublicBookingPage } from "@/lib/booking/studio-location";
import {
  isPubliclyBookable,
  UNAVAILABLE_PUBLIC_BOOKING_MESSAGE,
} from "@/lib/booking/readiness";
import { dbErrorCode } from "@/lib/logging/error-class";

export default async function PublicBookingPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const studioRow = await getStudioBySlug(slug);
  if (!studioRow) notFound();
  const studio = forPublicBookingPage(studioRow);
  // HON-83. A suspended studio takes no online bookings or waitlist joins. Nothing else is read
  // and no form is rendered; the copy is the same neutral sentence a studio-managed studio shows,
  // so the public is not told why. Every booking action refuses again on the server.
  if (studioIsSuspended(studio)) {
    return (
      <main
        style={{ backgroundColor: PALETTE.bg, color: PALETTE.ink, fontFeatureSettings: '"cv11"' }}
        className="min-h-screen font-[var(--font-inter)]"
      >
        <section className="px-6 py-20 md:px-12 lg:px-16">
          <div className="mx-auto max-w-[760px] flex flex-col gap-10">
            <div>
              <EyebrowCaption>Book an appointment</EyebrowCaption>
              <h1
                className="font-[var(--font-fraunces)] mt-8 text-[44px] font-bold leading-[0.95] md:text-[64px]"
                style={{ letterSpacing: "-0.03em" }}
              >
                {studio.name}
              </h1>
            </div>
            <p className="text-[15px] leading-[1.6]" data-testid="booking-unavailable">
              {clientOnlineBookingDisabledMessage(studio.name)}
            </p>
          </div>
        </section>
        <MarketingFooter />
      </main>
    );
  }

  const admin = createAdminClient();
  const [servicesRes, availabilityRes] =
    await Promise.all([
      admin
        .from("services")
        .select("*")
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
  const services = (servicesRes.data ?? []) as Service[];
  const openAvailabilityDaysCount = (availabilityRes.data ?? []).filter(
    (d) =>
      d.is_open === true &&
      typeof d.open_time === "string" &&
      typeof d.close_time === "string",
  ).length;

  const publicAdmission = await getNewClientAdmissionMode(studio);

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
      <section className="px-6 py-20 md:px-12 lg:px-16">
        <div className="mx-auto max-w-[760px] flex flex-col gap-10">
          <div>
            <EyebrowCaption>Book an appointment</EyebrowCaption>
            <h1
              className="font-[var(--font-fraunces)] mt-8 text-[44px] font-bold leading-[0.95] md:text-[64px]"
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
              structurallyBookable={bookable}
              newClientAdmission={admissionMode}
              clientPortalEnabled={clientSelfServicePolicyFromStudio(studio).portal}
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
