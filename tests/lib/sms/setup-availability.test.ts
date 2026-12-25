import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({ kind: vi.fn(), webhooks: vi.fn(), listed: vi.fn() }));
const SHARED = vi.hoisted(() => ({ takes: vi.fn() }));
vi.mock("@/lib/sms/shared-number-account", async (load) => ({ ...(await load<object>()), sharedNumberTakesStudios: SHARED.takes }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: m.kind, pickerWebhookUrls: m.webhooks }));
vi.mock("@/lib/sms/studio-allowlist", () => ({ studioMaySetUpTexts: m.listed }));
import { businessFormOpen, ownNumberSetupOpen, sharedNumberRequestsOpen, tollFreeFormOpen } from "@/lib/sms/setup-availability";

const STUDIO = { studioId: "studio", studioCreatedAt: "2026-12-23T00:00:00Z" };
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
  vi.stubEnv("TWILIO_HONE_NOTIFICATION_EMAIL", "sms@example.test");
  vi.stubEnv("TWILIO_HONE_PRIMARY_PROFILE_SID", "BU" + "a".repeat(32));
  m.kind.mockReturnValue("live");
  m.webhooks.mockReturnValue({});
  m.listed.mockReturnValue(true);
  SHARED.takes.mockReturnValue(true);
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
  it("synthetic values stand in only for the fake provider on Kappa", () => {
    vi.stubEnv("TWILIO_HONE_NOTIFICATION_EMAIL", "");
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    expect(tollFreeFormOpen()).toBe(false);
    m.kind.mockReturnValue("fake");
    expect(tollFreeFormOpen()).toBe(true);
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
    expect(tollFreeFormOpen()).toBe(false);
  });
});

describe("asking for the shared number", () => {
  it.each([[undefined, false], ["", false], ["TRUE", false], ["true", true]] as const)("switch %s: open %s", (value, open) => {
    vi.stubEnv("HONE_SMS_SHARED_NUMBER_REQUESTS_ENABLED", value);
    expect(sharedNumberRequestsOpen(STUDIO)).toBe(open);
  });
  it("the switch opens it for nobody who may not set up texts", () => {
    vi.stubEnv("HONE_SMS_SHARED_NUMBER_REQUESTS_ENABLED", "true");
    m.listed.mockReturnValue(false);
    expect(sharedNumberRequestsOpen(STUDIO)).toBe(false);
  });
  it("the switch opens it for nobody while the only shared number is on the older account", async () => {
    vi.stubEnv("HONE_SMS_SHARED_NUMBER_REQUESTS_ENABLED", "true");
    const real = await vi.importActual<typeof import("@/lib/sms/shared-number-account")>("@/lib/sms/shared-number-account");
    SHARED.takes.mockImplementation(real.sharedNumberTakesStudios);
    expect(real.SHARED_NUMBER_ACCOUNT.owner).toBe("legacy");
    expect(sharedNumberRequestsOpen(STUDIO)).toBe(false);
  });
});
