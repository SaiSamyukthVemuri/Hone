export function declineOwnerEmailActivation(): { enabled: false } | { enabled: true; since: Date } {
  if (process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_ENABLED !== "true") return { enabled: false };
  const raw = process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_SINCE;
  if (!raw || !/^\d{4}-\d{2}-\d{2}T/.test(raw)) return { enabled: false };
  const since = new Date(raw);
  if (Number.isNaN(since.getTime())) return { enabled: false };
  return { enabled: true, since };
}

export function declineOwnerEmailEarliestEligible(since: Date, now: Date): Date {
  const windowStart = new Date(now.getTime() - DECLINE_OWNER_EMAIL_RETRY_WINDOW_HOURS * 3_600_000);
  return windowStart > since ? windowStart : since;
}

export function declineOwnerEmailRowEligible(createdAt: string, since: Date, now: Date): boolean {
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return false;
  return created >= declineOwnerEmailEarliestEligible(since, now);
}

export const DECLINE_OWNER_EMAIL_PURGE_DAYS = 90;

export const DECLINE_OWNER_EMAIL_MAX_ATTEMPTS = 3;
export const DECLINE_OWNER_EMAIL_RETRY_WINDOW_HOURS = 23;

export const DECLINE_OWNER_EMAIL_SWEEP_BUDGET_MS = 25_000;
export const DECLINE_OWNER_EMAIL_ROUTE_MAX_DURATION_SECONDS = 60;
export const DECLINE_OWNER_EMAIL_BATCH_SIZE = 50;

export const DECLINE_OWNER_EMAIL_FAILED_NOTICE_DAYS = 14;
export const DECLINE_OWNER_EMAIL_FAILED_NOTICE_CAP = 500;
export const DECLINE_OWNER_EMAIL_FAILED_NOTICE_PAGE_ROWS = 500;
export const DECLINE_OWNER_EMAIL_FAILED_NOTICE_MAX_PAGES = 20;

export const DECLINE_OWNER_EMAIL_STALE_CLAIM_MINUTES = 10;
