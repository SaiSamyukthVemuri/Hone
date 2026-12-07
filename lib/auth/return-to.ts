// HON-7. Return to a specific internal page after a signed-out visitor signs in.
//
// THE BOUNDARY. What survives the sign-in is never a path, a URL or any visitor-supplied text: it is the NAME of an entry in RETURN_TARGETS below,
// chosen by matching the request's exact pathname (and, for one entry, the exact query) against that table. The destination a callback redirects to
// is looked up from the table by name, so no input can make it point anywhere the table does not already say. That is why this cannot be an open
// redirect: there is nothing attacker-controlled left to redirect with.
//
// AUTHORITY IS NOT CARRIED. A target only says where to land; the destination page re-checks the signed-in user's role itself (Settings -> Waitlist
// refuses a non-owner), so a non-owner who signs in and lands there gets the page's refusal, not data.
//
// The #fragment is never sent to a server, so a link such as /settings/waitlist?followup=1#follow-up loses its fragment at the sign-in redirect.
// The query `followup=1` stands in for it: it selects the target whose destination carries the fragment.

import { WAITLIST_PATH } from "@/lib/waitlist/paths";
export const RETURN_TO_COOKIE = "hone_return_to";
export const RETURN_TO_COOKIE_MAX_AGE_SECONDS = 60 * 60;

type Target = { key: string; pathname: string; query: string; destination: string };

// Exact entries only. Extend deliberately, one reviewed line at a time.
export const RETURN_TARGETS: ReadonlyArray<Target> = [
  { key: "waitlist_followup", pathname: WAITLIST_PATH, query: "?followup=1", destination: `${WAITLIST_PATH}#follow-up` },
  { key: "waitlist", pathname: WAITLIST_PATH, query: "", destination: WAITLIST_PATH },
];

// #1878 (Sam): the Welcome to Hone link opens its studio on the first click, signed out included. ONE further shape may
// survive the sign-in: an exact path below with exactly one query parameter, `studio`, matching a strict UUID. Its key is
// the entry's prefix plus the lower-case UUID, and its destination is rebuilt from the table's path and that UUID alone,
// so nothing the visitor typed is ever used as a path. The UUID grants nothing: /open-studio re-checks ownership after
// sign-in, and the acceptance page acts only for the session's own invitation.
//
// #1878 (Codex P2 4819147929): a subscription email opens the billed studio's subscription page. An entry may name ONE
// `next` page. The query is read by its parameters, not its spelling: exactly `studio`, or `studio` then `next`, nothing
// else, and `next` must equal the entry's own constant. The deployed middleware sees the query re-serialized
// (`next=%2Fsettings%2Fsubscription`, found on the Twin), so both spellings are the same value. `next` is never used as a
// destination: the entry's constant is the page, so it cannot point anywhere else.
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** The pages /open-studio may land on after opening a studio, besides the default (the Dashboard). Exactly these. */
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
// The parameter names are case sensitive; the UUID's hex digits may arrive in either case and are carried in lower case.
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

/** The link that opens a studio for its owner, optionally on one allowlisted page: the only spelling the sign-in carries. */
export function openStudioPath(studioId: string, next?: OpenStudioNext): string {
  return "/open-studio?studio=" + studioId + (next && OPEN_STUDIO_NEXT.includes(next) ? "&next=" + next : "");
}

/** The target key for a signed-out request, or null. `search` is the raw query string including the leading "?" (or ""). */
export function returnToKeyFor(pathname: string, search: string): string | null {
  if (typeof pathname !== "string" || typeof search !== "string") return null;
  // A trailing slash is the same page; nothing else is normalised.
  const p = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const hit = RETURN_TARGETS.find((t) => t.pathname === p && t.query === search);
  if (hit) return hit.key;
  const q = STUDIO_RETURN_TARGETS.some((t) => t.pathname === p) ? studioQuery(search) : null;
  const studio = q ? STUDIO_RETURN_TARGETS.find((t) => t.pathname === p && t.next === q.next) : undefined;
  return studio && q ? studio.prefix + q.studio : null;
}

/** The internal destination for a stored key, or null for anything that is not exactly one of the table's keys. */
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

/** The studio a studio destination names (exactly one of the destinations returnToDestination gives), else null. */
export function returnToStudio(destination: unknown): string | null {
  if (typeof destination !== "string") return null;
  for (const t of STUDIO_RETURN_TARGETS) {
    const m = destinationFor(t).exec(destination);
    if (m) return m[1];
  }
  return null;
}

/** Read the return-to key from a Cookie header without any framework dependency. Returns the raw value only if it is a known key. */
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
