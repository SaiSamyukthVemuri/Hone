import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioBySlug } from "@/lib/booking/queries";
import { getCurrentPortalSession } from "@/lib/portal/session";
import { loadOpenHold } from "@/lib/booking/holds";
import { loadPendingBookingSteps } from "@/lib/booking/required-steps";
import { ensureIntakeForClient } from "@/lib/intake/queries";
import { loadIntakeForToken } from "@/lib/intake/load-for-token";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { IntakeWizard } from "@/app/intake/[token]/IntakeWizard";
import { VisitShell, StepCard } from "../VisitShell";
import { HoldSummary } from "./HoldSummary";
import { FinishSign } from "./FinishSign";

export const metadata: Metadata = { robots: { index: false, follow: false } };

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
  searchParams: Promise<{ hold?: string }>;
}) {
  const { slug } = await params;
  const { hold: holdId = "" } = await searchParams;
  const studio = await getStudioBySlug(slug);
  if (!studio) notFound();
  if (studio.booking_steps_v6_enabled !== true) redirect(`/book/${slug}`);
  const session = await getCurrentPortalSession();
  if (!session || session.studioId !== studio.id) redirect(`/book/${slug}`);
  const { clientId } = session;

  const admin = createAdminClient();
  const [held, { data: client }] = await Promise.all([
    /^[0-9a-f-]{36}$/i.test(holdId) ? loadOpenHold(admin, { studioId: studio.id, clientId, holdId }) : Promise.resolve({ ok: true as const, hold: null }),
    admin.from("clients").select("name").eq("id", clientId).eq("studio_id", studio.id).maybeSingle(),
  ]);
  if (!held.ok) throw new Error("portal_finish_hold_read_failed");
  const clientName = ((client?.name as string | null) ?? "").trim() || null;

  if (!held.hold) {
    return (
      <VisitShell studioName={studio.name} signedInName={clientName}>
        <StepCard title="Your reserved time has ended">
          <p className="text-sm">Reserved times last 20 minutes. Choose a time again to continue.</p>
          <Link href={`/book/${slug}/visit`} className="self-start text-sm font-semibold underline underline-offset-4">
            Choose a time
          </Link>
        </StepCard>
      </VisitShell>
    );
  }
  const hold = held.hold;
  const { data: service, error: serviceError } = await admin.from("services").select("name").eq("id", hold.serviceId).eq("studio_id", studio.id).maybeSingle();
  if (serviceError) throw new Error("portal_finish_service_read_failed");
  const steps = await loadPendingBookingSteps(studio.id, clientId);
  if (!steps.ok) throw new Error("portal_finish_steps_read_failed");
  const here = `/book/${slug}/visit/finish?hold=${hold.id}`;

  let intake: Awaited<ReturnType<typeof loadIntakeForToken>> | null = null;
  if (steps.steps.intake) {
    const issued = await ensureIntakeForClient({ studioId: studio.id, clientId, appOrigin: getRequiredAppOrigin() });
    const token = issued?.url.split("/intake/")[1] ?? null;
    intake = token ? await loadIntakeForToken(token) : { ok: false, error: "Your intake couldn't be opened. Please contact the studio." };
  }
  const policy = [studio.cancellation_policy_text, studio.no_show_policy_text].map((t) => (t ?? "").trim()).filter(Boolean).join("\n\n");

  return (
    <VisitShell studioName={studio.name} signedInName={clientName}>
      <HoldSummary
        slug={slug}
        holdId={hold.id}
        title={`${(service?.name as string | undefined) ?? "Appointment"}`}
        when={`${formatWhen(hold.startsAt, studio.timezone)} · ${studio.timezone.replace(/_/g, " ")}`}
        expiresAt={hold.expiresAt}
      />
      {intake ? (
        <StepCard eyebrow="Step 1 of 2" title="Your intake">
          <p className="text-sm text-fg-muted">Answer once for this studio. Your practitioner reviews it before your visit.</p>
          {intake.ok ? (
            <IntakeWizard
              questionnaireSnapshot={intake.questionnaireSnapshot}
              token={intake.token}
              studioName={intake.studioName}
              initialStep={intake.initialStep}
              initialResponses={intake.initialResponses}
              initialRevision={intake.initialRevision}
              alreadySubmitted={intake.alreadySubmitted}
              consentForms={intake.consentForms}
              submittedHref={here}
            />
          ) : (
            <p className="text-sm">{intake.error}</p>
          )}
        </StepCard>
      ) : (
        <FinishSign
          holdId={hold.id}
          consents={steps.steps.consents.map((t) => ({ id: t.id, title: t.title, body: t.body, templateHash: t.templateHash }))}
          policy={policy || null}
          clientName={clientName ?? ""}
        />
      )}
    </VisitShell>
  );
}
