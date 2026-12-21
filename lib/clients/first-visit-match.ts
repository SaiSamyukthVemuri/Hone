export type FirstVisitMatch = { clientId: string; linked: boolean };

export function firstVisitMatchFor(client: unknown): FirstVisitMatch | null {
  const c = client as {
    first_visit_isolated_at?: string | null;
    first_visit_match_client_id?: string | null;
    first_visit_linked_client_id?: string | null;
  };
  if (!c || c.first_visit_isolated_at == null) return null;
  if (c.first_visit_linked_client_id) return { clientId: c.first_visit_linked_client_id, linked: true };
  if (c.first_visit_match_client_id) return { clientId: c.first_visit_match_client_id, linked: false };
  return null;
}
