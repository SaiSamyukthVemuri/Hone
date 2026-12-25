import "server-only";
import { readFirstVisitCard } from "@/lib/booking/first-visit-card";
import { studioManagesAppointments } from "@/lib/booking/client-self-service-policy";
import { getNewClientReadiness, isOpenDay, type NewClientReadiness } from "@/lib/booking/new-client-readiness";
import { getActiveServices } from "@/lib/booking/queries";
import { getStudioWideDefaultsSafe } from "@/lib/booking/studio-wide-availability";
import { deriveConnectCapability } from "@/lib/payments/payment-status-presenter";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { resolveStudioPlatform } from "@/lib/stripe/studio-platform";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";
import { getOnboardingSignals } from "./signals";
import { getOnboardingRow, toPersisted } from "./state";
import { buildOnboardingModel, type OnboardingStepKey } from "./steps";
import { buildSetupGuide, type SetupGuide, type SetupGuideFacts, type SetupPayments, type SetupStepKey } from "./setup-guide";

type Viewer = { role: string };

const orNull = <T,>(read: Promise<T>): Promise<T | null> => read.catch(() => null);

async function readPayments(studioId: string): Promise<SetupPayments> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_studio_payment_settings_display", {
    p_studio_id: studioId,
    p_stripe_livemode: inferStripeLivemode(),
  });
  if (error) return "unknown";
  const row = (Array.isArray(data) ? data[0] : data) as
    | { account_status: string | null; charges_enabled: boolean | null; payouts_enabled: boolean | null }
    | null
    | undefined;
  const capability = deriveConnectCapability(
    row ? { accountStatus: row.account_status ?? null, chargesEnabled: row.charges_enabled === true, payoutsEnabled: row.payouts_enabled === true } : null,
  );
  if (capability === "ready" || capability === "charges_disabled") return capability;
  const platform = await resolveStudioPlatform(studioId, "existing_account");
  if (!platform.ok) return platform.reason === "read_failed" || platform.reason === "invalid" ? "unknown" : "unavailable";
  return row?.account_status === "pending" ? "in_review" : capability;
}

async function countAppointments(studioId: string): Promise<number | null> {
  const supabase = await createClient();
  const { count, error } = await supabase.from("appointments").select("id", { count: "exact", head: true }).eq("studio_id", studioId);
  return error ? null : (count ?? null);
}

async function readHasOpenDay(studioId: string): Promise<boolean> {
  return (await getStudioWideDefaultsSafe(await createClient(), studioId)).some(isOpenDay);
}

export function requiresCardToBook(studio: Studio): boolean {
  return studio.booking_all_card_mode != null || (studio.booking_steps_v6_enabled === true && studio.booking_card_policy === "required");
}

const WIZARD_TO_GUIDE: Partial<Record<OnboardingStepKey, SetupStepKey>> = { timezone: "studio", service: "services", availability: "hours", payments: "payments" };

async function openWizardStep(studio: Studio, row: Awaited<ReturnType<typeof getOnboardingRow>>): Promise<{ step: SetupStepKey | null; timezonePending: boolean }> {
  const model = buildOnboardingModel(await getOnboardingSignals(studio), toPersisted(row));
  const step = model.steps.find((s) => s.status === "todo" && s.key !== "welcome" && s.key !== "done");
  return { step: (step && WIZARD_TO_GUIDE[step.key]) ?? null, timezonePending: model.timezoneUnconfirmed };
}

type Known = Pick<SetupGuideFacts, "readiness" | "activeServices" | "appointments">;

async function assemble(studio: Studio, known: Known, payments: SetupPayments, paymentsSkipped: boolean): Promise<SetupGuideFacts> {
  const closed = known.readiness?.status === "not_ready" && known.readiness.blockers.some((b) => b.key === "admission_closed");
  const [hasOpenDay, card] = await Promise.all([
    closed ? orNull(readHasOpenDay(studio.id)) : null,
    requiresCardToBook(studio) ? readFirstVisitCard(studio.id) : null,
  ]);
  return {
    ...known,
    hasOpenDay,
    studio,
    payments,
    paymentsSkipped,
    card: card?.status ?? "not_required",
    bookingPageHref: studio.slug && !studioManagesAppointments(studio) ? `/book/${studio.slug}` : null,
  };
}

export async function loadSetupGuide(viewer: Viewer, studio: Studio): Promise<SetupGuide | null> {
  // Security: setup and payment state belong to the owner; refuse before any read.
  if (viewer.role !== "owner") return null;
  const [readiness, services, appointments, payments, row] = await Promise.all([
    orNull(getNewClientReadiness(studio)),
    orNull(getActiveServices(studio.id)),
    orNull(countAppointments(studio.id)),
    readPayments(studio.id).catch((): SetupPayments => "unknown"),
    orNull(getOnboardingRow(studio.id)),
  ]);
  const facts = await assemble(studio, { readiness, activeServices: services?.length ?? null, appointments }, payments, row?.skipped_steps?.includes("payments") === true);
  const wizardOpen = studio.onboarding_v2_enabled === true && !row?.completed_at;
  const wizard = wizardOpen ? await orNull(openWizardStep(studio, row)) : null;
  return buildSetupGuide({ ...facts, timezonePending: wizard?.timezonePending }, wizard?.step ?? null);
}

export async function loadDashboardSetupGuide(
  viewer: Viewer,
  studio: Studio,
  known: { readiness: NewClientReadiness | null; activeServices: number; appointments: number | null },
): Promise<SetupGuide | null> {
  // Security: setup and payment state belong to the owner; refuse before any read.
  if (viewer.role !== "owner") return null;
  try {
    const facts = await assemble(studio, known, "unknown", false);
    const requiredLeft = buildSetupGuide(facts).steps.some((s) => s.key !== "payments" && s.status === "todo");
    if (!requiredLeft && facts.card === "not_required") return null;
    const [payments, row] = await Promise.all([readPayments(studio.id).catch((): SetupPayments => "unknown"), getOnboardingRow(studio.id)]);
    if (studio.onboarding_v2_enabled === true && !row?.completed_at) return null;
    const guide = buildSetupGuide({ ...facts, payments, paymentsSkipped: row?.skipped_steps?.includes("payments") === true });
    return guide.complete || !guide.next ? null : guide;
  } catch {
    return null;
  }
}
