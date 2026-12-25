import { vi } from "vitest";
// HON-93: suites that fake the database run as before 0650, where no account is stored; the stored account's own suites unmock this.
vi.mock("@/lib/sms/sender-account-read", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/sender-account-read")>();
  return { ...real, readStoredSenderAccount: () => Promise.resolve({ state: "not_applied" as const }) };
});
