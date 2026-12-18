import { WAITLIST_PATH } from "@/lib/waitlist/paths";
export const RETURN_TO_COOKIE = "hone_return_to";
export const RETURN_TO_COOKIE_MAX_AGE_SECONDS = 60 * 60;

type Target = { key: string; pathname: string; query: string; destination: string };

export const RETURN_TARGETS: ReadonlyArray<Target> = [
  { key: "waitlist_followup", pathname: WAITLIST_PATH, query: "?followup=1", destination: `${WAITLIST_PATH}#follow-up` },
  { key: "waitlist", pathname: WAITLIST_PATH, query: "", destination: WAITLIST_PATH },
];

export function returnToKeyFor(pathname: string, search: string): string | null {
  if (typeof pathname !== "string" || typeof search !== "string") return null;
  const p = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const hit = RETURN_TARGETS.find((t) => t.pathname === p && t.query === search);
  return hit ? hit.key : null;
}

export function returnToDestination(key: unknown): string | null {
  if (typeof key !== "string") return null;
  const hit = RETURN_TARGETS.find((t) => t.key === key);
  return hit ? hit.destination : null;
}

export function returnToKeyFromCookieHeader(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== RETURN_TO_COOKIE) continue;
    const value = part.slice(i + 1).trim();
    return returnToDestination(value) ? value : null;
  }
  return null;
}
