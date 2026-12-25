import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({ kind: vi.fn(), webhooks: vi.fn(), listed: vi.fn(), verify: vi.fn() }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: m.kind, pickerWebhookUrls: m.webhooks }));
vi.mock("@/lib/sms/studio-allowlist", () => ({ studioMaySetUpTexts: m.listed }));
vi.mock("@/lib/sms/test-phone-verification", () => ({ pickerVerificationProvider: m.verify }));
import { businessFormOpen, ownNumberSetupOpen, tollFreeFormOpen } from "@/lib/sms/setup-availability";

const STUDIO = { studioId: "studio", studioCreatedAt: "2026-12-23T00:00:00Z" };
const open = () => [ownNumberSetupOpen(STUDIO, "dedicated", "ca"), ownNumberSetupOpen(STUDIO, "toll_free", "us")];
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
  vi.stubEnv("TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL", "sms@example.test");
  vi.stubEnv("TWILIO_US_PRIMARY_PROFILE_SID", "BU" + "a".repeat(32));
  m.kind.mockReturnValue("live");
  m.webhooks.mockReturnValue({});
  m.listed.mockReturnValue(true);
  m.verify.mockReturnValue({});
});

describe("a number choice is open only when the actions behind it would accept it", () => {
  it("open when every piece is in place", () => expect(open()).toEqual([true, true]));
  it.each<[string, () => void]>([
    ["no number provider", () => m.kind.mockReturnValue(null)],
    ["the studio may not set up its own number", () => m.listed.mockReturnValue(false)],
    ["no address for replies", () => m.webhooks.mockReturnValue(null)],
  ])("shut for both when there is %s", (_name, remove) => {
    remove();
    expect(open()).toEqual([false, false]);
  });
  it("the Canadian number needs the mobile check, the toll-free one needs the approval form", () => {
    m.verify.mockReturnValue(null);
    expect(open()).toEqual([false, true]);
    m.verify.mockReturnValue({});
    vi.stubEnv("TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL", "");
    expect(open()).toEqual([true, false]);
    expect([tollFreeFormOpen(), businessFormOpen()]).toEqual([false, false]);
  });
  it("the business form also needs Hone's own profile", () => {
    vi.stubEnv("TWILIO_US_PRIMARY_PROFILE_SID", "");
    expect([tollFreeFormOpen(), businessFormOpen()]).toEqual([true, false]);
  });
  it("synthetic values stand in only for the fake provider on Kappa", () => {
    vi.stubEnv("HONE_SMS_TOLLFREE_NOTIFICATION_EMAIL", "");
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    expect(tollFreeFormOpen()).toBe(false);
    m.kind.mockReturnValue("fake");
    expect(tollFreeFormOpen()).toBe(true);
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
    expect(tollFreeFormOpen()).toBe(false);
  });
});
