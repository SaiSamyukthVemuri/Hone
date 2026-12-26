import { describe, expect, it } from "vitest";
import { EMPTY_BLOCK_DRAFT, type BlockDraft } from "@/lib/sessions/block-draft";
import { applyReusedSettings, blockSettingsEntered, REUSE_RULE, reuseSources, sourcesForSavedBlock } from "@/lib/sessions/reuse-settings";
import { recordedSettings } from "@/lib/sessions/recorded-settings";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import { saved } from "../../components/charting-v11-batch-e.fixture";

const COPIED = [
  "mode", "apilusModality", "energyLevel", "machineFrequency", "probeKey",
  "thermolysisIntensityPercent", "thermolysisDurationSeconds",
  "galvanicMa", "galvanicDurationSeconds", "unitsOfLye", "pulseCount", "pulseDelay",
] as const satisfies readonly (keyof BlockDraft)[];
const KEPT = [
  "primaryArea", "side", "customAreaDetail", "areas",
  "observationChips", "reactionType", "reactionNotes", "cautionForNextSession", "cautionNote",
  "toleranceRating", "numbingStatus", "numbingNotes", "comments", "hairsTreated", "minutes",
] as const satisfies readonly (keyof BlockDraft)[];
const CLEARED = ["probeLotNumber", "probeInventoryItemId", "probeLotConfirmed"] as const satisfies readonly (keyof BlockDraft)[];

const typed: BlockDraft = {
  mode: "galv", apilusModality: "typed", energyLevel: "1", machineFrequency: "typed", probeKey: "typed-probe",
  probeLotNumber: "LOT-TYPED", probeInventoryItemId: "item-typed", probeLotConfirmed: true,
  minutes: "9", hairsTreated: "90", primaryArea: "Chin", side: "left", customAreaDetail: "under the jaw",
  areas: [{ area: "Chin", laterality: "left" }],
  thermolysisIntensityPercent: "1", thermolysisDurationSeconds: "1", galvanicMa: "1", galvanicDurationSeconds: "1", unitsOfLye: "1",
  pulseCount: "1", pulseDelay: "0.1", comments: "typed note", observationChips: ["Coarse hair"], toleranceRating: "3",
  reactionType: "typed", reactionNotes: "typed", cautionForNextSession: true, cautionNote: "typed", numbingStatus: "used", numbingNotes: "typed",
};
const recorded = {
  mode: "blend", apilusModality: "PicoFlash", energyLevel: "42", machineFrequency: "27 MHz", probeKey: "probe-f3",
  thermolysisIntensityPercent: "57", thermolysisDurationSeconds: "0.08", galvanicMa: "0.6", galvanicDurationSeconds: "10", unitsOfLye: "4",
  pulseCount: "2", pulseDelay: "0.25",
};

describe("what reusing settings takes and what it leaves", () => {
  it("decides about every field of a block, and only once", () => {
    expect([...COPIED, ...KEPT, ...CLEARED].sort()).toEqual(Object.keys(EMPTY_BLOCK_DRAFT).sort());
    expect(Object.keys(REUSE_RULE).sort()).toEqual(Object.keys(EMPTY_BLOCK_DRAFT).sort());
  });

  const after = applyReusedSettings(typed, recorded);
  it.each(COPIED)("copies %s", (field) => {
    expect(recorded[field]).not.toBe(typed[field]);
    expect(after[field]).toBe(recorded[field]);
  });
  it.each(KEPT)("keeps %s as it was typed", (field) => {
    expect(typed[field]).not.toEqual(EMPTY_BLOCK_DRAFT[field]);
    expect(after[field]).toEqual(typed[field]);
  });
  it.each(CLEARED)("clears %s, so the lot in use is chosen by hand", (field) => {
    expect(typed[field]).not.toEqual(EMPTY_BLOCK_DRAFT[field]);
    expect(after[field]).toEqual(EMPTY_BLOCK_DRAFT[field]);
  });

  it("does not change the draft it was given", () => {
    const before = structuredClone(typed);
    applyReusedSettings(typed, recorded);
    expect(typed).toEqual(before);
  });

  it("a recorded setting that is empty empties the draft's one: nothing from two treatments is mixed", () => {
    expect(applyReusedSettings(typed, { ...recorded, galvanicMa: "", energyLevel: "" })).toMatchObject({ galvanicMa: "", energyLevel: "" });
  });
});

describe("when a copy would replace something that was entered", () => {
  it.each(COPIED.filter((f) => f !== "pulseCount" && f !== "pulseDelay"))("asks when %s is filled in", (field) => {
    expect(blockSettingsEntered({ ...EMPTY_BLOCK_DRAFT, [field]: typed[field] })).toBe(true);
  });
  it("asks when a lot is filled in", () => {
    expect(blockSettingsEntered({ ...EMPTY_BLOCK_DRAFT, probeLotNumber: "LOT" })).toBe(true);
  });
  it("does not ask on an empty block, or when only kept fields and the studio's own frequency are filled in", () => {
    expect(blockSettingsEntered(EMPTY_BLOCK_DRAFT)).toBe(false);
    expect(blockSettingsEntered({ ...EMPTY_BLOCK_DRAFT, areas: typed.areas, comments: "note", minutes: "9", hairsTreated: "90" })).toBe(false);
    expect(blockSettingsEntered({ ...EMPTY_BLOCK_DRAFT, machineFrequency: "27 MHz" }, "27 MHz")).toBe(false);
  });
});

const entry = (id: string, over: Record<string, unknown> = {}) => ({
  id, created_at: `2026-12-13T10:0${id.at(-1)}:00Z`, deleted_at: null, mode: "thermo", intensity: null, duration_seconds: null,
  thermolysis_intensity_percent: 57, thermolysis_duration_seconds: 0.08, galvanic_ma: null, galvanic_duration_seconds: null,
  units_of_lye: null, pulse_count: 1, pulse_delay_seconds: null, hairs_treated: 165, ...over,
});
const lip = { ...saved, id: "blk-lip", primary_area: "Upper lip", side: null, structured_areas: [{ area: "Upper lip", laterality: "midline" as const }], mode: "thermo", apilus_modality: "PicoFlash", energy_level: 42, machine_profile_id: LEGACY_MACHINE_PROFILE_ID, probe_key: "probe-f3", probe_lot_number: "LOT-1", probe_inventory_item_id: "item-1" };
const chin = { ...saved, id: "blk-chin-mpx", primary_area: "Chin", side: null, structured_areas: [{ area: "Chin", laterality: "midline" as const }], mode: null, apilus_modality: null, energy_level: null, studio_machine_id: "unit-1", machine_profile_id: XCELL_PUR_PROFILE_ID, machine_mode_key: "multiplex" };
const reading = (stageKey: string | null, fieldKey: string, value: number, unit: string, decimals: number): RecordedReading => ({
  blockId: chin.id, captureId: "cap-1", revision: 1, deviceId: "unit-1", profileId: XCELL_PUR_PROFILE_ID, profileVersion: 1, modeKey: "multiplex",
  groupKey: "g1", channels: [], stageKey, fieldKey, nativeUnit: unit, decimals, value: { kind: "value", value }, observationSource: "practitioner-entered", recordedAt: "2026-12-13T10:00:00Z",
} as RecordedReading);
const multiplex = [
  reading("slow_thermolysis", "slow_thermolysis_duration", 1.85, "s", 2), reading("slow_thermolysis", "slow_thermolysis_intensity", 35, "%", 0),
  reading("snap", "snap_duration", 0.033, "s", 3), reading("snap", "snap_intensity", 62, "%", 0), reading("snap", "snap_count", 3, "count", 0),
  reading(null, "displayed_el", 12, "device-display", 0),
];

describe("the choice of recorded settings", () => {
  const list = reuseSources(
    [{ block: lip, entries: [entry("p1"), entry("p2", { thermolysis_duration_seconds: 0.1 }), entry("p3", { deleted_at: "2026-12-13T11:00:00Z" })] }, { block: chin, entries: [entry("p4", { mode: null, thermolysis_intensity_percent: null, thermolysis_duration_seconds: null, pulse_count: null })] }],
    { [chin.id]: { readings: multiplex, unavailable: false } },
    { "unit-1": "xCell Pur room 1" },
  );

  it("lists every recorded block and every pass that was not removed, with area, modality and energy level", () => {
    expect(list.map((s) => [s.area, s.pass, s.modality, s.energyLevel])).toEqual([
      ["Midline Upper lip", 1, "PicoFlash", "EL 42"],
      ["Midline Upper lip", 2, "PicoFlash", "EL 42"],
      ["Midline Chin", null, "MultiPlex", "EL 12"],
    ]);
  });

  it("each pass carries its own readings, and no lot", () => {
    expect(list[0].settings.thermolysisDurationSeconds).toBe("0.08");
    expect(list[1].settings.thermolysisDurationSeconds).toBe("0.1");
    for (const s of list) for (const lot of CLEARED) expect(s.settings).not.toHaveProperty(lot);
  });

  it("limits Copy to the block identity without rewriting the recorded history", () => {
    const other = { ...reading("snap", "snap_count", 5, "count", 0), deviceId: "unit-2", captureId: "cap-2", recordedAt: "2026-12-13T10:01:00Z" };
    const readings = [...multiplex, other];
    const original = structuredClone(readings);
    const [copy] = reuseSources([{ block: chin, entries: [] }], { [chin.id]: { readings, unavailable: false } }, {});
    expect(copy.machine.readings).toEqual(multiplex);
    expect(copy.readings.join(" ")).toContain("3 pulses");
    expect(readings).toEqual(original);
    expect(recordedSettings(chin, null, { readings, unitName: null }).readings.join(" ")).toContain("5 pulses");
  });

  it("does not revive a superseded capture when the latest group contains only a retired field", () => {
    const retired = { ...reading(null, "displayed_ul", 17, "device-display", 0), revision: 2, captureId: "latest", recordedAt: "2026-12-13T10:01:00Z" };
    const readings = [...multiplex, retired];
    const [source] = reuseSources([{ block: chin, entries: [] }], { [chin.id]: { readings, unavailable: false } }, {});
    expect(source.readings).toEqual([]);
    expect(source.energyLevel).toBeNull();
    expect(source.machine.requiresEntry).toBe(true);
    expect(recordedSettings(chin, null, { readings, unitName: null }).readings).toEqual(["UL 17"]);
  });

  it("warns when the current capture has only absences after exclusions, without reviving older values", () => {
    const latest = { revision: 2, captureId: "latest", recordedAt: "2026-12-13T10:01:00Z" };
    const absent = multiplex.map((r) => ({ ...r, ...latest, value: { kind: "absent", reason: "not-legible" } as const }));
    const retired = { ...reading(null, "displayed_ul", 17, "device-display", 0), ...latest };
    const other = { ...reading("snap", "snap_count", 5, "count", 0), deviceId: "unit-2" };
    const source = (readings: RecordedReading[]) => reuseSources([{ block: chin, entries: [] }], {
      [chin.id]: { readings, unavailable: false },
    }, {})[0];
    for (const excluded of [retired, other]) {
      const current = source([...multiplex, ...absent, excluded]);
      expect(current.readings).toEqual([]);
      expect(current.machine.requiresEntry).toBe(true);
    }
    const partial = absent.map((r) => r.fieldKey === "snap_count" ? { ...reading("snap", "snap_count", 4, "count", 0), ...latest } : r);
    expect(source([...partial, retired]).machine.requiresEntry).toBeUndefined();
    expect(source([]).machine.requiresEntry).toBeUndefined();
  });

  it("uses the highest runtime version in either order and never borrows a mode from an older version", () => {
    const profileId = "synthetic:versioned";
    const block = { ...chin, machine_profile_id: profileId };
    const readings = multiplex.map((r) => ({ ...r, profileId, profileVersion: 2 }));
    const read = { [chin.id]: { readings, unavailable: false } };
    const earlier = { profileId, version: 1, modes: [{ key: "multiplex" }] };
    const current = { ...earlier, version: 2 };
    for (const profiles of [[earlier, current], [current, earlier]]) {
      const [source] = reuseSources([{ block, entries: [] }], read, {}, profiles);
      expect(source.unavailable).toBe(false);
      expect(source.machine.readings).toEqual(readings);
    }
    const [removed] = reuseSources([{ block, entries: [] }], read, {}, [earlier, { ...current, modes: [] }]);
    expect(removed).toMatchObject({ unavailable: true, machineMismatch: true, machine: { readings: [] } });
  });

  it("does not let older compact metadata override a newer built-in machine", () => {
    const profileId = "dectro-apilus:senior-3g";
    const block = { ...chin, machine_profile_id: profileId, machine_mode_key: "flash" };
    const readings = [{ ...reading(null, "hf_intensity", 12, "%", 0), profileId, profileVersion: 3, modeKey: "flash" }];
    const [source] = reuseSources([{ block, entries: [] }], { [chin.id]: { readings, unavailable: false } }, {},
      [{ profileId, version: 2, modes: [{ key: "flash" }] }]);
    expect(source.machine.readings).toEqual(readings);
  });

  it.each([{ machine_profile_id: null }, { machine_mode_key: null }, { machine_mode_key: "unknown" }])(
    "does not infer a missing or unknown source identity from the readings (%j)", (missing) => {
      const [copy] = reuseSources([{ block: { ...chin, ...missing }, entries: [] }], { [chin.id]: { readings: multiplex, unavailable: false } }, {});
      expect(copy).toMatchObject({ unavailable: true, readings: [], machine: { readings: [] } });
    },
  );

  it("a MultiPlex block carries its machine and readings, and no value in the other fields", () => {
    expect(list[2].machine).toMatchObject({ identity: { deviceId: "unit-1", modeKey: "multiplex" }, unitName: "xCell Pur room 1" });
    expect(list[2].machine.readings).toHaveLength(6);
    expect(list[2].settings).toMatchObject({ mode: "", apilusModality: "", energyLevel: "", thermolysisDurationSeconds: "" });
  });

  it("leaves out a block without settings, and marks one whose settings could not be read", () => {
    const bare = { ...lip, id: "bare", mode: null, apilus_modality: null, energy_level: null, probe_key: null, machine_profile_id: null };
    expect(reuseSources([{ block: bare, entries: [] }], {}, {})).toEqual([]);
    expect(reuseSources([{ block: chin, entries: [] }], { [chin.id]: { readings: [], unavailable: true } }, {})[0].unavailable).toBe(true);
    expect(reuseSources([{ block: chin, entries: [] }], {}, {})[0].unavailable).toBe(true);
  });

  it("a pass in another mode carries that mode and its own readings", () => {
    const [s] = reuseSources([{ block: lip, entries: [entry("p1", { mode: "galv", galvanic_ma: 0.6, galvanic_duration_seconds: 10, units_of_lye: 4 })] }], {}, {});
    expect(s.settings).toMatchObject({ mode: "galv", galvanicMa: "0.6", galvanicDurationSeconds: "10", unitsOfLye: "4", thermolysisDurationSeconds: "", energyLevel: "" });
    expect(s.energyLevel).toBeNull();
  });

  it("while a saved block is edited, only other blocks without a separate machine record can be used", () => {
    expect(sourcesForSavedBlock(list, { id: "other", native: false }).map((s) => s.blockId)).toEqual(["blk-lip", "blk-lip"]);
    expect(sourcesForSavedBlock(list, { id: "blk-lip", native: false })).toEqual([]);
    expect(sourcesForSavedBlock(list, { id: "other", native: true })).toEqual([]);
  });
});
