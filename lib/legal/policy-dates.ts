// Constraint: saved with each acceptance; "draft-" is unpublished. scripts/set-policy-publish-day.mjs sets it.
export const POLICY_PUBLISHED_ON: string = "draft-2026-12-25";

export const PREVIOUS_POLICY_DATE = "November 22, 2026";
export const PREVIOUS_POLICY_PATHS = { terms: "/terms/2026-11-22", privacy: "/privacy/2026-11-22" } as const;

// Constraint: publish and email every account holder the same day; 30 days are promised, one is spare.
const NOTICE_DAYS = 31;
const DRAFT = "draft-";
const NO_DAY = "Set the publish day of the Terms with scripts/set-policy-publish-day.mjs before a production build.";

const long = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "long" });

export type PolicyDates = { draft: boolean; published: string; existingAccountsFrom: string; effective: string };

function dayAt(day: string): number {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(day + "T00:00:00Z") : NaN;
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === day ? at : NaN;
}

export function existingAccountsDay(publishedOn: string = POLICY_PUBLISHED_ON): string | null {
  const at = dayAt(publishedOn);
  return Number.isNaN(at) ? null : new Date(at + NOTICE_DAYS * 86_400_000).toISOString().slice(0, 10);
}

const torontoDay = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(at);

export function policyPublished(at: Date, publishedOn: string = POLICY_PUBLISHED_ON): boolean {
  return !Number.isNaN(dayAt(publishedOn)) && torontoDay(at) >= publishedOn;
}

const TEST_SITE = "hone-staging-kappa.vercel.app";

// Security: only this one address is the test site; a missing, wrong or unknown address counts as the live site.
export const isTestSite = (origin = process.env.NEXT_PUBLIC_APP_ORIGIN, projectHost = process.env.VERCEL_PROJECT_PRODUCTION_URL): boolean =>
  origin?.replace(/\/$/, "") === `https://${TEST_SITE}` && (!projectHost || projectHost.endsWith(".vercel.app"));

// Security: the live site must never show a draft as Hone's Terms, so its build stops here.
export function refuseLiveDraft(publishedOn: string = POLICY_PUBLISHED_ON, vercelEnv = process.env.VERCEL_ENV, origin = process.env.NEXT_PUBLIC_APP_ORIGIN): void {
  const testSite = !!origin && !/^https?:\/\/([^/]*\.)?hone\.care(?=[:/]|$)/i.test(origin);
  if (publishedOn.startsWith(DRAFT) && vercelEnv === "production" && !testSite) throw new Error(NO_DAY);
}

export function policyDates(publishedOn: string = POLICY_PUBLISHED_ON): PolicyDates {
  const draft = publishedOn.startsWith(DRAFT);
  const at = dayAt(draft ? publishedOn.slice(DRAFT.length) : publishedOn);
  if (Number.isNaN(at)) throw new Error(NO_DAY);
  const published = long(at);
  if (draft) return { draft, published, existingAccountsFrom: `${NOTICE_DAYS} days after the publish day`, effective: "none, this is a draft" };
  const existingAccountsFrom = long(at + NOTICE_DAYS * 86_400_000);
  return { draft, published, existingAccountsFrom, effective: `${published} (${existingAccountsFrom} for accounts that already existed)` };
}