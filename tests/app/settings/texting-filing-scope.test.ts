import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  country: vi.fn(), account: vi.fn(), actor: vi.fn(), tollFree: vi.fn(), profile: vi.fn(),
}));
vi.unmock("@/lib/sms/studio-allowlist");
// Exercise the original allowlist and purchase flow only after an explicit legacy answer.
vi.mock("@/lib/sms/us-texting-entitlement", () => ({ readUsTextingEntitlement: async () => "legacy" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: mocks.actor }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: mocks.country }));
vi.mock("@/lib/sms/studio-twilio", () => ({ studioTwilioAccount: mocks.account, studioStatusReader: async () => null }));
vi.mock("@/lib/sms/sender-status", async (load) => ({
  ...(await load<object>()), readOwnStudioSmsSender: async () => ({ ok: true, sender: { status: "awaiting_verification" } }),
}));
vi.mock("@/lib/sms/provider", () => ({
  twilioTollfreeInquiryStarter: mocks.tollFree, twilioCustomerProfileProvider: mocks.profile,
}));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: () => "live" }));
vi.mock("@/lib/sms/toll-free-form", () => ({
  openTollFreeForm: async ({ starter }: { starter: unknown }) => starter ? { ok: true } : { ok: false, reason: "not_owner" },
}));
vi.mock("@/lib/sms/customer-profile", () => ({
  createCustomerProfileStore: () => ({}), customerProfileMessage: () => "unavailable",
  startCustomerProfile: async ({ provider }: { provider: unknown }) => provider ? { ok: true } : { ok: false, reason: "not_owner" },
}));

const { startCustomerProfileAction, startTollFreeVerificationAction } = await import("@/app/(app)/settings/integrations/text-messaging/actions");
const studio = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const owner = (id: string, role = "owner") => mocks.actor.mockResolvedValue({ practitioner: { role, user_id: "44444444-4444-4444-8444-444444444444" }, studio: { id } });

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  owner(studio);
  mocks.country.mockResolvedValue("US");
  mocks.account.mockResolvedValue({ owner: "hone", accountSid: `AC${"3".repeat(32)}` });
  mocks.tollFree.mockReturnValue({});
  mocks.profile.mockReturnValue({});
  vi.stubEnv("TWILIO_HONE_REGISTRATION_ENABLED", "true");
  vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", studio);
});
afterEach(() => vi.unstubAllEnvs());

describe.each([
  ["business", () => startCustomerProfileAction()],
  ["toll free", () => startTollFreeVerificationAction("SOLE_PROPRIETOR")],
] as const)("%s filing uses the owner's studio and its confirmed country", (name, action) => {
  it.each(["CA", "missing", "read_failed"])("refuses a %s jurisdiction before account lookup", async (country) => {
    mocks.country.mockResolvedValue(country);
    expect((await action()).ok).toBe(false);
    expect(mocks.country).toHaveBeenCalledWith(expect.anything(), studio);
    expect(mocks.account).not.toHaveBeenCalled();
    expect(mocks.tollFree).not.toHaveBeenCalled();
    expect(mocks.profile).not.toHaveBeenCalled();
  });
  it("does not construct providers for another studio or a non-owner", async () => {
    owner(other);
    expect((await action()).ok).toBe(false);
    owner(studio, "practitioner");
    expect((await action()).ok).toBe(false);
    expect(mocks.country).not.toHaveBeenCalled();
    expect(mocks.account).not.toHaveBeenCalled();
  });
  it("passes the designated owner's commercial account to the requested form only", async () => {
    expect((await action()).ok).toBe(true);
    expect(mocks.account).toHaveBeenCalledWith(expect.anything(), studio);
    expect(mocks.tollFree).toHaveBeenCalledTimes(name === "toll free" ? 1 : 0);
    expect(mocks.profile).toHaveBeenCalledTimes(name === "business" ? 1 : 0);
  });
});
