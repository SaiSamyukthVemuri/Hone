import { vi } from "vitest";
import { SUBACCOUNT_TOKENS, US_STUDIO_ACCOUNT } from "../fixtures/twilio-accounts";
// HON-93: suites that fake the database have every toll-free number in a studio's subaccount and any other in the older account, with its
// key at hand. The suites of the stored owner and of the keys unmock these.
vi.mock("@/lib/sms/sender-account-read", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/sender-account-read")>();
  const readStoredSenderAccount: typeof real.readStoredSenderAccount = async (_admin, key) => {
    const own = /^\+18(00|33|44|55|66|77|88)/.test(key.phoneNumber ?? "");
    return { state: "stored", studioId: "studioId" in key ? key.studioId : null, account: own ? US_STUDIO_ACCOUNT : { owner: "legacy" }, country: null, stopped: false };
  };
  return { ...real, readStoredSenderAccount };
});
vi.mock("@/lib/sms/subaccount-key", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/subaccount-key")>();
  const { honeParentCredentials } = await import("@/lib/sms/twilio-account");
  const subaccountKey: typeof real.subaccountKey = async (accountSid) => {
    const authToken = SUBACCOUNT_TOKENS[accountSid];
    if (!authToken) return { ok: false, reason: "unknown" };
    return honeParentCredentials() ? { ok: true, authToken, justRead: true, studioId: null, state: "active" } : { ok: false, reason: "unavailable" };
  };
  return { ...real, subaccountKey: vi.fn(subaccountKey) };
});
