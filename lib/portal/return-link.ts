import type { PortalSessionState } from "./session";

export type PortalOwner = { studioId: string; clientId: string; studioSlug: string | null };

export type PortalAccessDecision =
  | { kind: "render" }
  | { kind: "sign_in" }
  | { kind: "switch" };

export type PortalEntryView = "appointments";

const isPortalEntryView = (view: unknown): view is PortalEntryView => view === "appointments";

export function portalLinkForAppointment(token: string, portalEnabled: boolean, view?: PortalEntryView): string | null {
  if (!portalEnabled || !token) return null;
  return `/manage/${encodeURIComponent(token)}/portal${view ? `?view=${view}` : ""}`;
}

export function portalStudioPath(studioSlug: string, view: unknown): string {
  return `/portal?studio=${encodeURIComponent(studioSlug)}${isPortalEntryView(view) ? `&view=${view}` : ""}`;
}

// Security: only a live session for the appointment's own studio and client renders the portal.
export function decidePortalAccess(state: PortalSessionState, owner: PortalOwner | null): PortalAccessDecision {
  if (state.kind === "none") return { kind: "sign_in" };
  if (
    owner &&
    state.kind === "active" &&
    state.session.studioId === owner.studioId &&
    state.session.clientId === owner.clientId
  ) {
    return { kind: "render" };
  }
  return { kind: "switch" };
}
