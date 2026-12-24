"use server";

import { revalidatePath } from "next/cache";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { commercialOperator, runCommand } from "@/lib/commercial/server";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { REASON_MAX, REASON_MIN, isSupportLength, isSupportPart } from "@/lib/support-access/support";

const FAILED = "That did not work. Nothing was changed. Try again.";

export async function requestSupportAction(input: { studioId: string; reason: string; parts: string[]; minutes: number }): Promise<ActionResult> {
  const operator = await commercialOperator("support_access_requested", input.studioId);
  if (!STUDIO_ID_SHAPE.test(input.studioId)) return actionFailed(FAILED);
  const reason = String(input.reason ?? "").trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) return actionFailed(`Write down why, in ${REASON_MIN} to ${REASON_MAX} characters.`);
  if (!Array.isArray(input.parts) || input.parts.length === 0 || !input.parts.every(isSupportPart)) return actionFailed("Choose at least one part.");
  if (!isSupportLength(input.minutes)) return actionFailed("Choose how long.");
  const answer = await runCommand(operator, "request_support_access", { p_studio: input.studioId, p_reason: reason, p_parts: input.parts, p_minutes: input.minutes }, { action: "support_access_requested", id: input.studioId });
  revalidatePath(`/admin/studios/${input.studioId}`, "layout");
  if (answer.status === "asked") return ACTION_OK;
  return actionFailed(answer.status === "already" ? "There is a request or open access already. Reload the page."
    : answer.status === "no_owner" ? "This studio has no other owner who can sign in, so nobody can allow it." : FAILED);
}

export async function stopSupportAction(studioId: string, sessionId: string): Promise<ActionResult> {
  const operator = await commercialOperator("support_access_stopped", studioId);
  if (![studioId, sessionId].every((id) => STUDIO_ID_SHAPE.test(id))) return actionFailed(FAILED);
  const answer = await runCommand(operator, "stop_support_access", { p_studio: studioId, p_session: sessionId }, { action: "support_access_stopped", id: studioId });
  revalidatePath(`/admin/studios/${studioId}`, "layout");
  return answer.status === "stopped" ? ACTION_OK : actionFailed(answer.status === "changed" ? "This changed in the meantime. The page shows how it is now." : FAILED);
}
