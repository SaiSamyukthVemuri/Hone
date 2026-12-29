import "server-only";
import { createClient } from "@/lib/supabase/server";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type {
  StudioOnboarding,
  WelcomeEmailStatus,
} from "@/lib/types/database";
import type { OnboardingPersisted, OnboardingStepKey } from "./steps";

const TABLE = "studio_onboarding";
const COLUMNS =
  "studio_id, status, current_step, completed_steps, skipped_steps, dismissed_at, completed_at, celebrated_at, welcome_email_status, welcome_email_attempt_id, welcome_email_last_attempted_at, welcome_email_last_sent_at, created_at, updated_at";

function uniq(values: string[]): string[] {
  return [...new Set(values)];
}

export function toPersisted(
  row: StudioOnboarding | null,
): OnboardingPersisted {
  return {
    currentStep: row?.current_step ?? "welcome",
    completedSteps: row?.completed_steps ?? [],
    skippedSteps: row?.skipped_steps ?? [],
    dismissedAt: row?.dismissed_at ?? null,
    completedAt: row?.completed_at ?? null,
    celebratedAt: row?.celebrated_at ?? null,
  };
}

export async function getOnboardingRow(
  studioId: string,
): Promise<StudioOnboarding | null> {
  const supabase = await createClient();
  const { data } = await supabase
    .from(TABLE)
    .select(COLUMNS)
    .eq("studio_id", studioId)
    .maybeSingle();
  return (data as StudioOnboarding | null) ?? null;
}

type OnboardingPatch = {
  status?: StudioOnboarding["status"];
  current_step?: string;
  completed_steps?: string[];
  skipped_steps?: string[];
  dismissed_at?: string | null;
  completed_at?: string | null;
  celebrated_at?: string | null;
};

async function upsertOwner(
  studioId: string,
  patch: OnboardingPatch,
): Promise<{ ok: boolean; error?: string }> {
  const supabase = await createClient();
  const { error } = await supabase
    .from(TABLE)
    .upsert({ studio_id: studioId, ...patch }, { onConflict: "studio_id" });
  if (error) {
    return { ok: false, error: userFacingDbFailure("save your setup progress", error, "onboarding_state_save_failed") };
  }
  return { ok: true };
}

export async function setCurrentStep(
  studioId: string,
  stepKey: OnboardingStepKey,
): Promise<{ ok: boolean; error?: string }> {
  return upsertOwner(studioId, { current_step: stepKey, status: "in_progress" });
}

export async function acknowledgeWelcome(studioId: string): Promise<{ ok: boolean; transitioned: boolean }> {
  const db = await createClient();
  const { error: seedError } = await db.from("studio_onboarding").upsert(
    { studio_id: studioId },
    { onConflict: "studio_id", ignoreDuplicates: true },
  );
  if (seedError) return { ok: false, transitioned: false };
  const { data, error } = await db.from("studio_onboarding")
    .update({ completed_steps: ["welcome"], current_step: "timezone", status: "in_progress" })
    .eq("studio_id", studioId)
    .eq("completed_steps", "{}")
    .is("completed_at", null)
    .select("studio_id");
  return { ok: !error, transitioned: !error && data?.length === 1 };
}

export async function markStepAdvanced(
  studioId: string,
  stepKey: OnboardingStepKey,
  nextStep: OnboardingStepKey,
): Promise<{ ok: boolean; error?: string }> {
  const row = await getOnboardingRow(studioId);
  const completed = uniq([...(row?.completed_steps ?? []), stepKey]);
  return upsertOwner(studioId, {
    completed_steps: completed,
    current_step: nextStep,
    status: "in_progress",
  });
}

export async function markStepSkipped(
  studioId: string,
  stepKey: OnboardingStepKey,
  nextStep: OnboardingStepKey,
): Promise<{ ok: boolean; error?: string }> {
  const row = await getOnboardingRow(studioId);
  const skipped = uniq([...(row?.skipped_steps ?? []), stepKey]);
  return upsertOwner(studioId, {
    skipped_steps: skipped,
    current_step: nextStep,
    status: "in_progress",
  });
}

export async function dismissOnboarding(
  studioId: string,
): Promise<{ ok: boolean; error?: string }> {
  return upsertOwner(studioId, { dismissed_at: new Date().toISOString() });
}

export async function reopenOnboarding(
  studioId: string,
): Promise<{ ok: boolean; error?: string }> {
  return upsertOwner(studioId, { dismissed_at: null, status: "in_progress" });
}

function logOnboardingDbError(op: "complete" | "celebrate", code: string): void {
  console.error(`onboarding_action_db_error:${op}:${code}`);
}

export async function completeOnboarding(
  userId: string,
  studioId: string,
): Promise<{ ok: boolean; transitioned: boolean }> {
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("admin_complete_onboarding", {
    p_user_id: userId,
    p_studio_id: studioId,
  });
  if (error) {
    logOnboardingDbError("complete", "rpc_failed");
    return { ok: false, transitioned: false };
  }
  return { ok: true, transitioned: data === true };
}

export async function markCelebrated(
  userId: string,
  studioId: string,
): Promise<{ ok: boolean }> {
  const admin = createAdminClient();
  const { error } = await admin.rpc("admin_mark_onboarding_celebrated", {
    p_user_id: userId,
    p_studio_id: studioId,
  });
  if (error) {
    logOnboardingDbError("celebrate", "rpc_failed");
    return { ok: false };
  }
  return { ok: true };
}

export type WelcomeEmailClaim = {
  attemptId: string | null;
  error: boolean;
};

export async function claimWelcomeEmailAttempt(
  admin: ReturnType<typeof createAdminClient>,
  studioId: string,
): Promise<WelcomeEmailClaim> {
  const { data, error } = await admin.rpc("claim_welcome_email_attempt", {
    p_studio_id: studioId,
  });
  if (error) return { attemptId: null, error: true };
  return { attemptId: (data as string | null) ?? null, error: false };
}

export async function recordWelcomeEmailResult(
  admin: ReturnType<typeof createAdminClient>,
  studioId: string,
  attemptId: string,
  status: Exclude<WelcomeEmailStatus, "sending">,
): Promise<{ applied: boolean; error: boolean }> {
  const { data, error } = await admin.rpc("record_welcome_email_result", {
    p_studio_id: studioId,
    p_attempt_id: attemptId,
    p_status: status,
  });
  if (error) return { applied: false, error: true };
  return { applied: data === true, error: false };
}
