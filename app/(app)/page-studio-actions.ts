"use server";

import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { comparePageStudio } from "@/lib/studio/page-studio";
import type { PageStudioStatus } from "@/components/page-studio-guard";

export async function pageStudioStatusAction(pageStudioId: string): Promise<PageStudioStatus> {
  const { studio } = await getCurrentPractitionerWithStudio({ pageStudioId: null });
  return comparePageStudio(pageStudioId, studio.id).ok ? { switched: false, studioName: null } : { switched: true, studioName: studio.name };
}
