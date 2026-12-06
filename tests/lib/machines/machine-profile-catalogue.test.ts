import { describe, expect, it } from "vitest";
import { FIRST_SLICE_ACTIVE_MODES } from "@/lib/machines/apilus-3g";
import { XCELL_PUR_ACTIVE_MODES } from "@/lib/machines/xcell-pur";
import {
  MACHINE_CATALOGUE,
  activationReadiness,
  catalogueIntegrity,
  openEvidenceChecklist,
  profileById,
  profileAtVersion,
} from "@/lib/machines/catalogue";
import {
  activeModes,
  activeProfiles,
  findField,
  findMode,
  modeFields,
  type MachineProfile,
} from "@/lib/machines/profile-contract";
import {
  carryForwardCompatibility,
  validateReading,
} from "@/lib/machines/validate-reading";
type Mode = MachineProfile["modes"][number];
type Field = Mode["fields"][number];
type Channels = NonNullable<MachineProfile["channels"]>;
type Outcome = ReturnType<typeof validateReading>;
const FX_EVIDENCE = [
  {
    id: "fx",
    kind: "studio-device-photo" as const,
    consultedOn: "2026-10-18",
    establishes: "Nothing about a real machine.",
  },
];
function fxField(over: Partial<Field> = {}): Field {
  return {
    key: "current",
    nativeLabel: "Current",
    quantity: "current",
    unit: "mA",
    decimals: 1,
    optional: false,
    expectedSource: "practitioner-entered",
    editable: true,
    verification: "device-confirmed",
    evidence: ["fx"],
    ...over,
  };
}
function fxMode(over: Partial<Mode> = {}): Mode {
  return {
    key: "m",
    nativeLabel: "M",
    family: "thermolysis",
    availability: "active",
    verification: "device-confirmed",
    evidence: ["fx"],
    stages: [],
    fields: [fxField()],
    ...over,
  };
}
function fxProfile(over: Partial<MachineProfile> = {}): MachineProfile {
  return {
    profileId: "fixture:rules",
    version: 1,
    family: "Dectro/Apilus",
    manufacturer: "Fixture",
    model: "Rules",
    availability: "active",
    verification: "device-confirmed",
    frequency: { kind: "not-applicable" },
    evidence: FX_EVIDENCE,
    openQuestions: [],
    modes: [fxMode()],
    ...over,
  };
}
const fxChannels = (over: Partial<Channels> = {}): Channels => ({
  count: 4,
  nativeLabel: "Channel",
  associationRequired: false,
  supportsDistinctSettingGroups: true,
  verification: "device-confirmed",
  evidence: ["fx"],
  ...over,
});
const fxFrequency = (over: Record<string, unknown> = {}) =>
  ({
    kind: "fixed",
    mhz: 13.56,
    verification: "device-confirmed",
    evidence: ["fx"],
    ...over,
  }) as MachineProfile["frequency"];
function base(over: Partial<MachineProfile> = {}): MachineProfile {
  return fxProfile({
    profileId: "fixture:round2",
    family: "Silhouet-Tone",
    model: "Round2",
    availability: "blocked",
    availabilityReason: "a fixture, never offered",
    modes: [fxMode({ availability: "blocked" })],
    ...over,
  });
}
const offered = (over: Partial<MachineProfile> = {}): MachineProfile => {
  const b = base(over);
  return {
    ...b,
    availability: "active",
    availabilityReason: undefined,
    modes: b.modes.map((m) => ({ ...m, availability: "active" as const })),
  };
};
const problems = (ps: MachineProfile[]) =>
  catalogueIntegrity(ps).map((v) => v.problem);
const num = (value: number) => ({ value: { kind: "value" as const, value } });
const reading = (
  profile: Pick<MachineProfile, "profileId" | "version">,
  over: Record<string, unknown> = {},
) =>
  ({
    profileId: profile.profileId,
    version: profile.version,
    modeKey: "m",
    fieldKey: "current",
    source: "practitioner-entered",
    value: { kind: "value", value: 1.2 },
    ...over,
  }) as never;
const fxRead = (
  profile: MachineProfile,
  over: Record<string, unknown> = {},
  options: Parameters<typeof validateReading>[1] = {},
) => validateReading(reading(profile, over), { catalogue: [profile], ...options });
const withField = (over: Partial<Field>, modeOver: Partial<Mode> = {}): MachineProfile =>
  offered({ modes: [fxMode({ ...modeOver, fields: [fxField(over)] })] });
const withRange = (range: Record<string, unknown>, over: Partial<Field> = {}) =>
  withField({ ...over, ranges: [range] as never });
const okAt = (prof: MachineProfile, value: number) => fxRead(prof, num(value)).ok;
function accepted(r: Outcome) {
  if (!r.ok) throw new Error(`refused: ${r.code}`);
  return r;
}
function refused(r: Outcome) {
  if (r.ok) throw new Error("expected a refusal");
  return r;
}
const display = (key: string, over: Partial<Field> = {}) =>
  fxField({ key, quantity: "intensity", unit: "device-display", decimals: 0, optional: true, ...over });
const FIXTURE = fxProfile({
  profileId: "fixture:bench",
  version: 3,
  frequency: fxFrequency(),
  channels: fxChannels(),
  modes: [
    fxMode({
      key: "bench",
      fields: [
        display("hard", {
          decimals: 1,
          optional: false,
          ranges: [{ max: 10, class: "hardware-enforced", evidence: "fx" }],
        }),
        display("published", {
          ranges: [{ max: 5, class: "published-specification", evidence: "fx" }],
        }),
        display("disputed", {
          ranges: [
            {
              max: 5,
              class: "hardware-enforced",
              evidence: "fx",
              discrepancy: "the manual and the specification table disagree",
            },
          ],
        }),
        fxField({ key: "secs", quantity: "duration", unit: "s", optional: true }),
        display("computed", {
          quantity: "energy-display",
          expectedSource: "device-computed",
          editable: false,
        }),
      ],
    }),
  ],
});
const bench = (over: Record<string, unknown> = {}) =>
  reading(
    { profileId: "fixture:bench", version: 3 },
    { modeKey: "bench", fieldKey: "hard", ...num(1), ...over },
  );
const benchRead = (over: Record<string, unknown> = {}) =>
  validateReading(bench(over), { catalogue: [FIXTURE] });
describe("the catalogue is internally consistent", () => {
  it("passes every integrity invariant", () => {
    expect(catalogueIntegrity()).toEqual([]);
  });
  it("catches an activation that outruns its evidence", () => {
    const tampered = MACHINE_CATALOGUE.map((p) =>
      p.profileId === "permanence-gemm:gemm-16"
        ? {
            ...p,
            availability: "active" as const,
            modes: p.modes.map((m) => ({ ...m, availability: "active" as const })),
          }
        : p,
    );
    const violations = catalogueIntegrity(tampered);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.map((v) => v.problem).join(" ")).toContain("duration");
  });
  it("gives every non-offered profile a stated reason", () => {
    for (const p of MACHINE_CATALOGUE) {
      if (p.availability !== "active") {
        expect(p.availabilityReason, `${p.profileId} is silent about why`).toBeTruthy();
      }
    }
  });
  it("every field cites evidence that exists on its own profile", () => {
    for (const p of MACHINE_CATALOGUE) {
      const ids = new Set(p.evidence.map((e) => e.id));
      for (const m of p.modes) {
        for (const { field } of modeFields(m)) {
          expect(field.evidence.length, `${p.profileId}.${field.key}`).toBeGreaterThan(0);
          for (const id of field.evidence) expect(ids).toContain(id);
        }
      }
    }
  });
});
describe("nothing is offered that is not yet verified", () => {
  it("offers no profile at all right now, and says so honestly", () => {
    expect(activeProfiles(MACHINE_CATALOGUE).map((p) => `${p.profileId}@${p.version}`).sort()).toEqual([
      "dectro-apilus:junior-3g@3", "dectro-apilus:senior-3g@3", "dectro-apilus:xcell-pur@1",
    ]);
  });
  it("offers no mode through a blocked profile", () => {
    for (const p of MACHINE_CATALOGUE) {
      const allowed = p.profileId === "dectro-apilus:xcell-pur" ? XCELL_PUR_ACTIVE_MODES : p.version === 3 ? FIRST_SLICE_ACTIVE_MODES[p.profileId] ?? [] : [];
      expect(activeModes(p).map((m) => m.key), `${p.profileId}@${p.version} leaked a mode`).toEqual([...allowed]);
    }
  });
  it("claims no hardware-enforced bound anywhere in the shipped catalogue", () => {
    const enforced = MACHINE_CATALOGUE.flatMap((p) =>
      p.modes.flatMap((m) =>
        modeFields(m).flatMap(({ field }) =>
          (field.ranges ?? [])
            .filter((r) => r.class === "hardware-enforced")
            .map(() => `${p.profileId}.${field.key}`),
        ),
      ),
    );
    expect(enforced).toEqual([]);
  });
  it("keeps an evidence checklist a human can actually chase", () => {
    const checklist = openEvidenceChecklist();
    expect(checklist.length).toBeGreaterThan(0);
    for (const row of checklist) {
      expect(row.question.resolvedBy.length).toBeGreaterThan(10);
      expect(row.question.blocks.length).toBeGreaterThan(0);
    }
    expect(
      checklist.find((r) => r.profileId === "silhouettone:st-250")?.question.blocks,
    ).toEqual(["*"]);
  });
});
describe("the traps #829 names are absent by assertion", () => {
  it("Junior 3G does not inherit MultiPlex from its family", () => {
    const junior = profileById("dectro-apilus:junior-3g")!;
    expect(junior.modes.map((m) => m.key)).toEqual(["thermolysis", "flash", "blend", "omniblend", "electrolysis"]);
    expect(profileAtVersion(junior.profileId, 1)!.modes).toEqual([]);
    expect(profileById("dectro-apilus:xcell")!.modes.map((m) => m.key)).toContain(
      "multiplex",
    );
  });
  it("no profile carries a field whose only source was read for another model", () => {
    const carriers = MACHINE_CATALOGUE.filter((p) =>
      p.modes.some((m) => m.stages.some((s) => s.key === "final_component")),
    ).map((p) => `${p.profileId}@${p.version}`);
    expect(carriers).toEqual(["dectro-apilus:senior-3g@2", "dectro-apilus:senior-3g@3", "dectro-apilus:xcell@1"]);
    const senior = profileById("dectro-apilus:senior-3g")!;
    const fields = modeFields(findMode(senior, "multiblend")!);
    expect(fields.every(({ field }) => field.evidence.every((id) => id.startsWith("senior-3g-native-")))).toBe(true);
  });
  it("the 5HD's UE and the ST 350's UL stay separate displays", () => {
    const ue = findField(findMode(profileById("silhouettone:evolution-5hd")!, "native")!, "ue")!;
    const ul = findField(findMode(profileById("silhouettone:evolution-st-350")!, "native")!, "ul")!;
    expect(ue.nativeLabel).toBe("UE");
    expect(ul.nativeLabel).toBe("UL");
    expect(ue.unit).toBe("device-display");
    expect(ul.unit).toBe("device-display");
  });
  it("the ST 250 borrows nothing from the ST 350", () => {
    const st250 = profileById("silhouettone:st-250")!;
    expect(st250.modes).toEqual([]);
    expect(st250.frequency.kind).toBe("unverified");
  });
  it("GEMM current unit stays pending and never borrows ST 350 milliamps", () => {
    const gemm = findField(
      findMode(profileById("permanence-gemm:gemm-16")!, "galvanic")!,
      "current",
    )!;
    const st350 = findField(
      findMode(profileById("silhouettone:evolution-st-350")!, "native")!,
      "galvanic_ma",
    )!;
    expect(gemm.unit).toBe("device-display");
    expect(gemm.verification).toBe("pending-evidence");
    expect(gemm.unverified).toEqual(["unit", "decimals"]);
    expect(st350.unit).toBe("mA");
  });
  it("no Apilus profile models a probe-holder outlet as a channel", () => {
    for (const p of MACHINE_CATALOGUE) {
      if (p.family === "Dectro/Apilus") {
        expect(p.channels, `${p.profileId} invented channels`).toBeUndefined();
      }
    }
  });
  it("the two GEMM variants keep distinct identities", () => {
    const us = profileById("permanence-gemm:gemm-16")!;
    const beauty = profileById("permanence-gemm:gemm-16-beauty")!;
    expect(us.profileId).not.toBe(beauty.profileId);
    expect(beauty.availabilityReason).toMatch(/equivalence/i);
  });
});
describe("MultiPlex round-trips as two stages, not one flattened pair", () => {
  const xcell = (modeKey: string) => findMode(profileById("dectro-apilus:xcell")!, modeKey)!;
  it("keeps slow thermolysis and snap readings separate", () => {
    const mode = xcell("multiplex");
    expect(mode.stages.map((s) => s.key)).toEqual(["slow_thermolysis", "snap"]);
    const byStage = modeFields(mode).filter((f) => f.stageKey !== null);
    expect(byStage.filter(({ field }) => field.quantity === "duration")).toHaveLength(2);
    expect(byStage.filter(({ field }) => field.quantity === "intensity")).toHaveLength(2);
    expect(findField(mode, "snap_count", "snap")).toBeTruthy();
  });
  it("a stage field is not reachable at mode level or from the wrong stage", () => {
    const mode = xcell("multiplex");
    expect(findField(mode, "snap_duration", null)).toBeUndefined();
    expect(findField(mode, "snap_duration", "slow_thermolysis")).toBeUndefined();
    expect(findField(mode, "snap_duration", "snap")).toBeTruthy();
  });
  it("MultiBlend keeps its separately displayed final component", () => {
    expect(xcell("multiblend").stages.map((s) => s.key)).toEqual(["final_component"]);
  });
});
describe("GEMM channel semantics", () => {
  const gemm = () => profileById("permanence-gemm:gemm-16")!;
  it("saves a setup without sixteen mandatory rows, keeping distinct settings groups", () => {
    expect(gemm().channels!.associationRequired).toBe(false);
    expect(gemm().channels!.supportsDistinctSettingGroups).toBe(true);
  });
  it("records independently controlled channels, not a pulse or hair count", () => {
    const ch = gemm().channels!;
    expect(ch.verification).toBe("pending-evidence");
    expect(ch.note).toMatch(/unverified legacy placeholder/);
    expect(ch.nativeLabel).toBe("Channel");
    expect(ch.note).toMatch(/not a pulse count/i);
  });
  it("the core chart is current plus duration and nothing more", () => {
    const mode = findMode(gemm(), "galvanic")!;
    const required = modeFields(mode)
      .filter(({ field }) => !field.optional)
      .map(({ field }) => field.key)
      .sort();
    expect(required).toEqual(["current", "duration"]);
  });
});
describe("a recorded observation is never destroyed", () => {
  it.each([
    ["beyond a PUBLISHED range", "published", 9, "outside_published_specification"],
    ["beyond a DISPUTED hardware range, however classified", "disputed", 99, "documentation_discrepancy"],
  ])("returns a value %s exactly as submitted", (_label, fieldKey, value, note) => {
    const r = accepted(benchRead({ fieldKey, ...num(value) }));
    expect(r.recorded).toEqual({ kind: "value", value });
    expect(r.notes.map((n) => n.code)).toContain(note);
  });
  it("REFUSES precision finer than the contract, rather than promising to keep it", () => {
    const r = refused(benchRead({ fieldKey: "secs", ...num(1.234) }));
    expect(r.code).toBe("precision_beyond_contract");
    expect(r.message).toContain("1.234");
    expect(r.message).toMatch(/not rounded for you/i);
  });
  it.each([1.2, 0])("accepts %s at the contract's precision, as a value not an absence", (value) => {
    const r = accepted(benchRead({ fieldKey: "secs", ...num(value) }));
    expect(r.recorded).toEqual({ kind: "value", value });
    expect(r.notes.map((n) => n.code)).not.toContain("precision_beyond_contract");
  });
  it("keeps the three absences distinct", () => {
    const notRecorded = accepted(
      benchRead({ fieldKey: "secs", value: { kind: "absent", reason: "not-recorded" } }),
    );
    expect(notRecorded.recorded).toEqual({ kind: "absent", reason: "not-recorded" });
    expect(notRecorded.notes).toEqual([]);
    const notApplicable = accepted(
      benchRead({ fieldKey: "secs", value: { kind: "absent", reason: "not-applicable" } }),
    );
    expect(notApplicable.notes.map((n) => n.code)).toContain(
      "absence_reason_contradicts_contract",
    );
  });
  it("flags a provenance mismatch without discarding the reading", () => {
    const r = accepted(benchRead({ fieldKey: "computed", ...num(4) }));
    expect(r.notes.map((n) => n.code)).toContain("provenance_mismatch");
  });
});
describe("validation refuses exactly what it should", () => {
  it.each<[string, Record<string, unknown>, string]>([
    ["a verified hardware limit", { fieldKey: "hard", ...num(11) }, "outside_hardware_limit"],
    ["malformed input: NaN", { fieldKey: "secs", ...num(Number.NaN) }, "malformed_value"],
    [
      "malformed input: Infinity",
      { fieldKey: "secs", ...num(Number.POSITIVE_INFINITY) },
      "malformed_value",
    ],
    ["a field borrowed from another mode", { fieldKey: "ue" }, "unknown_field"],
    ["an unknown profile rather than a family default", { profileId: "acme:whatever" }, "unknown_profile"],
    ["a stale contract version", { version: 2 }, "stale_profile_version"],
    ["an out-of-range channel", { fieldKey: "secs", channel: 5 }, "channel_out_of_range"],
  ])("refuses %s", (_label, over, code) => {
    expect(refused(benchRead(over)).code).toBe(code);
  });
  it("accepts the same field at its limit", () => {
    expect(benchRead({ fieldKey: "hard", ...num(10) }).ok).toBe(true);
  });
  it("refuses a negative duration as malformed, not as a bound", () => {
    const r = refused(benchRead({ fieldKey: "secs", ...num(-1) }));
    expect(r.code).toBe("malformed_value");
    expect(r.message).toMatch(/not a documented bound/i);
  });
  it("refuses a mode borrowed from another machine", () => {
    const r = validateReading(bench({ profileId: "silhouettone:st-250", version: 1 }), {
      catalogue: MACHINE_CATALOGUE,
      allowNonOffered: true,
    });
    expect(refused(r).code).toBe("unknown_mode");
  });
  it("refuses new capture against a blocked profile, but allows historical re-read", () => {
    const st350 = reading(
      { profileId: "silhouettone:evolution-st-350", version: 1 },
      { modeKey: "native", fieldKey: "ul", source: "machine-displayed", ...num(12) },
    );
    expect(refused(validateReading(st350)).code).toBe("profile_not_offered");
    expect(accepted(validateReading(st350, { allowNonOffered: true })).recorded).toEqual({
      kind: "value",
      value: 12,
    });
  });
  it("refuses a channel on a machine that has none", () => {
    const noChannels = validateReading(
      reading(
        { profileId: "dectro-apilus:xcell", version: 1 },
        { modeKey: "multiplex", stageKey: "snap", fieldKey: "snap_count", ...num(2), channel: 1 },
      ),
      { allowNonOffered: true },
    );
    expect(refused(noChannels).code).toBe("channel_not_supported");
    expect(refused(noChannels).message).toMatch(/probe-holder outlet is not a channel/i);
  });
  it("surfaces a pending-evidence field as a note on an otherwise valid reading", () => {
    const r = validateReading(
      reading(
        { profileId: "permanence-gemm:gemm-16", version: 1 },
        { modeKey: "galvanic", fieldKey: "duration", ...num(300) },
      ),
      { allowNonOffered: true },
    );
    expect(accepted(r).notes.map((n) => n.code)).toContain("field_evidence_pending");
  });
});
describe("carry-forward is a proposal that clears on incompatibility", () => {
  const at = (profileId: string, version: number, modeKey: string) => ({
    profileId,
    version,
    modeKey,
  });
  const multiplex = at("dectro-apilus:xcell", 1, "multiplex");
  it("carries within the same profile, version and mode", () => {
    expect(carryForwardCompatibility(multiplex, multiplex)).toEqual({ carry: true });
  });
  it.each([
    ["a different machine", at("silhouettone:evolution-st-350", 1, "native"), "profile"],
    ["a mode change", at("dectro-apilus:xcell", 1, "multiblend"), "mode"],
    ["a contract version change", at("dectro-apilus:xcell", 2, "multiplex"), "version"],
  ])("clears on %s", (_label, next, reason) => {
    const r = carryForwardCompatibility(multiplex, next);
    expect(r.carry).toBe(false);
    if (!r.carry) expect(r.reason).toBe(reason);
  });
  it("clears on a version change rather than converting units", () => {
    const r = carryForwardCompatibility(multiplex, at("dectro-apilus:xcell", 2, "multiplex"));
    if (r.carry) throw new Error("expected no carry");
    expect(r.message).toMatch(/stay on their own version untouched/i);
  });
  it("deciding not to carry forward changes no historical value", () => {
    const before = JSON.stringify(MACHINE_CATALOGUE);
    carryForwardCompatibility(multiplex, at("permanence-gemm:gemm-16", 1, "galvanic"));
    expect(JSON.stringify(MACHINE_CATALOGUE)).toBe(before);
  });
});
describe("contract readiness is derived separately from activation authority", () => {
  it("Senior v3 has complete field evidence but every real profile remains blocked", () => {
    const ready = MACHINE_CATALOGUE.filter((p) => activationReadiness(p).ready).map(
      (p) => `${p.profileId}@${p.version}`,
    );
    expect([...ready].sort()).toEqual(["dectro-apilus:junior-3g@3", "dectro-apilus:senior-3g@3", "dectro-apilus:xcell-pur@1"]);
    expect(MACHINE_CATALOGUE.filter((p) => p.availability === "active").map((p) => `${p.profileId}@${p.version}`).sort()).toEqual([
      "dectro-apilus:junior-3g@3", "dectro-apilus:senior-3g@3", "dectro-apilus:xcell-pur@1",
    ]);
  });
  it.each([
    ["silhouettone:evolution-st-350", ["time", "hf_percent", "galvanic_ma", "ul"]],
    ["silhouettone:evolution-5hd", ["t", "ue"]],
  ])("%s is NOT ready, and says exactly why", (id, keys) => {
    const review = activationReadiness(profileById(id)!);
    expect(review.ready).toBe(false);
    const all = review.blockers.join(" | ");
    for (const key of keys) expect(all, `${key} should be held`).toContain(key);
    expect(all).toMatch(/its own identity is pending-evidence/);
  });
  it("every required ST 350 field declares its evidence gap", () => {
    expect(
      profileById("silhouettone:evolution-st-350")!.modes[0]!.fields.every(
        (f) => f.optional || (f.unverified ?? []).length > 0,
      ),
    ).toBe(true);
  });
  it("a profile with no modes at all is never 'ready' by vacuous default", () => {
    expect(activationReadiness(profileById("silhouettone:st-250")!).ready).toBe(false);
  });
  it("records the precision and mode-name questions against both models", () => {
    const ids = (profileId: string) =>
      profileById(profileId)!.openQuestions.map((q) => q.id);
    expect(ids("silhouettone:evolution-st-350")).toEqual([
      "st350-repeat-bound",
      "st350-display-precision",
      "st350-mode-names",
    ]);
    expect(ids("silhouettone:evolution-5hd")).toEqual([
      "5hd-display-precision",
      "5hd-mode-names",
    ]);
  });
});
describe("the integrity guard rejects a question that holds nothing", () => {
  const staged = (openQuestions: MachineProfile["openQuestions"] = []) =>
    base({
      openQuestions,
      modes: [
        fxMode({
          availability: "blocked",
          stages: [{ key: "st", nativeLabel: "St", fields: [fxField({ key: "staged" })] }],
          fields: [fxField({ key: "duration" })],
        }),
      ],
    });
  const withBlocks = (...blocks: string[]) =>
    problems([staged([{ id: "q1", question: "?", resolvedBy: "a manual page", blocks }])]);
  it.each([
    [
      "a MISSPELLED QUALIFIER even when the bare field exists",
      ["wrong-mode.duration"],
      "open question 'q1' blocks 'wrong-mode.duration', which names no field, mode.field, stage.field or profile-level sentinel",
    ],
    ["a question that blocks nothing at all", [], "open question 'q1' blocks nothing at all"],
  ])("rejects %s", (_label, blocks, problem) => {
    expect(withBlocks(...blocks)).toContain(problem);
  });
  it("rejects a misspelled profile-level sentinel", () => {
    expect(
      withBlocks("@frequncy").some((x) => x.includes("@frequncy")),
      "an '@'-prefixed typo was treated as a valid profile-level target",
    ).toBe(true);
  });
  it.each(["duration", "m.duration", "st.staged", "*"])(
    "CONTROL: the legitimate target shape '%s' is accepted",
    (target) => {
      expect(withBlocks(target).filter((x) => x.includes("blocks"))).toEqual([]);
    },
  );
  it("CONTROL: the base fixture is otherwise clean, so nothing above passes by accident", () => {
    expect(problems([staged()])).toEqual([]);
  });
});
describe("a repeated structural key is an integrity violation, not array order", () => {
  const fields = (keys: string[]) => keys.map((key) => fxField({ key }));
  const mode = (key: string, keys: string[], stages: Array<[string, string[]]> = []) =>
    fxMode({
      key,
      availability: "blocked",
      fields: fields(keys),
      stages: stages.map(([sk, fs]) => ({ key: sk, nativeLabel: sk, fields: fields(fs) })),
    });
  const dupes = (modes: Mode[]) => problems([base({ modes })]);
  it.each<[string, Mode[], string]>([
    ["MODE key", [mode("m", ["a"]), mode("m", ["b"])], "duplicate mode key 'm'"],
    [
      "STAGE key within one mode",
      [mode("m", ["a"], [["st", ["x"]], ["st", ["y"]]])],
      "mode m has duplicate stage key 'st'",
    ],
    ["FIELD key at mode level", [mode("m", ["a", "a"])], "mode m has duplicate field key 'a'"],
    [
      "FIELD key within one stage",
      [mode("m", ["a"], [["st", ["x", "x"]]])],
      "mode m stage st has duplicate field key 'x'",
    ],
  ])("catches a repeated %s", (_label, modes, problem) => {
    expect(dupes(modes)).toContain(problem);
  });
  it("CONTROL: the SAME field key in two different stages is legitimate", () => {
    expect(dupes([mode("m", [], [["slow", ["duration"]], ["snap", ["duration"]]])])).toEqual([]);
  });
  it("CONTROL: the same mode key in two different PROFILES is legitimate", () => {
    expect(
      problems([
        base({ modes: [mode("native", ["a"])] }),
        base({ profileId: "fixture:dupes-2", modes: [mode("native", ["a"])] }),
      ]),
    ).toEqual([]);
  });
});
describe("evidence is validated everywhere it is cited, not only on fields", () => {
  const blockedMode = (over: Partial<Mode>) => fxMode({ availability: "blocked", ...over });
  it.each<[string, Partial<MachineProfile>, string]>([
    [
      "a MODE citing evidence the profile does not carry",
      { modes: [blockedMode({ evidence: ["nope"] })] },
      "mode m cites unknown evidence 'nope'",
    ],
    [
      "a MODE citing no evidence at all",
      { modes: [blockedMode({ evidence: [] })] },
      "mode m cites no evidence at all",
    ],
    [
      "a CHANNEL STRUCTURE citing unknown evidence",
      { channels: fxChannels({ evidence: ["nope"] }) },
      "channel structure cites unknown evidence 'nope'",
    ],
    [
      "a FIXED FREQUENCY citing unknown evidence",
      { frequency: fxFrequency({ evidence: ["nope"] }) },
      "frequency (fixed) cites unknown evidence 'nope'",
    ],
    [
      "a SELECTABLE FREQUENCY citing nothing at all",
      { frequency: fxFrequency({ kind: "selectable", mhz: [13.56, 27.12], evidence: [] }) },
      "frequency (selectable) cites no evidence at all",
    ],
  ])("catches %s", (_label, over, problem) => {
    expect(problems([base(over)])).toContain(problem);
  });
  it("CONTROL: a not-applicable frequency cites nothing and that is correct", () => {
    expect(problems([base()])).toEqual([]);
  });
});
describe("the two new gate limbs bite", () => {
  it("the control passes, so the limbs below are not passing by accident", () => {
    expect(problems([offered()])).toEqual([]);
    expect(activationReadiness(offered()).ready).toBe(true);
  });
  it.each<[string, MachineProfile, string]>([
    [
      "an unverified ASPECT on a required field",
      withField({ unverified: ["decimals"] }),
      "missing evidence for its decimals",
    ],
    [
      "a mode whose own identity is unverified",
      withField({}, { verification: "pending-evidence" }),
      "its own identity is pending-evidence",
    ],
  ])("%s blocks activation", (_label, profile, problem) => {
    expect(problems([profile]).join(" ")).toContain(problem);
  });
  it("an unverified aspect on an OPTIONAL field does not block", () => {
    expect(problems([withField({ optional: true, unverified: ["decimals"] })])).toEqual([]);
  });
});
describe("a reading validates against the version it was CAPTURED under", () => {
  const V1 = fxProfile({ profileId: "fixture:versioned" });
  const V2 = fxProfile({
    profileId: "fixture:versioned",
    version: 2,
    modes: [fxMode({ fields: [fxField({ decimals: 2 })] })],
  });
  const BOTH = [V1, V2];
  const read = (version: number, value: number, historical = false) =>
    validateReading(reading({ profileId: "fixture:versioned", version }, num(value)), {
      catalogue: BOTH,
      allowNonOffered: historical,
    });
  it.each<[string, Outcome]>([
    ["a HISTORICAL v1 reading while the catalogue also carries v2", read(1, 1.2, true)],
    ["1.25 against v2, which allows 2 decimals", read(2, 1.25)],
    ["CONTROL: new capture when v1 is the only, so current, version", fxRead(V1)],
  ])("accepts %s", (_label, out) => {
    expect(out.ok).toBe(true);
  });
  it("validates a historical v1 reading against v1's precision, not v2's", () => {
    expect(refused(read(1, 1.25, true)).code).toBe("precision_beyond_contract");
  });
  it.each<[string, number, string, RegExp]>([
    ["NEW CAPTURE against a superseded version, naming both", 1, "superseded_profile_version", /version 2/],
    ["a version the catalogue does not carry, saying which it has", 99, "stale_profile_version", /no contract for version 99/i],
  ])("REFUSES %s", (_label, version, code, message) => {
    const out = refused(read(version, 1.2));
    expect(out.code).toBe(code);
    expect(out.message).toMatch(message);
  });
  it("two versions of one id are NOT an integrity duplicate", () => {
    expect(
      problems(BOTH).filter((p) => p.includes("duplicate")),
      "keeping v1 beside v2 was reported as a duplicate, which is what forced the replacement",
    ).toEqual([]);
  });
  it("but two entries at the SAME version still are", () => {
    expect(problems([V1, { ...V1 }])).toContain("duplicate profileId at version 1");
  });
  it("an unknown model is still a different refusal from an unknown version", () => {
    const out = validateReading(reading({ profileId: "fixture:nope", version: 1 }, num(1)), {
      catalogue: BOTH,
    });
    expect(refused(out).code).toBe("unknown_profile");
  });
  it("profileById resolves the CURRENT version, explicitly", () => {
    expect(profileById("fixture:versioned", BOTH)!.version).toBe(2);
    expect(profileById("fixture:versioned", [V2, V1])!.version).toBe(2);
    expect(profileAtVersion("fixture:versioned", 1, BOTH)!.version).toBe(1);
  });
});
describe("a MANDATORY channel association cannot be omitted", () => {
  const needsChannel = fxProfile({ channels: fxChannels({ associationRequired: true }) });
  it("is refused when no channel is given", () => {
    expect(refused(fxRead(needsChannel)).code).toBe("channel_required");
  });
  it.each<[string, MachineProfile, Record<string, unknown>]>([
    ["when one is given", needsChannel, { channel: 2 }],
    ["CONTROL: on a profile that does NOT require it", fxProfile({ channels: fxChannels() }), {}],
    ["CONTROL: for an ABSENT reading", needsChannel, { value: { kind: "absent", reason: "not-recorded" } }],
  ])("is accepted %s", (_label, profile, over) => {
    expect(fxRead(profile, over).ok).toBe(true);
  });
});
describe('the "@frequency" blocker holds activation', () => {
  const HELD = "profile is active while an open question holds its frequency contract";
  const held: Partial<MachineProfile> = {
    frequency: { kind: "unverified", note: "sources conflict" },
    openQuestions: [
      {
        id: "freq",
        question: "Which RF frequency applies to this unit?",
        resolvedBy: "A settings-screen photograph.",
        blocks: ["@frequency"],
      },
    ],
  };
  it("an ACTIVE profile with a held frequency is an integrity violation", () => {
    expect(problems([fxProfile(held)])).toContain(HELD);
  });
  it("CONTROL: the same question on a BLOCKED profile is fine", () => {
    const blocked = fxProfile({
      ...held,
      availability: "blocked",
      availabilityReason: "frequency unresolved",
      modes: [fxMode({ availability: "blocked" })],
    });
    expect(problems([blocked])).not.toContain(HELD);
  });
});
describe("carry-forward verifies the target against the catalogue", () => {
  const target = fxProfile();
  const at = (version: number, modeKey: string) => ({
    profileId: "fixture:rules",
    version,
    modeKey,
  });
  it.each([
    ["a version the catalogue has never heard of", at(99, "m"), "version"],
    ["a mode that does not exist on the model", at(1, "missing"), "mode"],
  ])("refuses %s", (_label, ref, reason) => {
    const r = carryForwardCompatibility(ref, ref, [target]);
    expect(r.carry).toBe(false);
    if (!r.carry) expect(r.reason).toBe(reason);
  });
  it("CONTROL: a real, matching target still carries", () => {
    expect(carryForwardCompatibility(at(1, "m"), at(1, "m"), [target]).carry).toBe(true);
  });
});
describe("the picker never offers a contract that cannot be recorded against", () => {
  const v1 = offered();
  const v2 = offered({ version: 2 });
  const canRecord = (prof: MachineProfile, catalogue: MachineProfile[]) =>
    validateReading(reading(prof), { catalogue }).ok;
  it.each<[string, MachineProfile[], string[]]>([
    ["ONE entry per model — its current contract", [v1, v2], ["fixture:round2@2"]],
    [
      "NOTHING when the current version is not active, even if an older one is",
      [v1, base({ version: 2 })],
      [],
    ],
    ["CONTROL: a single active version", [v1], ["fixture:round2@1"]],
    [
      "CONTROL: two different models, both",
      [v1, offered({ profileId: "fixture:round2-other" })],
      ["fixture:round2-other@1", "fixture:round2@1"],
    ],
  ])("offers %s, and EVERY entry it offers can be recorded against", (_label, catalogue, expected) => {
    const offeredNow = activeProfiles(catalogue);
    expect(offeredNow.map((p) => `${p.profileId}@${p.version}`).sort()).toEqual(expected);
    for (const prof of offeredNow) {
      expect(
        canRecord(prof, catalogue),
        `${prof.profileId}@${prof.version} was offered but cannot be recorded against`,
      ).toBe(true);
    }
  });
  it("CONTROL: the version it dropped really is unrecordable", () => {
    expect(canRecord(v1, [v1, v2])).toBe(false);
    expect(canRecord(v1, [v1, base({ version: 2 })])).toBe(false);
  });
});
describe("an active profile's own identity must be source-backed", () => {
  it.each<[MachineProfile["verification"], string[]]>([
    ["unverified", ["profile is active but its own identity is unverified"]],
    ["pending-evidence", ["profile is active but its own identity is pending-evidence"]],
    ["manufacturer-documented", []],
    ["device-confirmed", []],
  ])("an active profile whose identity is %s has exactly the problems %o", (verification, expected) => {
    expect(problems([offered({ verification })])).toEqual(expected);
  });
  it("and a BLOCKED profile with a weak identity is fine — it is not offered", () => {
    expect(problems([base({ verification: "unverified" })])).toEqual([]);
  });
});
describe("a hardware step is a reachability constraint", () => {
  const HARD = { min: 0, max: 10, step: 2, class: "hardware-enforced", evidence: "fx" };
  const halves = { min: 0, max: 1, step: 0.5, class: "hardware-enforced", evidence: "fx" };
  const noStep = { min: 0, max: 10, class: "hardware-enforced", evidence: "fx" };
  it.each<[string, boolean, Record<string, unknown>, number[]]>([
    ["an ON-step value inside the bounds", true, HARD, [4, 0, 10]],
    ["an on-step value counted FROM the minimum", true, { ...HARD, min: 1, max: 9 }, [3]],
    ["a value on-step from zero but not from the minimum", false, { ...HARD, min: 1, max: 9 }, [4]],
    ["a DECIMAL step value binary floating point cannot represent", true, { ...halves, step: 0.1 }, [0.3, 0.7]],
    ["an on-step value at decimal scale", true, halves, [0.5, 1]],
    ["an ADVISORY range's off-step value", true, { ...HARD, class: "published-specification" }, [3]],
    [
      "a DISPUTED hardware step's off-step value",
      true,
      { ...HARD, discrepancy: "two manuals disagree about the step" },
      [3],
    ],
    ["a stepless range's value inside the bounds", true, noStep, [3]],
    ["a stepless range's value outside the bounds", false, noStep, [11]],
  ])("%s is accepted: %s", (_label, ok, range, values) => {
    for (const value of values) expect(okAt(withRange(range), value), `${value}`).toBe(ok);
  });
  it.each<[Record<string, unknown>, number, string]>([
    [HARD, 3, "steps of 2"],
    [halves, 0.3, "steps of 0.5"],
  ])("refuses an off-step value between the bounds, naming the step", (range, value, step) => {
    const out = refused(fxRead(withRange(range), num(value)));
    expect(out.code).toBe("outside_hardware_limit");
    expect(out.message, "something other than the step refused it").toContain(step);
  });
});
describe("every contract's own verification is gated, not just some", () => {
  it.each<[string, Partial<MachineProfile>]>([
    ["channel structure is unverified", { channels: fxChannels({ verification: "unverified" }) }],
    [
      "channel structure is pending-evidence",
      { channels: fxChannels({ verification: "pending-evidence" }) },
    ],
    ["fixed frequency is unverified", { frequency: fxFrequency({ verification: "unverified" }) }],
    [
      "fixed frequency is pending-evidence",
      { frequency: fxFrequency({ verification: "pending-evidence" }) },
    ],
    [
      "selectable frequency is unverified",
      { frequency: fxFrequency({ kind: "selectable", mhz: [13.56, 27.12], verification: "unverified" }) },
    ],
  ])("rejects an active profile whose %s", (contract, over) => {
    expect(problems([offered(over)])).toContain(`profile is active but its ${contract}`);
  });
  it("CONTROL: a documented channel structure and frequency qualify", () => {
    const frequency = fxFrequency({ verification: "manufacturer-documented" });
    expect(problems([offered({ channels: fxChannels(), frequency })])).toEqual([]);
  });
  it("CONTROL: a BLOCKED profile's unverified contracts are fine — it is not offered", () => {
    expect(problems([base({ channels: fxChannels({ verification: "unverified" }) })])).toEqual([]);
  });
});
describe("an active profile must offer a mode she can actually use", () => {
  const NO_MODES = "profile is active but carries no modes at all";
  const NONE_USABLE = "profile is active but none of its modes is";
  it("readiness EXPLAINS a profile with no modes instead of just saying no", () => {
    const r = activationReadiness(base({ modes: [] }));
    expect(r.ready).toBe(false);
    expect(
      r.blockers,
      "readiness refused with an empty blocker list, which cannot be acted on",
    ).toContain(NO_MODES);
  });
  it("CONTROL: a profile WITH a documented mode is ready", () => {
    expect(activationReadiness(base())).toEqual({ ready: true, blockers: [] });
  });
  const activeWithModes = (
    ...availabilities: Array<"active" | "blocked" | "legacy-only">
  ): MachineProfile => ({
    ...offered(),
    modes: availabilities.map((availability, i) => fxMode({ key: `m${i}`, availability })),
  });
  it.each<Array<"blocked" | "legacy-only">>([["blocked", "blocked"], ["legacy-only"]])(
    "rejects an active profile whose modes are all %s",
    (...availabilities) => {
      expect(problems([activeWithModes(...availabilities)])).toContain(NONE_USABLE);
    },
  );
  it("CONTROL: one active mode among blocked ones is enough", () => {
    expect(
      problems([activeWithModes("blocked", "active")]).filter((x) =>
        x.includes("none of its modes"),
      ),
    ).toEqual([]);
  });
  it("CONTROL: no modes AT ALL gets the more specific complaint, not both", () => {
    const out = problems([offered({ modes: [] })]);
    expect(out).toContain(NO_MODES);
    expect(out).not.toContain(NONE_USABLE);
  });
});
describe("EVERY offered profile has a mode a reading is accepted against", () => {
  const readAgainst = (prof: MachineProfile, modeKey: string, catalogue: MachineProfile[]) => {
    const text = prof.modes.find((m) => m.key === modeKey)?.fields.find((f) => f.valueKind === "text");
    const numeric = prof.modes.find((m) => m.key === modeKey)?.fields.find((f) => f.valueKind === undefined || f.valueKind === "number");
    const useOwn = !text && numeric && numeric.key !== "current" && !prof.modes.find((m) => m.key === modeKey)?.fields.some((f) => f.key === "current");
    return validateReading(
      reading(prof, {
        modeKey,
        fieldKey: text ? text.key : useOwn ? numeric!.key : "current",
        value: text ? { kind: "text", value: "003i" } : { kind: "value", value: useOwn ? 1 : 1.2 },
      }),
      { catalogue },
    );
  };
  const usable = (catalogue: MachineProfile[]) =>
    activeProfiles(catalogue).every((prof) =>
      prof.modes.some((m) => readAgainst(prof, m.key, catalogue).ok),
    );
  it.each<[string, MachineProfile[]]>([
    ["a plain active profile", [offered()]],
    ["an older version retained beside the current one", [offered(), offered({ version: 2 })]],
    ["the real catalogue", [...MACHINE_CATALOGUE]],
  ])("holds for %s", (_label, catalogue) => {
    expect(usable(catalogue)).toBe(true);
  });
  it("holds when every mode is blocked, because nothing is offered at all", () => {
    const allBlocked: MachineProfile = {
      ...offered(),
      modes: [fxMode({ availability: "blocked" })],
    };
    expect(usable([allBlocked])).toBe(false);
  });
});
describe("a malformed numeric range is an integrity violation", () => {
  const HARD = { class: "hardware-enforced", evidence: "fx" };
  it.each<[Record<string, unknown>, string]>([
    [{ min: 10, max: 2 }, "min 10 exceeds max 2"],
    [{ min: Number.POSITIVE_INFINITY, max: 10 }, "min is not finite"],
    [{ min: 0, max: Number.NaN }, "max is not finite"],
    [{ min: 0, max: 10, step: 0 }, "step 0 is not a positive increment"],
    [{ min: 0, max: 10, step: -2 }, "step -2 is not a positive increment"],
    [{ min: 0, max: 10, step: Number.NaN }, "step NaN is not a positive increment"],
    [{ class: "published-specification", min: 10, max: 2 }, "min 10 exceeds max 2"],
  ])("rejects %o, ADVISORY ranges included", (range, problem) => {
    expect(problems([withRange({ ...HARD, ...range })])).toContain(
      `field m.current range is malformed: ${problem}`,
    );
  });
  it.each([
    { min: 0, max: 10, step: 2 },
    { max: 10 },
    { min: 0 },
    { min: 5, max: 5 },
  ])("CONTROL: a well-formed range %o is clean, including one-sided ones", (range) => {
    expect(problems([withRange({ ...HARD, ...range })])).toEqual([]);
  });
});
describe("a step with no evidenced origin is advisory, not enforced", () => {
  const NO_ORIGIN = { max: 9, step: 2, class: "hardware-enforced", evidence: "fx" };
  const anchored = { ...NO_ORIGIN, min: 1 };
  const whole = (range: Record<string, unknown>) => withRange(range, { decimals: 0 });
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9])(
    "accepts %s on a documented max:9 step:2 control — ADVISORY means no refusal",
    (value) => {
      expect(okAt(whole(NO_ORIGIN), value), `${value} was refused`).toBe(true);
    },
  );
  it("CONTROL: the MAXIMUM is still enforced, so the range is not inert", () => {
    expect(okAt(whole(NO_ORIGIN), 11)).toBe(false);
  });
  it("CONTROL: WITH an evidenced origin the step still refuses", () => {
    expect(okAt(whole(anchored), 3)).toBe(true);
    expect(refused(fxRead(whole(anchored), num(4))).message).toContain("steps of 2 from 1");
  });
});
describe("a BLOCKED mode, or a missing installed option, gates NEW capture only", () => {
  const blockedMode = fxProfile({
    modes: [fxMode({ availability: "blocked" })],
  });
  const gated = offered({ modes: [fxMode({ requiresInstalledOption: "fancy-probe" })] });
  it.each<[string, MachineProfile, string]>([
    ["a BLOCKED mode", blockedMode, "mode_not_offered"],
    ["a mode whose installed option is missing", gated, "mode_requires_installed_option"],
  ])("refuses new capture against %s", (_label, profile, code) => {
    expect(refused(fxRead(profile)).code).toBe(code);
  });
  it.each<[string, MachineProfile, boolean, string[] | undefined]>([
    ["a HISTORICAL reading against a later-blocked mode", blockedMode, true, undefined],
    ["a HISTORICAL reading when the inventory is unavailable", gated, true, undefined],
    ["a HISTORICAL reading after the option was REMOVED", gated, true, ["some-other-option"]],
    ["CONTROL: new capture WITH the option installed", gated, false, ["fancy-probe"]],
  ])("accepts %s", (_label, profile, historical, installedOptions) => {
    expect(fxRead(profile, {}, { allowNonOffered: historical, installedOptions }).ok).toBe(true);
  });
});
describe("readiness assesses the modes being PROPOSED, not every mode", () => {
  const incompleteMode = (key: string, availability: "blocked" | "legacy-only") =>
    fxMode({ key, availability, verification: "unverified" });
  it("a LEGACY-ONLY incomplete mode contributes no blockers", () => {
    const review = activationReadiness(
      base({ modes: [fxMode({ key: "good" }), incompleteMode("old", "legacy-only")] }),
    );
    expect(
      review.blockers.join(" | "),
      "a deliberately retained mode's gaps blocked a verified model",
    ).not.toContain("old");
    expect(review.ready, "the verified mode could not be offered").toBe(true);
  });
  it("preserves a still-incomplete blocked mode beside the proposed active mode", () => {
    const profile = base({ modes: [fxMode({ key: "good" }), incompleteMode("unfinished", "blocked")] });
    const before = structuredClone(profile);
    expect(activationReadiness(profile)).toEqual({ ready: true, blockers: [] });
    expect(profile).toEqual(before);
  });
  it("CONTROL: the same mode BLOCKED is a candidate and does contribute", () => {
    const review = activationReadiness(
      base({ modes: [incompleteMode("under-review", "blocked")] }),
    );
    expect(review.blockers.join(" | ")).toContain("under-review");
    expect(review.ready).toBe(false);
  });
  it("CONTROL: a profile whose only mode is legacy-only has nothing to offer", () => {
    const review = activationReadiness(base({ modes: [incompleteMode("old", "legacy-only")] }));
    expect(review.ready).toBe(false);
    expect(review.blockers).toContain("profile is active but none of its modes is");
  });
});
describe("an unsourced channel count is advisory, never refusing", () => {
  const readChannel = (verification: Channels["verification"], channel: number) => {
    const prof = offered({ channels: fxChannels({ nativeLabel: "Probe", verification }) });
    return fxRead(prof, { channel });
  };
  it.each(["unverified", "pending-evidence"] as const)(
    "ACCEPTS a channel above a %s count, and names the gap",
    (weak) => {
      const out = accepted(readChannel(weak, 7));
      expect(out.notes.map((n) => n.code)).toContain("channel_beyond_unverified_count");
      expect(out.notes.map((n) => n.message).join(" ")).toContain(weak);
      const within = accepted(readChannel(weak, 3));
      expect(within.notes.map((n) => n.code)).not.toContain("channel_beyond_unverified_count");
    },
  );
  it.each<[Channels["verification"], number[]]>([
    ["manufacturer-documented", [7, 0, -1, 1.5]],
    ["device-confirmed", [7, 0, -1, 1.5]],
    ["unverified", [0, -1, 1.5]],
  ])("CONTROL: a %s count still REFUSES an out-of-range or MALFORMED channel", (verification, channels) => {
    for (const channel of channels) {
      expect(refused(readChannel(verification, channel)).code).toBe("channel_out_of_range");
    }
  });
  it("the real GEMM count is pending, as its cited sources require", () => {
    const withChannelStructures = MACHINE_CATALOGUE.filter((p) => p.channels);
    expect(withChannelStructures).toHaveLength(1);
    expect(withChannelStructures[0]!.profileId).toBe("permanence-gemm:gemm-16");
  });
});
describe("an INFERRED precision makes no precision claim", () => {
  const flagged = (over: Partial<Field>, value: number) => {
    const out = fxRead(withField(over), num(value));
    const codes = out.ok ? out.notes.map((n) => String(n.code)) : [String(out.code)];
    return codes.includes("precision_beyond_contract");
  };
  it.each<[Partial<Field>, number, boolean]>([
    [{ unverified: ["decimals"] }, 1.234, false],
    [{ unverified: ["decimals", "editability"] }, 1.234, false],
    [{}, 1.234, true],
    [{ unverified: [] }, 1.234, true],
    [{ unverified: ["editability"] }, 1.234, true],
    [{ unverified: ["decimals"] }, 1.2, false],
    [{}, 1.2, false],
  ])("a 1-decimal field with %o flags %s as beyond contract: %s", (over, value, expected) => {
    expect(flagged(over, value)).toBe(expected);
  });
  it("and the SHIPPED ST 350 and 5HD fields are the real subject", () => {
    for (const id of ["silhouettone:evolution-st-350", "silhouettone:evolution-5hd"]) {
      const prof = profileById(id)!;
      const declared = prof.modes.flatMap((m) =>
        modeFields(m).map(({ field: f }) => f.unverified ?? []),
      );
      expect(
        declared.some((aspects) => aspects.includes("decimals")),
        `${id} no longer declares an unverified precision`,
      ).toBe(true);
    }
  });
});
describe("GEMM source gaps remain visible on historical validation", () => {
  const profile = profileById("permanence-gemm:gemm-16")!;
  const read = (channel: number) =>
    fxRead(profile, { modeKey: "galvanic", channel, ...num(1.234) }, { allowNonOffered: true });
  it("records a channel above the unsourced count with an evidence note, without a precision claim", () => {
    const out = accepted(read(17));
    expect(out.field.unit).toBe("device-display");
    expect(out.notes.map(n => n.code)).toContain("field_evidence_pending");
    expect(out.notes.map(n => n.code)).toContain("channel_beyond_unverified_count");
    expect(out.notes.map(n => String(n.code))).not.toContain("precision_beyond_contract");
  });
  it.each([0, -1, 1.5])("still refuses malformed channel %s", channel => {
    expect(read(channel)).toMatchObject({ ok: false, code: "channel_out_of_range" });
  });
  it("keeps current and count evidence gaps as activation blockers", () => {
    const review = activationReadiness(profile);
    expect(review.ready).toBe(false);
    expect(review.blockers.join(" ")).toContain("current");
    expect(review.blockers.join(" ")).toContain("channel structure");
  });
});
