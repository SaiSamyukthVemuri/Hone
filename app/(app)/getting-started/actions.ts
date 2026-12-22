"use server";

import { redirect } from "next/navigation";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { captureServerEvent } from "@/lib/analytics/server";
import { continueFrom, isSetupStepKey, setupStepHref } from "@/lib/onboarding/setup-guide";
import { loadSetupGuide } from "@/lib/onboarding/setup-guide-read";

export type SetupActionState = { message: string } | null;

const OWNER_ONLY = { message: "Only the studio owner can set up the studio." };

export async function continueSetupAction(_previous: SetupActionState, form: FormData): Promise<SetupActionState> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return OWNER_ONLY;

  const guide = await loadSetupGuide(practitioner, studio);
  if (!guide) return OWNER_ONLY;

  const key = form.get("from");
  const path = form.get("path");
  const target = continueFrom(guide, isSetupStepKey(key) && typeof path === "string" ? { key, path } : null);
  if (target.kind === "unfinished") return { message: `Not finished yet. ${target.step.detail}` };
  if (target.kind === "overview") redirect("/getting-started");

  const { step } = target;
  if (step.newTab) redirect("/getting-started");
  captureServerEvent({
    actor: { kind: "studio", id: studio.id },
    event: "setup_step_opened",
    properties: { studio_id: studio.id, setup_step: step.key, setup_steps_done: guide.doneCount },
  });
  redirect(setupStepHref(step) ?? "/getting-started");
}

export async function finishSetupAction(): Promise<SetupActionState> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return OWNER_ONLY;

  const guide = await loadSetupGuide(practitioner, studio);
  if (!guide?.complete) return { message: "Setup is not finished yet. Reload this page to see what is left." };

  captureServerEvent({
    actor: { kind: "studio", id: studio.id },
    event: "setup_guide_completed",
    properties: { studio_id: studio.id, setup_steps_done: guide.doneCount },
  });
  redirect("/dashboard");
}
