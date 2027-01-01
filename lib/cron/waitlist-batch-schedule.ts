// Constraint: declared only (PD-P19-01); inert until an approved scheduler calls the route.
export const WAITLIST_BATCH_CRON_PATH = "/api/cron/waitlist-invitation-batches";
export const WAITLIST_BATCH_EXTERNAL_SCHEDULE = "*/15 * * * *";
export const WAITLIST_BATCH_DAILY_FALLBACK_SCHEDULE = "0 15 * * *";
