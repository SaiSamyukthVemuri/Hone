import { describe, expect, it } from "vitest";
import {
  buildAppointmentPrepMemory,
  buildPrepProvenanceModel,
  buildLastSessionNoteSections,
  NARRATIVE_SOURCE_LABELS,
  NO_LAST_SESSION_NOTES_COPY,
  type AppointmentPrepMemoryInput,
  type PrepLaserEntry,
  type PrepNarrativeRenderItem,
  type PrepOrphanEntry,
} from "@/lib/sessions/appointment-prep-memory";
import {
  chartedSessionCandidates,
  pickNewestChartedSession,
  type ChartedBlockRow,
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
type MemoryOver = Omit<Partial<AppointmentPrepMemoryInput>, "session"> & {
  session?: Partial<AppointmentPrepMemoryInput["session"]>;
};
function memoryOf({ session, ...over }: MemoryOver = {}) {
  return buildAppointmentPrepMemory({
    session: {
      id: "s-charted",
      started_at: "2026-07-10T10:00:00.000Z",
      modality: "electrolysis",
      session_notes: "Client tolerated the session well.",
      next_session_note: "Start lower on the sideburn",
      ...session,
    },
    blocks: [block()],
    ...over,
  });
}
type Memory = ReturnType<typeof memoryOf>;
const withBlock = (over: Partial<PointOfCareBlock>) => memoryOf({ blocks: [block(over)] });
const chinBlock = (over: Partial<PointOfCareBlock> = {}) =>
  block({
    id: "b2",
    sort_order: 2,
    structured_areas: [{ area: "Chin", laterality: "midline" }],
    ...over,
  });
const twoPasses = (first: Partial<PointOfCareEntry>, second: Partial<PointOfCareEntry>) => [
  entry({ id: "e1", created_at: "2026-07-10T10:05:00.000Z", ...first }),
  entry({ id: "e2", created_at: "2026-07-10T10:20:00.000Z", ...second }),
];
const readingOf = (m: Memory, field: string) =>
  m.areas[0].setup.readings.find((r) => r.field === field);
const allNotes = (m: Memory) => [
  ...m.notes.general,
  ...(m.notes.forNextVisit ? [m.notes.forNextVisit] : []),
  ...m.notes.cautions,
  ...m.notes.responses,
  ...m.notes.additional,
];
const NO_NOTES = { session_notes: null, next_session_note: null };
const QUIET: Partial<PointOfCareBlock> = {
  minutes_performed: null,
  tolerance_rating: null,
  reaction_type: null,
  reaction_notes: null,
  numbing_status: null,
  numbing_notes: null,
  caution_for_next_session: false,
  caution_note: null,
};
type Candidate = ChartedSessionCandidate & { appointment_id?: string | null };
function candidate(
  id: string,
  startedAt: string,
  over: Partial<Candidate> = {},
): Candidate {
  return { id, started_at: startedAt, ...over };
}
const CHARTED = candidate("s-charted", "2026-07-10T10:00:00.000Z");
const withBlocks = (...ids: string[]) =>
  new Map(ids.map((id): [string, ChartedBlockRow[]] => [id, [{ deleted_at: null }]]));
const BLOCKS = withBlocks("s-charted");
function pick(sessions: Candidate[], blocks = BLOCKS) {
  return pickNewestChartedSession(sessions, blocks, {
    before: APPT_STARTS_AT,
    excludeAppointmentId: APPOINTMENT_ID,
  });
}
describe("selection — the newest CHARTED treatment before this appointment", () => {
  it.each<{
    name: string;
    id: string;
    at?: string;
    over?: Partial<Candidate>;
    charted?: boolean;
    picked?: string;
  }>([
    {
      name: "1. selects the newest charted block session",
      id: "s-older",
      at: "2026-05-01T10:00:00.000Z",
      charted: true,
    },
    { name: "2. ignores a NEWER empty session — the defect this replaces", id: "s-empty" },
    {
      name: "3. ignores a newer uncharted administrative row even when it is the very newest",
      id: "s-admin",
      at: "2026-08-05T23:59:00.000Z",
    },
    {
      name: "4. ignores a deleted session",
      id: "s-del",
      over: { deleted_at: "2026-08-02T00:00:00.000Z" },
      charted: true,
    },
    {
      name: "5. ignores a void session",
      id: "s-void",
      over: { record_status: "void" },
      charted: true,
    },
    {
      name: "6. ignores a FUTURE session booked after this appointment",
      id: "s-future",
      at: "2026-09-01T10:00:00.000Z",
      charted: true,
    },
    {
      name: "7. ignores a session starting exactly AT the appointment start — the bound is strict",
      id: "s-at",
      at: APPT_STARTS_AT,
      charted: true,
    },
    {
      name: "8. ignores THIS appointment's linked session, even when it started earlier",
      id: "s-linked",
      at: "2026-08-06T13:55:00.000Z",
      over: { appointment_id: APPOINTMENT_ID },
      charted: true,
    },
    {
      name: "8c. a session linked to a DIFFERENT appointment is still eligible",
      id: "s-other-appt",
      over: { appointment_id: "appt-9999" },
      charted: true,
      picked: "s-other-appt",
    },
    {
      name: "9. selects a laser-only session — it IS the last treatment mid-transition",
      id: "s-laser",
      over: { laser_entries: [{ deleted_at: null }] },
      picked: "s-laser",
    },
    {
      name: "10. selects a legacy entry-only session with no settings blocks",
      id: "s-legacy",
      over: { electrolysis_entries: [{ deleted_at: null }] },
      picked: "s-legacy",
    },
    {
      name: "10b. a session whose only entries are soft-deleted is NOT charted",
      id: "s-ghost",
      over: {
        electrolysis_entries: [{ deleted_at: "2026-08-01T11:00:00.000Z" }],
        laser_entries: [{ deleted_at: "2026-08-01T11:00:00.000Z" }],
      },
    },
  ])(
    "$name",
    ({ id, at = "2026-08-01T10:00:00.000Z", over, charted, picked = "s-charted" }) => {
      const blocks = charted ? withBlocks("s-charted", id) : BLOCKS;
      expect(pick([candidate(id, at, over), CHARTED], blocks)?.id).toBe(picked);
    },
  );
  it("8b. excludes EVERY session linked to this appointment, not just one", () => {
    const linked = { appointment_id: APPOINTMENT_ID };
    const a = candidate("s-linked-a", "2026-08-06T13:55:00.000Z", linked);
    const b = candidate("s-linked-b", "2026-08-06T13:50:00.000Z", linked);
    const blocks = withBlocks("s-charted", "s-linked-a", "s-linked-b");
    expect(pick([a, b, CHARTED], blocks)?.id).toBe("s-charted");
  });
  it("11. a first-visit client yields no prior treatment at all", () => {
    expect(pick([], new Map())).toBeNull();
    const linkedOnly = candidate("s-linked", "2026-08-06T13:55:00.000Z", {
      appointment_id: APPOINTMENT_ID,
    });
    expect(pick([linkedOnly], withBlocks("s-linked"))).toBeNull();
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
    const legacy = withBlock({ structured_areas: null, primary_area: "Upper lip", side: "left" });
    expect(legacy.areas[0].areaParts).toEqual(["Left Upper lip"]);
  });
  it("15. block order is preserved and each block keeps its OWN settings", () => {
    const m = memoryOf({
      blocks: [
        chinBlock({
          mode: "thermo",
          machine_frequency: "27.12 MHz",
          minutes_performed: 12,
          probe_label: "Ballet F2",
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
  it.each<{ mode: string; over: Partial<PointOfCareEntry>; has: string[]; lacks: string[] }>([
    {
      mode: "thermo",
      over: { galvanic_ma: 1.2, units_of_lye: 30 },
      has: ["thermolysisDurationSeconds"],
      lacks: ["galvanicMa", "galvanicDurationSeconds", "unitsOfLye"],
    },
    {
      mode: "galv",
      over: { thermolysis_intensity_percent: 40 },
      has: ["galvanicMa"],
      lacks: ["thermolysisIntensityPercent", "thermolysisDurationSeconds", "energyLevel"],
    },
    { mode: "blend", over: {}, has: ["galvanicMa", "thermolysisDurationSeconds"], lacks: [] },
  ])(
    "16. readings are MODE-VALID — thermolysis never shows stale galvanic values ($mode)",
    ({ mode, over, has, lacks }) => {
      const m = withBlock({ mode, entries: [entry({ mode, ...over })] });
      const fields = m.areas[0].setup.readings.map((r) => r.field);
      for (const f of has) expect(fields).toContain(f);
      for (const f of lacks) expect(fields).not.toContain(f);
    },
  );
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
    const delay = (pulse_count: number) =>
      readingOf(
        withBlock({ entries: [entry({ pulse_count, pulse_delay_seconds: 0.25 })] }),
        "pulseDelay",
      );
    expect(delay(1)).toBeUndefined();
    expect(delay(3)?.value).toBe("0.25s delay");
  });
  it("16d. divergent readings between passes are FLAGGED, not silently dropped", () => {
    const diverged = withBlock({
      entries: twoPasses(
        { thermolysis_intensity_percent: 40 },
        { thermolysis_intensity_percent: 55 },
      ),
    });
    expect(diverged.areas[0].settingsChangedDuringSession).toBe(true);
    expect(readingOf(diverged, "thermolysisIntensityPercent")?.value).toBe("40%");
  });
  it("16e. identical passes raise no false alarm", () => {
    const same = withBlock({ entries: twoPasses({}, {}) });
    expect(same.areas[0].passCount).toBe(2);
    expect(same.areas[0].settingsChangedDuringSession).toBe(false);
    expect(memoryOf().areas[0].settingsChangedDuringSession).toBe(false);
  });
  it("16f. a soft-deleted divergent pass raises no alarm", () => {
    const m = withBlock({
      entries: twoPasses(
        {},
        { id: "gone", deleted_at: "2026-07-10T11:00:00.000Z", thermolysis_intensity_percent: 99 },
      ),
    });
    expect(m.areas[0].settingsChangedDuringSession).toBe(false);
  });
  it("17. the probe, its lot and the lot confirmation are shown", () => {
    expect(memoryOf().areas[0].setup.probeLine).toBe(
      "Ballet F3 · Lot #LOT-A12 (confirmed)",
    );
    const unconfirmed = withBlock({ probe_lot_confirmed: false });
    expect(unconfirmed.areas[0].setup.probeLine).toBe("Ballet F3 · Lot #LOT-A12");
  });
  it("18. multiple passes aggregate hairs and surface the pass count", () => {
    const m = withBlock({ entries: twoPasses({ hairs_treated: 40 }, { hairs_treated: 25 }) });
    expect(m.areas[0].outcome.hairs).toBe(65);
    expect(m.areas[0].passCount).toBe(2);
    expect(m.totalHairs).toBe(65);
  });
  it("19. soft-deleted passes contribute nothing — no hairs, no count, no note", () => {
    const m = withBlock({
      entries: [
        entry({ id: "e1", hairs_treated: 40 }),
        entry({
          id: "gone",
          hairs_treated: 9999,
          deleted_at: "2026-07-10T11:00:00.000Z",
          comments: "REMOVED PASS NOTE",
        }),
      ],
    });
    expect(m.areas[0].outcome.hairs).toBe(40);
    expect(m.areas[0].passCount).toBe(1);
    expect(JSON.stringify(m)).not.toMatch(/9999|REMOVED PASS NOTE/);
  });
  it("20. an absent value reads as absent — minutes, hairs and response are never fabricated", () => {
    const bare = withBlock({ ...QUIET, entries: [] });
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
    const zeroHairs = withBlock({ entries: [entry({ hairs_treated: 0 })] });
    expect(zeroHairs.areas[0].outcome.hairs).toBeNull();
  });
  it("20b. a genuinely recorded ZERO minute count is kept, not reported as absent", () => {
    const zero = withBlock({ ...QUIET, minutes_performed: 0 });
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
    expect(o.numbing).toEqual({ label: "Numbing used", note: "Emla 30 min before" });
    expect(o.toleranceLine).toBe("3/5 - Moderate discomfort");
    expect(o.responseLine).toBe("Mild redness");
    expect(o.responseNote).toBe("Settled within the hour");
    expect(o.cautionFlag).toBe(true);
    expect(o.cautionNote).toBe("Watch the sideburn");
    expect(memoryOf().areas[0].passCount).toBe(1);
  });
  it("21c. a caution FLAG with no note keeps its WARNING, not just a model field", () => {
    const flagged = withBlock({ caution_for_next_session: true, caution_note: null });
    expect(flagged.areas[0].outcome.cautionFlag).toBe(true);
    expect(flagged.areas[0].outcome.cautionNote).toBeNull();
    expect(flagged.notes.cautions).toHaveLength(1);
    expect(flagged.notes.cautions[0].text).toBe("Flagged to watch.");
    expect(flagged.notes.cautions[0].areaLabel).toBe("Left Cheek · Right Sideburn");
    expect(flagged.notes.hasAny).toBe(true);
  });
  it("21c-i. an area with only a pass note is NOT reported as 'Not recorded'", () => {
    const m = withBlock({
      ...QUIET,
      entries: [entry({ hairs_treated: null, comments: "Client asked to stop early, felt faint" })],
    });
    expect(m.areas[0].outcome.notes).toEqual(["Client asked to stop early, felt faint"]);
    expect(m.areas[0].outcomeRecorded).toBe(true);
  });
  it("21d. a flag WITH a note shows the note, not the placeholder", () => {
    const m = memoryOf();
    expect(m.notes.cautions[0].text).toBe("Watch the sideburn");
    expect(m.notes.cautions.map((c) => c.text)).not.toContain("Flagged to watch.");
  });
  it("21e. an unflagged area with no caution note produces no warning at all", () => {
    const calm = withBlock({ caution_for_next_session: false, caution_note: null });
    expect(calm.notes.cautions).toEqual([]);
  });
  it("22. the retired galvanic intensity is never present anywhere in the model", () => {
    const m = withBlock({
      entries: [{ ...entry(), galvanic_intensity_percent: 88 } as PointOfCareEntry],
    });
    expect(JSON.stringify(m)).not.toMatch(/galvanic_intensity|galvanicIntensity/i);
    expect(JSON.stringify(m)).not.toMatch(/88/);
  });
});
const MULTILINE =
  "First paragraph about the treatment.\n\nSecond paragraph.\nThird line follows immediately.";
describe("narrative — complete, whole, grouped, deduplicated", () => {
  it("23. the prior session's general notes are shown in full", () => {
    const m = memoryOf({ session: { session_notes: MULTILINE, next_session_note: null } });
    expect(m.notes.general).toHaveLength(1);
    expect(m.notes.general[0].text).toBe(MULTILINE);
    expect(m.notes.general[0].label).toBe("Legacy session notes");
  });
  it("24. line breaks and blank lines are preserved exactly", () => {
    const m = memoryOf({ session: { session_notes: MULTILINE, next_session_note: null } });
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
    expect(m.notes.general.map((g) => g.text)).not.toContain("Start lower on the sideburn");
  });
  it("25b-i. the card's plan slot carries no cross-visit provenance field", () => {
    expect(memoryOf().notes).not.toHaveProperty("forNextVisitFromLaterVisit");
  });
  it("25c. a treatment with no plan of its own shows none in the card slot", () => {
    expect(memoryOf({ session: NO_NOTES }).notes.forNextVisit).toBeNull();
  });
  it("26. a caution is grouped to its own area", () => {
    const m = memoryOf({
      blocks: [
        block({ caution_note: "Sideburn was tender" }),
        chinBlock({ caution_note: "Chin needs a lower EL" }),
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
        chinBlock({ reaction_notes: null }),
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
        chinBlock({
          numbing_status: null,
          numbing_notes: null,
          entries: [entry({ id: "e3", comments: "Chin note" })],
        }),
      ],
    });
    const comments = m.notes.additional.filter((n) => n.source === "entry_comments");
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
    const numbing = memoryOf().notes.additional.find((n) => n.source === "numbing_notes");
    expect(numbing?.text).toBe("Emla 30 min before");
    expect(numbing?.areaLabel).toBe("Left Cheek · Right Sideburn");
  });
  it("29. no narrative is truncated at any length", () => {
    const long = "A".repeat(4000);
    const m = memoryOf({
      blocks: [block({ reaction_notes: long, caution_note: long })],
      session: { session_notes: long, next_session_note: null },
    });
    expect(m.notes.general[0].text).toHaveLength(4000);
    expect(m.notes.responses[0].text).toHaveLength(4000);
    expect(m.notes.cautions[0].text).toHaveLength(4000);
    expect(JSON.stringify(m)).not.toContain("…");
  });
  it("30. the SAME sentence on two different areas keeps both, with provenance", () => {
    const shared = "Skin felt thin here.";
    const m = memoryOf({
      blocks: [block({ reaction_notes: shared }), chinBlock({ reaction_notes: shared })],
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
    const m = withBlock({ entries: twoPasses({ comments: dup }, { comments: dup }) });
    expect(m.notes.additional.filter((n) => n.text === dup)).toHaveLength(1);
  });
  it("31b. next_session_note is never ALSO printed as a general note", () => {
    const same = "Start lower next time";
    const m = memoryOf({ session: { session_notes: same, next_session_note: same } });
    expect(m.notes.forNextVisit?.text).toBe(same);
    expect(m.notes.general).toHaveLength(0);
    expect(allNotes(m).filter((n) => n.text === same)).toHaveLength(1);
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
          ...QUIET,
          entries: [
            entry({
              observation_chips: ["Redness (erythema)", "Slight swelling (edema)"],
              comments: null,
            }),
          ],
        }),
      ],
      session: NO_NOTES,
    });
    expect(m.areas[0].outcome.responseLine).toContain("Redness (erythema)");
    expect(m.notes.hasAny).toBe(false);
    expect(m.areas[0].outcome.notes).toEqual([]);
  });
  it("32b. a LEGACY pass's comments survive WHOLE — chip hydration must not eat them", () => {
    const legacy = "Redness (erythema), client mentioned a new medication";
    const m = withBlock({ entries: [entry({ observation_chips: [], comments: legacy })] });
    expect(m.areas[0].outcome.notes).toEqual([legacy]);
    const note = m.notes.additional.find((n) => n.source === "entry_comments");
    expect(note?.text).toBe(legacy);
  });
  it("32c. a pass whose comments are ENTIRELY canonical tokens is not silently erased", () => {
    const tokens = "Coarse hair, Deep follicles, Client tolerated well";
    const m = memoryOf({
      blocks: [block({ ...QUIET, entries: [entry({ observation_chips: [], comments: tokens })] })],
      session: NO_NOTES,
    });
    expect(m.notes.hasAny).toBe(true);
    expect(m.areas[0].outcome.notes).toEqual([tokens]);
  });
  it("32d. a STRUCTURED pass keeps its chips as response labels AND its note whole", () => {
    const m = withBlock({
      reaction_type: null,
      entries: [
        entry({ observation_chips: ["Redness (erythema)"], comments: "settled within the hour" }),
      ],
    });
    expect(m.areas[0].outcome.responseLine).toContain("Redness (erythema)");
    expect(m.areas[0].outcome.notes).toEqual(["settled within the hour"]);
    expect(m.areas[0].outcome.notes.join()).not.toContain("Redness (erythema)");
  });
  it("33. no narrative at all produces the exact empty-state copy contract", () => {
    const m = memoryOf({
      blocks: [block({ ...QUIET, entries: [entry({ comments: null })] })],
      session: NO_NOTES,
    });
    expect(m.notes.hasAny).toBe(false);
    expect(m.notes.general).toEqual([]);
    expect(m.notes.forNextVisit).toBeNull();
    expect(m.notes.cautions).toEqual([]);
    expect(m.notes.responses).toEqual([]);
    expect(m.notes.additional).toEqual([]);
    expect(NO_LAST_SESSION_NOTES_COPY).toBe("No notes recorded at the last session.");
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
      session: { session_notes: " \n ", next_session_note: "" },
    });
    expect(m.notes.hasAny).toBe(false);
  });
  it("33c. every narrative label comes from the shared source vocabulary", () => {
    const items = allNotes(memoryOf());
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.label).toBe(NARRATIVE_SOURCE_LABELS[item.source]);
    }
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });
  it("33d. non-treatment records are structurally impossible to include", () => {
    expect(JSON.stringify(memoryOf())).not.toMatch(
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
  const blockless = (over: MemoryOver) =>
    memoryOf({ session: NO_NOTES, blocks: [], hasLiveElectrolysisEntries: true, ...over });
  const laser = (next_session_note: string | null) =>
    blockless({
      session: { modality: "laser", session_notes: "Full-face laser pass.", next_session_note },
      laserEntries,
      hasLiveElectrolysisEntries: false,
    });
  const orphan = (over: PrepOrphanEntry): PrepOrphanEntry => ({
    id: "e1",
    block_id: null,
    deleted_at: null,
    area: "Chin",
    ...over,
  });
  it("34. a laser-only treatment says what it IS, with no empty electrolysis shell", () => {
    const m = laser(null);
    expect(m.areas).toEqual([]);
    expect(m.blocklessNote).toBe(
      "This previous visit was charted as laser passes. Open the full chart to review what was recorded.",
    );
    expect(m.blocklessNote).not.toMatch(/not recorded/i);
    expect(m.areaHeadline).toBeNull();
  });
  it("35. a legacy entry-only treatment says what it IS", () => {
    const m = blockless({});
    expect(m.blocklessNote).toBe(
      "This previous visit contains legacy treatment entries without settings blocks. Open the full chart to review what was recorded.",
    );
    expect(m.blocklessNote).not.toMatch(/Area not recorded|Setup not recorded/i);
  });
  it("35b. a BLOCKLESS legacy pass's notes reach the card — they have no other channel", () => {
    const m = blockless({
      electrolysisEntries: [
        orphan({
          comments: "Legacy pass, no settings block.",
          created_at: "2026-07-10T10:05:00.000Z",
        }),
        orphan({
          id: "e2",
          deleted_at: "2026-07-11T00:00:00.000Z",
          area: "Neck",
          comments: "GONE",
          created_at: "2026-07-10T10:10:00.000Z",
        }),
      ],
    });
    expect(m.notes.hasAny).toBe(true);
    const note = m.notes.additional.find((n) => n.source === "entry_comments");
    expect(note?.text).toBe("Legacy pass, no settings block.");
    expect(note?.areaLabel).toBe("Chin");
    expect(JSON.stringify(m)).not.toContain("GONE");
  });
  it("35b-i. a pass whose BLOCK was soft-deleted still reaches the notes", () => {
    const comments = "Reacted strongly on the chin — start lower";
    const m = blockless({ electrolysisEntries: [orphan({ block_id: "b-soft-deleted", comments })] });
    expect(m.notes.hasAny).toBe(true);
    expect(m.notes.additional[0].text).toBe(comments);
  });
  it("35c. a pass that DOES belong to a block is not emitted twice", () => {
    const comments = "Pass note on the block";
    const m = memoryOf({
      blocks: [block({ entries: [entry({ id: "e1", comments })] })],
      electrolysisEntries: [
        orphan({
          block_id: "b1",
          area: "Cheek",
          comments,
          created_at: "2026-07-10T10:05:00.000Z",
        }),
      ],
    });
    expect(m.notes.additional.filter((n) => n.text === comments)).toHaveLength(1);
  });
  it("35d. an orphan pass with no area is still shown, labelled honestly", () => {
    const m = blockless({ electrolysisEntries: [orphan({ area: null, comments: "Orphan" })] });
    expect(m.notes.additional[0].text).toBe("Orphan");
    expect(m.notes.additional[0].areaLabel).toBe("Recorded without a treatment area");
  });
  it("36. notes stay visible for a blockless treatment", () => {
    const m = laser("Reduce fluence next time");
    expect(m.notes.hasAny).toBe(true);
    expect(m.notes.general[0].text).toBe("Full-face laser pass.");
    expect(m.notes.forNextVisit?.text).toBe("Reduce fluence next time");
    const laserNote = m.notes.additional.find((n) => n.source === "laser_observation_notes");
    expect(laserNote?.text).toBe("Zone cleared well.\nNo adverse response.");
    expect(laserNote?.areaLabel).toBe("Chin");
    expect(JSON.stringify(m)).not.toContain("GONE");
  });
});
describe("safety", () => {
  it("37. a malformed candidate never produces a broken full-chart link", () => {
    expect(memoryOf().sessionId).toBe("s-charted");
    const bare = withBlock({
      id: "b-bare",
      structured_areas: null,
      primary_area: null,
      side: null,
      block_name: null,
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
const PATCH = "Test patch before treating.";
const SAME = "Reduce intensity";
const AFTER = "after_selected_treatment";
const BEFORE = "before_selected_treatment";
const model = (over: Parameters<typeof buildPrepProvenanceModel>[0]) =>
  buildPrepProvenanceModel(over);
type ProvenanceRow = {
  name: string;
  input: Parameters<typeof buildPrepProvenanceModel>[0];
  owned: Array<Partial<PrepNarrativeRenderItem>>;
  external: Array<Partial<PrepNarrativeRenderItem>>;
};
const expectProvenance = ({ input, owned, external }: ProvenanceRow) =>
  expect(model(input)).toMatchObject({ owned, external });
describe("provenance truth table — treatment + plan", () => {
  it.each<ProvenanceRow>([
    {
      name: "1. own plan, no external plan",
      input: { selected: TREAT, ownPlan: OWN_PLAN, windowPlan: { ...TREAT, text: OWN_PLAN } },
      owned: [{ text: OWN_PLAN, ownership: "selected_treatment", chronology: "same" }],
      external: [],
    },
    {
      name: "2. own plan + NEWER external plan — both survive, external attributed",
      input: { selected: TREAT, ownPlan: OWN_PLAN, windowPlan: { ...NEWER_V, text: EXT_PLAN } },
      owned: [{ text: OWN_PLAN }],
      external: [{ text: EXT_PLAN, chronology: AFTER, startedAt: NEWER_V.startedAt }],
    },
    {
      name: "3. own plan + OLDER external note-bearing visit",
      input: { selected: TREAT, ownPlan: OWN_PLAN, windowPlan: { ...OLDER_V, text: PATCH } },
      owned: [{ text: OWN_PLAN }],
      external: [{ chronology: BEFORE }],
    },
    {
      name: "4. NO own plan + NEWER external plan",
      input: { selected: TREAT, ownPlan: null, windowPlan: { ...NEWER_V, text: EXT_PLAN } },
      owned: [],
      external: [{ text: EXT_PLAN, chronology: AFTER }],
    },
    {
      name: "5. NO own plan + OLDER external plan — THE BLOCKER: never unattributed",
      input: { selected: TREAT, ownPlan: null, windowPlan: { ...OLDER_V, text: PATCH } },
      owned: [],
      external: [
        {
          text: PATCH,
          startedAt: OLDER_V.startedAt,
          chronology: BEFORE,
          ownership: "external_visit",
        },
      ],
    },
    {
      name: "6. no charted treatment + plan-only prior visit",
      input: { selected: null, windowPlan: { ...NEWER_V, text: EXT_PLAN } },
      owned: [],
      external: [{ text: EXT_PLAN, chronology: "same" }],
    },
  ])("$name", expectProvenance);
});
describe("provenance truth table — treatment + legacy session notes", () => {
  it.each<ProvenanceRow>([
    {
      name: "7. selected treatment owns the newest legacy notes",
      input: {
        selected: TREAT,
        ownLegacyNotes: OWN_NOTES,
        windowLegacyNotes: { ...TREAT, text: OWN_NOTES },
      },
      owned: [{ text: OWN_NOTES }],
      external: [],
    },
    {
      name: "8. a NEWER uncharted visit owns the legacy notes",
      input: {
        selected: TREAT,
        ownLegacyNotes: OWN_NOTES,
        windowLegacyNotes: { ...NEWER_V, text: EXT_NOTES },
      },
      owned: [{ text: OWN_NOTES }],
      external: [{ text: EXT_NOTES, chronology: AFTER }],
    },
    {
      name: "9. an OLDER external visit owns the legacy notes",
      input: { selected: TREAT, windowLegacyNotes: { ...OLDER_V, text: EXT_NOTES } },
      owned: [],
      external: [{ chronology: BEFORE, startedAt: OLDER_V.startedAt }],
    },
    {
      name: "10. no treatment + legacy-note-only visit",
      input: { selected: null, windowLegacyNotes: { ...NEWER_V, text: EXT_NOTES } },
      owned: [],
      external: [{ text: EXT_NOTES, label: "Legacy session notes" }],
    },
  ])("$name", expectProvenance);
});
describe("provenance truth table — combined", () => {
  it.each<ProvenanceRow>([
    {
      name: "11. own plan + own session notes both render, both owned",
      input: { selected: TREAT, ownPlan: OWN_PLAN, ownLegacyNotes: OWN_NOTES },
      owned: [
        { text: OWN_PLAN, ownership: "selected_treatment" },
        { text: OWN_NOTES, ownership: "selected_treatment" },
      ],
      external: [],
    },
    {
      name: "12. external plan + external legacy notes from the SAME visit",
      input: {
        selected: TREAT,
        windowPlan: { ...NEWER_V, text: EXT_PLAN },
        windowLegacyNotes: { ...NEWER_V, text: EXT_NOTES },
      },
      owned: [],
      external: [
        { chronology: AFTER, sessionId: NEWER_V.sessionId },
        { chronology: AFTER, sessionId: NEWER_V.sessionId },
      ],
    },
    {
      name: "13. external plan and external legacy notes from DIFFERENT visits",
      input: {
        selected: TREAT,
        windowPlan: { ...NEWER_V, text: EXT_PLAN },
        windowLegacyNotes: { ...OLDER_V, text: EXT_NOTES },
      },
      owned: [],
      external: [
        { source: "next_session_note", chronology: AFTER },
        { source: "session_notes", chronology: BEFORE },
      ],
    },
    {
      name: "14. SAME text in plan + legacy notes on the SAME visit renders once",
      input: {
        selected: TREAT,
        windowPlan: { ...NEWER_V, text: SAME },
        windowLegacyNotes: { ...NEWER_V, text: SAME },
      },
      owned: [],
      external: [{ source: "next_session_note" }],
    },
    {
      name: "14b. and the same collapse applies to the selected treatment's own columns",
      input: { selected: TREAT, ownPlan: SAME, ownLegacyNotes: SAME },
      owned: [{ source: "next_session_note" }],
      external: [],
    },
    {
      name: "15. SAME text on TWO DIFFERENT visits is never globally deduped",
      input: { selected: TREAT, ownPlan: SAME, windowPlan: { ...NEWER_V, text: SAME } },
      owned: [{ text: SAME, sessionId: TREAT.sessionId }],
      external: [{ text: SAME, sessionId: NEWER_V.sessionId, chronology: AFTER }],
    },
    {
      name: "15b. an external plan equal to the treatment's own plan is still shown",
      input: { selected: TREAT, ownPlan: OWN_PLAN, windowPlan: { ...OLDER_V, text: OWN_PLAN } },
      owned: [{ text: OWN_PLAN }],
      external: [{ text: OWN_PLAN }],
    },
  ])("$name", expectProvenance);
});
describe("provenance truth table — read state", () => {
  it.each<ProvenanceRow>([
    {
      name: "16. successful full read with everything present",
      input: {
        selected: TREAT,
        ownPlan: OWN_PLAN,
        ownLegacyNotes: OWN_NOTES,
        windowPlan: { ...NEWER_V, text: EXT_PLAN },
        windowLegacyNotes: { ...NEWER_V, text: EXT_NOTES },
      },
      owned: [{}, {}],
      external: [{}, {}],
    },
    {
      name: "20. no charted treatment but narrative exists",
      input: {
        selected: null,
        windowPlan: { ...NEWER_V, text: EXT_PLAN },
        windowLegacyNotes: { ...OLDER_V, text: EXT_NOTES },
      },
      owned: [],
      external: [{ ownership: "external_visit" }, { ownership: "external_visit" }],
    },
  ])("$name", expectProvenance);
  it("19. genuine first visit — nothing at all", () => {
    expect(model({ selected: null })).toEqual({ owned: [], external: [] });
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
