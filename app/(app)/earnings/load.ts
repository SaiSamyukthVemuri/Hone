import "server-only";

import { loadOwnBook } from "@/lib/commissions/own-source";
import type { requirePractitionerWithStudio } from "@/lib/supabase/queries";

// Security: the practitioner id comes from the session, never from the address.
export async function loadOwnPage({ practitioner, studio }: Awaited<ReturnType<typeof requirePractitionerWithStudio>>) {
  const own = await loadOwnBook(studio.id, practitioner.id);
  return { me: practitioner, studio, open: own && { ...own, serviceOf: new Map(own.source.visits.map((v) => [v.id, v.service])) } };
}
