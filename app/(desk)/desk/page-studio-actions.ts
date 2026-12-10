"use server";

import { requireReceptionistWithStudio } from "@/lib/desk/guard";
import { comparePageStudio } from "@/lib/studio/page-studio";
import type { PageStudioStatus } from "@/components/page-studio-guard";

export async function deskPageStudioStatusAction(pageStudioId: string): Promise<PageStudioStatus> {
  const identity = await requireReceptionistWithStudio({ pageStudioId: null });
  return { switched: !comparePageStudio(pageStudioId, identity.studioId).ok, studioName: null };
}
