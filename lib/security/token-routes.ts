import { WAITLIST_TEXTS_RECONSENT_PATH } from "../waitlist/paths";

// Security: these routes carry a replayable bearer credential in the path; possession of the URL is access.
export const TOKEN_ROUTE_PREFIXES = [
  "/portal/verify",
  "/portal/signup",
  "/cancel",
  "/reschedule",
  "/manage",
  "/intake",
  "/calendar-feed",
  "/invitation",
  "/text-consent",
  WAITLIST_TEXTS_RECONSENT_PATH,
] as const;

export type TokenRoutePrefix = (typeof TOKEN_ROUTE_PREFIXES)[number];

export const TOKEN_ROUTE_PATTERNS: string[] = TOKEN_ROUTE_PREFIXES.map(
  (prefix) => `${prefix}/:token*`,
);

export const TOKEN_PLACEHOLDER = "[Redacted]";

// Security: consume ? and # too, so a token URL's query and fragment are redacted.
const URL_TERMINATORS = "\\s\"'`<>(),;";

const TOKEN_PATH_RE = new RegExp(
  `(${[...TOKEN_ROUTE_PREFIXES]
    .sort((a, b) => b.length - a.length)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")})/[^${URL_TERMINATORS}]*`,
  "gi",
);

// Security: a booking address names the studio. A route template ("[slug]") stays readable.
export function hideStudioInPath(input: string): string {
  return input.replace(/(\/book\/)(?!\[|%5B)[^\s"'`<>(),;/?#]+/gi, "$1[studio]");
}

export function canonicalizeTokenPaths(input: string): string {
  return input.replace(
    TOKEN_PATH_RE,
    (_match, prefix: string) => `${prefix}/${TOKEN_PLACEHOLDER}`,
  );
}
