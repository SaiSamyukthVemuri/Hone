import { WAITLIST_PATH } from "@/lib/waitlist/paths";
export const RETURN_TO_COOKIE = "hone_return_to";
export const RETURN_TO_COOKIE_MAX_AGE_SECONDS = 60 * 60;

type Target = { key: string; pathname: string; query: string; destination: string };

export const RETURN_TARGETS: ReadonlyArray<Target> = [
  { key: "waitlist_followup", pathname: WAITLIST_PATH, query: "?followup=1", destination: `${WAITLIST_PATH}#follow-up` },
  { key: "waitlist", pathname: WAITLIST_PATH, query: "", destination: WAITLIST_PATH },
];

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const OPEN_STUDIO_NEXT = ["/settings/subscription"] as const;
export type OpenStudioNext = (typeof OPEN_STUDIO_NEXT)[number];
type StudioTarget = { prefix: string; pathname: string; next?: OpenStudioNext };
export const STUDIO_RETURN_TARGETS: ReadonlyArray<StudioTarget> = [
  { prefix: "open_studio_", pathname: "/open-studio" },
  { prefix: "open_studio_subscription_", pathname: "/open-studio", next: "/settings/subscription" },
  { prefix: "accept_invitation_", pathname: "/accept-invitation" },
];
const after = (t: StudioTarget) => (t.next ? "&next=" + t.next : "");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const ANY_CASE_UUID = new RegExp(`^${UUID.replace(/a-f/g, "a-fA-F")}$`);
function studioQuery(search: string): { studio: string; next: string | undefined } | null {
  if (!search.startsWith("?")) return null;
  const params = [...new URLSearchParams(search.slice(1))];
  const [first, second] = params;
  if (params.length > 2 || first?.[0] !== "studio" || (second !== undefined && second[0] !== "next")) return null;
  if (!ANY_CASE_UUID.test(first[1])) return null;
  return { studio: first[1].toLowerCase(), next: second?.[1] };
}
const keyFor = (t: StudioTarget) => new RegExp(`^${escape(t.prefix)}(${UUID})$`);
const destinationFor = (t: StudioTarget) => new RegExp(`^${escape(t.pathname)}\\?studio=(${UUID})${escape(after(t))}$`);

export function openStudioPath(studioId: string, next?: OpenStudioNext): string {
  return "/open-studio?studio=" + studioId + (next && OPEN_STUDIO_NEXT.includes(next) ? "&next=" + next : "");
}

export function returnToKeyFor(pathname: string, search: string): string | null {
  if (typeof pathname !== "string" || typeof search !== "string") return null;
  const p = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const hit = RETURN_TARGETS.find((t) => t.pathname === p && t.query === search);
  if (hit) return hit.key;
  const q = STUDIO_RETURN_TARGETS.some((t) => t.pathname === p) ? studioQuery(search) : null;
  const studio = q ? STUDIO_RETURN_TARGETS.find((t) => t.pathname === p && t.next === q.next) : undefined;
  return studio && q ? studio.prefix + q.studio : null;
}

export function returnToDestination(key: unknown): string | null {
  if (typeof key !== "string") return null;
  const hit = RETURN_TARGETS.find((t) => t.key === key);
  if (hit) return hit.destination;
  for (const t of STUDIO_RETURN_TARGETS) {
    const m = keyFor(t).exec(key);
    if (m) return `${t.pathname}?studio=${m[1]}${after(t)}`;
  }
  return null;
}

export function returnToStudio(destination: unknown): string | null {
  if (typeof destination !== "string") return null;
  for (const t of STUDIO_RETURN_TARGETS) {
    const m = destinationFor(t).exec(destination);
    if (m) return m[1];
  }
  return null;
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
