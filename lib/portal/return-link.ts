import type { PortalSessionState } from "./session";

export type PortalReturnTarget = {
  studioId: string;
  clientId: string;
  studioSlug: string | null;
  portalEnabled: boolean;
};

export type PortalReturn =
  | { kind: "open"; href: string }
  | { kind: "switch"; href: string }
  | { kind: "sign_in"; href: string }
  | { kind: "none" };

// Security: only a session for this exact studio and client may reopen the portal from a token page.
export function resolvePortalReturn(state: PortalSessionState, target: PortalReturnTarget): PortalReturn {
  if (!target.portalEnabled || !target.studioSlug) return { kind: "none" };
  const studio = encodeURIComponent(target.studioSlug);
  if (state.kind === "none") return { kind: "sign_in", href: `/portal/login?studio=${studio}` };
  if (
    state.kind === "active" &&
    state.session.studioId === target.studioId &&
    state.session.clientId === target.clientId
  ) {
    return { kind: "open", href: `/portal?studio=${studio}` };
  }
  return { kind: "switch", href: `/portal?studio=${studio}&switch=1` };
}

export function portalReturnHref(portal: PortalReturn): string | null {
  return portal.kind === "none" ? null : portal.href;
}
