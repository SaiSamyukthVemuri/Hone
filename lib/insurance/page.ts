import "server-only";

import { notFound } from "next/navigation";

import { todayInTz } from "@/lib/booking/tz";
import type { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { insuranceAccess } from "./server";

// Security: claims and money are the owner's. Anyone else gets the same page as a wrong address.
export async function ownerInsurance(who: Awaited<ReturnType<typeof requirePractitionerWithStudio>>) {
  if (who.practitioner.role !== "owner" || (await insuranceAccess(who.studio.id)).role !== "owner") notFound();
  return { studio: who.studio, today: todayInTz(who.studio.timezone) };
}
export async function loadPractitionerNames(studioId: string): Promise<Map<string, string>> {
  const { createClient } = await import("@/lib/supabase/server");
  const { data, error } = await (await createClient()).from("practitioners").select("id, display_name").eq("studio_id", studioId);
  if (error) throw new Error("Failed to load practitioners");
  return new Map(((data ?? []) as { id: string; display_name: string | null }[]).map((p) => [p.id, p.display_name ?? "Practitioner"]));
}
