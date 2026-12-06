import { describe, expect, it } from "vitest";
import {
  buildAppointmentPrepMemory,
  buildPrepProvenanceModel,
  buildLastSessionNoteSections,
  NARRATIVE_SOURCE_LABELS,
  NO_LAST_SESSION_NOTES_COPY,
  type AppointmentPrepMemoryInput,
  type PrepLaserEntry,
} from "@/lib/sessions/appointment-prep-memory";
import {
  chartedSessionCandidates,
  pickNewestChartedSession,
  type ChartedSessionCandidate,
} from "@/lib/sessions/charted-session";
import type {
  PointOfCareBlock,
  PointOfCareEntry,
} from "@/lib/sessions/point-of-care-memory";

const APPT_STARTS_AT = "2026-08-06T14:00:00.000Z";
const APPOINTMENT_ID = "appt-1111";

function entry(over: Partial<PointOfCareEntry> = {}): PointOfCareEntry {
  return {
    id: "e1",
    created_at: "2026-07-10T10:05:00.000Z",
    deleted_at: null,
    mode: "blend",
    hairs_treated: 40,
    observation_chips: [],
    thermolysis_intensity_percent: 40,
    thermolysis_duration_seconds: 0.733,
    galvanic_ma: 1.2,
    galvanic_duration_seconds: 8,
    units_of_lye: 30,
    pulse_count: 1,
    ...over,
  };
}

function block(over: Partial<PointOfCareBlock> = {}): PointOfCareBlock {
  return {
    id: "b1",
    sort_order: 1,
    mode: "blend",
    apilus_modality: "picoblend",
    energy_level: 14,
    minutes_performed: 30,
    machine_frequency: "13.56 MHz",
    probe_label: "Ballet F3",
    probe_lot_number: "LOT-A12",
    probe_lot_confirmed: true,
    numbing_status: "used",
    numbing_notes: "Emla 30 min before",
    tolerance_rating: 3,
    reaction_type: "mild_redness",
    reaction_notes: "Settled within the hour",
    caution_for_next_session: true,
    caution_note: "Watch the sideburn",
    structured_areas: [
      { area: "Cheek", laterality: "left" },
      { area: "Sideburn", laterality: "right" },
    ],
    entries: [entry()],
    ...over,
  };
}

function memoryOf(
  over: Partial<AppointmentPrepMemoryInput> = {},
): ReturnType<typeof buildAppointmentPrepMemory> {
  return buildAppointmentPrepMemory({
    session: {
      id: "s-charted",
      started_at: "2026-07-10T10:00:00.000Z",
      modality: "electrolysis",
      session_notes: "Client tolerated the session well.",
      next_session_note: "Start lower on the sideburn",
    },
    blocks: [block()],
    ...over,
  });
}

type Candidate = ChartedSessionCandidate & { appointment_id?: string | null };

function candidate(
  id: string,
  startedAt: string,
  over: Partial<Candidate> = {},
): Candidate {
  return { id, started_at: startedAt, ...over };
}

const CHARTED = candidate("s-charted", "2026-07-10T10:00:00.000Z");
const BLOCKS = new Map([["s-charted", [{ deleted_at: null }]]]);

function pick(sessions: Candidate[], blocks = BLOCKS) {
  return pickNewestChartedSession(sessions, blocks, {
    before: APPT_STARTS_AT,
    excludeAppointmentId: APPOINTMENT_ID,
  });
}

describe("selection — the newest CHARTED treatment before this appointment", () => {
  it("1. selects the newest charted block session", () => {
    const older = candidate("s-older", "2026-05-01T10:00:00.000Z");
    const blocks = new Map([
      ["s-charted", [{ deleted_at: null }]],
      ["s-older", [{ deleted_at: null }]],
    ]);
    expect(pick([older, CHARTED], blocks)?.id).toBe("s-charted");
  });

  it("2. ignores a NEWER empty session — the defect this replaces", () => {
    const empty = candidate("s-empty", "2026-08-01T10:00:00.000Z");
    expect(pick([empty, CHARTED])?.id).toBe("s-charted");
  });

  it("3. ignores a newer uncharted administrative row even when it is the very newest", () => {
    const admin = candidate("s-admin", "2026-08-05T23:59:00.000Z");
    const picked = pick([admin, CHARTED]);
    expect(picked?.id).toBe("s-charted");
    expect(picked?.id).not.toBe("s-admin");
  });

  it("4. ignores a deleted session", () => {
    const deleted = candidate("s-del", "2026-08-01T10:00:00.000Z", {
      deleted_at: "2026-08-02T00:00:00.000Z",
    });
    const blocks = new Map([
      ["s-charted", [{ deleted_at: null }]],
      ["s-del", [{ deleted_at: null }]],
    ]);
    expect(pick([deleted, CHARTED], blocks)?.id).toBe("s-charted");
  });

  it("5. ignores a void session", () => {
    const voided = candidate("s-void", "2026-08-01T10:00:00.000Z", {
      record_status: "void",
    });
    const blocks = new Map([
      ["s-charted", [{ deleted_at: null }]],
      ["s-void", [{ deleted_at: null }]],
    ]);
    expect(pick([voided, CHARTED], blocks)?.id).toBe("s-charted");
  });

  it("6. ignores a FUTURE session booked after this appointment", () => {
    const future = candidate("s-future", "2026-09-01T10:00:00.000Z");
    const blocks = new Map([
      ["s-charted", [{ deleted_at: null }]],
      ["s-future", [{ deleted_at: null }]],
    ]);
    expect(pick([future, CHARTED], blocks)?.id).toBe("s-charted");
  });

  it("7. ignores a session starting exactly AT the appointment start — the bound is strict", () => {
    const atStart = candidate("s-at", APPT_STARTS_AT);
    const blocks = new Map([
      ["s-charted", [{ deleted_at: null }]],
      ["s-at", [{ deleted_at: null }]],
    ]);
    expect(pick([atStart, CHARTED], blocks)?.id).toBe("s-charted");
  });

  it("8. ignores THIS appointment's linked session, even when it started earlier", () => {
    const linked = candidate("s-linked", "2026-08-06T13:55:00.000Z", {
      appointment_id: APPOINTMENT_ID,
    });
    const blocks = new Map([
      ["s-charted", [{ deleted_at: null }]],
      ["s-linked", [{ deleted_at: null }]],
    ]);
    const picked = pick([linked, CHARTED], blocks);
    expect(picked?.id).toBe("s-charted");
    expect(picked?.id).not.toBe("s-linked");
  });

  it("8b. excludes EVERY session linked to this appointment, not just one", () => {
    const a = candidate("s-linked-a", "2026-08-06T13:55:00.000Z", {
      appointment_id: APPOINTMENT_ID,
    });
    const b = candidate("s-linked-b", "2026-08-06T13:50:00.000Z", {
      appointment_id: APPOINTMENT_ID,
    });
    const blocks = new Map([
      ["s-charted", [{ deleted_at: null }]],
      ["s-linked-a", [{ deleted_at: null }]],
      ["s-linked-b", [{ deleted_at: null }]],
    ]);
    expect(pick([a, b, CHARTED], blocks)?.id).toBe("s-charted");
  });

  it("8c. a session linked to a DIFFERENT appointment is still eligible", () => {
    const other = candidate("s-other-appt", "2026-08-01T10:00:00.000Z", {
      appointment_id: "appt-9999",
    });
    const blocks = new Map([
      ["s-charted", [{ deleted_at: null }]],
      ["s-other-appt", [{ deleted_at: null }]],
    ]);
    expect(pick([other, CHARTED], blocks)?.id).toBe("s-other-appt");
  });

  it("9. selects a laser-only session — it IS the last treatment mid-transition", () => {
    const laser = candidate("s-laser", "2026-08-01T10:00:00.000Z", {
      laser_entries: [{ deleted_at: null }],
    });
    expect(pick([laser, CHARTED])?.id).toBe("s-laser");
  });

  it("10. selects a legacy entry-only session with no settings blocks", () => {
    const legacy = candidate("s-legacy", "2026-08-01T10:00:00.000Z", {
      electrolysis_entries: [{ deleted_at: null }],
    });
    expect(pick([legacy, CHARTED])?.id).toBe("s-legacy");
  });

  it("10b. a session whose only entries are soft-deleted is NOT charted", () => {
    const ghost = candidate("s-ghost", "2026-08-01T10:00:00.000Z", {
      electrolysis_entries: [{ deleted_at: "2026-08-01T11:00:00.000Z" }],
      laser_entries: [{ deleted_at: "2026-08-01T11:00:00.000Z" }],
    });
    expect(pick([ghost, CHARTED])?.id).toBe("s-charted");
  });

  it("11. a first-visit client yields no prior treatment at all", () => {
    expect(pick([], new Map())).toBeNull();
    const linkedOnly = candidate("s-linked", "2026-08-06T13:55:00.000Z", {
      appointment_id: APPOINTMENT_ID,
    });
    expect(
      pick([linkedOnly], new Map([["s-linked", [{ deleted_at: null }]]])),
    ).toBeNull();
  });

  it("12. the candidate window is bounded and deterministic", () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      candidate(`s-${String(i).padStart(2, "0")}`, `2026-0${(i % 7) + 1}-01T10:00:00.000Z`),
    );
    const first = chartedSessionCandidates(many, { before: APPT_STARTS_AT });
    const second = chartedSessionCandidates(many, { before: APPT_STARTS_AT });
    expect(first).toHaveLength(25);
    expect(first.map((s) => s.id)).toEqual(second.map((s) => s.id));
  });
});

describe("settings and outcomes — complete, per area, mode-valid", () => {
  it("13. every structured treatment area appears — never only the first", () => {
    const m = memoryOf();
    expect(m.areas[0].areaParts).toEqual(["Left Cheek", "Right Sideburn"]);
    expect(m.areas[0].areaLabel).toBe("Left Cheek · Right Sideburn");
    expect(m.areaHeadline).toBe("Left Cheek · Right Sideburn");
  });

  it("14. laterality appears on every area, including the legacy fallback", () => {
    const legacy = memoryOf({
      blocks: [
        block({
          structured_areas: null,
          primary_area: "Upper lip",
          side: "left",
        }),
      ],
    });
    expect(legacy.areas[0].areaParts).toEqual(["Left Upper lip"]);
  });

  it("15. block order is preserved and each block keeps its OWN settings", () => {
    const m = memoryOf({
      blocks: [
        block({
          id: "b2",
          sort_order: 2,
          mode: "thermo",
          machine_frequency: "27.12 MHz",
          minutes_performed: 12,
          probe_label: "Ballet F2",
          structured_areas: [{ area: "Chin", laterality: "midline" }],
          entries: [entry({ id: "e2", hairs_treated: 5 })],
        }),
        block(),
      ],
    });
    expect(m.areas.map((a) => a.key)).toEqual(["b1", "b2"]);
    expect(m.areas[0].setup.frequency).toBe("13.56 MHz");
    expect(m.areas[1].setup.frequency).toBe("27.12 MHz");
    expect(m.areas[0].setup.probeLine).toContain("Ballet F3");
    expect(m.areas[1].setup.probeLine).toContain("Ballet F2");
    expect(m.areas[1].setup.probeLine).not.toContain("Ballet F3");
    expect(m.areas[1].setup.modeLabel).toBe("Thermolysis");
    expect(m.areas[0].setup.modeLabel).toBe("Blend");
    expect(m.areas[0].outcome.minutes).toBe(30);
    expect(m.areas[1].outcome.minutes).toBe(12);
    expect(m.totalMinutes).toBe(42);
  });

  it("15b. the same block is never rendered twice", () => {
    const m = memoryOf({ blocks: [block(), block({ id: "b2", sort_order: 2 })] });
    expect(new Set(m.areas.map((a) => a.key)).size).toBe(m.areas.length);
  });

  it("16. readings are MODE-VALID — thermolysis never shows stale galvanic values", () => {
    const thermo = memoryOf({
      blocks: [
        block({
          mode: "thermo",
          entries: [entry({ mode: "thermo", galvanic_ma: 1.2, units_of_lye: 30 })],
        }),
      ],
    });
    const fields = thermo.areas[0].setup.readings.map((r) => r.field);
    expect(fields).not.toContain("galvanicMa");
    expect(fields).not.toContain("galvanicDurationSeconds");
    expect(fields).not.toContain("unitsOfLye");
    expect(fields).toContain("thermolysisDurationSeconds");

    const galv = memoryOf({
      blocks: [
        block({
          mode: "galv",
          entries: [entry({ mode: "galv", thermolysis_intensity_percent: 40 })],
        }),
      ],
    });
    const galvFields = galv.areas[0].setup.readings.map((r) => r.field);
    expect(galvFields).not.toContain("thermolysisIntensityPercent");
    expect(galvFields).not.toContain("thermolysisDurationSeconds");
    expect(galvFields).toContain("galvanicMa");
    expect(galvFields).not.toContain("energyLevel");

    const blendFields = memoryOf().areas[0].setup.readings.map((r) => r.field);
    expect(blendFields).toContain("galvanicMa");
    expect(blendFields).toContain("thermolysisDurationSeconds");
  });

  it("16b. the complete Phase-2 setup inventory is present for a blend block", () => {
    const a = memoryOf().areas[0];
    expect(a.setup.modeLabel).toBe("Blend");
    expect(a.setup.modalityLabel).toBeTruthy();
    expect(a.setup.frequency).toBe("13.56 MHz");
    expect(a.setup.energyLevel).toBe(14);
    const byField = Object.fromEntries(
      a.setup.readings.map((r) => [r.field, r.value]),
    );
    expect(byField.energyLevel).toBe("EL 14");
    expect(byField.unitsOfLye).toBe("30 UL");
    expect(byField.galvanicDurationSeconds).toBe("8s");
    expect(byField.galvanicMa).toBe("1.2 mA");
    expect(byField.thermolysisDurationSeconds).toBe("0.733 seconds");
    expect(byField.thermolysisIntensityPercent).toBe("40%");
    expect(byField.pulseCount).toBe("1 pulse");
    expect(a.setupRecorded).toBe(true);
  });

  it("16c. a single-pulse treatment shows no pulse delay", () => {
    const one = memoryOf({
      blocks: [block({ entries: [entry({ pulse_count: 1, pulse_delay_seconds: 0.25 })] })],
    });
    expect(
      one.areas[0].setup.readings.find((r) => r.field === "pulseDelay"),
    ).toBeUndefined();
    const two = memoryOf({
      blocks: [block({ entries: [entry({ pulse_count: 3, pulse_delay_seconds: 0.25 })] })],
    });
    expect(
      two.areas[0].setup.readings.find((r) => r.field === "pulseDelay")?.value,
    ).toBe("0.25s delay");
  });

  it("16d. divergent readings between passes are FLAGGED, not silently dropped", () => {
    const diverged = memoryOf({
      blocks: [
        block({
          entries: [
            entry({
              id: "e1",
              created_at: "2026-07-10T10:05:00.000Z",
              thermolysis_intensity_percent: 40,
            }),
            entry({
              id: "e2",
              created_at: "2026-07-10T10:20:00.000Z",
              thermolysis_intensity_percent: 55,
            }),
          ],
        }),
      ],
    });
    expect(diverged.areas[0].settingsChangedDuringSession).toBe(true);
    expect(
      diverged.areas[0].setup.readings.find(
        (r) => r.field === "thermolysisIntensityPercent",
      )?.value,
    ).toBe("40%");
  });

  it("16e. identical passes raise no false alarm", () => {
    const same = memoryOf({
      blocks: [
        block({
          entries: [
            entry({ id: "e1", created_at: "2026-07-10T10:05:00.000Z" }),
            entry({ id: "e2", created_at: "2026-07-10T10:20:00.000Z" }),
          ],
        }),
      ],
    });
    expect(same.areas[0].passCount).toBe(2);
    expect(same.areas[0].settingsChangedDuringSession).toBe(false);
    expect(memoryOf().areas[0].settingsChangedDuringSession).toBe(false);
  });

  it("16f. a soft-deleted divergent pass raises no alarm", () => {
    const m = memoryOf({
      blocks: [
        block({
          entries: [
            entry({ id: "e1", created_at: "2026-07-10T10:05:00.000Z" }),
            entry({
              id: "gone",
              created_at: "2026-07-10T10:20:00.000Z",
              deleted_at: "2026-07-10T11:00:00.000Z",
              thermolysis_intensity_percent: 99,
            }),
          ],
        }),
      ],
    });
    expect(m.areas[0].settingsChangedDuringSession).toBe(false);
  });

  it("17. the probe, its lot and the lot confirmation are shown", () => {
    expect(memoryOf().areas[0].setup.probeLine).toBe(
      "Ballet F3 · Lot #LOT-A12 (confirmed)",
    );
    const unconfirmed = memoryOf({
      blocks: [block({ probe_lot_confirmed: false })],
    });
    expect(unconfirmed.areas[0].setup.probeLine).toBe("Ballet F3 · Lot #LOT-A12");
  });

  it("18. multiple passes aggregate hairs and surface the pass count", () => {
    const m = memoryOf({
      blocks: [
        block({
          entries: [
            entry({ id: "e1", hairs_treated: 40, created_at: "2026-07-10T10:05:00.000Z" }),
            entry({ id: "e2", hairs_treated: 25, created_at: "2026-07-10T10:20:00.000Z" }),
          ],
        }),
      ],
    });
    expect(m.areas[0].outcome.hairs).toBe(65);
    expect(m.areas[0].passCount).toBe(2);
    expect(m.totalHairs).toBe(65);
  });

  it("19. soft-deleted passes contribute nothing — no hairs, no count, no note", () => {
    const m = memoryOf({
      blocks: [
        block({
          entries: [
            entry({ id: "e1", hairs_treated: 40 }),
            entry({
              id: "gone",
              hairs_treated: 9999,
              deleted_at: "2026-07-10T11:00:00.000Z",
              comments: "REMOVED PASS NOTE",
            }),
          ],
        }),
      ],
    });
    expect(m.areas[0].outcome.hairs).toBe(40);
    expect(m.areas[0].passCount).toBe(1);
    expect(JSON.stringify(m)).not.toMatch(/9999|REMOVED PASS NOTE/);
  });

  it("20. an absent value reads as absent — minutes, hairs and response are never fabricated", () => {
    const bare = memoryOf({
      blocks: [
        block({
          minutes_performed: null,
          tolerance_rating: null,
          reaction_type: null,
          reaction_notes: null,
          numbing_status: null,
          numbing_notes: null,
          caution_for_next_session: false,
          caution_note: null,
          entries: [],
        }),
      ],
    });
    const o = bare.areas[0].outcome;
    expect(o.minutes).toBeNull();
    expect(o.hairs).toBeNull();
    expect(o.toleranceLine).toBeNull();
    expect(o.responseLine).toBeNull();
    expect(o.cautionFlag).toBe(false);
    expect(bare.totalMinutes).toBeNull();
    expect(bare.totalHairs).toBeNull();
    expect(o.minutes).not.toBe(0);
    expect(o.hairs).not.toBe(0);
    expect(bare.areas[0].outcomeRecorded).toBe(false);
  });

  it("20a-note. zero HAIRS still read as absent — an inherited 1B rule, stated not hidden", () => {
    const zeroHairs = memoryOf({
      blocks: [block({ entries: [entry({ hairs_treated: 0 })] })],
    });
    expect(zeroHairs.areas[0].outcome.hairs).toBeNull();
  });

  it("20b. a genuinely recorded ZERO minute count is kept, not reported as absent", () => {
    const zero = memoryOf({
      blocks: [
        block({
          minutes_performed: 0,
          caution_for_next_session: false,
          caution_note: null,
          reaction_type: null,
          reaction_notes: null,
          tolerance_rating: null,
          numbing_status: null,
        }),
      ],
    });
    expect(zero.areas[0].outcome.minutes).toBe(0);
    expect(zero.areas[0].outcomeRecorded).toBe(true);
  });

  it("21. setup and outcome are separate groups on the model", () => {
    const a = memoryOf().areas[0];
    const setupKeys = Object.keys(a.setup);
    const outcomeKeys = Object.keys(a.outcome);
    expect(setupKeys.filter((k) => outcomeKeys.includes(k))).toEqual([]);
    expect(setupKeys.sort()).toEqual(
      ["energyLevel", "frequency", "modalityLabel", "modeLabel", "probeLine", "readings"].sort(),
    );
    expect(outcomeKeys.sort()).toEqual(
      [
        "cautionFlag",
        "cautionNote",
        "hairs",
        "minutes",
        "notes",
        "numbing",
        "responseLine",
        "responseNote",
        "toleranceLine",
      ].sort(),
    );
  });

  it("21b. the complete Phase-2 outcome inventory is present", () => {
    const o = memoryOf().areas[0].outcome;
    expect(o.minutes).toBe(30);
    expect(o.hairs).toBe(40);
    expect(o.numbing).toEqual({
      label: "Numbing used",
      note: "Emla 30 min before",
    });
    expect(o.toleranceLine).toBe("3/5 - Moderate discomfort");
    expect(o.responseLine).toBe("Mild redness");
    expect(o.responseNote).toBe("Settled within the hour");
    expect(o.cautionFlag).toBe(true);
    expect(o.cautionNote).toBe("Watch the sideburn");
    expect(memoryOf().areas[0].passCount).toBe(1);
  });

  it("21c. a caution FLAG with no note keeps its WARNING, not just a model field", () => {
    const flagged = memoryOf({
      blocks: [block({ caution_for_next_session: true, caution_note: null })],
    });
    expect(flagged.areas[0].outcome.cautionFlag).toBe(true);
    expect(flagged.areas[0].outcome.cautionNote).toBeNull();
    expect(flagged.notes.cautions).toHaveLength(1);
    expect(flagged.notes.cautions[0].text).toBe("Flagged to watch.");
    expect(flagged.notes.cautions[0].areaLabel).toBe(
      "Left Cheek · Right Sideburn",
    );
    expect(flagged.notes.hasAny).toBe(true);
  });

  it("21c-i. an area with only a pass note is NOT reported as 'Not recorded'", () => {
    const m = memoryOf({
      blocks: [
        block({
          minutes_performed: null,
          tolerance_rating: null,
          reaction_type: null,
          reaction_notes: null,
          numbing_status: null,
          numbing_notes: null,
          caution_for_next_session: false,
          caution_note: null,
          entries: [
            entry({
              hairs_treated: null,
              comments: "Client asked to stop early, felt faint",
            }),
          ],
        }),
      ],
    });
    expect(m.areas[0].outcome.notes).toEqual([
      "Client asked to stop early, felt faint",
    ]);
    expect(m.areas[0].outcomeRecorded).toBe(true);
  });

  it("21d. a flag WITH a note shows the note, not the placeholder", () => {
    const m = memoryOf();
    expect(m.notes.cautions[0].text).toBe("Watch the sideburn");
    expect(m.notes.cautions.map((c) => c.text)).not.toContain(
      "Flagged to watch.",
    );
  });

  it("21e. an unflagged area with no caution note produces no warning at all", () => {
    const calm = memoryOf({
      blocks: [block({ caution_for_next_session: false, caution_note: null })],
    });
    expect(calm.notes.cautions).toEqual([]);
  });

  it("22. the retired galvanic intensity is never present anywhere in the model", () => {
    const m = memoryOf({
      blocks: [
        block({
          entries: [
            {
              ...entry(),
              galvanic_intensity_percent: 88,
            } as PointOfCareEntry,
          ],
        }),
      ],
    });
    expect(JSON.stringify(m)).not.toMatch(/galvanic_intensity|galvanicIntensity/i);
    expect(JSON.stringify(m)).not.toMatch(/88/);
  });
});

const MULTILINE =
  "First paragraph about the treatment.\n\nSecond paragraph.\nThird line follows immediately.";

describe("narrative — complete, whole, grouped, deduplicated", () => {
  it("23. the prior session's general notes are shown in full", () => {
    const m = memoryOf({
      session: {
        id: "s",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: MULTILINE,
        next_session_note: null,
      },
    });
    expect(m.notes.general).toHaveLength(1);
    expect(m.notes.general[0].text).toBe(MULTILINE);
    expect(m.notes.general[0].label).toBe("Legacy session notes");
  });

  it("24. line breaks and blank lines are preserved exactly", () => {
    const m = memoryOf({
      session: {
        id: "s",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: MULTILINE,
        next_session_note: null,
      },
    });
    const text = m.notes.general[0].text;
    expect(text.split("\n")).toHaveLength(4);
    expect(text).toContain("\n\n");
    expect(text).not.toBe(MULTILINE.replace(/\s+/g, " "));
  });

  it("25. the next-visit note is its own labelled item, not part of the general blob", () => {
    const m = memoryOf();
    expect(m.notes.forNextVisit?.text).toBe("Start lower on the sideburn");
    expect(m.notes.forNextVisit?.label).toBe("For next visit");
    expect(m.notes.forNextVisit?.source).toBe("next_session_note");
    expect(m.notes.general.map((g) => g.text)).not.toContain(
      "Start lower on the sideburn",
    );
  });

  it("25b. the treatment's OWN plan is never replaced by a later visit's plan", () => {
    const m = memoryOf();
    expect(m.notes.forNextVisit?.text).toBe("Start lower on the sideburn");
  });

  it("25b-i. the card's plan slot carries no cross-visit provenance field", () => {
    const m = memoryOf();
    expect(m.notes).not.toHaveProperty("forNextVisitFromLaterVisit");
  });

  it("25c. a treatment with no plan of its own shows none in the card slot", () => {
    const m = memoryOf({
      session: {
        id: "s-charted",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: null,
        next_session_note: null,
      },
    });
    expect(m.notes.forNextVisit).toBeNull();
  });

  it("25d. the card slot always reflects the selected session's own note", () => {
    expect(memoryOf().notes.forNextVisit?.text).toBe("Start lower on the sideburn");
  });

  it("26. a caution is grouped to its own area", () => {
    const m = memoryOf({
      blocks: [
        block({ caution_note: "Sideburn was tender" }),
        block({
          id: "b2",
          sort_order: 2,
          structured_areas: [{ area: "Chin", laterality: "midline" }],
          caution_note: "Chin needs a lower EL",
        }),
      ],
    });
    expect(m.notes.cautions).toHaveLength(2);
    expect(m.notes.cautions[0]).toMatchObject({
      areaLabel: "Left Cheek · Right Sideburn",
      text: "Sideburn was tender",
    });
    expect(m.notes.cautions[1]).toMatchObject({
      areaLabel: "Midline Chin",
      text: "Chin needs a lower EL",
    });
  });

  it("27. a response note is grouped to its own area, and never repeated under every area", () => {
    const m = memoryOf({
      blocks: [
        block({ reaction_notes: "Redness settled in an hour" }),
        block({
          id: "b2",
          sort_order: 2,
          structured_areas: [{ area: "Chin", laterality: "midline" }],
          reaction_notes: null,
        }),
      ],
    });
    expect(m.notes.responses).toHaveLength(1);
    expect(m.notes.responses[0].areaKey).toBe("b1");
    expect(m.notes.responses[0].areaLabel).toBe("Left Cheek · Right Sideburn");
  });

  it("28. entry-level Additional notes are grouped under the correct area, oldest first", () => {
    const m = memoryOf({
      blocks: [
        block({
          entries: [
            entry({
              id: "e2",
              created_at: "2026-07-10T10:20:00.000Z",
              comments: "Second pass felt easier",
            }),
            entry({
              id: "e1",
              created_at: "2026-07-10T10:05:00.000Z",
              comments: "First pass was slow going",
            }),
          ],
        }),
        block({
          id: "b2",
          sort_order: 2,
          structured_areas: [{ area: "Chin", laterality: "midline" }],
          numbing_status: null,
          numbing_notes: null,
          entries: [entry({ id: "e3", comments: "Chin note" })],
        }),
      ],
    });
    const comments = m.notes.additional.filter(
      (n) => n.source === "entry_comments",
    );
    expect(comments.map((n) => n.text)).toEqual([
      "First pass was slow going",
      "Second pass felt easier",
      "Chin note",
    ]);
    expect(comments[0].areaKey).toBe("b1");
    expect(comments[2].areaKey).toBe("b2");
    expect(comments[0].label).toBe("Additional notes");
  });

  it("28b. numbing notes are carried as area narrative", () => {
    const numbing = memoryOf().notes.additional.find(
      (n) => n.source === "numbing_notes",
    );
    expect(numbing?.text).toBe("Emla 30 min before");
    expect(numbing?.areaLabel).toBe("Left Cheek · Right Sideburn");
  });

  it("29. no narrative is truncated at any length", () => {
    const long = "A".repeat(4000);
    const m = memoryOf({
      blocks: [block({ reaction_notes: long, caution_note: long })],
      session: {
        id: "s",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: long,
        next_session_note: null,
      },
    });
    expect(m.notes.general[0].text).toHaveLength(4000);
    expect(m.notes.responses[0].text).toHaveLength(4000);
    expect(m.notes.cautions[0].text).toHaveLength(4000);
    expect(JSON.stringify(m)).not.toContain("…");
  });

  it("30. the SAME sentence on two different areas keeps both, with provenance", () => {
    const shared = "Skin felt thin here.";
    const m = memoryOf({
      blocks: [
        block({ reaction_notes: shared }),
        block({
          id: "b2",
          sort_order: 2,
          structured_areas: [{ area: "Chin", laterality: "midline" }],
          reaction_notes: shared,
        }),
      ],
    });
    expect(m.notes.responses).toHaveLength(2);
    expect(m.notes.responses.map((r) => r.areaLabel)).toEqual([
      "Left Cheek · Right Sideburn",
      "Midline Chin",
    ]);
    expect(new Set(m.notes.responses.map((r) => r.key)).size).toBe(2);
  });

  it("31. the same source, area and text is never emitted twice", () => {
    const dup = "Identical pass note";
    const m = memoryOf({
      blocks: [
        block({
          entries: [
            entry({ id: "e1", created_at: "2026-07-10T10:05:00.000Z", comments: dup }),
            entry({ id: "e2", created_at: "2026-07-10T10:20:00.000Z", comments: dup }),
          ],
        }),
      ],
    });
    expect(
      m.notes.additional.filter((n) => n.text === dup),
    ).toHaveLength(1);
  });

  it("31b. next_session_note is never ALSO printed as a general note", () => {
    const same = "Start lower next time";
    const m = memoryOf({
      session: {
        id: "s",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: same,
        next_session_note: same,
      },
    });
    expect(m.notes.forNextVisit?.text).toBe(same);
    expect(m.notes.general).toHaveLength(0);
    const all = [
      ...m.notes.general,
      ...(m.notes.forNextVisit ? [m.notes.forNextVisit] : []),
      ...m.notes.cautions,
      ...m.notes.responses,
      ...m.notes.additional,
    ];
    expect(all.filter((n) => n.text === same)).toHaveLength(1);
  });

  it("31c. notes differing only by case or line break are two different notes", () => {
    const m = buildLastSessionNoteSections({
      session: { session_notes: null, next_session_note: null },
      areas: [],
      laserEntries: [
        { id: "l1", deleted_at: null, zone: "Chin", observation_notes: "Some redness" },
        { id: "l2", deleted_at: null, zone: "Chin", observation_notes: "some redness" },
      ],
    });
    expect(m.additional).toHaveLength(2);
  });

  it("32. structured observation chips never become free-text notes", () => {
    const m = memoryOf({
      blocks: [
        block({
          reaction_type: null,
          reaction_notes: null,
          numbing_status: null,
          numbing_notes: null,
          caution_for_next_session: false,
          caution_note: null,
          entries: [
            entry({
              observation_chips: ["Redness (erythema)", "Slight swelling (edema)"],
              comments: null,
            }),
          ],
        }),
      ],
      session: {
        id: "s",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: null,
        next_session_note: null,
      },
    });
    expect(m.areas[0].outcome.responseLine).toContain("Redness (erythema)");
    expect(m.notes.hasAny).toBe(false);
    expect(m.areas[0].outcome.notes).toEqual([]);
  });

  it("32b. a LEGACY pass's comments survive WHOLE — chip hydration must not eat them", () => {
    const m = memoryOf({
      blocks: [
        block({
          entries: [
            entry({
              observation_chips: [],
              comments: "Redness (erythema), client mentioned a new medication",
            }),
          ],
        }),
      ],
    });
    expect(m.areas[0].outcome.notes).toEqual([
      "Redness (erythema), client mentioned a new medication",
    ]);
    const note = m.notes.additional.find((n) => n.source === "entry_comments");
    expect(note?.text).toBe(
      "Redness (erythema), client mentioned a new medication",
    );
  });

  it("32c. a pass whose comments are ENTIRELY canonical tokens is not silently erased", () => {
    const m = memoryOf({
      blocks: [
        block({
          reaction_notes: null,
          caution_for_next_session: false,
          caution_note: null,
          numbing_status: null,
          numbing_notes: null,
          entries: [
            entry({
              observation_chips: [],
              comments: "Coarse hair, Deep follicles, Client tolerated well",
            }),
          ],
        }),
      ],
      session: {
        id: "s",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: null,
        next_session_note: null,
      },
    });
    expect(m.notes.hasAny).toBe(true);
    expect(m.areas[0].outcome.notes).toEqual([
      "Coarse hair, Deep follicles, Client tolerated well",
    ]);
  });

  it("32d. a STRUCTURED pass keeps its chips as response labels AND its note whole", () => {
    const m = memoryOf({
      blocks: [
        block({
          reaction_type: null,
          entries: [
            entry({
              observation_chips: ["Redness (erythema)"],
              comments: "settled within the hour",
            }),
          ],
        }),
      ],
    });
    expect(m.areas[0].outcome.responseLine).toContain("Redness (erythema)");
    expect(m.areas[0].outcome.notes).toEqual(["settled within the hour"]);
    expect(m.areas[0].outcome.notes.join()).not.toContain("Redness (erythema)");
  });

  it("33. no narrative at all produces the exact empty-state copy contract", () => {
    const m = memoryOf({
      blocks: [
        block({
          reaction_notes: null,
          caution_for_next_session: false,
          caution_note: null,
          numbing_status: null,
          numbing_notes: null,
          entries: [entry({ comments: null })],
        }),
      ],
      session: {
        id: "s",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: null,
        next_session_note: null,
      },
    });
    expect(m.notes.hasAny).toBe(false);
    expect(m.notes.general).toEqual([]);
    expect(m.notes.forNextVisit).toBeNull();
    expect(m.notes.cautions).toEqual([]);
    expect(m.notes.responses).toEqual([]);
    expect(m.notes.additional).toEqual([]);
    expect(NO_LAST_SESSION_NOTES_COPY).toBe(
      "No notes recorded at the last session.",
    );
  });

  it("33b. whitespace-only narrative is absent, not an empty bullet", () => {
    const m = memoryOf({
      blocks: [
        block({
          reaction_notes: "   ",
          caution_for_next_session: false,
          caution_note: "\n\n",
          numbing_notes: "  ",
          entries: [entry({ comments: "   " })],
        }),
      ],
      session: {
        id: "s",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: " \n ",
        next_session_note: "",
      },
    });
    expect(m.notes.hasAny).toBe(false);
  });

  it("33c. every narrative label comes from the shared source vocabulary", () => {
    const m = memoryOf();
    const items = [
      ...m.notes.general,
      ...(m.notes.forNextVisit ? [m.notes.forNextVisit] : []),
      ...m.notes.cautions,
      ...m.notes.responses,
      ...m.notes.additional,
    ];
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.label).toBe(NARRATIVE_SOURCE_LABELS[item.source]);
    }
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });

  it("33d. non-treatment records are structurally impossible to include", () => {
    const m = memoryOf();
    expect(JSON.stringify(m)).not.toMatch(
      /intake|consent|refund|cancellation|audit|pinned/i,
    );
  });
});

describe("blockless treatments — truthful, never 'not recorded'", () => {
  const laserEntries: PrepLaserEntry[] = [
    {
      id: "l1",
      deleted_at: null,
      zone: "Chin",
      observation_notes: "Zone cleared well.\nNo adverse response.",
    },
    { id: "l2", deleted_at: "2026-07-11T00:00:00.000Z", zone: "Neck", observation_notes: "GONE" },
  ];

  it("34. a laser-only treatment says what it IS, with no empty electrolysis shell", () => {
    const m = memoryOf({
      session: {
        id: "s-laser",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "laser",
        session_notes: "Full-face laser pass.",
        next_session_note: null,
      },
      blocks: [],
      laserEntries,
      hasLiveElectrolysisEntries: false,
    });
    expect(m.areas).toEqual([]);
    expect(m.blocklessNote).toBe(
      "This previous visit was charted as laser passes. Open the full chart to review what was recorded.",
    );
    expect(m.blocklessNote).not.toMatch(/not recorded/i);
    expect(m.areaHeadline).toBeNull();
  });

  it("35. a legacy entry-only treatment says what it IS", () => {
    const m = memoryOf({
      session: {
        id: "s-legacy",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: null,
        next_session_note: null,
      },
      blocks: [],
      hasLiveElectrolysisEntries: true,
    });
    expect(m.blocklessNote).toBe(
      "This previous visit contains legacy treatment entries without settings blocks. Open the full chart to review what was recorded.",
    );
    expect(m.blocklessNote).not.toMatch(/Area not recorded|Setup not recorded/i);
  });

  it("35b. a BLOCKLESS legacy pass's notes reach the card — they have no other channel", () => {
    const m = memoryOf({
      session: {
        id: "s-legacy",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: null,
        next_session_note: null,
      },
      blocks: [],
      hasLiveElectrolysisEntries: true,
      electrolysisEntries: [
        {
          id: "e1",
          block_id: null,
          deleted_at: null,
          area: "Chin",
          comments: "Legacy pass, no settings block.",
          created_at: "2026-07-10T10:05:00.000Z",
        },
        {
          id: "e2",
          block_id: null,
          deleted_at: "2026-07-11T00:00:00.000Z",
          area: "Neck",
          comments: "GONE",
          created_at: "2026-07-10T10:10:00.000Z",
        },
      ],
    });
    expect(m.notes.hasAny).toBe(true);
    const note = m.notes.additional.find((n) => n.source === "entry_comments");
    expect(note?.text).toBe("Legacy pass, no settings block.");
    expect(note?.areaLabel).toBe("Chin");
    expect(JSON.stringify(m)).not.toContain("GONE");
  });

  it("35b-i. a pass whose BLOCK was soft-deleted still reaches the notes", () => {
    const m = memoryOf({
      session: {
        id: "s",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: null,
        next_session_note: null,
      },
      blocks: [],
      hasLiveElectrolysisEntries: true,
      electrolysisEntries: [
        {
          id: "e1",
          block_id: "b-soft-deleted",
          deleted_at: null,
          area: "Chin",
          comments: "Reacted strongly on the chin — start lower",
        },
      ],
    });
    expect(m.notes.hasAny).toBe(true);
    expect(m.notes.additional[0].text).toBe(
      "Reacted strongly on the chin — start lower",
    );
  });

  it("35c. a pass that DOES belong to a block is not emitted twice", () => {
    const m = memoryOf({
      blocks: [
        block({
          entries: [entry({ id: "e1", comments: "Pass note on the block" })],
        }),
      ],
      electrolysisEntries: [
        {
          id: "e1",
          block_id: "b1",
          deleted_at: null,
          area: "Cheek",
          comments: "Pass note on the block",
          created_at: "2026-07-10T10:05:00.000Z",
        },
      ],
    });
    expect(
      m.notes.additional.filter((n) => n.text === "Pass note on the block"),
    ).toHaveLength(1);
  });

  it("35d. an orphan pass with no area is still shown, labelled honestly", () => {
    const m = memoryOf({
      session: {
        id: "s",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: null,
        next_session_note: null,
      },
      blocks: [],
      hasLiveElectrolysisEntries: true,
      electrolysisEntries: [
        { id: "e1", block_id: null, deleted_at: null, area: null, comments: "Orphan" },
      ],
    });
    expect(m.notes.additional[0].text).toBe("Orphan");
    expect(m.notes.additional[0].areaLabel).toBe(
      "Recorded without a treatment area",
    );
  });

  it("36. notes stay visible for a blockless treatment", () => {
    const m = memoryOf({
      session: {
        id: "s-laser",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "laser",
        session_notes: "Full-face laser pass.",
        next_session_note: "Reduce fluence next time",
      },
      blocks: [],
      laserEntries,
      hasLiveElectrolysisEntries: false,
    });
    expect(m.notes.hasAny).toBe(true);
    expect(m.notes.general[0].text).toBe("Full-face laser pass.");
    expect(m.notes.forNextVisit?.text).toBe("Reduce fluence next time");
    const laserNote = m.notes.additional.find(
      (n) => n.source === "laser_observation_notes",
    );
    expect(laserNote?.text).toBe("Zone cleared well.\nNo adverse response.");
    expect(laserNote?.areaLabel).toBe("Chin");
    expect(JSON.stringify(m)).not.toContain("GONE");
  });
});

describe("safety", () => {
  it("37. a malformed candidate never produces a broken full-chart link", () => {
    const m = memoryOf();
    expect(m.sessionId).toBe("s-charted");
    expect(m.sessionId).toBeTruthy();
    const bare = memoryOf({
      blocks: [
        block({
          id: "b-bare",
          structured_areas: null,
          primary_area: null,
          side: null,
          block_name: null,
        }),
      ],
    });
    expect(bare.areas[0].key).toBe("b-bare");
    expect(bare.areas[0].areaLabel).toBe("Treatment area 1");
    expect(bare.areas[0].areaParts).toEqual([]);
  });

  it("38. the builder is pure — it mutates nothing it was handed", () => {
    const blocks = [block()];
    const snapshot = JSON.stringify(blocks);
    buildAppointmentPrepMemory({
      session: {
        id: "s",
        started_at: "2026-07-10T10:00:00.000Z",
        modality: "electrolysis",
        session_notes: "x",
        next_session_note: "y",
      },
      blocks,
    });
    expect(JSON.stringify(blocks)).toBe(snapshot);
  });

  it("39. a superseding empty session is reported, not silently hidden", () => {
    expect(memoryOf({ supersededByEmptySession: true }).supersededByEmptySession).toBe(
      true,
    );
    expect(memoryOf().supersededByEmptySession).toBe(false);
  });
});

const TREAT = { sessionId: "s-jul20", startedAt: "2026-07-20T10:00:00.000Z" };
const NEWER_V = { sessionId: "s-aug5", startedAt: "2026-08-05T10:00:00.000Z" };
const OLDER_V = { sessionId: "s-jun1", startedAt: "2026-06-01T10:00:00.000Z" };

const OWN_PLAN = "Start lower on the sideburn";
const EXT_PLAN = "Client started doxycycline, do not treat";
const OWN_NOTES = "Tolerated well";
const EXT_NOTES = "Client reported new medication";

const model = (over: Parameters<typeof buildPrepProvenanceModel>[0]) =>
  buildPrepProvenanceModel(over);

const texts = (items: ReadonlyArray<{ text: string }>) => items.map((i) => i.text);

describe("provenance truth table — treatment + plan", () => {
  it("1. own plan, no external plan", () => {
    const r = model({ selected: TREAT, ownPlan: OWN_PLAN, windowPlan: { ...TREAT, text: OWN_PLAN } });
    expect(texts(r.owned)).toEqual([OWN_PLAN]);
    expect(r.owned[0].ownership).toBe("selected_treatment");
    expect(r.owned[0].chronology).toBe("same");
    expect(r.external).toEqual([]);
  });

  it("2. own plan + NEWER external plan — both survive, external attributed", () => {
    const r = model({
      selected: TREAT,
      ownPlan: OWN_PLAN,
      windowPlan: { ...NEWER_V, text: EXT_PLAN },
    });
    expect(texts(r.owned)).toEqual([OWN_PLAN]);
    expect(texts(r.external)).toEqual([EXT_PLAN]);
    expect(r.external[0].chronology).toBe("after_selected_treatment");
    expect(r.external[0].startedAt).toBe(NEWER_V.startedAt);
  });

  it("3. own plan + OLDER external note-bearing visit", () => {
    const r = model({
      selected: TREAT,
      ownPlan: OWN_PLAN,
      windowPlan: { ...OLDER_V, text: "Test patch before treating." },
    });
    expect(texts(r.owned)).toEqual([OWN_PLAN]);
    expect(r.external[0].chronology).toBe("before_selected_treatment");
  });

  it("4. NO own plan + NEWER external plan", () => {
    const r = model({ selected: TREAT, ownPlan: null, windowPlan: { ...NEWER_V, text: EXT_PLAN } });
    expect(r.owned).toEqual([]);
    expect(r.external[0].chronology).toBe("after_selected_treatment");
    expect(r.external[0].text).toBe(EXT_PLAN);
  });

  it("5. NO own plan + OLDER external plan — THE BLOCKER: never unattributed", () => {
    const r = model({
      selected: TREAT,
      ownPlan: null,
      windowPlan: { ...OLDER_V, text: "Test patch before treating." },
    });
    expect(r.owned).toEqual([]);
    expect(r.external).toHaveLength(1);
    expect(r.external[0].text).toBe("Test patch before treating.");
    expect(r.external[0].startedAt).toBe(OLDER_V.startedAt);
    expect(r.external[0].chronology).toBe("before_selected_treatment");
    expect(r.external[0].ownership).toBe("external_visit");
  });

  it("6. no charted treatment + plan-only prior visit", () => {
    const r = model({ selected: null, windowPlan: { ...NEWER_V, text: EXT_PLAN } });
    expect(r.owned).toEqual([]);
    expect(texts(r.external)).toEqual([EXT_PLAN]);
    expect(r.external[0].chronology).toBe("same");
  });
});

describe("provenance truth table — treatment + legacy session notes", () => {
  it("7. selected treatment owns the newest legacy notes", () => {
    const r = model({
      selected: TREAT,
      ownLegacyNotes: OWN_NOTES,
      windowLegacyNotes: { ...TREAT, text: OWN_NOTES },
    });
    expect(texts(r.owned)).toEqual([OWN_NOTES]);
    expect(r.external).toEqual([]);
  });

  it("8. a NEWER uncharted visit owns the legacy notes", () => {
    const r = model({
      selected: TREAT,
      ownLegacyNotes: OWN_NOTES,
      windowLegacyNotes: { ...NEWER_V, text: EXT_NOTES },
    });
    expect(texts(r.owned)).toEqual([OWN_NOTES]);
    expect(texts(r.external)).toEqual([EXT_NOTES]);
    expect(r.external[0].chronology).toBe("after_selected_treatment");
  });

  it("9. an OLDER external visit owns the legacy notes", () => {
    const r = model({
      selected: TREAT,
      windowLegacyNotes: { ...OLDER_V, text: EXT_NOTES },
    });
    expect(r.external[0].chronology).toBe("before_selected_treatment");
    expect(r.external[0].startedAt).toBe(OLDER_V.startedAt);
  });

  it("10. no treatment + legacy-note-only visit", () => {
    const r = model({ selected: null, windowLegacyNotes: { ...NEWER_V, text: EXT_NOTES } });
    expect(texts(r.external)).toEqual([EXT_NOTES]);
    expect(r.external[0].label).toBe("Legacy session notes");
  });
});

describe("provenance truth table — combined", () => {
  it("11. own plan + own session notes both render, both owned", () => {
    const r = model({ selected: TREAT, ownPlan: OWN_PLAN, ownLegacyNotes: OWN_NOTES });
    expect(texts(r.owned).sort()).toEqual([OWN_PLAN, OWN_NOTES].sort());
    expect(r.owned.every((i) => i.ownership === "selected_treatment")).toBe(true);
    expect(r.external).toEqual([]);
  });

  it("12. external plan + external legacy notes from the SAME visit", () => {
    const r = model({
      selected: TREAT,
      windowPlan: { ...NEWER_V, text: EXT_PLAN },
      windowLegacyNotes: { ...NEWER_V, text: EXT_NOTES },
    });
    expect(r.external).toHaveLength(2);
    expect(r.external.every((i) => i.chronology === "after_selected_treatment")).toBe(true);
    expect(new Set(r.external.map((i) => i.sessionId)).size).toBe(1);
  });

  it("13. external plan and external legacy notes from DIFFERENT visits", () => {
    const r = model({
      selected: TREAT,
      windowPlan: { ...NEWER_V, text: EXT_PLAN },
      windowLegacyNotes: { ...OLDER_V, text: EXT_NOTES },
    });
    expect(r.external).toHaveLength(2);
    const by = Object.fromEntries(r.external.map((i) => [i.source, i]));
    expect(by.next_session_note.chronology).toBe("after_selected_treatment");
    expect(by.session_notes.chronology).toBe("before_selected_treatment");
  });

  it("14. SAME text in plan + legacy notes on the SAME visit renders once", () => {
    const same = "Reduce intensity";
    const r = model({
      selected: TREAT,
      windowPlan: { ...NEWER_V, text: same },
      windowLegacyNotes: { ...NEWER_V, text: same },
    });
    expect(r.external).toHaveLength(1);
    expect(r.external[0].source).toBe("next_session_note");
  });

  it("14b. and the same collapse applies to the selected treatment's own columns", () => {
    const same = "Reduce intensity";
    const r = model({ selected: TREAT, ownPlan: same, ownLegacyNotes: same });
    expect(r.owned).toHaveLength(1);
    expect(r.owned[0].source).toBe("next_session_note");
  });

  it("15. SAME text on TWO DIFFERENT visits is never globally deduped", () => {
    const same = "Reduce intensity";
    const r = model({
      selected: TREAT,
      ownPlan: same,
      windowPlan: { ...NEWER_V, text: same },
    });
    expect(r.owned).toHaveLength(1);
    expect(r.external).toHaveLength(1);
    expect(r.owned[0].sessionId).not.toBe(r.external[0].sessionId);
    expect(r.external[0].chronology).toBe("after_selected_treatment");
  });

  it("15b. an external plan equal to the treatment's own plan is still shown", () => {
    const r = model({
      selected: TREAT,
      ownPlan: OWN_PLAN,
      windowPlan: { ...OLDER_V, text: OWN_PLAN },
    });
    expect(texts(r.owned)).toEqual([OWN_PLAN]);
    expect(texts(r.external)).toEqual([OWN_PLAN]);
  });
});

describe("provenance truth table — read state", () => {
  it("16. successful full read with everything present", () => {
    const r = model({
      selected: TREAT,
      ownPlan: OWN_PLAN,
      ownLegacyNotes: OWN_NOTES,
      windowPlan: { ...NEWER_V, text: EXT_PLAN },
      windowLegacyNotes: { ...NEWER_V, text: EXT_NOTES },
    });
    expect(r.owned).toHaveLength(2);
    expect(r.external).toHaveLength(2);
  });

  it("17. block-read failure + external plan — no treatment, plan attributed", () => {
    const r = model({ selected: null, windowPlan: { ...NEWER_V, text: EXT_PLAN } });
    expect(r.owned).toEqual([]);
    expect(texts(r.external)).toEqual([EXT_PLAN]);
  });

  it("18. block-read failure + external legacy note", () => {
    const r = model({ selected: null, windowLegacyNotes: { ...NEWER_V, text: EXT_NOTES } });
    expect(texts(r.external)).toEqual([EXT_NOTES]);
  });

  it("19. genuine first visit — nothing at all", () => {
    expect(model({ selected: null })).toEqual({ owned: [], external: [] });
  });

  it("20. no charted treatment but narrative exists", () => {
    const r = model({
      selected: null,
      windowPlan: { ...NEWER_V, text: EXT_PLAN },
      windowLegacyNotes: { ...OLDER_V, text: EXT_NOTES },
    });
    expect(r.owned).toEqual([]);
    expect(r.external).toHaveLength(2);
    expect(r.external.every((i) => i.ownership === "external_visit")).toBe(true);
  });
});

describe("provenance invariants", () => {
  it("no item ever claims a relationship the data cannot support", () => {
    const all = [
      model({ selected: TREAT, ownPlan: OWN_PLAN, windowPlan: { ...NEWER_V, text: EXT_PLAN } }),
      model({ selected: TREAT, windowPlan: { ...OLDER_V, text: EXT_PLAN } }),
      model({ selected: null, windowPlan: { ...NEWER_V, text: EXT_PLAN } }),
    ].flatMap((r) => [...r.owned, ...r.external]);
    expect(all.length).toBeGreaterThan(0);
    for (const i of all) {
      expect(["same", "before_selected_treatment", "after_selected_treatment"]).toContain(i.chronology);
      expect(JSON.stringify(i)).not.toMatch(/current|supersed|resolved|completed|still applies/i);
    }
  });

  it("a malformed timestamp yields no chronological claim", () => {
    const r = model({
      selected: TREAT,
      windowPlan: { sessionId: "s-bad", startedAt: "not-a-date", text: "x" },
    });
    expect(r.external[0].chronology).toBe("same");
  });

  it("every external item carries a date and a session, and keys are unique", () => {
    const r = model({
      selected: TREAT,
      windowPlan: { ...NEWER_V, text: EXT_PLAN },
      windowLegacyNotes: { ...OLDER_V, text: EXT_NOTES },
    });
    expect(r.external.every((i) => Boolean(i.startedAt) && Boolean(i.sessionId))).toBe(true);
    const keys = [...r.owned, ...r.external].map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("labels come from the shared vocabulary", () => {
    const r = model({
      selected: null,
      windowPlan: { ...NEWER_V, text: "p" },
      windowLegacyNotes: { ...OLDER_V, text: "n" },
    });
    for (const i of r.external) {
      expect(i.label).toBe(NARRATIVE_SOURCE_LABELS[i.source]);
    }
  });
});
