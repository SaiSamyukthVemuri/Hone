"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAdmin } from "@/lib/admin";
import { addPilotStudio, ALL_CONFIRM_PHRASE, logBlockedAttempt, removePilotStudio, ROLLOUT_MODES, setRolloutMode, type RolloutMode } from "@/lib/rollouts/admin-commands";
import { CHARTING_ROLLOUT_KEY } from "@/lib/rollouts/charting-rollout";
import { adminRollout, parseRolloutKey, type RolloutKey } from "@/lib/rollouts/rollout-keys";

export type RolloutActionResult = { ok: boolean; message: string };

const REFUSED = "That was refused. Nothing changed.";
const UNKNOWN = "The result is UNKNOWN: the change may or may not have been saved. Reload this page and check the current setting before trying again.";
const NO_SUCH_ROLLOUT = "Choose a rollout from the list.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Actor = { userId: string; email: string };

function rolloutKey(formData: FormData): RolloutKey | null {
  const raw = formData.get("key");
  return raw === null ? CHARTING_ROLLOUT_KEY : parseRolloutKey(raw);
}

async function authorize(
  blockedAction: "platform_rollout_mode_set" | "platform_rollout_studio_added" | "platform_rollout_studio_removed",
): Promise<{ actor: Actor } | { refusal: RolloutActionResult }> {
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

export async function setRolloutModeAction(formData: FormData): Promise<RolloutActionResult> {
  const auth = await authorize("platform_rollout_mode_set");
  if ("refusal" in auth) return auth.refusal;
  const key = rolloutKey(formData);
  if (!key) return { ok: false, message: NO_SUCH_ROLLOUT };
  const mode = formData.get("mode");
  if (typeof mode !== "string" || !(ROLLOUT_MODES as readonly string[]).includes(mode)) return { ok: false, message: "Choose Off, Pilot or All." };
  if (!(adminRollout(key).modes as readonly string[]).includes(mode)) return { ok: false, message: key === "studio_taxes" ? "Choose Off or All for taxes." : "This rollout can only be Off or Pilot." };
  if (mode === "all" && formData.get("confirm") !== ALL_CONFIRM_PHRASE) {
    return { ok: false, message: `To turn this on for every studio, type ${ALL_CONFIRM_PHRASE} exactly.` };
  }
  if (key === "studio_taxes" && mode === "all") {
    // Security: Require a complete newest-first read before restoring availability.
    try {
      const { data, error, count } = await createAdminClient()
        .from("studio_tax_settings")
        .select("studio_id,version,collection", { count: "exact" })
        .order("version", { ascending: false });
      if (error || !data || count !== data.length) return { ok: false, message: REFUSED };
      const seen = new Set<string>();
      for (const row of data) {
        if (seen.has(row.studio_id)) continue;
        if (row.collection !== "off") return { ok: false, message: "A studio has collection enabled. Review existing settings before making taxes available." };
        seen.add(row.studio_id);
      }
    } catch {
      return { ok: false, message: REFUSED };
    }
  }
  const out = await setRolloutMode(key, mode as RolloutMode, auth.actor);
  if (out.kind === "refused") return { ok: false, message: REFUSED };
  if (out.kind === "unknown") {
    revalidatePath("/admin/rollouts");
    return { ok: false, message: UNKNOWN };
  }
  revalidatePath("/admin/rollouts");
  return { ok: true, message: out.value === "unchanged" ? "Already set." : "Saved." };
}

export async function addPilotStudioAction(formData: FormData): Promise<RolloutActionResult> {
  const auth = await authorize("platform_rollout_studio_added");
  if ("refusal" in auth) return auth.refusal;
  const key = rolloutKey(formData);
  if (!key) return { ok: false, message: NO_SUCH_ROLLOUT };
  if (key === "studio_taxes") return { ok: false, message: NO_SUCH_ROLLOUT };
  const studioId = formData.get("studioId");
  if (typeof studioId !== "string" || !UUID.test(studioId)) return { ok: false, message: "Choose a studio from the list." };
  const out = await addPilotStudio(key, studioId.toLowerCase(), auth.actor);
  if (out.kind === "refused") return { ok: false, message: REFUSED };
  if (out.kind === "unknown") {
    revalidatePath("/admin/rollouts");
    return { ok: false, message: UNKNOWN };
  }
  if (out.value === "not_found") return { ok: false, message: "That studio was not found." };
  revalidatePath("/admin/rollouts");
  return { ok: true, message: out.value === "exists" ? "Already in the pilot." : "Added to the pilot." };
}

export async function removePilotStudioAction(formData: FormData): Promise<RolloutActionResult> {
  const auth = await authorize("platform_rollout_studio_removed");
  if ("refusal" in auth) return auth.refusal;
  const key = rolloutKey(formData);
  if (!key) return { ok: false, message: NO_SUCH_ROLLOUT };
  if (key === "studio_taxes") return { ok: false, message: NO_SUCH_ROLLOUT };
  const studioId = formData.get("studioId");
  if (typeof studioId !== "string" || !UUID.test(studioId)) return { ok: false, message: "Choose a studio from the list." };
  const out = await removePilotStudio(key, studioId.toLowerCase(), auth.actor);
  if (out.kind === "refused") return { ok: false, message: REFUSED };
  if (out.kind === "unknown") {
    revalidatePath("/admin/rollouts");
    return { ok: false, message: UNKNOWN };
  }
  revalidatePath("/admin/rollouts");
  return { ok: true, message: out.value === "absent" ? "It was not in the pilot." : "Removed from the pilot." };
}
