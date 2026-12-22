import { describe, expect, it } from "vitest";
import {
  changeSummary,
  compareIntakes,
  earlierIntakeToCompare,
  type AnswerChange,
  type ComparableIntake,
} from "@/lib/intake/compare-intakes";
import { ISSUED_QUESTIONNAIRE } from "@/lib/intake/questionnaire";

const STUDIO_QUESTION = {
  key: "studio_11111111-1111-4111-8111-111111111111",
  label: "Do you have a fear of needles?",
  type: "yes_no",
  required: false,
};

function withQuestion(question: Record<string, unknown>) {
  return {
    schema_version: 2,
    base_version: ISSUED_QUESTIONNAIRE.catalogue_version,
    catalogue_version: "studio_22222222-2222-4222-8222-222222222222",
    studio_questions: [question],
  };
}

function intake(responses: Record<string, unknown>, over: Partial<ComparableIntake> = {}): ComparableIntake {
  return {
    id: "now",
    studio_id: "studio",
    client_id: "client",
    status: "submitted",
    submitted_at: "2026-12-01T10:00:00Z",
    reviewed_at: null,
    questionnaire_snapshot: ISSUED_QUESTIONNAIRE,
    responses,
    ...over,
  };
}

const REVIEWED_FIRST = { intake: intake({}), reviewedFirst: true, unreviewedBetween: [] };

function compared(before: ComparableIntake, now: ComparableIntake) {
  const result = compareIntakes(before, now);
  if (result.state !== "compared") throw new Error("expected a comparison");
  const byKey: Record<string, AnswerChange> = {};
  for (const section of result.sections) for (const change of section.changes) byKey[change.key] = change;
  return { ...result, byKey };
}

describe("earlierIntakeToCompare", () => {
  const now = intake({});
  const row = (id: string, over: Partial<ComparableIntake>) => intake({}, { id, ...over });
  const reviewed = (id: string, submitted_at: string, reviewed_at: string | null = submitted_at) =>
    row(id, { submitted_at, reviewed_at, status: "reviewed" });

  it("takes the last reviewed intake submitted before this one", () => {
    const history = [
      reviewed("later", "2026-12-05T10:00:00Z"),
      now,
      reviewed("oldest", "2025-01-01T10:00:00Z"),
      reviewed("last", "2026-06-01T10:00:00Z"),
    ];
    expect(earlierIntakeToCompare(history, now)).toMatchObject({ intake: { id: "last" }, reviewedFirst: true, unreviewedBetween: [] });
  });

  it("skips an intake nobody reviewed, and names it", () => {
    const history = [
      row("skipped", { submitted_at: "2026-08-01T10:00:00Z" }),
      row("skipped-too", { submitted_at: "2026-07-01T10:00:00Z" }),
      reviewed("last", "2026-06-01T10:00:00Z"),
      row("before-the-review", { submitted_at: "2026-05-01T10:00:00Z" }),
    ];
    const earlier = earlierIntakeToCompare(history, now);
    expect(earlier?.intake.id).toBe("last");
    expect(earlier?.unreviewedBetween.map((r) => r.id)).toEqual(["skipped", "skipped-too"]);
  });

  it("falls back to the latest intake, marked as not reviewed, when none was reviewed", () => {
    const history = [row("oldest", { submitted_at: "2025-01-01T10:00:00Z" }), row("last", { submitted_at: "2026-06-01T10:00:00Z" })];
    expect(earlierIntakeToCompare(history, now)).toMatchObject({ intake: { id: "last" }, reviewedFirst: false });
  });

  it("keeps a reviewed intake's comparison when an older one is reviewed afterwards", () => {
    const done = intake({}, { status: "reviewed", reviewed_at: "2026-12-02T10:00:00Z" });
    const history = [done, reviewed("reviewed-after", "2026-08-01T10:00:00Z", "2026-12-09T10:00:00Z"), reviewed("last", "2026-06-01T10:00:00Z")];
    expect(earlierIntakeToCompare(history, done)).toMatchObject({ intake: { id: "last" }, unreviewedBetween: [{ id: "reviewed-after" }] });
    expect(earlierIntakeToCompare(history, now)?.intake.id).toBe("reviewed-after");
  });

  it("never compares with a draft, another client or another studio", () => {
    const at = "2026-06-01T10:00:00Z";
    expect(earlierIntakeToCompare([
      row("draft", { status: "in_progress", submitted_at: null }),
      row("other-client", { client_id: "someone-else", submitted_at: at }),
      row("other-studio", { studio_id: "elsewhere", submitted_at: at }),
    ], now)).toBeNull();
  });

  it("does not compare an intake the client has not submitted", () => {
    const earlier = row("last", { submitted_at: "2026-06-01T10:00:00Z" });
    expect(earlierIntakeToCompare([earlier], intake({}, { status: "in_progress", submitted_at: null }))).toBeNull();
  });
});

describe("compareIntakes", () => {
  it("shows the answer before and now, and counts the rest as the same", () => {
    const result = compared(
      intake({ skin_sensitivity: "normal", latex_allergy: "no" }),
      intake({ skin_sensitivity: "very", latex_allergy: "no" }),
    );
    expect(result.byKey.skin_sensitivity.before.text).toBe("Normal");
    expect(result.byKey.skin_sensitivity.now.text).toBe("Very sensitive");
    expect(result.changed).toBe(1);
    expect(result.same).toBe(1);
  });

  it("ignores the order of a list and white space around text", () => {
    const result = compared(
      intake({ medical_conditions: ["pcos", "thyroid"], thyroid_type: "hypothyroidism", address: "1 Example St\r\nTown " }),
      intake({ medical_conditions: ["thyroid", "pcos"], thyroid_type: "hypothyroidism", address: "1 Example St\nTown" }),
    );
    expect(result.changed).toBe(0);
    expect(changeSummary(result, REVIEWED_FIRST)).toBe("No answers changed since the intake reviewed before this one.");
  });

  it("names what was added and removed, and raises only the new review flags", () => {
    const change = compared(
      intake({ medical_conditions: ["pcos", "lupus_autoimmune"] }),
      intake({ medical_conditions: ["pcos", "pregnancy"] }),
    ).byKey.medical_conditions;
    expect(change.added).toEqual(["Pregnancy or breastfeeding"]);
    expect(change.removed).toEqual(["Lupus or other autoimmune conditions"]);
    expect(change.newFlags.map((f) => f.id)).toEqual(["medical_conditions:pregnancy"]);
  });

  it("does not repeat a list that was replaced as a whole", () => {
    const change = compared(intake({ medications_list: ["__none__"] }), intake({ medications_list: ["accutane"] })).byKey.medications_list;
    expect([change.before.text, change.now.text]).toEqual(["I'm not taking any of these", "Accutane or isotretinoin (within the last 6 months)"]);
    expect([change.added, change.removed]).toEqual([[], []]);
  });

  it("treats a changed note as a change", () => {
    const change = compared(
      intake({ taking_prescriptions: "yes", taking_prescriptions_notes: "Medicine A" }),
      intake({ taking_prescriptions: "yes", taking_prescriptions_notes: "Medicine A and B" }),
    ).byKey.taking_prescriptions;
    expect([change.before.notes, change.now.notes]).toEqual(["Medicine A", "Medicine A and B"]);
  });

  it("does not show a stored answer to a follow-up question that no longer applies", () => {
    const change = compared(
      intake({ medical_conditions: ["diabetes"], diabetes_type: "type_2" }),
      intake({ medical_conditions: ["__none__"], diabetes_type: "type_2" }),
    ).byKey.diabetes_type;
    expect(change.before.text).toBe("Type 2");
    expect(change.now).toEqual({ answered: false, text: "Not applicable", notes: null });
  });

  it("never shows an unreadable answer as No", () => {
    const change = compared(intake({ latex_allergy: "maybe" }), intake({ latex_allergy: "no" })).byKey.latex_allergy;
    expect(change.before.text).toBe("Unknown (unrecognized answer)");
  });

  it("marks a question the client was not asked before, and one that was dropped", () => {
    const plain = intake({});
    const asked = intake({ [STUDIO_QUESTION.key]: "yes" }, { questionnaire_snapshot: withQuestion(STUDIO_QUESTION) });
    expect(compared(plain, asked).byKey[STUDIO_QUESTION.key]).toMatchObject({ before: { text: "Not asked" }, now: { text: "Yes" } });
    expect(compared(asked, plain).byKey[STUDIO_QUESTION.key]).toMatchObject({
      label: STUDIO_QUESTION.label, before: { text: "Yes" }, now: { text: "Not asked" },
    });
  });

  it("reports the same answer to a reworded question apart from the changes", () => {
    const reworded = { ...STUDIO_QUESTION, label: "Are you comfortable with needles?" };
    const before = intake({ [STUDIO_QUESTION.key]: "yes" }, { questionnaire_snapshot: withQuestion(STUDIO_QUESTION) });
    const now = intake({ [STUDIO_QUESTION.key]: "yes" }, { questionnaire_snapshot: withQuestion(reworded) });
    const result = compared(before, now);
    expect(result.changed).toBe(0);
    expect(result.reworded).toEqual([{ key: STUDIO_QUESTION.key, before: STUDIO_QUESTION.label, now: reworded.label }]);
  });

  it("puts health answers before personal details", () => {
    const result = compared(
      intake({ phone: "555 0100", recent_sun: "no", metal_allergy: "no" }),
      intake({ phone: "555 0101", recent_sun: "yes", metal_allergy: "yes" }),
    );
    expect(result.sections.map((s) => s.title)).toEqual(["Medical history", "Skin and treatment area", "Personal information"]);
  });

  it("says when the old wording was not saved", () => {
    expect(compared(intake({}, { questionnaire_snapshot: null }), intake({})).wordingUnknown).toBe(true);
    expect(compared(intake({}), intake({})).wordingUnknown).toBe(false);
  });

  it("refuses to compare when either questionnaire cannot be verified, and never says nothing changed", () => {
    const bad = intake({ latex_allergy: "yes" }, { questionnaire_snapshot: { forged: true } });
    const earlierBad = compareIntakes(bad, intake({}));
    const currentBad = compareIntakes(intake({}), bad);
    expect(earlierBad).toEqual({ state: "unavailable", unverified: "earlier" });
    expect(currentBad).toEqual({ state: "unavailable", unverified: "current" });
    expect(compareIntakes(bad, bad)).toEqual({ state: "unavailable", unverified: "current" });
    expect(changeSummary(earlierBad, REVIEWED_FIRST)).toBe("Hone could not compare this intake with the intake reviewed before this one. Read every answer.");
    expect(changeSummary(currentBad, REVIEWED_FIRST)).toBe("Hone cannot verify the questionnaire saved with this intake, so it cannot be compared with an earlier one.");
  });

  it("leaves both stored records exactly as they were", () => {
    const freeze = <T,>(v: T): T => { if (v && typeof v === "object") { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
    const before = freeze(intake({ medical_conditions: ["pcos", "thyroid"] }));
    const now = freeze(intake({ medical_conditions: ["thyroid", "diabetes"] }));
    const copy = JSON.stringify([before, now]);
    compareIntakes(before, now);
    expect(JSON.stringify([before, now])).toBe(copy);
  });
});
