import { describe, expect, it } from "vitest";
import {
  buildTreatmentIntelligence,
  type IntelligenceSessionInput,
  type IntelligenceBlockInput,
} from "@/lib/sessions/treatment-intelligence";

function session(id: string, over: Partial<IntelligenceSessionInput> = {}): IntelligenceSessionInput {
  return {
    id,
    started_at: "2026-06-01T10:00:00Z",
    record_status: "draft",
    next_session_note: null,
    electrolysis_entries: [],
    laser_entries: [],
    ...over,
  };
}
function block(sessionId: string, over: Partial<IntelligenceBlockInput> = {}): IntelligenceBlockInput {
  return {
    session_id: sessionId,
    primary_area: "Chin",
    block_name: null,
    mode: "thermo",
    apilus_modality: null,
    energy_level: 40,
    machine_frequency: "13.56 MHz",
    probe_label: "Ballet F3",
    minutes_performed: 15,
    tolerance_rating: null,
    reaction_type: null,
    caution_for_next_session: false,
    caution_note: null,
    entry_hairs: [],
    ...over,
  };
}

describe("the empty destination the contained copy leaves does not read as performed", () => {
  it("an empty session (no blocks, no entries) is NOT charted and has 0 minutes", () => {
    const out = buildTreatmentIntelligence({
      sessionsNewestFirst: [session("dest")],
      blocks: [],
    });
    expect(out.charted).toBe(false);
    expect(out.overall.chartedSessions).toBe(0);
    expect(out.overall.minutes).toBeNull();
  });

  it("a session WITH a real saved block is charted and adds ONLY that block's minutes", () => {
    const out = buildTreatmentIntelligence({
      sessionsNewestFirst: [session("dest")],
      blocks: [block("dest", { minutes_performed: 15 })],
    });
    expect(out.charted).toBe(true);
    expect(out.overall.chartedSessions).toBe(1);
    expect(out.overall.minutes).toBe(15);
  });

  it("an empty destination alongside a real prior session adds nothing to the totals", () => {
    const out = buildTreatmentIntelligence({
      sessionsNewestFirst: [
        session("dest", { started_at: "2026-06-08T10:00:00Z" }),
        session("prior", { started_at: "2026-06-01T10:00:00Z" }),
      ],
      blocks: [block("prior", { minutes_performed: 12 })],
    });
    expect(out.overall.chartedSessions).toBe(1);
    expect(out.overall.minutes).toBe(12);
  });
});
