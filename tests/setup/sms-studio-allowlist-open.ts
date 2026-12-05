import { vi } from "vitest";

// HON-93. The SMS studio allowlist (lib/sms/studio-allowlist.ts) fails closed: with HONE_SMS_STUDIO_ALLOWLIST unset, no studio may send.
// Unit and DB suites exercise the send paths with synthetic, often non-UUID studio ids and no such variable, so this setup file opens
// the gate for them. The gate itself is proved on the REAL module, at every call site, in tests/lib/sms/studio-allowlist.test.ts (which
// calls vi.unmock), and tests/source-guards/sms-studio-allowlist-guard.test.ts keeps every sendSmsSafely caller behind it.
// Application code never reads this file.
vi.mock("@/lib/sms/studio-allowlist", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/studio-allowlist")>();
  return { ...real, studioMaySendSms: () => true };
});
