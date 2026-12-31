import { vi } from "vitest";
// HON-93: suites that fake the database have no texting limit in the way. tests/lib/sms/texting-limits.test.ts unmocks this.
vi.mock("@/lib/sms/texting-limits", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/texting-limits")>();
  const resolveSenderWithinLimits: typeof real.resolveSenderWithinLimits = async (admin, studioId) => (await import("@/lib/sms/studio-sender")).resolveStudioSmsSender(admin, studioId);
  const scopedTextStillPermitted: typeof real.scopedTextStillPermitted = async (account, purpose) =>
    account.owner === "hone" && /^AC[0-9a-f]{32}$/i.test(account.accountSid)
    && ["appointment_confirmation", "appointment_reminder_24h", "appointment_reminder_2h"].includes(purpose);
  return { ...real, reserveText: async () => ({ state: "open" as const }), resolveSenderWithinLimits, scopedTextStillPermitted };
});
