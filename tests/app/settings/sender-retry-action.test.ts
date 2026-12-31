import { beforeEach, describe, expect, it, vi } from "vitest";
import { PICKER_IDLE } from "@/lib/sms/sender-picker-copy";

const mocks = vi.hoisted(() => ({ actor: vi.fn(), recover: vi.fn(), connect: vi.fn(), read: vi.fn(), admin: vi.fn(), select: vi.fn() }));
// Exercise the original allowlist and purchase flow only after an explicit legacy answer.
vi.mock("@/lib/sms/us-texting-entitlement", () => ({ readUsTextingEntitlement: async () => "legacy" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "US", currency: "usd" } }) }));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: async () => ({ allowed: true }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: mocks.actor }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ session: true }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/sms/sender-status", async (load) => ({ ...(await load<object>()), readOwnStudioSmsSender: mocks.read }));
vi.mock("@/lib/sms/sender-setup-recovery", () => ({ readOwnSenderRecovery: mocks.recover }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: () => "fake", pickerRefusal: () => null, pickerConnect: mocks.connect, pickerSelect: mocks.select }));
vi.mock("@/lib/sms/studio-twilio", () => ({ accountForSetup: async () => ({ ok: true, account: { owner: "hone", accountSid: `AC${"3".repeat(32)}` } }), studioTwilioAccount: async () => null, studioStatusReader: async () => null }));
vi.mock("@/lib/sms/provider", () => ({ fakeSmsProvisioningProvider: () => ({ name: "fake" }) }));

const { retrySavedSenderNumberAction, selectSenderNumberAction } = await import("@/app/(app)/settings/integrations/text-messaging/actions");
const { revalidatePath } = await import("next/cache");
const number = "+12125550102";
const sid = `MG${"a".repeat(32)}`;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.actor.mockResolvedValue({ practitioner: { role: "owner", user_id: "owner" }, studio: { id: "studio", name: "Studio" } });
  mocks.admin.mockReturnValue({});
  mocks.read.mockResolvedValue({ ok: true, sender: { id: "sender" } });
  mocks.recover.mockResolvedValue({ attempt: { method: "saved", country: "US", phoneNumber: number }, messagingServiceSid: sid });
  mocks.connect.mockResolvedValue({ ok: false, result: "failed", reason: "provider_timeout" });
});

describe("retry a saved sender", () => {
  it("takes the matched phone and service from the server and uses a fresh test verification", async () => {
    const form = new FormData();
    form.set("country", "CA");
    form.set("phoneNumber", "+12125550123");
    form.set("messagingServiceSid", `MG${"b".repeat(32)}`);
    form.set("testDestination", "+16045550103");
    form.set("testVerificationId", "fresh-proof");
    await retrySavedSenderNumberAction(PICKER_IDLE, form);
    expect(mocks.recover).toHaveBeenCalledExactlyOnceWith({}, { ok: true, sender: { id: "sender" } }, "studio", "owner");
    expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actor: expect.objectContaining({ studioId: "studio" }) }), expect.objectContaining({
      country: "US",
      phoneNumber: number,
      messagingServiceSid: sid,
      testDestination: "+16045550103",
      testVerificationId: "fresh-proof",
    }));
  });

  it("derives the saved US retry capability from server records only", async () => {
    const phoneNumber = "+12125550123";
    mocks.recover.mockResolvedValue({ attempt: { method: "saved", country: "US", phoneNumber }, messagingServiceSid: sid });
    const form = new FormData();
    form.set("phoneNumber", "+12125550199");
    form.set("senderId", "untrusted");
    await retrySavedSenderNumberAction(PICKER_IDLE, form);
    expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      savedRetry: { senderId: "sender", phoneNumber, messagingServiceSid: sid },
    }), expect.objectContaining({ country: "US", phoneNumber, messagingServiceSid: sid }));
  });

  it("fails closed when the owner cannot recover the saved attempt", async () => {
    mocks.recover.mockResolvedValue(null);
    const result = await retrySavedSenderNumberAction(PICKER_IDLE, new FormData());
    expect(result.ok).toBe(false);
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("refuses a staff request before building the admin client", async () => {
    mocks.actor.mockResolvedValue({ practitioner: { role: "staff", user_id: "user" }, studio: { id: "studio" } });
    const result = await retrySavedSenderNumberAction(PICKER_IDLE, new FormData());
    expect(result.ok).toBe(false);
    expect(mocks.admin).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});

describe("a taken number after a resumed claim refreshes the page", () => {
  it("revalidates the setup page so the released claim no longer resumes, and names the taken number", async () => {
    mocks.select.mockResolvedValue({ ok: false, result: "refused", reason: "number_taken" });
    const form = new FormData();
    form.set("country", "US");
    form.set("phoneNumber", "+18445550123");
    const result = await selectSenderNumberAction(PICKER_IDLE, form);
    expect(result).toMatchObject({ ok: false, taken: "+18445550123" });
    expect(revalidatePath).toHaveBeenCalledWith("/settings/integrations/text-messaging");
  });
});
