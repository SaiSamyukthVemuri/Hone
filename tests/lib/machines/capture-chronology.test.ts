import { describe, expect, it } from "vitest";
import { changesWithin, chronology } from "@/lib/machines/capture-chronology";
import type { RecordedReading } from "@/lib/machines/machine-queries";
const base = {
  blockId: "block-1",
  deviceId: "dev-1",
  profileId: "fixture:panel",
  profileVersion: 2,
  modeKey: "galvanic",
  stageKey: null,
  nativeUnit: "µA",
  decimals: 0,
} satisfies Partial<RecordedReading>;
function reading(o: {
  captureId?: string | null;
  groupKey?: string;
  revision?: number;
  recordedAt: string;
  fieldKey?: string;
  value?: number;
  absent?: "not-recorded" | "not-applicable" | "not-legible";
  channels?: number[];
  modeKey?: string;
  profileVersion?: number;
  decimals?: number;
  deviceId?: string;
}): RecordedReading {
  return {
    ...base,
    captureId: o.captureId === undefined ? "cap-1" : o.captureId,
    groupKey: o.groupKey ?? "g1",
    revision: o.revision ?? 1,
    recordedAt: o.recordedAt,
    fieldKey: o.fieldKey ?? "current",
    channels: o.channels ?? [],
    modeKey: o.modeKey ?? base.modeKey,
    deviceId: o.deviceId ?? base.deviceId,
    profileVersion: o.profileVersion ?? base.profileVersion,
    decimals: o.decimals ?? base.decimals,
    value:
      o.absent !== undefined
        ? { kind: "absent", reason: o.absent }
        : { kind: "value", value: o.value ?? 120 },
  } as RecordedReading;
}
const T = (m: string) => `2026-10-15T10:${m}:00Z`;
const order = (rows: RecordedReading[]) => chronology(rows).map((e) => e.captureId);
const show = (v: RecordedReading["value"]) => (v.kind === "absent" ? v.reason : String(v.value));
const steps = (rows: RecordedReading[]) => changesWithin(chronology(rows)).map((c) => `${show(c.from.value)}->${show(c.to.value)}`);
describe("grouping readings into the captures they belong to", () => {
  it("returns nothing for nothing", () => {
    expect(chronology([])).toEqual([]);
  });
  it("puts every reading of one capture in ONE entry", () => {
    const out = chronology([
      reading({ recordedAt: "2026-10-14T10:00:00Z", fieldKey: "duration", value: 300 }),
      reading({ recordedAt: "2026-10-14T10:00:00Z", fieldKey: "current", value: 120 }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.captureId).toBe("cap-1");
    expect(out[0]!.readings.map((r) => r.fieldKey)).toEqual(["current", "duration"]);
  });
  it("keeps two groups of ONE save as two entries", () => {
    const at = "2026-10-14T10:00:00Z";
    const out = chronology([
      reading({ captureId: "cap-a", groupKey: "g1", channels: [1], recordedAt: at, value: 120 }),
      reading({ captureId: "cap-b", groupKey: "g2", channels: [2], recordedAt: at, value: 80 }),
    ]);
    expect(out).toHaveLength(2);
    expect(out.map((e) => e.channels)).toEqual([[1], [2]]);
  });
  it("does NOT merge separate LEGACY captures that have no capture id", () => {
    const out = chronology([
      reading({ captureId: null, revision: 1, recordedAt: "2026-10-14T09:00:00Z", value: 100 }),
      reading({ captureId: null, revision: 2, recordedAt: "2026-10-14T09:30:00Z", value: 110 }),
    ]);
    expect(out).toHaveLength(2);
    expect(out.map((e) => e.captureId)).toEqual([null, null]);
    expect(out.map((e) => e.revision)).toEqual([1, 2]);
  });
});
describe("THE CHRONOLOGY IS A MERGE, oldest first, by revision within a series, whatever the input order", () => {
  it.each([
    ["captures are ordered OLDEST FIRST", [
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("30"), value: 150 }),
      reading({ captureId: "cap-1", revision: 1, recordedAt: T("00"), value: 120 }),
    ], ["cap-1", "cap-2"]],
    ["a TIE breaks by group, so the order is stable", [
      reading({ captureId: "cap-b", groupKey: "g2", recordedAt: T("00"), value: 80 }),
      reading({ captureId: "cap-a", groupKey: "g1", recordedAt: T("00"), value: 120 }),
    ], ["cap-a", "cap-b"]],
    ["a series lists in REVISION order even when the timestamps invert", [
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("00"), value: 130 }),
      reading({ captureId: "cap-1", revision: 1, recordedAt: T("05"), value: 120 }),
    ], ["cap-1", "cap-2"]],
    ["CONTROL: ordinary ascending timestamps are unchanged", [
      reading({ captureId: "cap-1", revision: 1, recordedAt: T("00"), value: 120 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("05"), value: 130 }),
    ], ["cap-1", "cap-2"]],
    ["two series that do NOT overlap stay in their own order", [
      reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: "2026-10-15T11:00:00Z", value: 80 }),
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: T("00"), value: 120 }),
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: T("30"), value: 130 }),
    ], ["a1", "a2", "b1"]],
    ["CODEX'S EXAMPLE: interleaved captures render interleaved", [
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: T("00"), value: 120 }),
      reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: T("10"), value: 80 }),
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: T("20"), value: 130 }),
    ], ["a1", "b1", "a2"]],
    ["BOTH PROPERTIES AT ONCE: an inverted series, interleaved with another", [
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: T("20"), value: 120 }),
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: T("00"), value: 130 }),
      reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: T("10"), value: 80 }),
    ], ["b1", "a1", "a2"]],
    ["a series is never backwards even when another capture falls between the inverted pair", [
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: T("30"), value: 120 }),
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: T("00"), value: 130 }),
      reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: T("15"), value: 80 }),
    ], ["b1", "a1", "a2"]],
    ["three series interleave, none of them grouped", [
      reading({ captureId: "c1", groupKey: "g3", revision: 1, recordedAt: T("05"), value: 60 }),
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: T("00"), value: 120 }),
      reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: T("10"), value: 80 }),
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: T("15"), value: 130 }),
      reading({ captureId: "c2", groupKey: "g3", revision: 2, recordedAt: T("20"), value: 65 }),
    ], ["a1", "c1", "b1", "a2", "c2"]],
    ["a DIFFERENT UNIT's identical group key is still its own series", [
      reading({ captureId: "r1a", deviceId: "dev-1", groupKey: "g1", revision: 1, recordedAt: T("20"), value: 120 }),
      reading({ captureId: "r1b", deviceId: "dev-1", groupKey: "g1", revision: 2, recordedAt: T("30"), value: 130 }),
      reading({ captureId: "r2a", deviceId: "dev-2", groupKey: "g1", revision: 1, recordedAt: T("00"), value: 90 }),
    ], ["r2a", "r1a", "r1b"]],
  ])("%s", (_name, rows, expected) => {
    expect(order(rows)).toEqual(expected);
    expect(order([...rows].reverse()), "the answer depends on the input order").toEqual(expected);
  });
});
describe("what counts as a CHANGE of setting", () => {
  it("reports a field recorded again at a different value", () => {
    const rows = [
      reading({ captureId: "cap-1", revision: 1, recordedAt: T("00"), value: 120 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("30"), value: 150 }),
    ];
    expect(steps(rows)).toEqual(["120->150"]);
    expect(changesWithin(chronology(rows))[0]!.fieldKey).toBe("current");
  });
  it.each([
    ["the SAME value", [
      reading({ captureId: "cap-1", revision: 1, recordedAt: T("00"), value: 120 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("30"), value: 120 }),
    ]],
    ["the same value displayed differently (decimals)", [
      reading({ captureId: "cap-1", recordedAt: T("00"), value: 120 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("30"), value: 120, decimals: 2 }),
    ]],
    ["the same field across DIFFERENT GROUPS", [
      reading({ captureId: "cap-1", groupKey: "g1", recordedAt: T("00"), value: 120 }),
      reading({ captureId: "cap-2", groupKey: "g2", recordedAt: T("30"), value: 80 }),
    ]],
    ["a pair across MODES", [
      reading({ captureId: "cap-1", recordedAt: T("00"), value: 120 }),
      reading({ captureId: "cap-2", recordedAt: T("30"), value: 8, modeKey: "blend" }),
    ]],
    ["a pair across PROFILE VERSIONS", [
      reading({ captureId: "cap-1", recordedAt: T("00"), value: 120 }),
      reading({ captureId: "cap-2", recordedAt: T("30"), value: 150, profileVersion: 3 }),
    ]],
    ["Room 1's value against Room 2's", [
      reading({ captureId: "cap-1", recordedAt: T("00"), value: 120, deviceId: "dev-1" }),
      reading({ captureId: "cap-2", recordedAt: T("30"), value: 150, deviceId: "dev-2" }),
    ]],
    ["two identical absences", [
      reading({ captureId: "cap-1", recordedAt: T("00"), absent: "not-recorded" }),
      reading({ captureId: "cap-2", recordedAt: T("30"), absent: "not-recorded" }),
    ]],
    ["a field recorded only once", [reading({ recordedAt: T("00") })]],
  ])("refuses to call %s a change", (_name, rows) => {
    expect(changesWithin(chronology(rows))).toEqual([]);
  });
  it("keeps each reading's own display decimals", () => {
    const out = chronology([
      reading({ captureId: "cap-1", recordedAt: T("00"), value: 120 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("30"), value: 120, decimals: 2 }),
    ]);
    expect(out.map((e) => e.readings[0]!.decimals)).toEqual([0, 2]);
  });
  it.each([
    ["a value becoming an ABSENCE, with the reason", [
      reading({ captureId: "cap-1", recordedAt: T("00"), value: 120 }),
      reading({ captureId: "cap-2", recordedAt: T("30"), absent: "not-legible" }),
    ], ["120->not-legible"]],
    ["two DIFFERENT absence reasons", [
      reading({ captureId: "cap-1", recordedAt: T("00"), absent: "not-recorded" }),
      reading({ captureId: "cap-2", recordedAt: T("30"), absent: "not-legible" }),
    ], ["not-recorded->not-legible"]],
    ["a THREE-capture series as two steps, not one", [
      reading({ captureId: "cap-1", revision: 1, recordedAt: T("00"), value: 100 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("20"), value: 120 }),
      reading({ captureId: "cap-3", revision: 3, recordedAt: T("40"), value: 150 }),
    ], ["100->120", "120->150"]],
    ["an unchanged middle capture skipped rather than reported", [
      reading({ captureId: "cap-1", revision: 1, recordedAt: T("00"), value: 100 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("20"), value: 100 }),
      reading({ captureId: "cap-3", revision: 3, recordedAt: T("40"), value: 150 }),
    ], ["100->150"]],
    ["each FIELD tracked separately within one group", [
      reading({ captureId: "cap-1", recordedAt: T("00"), fieldKey: "current", value: 120 }),
      reading({ captureId: "cap-1", recordedAt: T("00"), fieldKey: "duration", value: 300 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("30"), fieldKey: "current", value: 150 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("30"), fieldKey: "duration", value: 300 }),
    ], ["120->150"]],
    ["a pair by REVISION, so 120 -> 130 reads that way even inverted", [
      reading({ captureId: "cap-1", revision: 1, recordedAt: T("05"), value: 120 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("00"), value: 130 }),
    ], ["120->130"]],
    ["CONTROL: an ordinary ascending pair", [
      reading({ captureId: "cap-1", revision: 1, recordedAt: T("00"), value: 120 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: T("05"), value: 130 }),
    ], ["120->130"]],
    ["CONTROL: the SAME unit still pairs, so the unit guard is not blanket", [
      reading({ captureId: "cap-1", recordedAt: T("00"), value: 120, deviceId: "dev-1" }),
      reading({ captureId: "cap-2", recordedAt: T("30"), value: 150, deviceId: "dev-1" }),
    ], ["120->150"]],
    ["each unit keeping its OWN series across a switch and back", [
      reading({ captureId: "cap-1", recordedAt: T("00"), value: 120, deviceId: "dev-1" }),
      reading({ captureId: "cap-2", recordedAt: T("15"), value: 90, deviceId: "dev-2" }),
      reading({ captureId: "cap-3", recordedAt: T("30"), value: 150, deviceId: "dev-1" }),
    ], ["120->150"]],
    ["two changes in ONE series, in order when the times invert", [
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: T("00"), value: 120 }),
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: T("30"), value: 130 }),
      reading({ captureId: "a3", groupKey: "g1", revision: 3, recordedAt: T("10"), value: 140 }),
    ], ["120->130", "130->140"]],
  ])("reports %s", (_name, rows, expected) => {
    expect(steps(rows)).toEqual(expected);
  });
  it("orders changes OLDEST FIRST, matching the chronology", () => {
    const changes = changesWithin(
      chronology([
        reading({ captureId: "cap-1", groupKey: "g1", recordedAt: T("00"), value: 100 }),
        reading({ captureId: "cap-2", groupKey: "g1", revision: 2, recordedAt: T("40"), value: 150 }),
        reading({ captureId: "cap-3", groupKey: "g2", recordedAt: T("10"), value: 80 }),
        reading({ captureId: "cap-4", groupKey: "g2", revision: 2, recordedAt: T("20"), value: 90 }),
      ]),
    );
    expect(changes.map((c) => c.to.recordedAt)).toEqual([T("20"), T("40")]);
  });
  it("ADJACENCY follows what was handed in, not revision arithmetic", () => {
    const changes = changesWithin(
      chronology([
        reading({ captureId: "cap-1", revision: 1, recordedAt: T("00"), value: 120 }),
        reading({ captureId: "cap-3", revision: 3, recordedAt: T("10"), value: 140 }),
      ]),
    );
    expect(changes).toHaveLength(1);
    expect([changes[0]!.from.revision, changes[0]!.to.revision]).toEqual([1, 3]);
  });
  it("interleaved changes render interleaved", () => {
    const out = changesWithin(
      chronology([
        reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: T("00"), value: 120 }),
        reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: T("05"), value: 80 }),
        reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: T("10"), value: 130 }),
        reading({ captureId: "b2", groupKey: "g2", revision: 2, recordedAt: T("15"), value: 85 }),
      ]),
    );
    expect(out.map((c) => `${c.groupKey}:${c.to.revision}`)).toEqual([
      "g1:2",
      "g2:2",
    ]);
  });
});
