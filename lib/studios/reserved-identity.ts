// Security: migration 0436 enforces these rules in the database; a unit test pins both copies.
export const STUDIO_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export const RESERVED_STUDIO_SLUG_PREFIX = "hone-";

export const RESERVED_STUDIO_SLUGS: readonly string[] = [
  "about",
  "abuse",
  "accept-invitation",
  "account",
  "accounts",
  "admin",
  "api",
  "app",
  "assets",
  "auth",
  "billing",
  "blog",
  "book",
  "calendar",
  "calendar-feed",
  "cancel",
  "cdn",
  "checkout",
  "clients",
  "contact",
  "dashboard",
  "data",
  "demo",
  "desk",
  "docs",
  "electrolysis-software",
  "email",
  "features",
  "financials",
  "getting-started",
  "help",
  "hone",
  "hostmaster",
  "ingest",
  "intake",
  "invitation",
  "invoice",
  "invoices",
  "legal",
  "login",
  "logout",
  "mail",
  "manage",
  "monitoring",
  "no-access",
  "no-reply",
  "noreply",
  "notifications",
  "official",
  "open-studio",
  "pay",
  "payments",
  "portal",
  "postmaster",
  "pricing",
  "privacy",
  "records",
  "reschedule",
  "resources",
  "root",
  "safety",
  "security",
  "settings",
  "sign-in",
  "sign-up",
  "signin",
  "signup",
  "sms-consent",
  "sms-terms",
  "staff",
  "static",
  "status",
  "stripe",
  "subscription-paused",
  "support",
  "system",
  "team",
  "terms",
  "trust",
  "verify",
  "waitlist",
  "webmaster",
  "www",
];

const RESERVED_SET: ReadonlySet<string> = new Set(RESERVED_STUDIO_SLUGS);

export function isReservedStudioSlug(slug: string): boolean {
  return RESERVED_SET.has(slug) || slug.startsWith(RESERVED_STUDIO_SLUG_PREFIX);
}

export const INVISIBLE_NAME_CHARS =
  "\\u00AD\\u034F\\u061C\\u17B4\\u17B5\\u180B-\\u180F\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u206F\\uFE00-\\uFE0F\\uFEFF";
const INVISIBLE = new RegExp(`[${INVISIBLE_NAME_CHARS}]|[\\u{E0000}-\\u{E007F}\\u{E0100}-\\u{E01EF}]`, "gu");

const LOOKALIKES: Readonly<Record<string, string>> = {
  "\u041D": "h",
  "\u04BA": "h",
  "\u04BB": "h",
  "\u043D": "h",
  "\u0397": "h",
  "\u03B7": "h",
  "\u041E": "o",
  "\u043E": "o",
  "\u039F": "o",
  "\u03BF": "o",
  "\u039D": "n",
  "\u03BD": "n",
  "\u0415": "e",
  "\u0435": "e",
  "\u0395": "e",
  "\u03B5": "e",
};
const LOOKALIKE_RE = new RegExp(`[${Object.keys(LOOKALIKES).join("")}]`, "g");

export function foldStudioName(name: string): string {
  return name
    .replace(INVISIBLE, "")
    .normalize("NFKC")
    .replace(LOOKALIKE_RE, (c) => LOOKALIKES[c] ?? c)
    .toLowerCase()
    .replace(/^[^a-z0-9]+/, "");
}

export const RESERVED_STUDIO_NAME_RE = /^hone(?![a-z0-9])/;

export function isReservedStudioName(name: string): boolean {
  return RESERVED_STUDIO_NAME_RE.test(foldStudioName(name));
}

export const RESERVED_STUDIO_NAME_MESSAGE =
  "Studio names can't start with Hone. Please choose another name.";
