"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { parseProfile } from "@/lib/portal/profile";
import { profileRevision, readProfile } from "@/lib/portal/profile-server";

export async function saveProfile(revision: string, form: FormData): Promise<{ error: string | null; revision?: string }> {
  const auth = await requirePortalSessionForAction("Please sign in again.");
  if (!auth.ok) return { error: auth.error };
  const { session } = auth;
  const edits = parseProfile(form);
  const invalid = "Check the length and characters in each field.";
  if (!edits) return { error: invalid };
  const conflict = "Your profile changed. Reload the page to review it before saving.";
  const unavailable = "Your profile could not be saved. Try again later.";
  try {
    const current = await readProfile(session);
    if (!current || current.revision !== revision) return { error: conflict };
    if (current.data.preferred_name && !edits.preferred_name && !form.has("confirm_remove")) {
      return { error: "Confirm removal of your preferred name to save." };
    }
    const { data, error } = await createAdminClient().rpc("portal_edit_profile", {
      p_session: session.id, p_studio: session.studioId, p_client: session.clientId,
      p_expected: current.expected, p_values: edits,
    });
    if (error) return { error: unavailable };
    if (data === "invalid") return { error: invalid };
    if (data === "stale") return { error: conflict };
    if (data === "refused") return { error: "Please sign in again." };
    if (data !== "saved") return { error: unavailable };
    after(() => {
      revalidatePath("/portal");
      revalidatePath(`/clients/${session.clientId}`);
    });
    return { error: null, revision: profileRevision(session, edits) };
  } catch {
    return { error: "We couldn’t confirm your update. Reload to check your profile." };
  }
}
