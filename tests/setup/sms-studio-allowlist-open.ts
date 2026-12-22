import { vi } from "vitest";
vi.mock("@/lib/sms/studio-allowlist", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/studio-allowlist")>();
  return { ...real, studioMaySendSms: () => true, studioMaySetUpOwnNumber: () => true };
});
