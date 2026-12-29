import { replayPair } from "../../helpers/replay";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
const WHO = vi.hoisted(() => ({ role: "owner" as string }));
const RPC = vi.hoisted(() => ({ calls: [] as Array<{ fn: string; args?: Record<string, unknown> }>, answer: "changed" as unknown, answers: [] as unknown[], choices: [] as unknown[], choicesFailAfter: null as number | null, reads: 0 }));
const REVALIDATE = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { REVALIDATE.paths.push(p); } }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: WHO.role }, studio: { id: "studio-1" } }) }));
vi.mock("@/lib/machines/studio-machine-rpc", () => ({
  studioMachineRpc: async (fn: string, args?: Record<string, unknown>) => {
    RPC.calls.push({ fn, args });
    if (fn === "get_studio_machine_choices") {
      RPC.reads += 1;
      return RPC.choicesFailAfter !== null && RPC.reads > RPC.choicesFailAfter ? { data: null, error: { message: "boom" } } : { data: RPC.choices, error: null };
    }
    return { data: RPC.answers.length > 0 ? RPC.answers.shift() : RPC.answer, error: null };
  },
}));
const actions = await import("@/app/(app)/settings/machines/switch-actions");
const PUR = "dectro-apilus:xcell-pur";
const PRO = "dectro-apilus:xcell-pro";
const SEN = "dectro-apilus:senior-3g";
const row = (model_id: string, enabled: boolean, is_default = false) => ({ studio_id: "studio-1", model_id, enabled, is_default });
beforeEach(() => {
  WHO.role = "owner";
  RPC.calls = [];
  RPC.answer = "changed";
  RPC.answers = [];
  RPC.choicesFailAfter = null;
  RPC.reads = 0;
  REVALIDATE.paths = [];
  RPC.choices = [row(PUR, true, true), row(SEN, true)];
});
afterEach(() => vi.unstubAllEnvs());
describe("the studio machine save action (module scope: nothing captured from a render)", () => {
  it.each([
    ["https://production-example.supabase.co", "studio-1", false],
    ["https://ilchljxdcmizltvnjptz.supabase.co", "other-studio", false],
    ["https://ilchljxdcmizltvnjptz.supabase.co", "studio-1", true],
  ] as const)("Pro enable on %s for configured studio %s is %s", async (url, studio, allowed) => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
    vi.stubEnv("HONE_QA_XCELL_PRO_STUDIO_ID", studio);
    const result = await actions.saveStudioMachinesAction({ enabled: [PUR, SEN, PRO], defaultModel: PUR });
    expect(result.ok).toBe(allowed);
    expect(RPC.calls.filter((call) => call.fn === "set_studio_machine_model")).toEqual(allowed ? [
      { fn: "set_studio_machine_model", args: { p_studio: "studio-1", p_model: PRO, p_enabled: true } },
    ] : []);
  });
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
  it("a later step that fails names the step that did not save and returns the state the database now holds", async () => {
    RPC.choices = [row(PUR, true, true), row(SEN, false)];
    RPC.answers = ["changed", "unpublished"];
    const res = await actions.saveStudioMachinesAction({ enabled: [PUR, SEN], defaultModel: SEN });
    expect(res).toMatchObject({ ok: false, state: { enabled: [PUR], defaultModel: PUR } });
    expect(!res.ok && res.error).toContain("Only part of your changes could be saved.");
    expect(!res.ok && res.error).toContain("Making Apilus Senior 3G the default did not save.");
    expect(REVALIDATE.paths).toEqual(["/settings/machines"]);
  });
  it("a later step that fails AND a reload that fails still says only part was saved, never that the settings were saved", async () => {
    RPC.choices = [row(PUR, true, true), row(SEN, false)];
    RPC.answers = ["changed", "unpublished"];
    RPC.choicesFailAfter = 1;
    const res = await actions.saveStudioMachinesAction({ enabled: [PUR, SEN], defaultModel: SEN });
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error).toContain("Only part of your changes could be saved.");
    expect(!res.ok && res.error).toContain("Making Apilus Senior 3G the default did not save.");
    expect(!res.ok && res.error).toContain("Please refresh the page.");
    expect(!res.ok && res.error).not.toMatch(/were saved but/);
    expect(res).not.toHaveProperty("state");
  });
  it("a fully successful save whose reload fails still refreshes the page", async () => {
    RPC.choices = [row(PUR, true, true), row(SEN, false)];
    RPC.choicesFailAfter = 1;
    const res = await actions.saveStudioMachinesAction({ enabled: [PUR, SEN], defaultModel: PUR });
    expect(res).toEqual({ ok: false, error: "Your machine settings were saved but could not be reloaded. Please refresh the page." });
    expect(REVALIDATE.paths).toEqual(["/settings/machines"]);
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
    expect(page).not.toContain('"use server"');
    const src = readFileSync("app/(app)/settings/machines/switch-actions.ts", "utf8");
    expect(src.startsWith('"use server";')).toBe(true);
    expect(src.match(/^export (?!async function)/gm)).toBeNull();
  });
});

it("[seed 7025] two tabs set the same default without switching any other model", async () => {
  RPC.answers = ["changed", "unchanged"];
  const results = await replayPair(() => actions.saveStudioMachinesAction({ enabled: [PUR, SEN], defaultModel: SEN }));
  const writes = RPC.calls.filter(call => call.fn !== "get_studio_machine_choices");
  const target = { fn: "set_studio_machine_default", args: { p_studio: "studio-1", p_model: SEN } };
  expect(writes).toEqual([target, target]);
  expect(results.every(result => result.ok)).toBe(true);
});
