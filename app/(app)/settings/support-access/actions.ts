"use server";

import { revalidatePath } from "next/cache";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { failureCode } from "@/lib/logging/error-class";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";

type Target = { studioId: string; sessionId: string };
const OWNER_ONLY = "Only the studio owner can do this.";
const OWN_REQUEST = "You made this request yourself. Another owner of the studio has to answer it.";

async function run(studioId: string, target: Target, fn: "answer_support_request" | "stop_my_support_access", args: Record<string, unknown>, done: string): Promise<ActionResult> {
  if (studioId !== target.studioId) return actionFailed("You are in another studio now. Reload the page.");
  if (!STUDIO_ID_SHAPE.test(target.sessionId)) return actionFailed("Reload the page and try again.");
  const { data, error } = await (await createClient()).rpc(fn, { p_studio: studioId, p_session: target.sessionId, ...args });
  const status = (data as { status?: string } | null)?.status;
  if (error || !status) {
    console.error(`support_access_db_error:${fn}:${failureCode(error, data)}`);
    return actionFailed("That did not work. Nothing was changed. Try again.");
  }
  revalidatePath("/", "layout");
  return status === done ? ACTION_OK : actionFailed(status === "not_owner" ? OWNER_ONLY : status === "own_request" ? OWN_REQUEST : "This changed in the meantime. The page shows how it is now.");
}

export async function answerSupportRequestAction(input: Target & { allow: boolean }): Promise<ActionResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return actionFailed(OWNER_ONLY);
  const allow = input.allow === true;
  return run(studio.id, input, "answer_support_request", { p_allow: allow }, allow ? "allowed" : "refused");
}

export async function stopSupportAccessAction(input: Target): Promise<ActionResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return actionFailed(OWNER_ONLY);
  return run(studio.id, input, "stop_my_support_access", {}, "stopped");
}
