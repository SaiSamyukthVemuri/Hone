import "server-only";

import { openBook } from "@/lib/commissions/book";
import { loadOwnSource } from "@/lib/commissions/own-source";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

// Security: the practitioner id comes from the session, never from the address.
export async function loadOwnPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const source = await loadOwnSource(studio.id, practitioner.id);
  if (!source) return { me: practitioner, studio, open: null };
  const book = openBook(source, practitioner.id);
  return { me: practitioner, studio, open: { source, entries: book.entries.filter((e) => e.practitioner === practitioner.id), book, serviceOf: new Map(source.visits.map((v) => [v.id, v.service])) } };
}
