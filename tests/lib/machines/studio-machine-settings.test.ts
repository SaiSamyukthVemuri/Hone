import { describe, expect, it } from "vitest";
import {
  readStudioMachineSettings,
  readStudioMachineSwitches,
  setStudioMachineDefault,
  setStudioMachineModel,
  STUDIO_MACHINE_MODELS,
} from "../../../lib/machines/studio-machine-settings";

const S = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const PUR = "dectro-apilus:xcell-pur";
const PRO = "dectro-apilus:xcell-pro";
const SEN = "dectro-apilus:senior-3g";
const JUN = "dectro-apilus:junior-3g";
const row = (model_id: string, enabled: boolean, is_default = false, studio_id = S) => ({ studio_id, model_id, enabled, is_default });
const reads = (data: unknown, error: { message?: string } | null = null) => async () => ({ data, error });

describe("the registry: Dectro, four models, Pur and Pro on one field definition", () => {
  it("lists XCell Pur, XCell Pro, Senior 3G and Junior 3G under Dectro; Pur and Pro share the xCell fields and keep their own model ids", () => {
    expect(STUDIO_MACHINE_MODELS.map((m) => [m.family, m.name])).toEqual([
      ["Dectro", "Apilus XCell Pur"], ["Dectro", "Apilus XCell Pro"], ["Dectro", "Apilus Senior 3G"], ["Dectro", "Apilus Junior 3G"],
    ]);
    const fields = Object.fromEntries(STUDIO_MACHINE_MODELS.map((m) => [m.modelId, m.fields]));
    expect(fields[PUR]).toBe(fields[PRO]);
    expect(new Set(STUDIO_MACHINE_MODELS.map((m) => m.modelId)).size).toBe(4);
    expect(STUDIO_MACHINE_MODELS.find((m) => m.modelId === PRO)?.chartable).toBe(false);
  });
});

describe("reading the switches", () => {
  it("no row for this studio is OFF (the rollout does not apply here); a failed, thrown or non-array read is FAILED; neither is ever a guess", async () => {
    await expect(readStudioMachineSwitches(S, reads([]))).resolves.toEqual({ kind: "off" });
    await expect(readStudioMachineSwitches(S, reads([row(PUR, true, true, OTHER)]))).resolves.toEqual({ kind: "off" });
    await expect(readStudioMachineSwitches(S, reads(null, { message: "x" }))).resolves.toEqual({ kind: "failed" });
    await expect(readStudioMachineSwitches(S, reads({ studio_id: S }))).resolves.toEqual({ kind: "failed" });
    await expect(readStudioMachineSwitches(S, async () => { throw new Error("down"); })).resolves.toEqual({ kind: "failed" });
    await expect(readStudioMachineSettings(S, reads([]))).resolves.toBeNull();
  });

  it("before 0419 is applied the command does not exist: that is OFF, not a failure, so this code can deploy ahead of the migration", async () => {
    // PostgREST answers an unknown function with PGRST202; Postgres itself with 42883. Either means the switches do not exist here yet.
    for (const code of ["PGRST202", "42883"]) {
      await expect(readStudioMachineSwitches(S, reads(null, { message: "missing", code } as { message: string }))).resolves.toEqual({ kind: "off" });
    }
    await expect(readStudioMachineSwitches(S, reads(null, { message: "denied", code: "42501" } as { message: string }))).resolves.toEqual({ kind: "failed" });
  });

  it("the enabled models in registry order and the one default, from this studio's rows only", async () => {
    const data = [row(SEN, true, true), row(PUR, true), row(PRO, false), row(JUN, false), row(JUN, true, true, OTHER)];
    await expect(readStudioMachineSettings(S, reads(data))).resolves.toEqual({ enabled: [PUR, SEN], defaultModel: SEN });
  });

  it("a default that is off, missing, doubled or unknown is MALFORMED (failed), never repaired by picking another", async () => {
    for (const data of [
      [row(PUR, false, true), row(SEN, true)],
      [row(PUR, true), row(SEN, true)],
      [row(PUR, true, true), row(SEN, true, true)],
      [row("dectro-apilus:bogus", true, true), row(PUR, true)],
    ]) {
      await expect(readStudioMachineSwitches(S, reads(data))).resolves.toEqual({ kind: "failed" });
    }
  });
});

describe("writing the switches", () => {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const answer = (data: unknown, error: { message?: string } | null = null) => async (fn: string, args?: Record<string, unknown>) => {
    calls.push([fn, args]);
    return { data, error };
  };

  it("sends exactly the command's arguments and treats changed and unchanged as saved", async () => {
    calls.length = 0;
    await expect(setStudioMachineModel(S, SEN, true, answer("changed"))).resolves.toEqual({ ok: true });
    await expect(setStudioMachineDefault(S, SEN, answer("unchanged"))).resolves.toEqual({ ok: true });
    expect(calls).toEqual([
      ["set_studio_machine_model", { p_studio: S, p_model: SEN, p_enabled: true }],
      ["set_studio_machine_default", { p_studio: S, p_model: SEN }],
    ]);
  });

  it("each refusal the command returns becomes its own sentence; an error or an unknown answer is the generic one", async () => {
    expect(await setStudioMachineModel(S, PUR, false, answer("is_default"))).toEqual({ ok: false, error: expect.stringMatching(/default machine.*another default/i) });
    expect(await setStudioMachineModel(S, JUN, true, answer("unpublished"))).toEqual({ ok: false, error: expect.stringMatching(/not available yet/i) });
    expect(await setStudioMachineDefault(S, JUN, answer("not_enabled"))).toEqual({ ok: false, error: expect.stringMatching(/turn this machine on/i) });
    expect(await setStudioMachineModel(S, SEN, true, answer(null, { message: "boom" }))).toEqual({ ok: false, error: expect.stringMatching(/could not be saved/) });
    expect(await setStudioMachineModel(S, SEN, true, answer("surprise"))).toEqual({ ok: false, error: expect.stringMatching(/could not be saved/) });
  });

  it("an unknown model is refused before any call, and XCell Pro cannot be switched on from the app (nothing charts it yet)", async () => {
    calls.length = 0;
    expect((await setStudioMachineModel(S, "dectro-apilus:bogus", true, answer("changed"))).ok).toBe(false);
    expect((await setStudioMachineDefault(S, "dectro-apilus:bogus", answer("changed"))).ok).toBe(false);
    expect(await setStudioMachineModel(S, PRO, true, answer("changed"))).toEqual({ ok: false, error: expect.stringMatching(/not available yet/i) });
    expect(calls).toEqual([]);
  });
});
