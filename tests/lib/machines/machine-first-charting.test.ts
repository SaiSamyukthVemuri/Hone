import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import type {
  MachineField,
  MachineMode,
  MachineProfile,
} from "@/lib/machines/profile-contract";
import {
  clearSelection,
  resolveSelection,
  selectDevice,
  selectableDevices,
  selectionKey,
  type SelectionScope,
  type SelectionStore,
  type StoredSelection,
  type StudioDevice,
} from "@/lib/machines/selection";
import {
  addSettingGroup,
  blocksSubmission,
  defaultSettingGroups,
  nativeFieldGroups,
  priorSetupView,
  proposeSetup,
  recordedUnitLabel,
  settingGroupIssues,
  unitLabel,
  type RecordedSetup,
} from "@/lib/machines/charting";
import { validateReading } from "@/lib/machines/validate-reading";
const field = (over: Partial<MachineField>): MachineField => ({
  key: "current",
  nativeLabel: "Current",
  quantity: "current",
  unit: "µA",
  decimals: 0,
  optional: false,
  expectedSource: "practitioner-entered",
  editable: true,
  verification: "device-confirmed",
  evidence: ["fx"],
  ...over,
});
const mode = (over: Partial<MachineMode>): MachineMode => ({
  key: "galvanic",
  nativeLabel: "Galvanic",
  family: "galvanic",
  availability: "active",
  verification: "device-confirmed",
  evidence: ["fx"],
  stages: [],
  fields: [],
  ...over,
});
const profile = (over: Partial<MachineProfile>): MachineProfile => ({
  profileId: "fixture:multineedle",
  version: 2,
  family: "Permanence/GEMM-16",
  manufacturer: "Fixture",
  model: "Multineedle",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "not-applicable" },
  evidence: [
    {
      id: "fx",
      kind: "studio-device-photo",
      consultedOn: "2026-10-12",
      establishes: "A synthetic unit used to exercise the ready paths.",
    },
  ],
  openQuestions: [],
  modes: [],
  ...over,
});
const FIXTURE = profile({
  channels: {
    count: 16,
    nativeLabel: "Channel",
    associationRequired: false,
    supportsDistinctSettingGroups: true,
    verification: "device-confirmed",
    evidence: ["fx"],
  },
  modes: [
    mode({
      fields: [
        field({
          ranges: [
            {
              max: 400,
              class: "hardware-enforced",
              evidence: "fx",
              discrepancy: "the brochure and the manual disagree",
            },
          ],
        }),
        field({ key: "duration", nativeLabel: "Time", quantity: "duration", unit: "s" }),
      ],
    }),
    mode({
      key: "adjunct",
      nativeLabel: "Cataphoresis",
      family: "adjunct",
      requiresInstalledOption: "cataphoresis-head",
      fields: [field({})],
    }),
  ],
});
const CAT = [FIXTURE, ...MACHINE_CATALOGUE];
const XCELL = MACHINE_CATALOGUE.find((p) => p.profileId === "dectro-apilus:xcell")!;
const ALICE: SelectionScope = { studioId: "studio-A", practitionerId: "alice" };
const BOB: SelectionScope = { studioId: "studio-A", practitionerId: "bob" };
const ALICE_AT_B: SelectionScope = { studioId: "studio-B", practitionerId: "alice" };
const DEV = (over: Partial<StudioDevice> = {}): StudioDevice => ({
  deviceId: "room-1",
  studioId: "studio-A",
  profileId: "fixture:multineedle",
  profileVersion: 2,
  displayName: "Room 1 Multineedle",
  installedOptions: [],
  retiredAt: null,
  ...over,
});
const DEVICES = [
  DEV(),
  DEV({ deviceId: "room-2" }),
  DEV({ deviceId: "b-room-1", studioId: "studio-B" }),
  DEV({ deviceId: "retired-1", retiredAt: "2026-09-01T00:00:00Z" }),
  DEV({
    deviceId: "unverified-1",
    profileId: "silhouettone:evolution-st-350",
    profileVersion: 1,
  }),
];
function memoryStore() {
  const rows = new Map<string, StoredSelection>();
  const store: SelectionStore & { keys: () => string[] } = {
    async read(scope) {
      return rows.get(selectionKey(scope)) ?? null;
    },
    async write(scope, selection) {
      if (selection === null) rows.delete(selectionKey(scope));
      else rows.set(selectionKey(scope), selection);
    },
    keys: () => [...rows.keys()],
  };
  return store;
}
let store: ReturnType<typeof memoryStore>;
beforeEach(() => {
  store = memoryStore();
});
const pick = (
  scope: SelectionScope,
  deviceId: string,
  modeKey: string | null = "galvanic",
  devices = DEVICES,
) => selectDevice(scope, deviceId, modeKey, devices, store, CAT);
async function readyDeviceId(scope: SelectionScope, devices = DEVICES) {
  const r = await resolveSelection(scope, devices, store, CAT);
  if (r.state !== "ready") throw new Error(`expected ready, got ${r.state}`);
  return r.device.deviceId;
}
async function expectRefused(result: ReturnType<typeof pick>, code: string) {
  const r = await result;
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.code).toBe(code);
}
describe("machine first, and remembered", () => {
  it("starts with nothing, remembers an explicit choice, and survives reload", async () => {
    expect(await resolveSelection(ALICE, DEVICES, store, CAT)).toEqual({ state: "none" });
    expect((await pick(ALICE, "room-1")).ok).toBe(true);
    const r = await resolveSelection(ALICE, DEVICES, store, CAT);
    if (r.state !== "ready") throw new Error("expected ready");
    expect(r.profile.profileId).toBe("fixture:multineedle");
    expect(r.mode?.key).toBe("galvanic");
    for (let i = 0; i < 3; i++) expect(await readyDeviceId(ALICE)).toBe("room-1");
  });
  it("a change replaces the choice, a NEW CHART keeps it, clearing forgets it", async () => {
    await pick(ALICE, "room-1");
    await pick(ALICE, "room-2");
    const asFirstChartRendered = await resolveSelection(ALICE, DEVICES, store, CAT);
    const reordered = [...DEVICES].reverse();
    expect(await resolveSelection(ALICE, reordered, store, CAT)).toEqual(asFirstChartRendered);
    expect(await readyDeviceId(ALICE, reordered)).toBe("room-2");
    await clearSelection(ALICE, store);
    expect(await resolveSelection(ALICE, DEVICES, store, CAT)).toEqual({ state: "none" });
  });
  it("is keyed by practitioner AND studio, isolating each", async () => {
    expect(selectionKey(ALICE)).toBe("studio-A:alice");
    await pick(ALICE, "room-1");
    expect(await resolveSelection(BOB, DEVICES, store, CAT)).toEqual({ state: "none" });
    expect(await resolveSelection(ALICE_AT_B, DEVICES, store, CAT)).toEqual({
      state: "none",
    });
    expect(store.keys()).toEqual(["studio-A:alice"]);
    await pick(BOB, "room-2");
    expect(await readyDeviceId(ALICE)).toBe("room-1");
    expect(await readyDeviceId(BOB)).toBe("room-2");
  });
});
describe("an unavailable or unverified machine is shown, never silently replaced", () => {
  const shown = (state: string, re: RegExp) => ({ state, reason: expect.stringMatching(re) });
  const gone = DEVICES.filter((d) => d.deviceId !== "room-1");
  const stale = [DEV({ profileVersion: 1 })];
  const blocked = {
    ...shown("not-verified", /repeat upper bound|not offered/i),
    profile: { model: "Evolution ST 350" },
  };
  it.each([
    ["a device that left", "room-1", gone, shown("unavailable", /nothing is selected for you/i)],
    ["a retired device", "retired-1", DEVICES, shown("unavailable", /out of service/i)],
    ["a device whose profile is blocked", "unverified-1", DEVICES, blocked],
    ["a stale contract version", "room-1", stale, shown("not-verified", /contract version 1/)],
  ])("reports %s rather than falling through", async (_name, deviceId, devices, expected) => {
    await store.write(ALICE, { deviceId, modeKey: null });
    const r = await resolveSelection(ALICE, devices, store, CAT);
    expect(r).toMatchObject(expected);
    expect(JSON.stringify(r)).not.toContain("room-2");
  });
  it("refuses to remember a retired, cross-studio or unverified device", async () => {
    await expectRefused(pick(ALICE, "retired-1", null), "device_retired");
    await expectRefused(pick(ALICE, "b-room-1", null), "cross_studio_device");
    await expectRefused(pick(ALICE, "unverified-1", null), "profile_not_offered");
    expect(store.keys()).toEqual([]);
  });
  it("refuses a mode needing an option this unit does not have", async () => {
    await expectRefused(pick(ALICE, "room-1", "adjunct"), "mode_requires_installed_option");
    const equipped = [DEV({ installedOptions: ["cataphoresis-head"] })];
    expect((await pick(ALICE, "room-1", "adjunct", equipped)).ok).toBe(true);
  });
  it("lists only verified devices, and none against the REAL catalogue", () => {
    const ids = selectableDevices(ALICE, DEVICES, CAT).map((d) => d.device.deviceId);
    expect(ids).toEqual(["room-1", "room-2"]);
    expect(selectableDevices(ALICE, DEVICES, MACHINE_CATALOGUE)).toEqual([]);
  });
});
describe("the chart shows that model's native fields", () => {
  it("renders the machine's own labels and units, with a disputed bound as advisory", () => {
    const groups = nativeFieldGroups(FIXTURE, FIXTURE.modes[0]!);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.label).toBe("Galvanic");
    expect(groups[0]!.fields.map((f) => [f.label, f.unit])).toEqual([
      ["Current", "µA"],
      ["Time", "s"],
    ]);
    const advisory = groups[0]!.fields[0]!.advisory.join(" ");
    expect(advisory).toMatch(/sources disagree/i);
    expect(advisory).toMatch(/Record what the machine shows/i);
  });
  it.each([
    ["device-display", ""],
    ["none", ""],
    ["µA", "µA"],
  ] as const)("writes %s as %j both live and read back off the record", (unit, label) => {
    expect(unitLabel(unit)).toBe(label);
    expect(recordedUnitLabel(unit)).toBe(label);
  });
  it.each([
    ["mC", "mC"],
    ["UE", "UE"],
    ["", ""],
    [null, ""],
    [undefined, ""],
  ])("prints a recorded %j verbatim, or nothing when missing", (unit, label) => {
    expect(recordedUnitLabel(unit)).toBe(label);
  });
  it("keeps MultiPlex's two stages as two visible groups, in order", () => {
    const mp = XCELL.modes.find((m) => m.key === "multiplex")!;
    const groups = nativeFieldGroups(XCELL, mp);
    expect(groups.map((g) => g.label)).toEqual(["MultiPlex", "Slow thermolysis", "Snap"]);
    expect(groups[1]!.fields.map((f) => f.label)).toEqual(["Duration", "Intensity"]);
    expect(groups[2]!.fields.map((f) => f.label)).toEqual([
      "Duration",
      "Intensity",
      "Snaps",
    ]);
  });
});
describe("GEMM's core is current and duration; sixteen rows are not mandatory", () => {
  it("starts with ONE unassociated group, and keeps two when probes differ", () => {
    expect(FIXTURE.channels!.count).toBe(16);
    const groups = defaultSettingGroups();
    expect(groups).toHaveLength(1);
    expect(groups[0]!.channels).toEqual([]);
    expect(settingGroupIssues(FIXTURE, groups)).toEqual([]);
    const two = addSettingGroup(defaultSettingGroups());
    two[0]!.channels = [1, 2];
    two[1]!.channels = [3];
    two[0]!.readings = { current: { kind: "value", value: 120 } };
    two[1]!.readings = { current: { kind: "value", value: 90 } };
    expect(settingGroupIssues(FIXTURE, two)).toEqual([]);
    expect(two).toHaveLength(2);
    expect(two[0]!.readings.current).not.toEqual(two[1]!.readings.current);
  });
  it("rejects a channel out of range, a reused one, or any on a channel-less unit", () => {
    const g = defaultSettingGroups();
    g[0]!.channels = [17];
    expect(settingGroupIssues(FIXTURE, g)[0]!.problem).toMatch(/outside 1\.\.16/);
    g[0]!.channels = [1];
    expect(settingGroupIssues(XCELL, g)[0]!.problem).toMatch(/no independently controlled/i);
    const two = addSettingGroup(defaultSettingGroups());
    two[0]!.channels = [4];
    two[1]!.channels = [4];
    expect(settingGroupIssues(FIXTURE, two)[0]!.problem).toMatch(/already recorded/i);
  });
});
const reading = (fieldKey: string, value: number, unit = FIXTURE, modeKey = "galvanic") =>
  validateReading(
    {
      profileId: unit.profileId,
      version: unit.version,
      modeKey,
      fieldKey,
      source: fieldKey === "shown" ? "device-computed" : "practitioner-entered",
      value: { kind: "value", value },
    },
    { catalogue: [...CAT, unit] },
  );
describe("a disputed manual range never blocks submission", () => {
  it("records a value above a disputed bound, but still blocks malformed input", () => {
    const outcome = reading("current", 900);
    expect(outcome.ok).toBe(true);
    expect(blocksSubmission(outcome)).toBe(false);
    if (outcome.ok) expect(outcome.recorded).toEqual({ kind: "value", value: 900 });
    expect(blocksSubmission(reading("duration", Number.NaN))).toBe(true);
  });
});
const PRIOR: RecordedSetup = {
  profileId: "fixture:multineedle",
  profileVersion: 2,
  modeKey: "galvanic",
  recordedAt: "2026-09-20T15:04:00Z",
  sessionId: "sess-77",
  groups: [
    {
      groupId: "g1",
      channels: [1, 2],
      readings: {
        current: { kind: "value", value: 120 },
        duration: { kind: "value", value: 300 },
      },
    },
    {
      groupId: "g2",
      channels: [3],
      readings: {
        current: { kind: "value", value: 90 },
        duration: { kind: "absent", reason: "not-recorded" },
      },
    },
  ],
};
function view(setup: RecordedSetup) {
  const v = priorSetupView(setup, CAT);
  if ("unavailable" in v) throw new Error("expected a view");
  return v;
}
describe("next-visit retrieval gives the setup back accurately", () => {
  it("shows machine, mode, every group and channel, units, session and time", () => {
    const v = view(PRIOR);
    expect(v.machine).toBe("Fixture Multineedle");
    expect(v.modeLabel).toBe("Galvanic");
    expect(v.recordedAt).toBe("2026-09-20T15:04:00Z");
    expect(v.sessionId).toBe("sess-77");
    expect(v.renderedAgainstHistoricalVersion).toBe(false);
    expect(v.groups.map((g) => g.channels)).toEqual([[1, 2], [3]]);
    expect(v.groups[0]!.rows).toEqual([
      { key: "current", label: "Current", unit: "µA", display: "120" },
      { key: "duration", label: "Time", unit: "s", display: "300" },
    ]);
  });
  it("distinguishes a reasoned absence from a zero", () => {
    expect(view(PRIOR).groups[1]!.rows[1]!.display).toBe("not recorded");
    const zeroed: RecordedSetup = {
      ...PRIOR,
      groups: [
        { groupId: "g1", channels: [], readings: { current: { kind: "value", value: 0 } } },
      ],
    };
    expect(view(zeroed).groups[0]!.rows[0]!.display).toBe("0");
  });
  it("does NOT relabel a setup recorded against an older contract version", () => {
    const v = view({ ...PRIOR, profileVersion: 1 });
    expect(v.renderedAgainstHistoricalVersion).toBe(true);
    expect(v.profileVersion).toBe(1);
    expect(v.groups[0]!.rows[0]).toMatchObject({ label: "current", unit: "", display: "120" });
  });
  it("preserves readings recorded on a profile that left the catalogue", () => {
    const v = priorSetupView({ ...PRIOR, profileId: "gone:forever" }, CAT);
    expect("unavailable" in v).toBe(true);
    if ("unavailable" in v) expect(v.unavailable).toMatch(/preserved as recorded/i);
  });
});
describe("carry-forward is a reviewable proposal that clears on incompatibility", () => {
  const sameTarget = {
    profileId: "fixture:multineedle",
    profileVersion: 2,
    modeKey: "galvanic",
  };
  it.each([
    [
      "profile",
      { profileId: "dectro-apilus:xcell", profileVersion: 1, modeKey: "multiplex" },
      { message: expect.stringMatching(/do not transfer between models/i) },
    ],
    ["mode", { ...sameTarget, modeKey: "adjunct" }, {}],
    ["version", { ...sameTarget, profileVersion: 3 }, {}],
  ])("CLEARS on a %s change rather than converting", (reason, target, extra) => {
    expect(proposeSetup(PRIOR, target, CAT)).toMatchObject({ propose: false, reason, ...extra });
  });
  it("proposes a reviewable copy that neither CLEARING nor editing can reach", () => {
    const before = JSON.stringify(PRIOR);
    proposeSetup(PRIOR, { profileId: "other:thing", profileVersion: 9, modeKey: "x" }, CAT);
    expect(JSON.stringify(PRIOR)).toBe(before);
    const p = proposeSetup(PRIOR, sameTarget, CAT);
    if (!p.propose) throw new Error("expected a proposal");
    expect(p.needsReview).toBe(true);
    expect(p.groups).toHaveLength(2);
    expect(p.groups[0]!.readings.current).toEqual({ kind: "value", value: 120 });
    p.groups[0]!.readings.current = { kind: "value", value: 999 };
    p.groups[0]!.channels.push(16);
    expect(PRIOR.groups[0]!.readings.current).toEqual({ kind: "value", value: 120 });
    expect(PRIOR.groups[0]!.channels).toEqual([1, 2]);
  });
});
describe("the negative-value rule is the SAME rule in both layers", () => {
  function quantities(rel: string, rule: RegExp, quoted: RegExp, what: string) {
    const src = readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
    const m = src.match(rule);
    expect(m, `${what} was not found — this guard would be blind`).toBeTruthy();
    return new Set([...m![1].matchAll(quoted)].map((q) => q[1]));
  }
  it("neither layer refuses a negative value the other accepts", () => {
    const sql = quantities(
      "supabase/migrations/0223_machine_inventory_and_setup_readings.sql",
      /if v_quantity in \(([^)]*)\)\s*\n\s*and v_value < 0 then/,
      /'([^']+)'/g,
      "the SQL negative-value rule",
    );
    const app = quantities(
      "lib/machines/validate-reading.ts",
      /const NON_NEGATIVE = new Set\(\[([\s\S]*?)\]\)/,
      /"([^"]+)"/g,
      "NON_NEGATIVE",
    );
    expect(sql.size, "extracted no SQL quantities").toBeGreaterThan(0);
    expect(app.size, "extracted no application quantities").toBeGreaterThan(0);
    expect(
      [...sql].filter((q) => !app.has(q)).sort(),
      "the DATABASE refuses a negative value for these quantities while the application accepts one, so she learns it as a failed save",
    ).toEqual([]);
    expect(
      [...app].filter((q) => !sql.has(q)).sort(),
      "the APPLICATION refuses a negative value for these quantities while the database accepts one, so a direct RPC caller can store it",
    ).toEqual([]);
  });
  const SIGNED = profile({
    profileId: "fixture:signed",
    version: 1,
    modes: [
      mode({
        key: "m",
        nativeLabel: "M",
        family: "thermolysis",
        fields: [
          field({ key: "intensity", nativeLabel: "Intensity", quantity: "intensity", unit: "%" }),
          field({
            key: "shown",
            nativeLabel: "Energy",
            quantity: "energy-display",
            unit: "device-display",
            decimals: 2,
            expectedSource: "device-computed",
            editable: false,
          }),
        ],
      }),
    ],
  });
  it.each([
    [-1, false],
    [5, true],
  ])("a signed-field value of %i is accepted: %s, in this file's layer", (value, ok) => {
    for (const fieldKey of ["intensity", "shown"]) {
      expect(reading(fieldKey, value, SIGNED, "m").ok, `${fieldKey} = ${value}`).toBe(ok);
    }
  });
});
