// Constraint: saved with each acceptance; "draft-" is unpublished. scripts/set-policy-publish-day.mjs sets it.
export const POLICY_PUBLISHED_ON: string = "2026-12-27";
// Constraint: Privacy and the SMS Terms changed again with texting; 0664 saves this later day.
export const PRIVACY_PUBLISHED_ON: string = "2026-12-28";
export const EARLIER_PRIVACY_PATH = `/privacy/${POLICY_PUBLISHED_ON}`;

// Constraint: counted from the day a person's own email was sent; 30 days are promised, one is spare.
const NOTICE_DAYS = 31;
const DRAFT = "draft-";
const NO_DAY = "Set the publish day of the Terms with scripts/set-policy-publish-day.mjs before a production build.";

const long = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "long" });

// Constraint: names the corrected version; its address never changes.
export const CORRECTED_DAY: string = "2026-12-27";
export const POLICY_CORRECTED_ON = long(Date.parse(CORRECTED_DAY + "T00:00:00Z"));
export const PREVIOUS_POLICY = `November 22, 2026, corrected on ${POLICY_CORRECTED_ON}`;
export const PREVIOUS_POLICY_PATHS = { terms: "/terms/2026-11-22-corrected", privacy: "/privacy/2026-11-22-corrected", smsTerms: "/sms-terms/2026-11-22" } as const;
export const EARLIER_POLICY_PATHS: readonly string[] = [...Object.values(PREVIOUS_POLICY_PATHS), "/terms/2026-11-22", "/privacy/2026-11-22", EARLIER_PRIVACY_PATH];

export type PolicyDates = { draft: boolean; published: string; effective: string };

function dayAt(day: string): number {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(day + "T00:00:00Z") : NaN;
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === day ? at : NaN;
}

type Before = { day: string; name: string; paths: { terms: string; privacy: string } };

// Constraint: both versions may share one day, so a day is never a name or an address.
export function mixedUpWith(publishedOn: string, before: Before = { day: CORRECTED_DAY, name: PREVIOUS_POLICY, paths: PREVIOUS_POLICY_PATHS }): string | null {
  const day = publishedOn.replace(DRAFT, "");
  if (!(dayAt(day) >= dayAt(before.day))) return `The new version (${day}) must not be older than the correction (${before.day}).`;
  if (before.name === long(dayAt(day))) return "The earlier version has the same name as the new one.";
  if (before.paths.terms === "/terms/" + day || before.paths.privacy === "/privacy/" + day) return "The earlier version has the address that the new one needs later.";
  return null;
}

export function existingAccountsDay(toldOn: string = POLICY_PUBLISHED_ON): string | null {
  const at = dayAt(toldOn);
  return Number.isNaN(at) ? null : new Date(at + NOTICE_DAYS * 86_400_000).toISOString().slice(0, 10);
}

export function appliesAfterNotice(sentOn: string): string {
  const day = existingAccountsDay(sentOn);
  if (day === null) throw new Error("not a day");
  return long(dayAt(day));
}

const torontoDay = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(at);

export function policyPublished(at: Date, publishedOn: string = POLICY_PUBLISHED_ON): boolean {
  return !Number.isNaN(dayAt(publishedOn)) && torontoDay(at) >= publishedOn;
}

const TEST_SITE = "hone-staging-kappa.vercel.app";

// Security: only this one address is the test site; a missing, wrong or unknown address counts as the live site.
export const isTestSite = (origin = process.env.NEXT_PUBLIC_APP_ORIGIN, projectHost = process.env.VERCEL_PROJECT_PRODUCTION_URL): boolean =>
  origin?.replace(/\/$/, "") === `https://${TEST_SITE}` && (!projectHost || projectHost.endsWith(".vercel.app"));

// Security: the live site must never show a draft as Hone's Terms, so only the known test site builds one.
export function refuseLiveDraft(
  publishedOn: string = POLICY_PUBLISHED_ON,
  vercelEnv = process.env.VERCEL_ENV,
  origin = process.env.NEXT_PUBLIC_APP_ORIGIN,
  projectHost = process.env.VERCEL_PROJECT_PRODUCTION_URL,
): void {
  if (publishedOn.startsWith(DRAFT) && vercelEnv === "production" && !isTestSite(origin, projectHost)) throw new Error(NO_DAY);
}

export function policyDates(publishedOn: string = POLICY_PUBLISHED_ON): PolicyDates {
  const draft = publishedOn.startsWith(DRAFT);
  const at = dayAt(draft ? publishedOn.slice(DRAFT.length) : publishedOn);
  if (Number.isNaN(at)) throw new Error(NO_DAY);
  const published = long(at);
  return { draft, published, effective: draft ? "none, this is a draft" : `${published} for new accounts, and the day named in our email for accounts that already existed` };
}
