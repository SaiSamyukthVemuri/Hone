import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
const WHO = vi.hoisted(() => ({ role: "owner" as string }));
const RPC = vi.hoisted(() => ({ calls: [] as Array<{ fn: string; args?: Record<string, unknown> }>, answer: "changed" as unknown, choices: [] as unknown[] }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: WHO.role }, studio: { id: "studio-1" } }) }));
vi.mock("@/lib/machines/studio-machine-rpc", () => ({
  studioMachineRpc: async (fn: string, args?: Record<string, unknown>) => {
    RPC.calls.push({ fn, args });
    return fn === "get_studio_machine_choices" ? { data: RPC.choices, error: null } : { data: RPC.answer, error: null };
  },
}));
const actions = await import("@/app/(app)/settings/machines/switch-actions");
const PUR = "dectro-apilus:xcell-pur";
const SEN = "dectro-apilus:senior-3g";
const row = (model_id: string, enabled: boolean, is_default = false) => ({ studio_id: "studio-1", model_id, enabled, is_default });
beforeEach(() => {
  WHO.role = "owner";
  RPC.calls = [];
  RPC.answer = "changed";
  RPC.choices = [row(PUR, true, true), row(SEN, true)];
});
describe("the studio machine save action (module scope: nothing captured from a render)", () => {
  it("an owner's save goes to the commands for the SESSION's studio, turning on, then the default, then off, and returns the state the database now holds", async () => {
    RPC.choices = [row(PUR, true, true), row(SEN, false)];
    const res = await actions.saveStudioMachinesAction({ enabled: [SEN], defaultModel: SEN });
    expect(RPC.calls.filter((c) => c.fn !== "get_studio_machine_choices")).toEqual([
      { fn: "set_studio_machine_model", args: { p_studio: "studio-1", p_model: SEN, p_enabled: true } },
      { fn: "set_studio_machine_default", args: { p_studio: "studio-1", p_model: SEN } },
      { fn: "set_studio_machine_model", args: { p_studio: "studio-1", p_model: PUR, p_enabled: false } },
    ]);
    expect(res).toEqual({ ok: true, state: { enabled: [PUR], defaultModel: PUR } });
  });
  it("a save with nothing to change sends no command", async () => {
    expect(await actions.saveStudioMachinesAction({ enabled: [SEN, PUR], defaultModel: PUR })).toEqual({ ok: true, state: { enabled: [PUR, SEN], defaultModel: PUR } });
    expect(RPC.calls.map((c) => c.fn)).toEqual(["get_studio_machine_choices"]);
  });
  it("a refusal of the first command is returned as its sentence, and nothing after it runs", async () => {
    RPC.choices = [row(PUR, true, true), row(SEN, false)];
    RPC.answer = "unpublished";
    expect(await actions.saveStudioMachinesAction({ enabled: [PUR, SEN], defaultModel: SEN })).toEqual({ ok: false, error: "This machine is not available yet. Nothing was changed." });
    expect(RPC.calls.filter((c) => c.fn !== "get_studio_machine_choices").length).toBe(1);
  });
  it("a draft whose default is off, or that names an unknown model, is refused before any command", async () => {
    expect(await actions.saveStudioMachinesAction({ enabled: [PUR], defaultModel: SEN })).toMatchObject({ ok: false });
    expect(await actions.saveStudioMachinesAction({ enabled: ["nope"], defaultModel: "nope" })).toMatchObject({ ok: false });
    expect(await actions.saveStudioMachinesAction(null)).toMatchObject({ ok: false });
    expect(RPC.calls.filter((c) => c.fn !== "get_studio_machine_choices")).toEqual([]);
  });
  it("a non-owner is refused before any command runs", async () => {
    WHO.role = "practitioner";
    expect(await actions.saveStudioMachinesAction({ enabled: [PUR, SEN], defaultModel: SEN })).toEqual({ ok: false, error: "Only studio owners can change machines." });
    expect(RPC.calls).toEqual([]);
  });
  it("the page passes the module-scope action and defines no inline action that closes over render-local functions", () => {
    const page = readFileSync("app/(app)/settings/machines/page.tsx", "utf8");
    expect(page).toContain("save={saveStudioMachinesAction}");
    expect((page.match(/"use server"/g) ?? []).length).toBe(1);
    const src = readFileSync("app/(app)/settings/machines/switch-actions.ts", "utf8");
    expect(src.startsWith('"use server";')).toBe(true);
    expect(src.match(/^export (?!async function)/gm)).toBeNull();
  });
});
