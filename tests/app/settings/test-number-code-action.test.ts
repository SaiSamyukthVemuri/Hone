import { beforeEach, describe, expect, it, vi } from "vitest";
import { PICKER_IDLE } from "@/lib/sms/sender-picker-copy";
import { SETUP_CONSENT } from "@/lib/sms/setup-consent";
import { setupAgreement } from "@/app/(app)/settings/integrations/text-messaging/setup-agreement";

const m = vi.hoisted(() => ({ kind: vi.fn(), start: vi.fn(), select: vi.fn() }));
// Exercise the original allowlist and purchase flow only after an explicit legacy answer.
vi.mock("@/lib/sms/us-texting-entitlement", () => ({ readUsTextingEntitlement: async () => "legacy" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "US" } }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: "owner", active: true, studio_id: "studio", user_id: "owner" }, studio: { id: "studio", name: "Studio" } }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/sms/sender-status", async (load) => ({ ...(await load<object>()), readOwnStudioSmsSender: async () => ({ ok: true, sender: null }) }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: m.kind, pickerRefusal: () => null, pickerSelect: m.select }));
vi.mock("@/lib/sms/studio-twilio", () => ({ accountForSetup: async () => ({ ok: true, account: { owner: "hone", accountSid: `AC${"3".repeat(32)}` } }), studioTwilioAccount: async () => null, studioStatusReader: async () => null }));
vi.mock("@/lib/sms/provider", () => ({ fakeSmsProvisioningProvider: () => ({}), twilioProvisioningProvider: () => ({}) }));
vi.mock("@/lib/sms/test-phone-verification", () => ({ createTestVerificationStore: () => ({}), pickerVerificationProvider: () => ({}), startOwnerTestVerification: m.start }));

const { sendTestNumberCodeAction, selectSenderNumberAction } = await import("@/app/(app)/settings/integrations/text-messaging/actions");
beforeEach(() => {
  m.start.mockResolvedValue({ ok: true, verificationId: "v1" });
});

describe("the code action", () => {
  it("answers with the message and the id of the code it sent, and never a code", async () => {
    m.kind.mockReturnValue("live");
    expect(await sendTestNumberCodeAction("+16045550101")).toEqual({ ok: true, verificationId: "v1", message: "We texted a code to that number. Enter it within 10 minutes." });
  });
  it("a refusal carries its reason", async () => {
    m.kind.mockReturnValue("live");
    m.start.mockResolvedValue({ ok: false, reason: "unavailable" });
    expect(await sendTestNumberCodeAction("+16045550101")).toEqual({ ok: false, reason: "unavailable", message: expect.stringContaining("on Hone's side") });
  });
});

describe("a refused setup names its fields", () => {
  it("points at the invalid name and contact", async () => {
    m.kind.mockReturnValue("live");
    m.select.mockResolvedValue({ ok: false, result: "refused", reason: "identity_invalid" });
    const form = new FormData();
    form.set("phoneNumber", "+18445550123");
    form.set("setupAgreement", setupAgreement("studio", "owner", "toll_free"));
    form.set("consentVersion", SETUP_CONSENT.toll_free.version);
    form.set("consentClientsOptIn", "yes");
    form.set("consentTestText", "yes");
    form.set("smsDisplayName", "x".repeat(31));
    form.set("helpContact", "nobody");
    const out = await selectSenderNumberAction(PICKER_IDLE, form);
    expect(out).toMatchObject({ ok: false, fieldErrors: { smsDisplayName: expect.any(String), helpContact: expect.any(String) } });
  });
});
