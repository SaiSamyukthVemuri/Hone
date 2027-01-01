import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({ kind: vi.fn(), webhooks: vi.fn(), listed: vi.fn() }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: m.kind, pickerWebhookUrls: m.webhooks }));
vi.mock("@/lib/sms/studio-allowlist", async (load) => ({ ...(await load<object>()), studioMaySetUpTexts: m.listed }));
import { businessFormOpen, ownNumberSetupOpen, textingReminderCountries, tollFreeFormOpen } from "@/lib/sms/setup-availability";

const STUDIO = { studioId: "studio", studioCreatedAt: "2026-12-23T00:00:00Z" };
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("TWILIO_FROM_NUMBER", "+16045550199");
  vi.stubEnv("TWILIO_HONE_NOTIFICATION_EMAIL", "sms@example.test");
  vi.stubEnv("TWILIO_HONE_PRIMARY_PROFILE_SID", "BU" + "a".repeat(32));
  m.kind.mockReturnValue("live");
  m.webhooks.mockReturnValue({});
  m.listed.mockReturnValue(true);
});

describe("a studio's own number is offered only when the actions behind it would accept it", () => {
  it("open when every piece is in place", () => expect(ownNumberSetupOpen(STUDIO)).toBe(true));
  it.each<[string, () => void]>([
    ["no number provider", () => m.kind.mockReturnValue(null)],
    ["no permission for this studio", () => m.listed.mockReturnValue(false)],
    ["no address for replies", () => m.webhooks.mockReturnValue(null)],
    ["no address for the approval form", () => vi.stubEnv("TWILIO_HONE_NOTIFICATION_EMAIL", "")],
  ])("shut when there is %s", (_name, remove) => {
    remove();
    expect(ownNumberSetupOpen(STUDIO)).toBe(false);
  });
  it("the business form also needs Hone's own profile", () => {
    vi.stubEnv("TWILIO_HONE_PRIMARY_PROFILE_SID", "");
    expect([tollFreeFormOpen(), businessFormOpen()]).toEqual([true, false]);
  });
});

describe("the countries whose owners are reminded", () => {
  it.each(["live", "fake"])("never invites a country during a single-studio %s rehearsal", (mode) => {
    vi.stubEnv("TWILIO_HONE_REGISTRATION_ENABLED", mode === "live" ? "true" : undefined);
    vi.stubEnv("HONE_SMS_PROVISIONING_FAKE", mode === "fake" ? "allow" : undefined);
    vi.stubEnv("VERCEL_ENV", mode === "live" ? "production" : undefined);
    m.kind.mockReturnValue(mode);
    expect(tollFreeFormOpen()).toBe(true);
    expect(textingReminderCountries()).toEqual([]);
  });
  it.each([[true, ["US"]], [false, []]] as const)("own numbers open %s: %j; a Canadian studio has nothing to finish", (own, countries) => {
    m.webhooks.mockReturnValue(own ? {} : null);
    expect(textingReminderCountries()).toEqual(countries);
  });
});
