export const PAGE_REVISIONS = {
  "/pricing": "2026-11-27", // FAQ answers about booking added
  "/features/booking-calendar": "2026-10-11",
  "/features/charting-records": "2026-10-11",
  "/features/treatment-memory": "2026-10-11",
} as const satisfies Record<string, `${number}-${number}-${number}`>;

export type RevisedPagePath = keyof typeof PAGE_REVISIONS;
