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

// Public booking portal: deliberately renders WITHOUT the shared
// MarketingHeader. A client landing here from the studio's own website
// (e.g. willowelectrolysis.com -> hone.care/book/<slug>) should feel
// like the studio's booking page, not Hone marketing. The marketing
// header's nav (How it works / Pricing / Demo / Sign in) pulled
// visitors out of the booking flow. The MarketingFooter is kept for
// required legal links (Privacy, Terms, contact). The studio name is
// the page's primary heading so brand identity is preserved.

export default async function PublicBookingPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  // null means the read SUCCEEDED and found no studio: a 404. A read that
  // FAILED throws instead and lands in ./error.tsx as a retryable 500, so an
  // unreadable studio is never reported as one that does not exist.
  const studioRow = await getStudioBySlug(slug);
  if (!studioRow) notFound();
  // HON-50. Everything below reads this view, never the raw row: its address
  // is null when the owner chose emails-only (or it is blank), and it carries
  // no arrival instructions (email-only content). So neither can reach this
  // public page's HTML or the props it hands its client form (RSC payload).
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

  // Service-role read since this is public.
  const admin = createAdminClient();
  const [servicesRes, availabilityRes] =
    await Promise.all([
      // THE canonical visible order: (sort_order, name, id), byte-identical to
      // the ordering inside migration 0161's reorder_studio_service RPC and to
      // lib/booking/service-order.ts. The trailing `id` term is what makes it
      // total: without it, services sharing a sort_order came back in heap
      // order, so the public menu could disagree with the settings list.
      // PublicBookForm still GROUPS by modality on top of this (consultations
      // first), which the settings copy now states explicitly.
      admin
        .from("services")
        .select("*")
        .eq("studio_id", studio.id)
        .eq("active", true)
        .order("sort_order", { ascending: true })
        .order("name")
        .order("id"),
      // Soft-gate input: at least one open weekly default day. Cheap (≤7
      // rows). Selecting only the columns we need keeps the wire small.
      admin
        .from("studio_availability_default")
        .select("day_of_week,is_open,open_time,close_time")
        .eq("studio_id", studio.id)
        .eq("is_open", true),
    ]);
  // Same rule for the readiness inputs. These errors used to be dropped, so a
  // failed read became "no active services" or "no open day" and an open studio
  // was shown to its visitors as UNAVAILABLE_PUBLIC_BOOKING_MESSAGE ("not
  // available for this studio yet"). A read that did not complete says nothing
  // about the studio's setup. It fails the whole page, not just the booking
  // form, because the existing-client path depends on both reads in EVERY
  // admission mode; only the new-client waitlist journey could do without them.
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

  // Public soft-gate: render the same calm copy for any incomplete
  // studio (no active services OR no open availability day). Identical
  // wording is intentional, never disclose which piece is missing to
  // a public visitor. The booking actions enforce the same gate.
  // NEW-CLIENT-MODE-01: the studio-owned mode, resolved server-side. The value
  // itself never reaches the browser as authority - the booking and waitlist
  // actions each re-derive it from the server-resolved studio, so a stale tab
  // or forged post cannot act around it.
  const publicAdmission = await getNewClientAdmissionMode(studio);

  const bookable = isPubliclyBookable({
    activeServicesCount: services.length,
    openAvailabilityDaysCount,
  });

  // PRESENTATION ORDER. `bookable` used to gate this whole region, so a studio
  // that was CLOSED or UNREADABLE *and* structurally unready showed the generic
  // setup copy instead of its real admission state. Structural readiness is the
  // right answer only for OPEN: it is the one mode whose surface is the booking
  // form. The other three each have a truthful surface of their own, and a
  // waitlist in particular exists FOR a studio that cannot offer slots, so
  // hiding it behind bookability inverts its purpose.
  //
  // Server actions remain the authority. This orders what a visitor is told; it
  // grants nothing. Every mode is still re-derived server-side on submit.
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
              /* ADMISSION OUTRANKS STRUCTURAL READINESS, except for OPEN.
                 The form owns the truthful CLOSED / UNKNOWN / WAITLIST
                 surfaces, so it has to render for them even when the studio
                 has no active service and no open availability day. Passing
                 readiness down rather than gating on it keeps the existing
                 client path exactly where it was. */
              structurallyBookable={bookable}
              /* P0 new-client waitlist. A DERIVED boolean only: the configured
                 slug allowlist is server-only and never reaches the browser,
                 and this flag is presentation authority only. The public
                 booking server action re-derives it from the server-resolved
                 studio, so a stale tab or forged post cannot book around it. */
              newClientAdmission={admissionMode}
              /* HON-47. Presentation only; the action re-derives it. */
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
