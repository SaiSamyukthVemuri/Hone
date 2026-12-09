"use server";

import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { readGettingStartedComplete } from "@/lib/onboarding/getting-started";

export async function gettingStartedCompleteAction(): Promise<boolean> {
  let context: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    context = await getCurrentPractitionerWithStudio();
  } catch {
    return false;
  }
  const { practitioner, studio } = context;
  if (practitioner.role !== "owner") return false;
  return readGettingStartedComplete(
    { id: studio.id, name: studio.name, slug: studio.slug },
    practitioner.display_name?.trim() || practitioner.email,
    { viewerIsOwner: true },
  );
}
