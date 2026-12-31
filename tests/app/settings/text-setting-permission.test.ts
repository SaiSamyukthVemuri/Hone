import { beforeEach, describe, expect, it, vi } from "vitest";
import { canEnableTextSetting } from "@/app/(app)/settings/integrations/text-messaging/text-setting-permission";

const mocks = vi.hoisted(() => ({
  admin: vi.fn(), sender: vi.fn(), country: vi.fn(), listed: vi.fn(), us: vi.fn(), canada: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: mocks.country }));
vi.mock("@/lib/sms/studio-sender", () => ({ resolveStudioSmsSender: mocks.sender }));
vi.mock("@/lib/sms/studio-allowlist", () => ({ studioMaySendSms: mocks.listed }));
vi.mock("@/lib/sms/us-texting-entitlement", () => ({ readUsTextingEntitlement: mocks.us }));
vi.mock("@/lib/sms/canadian-enrollment", () => ({ readCanadianEnrollment: mocks.canada }));

const studio = "11111111-1111-4111-8111-111111111111";
const owner = { role: "owner", user_id: "22222222-2222-4222-8222-222222222222", active: true, studio_id: studio } as const;

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.admin.mockReturnValue({});
  mocks.country.mockResolvedValue("CA");
  mocks.sender.mockResolvedValue({ ok: true, source: "shared" });
  mocks.canada.mockResolvedValue({ state: "on", mode: "controlled" });
  mocks.listed.mockReturnValue(false);
});

describe("server permission to enable a text setting", () => {
  it("authenticates the owner and selected studio before constructing a service client", async () => {
    expect(await canEnableTextSetting({ ...owner, active: false }, studio)).toBe(false);
    expect(await canEnableTextSetting({ ...owner, user_id: null }, studio)).toBe(false);
    expect(await canEnableTextSetting({ ...owner, role: "practitioner" }, studio)).toBe(false);
    expect(await canEnableTextSetting(owner, "another")).toBe(false);
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it("allows an active shared number only for a currently eligible owner", async () => {
    expect(await canEnableTextSetting(owner, studio)).toBe(true);
    for (const result of [null, { state: "off" }, { state: "paused" }, { state: "not_open" }, { state: "no_plan" }]) {
      mocks.canada.mockResolvedValue(result);
      expect(await canEnableTextSetting(owner, studio)).toBe(false);
    }
    expect(mocks.us).not.toHaveBeenCalled();
  });

  it("keeps the existing Canadian list independent of metered access and still respects sender holds", async () => {
    mocks.listed.mockReturnValue(true);
    expect(await canEnableTextSetting(owner, studio)).toBe(true);
    mocks.sender.mockResolvedValue({ ok: false, reason: "no_active_sender" });
    expect(await canEnableTextSetting(owner, studio)).toBe(false);
    expect(mocks.canada).not.toHaveBeenCalled();
    expect(mocks.us).not.toHaveBeenCalled();
  });

  it("uses the current signed US owner's launch decision and a working dedicated sender", async () => {
    mocks.country.mockResolvedValue("US");
    mocks.us.mockResolvedValue("paid");
    expect(await canEnableTextSetting(owner, studio)).toBe(false);
    mocks.sender.mockResolvedValue({ ok: true, source: "studio" });
    for (const decision of ["legacy", "sponsored", "paid"]) {
      mocks.us.mockResolvedValue(decision);
      expect(await canEnableTextSetting(owner, studio)).toBe(true);
    }
    expect(mocks.us).toHaveBeenLastCalledWith({}, studio, "launch", owner.user_id);
    for (const decision of ["sponsor_revoked", "out_of_scope", "unreadable", "paused", "billing_review", "no_plan"]) {
      mocks.us.mockResolvedValue(decision);
      expect(await canEnableTextSetting(owner, studio)).toBe(false);
    }
    expect(mocks.canada).not.toHaveBeenCalled();
  });

  it("holds for unknown jurisdiction and errors with no optimistic fallback", async () => {
    mocks.country.mockResolvedValueOnce("missing").mockResolvedValueOnce("read_failed");
    for (let i = 0; i < 2; i++) expect(await canEnableTextSetting(owner, studio)).toBe(false);
    expect(mocks.sender).not.toHaveBeenCalled();
    mocks.sender.mockRejectedValueOnce(new Error("timeout"));
    expect(await canEnableTextSetting(owner, studio)).toBe(false);
  });
});
