import { beforeEach, describe, expect, it, vi } from "vitest";
import { PICKER_IDLE } from "@/lib/sms/sender-picker-copy";
import { SETUP_CONSENT } from "@/lib/sms/setup-consent";
import { pathForNumber } from "@/lib/sms/texting-setup-view";
import type { PickerContext } from "@/lib/sms/sender-picker";
import { setupAgreement } from "@/app/(app)/settings/integrations/text-messaging/setup-agreement";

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

const revision = { id: "sender", updated_at: "2026-03-16T08:18:00.123456Z" };
function agreedTo(method: "saved" | "claimed", phoneNumber: string) {
  const path = pathForNumber(phoneNumber);
  const form = new FormData();
  form.set("consentVersion", SETUP_CONSENT[path].version);
  form.set("setupAgreement", setupAgreement("studio", "owner", path, { method, phoneNumber, country: "US", areaCode: null }, revision));
  form.set("consentClientsOptIn", "yes");
  form.set("consentTestText", "yes");
  return form;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.actor.mockResolvedValue({ practitioner: { role: "owner", active: true, user_id: "owner", studio_id: "studio" }, studio: { id: "studio", name: "Studio" } });
  mocks.admin.mockReturnValue({});
  mocks.read.mockResolvedValue({ ok: true, sender: { ...revision } });
  mocks.recover.mockResolvedValue({ attempt: { method: "saved", country: "US", phoneNumber: number }, messagingServiceSid: sid });
  mocks.connect.mockResolvedValue({ ok: false, result: "failed", reason: "provider_timeout" });
});

describe("retry a saved sender", () => {
  it("takes the matched phone and service from the server and uses a fresh test verification", async () => {
    const form = agreedTo("saved", number);
    form.set("country", "CA");
    form.set("phoneNumber", "+12125550123");
    form.set("messagingServiceSid", `MG${"b".repeat(32)}`);
    form.set("testDestination", "+16045550103");
    form.set("testVerificationId", "fresh-proof");
    await retrySavedSenderNumberAction(PICKER_IDLE, form);
    expect(mocks.recover).toHaveBeenCalledExactlyOnceWith({}, { ok: true, sender: { ...revision } }, "studio", "owner");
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
    const form = agreedTo("saved", phoneNumber);
    form.set("phoneNumber", "+12125550199");
    form.set("senderId", "untrusted");
    await retrySavedSenderNumberAction(PICKER_IDLE, form);
    expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      savedRetry: { senderId: "sender", phoneNumber, messagingServiceSid: sid },
    }), expect.objectContaining({ country: "US", phoneNumber, messagingServiceSid: sid }));
  });

  it("fails closed when the owner cannot recover the saved attempt", async () => {
    mocks.recover.mockResolvedValue(null);
    const result = await retrySavedSenderNumberAction(PICKER_IDLE, agreedTo("saved", number));
    expect(result.ok).toBe(false);
    expect(mocks.recover).toHaveBeenCalledTimes(1);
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
    mocks.recover.mockResolvedValue({ attempt: { method: "claimed", country: "US", phoneNumber: "+18445550123" }, messagingServiceSid: null });
    const form = agreedTo("claimed", "+18445550123");
    form.set("country", "US");
    form.set("phoneNumber", "+18445550123");
    const result = await selectSenderNumberAction(PICKER_IDLE, form);
    expect(mocks.recover).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: false, taken: "+18445550123" });
    expect(revalidatePath).toHaveBeenCalledWith("/settings/integrations/text-messaging");
  });
});

describe("the displayed recovery agreement", () => {
  it.each(["claimed", "saved"] as const)("refuses an older %s number, even on the same path", async (method) => {
    const form = agreedTo(method, "+18445550100");
    form.set("phoneNumber", "+18445550100");
    mocks.recover.mockResolvedValue({
      attempt: { method, country: "US", phoneNumber: "+18445550101" },
      messagingServiceSid: method === "saved" ? sid : null,
    });
    const run = method === "saved" ? retrySavedSenderNumberAction : selectSenderNumberAction;
    expect(await run(PICKER_IDLE, form)).toMatchObject({ ok: false, message: expect.stringContaining("Reload") });
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("uses the current dedicated wording and matched server claim for an existing local attempt", async () => {
    mocks.recover.mockResolvedValue({ attempt: { method: "claimed", country: "US", phoneNumber: number, areaCode: "212" }, messagingServiceSid: null });
    mocks.select.mockResolvedValue({ ok: false, result: "refused", reason: "test_number_not_verified" });
    const form = agreedTo("claimed", number);
    form.set("phoneNumber", number);
    form.set("testVerificationId", "fresh");
    form.set("testDestination", "+16045550103");
    await selectSenderNumberAction(PICKER_IDLE, form);
    expect(mocks.select).toHaveBeenCalledTimes(1);
    const ctx = mocks.select.mock.calls[0]![0] as PickerContext;
    expect(await ctx.recoverLocal?.()).toEqual({ senderId: "sender", phoneNumber: number, areaCode: "212" });
    expect(mocks.select.mock.calls[0]![1]).toMatchObject({ phoneNumber: number, testVerificationId: "fresh", testDestination: "+16045550103" });
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});
