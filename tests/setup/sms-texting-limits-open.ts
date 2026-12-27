import { vi } from "vitest";
// HON-93: suites that fake the database have no texting limit in the way. tests/lib/sms/texting-limits.test.ts unmocks this.
vi.mock("@/lib/sms/texting-limits", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/texting-limits")>();
  const resolveSenderWithinLimits: typeof real.resolveSenderWithinLimits = async (admin, studioId) => (await import("@/lib/sms/studio-sender")).resolveStudioSmsSender(admin, studioId);
  return { ...real, reserveText: async () => ({ state: "open" as const }), resolveSenderWithinLimits };
});
