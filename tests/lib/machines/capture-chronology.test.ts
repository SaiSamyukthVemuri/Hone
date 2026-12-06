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

  it("orders captures OLDEST FIRST", () => {
    const out = chronology([
      reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-14T10:30:00Z", value: 150 }),
      reading({ captureId: "cap-1", revision: 1, recordedAt: "2026-10-14T10:00:00Z", value: 120 }),
    ]);
    expect(out.map((e) => e.captureId)).toEqual(["cap-1", "cap-2"]);
  });

  it("breaks a TIE by group then revision, so the order is stable", () => {
    const at = "2026-10-14T10:00:00Z";
    const out = chronology([
      reading({ captureId: "cap-b", groupKey: "g2", recordedAt: at }),
      reading({ captureId: "cap-a", groupKey: "g1", recordedAt: at }),
    ]);
    expect(out.map((e) => e.groupKey)).toEqual(["g1", "g2"]);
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

describe("what counts as a CHANGE of setting", () => {
  const twoCaptures = (a: number, b: number) =>
    chronology([
      reading({ captureId: "cap-1", revision: 1, recordedAt: "2026-10-14T10:00:00Z", value: a }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-14T10:30:00Z", value: b }),
    ]);

  it("reports a field recorded again at a different value", () => {
    const changes = changesWithin(twoCaptures(120, 150));
    expect(changes).toHaveLength(1);
    expect(changes[0]!.fieldKey).toBe("current");
    expect(changes[0]!.from.value).toEqual({ kind: "value", value: 120 });
    expect(changes[0]!.to.value).toEqual({ kind: "value", value: 150 });
  });

  it("refuses to call the SAME value a change", () => {
    expect(changesWithin(twoCaptures(120, 120))).toEqual([]);
  });

  it("compares the VALUE alone, not how it is displayed", () => {
    const out = chronology([
      reading({ captureId: "cap-1", recordedAt: "2026-10-14T10:00:00Z", value: 120 }),
      reading({
        captureId: "cap-2",
        revision: 2,
        recordedAt: "2026-10-14T10:30:00Z",
        value: 120,
        decimals: 2,
      }),
    ]);
    expect(out[0]!.readings[0]!.decimals).not.toBe(out[1]!.readings[0]!.decimals);
    expect(changesWithin(out)).toEqual([]);
  });

  it("never pairs the same field across DIFFERENT GROUPS", () => {
    const out = chronology([
      reading({ captureId: "cap-1", groupKey: "g1", recordedAt: "2026-10-14T10:00:00Z", value: 120 }),
      reading({ captureId: "cap-2", groupKey: "g2", recordedAt: "2026-10-14T10:30:00Z", value: 80 }),
    ]);
    expect(changesWithin(out)).toEqual([]);
  });

  it("never pairs across MODES", () => {
    const out = chronology([
      reading({ captureId: "cap-1", recordedAt: "2026-10-14T10:00:00Z", value: 120 }),
      reading({
        captureId: "cap-2",
        recordedAt: "2026-10-14T10:30:00Z",
        value: 8,
        modeKey: "blend",
      }),
    ]);
    expect(changesWithin(out)).toEqual([]);
  });

  it("never pairs across PROFILE VERSIONS", () => {
    const out = chronology([
      reading({ captureId: "cap-1", recordedAt: "2026-10-14T10:00:00Z", value: 120 }),
      reading({
        captureId: "cap-2",
        recordedAt: "2026-10-14T10:30:00Z",
        value: 150,
        profileVersion: 3,
      }),
    ]);
    expect(changesWithin(out)).toEqual([]);
  });

  it("reports nothing when a field was recorded only once", () => {
    expect(
      changesWithin(chronology([reading({ recordedAt: "2026-10-14T10:00:00Z" })])),
    ).toEqual([]);
  });

  it("reports a value becoming an ABSENCE, and the reason", () => {
    const out = chronology([
      reading({ captureId: "cap-1", recordedAt: "2026-10-14T10:00:00Z", value: 120 }),
      reading({
        captureId: "cap-2",
        recordedAt: "2026-10-14T10:30:00Z",
        absent: "not-legible",
      }),
    ]);
    const changes = changesWithin(out);
    expect(changes).toHaveLength(1);
    expect(changes[0]!.to.value).toEqual({ kind: "absent", reason: "not-legible" });
  });

  it("does NOT call two identical absences a change", () => {
    const out = chronology([
      reading({ captureId: "cap-1", recordedAt: "2026-10-14T10:00:00Z", absent: "not-recorded" }),
      reading({ captureId: "cap-2", recordedAt: "2026-10-14T10:30:00Z", absent: "not-recorded" }),
    ]);
    expect(changesWithin(out)).toEqual([]);
  });

  it("DOES call two DIFFERENT absence reasons a change", () => {
    const out = chronology([
      reading({ captureId: "cap-1", recordedAt: "2026-10-14T10:00:00Z", absent: "not-recorded" }),
      reading({ captureId: "cap-2", recordedAt: "2026-10-14T10:30:00Z", absent: "not-legible" }),
    ]);
    expect(changesWithin(out)).toHaveLength(1);
  });

  it("walks a THREE-capture series as two steps, not one", () => {
    const out = chronology([
      reading({ captureId: "cap-1", revision: 1, recordedAt: "2026-10-14T10:00:00Z", value: 100 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-14T10:20:00Z", value: 120 }),
      reading({ captureId: "cap-3", revision: 3, recordedAt: "2026-10-14T10:40:00Z", value: 150 }),
    ]);
    const changes = changesWithin(out);
    expect(changes).toHaveLength(2);
    expect(changes.map((c) => [c.from.value, c.to.value])).toEqual([
      [{ kind: "value", value: 100 }, { kind: "value", value: 120 }],
      [{ kind: "value", value: 120 }, { kind: "value", value: 150 }],
    ]);
  });

  it("skips an unchanged middle capture rather than reporting a non-change", () => {
    const out = chronology([
      reading({ captureId: "cap-1", revision: 1, recordedAt: "2026-10-14T10:00:00Z", value: 100 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-14T10:20:00Z", value: 100 }),
      reading({ captureId: "cap-3", revision: 3, recordedAt: "2026-10-14T10:40:00Z", value: 150 }),
    ]);
    const changes = changesWithin(out);
    expect(changes).toHaveLength(1);
    expect(changes[0]!.from.value).toEqual({ kind: "value", value: 100 });
    expect(changes[0]!.to.value).toEqual({ kind: "value", value: 150 });
  });

  it("tracks each FIELD separately within one group", () => {
    const out = chronology([
      reading({ captureId: "cap-1", recordedAt: "2026-10-14T10:00:00Z", fieldKey: "current", value: 120 }),
      reading({ captureId: "cap-1", recordedAt: "2026-10-14T10:00:00Z", fieldKey: "duration", value: 300 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-14T10:30:00Z", fieldKey: "current", value: 150 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-14T10:30:00Z", fieldKey: "duration", value: 300 }),
    ]);
    const changes = changesWithin(out);
    expect(changes.map((c) => c.fieldKey)).toEqual(["current"]);
  });

  it("orders changes OLDEST FIRST, matching the chronology", () => {
    const out = chronology([
      reading({ captureId: "cap-1", groupKey: "g1", recordedAt: "2026-10-14T10:00:00Z", value: 100 }),
      reading({ captureId: "cap-2", groupKey: "g1", revision: 2, recordedAt: "2026-10-14T10:40:00Z", value: 150 }),
      reading({ captureId: "cap-3", groupKey: "g2", recordedAt: "2026-10-14T10:10:00Z", value: 80 }),
      reading({ captureId: "cap-4", groupKey: "g2", revision: 2, recordedAt: "2026-10-14T10:20:00Z", value: 90 }),
    ]);
    const changes = changesWithin(out);
    expect(changes.map((c) => c.to.recordedAt)).toEqual([
      "2026-10-14T10:20:00Z",
      "2026-10-14T10:40:00Z",
    ]);
  });
});

describe("an INVERTED timestamp cannot reorder the CHRONOLOGY either", () => {

  it("lists a series in REVISION order even when the timestamps invert", () => {
    const out = chronology([
      reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-15T10:00:00Z", value: 130 }),
      reading({ captureId: "cap-1", revision: 1, recordedAt: "2026-10-15T10:05:00Z", value: 120 }),
    ]);
    expect(
      out.map((e) => e.revision),
      "the chronology listed capture 2 before capture 1",
    ).toEqual([1, 2]);
  });

  it("CONTROL: ordinary ascending timestamps are unchanged", () => {
    const out = chronology([
      reading({ captureId: "cap-1", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 120 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-15T10:05:00Z", value: 130 }),
    ]);
    expect(out.map((e) => e.revision)).toEqual([1, 2]);
  });

  it("and two series that do NOT overlap stay in their own order", () => {
    const out = chronology([
      reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: "2026-10-15T11:00:00Z", value: 80 }),
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 120 }),
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: "2026-10-15T10:30:00Z", value: 130 }),
    ]);
    expect(out.map((e) => `${e.groupKey}:${e.revision}`)).toEqual([
      "g1:1",
      "g1:2",
      "g2:1",
    ]);
  });

  it("and the order is STABLE when two captures share a timestamp", () => {
    const rows = [
      reading({ captureId: "x", groupKey: "g2", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 80 }),
      reading({ captureId: "y", groupKey: "g1", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 120 }),
    ];
    const first = chronology(rows).map((e) => e.groupKey);
    const again = chronology([...rows].reverse()).map((e) => e.groupKey);
    expect(first).toEqual(again);
  });
});

describe("an INVERTED timestamp cannot reverse a change", () => {

  it("pairs by REVISION, so 120 -> 130 reads that way even inverted", () => {
    const changes = changesWithin(
      chronology([
        reading({ captureId: "cap-1", revision: 1, recordedAt: "2026-10-15T10:05:00Z", value: 120 }),
        reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-15T10:00:00Z", value: 130 }),
      ]),
    );
    expect(changes).toHaveLength(1);
    expect(
      [changes[0]!.from.value, changes[0]!.to.value],
      "the change was reported backwards, which is the defect",
    ).toEqual([
      { kind: "value", value: 120 },
      { kind: "value", value: 130 },
    ]);
  });

  it("CONTROL: an ordinary ascending pair is unchanged", () => {
    const changes = changesWithin(
      chronology([
        reading({ captureId: "cap-1", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 120 }),
        reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-15T10:05:00Z", value: 130 }),
      ]),
    );
    expect(changes).toHaveLength(1);
    expect([changes[0]!.from.value, changes[0]!.to.value]).toEqual([
      { kind: "value", value: 120 },
      { kind: "value", value: 130 },
    ]);
  });

  it("and ADJACENCY still follows what was handed in, not revision arithmetic", () => {
    const changes = changesWithin(
      chronology([
        reading({ captureId: "cap-1", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 120 }),
        reading({ captureId: "cap-3", revision: 3, recordedAt: "2026-10-15T10:10:00Z", value: 140 }),
      ]),
    );
    expect(changes).toHaveLength(1);
    expect([changes[0]!.from.revision, changes[0]!.to.revision]).toEqual([1, 3]);
  });
});

describe("a change series never crosses physical units", () => {
  it("does NOT pair Room 1's value with Room 2's", () => {
    const out = changesWithin(
      chronology([
        reading({
          recordedAt: "2026-10-14T10:00:00Z",
          value: 120,
          deviceId: "dev-1",
          captureId: "cap-1",
        }),
        reading({
          recordedAt: "2026-10-14T10:30:00Z",
          value: 150,
          deviceId: "dev-2",
          captureId: "cap-2",
        }),
      ]),
    );
    expect(out).toEqual([]);
  });

  it("CONTROL: the SAME unit still pairs, so the guard is not blanket", () => {
    const out = changesWithin(
      chronology([
        reading({
          recordedAt: "2026-10-14T10:00:00Z",
          value: 120,
          deviceId: "dev-1",
          captureId: "cap-1",
        }),
        reading({
          recordedAt: "2026-10-14T10:30:00Z",
          value: 150,
          deviceId: "dev-1",
          captureId: "cap-2",
        }),
      ]),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.from.value).toEqual({ kind: "value", value: 120 });
    expect(out[0]!.to.value).toEqual({ kind: "value", value: 150 });
  });

  it("each unit keeps its OWN series across a switch and back", () => {
    const out = changesWithin(
      chronology([
        reading({
          recordedAt: "2026-10-14T10:00:00Z",
          value: 120,
          deviceId: "dev-1",
          captureId: "cap-1",
        }),
        reading({
          recordedAt: "2026-10-14T10:15:00Z",
          value: 90,
          deviceId: "dev-2",
          captureId: "cap-2",
        }),
        reading({
          recordedAt: "2026-10-14T10:30:00Z",
          value: 150,
          deviceId: "dev-1",
          captureId: "cap-3",
        }),
      ]),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.from.deviceId).toBe("dev-1");
    expect(out[0]!.to.deviceId).toBe("dev-1");
    expect(out[0]!.from.value).toEqual({ kind: "value", value: 120 });
    expect(out[0]!.to.value).toEqual({ kind: "value", value: 150 });
  });
});

describe("THE CHRONOLOGY IS A MERGE, not a grouping", () => {

  it("CODEX'S EXAMPLE: interleaved captures render interleaved", () => {
    const out = chronology([
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 120 }),
      reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: "2026-10-15T10:10:00Z", value: 80 }),
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: "2026-10-15T10:20:00Z", value: 130 }),
    ]);
    expect(
      out.map((e) => `${e.groupKey}:${e.revision}`),
      "the series were grouped instead of merged, so an adjustment is shown before the capture it followed",
    ).toEqual(["g1:1", "g2:1", "g1:2"]);
  });

  it("and the ORDER OF THE INPUT does not change the answer", () => {
    const rows = [
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: "2026-10-15T10:20:00Z", value: 130 }),
      reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: "2026-10-15T10:10:00Z", value: 80 }),
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 120 }),
    ];
    expect(chronology(rows).map((e) => `${e.groupKey}:${e.revision}`)).toEqual([
      "g1:1",
      "g2:1",
      "g1:2",
    ]);
    expect(
      chronology([...rows].reverse()).map((e) => `${e.groupKey}:${e.revision}`),
    ).toEqual(["g1:1", "g2:1", "g1:2"]);
  });

  it("BOTH PROPERTIES AT ONCE: an inverted series, interleaved with another", () => {
    const out = chronology([
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: "2026-10-15T10:20:00Z", value: 120 }),
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: "2026-10-15T10:00:00Z", value: 130 }),
      reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: "2026-10-15T10:10:00Z", value: 80 }),
    ]);
    expect(out.map((e) => `${e.groupKey}:${e.revision}`)).toEqual([
      "g2:1",
      "g1:1",
      "g1:2",
    ]);
  });

  it("a series is never backwards even when another capture falls between the inverted pair", () => {
    const out = chronology([
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: "2026-10-15T10:30:00Z", value: 120 }),
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: "2026-10-15T10:00:00Z", value: 130 }),
      reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: "2026-10-15T10:15:00Z", value: 80 }),
    ]);
    const order = out.map((e) => `${e.groupKey}:${e.revision}`);
    expect(order.indexOf("g1:1")).toBeLessThan(order.indexOf("g1:2"));
    expect(order).toEqual(["g2:1", "g1:1", "g1:2"]);
  });

  it("three series interleaving, none of them grouped", () => {
    const out = chronology([
      reading({ captureId: "c1", groupKey: "g3", revision: 1, recordedAt: "2026-10-15T10:05:00Z", value: 60 }),
      reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 120 }),
      reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: "2026-10-15T10:10:00Z", value: 80 }),
      reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: "2026-10-15T10:15:00Z", value: 130 }),
      reading({ captureId: "c2", groupKey: "g3", revision: 2, recordedAt: "2026-10-15T10:20:00Z", value: 65 }),
    ]);
    expect(out.map((e) => `${e.groupKey}:${e.revision}`)).toEqual([
      "g1:1",
      "g3:1",
      "g2:1",
      "g1:2",
      "g3:2",
    ]);
  });

  it("and a DIFFERENT UNIT's identical group key is still its own series", () => {
    const rows = [
      reading({ captureId: "r1a", deviceId: "dev-1", groupKey: "g1", revision: 1, recordedAt: "2026-10-15T10:20:00Z", value: 120 }),
      reading({ captureId: "r1b", deviceId: "dev-1", groupKey: "g1", revision: 2, recordedAt: "2026-10-15T10:30:00Z", value: 130 }),
      reading({ captureId: "r2a", deviceId: "dev-2", groupKey: "g1", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 90 }),
    ];
    const expected = ["dev-2:1", "dev-1:1", "dev-1:2"];
    expect(
      chronology(rows).map((e) => `${e.deviceId}:${e.revision}`),
      "one unit's capture was floated onto the other unit's instants",
    ).toEqual(expected);
    expect(
      chronology([...rows].reverse()).map((e) => `${e.deviceId}:${e.revision}`),
      "the answer depends on the input order, so the series keying is wrong",
    ).toEqual(expected);
  });
});

describe("the CHANGE SUMMARY is merged by the same rule", () => {

  it("interleaved changes render interleaved", () => {
    const out = changesWithin(
      chronology([
        reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 120 }),
        reading({ captureId: "b1", groupKey: "g2", revision: 1, recordedAt: "2026-10-15T10:05:00Z", value: 80 }),
        reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: "2026-10-15T10:10:00Z", value: 130 }),
        reading({ captureId: "b2", groupKey: "g2", revision: 2, recordedAt: "2026-10-15T10:15:00Z", value: 85 }),
      ]),
    );
    expect(out.map((c) => `${c.groupKey}:${c.to.revision}`)).toEqual([
      "g1:2",
      "g2:2",
    ]);
  });

  it("and two changes in ONE series are never reported out of order when the times invert", () => {
    const out = changesWithin(
      chronology([
        reading({ captureId: "a1", groupKey: "g1", revision: 1, recordedAt: "2026-10-15T10:00:00Z", value: 120 }),
        reading({ captureId: "a2", groupKey: "g1", revision: 2, recordedAt: "2026-10-15T10:30:00Z", value: 130 }),
        reading({ captureId: "a3", groupKey: "g1", revision: 3, recordedAt: "2026-10-15T10:10:00Z", value: 140 }),
      ]),
    );
    expect(
      out.map((c) => `${c.from.value.kind === "value" ? c.from.value.value : "?"}->${c.to.value.kind === "value" ? c.to.value.value : "?"}`),
      "the later adjustment was listed before the earlier one",
    ).toEqual(["120->130", "130->140"]);
  });
});
