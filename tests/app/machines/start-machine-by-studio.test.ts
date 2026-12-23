import { beforeEach, describe, expect, it, vi } from "vitest";

// The machine a new area starts on, for every kind of studio, through the real loader. The rule in the owner's words: a studio with only a Senior
// starts on the Senior, a studio that really charts on the xCell keeps it as Apilus xCell Pur, and between several machines the practitioner chooses.
type Row = Record<string, unknown>;
const S = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, switches: null as null | { enabled: string[]; def: string }, fail: "" }));
const at = vi.hoisted(() => (r: Row, c: string): unknown => { let v: unknown = r; for (const p of c.split(".")) v = v == null ? null : (v as Row)[p]; return v ?? null; });
const query = vi.hoisted(() => (table: string) => {
  let out = [...(S.tables[table] ?? [])];
  let kind = "";
  const test = (r: Row, c: string, op: string, v: string): boolean => {
    if (op.startsWith("not.")) return !test(r, c, op.slice(4), v);
    if (op === "is") return at(r, c) === (v === "null" ? null : v);
    if (op === "in") return v.replace(/[()]/g, "").split(",").includes(String(at(r, c)));
    throw new Error(`the fake database does not know ${op}`);
  };
  const answer = () => (kind !== "" && kind === S.fail ? { data: null, count: null, error: { code: "08006", message: "connection reset" } } : { data: out, count: out.length, error: null });
  const q: Record<string, unknown> = {
    select: (cols: string) => { if (table === "session_blocks" && cols.startsWith("id")) kind = "history"; return q; },
    eq: (c: string, v: unknown) => { out = out.filter((r) => at(r, c) === v); return q; },
    neq: (c: string, v: unknown) => { out = out.filter((r) => at(r, c) !== v); return q; },
    is: (c: string, v: unknown) => { out = out.filter((r) => at(r, c) === v); return q; },
    not: (c: string, op: string, v: unknown) => { if (c === "retired_at") kind = "retired"; out = out.filter((r) => !test(r, c, op, String(v))); return q; },
    in: (c: string, v: unknown[]) => { out = out.filter((r) => v.includes(at(r, c))); return q; },
    or: (s: string) => {
      const parts = s.split(/,(?![^(]*\))/).map((p) => /^(\w+)\.((?:not\.)?\w+)\.(.+)$/.exec(p)!);
      out = out.filter((r) => parts.some(([, c, op, v]) => test(r, c!, op!, v!)));
      return q;
    },
    order: (c: string, o?: { ascending?: boolean }) => { out.sort((a, b) => String(at(a, c)).localeCompare(String(at(b, c))) * (o?.ascending === false ? -1 : 1)); return q; },
    limit: (n: number) => { out = out.slice(0, n); return q; },
    maybeSingle: async () => ({ ...answer(), data: out[0] ?? null }),
    then: (done: (v: unknown) => unknown) => done(answer()),
  };
  return q;
});
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/sessions/session-lineage", () => ({ SessionLineageError: class extends Error {}, assertSessionForClient: async () => undefined }));
vi.mock("@/lib/rollouts/charting-rollout", async (orig) => ({ ...(await orig<object>()), readChartingRollout: async () => "on", chartingRolloutFor: async () => true }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p1", role: "practitioner" }, studio: { id: "st1" } }),
  studioHasLegacyMachineHistory: async () => S.tables.session_blocks!.some((b) => b.mode !== null || b.machine_profile_id === "dectro-apilus:xcell"),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: query,
    rpc: async (fn: string) => {
      if (fn === "get_studio_machine_choices") return { data: S.switches ? MODELS.map((m) => ({ studio_id: "st1", model_id: m, enabled: S.switches!.enabled.includes(m), is_default: S.switches!.def === m })) : [], error: null };
      return { data: fn === "get_studio_default_machine" || fn === "latest_setup_for_client" ? [] : null, error: null };
    },
  }),
}));
const PUR = "dectro-apilus:xcell-pur";
const SEN = "dectro-apilus:senior-3g";
const JUN = "dectro-apilus:junior-3g";
const MODELS = [PUR, "dectro-apilus:xcell-pro", SEN, JUN];

const actions = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions");
const { MACHINE_CATALOGUE } = await import("@/lib/machines/catalogue");
const { selectableDevices } = await import("@/lib/machines/selection");
const { preselectOnlyChoice } = await import("@/lib/machines/preselect");

const version = (p: string) => MACHINE_CATALOGUE.find((x) => x.profileId === p && x.availability === "active")!.version;
const unit = (id: string, p: string, over: Row = {}): Row => ({ id, studio_id: "st1", machine_profile_id: p, machine_profile_version: version(p), display_name: id, installed_options: [], retired_at: null, is_unspecified: false, ...over });
const GONE = { retired_at: "2026-10-01T00:00:00Z" };
let count = 0;
type Area = { machine: Row; client: string; visit?: string };
const xcell = (client = "x"): Area => ({ machine: { machine_profile_id: "dectro-apilus:xcell", mode: "thermo", apilus_modality: "Picoflash" }, client });
const programme = (): Area => ({ machine: { mode: "thermo", apilus_modality: "Meloflash" }, client: "x" });
const unnamed = (): Area => ({ machine: { mode: "thermo", apilus_modality: "Thermoflash" }, client: "x" });
const multiplex = (): Area => ({ machine: { machine_profile_id: PUR, studio_machine_id: "ph-1", machine_mode_key: "multiplex" }, client: "x" });
const own = (p: string): Area => ({ machine: { machine_profile_id: p, studio_machine_id: "own-1", machine_mode_key: "flash" }, client: "own" });
const times = (n: number, area: () => Area): Area[] => Array.from({ length: n }, area);
const thisVisit = (area: Area): Area => ({ ...area, client: "new", visit: "s-new" });

type Studio = { units?: Row[]; history?: Area[]; switches?: null | { enabled: string[]; def: string }; client?: string; fail?: string };
async function start(s: Studio): Promise<"xCell" | "chooses" | string> {
  count = 0;
  S.fail = s.fail ?? "";
  S.switches = s.switches ?? null;
  S.tables = {
    studio_machines: s.units ?? [],
    // Oldest first: the last one in the list is the latest visit.
    session_blocks: (s.history ?? []).map((a) => {
      const id = String(++count).padStart(3, "0");
      const session = a.visit ?? `s${id}`;
      return { id: `b${id}`, studio_id: "st1", session_id: session, deleted_at: null, mode: null, apilus_modality: null, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null, created_at: `2026-11-01T00:00:00.${id}Z`, ...a.machine, sessions: { id: session, client_id: a.client, deleted_at: null, record_status: "draft" } };
    }),
    practitioners: [{ id: "p1", default_machine_id: null, default_machine_mode: null }],
    machine_profile_mode_contract: MACHINE_CATALOGUE.flatMap((p) => p.modes.map((m) => ({ mode_key: m.key, machine_profile_id: p.profileId, machine_profile_version: p.version }))),
  };
  const ctx = await actions.loadMachineSetupContext({ clientId: s.client ?? "new", sessionId: "s-new" });
  if (ctx.clientLastMachine) return ctx.clientLastMachine.legacy ? "xCell" : ctx.clientLastMachine.deviceId!;
  if (ctx.manualMachineOnly) return "chooses";
  const sole = preselectOnlyChoice(selectableDevices(ctx.scope!, ctx.devices, ctx.catalogue), ctx.legacyMachine !== null, ctx.multiplexRoute !== null && ctx.legacyMachine !== null);
  for (const pick of new Set([ctx.defaultMachine, sole ?? ctx.defaultMachine])) if (pick) return pick.kind === "legacy" ? "xCell" : pick.deviceId;
  return "chooses";
}
const on = (def: string, ...models: string[]) => ({ enabled: [PUR, ...models], def });
beforeEach(() => { S.fail = ""; });

describe.each([["Senior", SEN, JUN], ["Junior", JUN, SEN]])("a studio with a %s", (_name, OWN, OTHER) => {
  const one = [unit("own-1", OWN)];
  const two: Array<[string, Row[], string[]]> = [
    ["two different machines", [unit("own-1", OWN), unit("other-1", OTHER)], [OWN, OTHER]],
    ["two of one model", [unit("own-1", OWN), unit("own-2", OWN)], [OWN]],
  ];
  const STRAY: Array<[string, Area[]]> = [
    ["one xCell area, the rest on its own machine", [...times(6, () => own(OWN)), xcell("stray"), ...times(6, () => own(OWN))]],
    ["one xCell area and nothing else", [xcell("stray")]],
    ["only the latest visit on the xCell", [...times(12, () => own(OWN)), xcell("stray")]],
    ["one MultiPlex saved without a unit", [...times(6, () => own(OWN)), multiplex(), ...times(6, () => own(OWN))]],
    ["nine xCell visits after thirty on its own machine", [...times(30, () => own(OWN)), ...times(9, xcell)]],
    ["forty xCell visits, then twelve on its own machine", [...times(40, xcell), ...times(12, () => own(OWN))]],
    ["four xCell visits before the machine was registered", times(4, xcell)],
    ["many xCell areas in one visit", times(8, () => ({ ...xcell(), visit: "one" }))],
  ];
  const XCELL: Array<[string, Area[]]> = [
    ["most areas on the xCell", [...times(10, xcell), ...times(2, () => own(OWN))]],
    ["five xCell visits and nothing else", times(5, xcell)],
    ["forty xCell visits, then three on its own machine", [...times(40, xcell), ...times(3, () => own(OWN))]],
    ["older areas that name only a programme of the xCell", times(6, programme)],
    ["ten MultiPlex areas saved without a unit", times(10, multiplex)],
  ];

  describe("machine settings on", () => {
    it.each([["nothing", [] as Area[]], ["its own machine", times(8, () => own(OWN))], ["areas that name no machine", times(40, unnamed)], ...STRAY])("starts on its own machine: %s", async (_n, history) => {
      expect(await start({ units: one, switches: on(PUR, OWN), history })).toBe("own-1");
      expect(await start({ units: [...one, unit("old", OTHER, GONE)], switches: on(PUR, OWN), history }), "beside a retired one").toBe("own-1");
    });
    it.each(XCELL)("keeps the xCell it really charts on: %s", async (_n, history) => {
      expect(await start({ units: one, switches: on(PUR, OWN), history })).toBe("xCell");
    });
    it("a retired Pur is never started on, whatever was charted", async () => {
      expect(await start({ units: [...one, unit("pur-old", PUR, GONE)], switches: on(PUR, OWN), history: times(10, xcell) })).toBe("own-1");
    });
    it("a client whose last area is the stray one starts on the studio's own machine, with or without an owner's default", async () => {
      const history = [...times(12, () => own(OWN)), xcell("stray")];
      for (const def of [PUR, OWN]) expect(await start({ units: one, switches: on(def, OWN), history, client: "stray" }), def).toBe("own-1");
    });
    it("a client who always had the xCell starts on it in a studio that charts on the xCell", async () => {
      expect(await start({ units: one, switches: on(PUR, OWN), history: times(8, xcell), client: "x" })).toBe("xCell");
      expect(await start({ units: one, switches: on(OWN, OWN), history: times(8, xcell), client: "x" }), "an earlier visit is no preference, so the owner's default starts").toBe("own-1");
    });
    it("the machine the owner made the default always wins", async () => {
      for (const [name, history] of [...STRAY, ...XCELL]) expect(await start({ units: one, switches: on(OWN, OWN), history }), name).toBe("own-1");
      for (const [name, history] of STRAY) {
        for (const client of ["x", "stray"]) expect(await start({ units: one, switches: on(OWN, OWN), history, client }), `${name}, ${client}`).toBe("own-1");
      }
    });
    it.each(two)("%s: the practitioner chooses, unless the studio charts on the xCell", async (_n, units, models) => {
      for (const [name, history] of [["nothing", [] as Area[]] as const, ...STRAY]) expect(await start({ units, switches: on(PUR, ...models), history }), name).toBe("chooses");
      for (const [name, history] of XCELL) expect(await start({ units, switches: on(PUR, ...models), history }), name).toBe("xCell");
    });
    it("xCell switched off: never the xCell", async () => {
      for (const history of [[], times(10, xcell)]) expect(await start({ units: one, switches: { enabled: [OWN], def: OWN }, history, client: "x" })).toBe("own-1");
    });
    it("the studio's history cannot be read: nobody guesses beside another machine", async () => {
      expect(await start({ units: one, switches: on(PUR, OWN), history: times(10, xcell), fail: "history" })).toBe("chooses");
      expect(await start({ units: one, switches: on(PUR, OWN), fail: "retired" })).toBe("chooses");
      expect(await start({ units: one, switches: on(OWN, OWN), fail: "history" }), "the owner's default still applies").toBe("own-1");
    });
  });

  describe("machine settings off", () => {
    it.each([["nothing", [] as Area[]], ["its own machine", times(8, () => own(OWN))], ...STRAY])("starts on its own machine: %s", async (_n, history) => {
      expect(await start({ units: one, history })).toBe("own-1");
    });
    it.each(XCELL)("the practitioner chooses as today: %s", async (_n, history) => {
      const legacy = history.some((a) => a.machine.mode);
      expect(await start({ units: one, history })).toBe(legacy ? "chooses" : "own-1");
    });
    it("a client whose last area is the stray one starts on the studio's own machine", async () => {
      expect(await start({ units: one, history: [...times(12, () => own(OWN)), xcell("stray")], client: "stray" })).toBe("own-1");
    });
    it.each(two)("%s: the practitioner chooses", async (_n, units) => {
      for (const [name, history] of [...STRAY, ...XCELL]) expect(await start({ units, history }), name).toBe("chooses");
    });
    it("the studio's history cannot be read: the practitioner chooses", async () => {
      expect(await start({ units: one, history: [...times(8, () => own(OWN)), xcell("stray")], fail: "history" })).toBe("chooses");
    });
  });

  describe("an xCell picked by hand for the first area of a visit", () => {
    const before = times(12, () => own(OWN));
    const history = [...before, thisVisit(xcell())];
    it("carries to the next area of that visit, whatever the studio's default is", async () => {
      for (const switches of [on(PUR, OWN), on(OWN, OWN), null]) expect(await start({ units: one, switches, history }), switches?.def ?? "settings off").toBe("xCell");
      expect(await start({ units: one, switches: on(PUR, OWN), history, fail: "history" }), "it needs no look at the studio's history").toBe("xCell");
    });
    it.each(two)("carries in a studio with %s too", async (_n, units, models) => {
      for (const switches of [on(PUR, ...models), null]) expect(await start({ units, switches, history }), switches?.def ?? "settings off").toBe("xCell");
    });
    it("carries as MultiPlex without a unit too", async () => {
      const units = [...one, unit("ph-1", PUR, { is_unspecified: true })];
      expect(await start({ units, switches: on(PUR, OWN), history: [...before, thisVisit(multiplex())] })).toBe("xCell");
    });
    describe("the last visit was copied, which saves its areas without a machine", () => {
      const copied = thisVisit(unnamed());
      const all = [on(PUR, OWN), on(OWN, OWN), null];
      it("a studio that never stored an xCell area starts on its own machine, also with the xCell left on", async () => {
        for (const switches of all) for (const history of [[copied], [...before, copied, copied]]) {
          expect(await start({ units: one, switches, history }), switches?.def ?? "settings off").toBe("own-1");
        }
      });
      it("a studio that stored one xCell area, in any visit, goes on with the xCell", async () => {
        for (const switches of all) for (const stored of [xcell("new"), xcell("stray"), multiplex()]) {
          expect(await start({ units: one, switches, history: [stored, ...times(30, () => own(OWN)), copied] }), switches?.def ?? "settings off").toBe("xCell");
        }
      });
      it("an area with a programme that only an xCell has is an xCell area", async () => {
        for (const switches of all) expect(await start({ units: one, switches, history: [...before, thisVisit(programme())] }), switches?.def ?? "settings off").toBe("xCell");
      });
      it.each(two)("%s and nothing stored on an xCell: the practitioner chooses", async (_n, units, models) => {
        for (const switches of [on(PUR, ...models), null]) expect(await start({ units, switches, history: [copied] }), switches?.def ?? "settings off").toBe("chooses");
      });
      it("a studio with only the xCell goes on with it", async () => {
        for (const units of [[], [unit("pur-1", PUR)]]) for (const switches of [on(PUR), null]) expect(await start({ units, switches, history: [copied] })).toBe("xCell");
      });
      it("a picked machine after it, an earlier visit, an xCell that is off or retired: as before", async () => {
        const history = [xcell("stray"), ...before, copied];
        const settings = { units: one, switches: on(PUR, OWN) };
        expect(await start({ ...settings, history: [...history, thisVisit(own(OWN))] }), "a picked machine after it").toBe("own-1");
        expect(await start({ ...settings, history: [xcell("stray"), ...before, { ...unnamed(), client: "new" }] }), "an earlier visit").toBe("own-1");
        expect(await start({ units: one, switches: { enabled: [OWN], def: OWN }, history }), "off").toBe("own-1");
        expect(await start({ ...settings, units: [...one, unit("pur-old", PUR, GONE)], history }), "retired").toBe("own-1");
      });
      it("the studio's areas cannot be read: the practitioner chooses", async () => {
        expect(await start({ units: one, switches: on(PUR, OWN), history: [xcell("stray"), copied], fail: "history" })).toBe("chooses");
      });
    });
    it("does not carry to a later visit, past a newer area on its own machine, or to an xCell that is off", async () => {
      expect(await start({ units: one, switches: on(PUR, OWN), history: [...before, xcell("new")] }), "an earlier visit").toBe("own-1");
      expect(await start({ units: one, switches: on(PUR, OWN), history: [...history, thisVisit(own(OWN))] }), "a newer area").toBe("own-1");
      expect(await start({ units: one, switches: { enabled: [OWN], def: OWN }, history }), "xCell off").toBe("own-1");
    });
    it("does not carry once the studio retired its Pur in between, saved with or without the unit", async () => {
      const units = [...one, unit("pur-old", PUR, GONE)];
      const onThePur = { machine: { machine_profile_id: PUR, studio_machine_id: "pur-old", machine_mode_key: "multiplex" }, client: "x" };
      for (const area of [xcell(), onThePur]) expect(await start({ units, switches: on(PUR, OWN), history: [...before, thisVisit(area)] })).toBe("own-1");
    });
    it("a correction of an area saved earlier is given no start machine", async () => {
      await start({ units: one, switches: on(PUR, OWN), history });
      const ctx = await actions.loadMachineSetupContext({ clientId: "new", sessionId: "s-new", blockId: "b013" });
      expect([ctx.defaultMachine, ctx.manualMachineOnly]).toEqual([null, false]);
      expect(ctx.devices.map((x) => x.deviceId)).toContain("own-1");
    });
  });

  describe("a registered xCell Pur beside it, and the xCell is the stored default", () => {
    const pur = unit("pur-1", PUR);
    const units = [...one, pur];
    const onThePur = (client = "x"): Area => ({ machine: { machine_profile_id: PUR, studio_machine_id: "pur-1", machine_mode_key: "multiplex" }, client });
    it.each([["nothing", [] as Area[]], ["its own machine", times(8, () => own(OWN))], ["areas that name no machine", times(40, unnamed)], ...STRAY])("the practitioner chooses: %s", async (_n, history) => {
      expect(await start({ units, switches: on(PUR, OWN), history })).toBe("chooses");
      expect(await start({ units: [...units, unit("other-1", OTHER)], switches: on(PUR, OWN, OTHER), history }), "three machines").toBe("chooses");
      expect(await start({ units, history }), "settings off").toBe("chooses");
    });
    it.each([...XCELL, ["ten areas on the registered unit", times(10, onThePur)] as [string, Area[]]])("starts on the xCell it really charts on: %s", async (_n, history) => {
      expect(await start({ units, switches: on(PUR, OWN), history })).toBe("xCell");
      expect(await start({ units: [...units, unit("pur-old", PUR, GONE)], switches: on(PUR, OWN), history }), "it replaced an older Pur").toBe("xCell");
    });
    it("a machine that is switched off or taken out of service is no choice, so the xCell starts", async () => {
      for (const history of [[], times(12, () => own(OWN))]) {
        expect(await start({ units, switches: on(PUR), history }), "switched off").toBe("xCell");
        expect(await start({ units: [pur, unit("own-1", OWN, GONE)], switches: on(PUR, OWN), history }), "out of service").toBe("xCell");
      }
    });
    it("the machine of this visit comes first, an earlier visit of the client does not", async () => {
      const history = [...times(12, () => own(OWN)), xcell("stray")];
      const settings = { units, switches: on(PUR, OWN) };
      expect(await start({ ...settings, history, client: "stray" }), "an earlier visit on the xCell").toBe("chooses");
      expect(await start({ ...settings, history: times(10, onThePur).concat(own(OWN)), client: "own" }), "an earlier visit on its own machine").toBe("xCell");
      expect(await start({ ...settings, history: [...times(12, () => own(OWN)), thisVisit(xcell())] }), "the xCell in this visit").toBe("xCell");
      expect(await start({ ...settings, history: [...times(12, xcell), thisVisit(own(OWN))] }), "its own machine in this visit").toBe("own-1");
    });
    it("another default of the owner always wins", async () => {
      for (const [name, history] of [...STRAY, ...XCELL]) expect(await start({ units, switches: on(OWN, OWN), history }), name).toBe("own-1");
    });
    it("the history cannot be read: the practitioner chooses, and the panel is not turned manual", async () => {
      expect(await start({ units, switches: on(PUR, OWN), history: times(10, xcell), fail: "history" })).toBe("chooses");
      const ctx = await actions.loadMachineSetupContext({ clientId: "new", sessionId: "s-new" });
      expect(ctx.manualMachineOnly).toBe(false);
      expect(await start({ units, switches: on(PUR, OWN), history: times(10, xcell), client: "x", fail: "history" }), "nor does an earlier visit of the client decide").toBe("chooses");
    });
  });

  describe("its only machine was taken out of service", () => {
    const gone = [unit("own-1", OWN, GONE)];
    it("and it never charted on an xCell: the practitioner chooses", async () => {
      for (const history of [[], times(25, () => own(OWN)), times(6, unnamed)]) {
        expect(await start({ units: gone, switches: on(PUR), history })).toBe("chooses");
        expect(await start({ units: gone, history })).toBe("chooses");
      }
    });
    it("and it has charted on an xCell, also long ago: it starts on the xCell", async () => {
      for (const history of [[xcell()], [xcell(), ...times(25, () => own(OWN))], times(10, xcell)]) {
        expect(await start({ units: gone, switches: on(PUR), history })).toBe("xCell");
        expect(await start({ units: gone, history })).toBe("xCell");
      }
    });
    it("and its history cannot be read: the practitioner chooses", async () => {
      expect(await start({ units: gone, switches: on(PUR), history: [xcell()], fail: "history" })).toBe("chooses");
    });
  });
});

describe("a studio with nothing registered and nothing retired", () => {
  it.each([["a new studio", [] as Area[]], ["one xCell area", [xcell()]], ["many xCell areas", times(30, xcell)], ["areas that name no machine", times(6, unnamed)]])("starts on the xCell: %s", async (_n, history) => {
    expect(await start({ switches: on(PUR), history })).toBe("xCell");
    if (history.length > 0) expect(await start({ history }), "settings off").toBe("xCell");
    expect(await start({ switches: on(PUR), history, fail: "history" }), "history not readable").toBe("xCell");
  });
  it("the list of retired machines cannot be read: its Pur may be retired, so the practitioner chooses", async () => {
    expect(await start({ switches: on(PUR), history: [xcell()], fail: "retired" })).toBe("chooses");
  });
  it.each([["nothing", [] as Area[]], ["one xCell area", [xcell()]], ["many xCell areas", times(30, xcell)], ["areas that name no machine", times(6, unnamed)], ["many areas in one visit", times(8, () => ({ ...xcell(), visit: "one" }))]])("a studio with only a registered Pur always starts on it: %s", async (_n, history) => {
    for (const units of [[unit("pur-1", PUR)], [unit("pur-1", PUR), unit("pur-old", PUR, GONE)]]) {
      for (const fail of ["", "history", "retired"]) {
        expect(await start({ units, switches: on(PUR), history, fail }), `settings on, ${fail}`).toBe("xCell");
        expect(await start({ units, switches: on(PUR, SEN, JUN), history, fail }), `every model on, ${fail}`).toBe("xCell");
        expect(["xCell", "pur-1"], `settings off, ${fail}`).toContain(await start({ units, history, fail }));
      }
    }
  });
  it("a retired Pur: the practitioner chooses", async () => {
    expect(await start({ units: [unit("pur-old", PUR, GONE)], switches: on(PUR), history: times(10, xcell) })).toBe("chooses");
  });
});
