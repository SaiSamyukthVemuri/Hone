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

const FIXTURE: MachineProfile = {
  profileId: "fixture:bench",
  version: 3,
  family: "Dectro/Apilus",
  manufacturer: "Fixture",
  model: "Bench",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "fixed", mhz: 13.56, verification: "device-confirmed", evidence: ["f"] },
  evidence: [
    {
      id: "f",
      kind: "studio-device-photo",
      consultedOn: "2026-10-11",
      establishes: "A synthetic bench unit used only to exercise refusal paths.",
    },
  ],
  openQuestions: [],
  channels: {
    count: 4,
    nativeLabel: "Channel",
    associationRequired: false,
    supportsDistinctSettingGroups: true,
    verification: "device-confirmed",
    evidence: ["f"],
  },
  modes: [
    {
      key: "bench",
      nativeLabel: "Bench",
      family: "thermolysis",
      availability: "active",
      verification: "device-confirmed",
      evidence: ["f"],
      stages: [],
      fields: [
        {
          key: "hard",
          nativeLabel: "Hard",
          quantity: "intensity",
          unit: "device-display",
          decimals: 1,
          optional: false,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["f"],
          ranges: [
            { max: 10, class: "hardware-enforced", evidence: "f" },
          ],
        },
        {
          key: "published",
          nativeLabel: "Published",
          quantity: "intensity",
          unit: "device-display",
          decimals: 0,
          optional: true,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["f"],
          ranges: [{ max: 5, class: "published-specification", evidence: "f" }],
        },
        {
          key: "disputed",
          nativeLabel: "Disputed",
          quantity: "intensity",
          unit: "device-display",
          decimals: 0,
          optional: true,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["f"],
          ranges: [
            {
              max: 5,
              class: "hardware-enforced",
              evidence: "f",
              discrepancy: "the manual and the specification table disagree",
            },
          ],
        },
        {
          key: "secs",
          nativeLabel: "Seconds",
          quantity: "duration",
          unit: "s",
          decimals: 1,
          optional: true,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["f"],
        },
        {
          key: "computed",
          nativeLabel: "Computed",
          quantity: "energy-display",
          unit: "device-display",
          decimals: 0,
          optional: true,
          expectedSource: "device-computed",
          editable: false,
          verification: "device-confirmed",
          evidence: ["f"],
        },
      ],
    },
  ],
};

const FIXTURE_CATALOGUE = [FIXTURE];
const bench = (over: Record<string, unknown> = {}) => ({
  profileId: "fixture:bench",
  version: 3,
  modeKey: "bench",
  fieldKey: "hard",
  source: "practitioner-entered" as const,
  value: { kind: "value" as const, value: 1 },
  ...over,
});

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
    expect(ue.nativeLabel).not.toBe(ul.nativeLabel);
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
  it("keeps slow thermolysis and snap readings separate", () => {
    const mode = findMode(profileById("dectro-apilus:xcell")!, "multiplex")!;
    expect(mode.stages.map((s) => s.key)).toEqual(["slow_thermolysis", "snap"]);

    const byStage = modeFields(mode).filter((f) => f.stageKey !== null);
    expect(byStage.filter(({ field }) => field.quantity === "duration")).toHaveLength(2);
    expect(byStage.filter(({ field }) => field.quantity === "intensity")).toHaveLength(2);
    expect(findField(mode, "snap_count", "snap")).toBeTruthy();
  });

  it("a stage field is not reachable at mode level or from the wrong stage", () => {
    const mode = findMode(profileById("dectro-apilus:xcell")!, "multiplex")!;
    expect(findField(mode, "snap_duration", null)).toBeUndefined();
    expect(findField(mode, "snap_duration", "slow_thermolysis")).toBeUndefined();
    expect(findField(mode, "snap_duration", "snap")).toBeTruthy();
  });

  it("MultiBlend keeps its separately displayed final component", () => {
    const mode = findMode(profileById("dectro-apilus:xcell")!, "multiblend")!;
    expect(mode.stages.map((s) => s.key)).toEqual(["final_component"]);
  });
});

describe("GEMM channel semantics", () => {
  const gemm = () => profileById("permanence-gemm:gemm-16")!;

  it("saves a setup without sixteen mandatory rows", () => {
    expect(gemm().channels!.associationRequired).toBe(false);
  });

  it("preserves two different settings groups when probes differ", () => {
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
  it("returns a value beyond a PUBLISHED range exactly as submitted", () => {
    const r = validateReading(
      bench({ fieldKey: "published", value: { kind: "value", value: 9 } }),
      { catalogue: FIXTURE_CATALOGUE },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.recorded).toEqual({ kind: "value", value: 9 });
    expect(r.notes.map((n) => n.code)).toContain("outside_published_specification");
  });

  it("a DISPUTED hardware range never refuses, however it is classified", () => {
    const r = validateReading(
      bench({ fieldKey: "disputed", value: { kind: "value", value: 99 } }),
      { catalogue: FIXTURE_CATALOGUE },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.recorded).toEqual({ kind: "value", value: 99 });
    expect(r.notes.map((n) => n.code)).toContain("documentation_discrepancy");
  });

  it("REFUSES precision finer than the contract, rather than promising to keep it", () => {
    const r = validateReading(
      bench({ fieldKey: "secs", value: { kind: "value", value: 1.234 } }),
      { catalogue: FIXTURE_CATALOGUE },
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe("precision_beyond_contract");
    expect(r.message).toContain("1.234");
    expect(r.message).toMatch(/not rounded for you/i);
  });

  it("accepts a value AT the contract's precision, so the refusal is not a ban on decimals", () => {
    const r = validateReading(
      bench({ fieldKey: "secs", value: { kind: "value", value: 1.2 } }),
      { catalogue: FIXTURE_CATALOGUE },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.recorded).toEqual({ kind: "value", value: 1.2 });
  });

  it("treats a recorded zero as a value, not an absence", () => {
    const r = validateReading(
      bench({ fieldKey: "secs", value: { kind: "value", value: 0 } }),
      { catalogue: FIXTURE_CATALOGUE },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.recorded).toEqual({ kind: "value", value: 0 });
    expect(r.notes.map((n) => n.code)).not.toContain("precision_beyond_contract");
  });

  it("keeps the three absences distinct", () => {
    const notRecorded = validateReading(
      bench({ fieldKey: "secs", value: { kind: "absent", reason: "not-recorded" } }),
      { catalogue: FIXTURE_CATALOGUE },
    );
    expect(notRecorded.ok).toBe(true);
    if (notRecorded.ok) {
      expect(notRecorded.recorded).toEqual({ kind: "absent", reason: "not-recorded" });
      expect(notRecorded.notes).toEqual([]);
    }

    const notApplicable = validateReading(
      bench({ fieldKey: "secs", value: { kind: "absent", reason: "not-applicable" } }),
      { catalogue: FIXTURE_CATALOGUE },
    );
    expect(notApplicable.ok).toBe(true);
    if (notApplicable.ok) {
      expect(notApplicable.notes.map((n) => n.code)).toContain(
        "absence_reason_contradicts_contract",
      );
    }
  });

  it("flags a provenance mismatch without discarding the reading", () => {
    const r = validateReading(
      bench({
        fieldKey: "computed",
        source: "practitioner-entered",
        value: { kind: "value", value: 4 },
      }),
      { catalogue: FIXTURE_CATALOGUE },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.notes.map((n) => n.code)).toContain("provenance_mismatch");
  });
});

describe("validation refuses exactly what it should", () => {
  it("refuses a verified hardware limit", () => {
    const r = validateReading(
      bench({ fieldKey: "hard", value: { kind: "value", value: 11 } }),
      { catalogue: FIXTURE_CATALOGUE },
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe("outside_hardware_limit");
  });

  it("accepts the same field at its limit", () => {
    const r = validateReading(
      bench({ fieldKey: "hard", value: { kind: "value", value: 10 } }),
      { catalogue: FIXTURE_CATALOGUE },
    );
    expect(r.ok).toBe(true);
  });

  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("refuses malformed input: %s", (_label, value) => {
    const r = validateReading(bench({ fieldKey: "secs", value: { kind: "value", value } }), {
      catalogue: FIXTURE_CATALOGUE,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("malformed_value");
  });

  it("refuses a negative duration as malformed, not as a bound", () => {
    const r = validateReading(
      bench({ fieldKey: "secs", value: { kind: "value", value: -1 } }),
      { catalogue: FIXTURE_CATALOGUE },
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("malformed_value");
      expect(r.message).toMatch(/not a documented bound/i);
    }
  });

  it("refuses a field borrowed from another mode or machine", () => {
    const wrongMode = validateReading(bench({ fieldKey: "ue" }), {
      catalogue: FIXTURE_CATALOGUE,
    });
    expect(wrongMode.ok).toBe(false);
    if (!wrongMode.ok) expect(wrongMode.code).toBe("unknown_field");

    const wrongProfile = validateReading(
      bench({ profileId: "silhouettone:st-250", version: 1 }),
      { catalogue: MACHINE_CATALOGUE, allowNonOffered: true },
    );
    expect(wrongProfile.ok).toBe(false);
    if (!wrongProfile.ok) expect(wrongProfile.code).toBe("unknown_mode");
  });

  it("refuses an unknown profile rather than guessing a family default", () => {
    const r = validateReading(bench({ profileId: "acme:whatever" }), {
      catalogue: FIXTURE_CATALOGUE,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("unknown_profile");
  });

  it("refuses new capture against a blocked profile, but allows historical re-read", () => {
    const capture = validateReading({
      profileId: "silhouettone:evolution-st-350",
      version: 1,
      modeKey: "native",
      fieldKey: "ul",
      source: "machine-displayed",
      value: { kind: "value", value: 12 },
    });
    expect(capture.ok).toBe(false);
    if (!capture.ok) expect(capture.code).toBe("profile_not_offered");

    const historical = validateReading(
      {
        profileId: "silhouettone:evolution-st-350",
        version: 1,
        modeKey: "native",
        fieldKey: "ul",
        source: "machine-displayed",
        value: { kind: "value", value: 12 },
      },
      { allowNonOffered: true },
    );
    expect(historical.ok).toBe(true);
    if (historical.ok) expect(historical.recorded).toEqual({ kind: "value", value: 12 });
  });

  it("refuses a stale contract version", () => {
    const r = validateReading(bench({ version: 2 }), { catalogue: FIXTURE_CATALOGUE });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("stale_profile_version");
  });

  it("refuses a channel on a machine that has none, and an out-of-range one", () => {
    const noChannels = validateReading(
      {
        profileId: "dectro-apilus:xcell",
        version: 1,
        modeKey: "multiplex",
        stageKey: "snap",
        fieldKey: "snap_count",
        source: "practitioner-entered",
        value: { kind: "value", value: 2 },
        channel: 1,
      },
      { allowNonOffered: true },
    );
    expect(noChannels.ok).toBe(false);
    if (!noChannels.ok) {
      expect(noChannels.code).toBe("channel_not_supported");
      expect(noChannels.message).toMatch(/probe-holder outlet is not a channel/i);
    }

    const tooHigh = validateReading(bench({ fieldKey: "secs", channel: 5 }), {
      catalogue: FIXTURE_CATALOGUE,
    });
    expect(tooHigh.ok).toBe(false);
    if (!tooHigh.ok) expect(tooHigh.code).toBe("channel_out_of_range");
  });

  it("surfaces a pending-evidence field as a note on an otherwise valid reading", () => {
    const r = validateReading(
      {
        profileId: "permanence-gemm:gemm-16",
        version: 1,
        modeKey: "galvanic",
        fieldKey: "duration",
        source: "practitioner-entered",
        value: { kind: "value", value: 300 },
      },
      { allowNonOffered: true },
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.notes.map((n) => n.code)).toContain("field_evidence_pending");
  });
});

describe("carry-forward is a proposal that clears on incompatibility", () => {
  const at = (profileId: string, version: number, modeKey: string) => ({
    profileId,
    version,
    modeKey,
  });

  it("carries within the same profile, version and mode", () => {
    expect(
      carryForwardCompatibility(
        at("dectro-apilus:xcell", 1, "multiplex"),
        at("dectro-apilus:xcell", 1, "multiplex"),
      ),
    ).toEqual({ carry: true });
  });

  it("clears on a different machine", () => {
    const r = carryForwardCompatibility(
      at("dectro-apilus:xcell", 1, "multiplex"),
      at("silhouettone:evolution-st-350", 1, "native"),
    );
    expect(r.carry).toBe(false);
    if (!r.carry) expect(r.reason).toBe("profile");
  });

  it("clears on a mode change", () => {
    const r = carryForwardCompatibility(
      at("dectro-apilus:xcell", 1, "multiplex"),
      at("dectro-apilus:xcell", 1, "multiblend"),
    );
    expect(r.carry).toBe(false);
    if (!r.carry) expect(r.reason).toBe("mode");
  });

  it("clears on a contract version change rather than converting units", () => {
    const r = carryForwardCompatibility(
      at("dectro-apilus:xcell", 1, "multiplex"),
      at("dectro-apilus:xcell", 2, "multiplex"),
    );
    expect(r.carry).toBe(false);
    if (!r.carry) {
      expect(r.reason).toBe("version");
      expect(r.message).toMatch(/stay on their own version untouched/i);
    }
  });

  it("deciding not to carry forward changes no historical value", () => {
    const before = JSON.stringify(MACHINE_CATALOGUE);
    carryForwardCompatibility(
      at("dectro-apilus:xcell", 1, "multiplex"),
      at("permanence-gemm:gemm-16", 1, "galvanic"),
    );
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

  it("ST 350 — the closest candidate — is NOT ready, and says exactly why", () => {
    const review = activationReadiness(profileById("silhouettone:evolution-st-350")!);
    expect(review.ready).toBe(false);

    const all = review.blockers.join(" | ");
    for (const key of ["time", "hf_percent", "galvanic_ma", "ul"]) {
      expect(all, `${key} should be held`).toContain(key);
    }
    expect(
      profileById("silhouettone:evolution-st-350")!.modes[0]!.fields.every(
        (f) => f.optional || (f.unverified ?? []).length > 0,
      ),
      "every required ST 350 field should declare its evidence gap",
    ).toBe(true);
    expect(all).toMatch(/its own identity is pending-evidence/);
  });

  it("5HD carries the identical gap, found in the same review", () => {
    const review = activationReadiness(profileById("silhouettone:evolution-5hd")!);
    expect(review.ready).toBe(false);
    const all = review.blockers.join(" | ");
    for (const key of ["t", "ue"]) expect(all).toContain(key);
    expect(all).toMatch(/its own identity is pending-evidence/);
  });

  it("a profile with no modes at all is never 'ready' by vacuous default", () => {
    const review = activationReadiness(profileById("silhouettone:st-250")!);
    expect(review.ready).toBe(false);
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

  it("every open question blocks a field that actually exists, or everything", () => {
    expect(
      catalogueIntegrity(MACHINE_CATALOGUE)
        .filter((v) => v.problem.includes("blocks"))
        .map((v) => `${v.profileId}: ${v.problem}`),
    ).toEqual([]);
  });
});

describe("the integrity guard rejects a question that holds nothing", () => {
  const base = (): MachineProfile => ({
    profileId: "fixture:blockers",
    version: 1,
    family: "Silhouet-Tone",
    manufacturer: "Fixture",
    model: "Blockers",
    availability: "blocked",
    availabilityReason: "a fixture, never offered",
    verification: "device-confirmed",
    frequency: { kind: "not-applicable" },
    evidence: [
      {
        id: "fx",
        kind: "studio-device-photo",
        consultedOn: "2026-10-18",
        establishes: "Nothing about a real machine.",
      },
    ],
    openQuestions: [],
    modes: [
      {
        key: "m",
        nativeLabel: "M",
        family: "thermolysis",
        availability: "blocked",
        verification: "device-confirmed",
        evidence: ["fx"],
        stages: [
          {
            key: "st",
            nativeLabel: "St",
            fields: [
              {
                key: "staged",
                nativeLabel: "Staged",
                quantity: "duration",
                unit: "s",
                decimals: 1,
                optional: false,
                expectedSource: "practitioner-entered",
                editable: true,
                verification: "device-confirmed",
                evidence: ["fx"],
              },
            ],
          },
        ],
        fields: [
          {
            key: "duration",
            nativeLabel: "Duration",
            quantity: "duration",
            unit: "s",
            decimals: 1,
            optional: false,
            expectedSource: "practitioner-entered",
            editable: true,
            verification: "device-confirmed",
            evidence: ["fx"],
          },
        ],
      },
    ],
  });

  const withBlocks = (...blocks: string[]): MachineProfile => ({
    ...base(),
    openQuestions: [
      { id: "q1", question: "?", resolvedBy: "a manual page", blocks },
    ],
  });

  const problems = (p: MachineProfile) =>
    catalogueIntegrity([p]).map((v) => v.problem);

  it("rejects a MISSPELLED QUALIFIER even when the bare field exists", () => {
    expect(problems(withBlocks("wrong-mode.duration"))).toContain(
      "open question 'q1' blocks 'wrong-mode.duration', which names no field, mode.field, stage.field or profile-level sentinel",
    );
  });

  it("rejects a misspelled profile-level sentinel", () => {
    expect(
      problems(withBlocks("@frequncy")).some((x) => x.includes("@frequncy")),
      "an '@'-prefixed typo was treated as a valid profile-level target",
    ).toBe(true);
  });

  it("rejects a question that blocks nothing at all", () => {
    expect(problems(withBlocks())).toContain(
      "open question 'q1' blocks nothing at all",
    );
  });

  it("CONTROL: each of the four legitimate target shapes is accepted", () => {
    for (const target of ["duration", "m.duration", "st.staged", "*"]) {
      expect(
        problems(withBlocks(target)).filter((x) => x.includes("blocks")),
        `the legitimate target '${target}' was rejected`,
      ).toEqual([]);
    }
  });

  it("CONTROL: the base fixture is otherwise clean, so nothing above passes by accident", () => {
    expect(problems(base())).toEqual([]);
  });
});

describe("a repeated structural key is an integrity violation, not array order", () => {
  const base = (): MachineProfile => ({
    profileId: "fixture:dupes",
    version: 1,
    family: "Silhouet-Tone",
    manufacturer: "Fixture",
    model: "Dupes",
    availability: "blocked",
    availabilityReason: "a fixture, never offered",
    verification: "device-confirmed",
    frequency: { kind: "not-applicable" },
    evidence: [
      {
        id: "fx",
        kind: "studio-device-photo",
        consultedOn: "2026-10-18",
        establishes: "Nothing about a real machine.",
      },
    ],
    openQuestions: [],
    modes: [],
  });

  const field = (key: string) => ({
    key,
    nativeLabel: key,
    quantity: "duration" as const,
    unit: "s" as const,
    decimals: 1,
    optional: false,
    expectedSource: "practitioner-entered" as const,
    editable: true,
    verification: "device-confirmed" as const,
    evidence: ["fx"],
  });

  const mode = (key: string, fields: string[], stages: Array<[string, string[]]> = []) => ({
    key,
    nativeLabel: key,
    family: "thermolysis" as const,
    availability: "blocked" as const,
    verification: "device-confirmed" as const,
    evidence: ["fx"],
    fields: fields.map(field),
    stages: stages.map(([sk, fs]) => ({
      key: sk,
      nativeLabel: sk,
      fields: fs.map(field),
    })),
  });

  const problems = (modes: MachineProfile["modes"]) =>
    catalogueIntegrity([{ ...base(), modes }]).map((v) => v.problem);

  it("catches a repeated MODE key", () => {
    expect(problems([mode("m", ["a"]), mode("m", ["b"])])).toContain(
      "duplicate mode key 'm'",
    );
  });

  it("catches a repeated STAGE key within one mode", () => {
    expect(
      problems([mode("m", ["a"], [["st", ["x"]], ["st", ["y"]]])]),
    ).toContain("mode m has duplicate stage key 'st'");
  });

  it("catches a repeated FIELD key at mode level", () => {
    expect(problems([mode("m", ["a", "a"])])).toContain(
      "mode m has duplicate field key 'a'",
    );
  });

  it("catches a repeated FIELD key within one stage", () => {
    expect(problems([mode("m", ["a"], [["st", ["x", "x"]]])])).toContain(
      "mode m stage st has duplicate field key 'x'",
    );
  });

  it("CONTROL: the SAME field key in two different stages is legitimate", () => {
    expect(
      problems([mode("m", [], [["slow", ["duration"]], ["snap", ["duration"]]])]),
    ).toEqual([]);
  });

  it("CONTROL: the same mode key in two different PROFILES is legitimate", () => {
    expect(
      catalogueIntegrity([
        { ...base(), modes: [mode("native", ["a"])] },
        { ...base(), profileId: "fixture:dupes-2", modes: [mode("native", ["a"])] },
      ]).map((v) => v.problem),
    ).toEqual([]);
  });
});

describe("evidence is validated everywhere it is cited, not only on fields", () => {
  const base = (): MachineProfile => ({
    profileId: "fixture:evidence",
    version: 1,
    family: "Silhouet-Tone",
    manufacturer: "Fixture",
    model: "Evidence",
    availability: "blocked",
    availabilityReason: "a fixture, never offered",
    verification: "device-confirmed",
    frequency: { kind: "not-applicable" },
    evidence: [
      {
        id: "fx",
        kind: "studio-device-photo",
        consultedOn: "2026-10-18",
        establishes: "Nothing about a real machine.",
      },
    ],
    openQuestions: [],
    modes: [
      {
        key: "m",
        nativeLabel: "M",
        family: "thermolysis",
        availability: "blocked",
        verification: "device-confirmed",
        evidence: ["fx"],
        stages: [],
        fields: [
          {
            key: "d",
            nativeLabel: "D",
            quantity: "duration",
            unit: "s",
            decimals: 1,
            optional: false,
            expectedSource: "practitioner-entered",
            editable: true,
            verification: "device-confirmed",
            evidence: ["fx"],
          },
        ],
      },
    ],
  });

  const problems = (over: Partial<MachineProfile>) =>
    catalogueIntegrity([{ ...base(), ...over }]).map((v) => v.problem);

  it("catches a MODE citing evidence the profile does not carry", () => {
    const b = base();
    expect(
      problems({ modes: [{ ...b.modes[0]!, evidence: ["nope"] }] }),
    ).toContain("mode m cites unknown evidence 'nope'");
  });

  it("catches a MODE citing no evidence at all", () => {
    const b = base();
    expect(problems({ modes: [{ ...b.modes[0]!, evidence: [] }] })).toContain(
      "mode m cites no evidence at all",
    );
  });

  it("catches a CHANNEL STRUCTURE citing unknown evidence", () => {
    expect(
      problems({
        channels: {
          count: 2,
          nativeLabel: "Channel",
          associationRequired: false,
          supportsDistinctSettingGroups: false,
          verification: "device-confirmed",
          evidence: ["nope"],
        },
      }),
    ).toContain("channel structure cites unknown evidence 'nope'");
  });

  it("catches a FIXED FREQUENCY citing unknown evidence", () => {
    expect(
      problems({
        frequency: {
          kind: "fixed",
          mhz: 13.56,
          verification: "device-confirmed",
          evidence: ["nope"],
        },
      }),
    ).toContain("frequency (fixed) cites unknown evidence 'nope'");
  });

  it("catches a SELECTABLE FREQUENCY citing nothing at all", () => {
    expect(
      problems({
        frequency: {
          kind: "selectable",
          mhz: [13.56, 27.12],
          verification: "device-confirmed",
          evidence: [],
        },
      }),
    ).toContain("frequency (selectable) cites no evidence at all");
  });

  it("CONTROL: a not-applicable frequency cites nothing and that is correct", () => {
    expect(problems({})).toEqual([]);
  });
});

describe("the two new gate limbs bite", () => {
  const perfect = (): MachineProfile => ({
    profileId: "fixture:perfect",
    version: 1,
    family: "Silhouet-Tone",
    manufacturer: "Fixture",
    model: "Perfect",
    availability: "active",
    verification: "device-confirmed",
    frequency: { kind: "not-applicable" },
    evidence: [
      {
        id: "p",
        kind: "studio-device-photo",
        consultedOn: "2026-10-12",
        establishes: "A synthetic fully evidenced unit.",
      },
    ],
    openQuestions: [],
    modes: [
      {
        key: "m",
        nativeLabel: "M",
        family: "thermolysis",
        availability: "active",
        verification: "device-confirmed",
        evidence: ["p"],
        stages: [],
        fields: [
          {
            key: "f",
            nativeLabel: "F",
            quantity: "duration",
            unit: "s",
            decimals: 1,
            optional: false,
            expectedSource: "practitioner-entered",
            editable: true,
            verification: "device-confirmed",
            evidence: ["p"],
          },
        ],
      },
    ],
  });

  it("the control passes, so the limbs below are not passing by accident", () => {
    expect(catalogueIntegrity([perfect()])).toEqual([]);
    expect(activationReadiness(perfect()).ready).toBe(true);
  });

  it("an unverified ASPECT on a required field blocks activation", () => {
    const p = perfect();
    p.modes[0]!.fields[0]!.unverified = ["decimals"];
    const problems = catalogueIntegrity([p]).map((v) => v.problem).join(" ");
    expect(problems).toContain("missing evidence for its decimals");
  });

  it("an unverified aspect on an OPTIONAL field does not block", () => {
    const p = perfect();
    p.modes[0]!.fields[0]!.optional = true;
    p.modes[0]!.fields[0]!.unverified = ["decimals"];
    expect(catalogueIntegrity([p])).toEqual([]);
  });

  it("a mode whose own identity is unverified blocks activation", () => {
    const p = perfect();
    p.modes[0]!.verification = "pending-evidence";
    const problems = catalogueIntegrity([p]).map((v) => v.problem).join(" ");
    expect(problems).toContain("its own identity is pending-evidence");
  });
});

describe("a reading validates against the version it was CAPTURED under", () => {
  const V1: MachineProfile = {
    profileId: "fixture:versioned",
    version: 1,
    family: "Dectro/Apilus",
    manufacturer: "Fixture",
    model: "Versioned",
    availability: "active",
    verification: "device-confirmed",
    frequency: { kind: "not-applicable" },
    evidence: [
      {
        id: "fx",
        kind: "studio-device-photo",
        consultedOn: "2026-10-17",
        establishes: "Nothing about a real machine; it carries two versions.",
      },
    ],
    openQuestions: [],
    modes: [
      {
        key: "m",
        nativeLabel: "M",
        family: "thermolysis",
        availability: "active",
        verification: "device-confirmed",
        evidence: ["fx"],
        stages: [],
        fields: [
          {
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
          },
        ],
      },
    ],
  };

  const V2: MachineProfile = {
    ...V1,
    version: 2,
    modes: [
      {
        ...V1.modes[0]!,
        fields: [{ ...V1.modes[0]!.fields[0]!, decimals: 2 }],
      },
    ],
  };

  const BOTH = [V1, V2];

  const read = (version: number, value: number, historical = false) =>
    validateReading(
      {
        profileId: "fixture:versioned",
        version,
        modeKey: "m",
        fieldKey: "current",
        source: "practitioner-entered",
        value: { kind: "value", value },
      },
      { catalogue: BOTH, allowNonOffered: historical },
    );

  it("renders a HISTORICAL v1 reading while the catalogue also carries v2", () => {
    const out = read(1, 1.2, true);
    expect(out.ok, "a historical v1 reading was refused against a catalogue holding v1").toBe(
      true,
    );
  });

  it("validates it against v1's precision, not v2's", () => {
    const v1 = read(1, 1.25, true);
    expect(v1.ok, "1.25 is beyond v1's 1-decimal contract").toBe(false);
    if (v1.ok) throw new Error("expected a refusal");
    expect(
      v1.code,
      "v1's 1-decimal contract was not the one applied",
    ).toBe("precision_beyond_contract");

    expect(
      read(2, 1.25).ok,
      "v2 allows 2 decimals and must accept 1.25",
    ).toBe(true);
  });

  it("REFUSES NEW CAPTURE against a superseded version, naming both", () => {
    const out = read(1, 1.2);
    expect(out.ok, "new capture was accepted against the superseded v1").toBe(
      false,
    );
    if (out.ok) throw new Error("expected a refusal");
    expect(out.code).toBe("superseded_profile_version");
    expect(out.message).toContain("version 2");
  });

  it("CONTROL: new capture against the CURRENT version is accepted", () => {
    expect(read(2, 1.2).ok).toBe(true);
  });

  it("CONTROL: with only v1 in the catalogue, v1 IS current and new capture works", () => {
    const only = validateReading(
      {
        profileId: "fixture:versioned",
        version: 1,
        modeKey: "m",
        fieldKey: "current",
        source: "practitioner-entered",
        value: { kind: "value", value: 1.2 },
      },
      { catalogue: [V1] },
    );
    expect(only.ok).toBe(true);
  });

  it("two versions of one id are NOT an integrity duplicate", () => {
    expect(
      catalogueIntegrity(BOTH).filter((v) => v.problem.includes("duplicate")),
      "keeping v1 beside v2 was reported as a duplicate, which is what forced the replacement",
    ).toEqual([]);
  });

  it("but two entries at the SAME version still are", () => {
    expect(
      catalogueIntegrity([V1, { ...V1 }]).map((v) => v.problem),
    ).toContain("duplicate profileId at version 1");
  });

  it("a version the catalogue does not carry is refused, and says which it has", () => {
    const out = read(99, 1.2);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.code).toBe("stale_profile_version");
      expect(out.message).toMatch(/no contract for version 99/i);
    }
  });

  it("an unknown model is still a different refusal from an unknown version", () => {
    const out = validateReading(
      {
        profileId: "fixture:nope",
        version: 1,
        modeKey: "m",
        fieldKey: "current",
        source: "practitioner-entered",
        value: { kind: "value", value: 1 },
      },
      { catalogue: BOTH },
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe("unknown_profile");
  });

  it("profileById resolves the CURRENT version, explicitly", () => {
    expect(profileById("fixture:versioned", BOTH)!.version).toBe(2);
    expect(profileById("fixture:versioned", [V2, V1])!.version).toBe(2);
    expect(profileAtVersion("fixture:versioned", 1, BOTH)!.version).toBe(1);
  });
});

const FX_EVIDENCE = [
  {
    id: "fx",
    kind: "studio-device-photo" as const,
    consultedOn: "2026-10-17",
    establishes: "Nothing about a real machine.",
  },
];

function fxField(over: Record<string, unknown> = {}) {
  return {
    key: "current",
    nativeLabel: "Current",
    quantity: "current" as const,
    unit: "mA" as const,
    decimals: 1,
    optional: false,
    expectedSource: "practitioner-entered" as const,
    editable: true,
    verification: "device-confirmed" as const,
    evidence: ["fx"],
    ...over,
  };
}

function fxProfile(over: Record<string, unknown> = {}): MachineProfile {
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
    modes: [
      {
        key: "m",
        nativeLabel: "M",
        family: "thermolysis",
        availability: "active",
        verification: "device-confirmed",
        evidence: ["fx"],
        stages: [],
        fields: [fxField()],
      },
    ],
    ...over,
  } as MachineProfile;
}

const fxRead = (profile: MachineProfile, over: Record<string, unknown> = {}) =>
  validateReading(
    {
      profileId: profile.profileId,
      version: profile.version,
      modeKey: "m",
      fieldKey: "current",
      source: "practitioner-entered",
      value: { kind: "value", value: 1.2 },
      ...over,
    } as never,
    { catalogue: [profile] },
  );

describe("a BLOCKED mode is not offered for new capture", () => {
  const blockedMode = fxProfile({
    modes: [
      {
        key: "m",
        nativeLabel: "M",
        family: "thermolysis",
        availability: "blocked",
        availabilityReason: "units unconfirmed",
        verification: "device-confirmed",
        evidence: ["fx"],
        stages: [],
        fields: [fxField()],
      },
    ],
  });

  it("is refused", () => {
    const out = fxRead(blockedMode);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe("mode_not_offered");
  });

  it("but a HISTORICAL reading against it still renders", () => {
    const out = validateReading(
      {
        profileId: "fixture:rules",
        version: 1,
        modeKey: "m",
        fieldKey: "current",
        source: "practitioner-entered",
        value: { kind: "value", value: 1.2 },
      },
      { catalogue: [blockedMode], allowNonOffered: true },
    );
    expect(out.ok, "a historical reading was invalidated by a later block").toBe(
      true,
    );
  });
});

describe("a MANDATORY channel association cannot be omitted", () => {
  const needsChannel = fxProfile({
    channels: {
      count: 4,
      nativeLabel: "Channel",
      associationRequired: true,
      supportsDistinctSettingGroups: true,
      verification: "device-confirmed",
      evidence: ["fx"],
    },
  });

  it("is refused when no channel is given", () => {
    const out = fxRead(needsChannel);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe("channel_required");
  });

  it("is accepted when one is", () => {
    expect(fxRead(needsChannel, { channel: 2 }).ok).toBe(true);
  });

  it("CONTROL: a profile that does NOT require it is unaffected", () => {
    const optional = fxProfile({
      channels: {
        count: 4,
        nativeLabel: "Channel",
        associationRequired: false,
        supportsDistinctSettingGroups: true,
        verification: "device-confirmed",
        evidence: ["fx"],
      },
    });
    expect(fxRead(optional).ok).toBe(true);
  });

  it("CONTROL: an ABSENT reading is not forced to name a channel", () => {
    const out = fxRead(needsChannel, {
      value: { kind: "absent", reason: "not-recorded" },
    });
    expect(out.ok).toBe(true);
  });
});

describe('the "@frequency" blocker holds activation', () => {
  const heldFrequency = fxProfile({
    frequency: { kind: "unverified", note: "sources conflict" },
    openQuestions: [
      {
        id: "freq",
        question: "Which RF frequency applies to this unit?",
        resolvedBy: "A settings-screen photograph.",
        blocks: ["@frequency"],
      },
    ],
  });

  it("an ACTIVE profile with a held frequency is an integrity violation", () => {
    expect(
      catalogueIntegrity([heldFrequency]).map((v) => v.problem),
    ).toContain(
      "profile is active while an open question holds its frequency contract",
    );
  });

  it("CONTROL: the same question on a BLOCKED profile is fine", () => {
    const blocked = fxProfile({
      availability: "blocked",
      availabilityReason: "frequency unresolved",
      frequency: { kind: "unverified", note: "sources conflict" },
      openQuestions: heldFrequency.openQuestions,
      modes: [
        {
          ...fxProfile().modes[0]!,
          availability: "blocked",
          availabilityReason: "frequency unresolved",
        },
      ],
    });
    expect(
      catalogueIntegrity([blocked]).map((v) => v.problem),
    ).not.toContain(
      "profile is active while an open question holds its frequency contract",
    );
  });

  it("CONTROL: an active profile with no blockers is still clean", () => {
    expect(catalogueIntegrity([fxProfile()])).toEqual([]);
  });
});

describe("carry-forward verifies the target against the catalogue", () => {
  const target = fxProfile();
  const at = (version: number, modeKey: string) => ({
    profileId: "fixture:rules",
    version,
    modeKey,
  });

  it("refuses a version the catalogue has never heard of", () => {
    const r = carryForwardCompatibility(at(99, "m"), at(99, "m"), [target]);
    expect(r.carry).toBe(false);
    if (!r.carry) expect(r.reason).toBe("version");
  });

  it("refuses a mode that does not exist on the model", () => {
    const r = carryForwardCompatibility(
      at(1, "missing"),
      at(1, "missing"),
      [target],
    );
    expect(r.carry).toBe(false);
    if (!r.carry) expect(r.reason).toBe("mode");
  });

  it("CONTROL: a real, matching target still carries", () => {
    expect(carryForwardCompatibility(at(1, "m"), at(1, "m"), [target]).carry).toBe(
      true,
    );
  });
});

function base(over: Partial<MachineProfile> = {}): MachineProfile {
  return {
    profileId: "fixture:round2",
    version: 1,
    family: "Silhouet-Tone",
    manufacturer: "Fixture",
    model: "Round2",
    availability: "blocked",
    availabilityReason: "a fixture, never offered",
    verification: "device-confirmed",
    frequency: { kind: "not-applicable" },
    evidence: [
      {
        id: "fx",
        kind: "studio-device-photo",
        consultedOn: "2026-10-18",
        establishes: "Nothing about a real machine.",
      },
    ],
    openQuestions: [],
    modes: [
      {
        key: "m",
        nativeLabel: "M",
        family: "thermolysis",
        availability: "blocked",
        verification: "device-confirmed",
        evidence: ["fx"],
        stages: [],
        fields: [
          {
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
          },
        ],
      },
    ],
    ...over,
  };
}

const offered = (over: Partial<MachineProfile> = {}): MachineProfile => {
  const b = base(over);
  return {
    ...b,
    availability: "active",
    availabilityReason: undefined,
    modes: b.modes.map((m) => ({
      ...m,
      availability: "active" as const,
      availabilityReason: undefined,
    })),
  };
};

const problems = (ps: MachineProfile[]) =>
  catalogueIntegrity(ps).map((v) => v.problem);

describe("the picker never offers a contract that cannot be recorded against", () => {
  const v1 = offered();
  const v2 = offered({ version: 2 });

  const canRecord = (prof: MachineProfile, catalogue: MachineProfile[]) =>
    validateReading(
      {
        profileId: prof.profileId,
        version: prof.version,
        modeKey: "m",
        fieldKey: "current",
        source: "practitioner-entered",
        value: { kind: "value", value: 1.2 },
      },
      { catalogue },
    ).ok;

  it("offers ONE entry per model — its current contract", () => {
    const offeredNow = activeProfiles([v1, v2]);
    expect(offeredNow.map((p) => p.version)).toEqual([2]);
  });

  it("and EVERY entry it offers can actually be recorded against", () => {
    const catalogue = [v1, v2];
    for (const prof of activeProfiles(catalogue)) {
      expect(
        canRecord(prof, catalogue),
        `${prof.profileId}@${prof.version} was offered but cannot be recorded against`,
      ).toBe(true);
    }
  });

  it("CONTROL: the version it dropped really is unrecordable", () => {
    expect(canRecord(v1, [v1, v2])).toBe(false);
  });

  it("offers NOTHING when the current version is not active, even if an older one is", () => {
    const blockedV2 = base({ version: 2 });
    expect(activeProfiles([v1, blockedV2])).toEqual([]);
    expect(canRecord(v1, [v1, blockedV2])).toBe(false);
  });

  it("CONTROL: a single active version is still offered", () => {
    expect(activeProfiles([v1]).map((p) => p.version)).toEqual([1]);
    expect(canRecord(v1, [v1])).toBe(true);
  });

  it("CONTROL: two different models are both offered", () => {
    const other = offered({ profileId: "fixture:round2-other" });
    expect(activeProfiles([v1, other]).map((p) => p.profileId).sort()).toEqual([
      "fixture:round2",
      "fixture:round2-other",
    ]);
  });
});

describe("an active profile's own identity must be source-backed", () => {
  for (const weak of ["unverified", "pending-evidence"] as const) {
    it(`rejects an active profile whose identity is ${weak}`, () => {
      expect(problems([offered({ verification: weak })])).toContain(
        `profile is active but its own identity is ${weak}`,
      );
    });
  }

  for (const strong of ["manufacturer-documented", "device-confirmed"] as const) {
    it(`CONTROL: ${strong} qualifies`, () => {
      expect(problems([offered({ verification: strong })])).toEqual([]);
    });
  }

  it("and a BLOCKED profile with a weak identity is fine — it is not offered", () => {
    expect(problems([base({ verification: "unverified" })])).toEqual([]);
  });
});

describe("an active profile with no modes is an integrity violation", () => {
  it("the integrity gate rejects it", () => {
    expect(problems([offered({ modes: [] })])).toContain(
      "profile is active but carries no modes at all",
    );
  });

  it("and readiness now EXPLAINS it instead of just saying no", () => {
    const r = activationReadiness(base({ modes: [] }));
    expect(r.ready).toBe(false);
    expect(
      r.blockers,
      "readiness refused with an empty blocker list, which cannot be acted on",
    ).toContain("profile is active but carries no modes at all");
  });

  it("so both paths agree, which is what the extra boolean prevented", () => {
    const r = activationReadiness(base({ modes: [] }));
    expect(r.ready).toBe(r.blockers.length === 0);
  });

  it("CONTROL: a profile WITH a documented mode is ready", () => {
    const r = activationReadiness(base());
    expect(r.blockers).toEqual([]);
    expect(r.ready).toBe(true);
  });
});

describe("a hardware step is a reachability constraint", () => {
  const withRange = (range: Record<string, unknown>): MachineProfile => {
    const b = offered();
    return {
      ...b,
      modes: [
        {
          ...b.modes[0]!,
          fields: [{ ...b.modes[0]!.fields[0]!, ranges: [range] as never }],
        },
      ],
    };
  };

  const read = (prof: MachineProfile, value: number) =>
    validateReading(
      {
        profileId: prof.profileId,
        version: prof.version,
        modeKey: "m",
        fieldKey: "current",
        source: "practitioner-entered",
        value: { kind: "value", value },
      },
      { catalogue: [prof] },
    );

  const HARD = {
    min: 0,
    max: 10,
    step: 2,
    class: "hardware-enforced",
    evidence: "fx",
  };

  it("refuses a value between the bounds that the control cannot reach", () => {
    const out = read(withRange(HARD), 3);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected a refusal");
    expect(out.code).toBe("outside_hardware_limit");
    expect(out.message, "the refusal did not name the step").toContain("steps of 2");
  });

  it("CONTROL: an ON-step value inside the bounds is accepted", () => {
    expect(read(withRange(HARD), 4).ok).toBe(true);
    expect(read(withRange(HARD), 0).ok).toBe(true);
    expect(read(withRange(HARD), 10).ok).toBe(true);
  });

  it("counts the step FROM the minimum, not from zero", () => {
    const odd = { ...HARD, min: 1, max: 9 };
    expect(read(withRange(odd), 3).ok).toBe(true);
    expect(read(withRange(odd), 4).ok).toBe(false);
  });

  it("a DECIMAL step accepts a value binary floating point cannot represent", () => {
    const tenths = { min: 0, max: 1, step: 0.1, class: "hardware-enforced", evidence: "fx" };
    expect(read(withRange(tenths), 0.3).ok).toBe(true);
    expect(read(withRange(tenths), 0.7).ok).toBe(true);
  });

  it("and still refuses an off-step value at decimal scale", () => {
    const halves = { min: 0, max: 1, step: 0.5, class: "hardware-enforced", evidence: "fx" };
    const out = read(withRange(halves), 0.3);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected a refusal");
    expect(out.code).toBe("outside_hardware_limit");
    expect(out.message, "something other than the step refused it").toContain(
      "steps of 0.5",
    );
    expect(read(withRange(halves), 0.5).ok).toBe(true);
    expect(read(withRange(halves), 1).ok).toBe(true);
  });

  it("CONTROL: an ADVISORY range's step never refuses", () => {
    const published = { ...HARD, class: "published-specification" };
    expect(read(withRange(published), 3).ok).toBe(true);
  });

  it("CONTROL: a DISPUTED hardware step never refuses", () => {
    const disputed = { ...HARD, discrepancy: "two manuals disagree about the step" };
    expect(read(withRange(disputed), 3).ok).toBe(true);
  });

  it("CONTROL: a range with no step still refuses only outside the bounds", () => {
    const noStep = { min: 0, max: 10, class: "hardware-enforced", evidence: "fx" };
    expect(read(withRange(noStep), 3).ok).toBe(true);
    expect(read(withRange(noStep), 11).ok).toBe(false);
  });
});

describe("every contract's own verification is gated, not just some", () => {
  const CHANNELS = {
    count: 4,
    nativeLabel: "Probe",
    associationRequired: true,
    supportsDistinctSettingGroups: true,
    evidence: ["fx"],
  };

  for (const weak of ["unverified", "pending-evidence"] as const) {
    it(`rejects an active profile whose CHANNEL STRUCTURE is ${weak}`, () => {
      expect(
        problems([offered({ channels: { ...CHANNELS, verification: weak } })]),
      ).toContain(`profile is active but its channel structure is ${weak}`);
    });

    it(`rejects an active profile whose FIXED FREQUENCY is ${weak}`, () => {
      expect(
        problems([
          offered({
            frequency: { kind: "fixed", mhz: 13.56, verification: weak, evidence: ["fx"] },
          }),
        ]),
      ).toContain(`profile is active but its fixed frequency is ${weak}`);
    });
  }

  it("rejects an active profile whose SELECTABLE frequency is unverified", () => {
    expect(
      problems([
        offered({
          frequency: {
            kind: "selectable",
            mhz: [13.56, 27.12],
            verification: "unverified",
            evidence: ["fx"],
          },
        }),
      ]),
    ).toContain("profile is active but its selectable frequency is unverified");
  });

  it("CONTROL: a documented channel structure and frequency qualify", () => {
    expect(
      problems([
        offered({
          channels: { ...CHANNELS, verification: "device-confirmed" },
          frequency: {
            kind: "fixed",
            mhz: 13.56,
            verification: "manufacturer-documented",
            evidence: ["fx"],
          },
        }),
      ]),
    ).toEqual([]);
  });

  it("CONTROL: a BLOCKED profile's unverified contracts are fine — it is not offered", () => {
    expect(
      problems([base({ channels: { ...CHANNELS, verification: "unverified" } })]),
    ).toEqual([]);
  });

  it("CONTROL: a not-applicable frequency has no verification to gate", () => {
    expect(problems([offered()])).toEqual([]);
  });
});

describe("an active profile must offer a mode she can actually use", () => {
  const activeWithModes = (
    ...availabilities: Array<"active" | "blocked" | "legacy-only">
  ): MachineProfile => {
    const proto = base().modes[0]!;
    return {
      ...offered(),
      modes: availabilities.map((availability, i) => ({
        ...proto,
        key: `m${i}`,
        availability,
      })),
    };
  };

  it("rejects an active profile whose every mode is blocked", () => {
    expect(problems([activeWithModes("blocked", "blocked")])).toContain(
      "profile is active but none of its modes is",
    );
  });

  it("rejects one whose only mode is legacy-only", () => {
    expect(problems([activeWithModes("legacy-only")])).toContain(
      "profile is active but none of its modes is",
    );
  });

  it("CONTROL: one active mode among blocked ones is enough", () => {
    expect(
      problems([activeWithModes("blocked", "active")]).filter((x) =>
        x.includes("none of its modes"),
      ),
    ).toEqual([]);
  });

  it("CONTROL: no modes AT ALL gets the more specific complaint, not both", () => {
    const out = problems([offered({ modes: [] })]);
    expect(out).toContain("profile is active but carries no modes at all");
    expect(out).not.toContain("profile is active but none of its modes is");
  });
});

describe("EVERY offered profile has a mode a reading is accepted against", () => {
  const readAgainst = (prof: MachineProfile, modeKey: string, catalogue: MachineProfile[]) => {
    const text = prof.modes.find((m) => m.key === modeKey)?.fields.find((f) => f.valueKind === "text");
    const numeric = prof.modes.find((m) => m.key === modeKey)?.fields.find((f) => f.valueKind === undefined || f.valueKind === "number");
    const useOwn = !text && numeric && numeric.key !== "current" && !prof.modes.find((m) => m.key === modeKey)?.fields.some((f) => f.key === "current");
    return validateReading(
      {
        profileId: prof.profileId,
        version: prof.version,
        modeKey,
        fieldKey: text ? text.key : useOwn ? numeric!.key : "current",
        source: "practitioner-entered",
        value: text ? { kind: "text", value: "003i" } : { kind: "value", value: useOwn ? 1 : 1.2 },
      },
      { catalogue },
    );
  };

  const usable = (catalogue: MachineProfile[]) =>
    activeProfiles(catalogue).every((prof) =>
      prof.modes.some((m) => readAgainst(prof, m.key, catalogue).ok),
    );

  it("holds for a plain active profile", () => {
    expect(usable([offered()])).toBe(true);
  });

  it("holds when an older version is retained beside the current one", () => {
    expect(usable([offered(), offered({ version: 2 })])).toBe(true);
  });

  it("holds when every mode is blocked, because nothing is offered at all", () => {
    const allBlocked: MachineProfile = {
      ...offered(),
      modes: base().modes.map((m) => ({ ...m, availability: "blocked" as const })),
    };
    expect(problems([allBlocked])).toContain(
      "profile is active but none of its modes is",
    );
    expect(usable([allBlocked])).toBe(false);
  });

  it("and the real catalogue satisfies it", () => {
    expect(usable([...MACHINE_CATALOGUE])).toBe(true);
  });
});

describe("a malformed numeric range is an integrity violation", () => {
  const withRange = (range: Record<string, unknown>): MachineProfile => {
    const b = offered();
    return {
      ...b,
      modes: [
        {
          ...b.modes[0]!,
          fields: [{ ...b.modes[0]!.fields[0]!, ranges: [range] as never }],
        },
      ],
    };
  };
  const HARD = { class: "hardware-enforced", evidence: "fx" };

  it("rejects an INVERTED range", () => {
    expect(problems([withRange({ ...HARD, min: 10, max: 2 })])).toContain(
      "field m.current range is malformed: min 10 exceeds max 2",
    );
  });

  it("rejects a non-finite bound", () => {
    expect(
      problems([withRange({ ...HARD, min: Number.POSITIVE_INFINITY, max: 10 })]),
    ).toContain("field m.current range is malformed: min is not finite");
    expect(problems([withRange({ ...HARD, min: 0, max: Number.NaN })])).toContain(
      "field m.current range is malformed: max is not finite",
    );
  });

  it("rejects a nonpositive or non-finite step", () => {
    for (const step of [0, -2]) {
      expect(problems([withRange({ ...HARD, min: 0, max: 10, step })])).toContain(
        `field m.current range is malformed: step ${step} is not a positive increment`,
      );
    }
    expect(
      problems([withRange({ ...HARD, min: 0, max: 10, step: Number.NaN })]),
    ).toContain("field m.current range is malformed: step NaN is not a positive increment");
  });

  it("CONTROL: a well-formed range is clean, including one-sided ones", () => {
    expect(problems([withRange({ ...HARD, min: 0, max: 10, step: 2 })])).toEqual([]);
    expect(problems([withRange({ ...HARD, max: 10 })])).toEqual([]);
    expect(problems([withRange({ ...HARD, min: 0 })])).toEqual([]);
    expect(problems([withRange({ ...HARD, min: 5, max: 5 })])).toEqual([]);
  });

  it("and it is checked for an ADVISORY range too, because the numbers are still wrong", () => {
    expect(
      problems([
        withRange({ class: "published-specification", evidence: "fx", min: 10, max: 2 }),
      ]),
    ).toContain("field m.current range is malformed: min 10 exceeds max 2");
  });
});

describe("a step with no evidenced origin is advisory, not enforced", () => {
  const withRange = (range: Record<string, unknown>): MachineProfile => {
    const b = offered();
    return {
      ...b,
      modes: [
        {
          ...b.modes[0]!,
          fields: [{ ...b.modes[0]!.fields[0]!, decimals: 0, ranges: [range] as never }],
        },
      ],
    };
  };

  const read = (prof: MachineProfile, value: number) =>
    validateReading(
      {
        profileId: prof.profileId,
        version: prof.version,
        modeKey: "m",
        fieldKey: "current",
        source: "practitioner-entered",
        value: { kind: "value", value },
      },
      { catalogue: [prof] },
    );

  const NO_ORIGIN = { max: 9, step: 2, class: "hardware-enforced", evidence: "fx" };

  for (const value of [1, 3, 5, 7, 9]) {
    it(`accepts ${value} on a documented max:9 step:2 control`, () => {
      const out = read(withRange(NO_ORIGIN), value);
      expect(
        out.ok,
        `${value} is reachable on a 1,3,5,7,9 control and was refused`,
      ).toBe(true);
    });
  }

  it("and does not refuse the even values either — ADVISORY means no refusal", () => {
    for (const value of [2, 4, 6, 8]) {
      expect(read(withRange(NO_ORIGIN), value).ok).toBe(true);
    }
  });

  it("CONTROL: the MAXIMUM is still enforced, so the range is not inert", () => {
    expect(read(withRange(NO_ORIGIN), 11).ok).toBe(false);
  });

  it("CONTROL: WITH an evidenced origin the step still refuses", () => {
    const anchored = { min: 1, max: 9, step: 2, class: "hardware-enforced", evidence: "fx" };
    expect(read(withRange(anchored), 3).ok).toBe(true);
    const out = read(withRange(anchored), 4);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected a refusal");
    expect(out.message).toContain("steps of 2 from 1");
  });
});

describe("an installed option gates NEW capture only", () => {
  const gated = (): MachineProfile => {
    const b = offered();
    return {
      ...b,
      modes: [{ ...b.modes[0]!, requiresInstalledOption: "fancy-probe" }],
    };
  };

  const read = (historical: boolean, installedOptions?: string[]) =>
    validateReading(
      {
        profileId: "fixture:round2",
        version: 1,
        modeKey: "m",
        fieldKey: "current",
        source: "practitioner-entered",
        value: { kind: "value", value: 1.2 },
      },
      { catalogue: [gated()], allowNonOffered: historical, installedOptions },
    );

  it("a HISTORICAL reading renders when the inventory is unavailable", () => {
    expect(read(true).ok, "a stored reading stopped rendering").toBe(true);
  });

  it("and renders when the option has since been REMOVED from the device", () => {
    expect(read(true, ["some-other-option"]).ok).toBe(true);
  });

  it("CONTROL: NEW capture is still refused without the option", () => {
    const out = read(false);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected a refusal");
    expect(out.code).toBe("mode_requires_installed_option");
  });

  it("CONTROL: new capture is accepted WITH the option installed", () => {
    expect(read(false, ["fancy-probe"]).ok).toBe(true);
  });
});

describe("readiness assesses the modes being PROPOSED, not every mode", () => {

  const goodMode = (key: string) => {
    const proto = base().modes[0]!;
    return { ...proto, key, availability: "active" as const };
  };

  const incompleteMode = (
    key: string,
    availability: "blocked" | "legacy-only",
  ) => {
    const proto = base().modes[0]!;
    return {
      ...proto,
      key,
      availability,
      verification: "unverified" as const,
    };
  };

  it("a LEGACY-ONLY incomplete mode contributes no blockers", () => {
    const review = activationReadiness({
      ...base(),
      modes: [goodMode("good"), incompleteMode("old", "legacy-only")],
    });
    expect(
      review.blockers.join(" | "),
      "a deliberately retained mode's gaps blocked a verified model",
    ).not.toContain("old");
    expect(review.ready, "the verified mode could not be offered").toBe(true);
  });

  it("preserves a still-incomplete blocked mode beside the proposed active mode", () => {
    const profile = { ...base(), modes: [goodMode("good"), incompleteMode("unfinished", "blocked")] };
    const before = structuredClone(profile);
    expect(activationReadiness(profile)).toEqual({ ready: true, blockers: [] });
    expect(profile).toEqual(before);
  });

  it("CONTROL: the same mode BLOCKED is a candidate and does contribute", () => {
    const review = activationReadiness({
      ...base(),
      modes: [incompleteMode("under-review", "blocked")],
    });
    expect(review.blockers.join(" | ")).toContain("under-review");
    expect(review.ready).toBe(false);
  });

  it("CONTROL: a profile whose only mode is legacy-only has nothing to offer", () => {
    const review = activationReadiness({
      ...base(),
      modes: [incompleteMode("old", "legacy-only")],
    });
    expect(review.ready).toBe(false);
    expect(review.blockers).toContain("profile is active but none of its modes is");
  });

  it("and a REAL blocked model still reports its own gaps, unchanged", () => {
    for (const id of [
      "silhouettone:evolution-st-350",
      "silhouettone:evolution-5hd",
    ]) {
      const review = activationReadiness(profileById(id)!);
      expect(review.ready, `${id} should not be ready`).toBe(false);
      expect(
        review.blockers.length,
        `${id}: readiness went silent about a blocked model`,
      ).toBeGreaterThan(0);
      expect(
        review.blockers.join(" | "),
        `${id}: readiness stopped naming the field gaps`,
      ).toMatch(/required field|unverified|precision|identity/i);
    }
  });
});

describe("an unsourced channel count is advisory, never refusing", () => {
  const withChannels = (
    verification: "unverified" | "pending-evidence" | "manufacturer-documented" | "device-confirmed",
    count = 4,
  ): MachineProfile => ({
    ...offered(),
    channels: {
      count,
      nativeLabel: "Probe",
      associationRequired: false,
      supportsDistinctSettingGroups: true,
      verification,
      evidence: ["fx"],
    },
  });

  const readChannel = (prof: MachineProfile, channel: number) =>
    validateReading(
      {
        profileId: prof.profileId,
        version: prof.version,
        modeKey: "m",
        fieldKey: "current",
        source: "practitioner-entered",
        value: { kind: "value", value: 1.2 },
        channel,
      },
      { catalogue: [prof] },
    );

  for (const weak of ["unverified", "pending-evidence"] as const) {
    it(`ACCEPTS a channel above a ${weak} count, and names the gap`, () => {
      const out = readChannel(withChannels(weak), 7);
      expect(
        out.ok,
        "a true observation was refused on the strength of an unsourced count",
      ).toBe(true);
      if (!out.ok) throw new Error(out.code);
      expect(out.notes.map((n) => n.code)).toContain(
        "channel_beyond_unverified_count",
      );
      expect(out.notes.map((n) => n.message).join(" ")).toContain(weak);
    });
  }

  for (const strong of ["manufacturer-documented", "device-confirmed"] as const) {
    it(`CONTROL: a ${strong} count still REFUSES`, () => {
      const out = readChannel(withChannels(strong), 7);
      expect(out.ok).toBe(false);
      if (out.ok) throw new Error("expected a refusal");
      expect(out.code).toBe("channel_out_of_range");
    });
  }

  it("CONTROL: a MALFORMED channel refuses whatever the evidence says", () => {
    for (const verification of ["unverified", "device-confirmed"] as const) {
      for (const channel of [0, -1, 1.5]) {
        const out = readChannel(withChannels(verification), channel);
        expect(out.ok, `channel ${channel} was accepted`).toBe(false);
        if (out.ok) throw new Error("expected a refusal");
        expect(out.code).toBe("channel_out_of_range");
      }
    }
  });

  it("CONTROL: a channel WITHIN an unverified count carries no note", () => {
    const out = readChannel(withChannels("unverified"), 3);
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error(out.code);
    expect(out.notes.map((n) => n.code)).not.toContain(
      "channel_beyond_unverified_count",
    );
  });

  it("the real GEMM count is pending, as its cited sources require", () => {
    const withChannelStructures = MACHINE_CATALOGUE.filter((p) => p.channels);
    expect(withChannelStructures).toHaveLength(1);
    expect(withChannelStructures[0]!.profileId).toBe("permanence-gemm:gemm-16");
    expect(withChannelStructures[0]!.channels!.verification).toBe("pending-evidence");
  });
});

describe("an INFERRED precision makes no precision claim", () => {
  const field = (over: Record<string, unknown>): MachineProfile => {
    const b = offered();
    return {
      ...b,
      modes: [{ ...b.modes[0]!, fields: [{ ...b.modes[0]!.fields[0]!, ...over }] }],
    } as MachineProfile;
  };

  const flagged = (prof: MachineProfile, value: number) => {
    const out = validateReading(
      {
        profileId: prof.profileId,
        version: prof.version,
        modeKey: "m",
        fieldKey: "current",
        source: "practitioner-entered",
        value: { kind: "value", value },
      },
      { catalogue: [prof] },
    );
    const codes = out.ok ? out.notes.map((n) => String(n.code)) : [String(out.code)];
    return codes.includes("precision_beyond_contract");
  };

  it("makes NO precision claim when decimals are unverified", () => {
    expect(
      flagged(field({ decimals: 1, unverified: ["decimals"] }), 1.234),
      "an inferred precision was asserted as documented",
    ).toBe(false);
  });

  it("nor when decimals sit among other unverified aspects", () => {
    expect(
      flagged(field({ decimals: 1, unverified: ["decimals", "editability"] }), 1.234),
    ).toBe(false);
  });

  it("CONTROL: an ESTABLISHED precision still speaks", () => {
    expect(flagged(field({ decimals: 1 }), 1.234)).toBe(true);
    expect(flagged(field({ decimals: 1, unverified: [] }), 1.234)).toBe(true);
  });

  it("CONTROL: an UNRELATED unverified aspect does not silence precision", () => {
    expect(
      flagged(field({ decimals: 1, unverified: ["editability"] }), 1.234),
      "an unrelated unverified aspect silenced the precision claim",
    ).toBe(true);
  });

  it("CONTROL: a value within the precision is unremarkable either way", () => {
    expect(flagged(field({ decimals: 1, unverified: ["decimals"] }), 1.2)).toBe(false);
    expect(flagged(field({ decimals: 1 }), 1.2)).toBe(false);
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
  const reading = (channel: number) => validateReading({
    profileId: profile.profileId, version: profile.version, modeKey: "galvanic",
    fieldKey: "current", channel, value: { kind: "value", value: 1.234 },
    source: "practitioner-entered",
  }, { catalogue: [profile], allowNonOffered: true });

  it("records a channel above the unsourced count with an evidence note, without a precision claim", () => {
    const out = reading(17);
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error(out.message);
    expect(out.field.unit).toBe("device-display");
    expect(out.notes.map(n => n.code)).toContain("field_evidence_pending");
    expect(out.notes.map(n => n.code)).toContain("channel_beyond_unverified_count");
    expect(out.notes.map(n => String(n.code))).not.toContain("precision_beyond_contract");
  });

  it.each([0, -1, 1.5])("still refuses malformed channel %s", channel => {
    expect(reading(channel)).toMatchObject({ ok: false, code: "channel_out_of_range" });
  });

  it("keeps current and count evidence gaps as activation blockers", () => {
    const review = activationReadiness(profile);
    expect(review.ready).toBe(false);
    expect(review.blockers.join(" ")).toContain("current");
    expect(review.blockers.join(" ")).toContain("channel structure");
  });
});
