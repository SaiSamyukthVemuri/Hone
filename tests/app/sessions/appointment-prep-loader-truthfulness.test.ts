import { beforeEach, describe, expect, it, vi } from "vitest";

const STUDIO = "11111111-1111-1111-1111-111111111111";
const CLIENT = "22222222-2222-2222-2222-222222222222";
const APPOINTMENT = "33333333-3333-3333-3333-333333333333";
const APPT_STARTS_AT = "2026-08-06T14:00:00.000Z";

const DOXYCYCLINE = "Client started doxycycline, do not treat";
const LEGACY_NOTES = "Consultation only.\nDiscussed spacing the next visits.";

type Row = Record<string, unknown>;

function sessionRow(over: Partial<Row> = {}): Row {
  return {
    id: "s-1",
    started_at: "2026-07-10T10:00:00.000Z",
    modality: "electrolysis",
    record_status: "draft",
    deleted_at: null,
    appointment_id: null,
    session_notes: null,
    next_session_note: null,
    electrolysis_entries: [],
    laser_entries: [],
    ...over,
  };
}

function blockRow(over: Partial<Row> = {}): Row {
  return {
    id: "b-1",
    session_id: "s-1",
    sort_order: 1,
    primary_area: "Cheek",
    minutes_performed: 30,
    deleted_at: null,
    structured_areas: [],
    ...over,
  };
}

type Outcome = { data: unknown; error: unknown };
let sessionsOutcome: Outcome;
let blocksOutcome: Outcome;
const consoleErrors: string[] = [];

function makeClient() {
  const chain = (outcome: Outcome) => {
    const self: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "lt", "in", "order"]) {
      self[m] = () => self;
    }
    self.limit = async () => outcome;
    self.order = (..._a: unknown[]) => {
      const t = { ...self } as Record<string, unknown>;
      t.then = (resolve: (v: Outcome) => unknown) => resolve(outcome);
      return t;
    };
    return self;
  };
  return {
    from: (table: string) =>
      chain(table === "sessions" ? sessionsOutcome : blocksOutcome),
  };
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => makeClient(),
}));

const { loadLastChartedTreatmentForClient } = await import(
  "@/lib/sessions/last-treatment-loader"
);

function load() {
  return loadLastChartedTreatmentForClient({
    studioId: STUDIO,
    clientId: CLIENT,
    before: APPT_STARTS_AT,
    excludeAppointmentId: APPOINTMENT,
  });
}

beforeEach(() => {
  sessionsOutcome = { data: [], error: null };
  blocksOutcome = { data: [], error: null };
  consoleErrors.length = 0;
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
    consoleErrors.push(String(a[0]));
  });
});

describe("R1. a failed block read is reported as UNAVAILABLE, never as absence", () => {
  it("sets unavailable=true when the batched block read errors", async () => {
    sessionsOutcome = { data: [sessionRow()], error: null };
    blocksOutcome = { data: null, error: { code: "57014", message: "timeout" } };

    const r = await load();

    expect(r.unavailable).toBe(true);
    expect(r.treatment).toBeNull();
  });

  it("POSITIVE CONTROL — successful reads with nothing charted are NOT unavailable", async () => {
    sessionsOutcome = { data: [sessionRow()], error: null };
    blocksOutcome = { data: [], error: null };

    const r = await load();

    expect(r.unavailable).toBe(false);
    expect(r.treatment).toBeNull();
  });

  it("a candidate-read failure is also unavailable, and loads no narrative", async () => {
    sessionsOutcome = { data: null, error: { code: "42501", message: "denied" } };

    const r = await load();

    expect(r.unavailable).toBe(true);
    expect(r.narrative.plan).toBeNull();
    expect(r.narrative.legacySessionNotes).toBeNull();
  });

  it("logs classification only — no raw message, no client/session id", async () => {
    sessionsOutcome = { data: [sessionRow()], error: null };
    blocksOutcome = { data: null, error: { code: "57014", message: "SELECT ... FROM session_blocks" } };

    await load();

    expect(consoleErrors.length).toBeGreaterThan(0);
    const logged = consoleErrors.join("\n");
    expect(logged).toContain("last_charted_treatment_blocks_read_failed");
    expect(logged).toContain("57014");
    expect(logged).not.toContain("SELECT");
    expect(logged).not.toContain(CLIENT);
    expect(logged).not.toContain("s-1");
  });
});

describe("R2. an UNCHARTED prior visit still surfaces its next-visit plan", () => {
  const planOnly = () =>
    sessionRow({
      id: "s-consult",
      next_session_note: DOXYCYCLINE,
      electrolysis_entries: [],
      laser_entries: [],
    });

  it("the plan survives when no candidate qualifies as charted", async () => {
    sessionsOutcome = { data: [planOnly()], error: null };
    blocksOutcome = { data: [], error: null };

    const r = await load();

    expect(r.narrative.plan?.text).toBe(DOXYCYCLINE);
    expect(r.narrative.plan?.sessionId).toBe("s-consult");
  });

  it("and NO treatment is fabricated from it — the selector is untouched", async () => {
    sessionsOutcome = { data: [planOnly()], error: null };
    blocksOutcome = { data: [], error: null };

    const r = await load();

    expect(r.treatment).toBeNull();
    expect(r.unavailable).toBe(false);
  });

  it("the empty-state branch cannot hide it — narrative is non-empty", async () => {
    sessionsOutcome = { data: [planOnly()], error: null };
    blocksOutcome = { data: [], error: null };

    const r = await load();
    const hasNarrative =
      r.narrative.plan != null || r.narrative.legacySessionNotes != null;
    expect(hasNarrative).toBe(true);
  });
});

describe("R3. legacy session_notes on an uncharted newest row still has a channel", () => {
  it("surfaces the newest eligible row's session_notes", async () => {
    sessionsOutcome = {
      data: [sessionRow({ id: "s-newest", session_notes: LEGACY_NOTES })],
      error: null,
    };
    blocksOutcome = { data: [], error: null };

    const r = await load();

    expect(r.narrative.legacySessionNotes?.text).toBe(LEGACY_NOTES);
    expect(r.narrative.legacySessionNotes?.sessionId).toBe("s-newest");
    expect(r.narrative.legacySessionNotes?.text).toContain("\n");
  });

  it("takes the NEWEST row, not a scan — matching the pre-1D rule", async () => {
    sessionsOutcome = {
      data: [
        sessionRow({ id: "s-newest", started_at: "2026-07-20T10:00:00.000Z" }),
        sessionRow({ id: "s-older", started_at: "2026-07-01T10:00:00.000Z", session_notes: "older" }),
      ],
      error: null,
    };
    blocksOutcome = { data: [], error: null };

    const r = await load();
    expect(r.narrative.legacySessionNotes).toBeNull();
  });
});

describe("R4. a genuine first visit stays a calm, truthful empty state", () => {
  it("no treatment, no narrative, not unavailable", async () => {
    sessionsOutcome = { data: [], error: null };
    blocksOutcome = { data: [], error: null };

    const r = await load();

    expect(r.treatment).toBeNull();
    expect(r.unavailable).toBe(false);
    expect(r.narrative.plan).toBeNull();
    expect(r.narrative.legacySessionNotes).toBeNull();
  });
});

describe("R5. a partial failure keeps the narrative that WAS loaded", () => {
  it("block read fails, but the safety-relevant plan survives", async () => {
    sessionsOutcome = {
      data: [
        sessionRow({
          id: "s-charted",
          next_session_note: DOXYCYCLINE,
          session_notes: LEGACY_NOTES,
          electrolysis_entries: [{ id: "e1", block_id: "b-1", created_at: "x", deleted_at: null }],
        }),
      ],
      error: null,
    };
    blocksOutcome = { data: null, error: { code: "PGRST200", message: "schema cache" } };

    const r = await load();

    expect(r.unavailable).toBe(true);
    expect(r.treatment).toBeNull();
    expect(r.narrative.plan?.text).toBe(DOXYCYCLINE);
    expect(r.narrative.legacySessionNotes?.text).toBe(LEGACY_NOTES);
  });

  it("no partial treatment settings are presented as complete", async () => {
    sessionsOutcome = { data: [sessionRow({ next_session_note: DOXYCYCLINE })], error: null };
    blocksOutcome = { data: null, error: { code: "57014", message: "timeout" } };

    const r = await load();
    expect(r.treatment).toBeNull();
  });
});

describe("R6. when a treatment IS selected the card owns the narrative", () => {
  it("returns a treatment AND the narrative, so the page can render one surface", async () => {
    sessionsOutcome = {
      data: [
        sessionRow({
          id: "s-1",
          next_session_note: DOXYCYCLINE,
          session_notes: LEGACY_NOTES,
        }),
      ],
      error: null,
    };
    blocksOutcome = { data: [blockRow()], error: null };

    const r = await load();

    expect(r.treatment).not.toBeNull();
    expect(r.unavailable).toBe(false);
    expect(r.narrative.plan?.text).toBe(DOXYCYCLINE);
  });
});
