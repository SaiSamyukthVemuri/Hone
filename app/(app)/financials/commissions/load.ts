import "server-only";

import { redirect } from "next/navigation";

import { loadBook, loadServices, loadTeam } from "@/lib/commissions/server";
import { COMMISSION_SETTINGS_PATH } from "@/lib/commissions/words";
import type { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export async function loadOwnerPage({ practitioner, studio }: Awaited<ReturnType<typeof requirePractitionerWithStudio>>) {
  if (practitioner.role !== "owner") return null;
  const [loaded, team, services] = await Promise.all([loadBook(studio.id), loadTeam(studio.id), loadServices(studio.id)]);
  if (!loaded) redirect(COMMISSION_SETTINGS_PATH);
  return { studio, ...loaded, team, services, names: new Map(team.map((p) => [p.id, p.name])), serviceOf: new Map(loaded.source.visits.map((v) => [v.id, v.service])) };
}
