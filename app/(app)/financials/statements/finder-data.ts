import { clientDisplayName } from "@/lib/clients/identity";
import { loadFinderClients, loadLastVisitDates, LAST_VISIT_MAX_CLIENTS } from "@/lib/finance/statement-directory-read";
import { FINDER_CLIENT_CAP, sameNameClientIds } from "@/lib/finance/statement-screen";

import type { ClientsViewProps } from "./clients-view";

export async function loadFinderState(
  practitioner: Parameters<typeof loadFinderClients>[0],
  studio: Parameters<typeof loadLastVisitDates>[1],
): Promise<ClientsViewProps["finder"]> {
  const found = await loadFinderClients(practitioner, studio);
  if (!(found.access === "granted" && found.ok)) return { state: "unavailable" };
  if (found.clients.length > FINDER_CLIENT_CAP) return { state: "too_many" };
  const sameName = sameNameClientIds(found.clients);
  const last = sameName.length <= LAST_VISIT_MAX_CLIENTS ? await loadLastVisitDates(practitioner, studio, sameName) : null;
  const options = found.clients.map((c) => ({ id: c.id, displayName: clientDisplayName({ name: c.name, preferred_name: c.preferredName }), archived: c.archived }));
  return { state: "ok", clients: options, lastVisits: last && last.access === "granted" && last.ok ? last.lastVisit : null };
}
