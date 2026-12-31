import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const mayEnable = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/settings/integrations/text-messaging/text-setting-permission", () => ({ canEnableTextSetting: mayEnable }));
const state = vi.hoisted(() => ({
  role: "owner" as string,
  error: null as { code?: string; message: string } | null,
  updates: [] as Array<{ patch: Record<string, unknown>; id: string }>,
  revalidated: [] as string[],
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => state.revalidated.push(p) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: state.role, active: true, user_id: "owner", studio_id: "studio-a" }, studio: { id: "studio-a" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      update: (patch: Record<string, unknown>) => ({
        eq: async (_c: string, id: string) => {
          state.updates.push({ patch, id });
          return { error: state.error };
        },
      }),
    }),
  }),
}));
import { setStudioSmsSettingsAction } from "@/app/(app)/settings/studio/sms-settings-actions";
function form(v: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, val] of Object.entries(v)) f.set(k, val);
  return f;
}
const ALL = { send_confirmation_sms: "true", send_24h_sms_reminders: "false", send_2h_sms_reminders: "true" };
beforeEach(() => {
  mayEnable.mockReset().mockResolvedValue(true);
  state.role = "owner";
  state.error = null;
  state.updates.length = 0;
  state.revalidated.length = 0;
});
describe("setStudioSmsSettingsAction", () => {
  it("checks every positive type against the current receipt and refuses an old selected studio", async () => {
    expect((await setStudioSmsSettingsAction(form({ ...ALL, textingStudio: "studio-b" }))).ok).toBe(false);
    expect(mayEnable).not.toHaveBeenCalled();
    mayEnable.mockResolvedValue(false);
    expect((await setStudioSmsSettingsAction(form({ ...ALL, textingStudio: "studio-a", pilotProof: "proof" }))).ok).toBe(false);
    expect(mayEnable).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ role: "owner" }), "studio-a", {
      enabling: ["send_confirmation_sms", "send_2h_sms_reminders"], proof: "proof",
    });
    expect(state.updates).toEqual([]);
    expect(await setStudioSmsSettingsAction(form({ textingStudio: "studio-a", send_confirmation_sms: "false" }))).toEqual({ ok: true });
    expect(mayEnable).toHaveBeenCalledTimes(1);
    expect(state.updates).toEqual([{ id: "studio-a", patch: { send_confirmation_sms: false } }]);
  });
  it("an owner writes exactly the three columns, for their own studio only", async () => {
    const r = await setStudioSmsSettingsAction(form(ALL));
    expect(r).toEqual({ ok: true });
    expect(state.updates).toEqual([
      { id: "studio-a", patch: { send_confirmation_sms: true, send_24h_sms_reminders: false, send_2h_sms_reminders: true } },
    ]);
    expect(state.revalidated).toEqual(["/settings/studio", "/settings/integrations/text-messaging"]);
  });
  it("a practitioner or receptionist cannot change it and nothing is written", async () => {
    for (const role of ["practitioner", "receptionist"]) {
      state.role = role;
      const r = await setStudioSmsSettingsAction(form(ALL));
      expect(r.ok).toBe(false);
    }
    expect(state.updates).toEqual([]);
  });
  it("writes only the switches that were sent, so one left out keeps its stored value", async () => {
    const r = await setStudioSmsSettingsAction(form({ send_2h_sms_reminders: "false" }));
    expect(r).toEqual({ ok: true });
    expect(state.updates).toEqual([{ id: "studio-a", patch: { send_2h_sms_reminders: false } }]);
  });
  it("an empty or malformed submission is refused, never read as false", async () => {
    for (const bad of <Record<string, string>[]>[
      {},
      { sms_enabled: "on" },
      { ...ALL, send_2h_sms_reminders: "yes" },
      { ...ALL, send_24h_sms_reminders: "" },
    ]) {
      const r = await setStudioSmsSettingsAction(form(bad));
      expect(r.ok).toBe(false);
    }
    expect(state.updates).toEqual([]);
  });
  it("a database failure returns a fixed sentence, no database text", async () => {
    state.error = { code: "XX000", message: "relation secret.table column leak@example.test" };
    const r = await setStudioSmsSettingsAction(form(ALL));
    expect(r).toEqual({ ok: false, error: "Could not save settings. Please try again." });
    expect(JSON.stringify(r)).not.toContain("leak@example.test");
  });
});
describe("cross-studio isolation (action level)", () => {
  it("a submitted studio id is ignored: the write targets only the session's studio", async () => {
    const f = form({ ...ALL, studio_id: "studio-b", id: "studio-b" });
    await setStudioSmsSettingsAction(f);
    expect(state.updates.map((u) => u.id)).toEqual(["studio-a"]);
    expect(Object.keys(state.updates[0].patch).sort()).toEqual([
      "send_24h_sms_reminders",
      "send_2h_sms_reminders",
      "send_confirmation_sms",
    ]);
  });
});

it("a late loss of eligibility blocks activation but never a withdrawal", async () => {
  mayEnable.mockResolvedValue(false);
  expect((await setStudioSmsSettingsAction(form(ALL))).ok).toBe(false);
  expect(state.updates).toEqual([]);
  expect(await setStudioSmsSettingsAction(form({ send_confirmation_sms: "false" }))).toEqual({ ok: true });
  expect(mayEnable).toHaveBeenCalledTimes(1);
  expect(state.updates).toEqual([{ id: "studio-a", patch: { send_confirmation_sms: false } }]);
});
