import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioBySlug } from "@/lib/booking/queries";
import { getPortalBookingQuote } from "@/lib/portal/queries";
import { getCurrentPortalSession } from "@/lib/portal/session";
import { getFirstVisitCapability } from "@/lib/booking/first-visit-capability";
import { loadOpenHold } from "@/lib/booking/holds";
import { ALREADY_BOOKED_MESSAGE, visitAlreadyBooked } from "@/lib/booking/already-booked";
import { loadPendingBookingSteps } from "@/lib/booking/required-steps";
import { openIntakeForInlineView } from "@/lib/intake/queries";
import { loadIntakeForToken } from "@/lib/intake/load-for-token";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { Suspense } from "react";
import { PortalNotifications } from "@/app/portal/PortalNotifications";
import { cityFromTimeZone } from "@/lib/booking/visit-display";
import { firstBookingSmsFingerprint } from "@/lib/booking/first-booking-sms";
import { clientDisplayName, type ClientIdentityFields } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { VisitShell, StepCard } from "../VisitShell";
import { FinishSign } from "./FinishSign";
import { prefillIntakeFromBooking } from "@/lib/intake/booking-prefill";
import { clientSelfServicePolicyFromStudio } from "@/lib/booking/client-self-service-policy";
import { buildPolicySnapshot } from "@/lib/booking/policy-acknowledgement";
import { finishPolicyHash } from "@/lib/booking/finish-policy-hash";

export const metadata: Metadata = { robots: { index: false, follow: false } };

type FinishClient = ClientIdentityFields & {
  awaiting_first_booking: boolean;
  email: string | null;
  pending_email: string | null;
  phone: string | null;
  sms_consent_at: string | null;
  sms_opted_out_at: string | null;
};

function formatWhen(iso: string, tz: string) {
  const d = new Date(iso);
  const date = d.toLocaleDateString("en-CA", { timeZone: tz, weekday: "short", month: "short", day: "numeric" });
  const time = d.toLocaleTimeString("en-CA", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  return `${date} · ${time}`;
}

export default async function FinishPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ hold?: string; policy?: string }>;
}) {
  const { slug } = await params;
  const { hold: holdId = "", policy: carriedPolicyHash } = await searchParams;
  const studio = await getStudioBySlug(slug);
  if (!studio) notFound();
  if (studio.booking_steps_v6_enabled !== true) redirect(`/book/${slug}`);
  const capability = holdId ? await getFirstVisitCapability() : null;
  const scoped = capability !== null && capability.holdId === holdId;
  const session = scoped ? capability : await getCurrentPortalSession();
  const admin = createAdminClient();
  const bookedCard = async (owner: { studioId: string; clientId: string } | null) => {
    const answer = await visitAlreadyBooked(admin, holdId, owner, studio.id);
    if (answer === "unknown") throw new Error("portal_finish_already_booked_read_failed");
    return answer === "not_booked" ? null : (
      <VisitShell studioName={studio.name} studioSlug={slug} signedInName={null} showPortalLink={false}>
        <StepCard title="Your visit is booked">
          <p className="text-sm">{ALREADY_BOOKED_MESSAGE}</p>
        </StepCard>
      </VisitShell>
    );
  };
  if (!session || session.studioId !== studio.id) return (await bookedCard(null)) ?? redirect(`/book/${slug}`);
  const { clientId } = session;

  const [held, { data: client }] = await Promise.all([
    /^[0-9a-f-]{36}$/i.test(holdId) ? loadOpenHold(admin, { studioId: studio.id, clientId, holdId }) : Promise.resolve({ ok: true as const, hold: null }),
    readWithPreferredName((includePreferred) => admin.from("clients")
      .select(`${preferredNameColumn(includePreferred)}name,awaiting_first_booking,email,pending_email,phone,sms_consent_at,sms_opted_out_at`)
      .eq("id", clientId).eq("studio_id", studio.id).is("archived_at", null).maybeSingle<FinishClient>()),
  ]);
  if (!held.ok) throw new Error("portal_finish_hold_read_failed");
  const displayName = client ? clientDisplayName(client) || null : null;
  const signaturePlaceholder = client?.name?.trim() ?? "";

  if (!held.hold) {
    return (await bookedCard({ studioId: studio.id, clientId })) ?? (
      <VisitShell studioName={studio.name} studioSlug={slug} signedInName={displayName} showPortalLink={!scoped}>
        <StepCard title="Your reserved time has ended">
          <p className="text-sm">Reserved times last 20 minutes. Choose a time again to continue.</p>
          <Link href={scoped ? `/book/${slug}` : `/book/${slug}/visit`} className="self-start text-sm font-semibold underline underline-offset-4">
            Choose a time
          </Link>
        </StepCard>
      </VisitShell>
    );
  }
  const hold = held.hold;
  const firstBooking = client?.awaiting_first_booking === true;
  const [quote, steps, smsFingerprint] = await Promise.all([
    getPortalBookingQuote(admin, { studioId: studio.id, clientId, serviceId: hold.serviceId, studioTimezone: studio.timezone }),
    loadPendingBookingSteps(studio.id, clientId),
    firstBooking ? firstBookingSmsFingerprint(admin, client) : Promise.resolve(null),
  ]);
  if (!quote.ok) throw new Error("portal_finish_service_read_failed");
  if (!steps.ok) throw new Error("portal_finish_steps_read_failed");

  if (!scoped && steps.steps.card) {
    return (
      <VisitShell studioName={studio.name} studioSlug={slug} signedInName={displayName} showPortalLink>
        <StepCard title="An authorized card is required">
          <p>Save a valid card in your portal, then return to your reserved time before it expires. Saving a card does not charge it.</p>
          <Link href={`/portal?studio=${encodeURIComponent(slug)}&view=payments#portal-payment`} className="font-semibold underline">Manage card</Link>
        </StepCard>
      </VisitShell>
    );
  }
  let intake: Awaited<ReturnType<typeof loadIntakeForToken>> | null = null;
  if (steps.steps.intake) {
    const issued = await openIntakeForInlineView({ studioId: studio.id, clientId, appOrigin: getRequiredAppOrigin() });
    const token = issued?.url.split("/intake/")[1] ?? null;
    intake = token ? await loadIntakeForToken(token, "booking") : { ok: false, error: "Your intake couldn't be opened. Please contact the studio." };
  }
  const prefill = intake?.ok
    ? prefillIntakeFromBooking(intake.initialResponses, {
      name: signaturePlaceholder || null, email: client?.email ?? null, pendingEmail: client?.pending_email ?? null, phone: client?.phone ?? null,
    }, { firstBooking })
    : null;
  if (intake?.ok && prefill) intake = { ...intake, initialResponses: prefill.responses };
  const bookedEmail = client?.email ?? client?.pending_email ?? null;
  const portalEnabled = clientSelfServicePolicyFromStudio(studio).portal;
  const policy = [studio.cancellation_policy_text, studio.no_show_policy_text].map((t) => (t ?? "").trim()).filter(Boolean).join("\n\n");
  const policyHash = buildPolicySnapshot({
    cancellationPolicyText: studio.cancellation_policy_text,
    noShowPolicyText: studio.no_show_policy_text,
  }).policySnapshotHash;

  const intakeConsentIds = new Set(intake?.ok ? intake.consentForms.map((f) => f.templateId) : []);
  const consents = steps.steps.consents
    .filter((t) => !intakeConsentIds.has(t.id))
    .map((t) => ({ id: t.id, title: t.title, body: t.body, templateHash: t.templateHash }));

  return (
    <VisitShell studioName={studio.name} studioSlug={slug} signedInName={displayName} showPortalLink={!scoped}>
      <FinishSign
        holdId={hold.id}
        hold={{
          slug,
          title: quote.serviceName ?? "Appointment",
          when: `${formatWhen(hold.startsAt, studio.timezone)} · ${cityFromTimeZone(studio.timezone)}`,
          expiresAt: hold.expiresAt,
        }}
        intake={intake}
        consents={consents}
        policy={scoped && carriedPolicyHash === policyHash ? null : policy || null}
        displayedPolicyHash={policy ? policyHash : null}
        policyHash={finishPolicyHash({ scoped, policy: policy || null, currentHash: policyHash, carriedHash: carriedPolicyHash })}
        clientName={signaturePlaceholder}
        dueLine={quote.dueLine}
        firstBooking={firstBooking ? { studioName: studio.name, smsFingerprint } : null}
        scopedFirstVisit={scoped}
        hiddenIntakeKeys={prefill?.hiddenKeys}
        askReferral={prefill ? prefill.askReferral : firstBooking}
        portal={!portalEnabled ? null : !scoped ? { kind: "session", studioSlug: slug } : bookedEmail ? { kind: "email", email: bookedEmail, studioSlug: slug } : null}
        reminders={
          firstBooking || scoped ? null : <Suspense fallback={<p className="text-sm text-fg-muted">Loading your reminder choices…</p>}>
            <PortalNotifications studioId={studio.id} clientId={clientId} />
          </Suspense>
        }
      />
    </VisitShell>
  );
}
