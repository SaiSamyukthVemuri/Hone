"use server";

import { notificationsViewer } from "@/lib/notifications/viewer";
import { parseSoundPreferences, withSoundPreferences } from "@/lib/sounds/preferences";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export type SaveSoundsResult = { ok: boolean };

export async function saveSoundPreferencesAction(viewer: unknown, value: unknown): Promise<SaveSoundsResult> {
  const preferences = parseSoundPreferences(value);
  if (!preferences) return { ok: false };
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    // Security: a page left open for another person or studio must not save here.
    if (viewer !== notificationsViewer(studio.id, practitioner.id)) return { ok: false };
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false };
    const { error } = await supabase.auth.updateUser({ data: withSoundPreferences(user.user_metadata, studio.id, preferences) });
    return { ok: !error };
  } catch {
    return { ok: false };
  }
}
