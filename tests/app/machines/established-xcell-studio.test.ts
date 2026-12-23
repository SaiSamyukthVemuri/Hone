import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// A studio that has charted on its xCell for a long time, with and without a registered unit. What it sees must not move
// when the machine rules change: these expectations hold on the version before the rules and on the version after them.
type Row = Record<string, unknown>;
const DB = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, readings: [] as Row[], switches: false, calls: [] as string[] }));
const query = vi.hoisted(() => (rows: Row[]) => {
  let out = rows;
  const own = (c: string) => !c.includes(".");
  const val = (v: string) => (v === "null" ? null : v);
  const test = (r: Row, c: string, op: string, v: string): boolean =>
    op.startsWith("not.") ? !test(r, c, op.slice(4), v) : op === "in" ? v.replace(/[()]/g, "").split(",").includes(String(r[c])) : (r[c] ?? null) === val(v);
  const q: Record<string, unknown> = {
    select: () => q, order: () => q, limit: (n: number) => { out = out.slice(0, n); return q; },
    eq: (c: string, v: unknown) => { out = out.filter((r) => (own(c) ? r[c] : (r.sessions as Row)[c.slice("sessions.".length)]) === v); return q; },
    is: (c: string, v: unknown) => { if (own(c)) out = out.filter((r) => (r[c] ?? null) === v); return q; },
    neq: () => q,
    not: (c: string, _op: string, v: unknown) => { out = out.filter((r) => (r[c] ?? null) !== v); return q; },
    in: (c: string, v: unknown[]) => { out = out.filter((r) => v.includes(r[c])); return q; },
    or: (s: string) => {
      const parts = s.split(/,(?![^(]*\))/).map((p) => /^(\w+)\.((?:not\.)?\w+)\.(.+)$/.exec(p)!);
      out = out.filter((r) => parts.some(([, c, op, v]) => test(r, c!, op!, v!)));
      return q;
    },
    maybeSingle: async () => ({ data: out[0] ?? null, error: null }),
    then: (done: (v: unknown) => unknown) => done({ data: out, count: out.length, error: null }),
  };
  return q;
});
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/sessions/session-lineage", () => ({ SessionLineageError: class extends Error {}, assertSessionForClient: async () => undefined }));
vi.mock("@/lib/rollouts/charting-rollout", async (orig) => ({ ...(await orig<object>()), readChartingRollout: async () => "on", chartingRolloutFor: async () => true }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p1", role: "owner" }, studio: { id: "st1" } }),
  studioHasLegacyMachineHistory: async () => DB.tables.session_blocks!.some((b) => b.mode !== null || b.machine_profile_id === "dectro-apilus:xcell"),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => query(DB.tables[table] ?? []),
    rpc: async (fn: string) => {
      DB.calls.push(fn);
      if (fn === "setup_readings_for_block" || fn === "latest_setup_for_client") return { data: DB.readings, error: null, status: 200 };
      if (fn === "get_studio_machine_choices") {
        return { data: DB.switches ? MODELS.map((m) => ({ studio_id: "st1", model_id: m, enabled: m === PUR, is_default: m === PUR, default_model: PUR })) : [], error: null };
      }
      return { data: fn === "get_studio_default_machine" ? [] : null, error: null };
    },
  }),
}));
const PUR = "dectro-apilus:xcell-pur";
const XCELL = "dectro-apilus:xcell";
const MODELS = [PUR, "dectro-apilus:xcell-pro", "dectro-apilus:senior-3g", "dectro-apilus:junior-3g"];

const actions = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions");
const { MACHINE_CATALOGUE } = await import("@/lib/machines/catalogue");
const { selectableDevices } = await import("@/lib/machines/selection");
const { preselectOnlyChoice } = await import("@/lib/machines/preselect");
const { MachinePriorSetup } = await import("@/components/machines/machine-prior-setup");
const { latestMachineSetup } = await import("@/lib/machines/recorded-summary");

const unit = (over: Row = {}): Row => ({
  id: "unit-1", studio_id: "st1", machine_profile_id: PUR, machine_profile_version: 1, display_name: "Dectro xCell",
  installed_options: [], retired_at: null, is_unspecified: false, ...over,
});
const block = (over: Row = {}): Row => ({
  id: "b1", studio_id: "st1", session_id: "s1", deleted_at: null, mode: "thermo", apilus_modality: "Picoflash",
  machine_profile_id: XCELL, studio_machine_id: null, machine_mode_key: null, sessions: { client_id: "c1" }, ...over,
});
// One MultiPlex capture from before UL was retired: every value the practitioner wrote down.
const CAPTURE: Array<[string | null, string, number | string, string, number]> = [
  [null, "displayed_el", 42, "device-display", 0], [null, "displayed_ul", "07.50", "none", 0],
  ["slow_thermolysis", "slow_thermolysis_duration", 1.85, "s", 2], ["slow_thermolysis", "slow_thermolysis_intensity", 30, "%", 0],
  ["snap", "snap_duration", 0.033, "s", 3], ["snap", "snap_intensity", 60, "%", 0], ["snap", "snap_count", 3, "count", 0], ["snap", "snap_interval", 0.5, "s", 2],
];
const readings = (machineId: string): Row[] => CAPTURE.map(([stage, key, value, native, decimals]) => ({
  session_block_id: "b1", machine_profile_id: PUR, machine_profile_version: 1, mode_key: "multiplex", group_key: "g1", channels: [], stage_key: stage, field_key: key,
  value_numeric: typeof value === "number" ? value : null, value_text: typeof value === "string" ? value : null, absence_reason: null, native_unit: native, decimals,
  revision: 1, capture_id: "cap1", studio_machine_id: machineId, observation_source: stage ? "practitioner-entered" : "machine-displayed", recorded_at: "2026-11-02T10:00:00Z",
}));

const STUDIOS = [
  { name: "a registered xCell under its automatic name", units: [unit()], readingUnit: "unit-1", route: { deviceId: "unit-1", unspecified: false } },
  { name: "no registered unit", units: [unit({ id: "ph-1", display_name: "Machine not specified", is_unspecified: true })], readingUnit: "ph-1", route: { deviceId: "ph-1", unspecified: true } },
];
const NEW = { clientId: "c1", sessionId: "s2" };
type Ctx = Awaited<ReturnType<typeof actions.loadMachineSetupContext>>;
const start = (ctx: Ctx) =>
  ctx.clientLastMachine ?? ctx.defaultMachine ?? preselectOnlyChoice(selectableDevices(ctx.scope!, ctx.devices, ctx.catalogue), ctx.legacyMachine !== null, ctx.multiplexRoute !== null && ctx.legacyMachine !== null);

beforeEach(() => { DB.calls = []; DB.readings = []; });

for (const s of STUDIOS) {
  for (const switches of [false, true]) {
    describe(`${s.name}, ${switches ? "with" : "without"} the machine switches`, () => {
      beforeEach(() => {
        DB.switches = switches;
        DB.readings = readings(s.readingUnit);
        DB.tables = {
          studio_machines: s.units, session_blocks: [block()], practitioners: [{ default_machine_id: null, default_machine_mode: null }],
          machine_profile_mode_contract: [{ mode_key: "multiplex", machine_profile_id: PUR, machine_profile_version: 1 }],
        };
      });
      it("starts new areas on its xCell, for a returning client and for a new one, and offers MultiPlex on the same machine", async () => {
        const returning = await actions.loadMachineSetupContext(NEW);
        expect(returning.legacyMachine).toMatchObject({ profileId: XCELL });
        expect(returning.clientLastMachine, "an earlier visit is not a preference (Sam, 17 Dec)").toBeNull();
        expect(start(returning)).toEqual({ kind: "legacy" });
        expect(returning.multiplexRoute).toMatchObject({ modeKey: "multiplex", ...s.route });
        expect(returning.manualMachineOnly ?? false).toBe(false);
      });
      it("a first-time client also starts on it", async () => {
        const ctx = await actions.loadMachineSetupContext({ clientId: "c2", sessionId: "s2" });
        expect(ctx.clientLastMachine).toBeNull();
        expect(start(ctx)).toEqual({ kind: "legacy" });
      });
      it("the last MultiPlex settings are offered for reuse with every value, UL included, and history names them the same", async () => {
        const ctx = await actions.loadMachineSetupContext(NEW);
        expect(ctx.priorSetup.map((r) => [r.stageKey, r.fieldKey, r.value.kind === "value" ? r.value.value : r.value.kind === "text" ? r.value.value : null, r.deviceId]))
          .toEqual(CAPTURE.map(([stage, key, value]) => [stage, key, value, s.readingUnit]));
        const html = renderToStaticMarkup(createElement(MachinePriorSetup, { readings: ctx.priorSetup, catalogue: MACHINE_CATALOGUE, unitNames: ctx.unitNames }));
        for (const shown of ["42", "07.50", "1.85", "30", "0.033", "60", "0.50"]) expect(html, shown).toContain(shown);
        const summary = latestMachineSetup(ctx.priorSetup, MACHINE_CATALOGUE);
        expect(JSON.stringify(summary)).toContain("42");
      });
      it("an area already saved keeps its machine and its readings, and opening it writes nothing", async () => {
        DB.tables.session_blocks = [block({ machine_profile_id: PUR, studio_machine_id: s.readingUnit, machine_mode_key: "multiplex", mode: null }), block({ id: "b0", session_id: "s0" })];
        const ctx = await actions.loadMachineSetupContext({ clientId: "c1", sessionId: "s1", blockId: "b1" });
        expect(ctx.recordedSetup).toHaveLength(CAPTURE.length);
        expect(ctx.multiplexRoute).toMatchObject(s.route);
        expect(ctx.defaultMachine ?? null).toBeNull();
        expect([...new Set(DB.calls)].sort()).toEqual(expect.arrayContaining(["latest_setup_for_client", "setup_readings_for_block"]));
        expect(DB.calls.filter((c) => !/^(get_|latest_setup_for_client$|setup_readings_for_block$)/.test(c))).toEqual([]);
      });
    });
  }
}
