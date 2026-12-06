import { vi } from "vitest";

// HON-93 / 0427. lib/sms/studio-pause.ts reads the operator pause from the database and fails closed: with no database (unit suites),
// every studio would read as paused. This setup file answers "not paused" for them. The gate itself is proved on the REAL module, at
// every call site, in tests/lib/sms/studio-pause-gates.test.ts (which calls vi.unmock). Application code never reads this file.
vi.mock("@/lib/sms/studio-pause", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/studio-pause")>();
  return { ...real, studioSmsPaused: () => Promise.resolve(false) };
});
