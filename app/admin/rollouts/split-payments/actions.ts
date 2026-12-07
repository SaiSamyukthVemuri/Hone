"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/admin";
import { addSplitPaymentsPilotStudio, logBlockedAttempt, removeSplitPaymentsPilotStudio } from "@/lib/rollouts/admin-commands";

export type SplitPilotActionResult = { ok: boolean; message: string };

const PAGE = "/admin/rollouts/split-payments";
const REFUSED = "That was refused. Nothing changed.";
const UNKNOWN = "The result is UNKNOWN: the change may or may not have been saved. Reload this page and check the pilot list before trying again.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Actor = { userId: string; email: string };

// Security: the actor comes from the authenticated session after isAdmin, never from form data. A signed-in non-admin is logged by user id only.
async function authorize(blockedAction: "platform_rollout_studio_added" | "platform_rollout_studio_removed"): Promise<{ actor: Actor } | { refusal: SplitPilotActionResult }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { refusal: { ok: false, message: "Not authorized." } };
  if (!isAdmin(user) || !user.email) {
    await logBlockedAttempt(user.id, blockedAction);
    return { refusal: { ok: false, message: "Not authorized." } };
  }
  return { actor: { userId: user.id, email: user.email } };
}

export async function enrolSplitPaymentsStudioAction(formData: FormData): Promise<SplitPilotActionResult> {
  const auth = await authorize("platform_rollout_studio_added");
  if ("refusal" in auth) return auth.refusal;
  const studioId = formData.get("studioId");
  if (typeof studioId !== "string" || !UUID.test(studioId)) return { ok: false, message: "Choose a studio from the list." };
  const out = await addSplitPaymentsPilotStudio(studioId.toLowerCase(), auth.actor);
  if (out.kind === "refused") return { ok: false, message: REFUSED };
  revalidatePath(PAGE);
  if (out.kind === "unknown") return { ok: false, message: UNKNOWN };
  if (out.value === "not_found") return { ok: false, message: "That studio was not found." };
  return { ok: true, message: out.value === "exists" ? "Already in the split payments pilot." : "Added to the split payments pilot." };
}

export async function unenrolSplitPaymentsStudioAction(formData: FormData): Promise<SplitPilotActionResult> {
  const auth = await authorize("platform_rollout_studio_removed");
  if ("refusal" in auth) return auth.refusal;
  const studioId = formData.get("studioId");
  if (typeof studioId !== "string" || !UUID.test(studioId)) return { ok: false, message: "Choose a studio from the list." };
  const out = await removeSplitPaymentsPilotStudio(studioId.toLowerCase(), auth.actor);
  if (out.kind === "refused") return { ok: false, message: REFUSED };
  revalidatePath(PAGE);
  if (out.kind === "unknown") return { ok: false, message: UNKNOWN };
  return { ok: true, message: out.value === "absent" ? "It was not in the split payments pilot." : "Removed from the split payments pilot." };
}
