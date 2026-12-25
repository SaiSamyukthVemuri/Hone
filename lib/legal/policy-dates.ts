export const POLICY_PUBLISHED_ON: string = "2026-12-24";

export const PREVIOUS_POLICY_DATE = "November 22, 2026";
export const PREVIOUS_POLICY_PATHS = { terms: "/terms/2026-11-22", privacy: "/privacy/2026-11-22" } as const;

// Constraint: publish and email every account holder the same day; 30 days are promised, one is spare.
const NOTICE_DAYS = 31;

const long = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "long" });

const dates = (published: string, existingAccountsFrom: string) => ({
  published,
  existingAccountsFrom,
  effective: `${published} (${existingAccountsFrom} for accounts that already existed)`,
});

function dayAt(day: string): number {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(day + "T00:00:00Z") : NaN;
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === day ? at : NaN;
}

export function existingAccountsDay(publishedOn: string = POLICY_PUBLISHED_ON): string | null {
  const at = dayAt(publishedOn);
  return Number.isNaN(at) ? null : new Date(at + NOTICE_DAYS * 86_400_000).toISOString().slice(0, 10);
}

const torontoDay = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(at);

export function policyPublished(at: Date = new Date(), publishedOn: string = POLICY_PUBLISHED_ON): boolean {
  return !Number.isNaN(dayAt(publishedOn)) && torontoDay(at) >= publishedOn;
}

export function policyDates(publishedOn: string = POLICY_PUBLISHED_ON, vercelEnv = process.env.VERCEL_ENV) {
  const at = dayAt(publishedOn);
  if (Number.isNaN(at)) {
    if (vercelEnv === "production") {
      throw new Error("Set POLICY_PUBLISHED_ON in lib/legal/policy-dates.ts to the publish date before a production build.");
    }
    return dates("[publish date]", "[31 days after the publish date]");
  }
  return dates(long(at), long(at + NOTICE_DAYS * 86_400_000));
}
