import { describe, expect, it } from "vitest";

import type { FieldGroup } from "@/lib/machines/charting";
import { assembleReadings, draftKey } from "@/lib/machines/setting-groups";

const GROUP: FieldGroup = {
  key: "g1",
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
      key: "shown",
      label: "Displayed total",
      unit: "s",
      decimals: 1,
      optional: true,
      editable: false,
      stageKey: null,
      expectedSource: "machine-displayed",
      advisory: [],
    },
    {
      key: "computed",
      label: "Computed dose",
      unit: "mC",
      decimals: 2,
      optional: true,
      editable: false,
      stageKey: null,
      expectedSource: "device-computed",
      advisory: [],
    },
  ],
};

const draftFor = (values: Record<string, string>): Record<string, string> => {
  const draft: Record<string, string> = {};
  for (const f of GROUP.fields) {
    const v = values[f.key];
    if (v !== undefined) draft[draftKey(GROUP.key, f)] = v;
  }
  return draft;
};

describe("each reading carries the source its CONTRACT declares", () => {
  it("does not label a machine-displayed value as practitioner-entered", () => {
    const out = assembleReadings([GROUP], draftFor({ shown: "12.5" }));
    expect(out).toHaveLength(1);
    expect(out[0]!.observationSource).toBe("machine-displayed");
  });

  it("does not label a device-computed value as practitioner-entered either", () => {
    const out = assembleReadings([GROUP], draftFor({ computed: "3.25" }));
    expect(out[0]!.observationSource).toBe("device-computed");
  });

  it("still labels a practitioner-entered field as entered", () => {
    const out = assembleReadings([GROUP], draftFor({ current: "120" }));
    expect(out[0]!.observationSource).toBe("practitioner-entered");
  });

  it("gives three different sources for three fields of one capture", () => {
    const out = assembleReadings(
      [GROUP],
      draftFor({ current: "120", shown: "12.5", computed: "3.25" }),
    );
    expect(out.map((r) => [r.fieldKey, r.observationSource])).toEqual([
      ["current", "practitioner-entered"],
      ["shown", "machine-displayed"],
      ["computed", "device-computed"],
    ]);
  });
});

describe("a blank field is not recorded at all", () => {
  it("omits it rather than writing a zero", () => {
    const out = assembleReadings([GROUP], draftFor({ current: "" }));
    expect(out).toEqual([]);
  });

  it("omits it rather than writing an absence reason", () => {
    const out = assembleReadings([GROUP], draftFor({ shown: "   " }));
    expect(out).toEqual([]);
  });

  it("RECORDS A GENUINE ZERO, which is a value she did give", () => {
    const out = assembleReadings([GROUP], draftFor({ current: "0" }));
    expect(out).toHaveLength(1);
    expect(out[0]!.value).toEqual({ kind: "value", value: 0 });
  });

  it("omits a non-numeric entry rather than storing NaN", () => {
    const out = assembleReadings([GROUP], draftFor({ current: "abc" }));
    expect(out).toEqual([]);
  });
});

describe("the draft key keeps fields of different groups and stages apart", () => {
  it("distinguishes the same field key in two groups", () => {
    const a = draftKey("g1", GROUP.fields[0]!);
    const b = draftKey("g2", GROUP.fields[0]!);
    expect(a).not.toBe(b);
  });

  it("distinguishes the same field key in two stages", () => {
    const staged = { ...GROUP.fields[0]!, stageKey: "pre" };
    expect(draftKey("g1", GROUP.fields[0]!)).not.toBe(draftKey("g1", staged));
  });
});
