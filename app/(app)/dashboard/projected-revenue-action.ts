"use server";

import { loadAheadView, type AheadView } from "@/lib/finance/booked-ahead-view";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export async function showProjectedRevenueAction(studioId: string): Promise<AheadView | null> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  // Security: only the owner of the studio this page was opened for; no client name leaves here.
  if (practitioner.role !== "owner" || studioId !== studio.id) return null;
  const view = await loadAheadView(studio, practitioner, "next");
  return view?.ok ? { ...view, days: view.days.map((d) => ({ ...d, visits: [] })) } : view;
}
