import { describe, expect, it } from "vitest";
import { APILUS_3G_NATIVE_FIXTURES } from "@/lib/machines/apilus-3g-fixtures";
import { nativeFieldGroups } from "@/lib/machines/charting";
import { keepReadings, keptReadingsFit, parseKeptReadings, readingsReachedChart, type ReadingsTarget } from "@/lib/machines/kept-readings";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import type { SettingGroupDraft } from "@/lib/machines/setting-groups";

const PROFILE = APILUS_3G_NATIVE_FIXTURES[0];
const MODE = PROFILE.modes.find((m) => m.key === "multiplex")!;
const target = (over: Partial<ReadingsTarget> = {}): ReadingsTarget => ({
  identity: { deviceId: "unit-1", profileId: PROFILE.profileId, profileVersion: PROFILE.version, modeKey: "multiplex" },
  unit: "Room 1", mode: MODE.nativeLabel, captures: ["cap-1|g1|1"], recordedGroupKeys: ["g1"], profile: PROFILE, fieldGroups: nativeFieldGroups(PROFILE, MODE), ...over,
});
const KEY = "slow_thermolysis::slow_thermolysis::warming_time";
const GROUPS: SettingGroupDraft[] = [{ id: "g1", recorded: true, channels: [], values: { [KEY]: "4.20" } }, { id: "g2", recorded: false, channels: [], values: {} }];
const kept = () => keepReadings(target(), GROUPS, 2);
const id = (over: Partial<ReadingsTarget["identity"]>) => target({ identity: { ...target().identity, ...over } });

describe("which machine settings may take kept readings back", () => {
  it.each([
    ["the same unit, mode, version and saved readings", target(), "fits"],
    ["no machine chosen", null, "choose"],
    ["another unit", id({ deviceId: "unit-2" }), "choose"],
    ["another mode", id({ modeKey: "flash" }), "choose"],
    ["another profile on the unit", id({ profileId: "other" }), "changed"],
    ["a newer profile version", id({ profileVersion: PROFILE.version + 1 }), "changed"],
    ["another capture saved since", target({ captures: ["cap-1|g1|1", "cap-2|g1|2"] }), "changed"],
    ["a setting group that is not in the record", target({ recordedGroupKeys: [] }), "changed"],
    ["a field the mode no longer has", target({ fieldGroups: [] }), "changed"],
  ] as const)("%s", (_, to, fit) => {
    expect(keptReadingsFit(kept(), to)).toBe(fit);
  });

  it("refuses a channel the machine does not have", () => {
    expect(keptReadingsFit({ ...kept(), groups: [{ ...GROUPS[0], channels: [1] }] }, target())).toBe("changed");
  });

  it("keeps what was on screen as text to copy", () => {
    expect(kept().shown).toEqual([{ label: "Setting group 1, Warming H.F., H.F. warming time (s)", value: "4.20" }]);
  });
});

describe("reading the stored form back", () => {
  it("round-trips, and refuses anything it cannot trust", () => {
    const raw = () => JSON.parse(JSON.stringify(kept())) as Record<string, unknown>;
    expect(parseKeptReadings(raw())).toEqual(kept());
    for (const broken of [
      null, [], { ...raw(), identity: null }, { ...raw(), identity: { ...target().identity, profileVersion: "2" } }, { ...raw(), captures: [1] },
      { ...raw(), groups: [] }, { ...raw(), groups: [GROUPS[0], GROUPS[0]] }, { ...raw(), groups: [{ ...GROUPS[0], channels: ["1"] }] },
      { ...raw(), groups: [{ ...GROUPS[0], values: { [KEY]: 4.2 } }] }, { ...raw(), shown: [{ label: "x" }] },
    ]) expect(parseKeptReadings(broken), JSON.stringify(broken)).toBeNull();
  });
});

describe("whether the chart already holds them", () => {
  const reading = (over: Partial<RecordedReading> = {}): RecordedReading => ({
    blockId: "b1", captureId: "cap-2", revision: 2, ...target().identity, groupKey: "g1", channels: [], stageKey: "slow_thermolysis", fieldKey: "warming_time",
    value: { kind: "value", value: 4.2 }, nativeUnit: "s", decimals: 1, observationSource: null, recordedAt: "2026-11-06T10:00:00.000Z", ...over,
  });
  it.each([
    ["the same value in a new capture", [reading()], true],
    ["nothing new", [], false],
    ["only a capture that was there before", [reading({ captureId: "cap-1", revision: 1 })], false],
    ["another value", [reading({ value: { kind: "value", value: 5 } })], false],
    ["the same value on another unit", [reading({ deviceId: "unit-2" })], false],
    ["the same value on another channel", [reading({ channels: [2] })], false],
    ["one more capture beside it", [reading(), reading({ captureId: "cap-3", groupKey: "g2" })], false],
  ])("%s", (_, recorded, reached) => {
    expect(readingsReachedChart(kept(), recorded)).toBe(reached);
  });
});
