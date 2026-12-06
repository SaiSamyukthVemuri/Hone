import { describe, expect, it } from "vitest";

import type { FieldGroup } from "@/lib/machines/charting";
import type { MachineProfile } from "@/lib/machines/profile-contract";
import {
  addGroup,
  groupIssues,
  groupsFromRecorded,
  highestOrdinal,
  assembleGroupSubmissions,
  draftBlocking,
  channelChoices,
  draftKey,
  firstGroup,
  groupReadiness,
  supportsDistinctGroups,
  toggleChannel,
  type SettingGroupDraft,
} from "@/lib/machines/setting-groups";

const FIELDS: FieldGroup = {
  key: "probe",
  label: "Probe",
  fields: [
    {
      key: "current",
      label: "Current",
      unit: "µA",
      decimals: 0,
      optional: false,
      editable: true,
      stageKey: null,
      expectedSource: "practitioner-entered",
      advisory: [],
    },
    {
      key: "duration",
      label: "Duration",
      unit: "s",
      decimals: 1,
      optional: true,
      editable: true,
      stageKey: null,
      expectedSource: "practitioner-entered",
      advisory: [],
    },
  ],
};

const base = {
  profileId: "fixture:channels",
  version: 1,
  family: "fixture",
  manufacturer: "Fixture",
  model: "Multi",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "not-applicable" },
  evidence: [],
  openQuestions: [],
  modes: [],
} as unknown as MachineProfile;

const MULTI: MachineProfile = {
  ...base,
  channels: {
    count: 4,
    nativeLabel: "Channel",
    associationRequired: false,
    supportsDistinctSettingGroups: true,
    verification: "device-confirmed",
    evidence: [],
  },
};

const SHARED: MachineProfile = {
  ...base,
  channels: { ...MULTI.channels!, supportsDistinctSettingGroups: false },
};

const SINGLE: MachineProfile = { ...base };

const withValues = (
  id: string,
  values: Record<string, string>,
  channels: number[] = [],
  recorded = true,
): SettingGroupDraft => {
  const out: Record<string, string> = {};
  for (const f of FIELDS.fields) {
    const v = values[f.key];
    if (v !== undefined) out[draftKey(FIELDS.key, f)] = v;
  }
  return { id, recorded, channels, values: out };
};

describe("the CONTRACT decides which channel identities exist", () => {
  it("offers exactly 1..count, and nothing else", () => {
    expect(channelChoices(MULTI)).toEqual([1, 2, 3, 4]);
  });

  it("offers none for a model with no channel structure", () => {
    expect(channelChoices(SINGLE)).toEqual([]);
  });

  it("refuses to associate a channel the model does not have", () => {
    const g = withValues("g1", { current: "120" });
    expect(toggleChannel(g, 9, MULTI).channels).toEqual([]);
    expect(toggleChannel(g, 0, MULTI).channels).toEqual([]);
    expect(toggleChannel(g, 1, MULTI).channels).toEqual([1]);
  });

  it("keeps an association list sorted and free of duplicates", () => {
    let g = withValues("g1", {});
    g = toggleChannel(g, 3, MULTI);
    g = toggleChannel(g, 1, MULTI);
    expect(g.channels).toEqual([1, 3]);
    g = toggleChannel(g, 3, MULTI);
    expect(g.channels, "a second tap removes it").toEqual([1]);
  });
});

describe("the CONTRACT decides whether distinct groups are offered", () => {
  it("permits them only when the model says its probes can differ", () => {
    expect(supportsDistinctGroups(MULTI)).toBe(true);
    expect(supportsDistinctGroups(SHARED), "channels but no distinct groups").toBe(
      false,
    );
    expect(supportsDistinctGroups(SINGLE), "no channels at all").toBe(false);
  });
});

describe("group identity is STABLE and never reused", () => {
  it("starts with exactly one group", () => {
    expect(firstGroup()).toEqual([
      { id: "g1", recorded: false, channels: [], values: {} },
    ]);
  });

  it("takes its ordinal from the caller, so a retired id is never reissued", () => {
    const two = addGroup(firstGroup(), 2);
    expect(two.map((g) => g.id)).toEqual(["g1", "g2"]);
    const afterRemoval = addGroup([two[0]!], 3);
    expect(
      afterRemoval.map((g) => g.id),
      "g2 was used and retired; the next one must not reuse it",
    ).toEqual(["g1", "g3"]);
  });

  it("adds an EMPTY group, copying nothing", () => {
    const seeded = [withValues("g1", { current: "120" }, [1])];
    const added = addGroup(seeded, 2)[1]!;
    expect(added.values).toEqual({});
    expect(added.channels).toEqual([]);
  });
});

describe("readiness has THREE states, and the middle one is the point", () => {
  it("EMPTY when nothing is entered, so it is simply not recorded", () => {
    expect(groupReadiness([FIELDS], withValues("g1", {}))).toBe("empty");
  });

  it("COMPLETE when every required field is entered", () => {
    expect(groupReadiness([FIELDS], withValues("g1", { current: "120" }))).toBe(
      "complete",
    );
  });

  it("PARTIAL when something is entered but a required field is missing", () => {
    expect(groupReadiness([FIELDS], withValues("g1", { duration: "300.5" }))).toBe(
      "partial",
    );
  });

  it("treats a blank string as not entered, and a zero as entered", () => {
    expect(groupReadiness([FIELDS], withValues("g1", { current: "   " }))).toBe(
      "empty",
    );
    expect(groupReadiness([FIELDS], withValues("g1", { current: "0" }))).toBe(
      "complete",
    );
  });
});

describe("one submission per group, each a separate atomic capture", () => {
  it("emits two submissions with their own channels and values", () => {
    const groups = [
      withValues("g1", { current: "120" }, [1, 2]),
      withValues("g2", { current: "80" }, [3, 4]),
    ];
    const subs = assembleGroupSubmissions([FIELDS], groups);
    expect(subs).toHaveLength(2);
    expect(subs[0]!.groupKey).toBe("g1");
    expect(subs[0]!.channels).toEqual([1, 2]);
    expect(subs[0]!.readings[0]!.value).toEqual({ kind: "value", value: 120 });
    expect(subs[1]!.groupKey).toBe("g2");
    expect(subs[1]!.channels).toEqual([3, 4]);
    expect(subs[1]!.readings[0]!.value).toEqual({ kind: "value", value: 80 });
  });

  it("keeps the two groups' values INDEPENDENT", () => {
    const groups = [
      withValues("g1", { current: "120" }, [1]),
      withValues("g2", { current: "80" }, [2]),
    ];
    const subs = assembleGroupSubmissions([FIELDS], groups);
    const values = subs.map((s) => s.readings.map((r) => r.value));
    expect(values).toEqual([
      [{ kind: "value", value: 120 }],
      [{ kind: "value", value: 80 }],
    ]);
  });

  it("omits an empty group entirely rather than recording a blank capture", () => {
    const subs = assembleGroupSubmissions([FIELDS], [
      withValues("g1", { current: "120" }),
      withValues("g2", {}, [3]),
    ]);
    expect(subs.map((s) => s.groupKey)).toEqual(["g1"]);
  });

  it("carries an EMPTY channel list through unchanged", () => {
    const subs = assembleGroupSubmissions([FIELDS], [
      withValues("g1", { current: "120" }, []),
    ]);
    expect(subs[0]!.channels).toEqual([]);
  });
});

describe("one channel cannot belong to TWO groups", () => {
  it("reports the conflict, naming the group that already has it", () => {
    const issues = groupIssues(MULTI, [
      withValues("g1", { current: "120" }, [1, 2]),
      withValues("g2", { current: "80" }, [2, 3]),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.groupId).toBe("g2");
    expect(issues[0]!.problem).toMatch(/already recorded in g1/i);
  });

  it("reports nothing when the groups are disjoint", () => {
    expect(
      groupIssues(MULTI, [
        withValues("g1", { current: "120" }, [1, 2]),
        withValues("g2", { current: "80" }, [3, 4]),
      ]),
    ).toEqual([]);
  });

  it("still reports a channel the model does not have", () => {
    const issues = groupIssues(MULTI, [withValues("g1", {}, [9])]);
    expect(issues[0]!.problem).toMatch(/outside 1\.\.4/);
  });

  it("reports channels on a model that has none", () => {
    const issues = groupIssues(SINGLE, [withValues("g1", {}, [1])]);
    expect(issues[0]!.problem).toMatch(/no independently controlled channels/i);
  });
});

describe("a save sends every group that has something to record", () => {
  const two = [
    withValues("g1", { current: "120" }, [1]),
    withValues("g2", { current: "80" }, [2]),
  ];

  it("sends both groups of a two-group save, in order", () => {
    expect(
      assembleGroupSubmissions([FIELDS], two).map((s) => s.groupKey),
    ).toEqual(["g1", "g2"]);
  });

  it("sends nothing at all when no group has a value", () => {
    expect(
      assembleGroupSubmissions([FIELDS], [withValues("g1", {}, [1])]),
    ).toEqual([]);
  });

  it("keeps each group's own channels with its own readings", () => {
    const subs = assembleGroupSubmissions([FIELDS], two);
    expect(subs[0]!.channels).toEqual([1]);
    expect(subs[1]!.channels).toEqual([2]);
    expect(subs[0]!.readings).not.toEqual(subs[1]!.readings);
  });
});

describe("draftBlocking", () => {
  const complete = withValues("g1", { current: "120" }, [1]);
  const empty = withValues("g2", {}, [2]);

  it("allows a complete draft", () => {
    expect(draftBlocking(MULTI, [FIELDS], [complete])).toBeNull();
  });

  it("allows an EMPTY group beside a complete one", () => {
    expect(draftBlocking(MULTI, [FIELDS], [complete, empty])).toBeNull();
  });

  it("names a PARTIAL group, by its position", () => {
    const partial = withValues("g2", { duration: "30" }, [2]);
    const out = draftBlocking(MULTI, [FIELDS], [complete, partial]);
    expect(out).toMatch(/Setting group 2 is missing a required field/);
  });

  it("names SEVERAL partial groups together, in plural", () => {
    const a = withValues("g1", { duration: "30" }, [1]);
    const b = withValues("g2", { duration: "30" }, [2]);
    const out = draftBlocking(MULTI, [FIELDS], [a, b]);
    expect(out).toMatch(/Setting groups 1, 2 are missing a required field/);
  });

  it("reports a CROSS-GROUP CONFLICT ahead of a partial group", () => {
    const a = withValues("g1", { current: "120" }, [1]);
    const b = withValues("g2", { duration: "30" }, [1]);
    const out = draftBlocking(MULTI, [FIELDS], [a, b]);
    expect(out).not.toMatch(/missing a required field/);
    expect(out).toBeTruthy();
  });
});

describe("groupsFromRecorded — identity survives a RELOAD", () => {
  const SCOPE = {
    deviceId: "dev-1",
    profileId: "prof-1",
    profileVersion: 3,
    modeKey: "galvanic",
  };
  const rec = (over: Partial<typeof SCOPE> & { groupKey: string }) => ({
    ...SCOPE,
    ...over,
  });

  it("restores EVERY group the block already has", () => {
    const groups = groupsFromRecorded(
      [rec({ groupKey: "g1" }), rec({ groupKey: "g2" }), rec({ groupKey: "g1" })],
      SCOPE,
    );
    expect(groups.map((g) => g.id)).toEqual(["g1", "g2"]);
  });

  it("restores IDENTITY ONLY — no value and no channel", () => {
    const groups = groupsFromRecorded([rec({ groupKey: "g1" })], SCOPE);
    expect(groups).toEqual([{ id: "g1", recorded: true, channels: [], values: {} }]);
  });

  it("orders by the ordinal the key carries, not by row arrival", () => {
    const groups = groupsFromRecorded(
      [rec({ groupKey: "g10" }), rec({ groupKey: "g2" }), rec({ groupKey: "g1" })],
      SCOPE,
    );
    expect(groups.map((g) => g.id)).toEqual(["g1", "g2", "g10"]);
  });

  it("IGNORES another physical unit's groups", () => {
    const groups = groupsFromRecorded(
      [rec({ groupKey: "g1" }), rec({ groupKey: "g2", deviceId: "dev-2" })],
      SCOPE,
    );
    expect(groups.map((g) => g.id)).toEqual(["g1"]);
  });

  it("ignores another mode's and another profile VERSION's groups", () => {
    const groups = groupsFromRecorded(
      [
        rec({ groupKey: "g2", modeKey: "adjunct" }),
        rec({ groupKey: "g3", profileVersion: 2 }),
        rec({ groupKey: "g4", profileId: "prof-2" }),
      ],
      SCOPE,
    );
    expect(groups.map((g) => g.id)).toEqual(["g1"]);
  });

  it("falls back to one fresh group when this scope has nothing", () => {
    expect(groupsFromRecorded([], SCOPE)).toEqual([
      { id: "g1", recorded: false, channels: [], values: {} },
    ]);
  });

  it("CONTROL: a restored draft still sends only the group she changed", () => {
    const restored = groupsFromRecorded(
      [rec({ groupKey: "g1" }), rec({ groupKey: "g2" })],
      SCOPE,
    );
    const changed = restored.map((g) =>
      g.id === "g2"
        ? { ...g, channels: [2], values: { "probe::::current": "95" } }
        : g,
    );
    const subs = assembleGroupSubmissions([FIELDS], changed);
    expect(subs.map((o) => o.groupKey)).toEqual(["g2"]);
  });
});

describe("highestOrdinal — a restored draft cannot reissue an identity", () => {
  it("reads the highest ordinal the seed already carries", () => {
    expect(
      highestOrdinal([
        { id: "g1", recorded: true, channels: [], values: {} },
        { id: "g2", recorded: true, channels: [], values: {} },
      ]),
    ).toBe(2);
  });

  it("the NEXT group added after a restore is g3, never a second g2", () => {
    const restored: SettingGroupDraft[] = [
      { id: "g1", recorded: true, channels: [], values: {} },
      { id: "g2", recorded: true, channels: [], values: {} },
    ];
    const added = addGroup(restored, highestOrdinal(restored) + 1);
    expect(added.map((g) => g.id)).toEqual(["g1", "g2", "g3"]);
  });

  it("never returns below 1, so a fresh draft still mints g2 next", () => {
    expect(highestOrdinal(firstGroup())).toBe(1);
    expect(highestOrdinal([])).toBe(1);
  });

  it("a key that is not g<n> contributes nothing — it cannot collide", () => {
    expect(
      highestOrdinal([
        { id: "probe-left", recorded: true, channels: [], values: {} },
        { id: "g4", recorded: true, channels: [], values: {} },
      ]),
    ).toBe(4);
  });
});
