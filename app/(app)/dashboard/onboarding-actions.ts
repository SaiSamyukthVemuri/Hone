"use server";

import { isReservedStudioName } from "@/lib/studios/reserved-identity";
import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { captureServerEvent } from "@/lib/analytics/server";
import {
  setCurrentStep,
  markStepAdvanced,
  markStepSkipped,
  dismissOnboarding,
  reopenOnboarding,
  completeOnboarding,
  markCelebrated,
  getOnboardingRow,
  toPersisted,
} from "@/lib/onboarding/state";
import { getOnboardingSignals } from "@/lib/onboarding/signals";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { parseStudioTimezone, studioTimezoneChoices } from "@/lib/studios/studio-timezone";
import {
  ONBOARDING_STEP_ORDER,
  buildOnboardingModel,
  type OnboardingModel,
  type OnboardingStepKey,
} from "@/lib/onboarding/steps";

export type OnboardingActionResult = { ok: boolean; error?: string };

type OwnerStudio = Awaited<
  ReturnType<typeof getCurrentPractitionerWithStudio>
>["studio"];
type OwnerCtx = {
  studioId: string;
  practitionerId: string;
  userId: string;
  studio: OwnerStudio;
};

const NOT_ALLOWED: OnboardingActionResult = {
  ok: false,
  error: "not_allowed",
};

async function requireOnboardingOwner(): Promise<OwnerCtx | null> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return null;
  if (studio.onboarding_v2_enabled !== true) return null;
  if (!practitioner.user_id) return null;
  return {
    studioId: studio.id,
    practitionerId: practitioner.id,
    userId: practitioner.user_id,
    studio,
  };
}

async function loadLiveModel(ctx: OwnerCtx): Promise<OnboardingModel> {
  const [signals, row] = await Promise.all([
    getOnboardingSignals(ctx.studio),
    getOnboardingRow(ctx.studioId),
  ]);
  return buildOnboardingModel(signals, toPersisted(row));
}

function isStepKey(value: string): value is OnboardingStepKey {
  return (ONBOARDING_STEP_ORDER as string[]).includes(value);
}

export async function setOnboardingStepAction(
  step: string,
): Promise<OnboardingActionResult> {
  const ctx = await requireOnboardingOwner();
  if (!ctx) return NOT_ALLOWED;
  if (!isStepKey(step)) return { ok: false, error: "bad_step" };
  const res = await setCurrentStep(ctx.studioId, step);
  return res;
}

export async function saveStudioDetailsAction(
  studioName: string,
  ownerName: string,
  address?: string,
): Promise<OnboardingActionResult> {
  const ctx = await requireOnboardingOwner();
  if (!ctx) return NOT_ALLOWED;
  const name = typeof studioName === "string" ? studioName.trim() : "";
  const owner = typeof ownerName === "string" ? ownerName.trim() : "";
  if (!name || name.length > 100 || !owner || owner.length > 100) return { ok: false, error: "invalid" };
  if (isReservedStudioName(name)) return { ok: false, error: "reserved_name" };
  const place = typeof address === "string" ? address.trim() : undefined;
  if (place && place.length > 300) return { ok: false, error: "address_too_long" };
  const supabase = await createClient();
  const { error } = await supabase.from("studios").update({ name, ...(place === undefined ? {} : { address: place || null }) }).eq("id", ctx.studioId);
  if (error) return { ok: false, error: "save_failed" };
  const profile = await supabase.rpc("update_own_practitioner_profile", {
    p_studio_id: ctx.studioId,
    p_display_name: owner,
    p_color: null,
  });
  if (profile.error || !profile.data) return { ok: false, error: "save_failed" };
  revalidatePath("/dashboard");
  return { ok: true };
}

export async function acknowledgeWelcomeAction(): Promise<OnboardingActionResult> {
  const ctx = await requireOnboardingOwner();
  if (!ctx) return NOT_ALLOWED;
  const res = await markStepAdvanced(ctx.studioId, "welcome", "timezone");
  captureServerEvent({
    actor: { kind: "user", id: ctx.practitionerId },
    event: "onboarding_wizard_started",
    properties: { studio_id: ctx.studioId },
  });
  return res;
}

// Security: session studio's owner only, before onboarding completes, zone within the payment country.
export async function confirmStudioTimezoneAction(
  timezone: string,
): Promise<OnboardingActionResult> {
  const ctx = await requireOnboardingOwner();
  if (!ctx) return NOT_ALLOWED;
  const row = await getOnboardingRow(ctx.studioId);
  if (row?.completed_at) return NOT_ALLOWED;

  const current = ctx.studio.timezone;
  const tz = parseStudioTimezone(timezone, current);
  if (!tz.ok) return { ok: false, error: tz.reason === "required" ? "timezone_required" : "timezone_invalid" };
  const jurisdiction = await getStudioPaymentJurisdiction(ctx.studioId);
  if (!jurisdiction.ok && jurisdiction.reason === "read_failed") return { ok: false, error: "save_failed" };
  const country = jurisdiction.ok ? jurisdiction.jurisdiction.country : null;
  if (!studioTimezoneChoices(country).includes(tz.value)) return { ok: false, error: "timezone_invalid" };

  if (tz.value !== current) {
    const supabase = await createClient();
    const { error } = await supabase.from("studios").update({ timezone: tz.value }).eq("id", ctx.studioId);
    if (error) return { ok: false, error: error.code === "23P01" ? "timezone_conflict" : "save_failed" };
    revalidatePath("/settings/booking", "layout");
    revalidatePath("/settings/availability");
    revalidatePath("/settings/studio", "layout");
    revalidatePath("/calendar");
  }
  const res = await markStepAdvanced(ctx.studioId, "timezone", "service");
  revalidatePath("/dashboard");
  return res;
}

export async function skipPaymentsAction(): Promise<OnboardingActionResult> {
  const ctx = await requireOnboardingOwner();
  if (!ctx) return NOT_ALLOWED;
  const res = await markStepSkipped(ctx.studioId, "payments", "done");
  return res;
}

export async function completeOnboardingAction(): Promise<OnboardingActionResult> {
  const ctx = await requireOnboardingOwner();
  if (!ctx) return NOT_ALLOWED;

  const model = await loadLiveModel(ctx);
  if (!model.requiredComplete) {
    return { ok: false, error: "not_ready" };
  }

  const res = await completeOnboarding(ctx.userId, ctx.studioId);
  if (!res.ok) {
    return { ok: false, error: "complete_failed" };
  }

  if (res.transitioned) {
    captureServerEvent({
      actor: { kind: "user", id: ctx.practitionerId },
      event: "onboarding_wizard_completed",
      properties: { studio_id: ctx.studioId },
    });
  }

  revalidatePath("/dashboard");
  return { ok: true };
}

export async function dismissOnboardingAction(): Promise<OnboardingActionResult> {
  const ctx = await requireOnboardingOwner();
  if (!ctx) return NOT_ALLOWED;
  const res = await dismissOnboarding(ctx.studioId);
  revalidatePath("/dashboard");
  return res;
}

export async function reopenOnboardingAction(): Promise<OnboardingActionResult> {
  const ctx = await requireOnboardingOwner();
  if (!ctx) return NOT_ALLOWED;
  const res = await reopenOnboarding(ctx.studioId);
  revalidatePath("/dashboard");
  return res;
}

export async function markCelebrationShownAction(): Promise<OnboardingActionResult> {
  const ctx = await requireOnboardingOwner();
  if (!ctx) return NOT_ALLOWED;

  const model = await loadLiveModel(ctx);
  if (!model.requiredComplete) {
    return { ok: false, error: "not_ready" };
  }

  const res = await markCelebrated(ctx.userId, ctx.studioId);
  if (!res.ok) return { ok: false, error: "celebrate_failed" };
  return { ok: true };
}
