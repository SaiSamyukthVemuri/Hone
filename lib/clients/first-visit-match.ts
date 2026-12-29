import type { Client } from "@/lib/types/database";

export type FirstVisitMatch = { clientId: string; linked: boolean };

export function firstVisitMatchFor(client: unknown): FirstVisitMatch | null {
  const c = client as Pick<Client, "first_visit_isolated_at" | "first_visit_match_client_id" | "first_visit_linked_client_id"> | null;
  if (!c || c.first_visit_isolated_at == null) return null;
  if (c.first_visit_linked_client_id) return { clientId: c.first_visit_linked_client_id, linked: true };
  if (c.first_visit_match_client_id) return { clientId: c.first_visit_match_client_id, linked: false };
  return null;
}
