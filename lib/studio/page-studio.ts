export const PAGE_STUDIO_HEADER = "x-hone-page-studio";
export const PAGE_STUDIO_PARAM = "page_studio";
export const PAGE_STUDIO_CHANNEL = "hone-page-studio";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PageStudioCheck =
  | { ok: true }
  | { ok: false; reason: "studio-switched"; pageStudioId: string; sessionStudioId: string };

// Security: a missing stamp (JavaScript off) is allowed, and a malformed one counts as missing, never trusted.
export function parsePageStudioId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  return UUID.test(value) ? value.toLowerCase() : null;
}

export function comparePageStudio(rawPageStudioId: string | null | undefined, sessionStudioId: string): PageStudioCheck {
  const pageStudioId = parsePageStudioId(rawPageStudioId);
  if (pageStudioId === null || pageStudioId === sessionStudioId.toLowerCase()) return { ok: true };
  return { ok: false, reason: "studio-switched", pageStudioId, sessionStudioId };
}

export function studioSwitchedMessage(otherStudioName: string | null): string {
  return `You switched to ${otherStudioName ?? "another studio"} in another tab, so nothing was saved here`;
}
