import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioBySlug } from "@/lib/booking/queries";
import { getCurrentPortalSession } from "@/lib/portal/session";
import { portalPageOwner } from "@/lib/portal/page-owner";
import { getPortalBookableServices } from "@/lib/portal/queries";
import { isConsultationService } from "@/lib/booking/consultation";
import { horizonRangeInStudioTz } from "@/lib/booking/horizon";
import { todayInTz } from "@/lib/booking/tz";
import { clientDisplayName, type ClientIdentityFields } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { dbErrorCode } from "@/lib/logging/error-class";
import { VisitShell, StepCard } from "./VisitShell";
import { VisitBooking } from "./VisitBooking";
import { cityFromTimeZone } from "@/lib/booking/visit-display";

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function VisitPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const studio = await getStudioBySlug(slug);
  if (!studio) notFound();
  if (studio.booking_steps_v6_enabled !== true) redirect(`/book/${slug}`);
  const session = await getCurrentPortalSession();
  if (!session || session.studioId !== studio.id) redirect(`/book/${slug}`);
  const { clientId } = session;
  const pageOwner = portalPageOwner(session);

  const admin = createAdminClient();
  const [{ data: client, error: clientError }, { data: openHold, error: holdError }, services] = await Promise.all([
    readWithPreferredName((includePreferred) => admin.from("clients")
      .select(`${preferredNameColumn(includePreferred)}name, awaiting_first_booking`)
      .eq("id", clientId).eq("studio_id", studio.id)
      .maybeSingle<ClientIdentityFields & { awaiting_first_booking: boolean | null }>()),
    admin
      .from("public_booking_holds")
      .select("id")
      .eq("client_id", clientId)
      .eq("studio_id", studio.id)
      .is("released_at", null)
      .is("consumed_at", null)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle(),
    getPortalBookableServices(studio.id, clientId),
  ]);
  if (clientError || holdError || !client || services == null) {
    console.error(JSON.stringify({ event: "portal_visit_load_failed", code: dbErrorCode(clientError ?? holdError), timestamp: new Date().toISOString() }));
    throw new Error("portal_visit_load_failed");
  }
  if (openHold) redirect(`/book/${slug}/visit/finish?hold=${openHold.id as string}`);

  const firstVisit = client.awaiting_first_booking === true;
  const offered = services
    .filter((s) => !firstVisit || isConsultationService(s))
    .map((s) => ({ id: s.id, name: s.name, durationMinutes: s.default_duration_minutes }));
  const horizon = horizonRangeInStudioTz(studio.timezone, studio.public_booking_horizon_months);
  const closedToNew = firstVisit && studio.new_client_admission_mode !== "open";

  return (
    <VisitShell studioName={studio.name} studioSlug={slug} signedInName={clientDisplayName(client) || null}>
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">{firstVisit ? "Book your first visit" : "Book a visit"}</h1>
        <p className="mt-1 text-sm text-fg-muted">
          {firstVisit
            ? "Choose a time, then complete your intake and forms before confirming."
            : "Choose a treatment and a time. Any forms you still need come next."}
        </p>
      </div>
      {closedToNew ? (
        <StepCard title="Not accepting new clients">
          <p className="text-sm">This studio isn&apos;t taking new clients online right now. Please contact the studio.</p>
        </StepCard>
      ) : (
        <VisitBooking
          key={pageOwner}
          pageOwner={pageOwner}
          slug={slug}
          services={offered}
          firstVisit={firstVisit}
          today={todayInTz(studio.timezone)}
          maxDate={horizon.maxDateStr}
          timeZoneLabel={cityFromTimeZone(studio.timezone)}
        />
      )}
    </VisitShell>
  );
}
