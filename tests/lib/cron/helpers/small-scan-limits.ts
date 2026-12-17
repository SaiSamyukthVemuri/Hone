import type * as Coordinator from "@/lib/cron/reminder-scan-coordinator";

// The limits these route suites were written against: one reminder at a time, 50 attempts per pass,
// 200 rows and 8 reads per run. Their rules (cursor, claim, rotation, alerts) do not depend on the size,
// and small limits keep their fixtures small. The production limits are pinned in reminder-scan-capacity.test.ts.
export const SMALL_SCAN_LIMITS = { maxCandidates: 200, maxQueries: 8, attemptsPerPass: 50, concurrency: 1 } as const;

// A test may widen one limit for itself; reset it afterwards.
export const scanLimitOverride: Partial<typeof SMALL_SCAN_LIMITS> & Record<string, number> = {};

export function withSmallScanLimits(actual: typeof Coordinator): typeof Coordinator {
  return {
    ...actual,
    runReminderScanBatch: ((ports: Parameters<typeof actual.runReminderScanBatch>[0]) =>
      actual.runReminderScanBatch({ ...ports, limits: { ...SMALL_SCAN_LIMITS, ...ports.limits, ...scanLimitOverride } })) as typeof actual.runReminderScanBatch,
  };
}
