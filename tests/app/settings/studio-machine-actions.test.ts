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

const actions = await import("@/app/(app)/settings/machines/studio-machine-actions");
const PUR = "dectro-apilus:xcell-pur";
const SEN = "dectro-apilus:senior-3g";
const row = (model_id: string, enabled: boolean, is_default = false) => ({ studio_id: "studio-1", model_id, enabled, is_default });

beforeEach(() => {
  WHO.role = "owner";
  RPC.calls = [];
  RPC.answer = "changed";
  RPC.choices = [row(PUR, true, true), row(SEN, true)];
});

describe("the studio machine server actions (module scope: nothing captured from a render)", () => {
  it("an owner's change goes to the command for the SESSION's studio and returns the state the database now holds", async () => {
    expect(await actions.setStudioMachineModelAction(SEN, true)).toEqual({ ok: true, state: { enabled: [PUR, SEN], defaultModel: PUR } });
    expect(RPC.calls[0]).toEqual({ fn: "set_studio_machine_model", args: { p_studio: "studio-1", p_model: SEN, p_enabled: true } });
    expect(await actions.setStudioMachineDefaultAction(SEN)).toMatchObject({ ok: true });
    expect(RPC.calls.find((c) => c.fn === "set_studio_machine_default")?.args).toEqual({ p_studio: "studio-1", p_model: SEN });
  });

  it("a refusal from the command is returned as its sentence and nothing is re-read", async () => {
    RPC.answer = "is_default";
    expect(await actions.setStudioMachineModelAction(PUR, false)).toEqual({ ok: false, error: expect.stringMatching(/default machine/i) });
    expect(RPC.calls.map((c) => c.fn)).toEqual(["set_studio_machine_model"]);
  });

  it("a non-owner is refused before any command runs", async () => {
    WHO.role = "practitioner";
    expect(await actions.setStudioMachineModelAction(SEN, true)).toEqual({ ok: false, error: "Only studio owners can change machines." });
    expect(await actions.setStudioMachineDefaultAction(SEN)).toMatchObject({ ok: false });
    expect(RPC.calls).toEqual([]);
  });

  it("the page passes these module-scope actions and defines no inline action that closes over render-local functions", () => {
    const page = readFileSync("app/(app)/settings/machines/page.tsx", "utf8");
    expect(page).toContain("setModel={setStudioMachineModelAction}");
    expect(page).toContain("setDefault={setStudioMachineDefaultAction}");
    expect((page.match(/"use server"/g) ?? []).length).toBe(1);
    const src = readFileSync("app/(app)/settings/machines/studio-machine-actions.ts", "utf8");
    expect(src.startsWith('"use server";')).toBe(true);
    expect(src.match(/^export (?!async function)/gm)).toBeNull();
  });
});
