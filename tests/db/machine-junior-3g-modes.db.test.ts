import { afterAll, describe, expect, it } from "vitest";
import { MACHINE_CATALOGUE } from "../../lib/machines/catalogue";
import { currentProfile, modeFields, type MachineMode } from "../../lib/machines/profile-contract";
import { planContractPublication } from "../../lib/machines/contract-publication";
import { asRole, closePool, RECORD_GROUP_SQL, seedSession, seedStudio, type SeededStudio } from "./helpers/harness";

afterAll(closePool);

// HON-81, Sam's Junior 3G decisions (5 Dec): Junior Thermolysis takes hundredths, so 0.1 and 0.12 both save and reopen with no rounding;
// Junior OmniBlend records the displayed readings with no starting-current field and no assumed order; Flash Thermo stays its own mode.
// The REAL Junior v3 contract rows from the deployment plan, published inside a transaction that every case rolls back, so nothing here
// outlives its own case (the shared stack's other suites see no published 3G contract).
const JUN = "dectro-apilus:junior-3g";
const JUNIOR = currentProfile(MACHINE_CATALOGUE, JUN)!;
const NEW = ["thermolysis", "omniblend"];
const plan = planContractPublication().publish;
const isNew = (r: (typeof plan)[number]) => r.p_machine_profile_id === JUN && NEW.includes(r.p_mode_key);
const BEFORE = plan.filter((r) => !isNew(r));
const ADDED = plan.filter(isNew);
const mode = (key: string) => JUNIOR.modes.find((m) => m.key === key)!;
const PUBLISH = "select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb) as n";
type Q = (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
const publish = async (q: Q, rows: typeof plan) => {
  const out: Record<string, number> = {};
  for (const c of rows) {
    out[`${c.p_machine_profile_id}@${c.p_machine_profile_version}:${c.p_mode_key}`] = Number((await q(PUBLISH, [c.p_machine_profile_id, c.p_machine_profile_version, c.p_mode_key, c.p_channels_max, c.p_requires_installed_option, JSON.stringify(c.p_fields)])).rows[0]!.n);
  }
  return out;
};
const asOwner = async (q: Q, studio: SeededStudio) => {
  await q("reset role"); await q("set local role authenticated");
  await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: studio.userId, role: "authenticated" })]);
};
const asService = async (q: Q) => { await q("reset role"); await q("set local role service_role"); };
const register = async (q: Q, studio: SeededStudio) =>
  (await q("select public.register_studio_machine($1,$2,$3,'Apilus Junior 3G','{}') as id", [studio.studioId, JUN, JUNIOR.version])).rows[0]!.id as string;
// One displayed reading per field; `values` overrides by field key. Text fields carry a program identifier.
const readings = (m: MachineMode, values: Record<string, string> = {}) =>
  modeFields(m).map(({ field: f, stageKey }) => ({
    stage_key: stageKey, field_key: f.key, observation_source: f.expectedSource,
    ...(f.valueKind === "text" ? { value_text: "003i" } : { value: values[f.key] ?? (f.decimals === 2 ? "0.27" : f.decimals === 1 ? "1.3" : "7") }),
  }));
const record = (q: Q, studio: SeededStudio, visit: { sessionId: string; blockId: string }, device: string, modeKey: string, payload: unknown[]) =>
  q(RECORD_GROUP_SQL, [visit.blockId, device, modeKey, "main", [], JSON.stringify(payload), visit.sessionId, studio.clientId]);
const table = async (q: Q, blockId: string) =>
  (await q("select mode_key, stage_key, field_key, value_numeric::text as value_numeric, value_text, native_unit, decimals, machine_profile_version from public.treatment_setup_readings where session_block_id=$1 order by field_key", [blockId])).rows;
const reopen = async (q: Q, visit: { sessionId: string; blockId: string }) =>
  (await q("select public.setup_readings_for_block($1,$2) as data", [visit.blockId, visit.sessionId])).rows[0]!.data as Array<Record<string, unknown>>;

describe("Junior 3G publication is additive to what production already holds", () => {
  it("today's rows republish as no-ops, the two Junior rows add exactly their fields, a third run changes nothing, nothing is refused", async () => {
    expect(ADDED.map((r) => r.p_mode_key)).toEqual(NEW);
    expect(ADDED.every((r) => r.p_machine_profile_version === 3)).toBe(true);
    await asRole("service_role", async (q) => {
      const present = Number((await q("select count(*) as n from public.machine_profile_mode_contract where machine_profile_id=$1 and machine_profile_version=3 and mode_key = any($2)", [JUN, NEW])).rows[0]!.n);
      expect(present, "the two new Junior rows are not already on this stack (the case proves nothing otherwise)").toBe(0);
      await publish(q, BEFORE);
      const second = await publish(q, plan);
      for (const r of BEFORE) expect(second[`${r.p_machine_profile_id}@${r.p_machine_profile_version}:${r.p_mode_key}`], r.p_mode_key).toBe(0);
      for (const r of ADDED) expect(second[`${r.p_machine_profile_id}@3:${r.p_mode_key}`], r.p_mode_key).toBe(r.p_fields.length);
      expect(Object.values(await publish(q, plan)).every((n) => n === 0)).toBe(true);
      const fields = async (m: string) => (await q("select field_key, decimals from public.machine_profile_field_contract where machine_profile_id=$1 and machine_profile_version=3 and mode_key=$2 order by field_key", [JUN, m])).rows;
      expect((await fields("thermolysis")).find((f) => f.field_key === "hf_pulse_time")).toEqual({ field_key: "hf_pulse_time", decimals: 2 });
      expect((await fields("omniblend")).map((f) => f.field_key)).toEqual(["galvanic_current", "galvanic_time", "max_hf", "program_identifier"]);
      expect((await fields("flash")).find((f) => f.field_key === "hf_pulse_time"), "Flash Thermo keeps its own contract").toEqual({ field_key: "hf_pulse_time", decimals: 2 });
    });
  });
});

describe("Junior 3G Thermolysis and OmniBlend save and reopen exactly", () => {
  it("BEFORE its contract publishes, a Junior Thermolysis save is refused by the database and nothing is written", async () => {
    const studio = await seedStudio("jun-pre");
    const visit = await seedSession(studio);
    await asRole("service_role", async (q) => {
      await publish(q, BEFORE);
      await asOwner(q, studio);
      const device = await register(q, studio);
      await q("savepoint unpublished");
      await expect(record(q, studio, visit, device, "thermolysis", readings(mode("thermolysis"), { hf_pulse_time: "0.12" }))).rejects.toMatchObject({ code: "23514" });
      await q("rollback to savepoint unpublished");
      expect(await table(q, visit.blockId)).toEqual([]);
    });
  });

  it("Thermolysis stores 0.1 and 0.12 exactly (table, reopen, next visit; one capture each); a third decimal is refused; saved as Thermolysis, not Flash Thermo", async () => {
    // One studio per value: inside one transaction now() is constant, so two visits of one client would tie for "latest".
    const cases: Array<{ value: string; studio: SeededStudio; visit: { sessionId: string; blockId: string }; next: { sessionId: string; blockId: string }; third: { sessionId: string; blockId: string } }> = [];
    for (const value of ["0.1", "0.12"]) {
      const studio = await seedStudio("jun-thermo");
      cases.push({ value, studio, visit: await seedSession(studio), next: await seedSession(studio), third: await seedSession(studio) });
    }
    await asRole("service_role", async (q) => {
      await publish(q, plan);
      for (const { value, studio, visit, next, third } of cases) {
        await asOwner(q, studio);
        const device = await register(q, studio);
        await record(q, studio, visit, device, "thermolysis", readings(mode("thermolysis"), { hf_pulse_time: value }));
        const saved = (await table(q, visit.blockId)).find((r) => r.field_key === "hf_pulse_time");
        expect(saved).toEqual({ mode_key: "thermolysis", stage_key: null, field_key: "hf_pulse_time", value_numeric: value, value_text: null, native_unit: "s", decimals: 2, machine_profile_version: 3 });
        const reopened = (await reopen(q, visit)).find((r) => r.field_key === "hf_pulse_time")!;
        expect(reopened.value_numeric, `reopen ${value}`).toBe(value);
        // The capture history carries the capture, not values: one Thermolysis capture of the Junior v3 contract with its four fields.
        const history = (await q("select public.setup_capture_history_for_block($1) as data", [visit.blockId])).rows[0]!.data as Array<Record<string, unknown>>;
        expect(history).toEqual([expect.objectContaining({ mode_key: "thermolysis", machine_profile_id: JUN, machine_profile_version: 3, field_count: 4 })]);
        const previous = (await q("select public.latest_setup_for_client($1,$2,$3) as data", [studio.studioId, studio.clientId, next.sessionId])).rows[0]!.data as Array<Record<string, unknown>>;
        expect(previous.find((r) => r.field_key === "hf_pulse_time")!.value_numeric, `the next visit shows ${value} exactly`).toBe(value);
        await q("savepoint third_decimal");
        await expect(record(q, studio, third, device, "thermolysis", readings(mode("thermolysis"), { hf_pulse_time: "0.123" }))).rejects.toMatchObject({ code: "23514" });
        await q("rollback to savepoint third_decimal");
      }
    });
  });

  it("OmniBlend saves the displayed readings with no starting-current field and no stage order; a starting current is refused", async () => {
    const studio = await seedStudio("jun-omni");
    const visit = await seedSession(studio);
    await asRole("service_role", async (q) => {
      await publish(q, plan);
      await asOwner(q, studio);
      const device = await register(q, studio);
      const omni = readings(mode("omniblend"), { galvanic_time: "12", galvanic_current: "0.35", max_hf: "29" });
      expect(omni.map((r) => r.field_key).sort()).toEqual(["galvanic_current", "galvanic_time", "max_hf", "program_identifier"]);
      expect(omni.every((r) => r.stage_key === null), "no stage, so no order between galvanic and H.F.").toBe(true);
      await q("savepoint starting_current");
      await expect(record(q, studio, visit, device, "omniblend", [...omni, { stage_key: null, field_key: "starting_current", value_text: "Glv hf", observation_source: "practitioner-entered" }])).rejects.toMatchObject({ code: "23514" });
      await q("rollback to savepoint starting_current");
      await record(q, studio, visit, device, "omniblend", omni);
      const saved = await table(q, visit.blockId);
      expect(saved.map((r) => [r.field_key, r.value_numeric ?? r.value_text])).toEqual([["galvanic_current", "0.35"], ["galvanic_time", "12"], ["max_hf", "29"], ["program_identifier", "003i"]]);
      expect(saved.every((r) => r.mode_key === "omniblend" && r.stage_key === null)).toBe(true);
      const reopened = await reopen(q, visit);
      expect(reopened.map((r) => r.field_key).sort()).toEqual(["galvanic_current", "galvanic_time", "max_hf", "program_identifier"]);
    });
  });

  it("an older Junior chart, saved under the earlier publication, reopens unchanged after the new rows publish", async () => {
    const studio = await seedStudio("jun-older");
    const visit = await seedSession(studio);
    const next = await seedSession(studio);
    await asRole("service_role", async (q) => {
      await publish(q, BEFORE);
      await asOwner(q, studio);
      const device = await register(q, studio);
      await record(q, studio, visit, device, "flash", readings(mode("flash"), { hf_pulse_time: "0.05" }));
      const before = { table: await table(q, visit.blockId), reopen: await reopen(q, visit), history: (await q("select public.setup_capture_history_for_block($1) as data", [visit.blockId])).rows[0]!.data };
      expect(before.table.find((r) => r.field_key === "hf_pulse_time")).toMatchObject({ mode_key: "flash", value_numeric: "0.05", decimals: 2, machine_profile_version: 3 });
      await asService(q);
      expect(Object.values(await publish(q, ADDED)).every((n) => n > 0)).toBe(true);
      await asOwner(q, studio);
      expect(await table(q, visit.blockId)).toEqual(before.table);
      expect(await reopen(q, visit)).toEqual(before.reopen);
      expect((await q("select public.setup_capture_history_for_block($1) as data", [visit.blockId])).rows[0]!.data).toEqual(before.history);
      const previous = (await q("select public.latest_setup_for_client($1,$2,$3) as data", [studio.studioId, studio.clientId, next.sessionId])).rows[0]!.data as Array<Record<string, unknown>>;
      expect(previous.find((r) => r.field_key === "hf_pulse_time")!.value_numeric).toBe("0.05");
    });
  });
});
