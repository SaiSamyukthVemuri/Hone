import { beforeEach, describe, expect, it, vi } from "vitest";
import { canEnableTextSetting } from "@/app/(app)/settings/integrations/text-messaging/text-setting-permission";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { readUsSmsPilot } from "@/lib/sms/us-sms-pilot";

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
      if (decision !== "legacy") {
        mocks.admin.mockReturnValueOnce({ rpc: async () => ({ data: { state: "unavailable" }, error: null }) });
      }
      expect(await canEnableTextSetting(owner, studio)).toBe(true);
      expect(mocks.us).toHaveBeenLastCalledWith(mocks.admin.mock.results.at(-1)?.value, studio, "launch", owner.user_id);
    }
    for (const decision of ["sponsor_revoked", "out_of_scope", "unreadable", "paused", "billing_review", "no_plan"]) {
      mocks.us.mockResolvedValue(decision);
      expect(await canEnableTextSetting(owner, studio)).toBe(false);
    }
    expect(mocks.canada).not.toHaveBeenCalled();
  });
  it("limits the pilot to the freshly selected purpose and rejects waitlist, change and mixed requests", async () => {
    mocks.country.mockResolvedValue("US");
    mocks.us.mockResolvedValue("sponsored");
    mocks.sender.mockResolvedValue({ ok: true, source: "studio" });
    const data = {
      state: "accepted", grant_id: "33333333-3333-4333-8333-333333333333",
      terms_version: "us_sms_pilot_v1", expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      max_parts: 4, confirmations: false, reminder_24h: true, reminder_2h: false,
    };
    const rpc = vi.fn().mockResolvedValue({ data, error: null });
    mocks.admin.mockReturnValue({ rpc });
    const grant = await readUsSmsPilot(createAdminClient(), studio, owner.user_id);
    if (typeof grant === "string") throw new Error("Missing test pilot");
    const { proof } = grant.receipt;
    expect(await canEnableTextSetting(owner, studio)).toBe(false);
    expect(await canEnableTextSetting(owner, studio, { enabling: [], proof })).toBe(false);
    expect(await canEnableTextSetting(owner, studio, { enabling: ["send_24h_sms_reminders"], proof })).toBe(true);
    for (const key of ["send_confirmation_sms", "send_2h_sms_reminders"] as const) {
      expect(await canEnableTextSetting(owner, studio, { enabling: [key], proof })).toBe(false);
      expect(await canEnableTextSetting(owner, studio, { enabling: [key,"send_24h_sms_reminders"], proof })).toBe(false);
    }
    for (const stale of [null, "", "a".repeat(64)]) {
      expect(await canEnableTextSetting(owner, studio, { enabling: ["send_24h_sms_reminders"], proof: stale })).toBe(false);
    }
    for (const reply of [
      { data: { ...data, max_parts: 10 }, error: null }, { data: { ...data, state: "revoked" }, error: null },
      { data: { ...data, expires_at: new Date(0).toISOString() }, error: null }, { data, error: { code: "timeout" } },
      { data: { state: "unavailable" }, error: null }, { data: null, error: null },
    ]) {
      rpc.mockResolvedValueOnce(reply);
      expect(await canEnableTextSetting(owner, studio, { enabling: ["send_24h_sms_reminders"], proof })).toBe(false);
    }
    expect(rpc).toHaveBeenLastCalledWith("read_us_sms_pilot", { p_studio_id: studio, p_owner_user_id: owner.user_id });
    mocks.us.mockResolvedValue("paid");
    expect(await canEnableTextSetting(owner, studio, { enabling: ["send_24h_sms_reminders"], proof })).toBe(false);
    expect(await canEnableTextSetting(owner, studio, { enabling: ["send_confirmation_sms"], proof: null })).toBe(false);
    expect(await canEnableTextSetting(owner, studio)).toBe(false);
    rpc.mockResolvedValue({ data: { state: "unavailable" }, error: null });
    expect(await canEnableTextSetting(owner, studio, { enabling: ["send_confirmation_sms"], proof: null })).toBe(true);
    expect(await canEnableTextSetting(owner, studio)).toBe(true);
  });

  it.each(["paid", "sponsored"])("allows ordinary %s switches only when no pilot choice was ever accepted", async access => {
    mocks.country.mockResolvedValue("US");
    mocks.us.mockResolvedValue(access);
    mocks.sender.mockResolvedValue({ ok: true, source: "studio" });
    const rpc = vi.fn();
    mocks.admin.mockReturnValue({ rpc });
    const data = {
      grant_id: "33333333-3333-4333-8333-333333333333", terms_version: "us_sms_pilot_v1",
      max_parts: 4, confirmations: false, reminder_24h: false, reminder_2h: false,
    };
    for (const state of ["offered", "expired", "revoked"]) {
      const expires_at = new Date(state === "expired" ? 0 : Date.now() + 86_400_000).toISOString();
      const receipt = { ...data, state, expires_at };
      rpc.mockResolvedValue({ data: receipt, error: null });
      expect(await canEnableTextSetting(owner, studio)).toBe(true);
      expect(await canEnableTextSetting(owner, studio, { enabling: ["send_confirmation_sms"], proof: null })).toBe(true);
      expect(await canEnableTextSetting(owner, studio, { enabling: ["send_confirmation_sms"], proof: "a".repeat(64) })).toBe(false);
      for (const response of [
        { data: { ...receipt, reminder_2h: true }, error: null },
        { data: { ...receipt, confirmations: null }, error: null },
        { data: receipt, error: { code: "timeout" } },
      ]) {
        rpc.mockResolvedValue(response);
        expect(await canEnableTextSetting(owner, studio)).toBe(false);
        expect(await canEnableTextSetting(owner, studio, { enabling: ["send_confirmation_sms"], proof: null })).toBe(false);
      }
    }
    expect(rpc).toHaveBeenLastCalledWith("read_us_sms_pilot", { p_studio_id: studio, p_owner_user_id: owner.user_id });
  });

  it("holds for unknown jurisdiction and errors with no optimistic fallback", async () => {
    mocks.country.mockResolvedValueOnce("missing").mockResolvedValueOnce("read_failed");
    for (let i = 0; i < 2; i++) expect(await canEnableTextSetting(owner, studio)).toBe(false);
    expect(mocks.sender).not.toHaveBeenCalled();
    mocks.sender.mockRejectedValueOnce(new Error("timeout"));
    expect(await canEnableTextSetting(owner, studio)).toBe(false);
  });
});
