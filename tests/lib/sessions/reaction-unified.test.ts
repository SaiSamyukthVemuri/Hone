import { describe, expect, it } from "vitest";
import {
  reactionLabelsFromChips,
  unifiedReactionLabels,
  effectiveReactionLabel,
  notableReactionLabel,
  hasAnyReaction,
} from "@/lib/sessions/reaction-unified";
import { toggleFindingChip, hydrateLegacyChips } from "@/lib/observation-chips";
import { buildClientsNeedingAttention } from "@/lib/dashboard/clients-needing-attention";
import { buildTreatmentIntelligence } from "@/lib/sessions/treatment-intelligence";
import {
  buildLastSessionSummary,
  type ClinicalSummaryBlock,
} from "@/lib/sessions/clinical-summary";

describe("unified reaction helpers", () => {
  it("classifies responses by the EXPLICIT contract — coded labels plus the safety-relevant labels", () => {
    expect(
      reactionLabelsFromChips(["Coarse hair", "Redness (erythema)", "Sensitive skin"]),
    ).toEqual(["Redness (erythema)", "Sensitive skin"]);
    expect(reactionLabelsFromChips(["Swelling", "Coarse hair"])).toEqual(["Swelling"]);
  });

  it("ordinary observation chips are still NEVER a response signal", () => {
    expect(
      reactionLabelsFromChips([
        "Coarse hair",
        "Fine hair",
        "Deep follicles",
        "Curved follicles",
        "Shallow follicles",
        "Dehydrated follicles",
        "Lots of anagen",
        "Lots of catagen",
        "Lots of telogen",
        "Client tolerated well",
        "Hyperpigmentation",
      ]),
    ).toEqual([]);
  });

  it("never substring-matches a clinically distinct label into a response", () => {
    expect(reactionLabelsFromChips(["Follicular erythema"])).toEqual([]);
    expect(reactionLabelsFromChips(["Follicular edema"])).toEqual([]);
  });

  it("(1) historical reaction_type is a reaction signal", () => {
    expect(notableReactionLabel("swelling", [])).toBe("Swelling");
    expect(hasAnyReaction("mild_redness", [])).toBe(true);
  });

  it("(2) a reaction captured only in observation_chips is a reaction signal", () => {
    expect(notableReactionLabel(null, [["Irritation"]])).toBe("Irritation");
    expect(hasAnyReaction(null, [["Mild redness"]])).toBe(true);
  });

  it("(3) the same reaction in both fields is deduplicated", () => {
    expect(unifiedReactionLabels("swelling", [["Swelling", "Coarse hair"]])).toEqual(["Swelling"]);
  });

  it("(4) ordinary observation chips never create a reaction signal", () => {
    expect(notableReactionLabel(null, [["Coarse hair", "Ingrown hair"]])).toBeNull();
    expect(hasAnyReaction(null, [["Coarse hair"]])).toBe(false);
  });

  it("(5) 'No visible reaction' is never notable and never suppresses a real reaction", () => {
    expect(notableReactionLabel("none", [])).toBeNull();
    expect(notableReactionLabel(null, [["No visible reaction"]])).toBeNull();
    expect(notableReactionLabel(null, [["No visible reaction", "Swelling"]])).toBe("Swelling");
    expect(unifiedReactionLabels(null, [["No visible reaction", "Swelling"]])).toEqual([
      "No visible reaction",
      "Swelling",
    ]);
  });

  it("(6) multiple reaction chips retain ALL of them", () => {
    expect(unifiedReactionLabels(null, [["Mild redness", "Swelling", "Coarse hair"]])).toEqual([
      "Mild redness",
      "Swelling",
    ]);
  });

  it("(7) attention picks the HIGHEST-severity notable by the explicit enum order (not wording)", () => {
    expect(notableReactionLabel(null, [["Moderate redness", "Irritation"]])).toBe("Irritation");
    expect(notableReactionLabel("moderate_redness", [["Swelling"]])).toBe("Swelling");
    expect(notableReactionLabel("mild_redness", [])).toBeNull();
  });

  it("effectiveReactionLabel prefers legacy reaction_type, else the first reaction chip", () => {
    expect(effectiveReactionLabel("mild_redness", [["Swelling"]])).toBe("Mild redness");
    expect(effectiveReactionLabel(null, [["Swelling", "Irritation"]])).toBe("Swelling");
  });

  it("A1 each safety-relevant label is a clinical response signal", () => {
    for (const label of [
      "Redness (erythema)",
      "Slight swelling (edema)",
      "Sensitive skin",
    ]) {
      expect(reactionLabelsFromChips([label])).toEqual([label]);
      expect(hasAnyReaction(null, [[label]])).toBe(true);
      expect(unifiedReactionLabels(null, [[label]])).toEqual([label]);
    }
  });

  it("A2 severity follows the EXISTING enum ordering via each label's coded peer", () => {
    expect(notableReactionLabel(null, [["Slight swelling (edema)"]])).toBe(
      "Slight swelling (edema)",
    );
    expect(notableReactionLabel(null, [["Sensitive skin"]])).toBe("Sensitive skin");
    expect(
      notableReactionLabel(null, [["Slight swelling (edema)", "Sensitive skin"]]),
    ).toBe("Sensitive skin");
    expect(
      notableReactionLabel(null, [["Sensitive skin", "Irritation"]]),
    ).toBe("Irritation");
  });

  it("A3 Redness (erythema) is a response but NOT notable — it maps to mild_redness", () => {
    expect(hasAnyReaction(null, [["Redness (erythema)"]])).toBe(true);
    expect(unifiedReactionLabels(null, [["Redness (erythema)"]])).toEqual([
      "Redness (erythema)",
    ]);
    expect(notableReactionLabel(null, [["Redness (erythema)"]])).toBeNull();
    expect(notableReactionLabel("mild_redness", [])).toBeNull();
  });

  it("A4 legacy spellings resolve through the alias map and classify identically", () => {
    expect(reactionLabelsFromChips(["Erythema"])).toEqual(["Redness (erythema)"]);
    expect(reactionLabelsFromChips(["Redness"])).toEqual(["Redness (erythema)"]);
    expect(reactionLabelsFromChips(["Slight edema"])).toEqual([
      "Slight swelling (edema)",
    ]);
    expect(reactionLabelsFromChips(["Slight swelling"])).toEqual([
      "Slight swelling (edema)",
    ]);
    expect(notableReactionLabel(null, [["Slight edema"]])).toBe(
      "Slight swelling (edema)",
    );
  });

  it("A5 'No visible reaction' never suppresses a safety-relevant response", () => {
    expect(
      notableReactionLabel("none", [["Slight swelling (edema)"]]),
    ).toBe("Slight swelling (edema)");
    expect(effectiveReactionLabel("none", [["Redness (erythema)"]])).toBe(
      "Redness (erythema)",
    );
    expect(
      effectiveReactionLabel(null, [["No visible reaction", "Sensitive skin"]]),
    ).toBe("Sensitive skin");
    expect(effectiveReactionLabel("none", [])).toBe("No visible reaction");
    expect(notableReactionLabel("none", [])).toBeNull();
  });

  it("A6 multiple responses across mixed sources are all retained and deduped", () => {
    expect(
      unifiedReactionLabels("swelling", [
        ["Redness (erythema)", "Coarse hair"],
        ["Sensitive skin", "Swelling"],
      ]),
    ).toEqual(["Swelling", "Redness (erythema)", "Sensitive skin"]);
  });

  it("A7 unknown chip values never become a response", () => {
    expect(reactionLabelsFromChips(["Something nobody defined"])).toEqual([]);
    expect(hasAnyReaction(null, [["Something nobody defined"]])).toBe(false);
    expect(notableReactionLabel(null, [[42, null, { a: 1 }]])).toBeNull();
  });

  it("A8 prose is never guessed into a response; an exact legacy token is not prose", () => {
    const { chips, freeText } = hydrateLegacyChips(
      "Redness (erythema), Coarse hair, client mentioned some redness after",
    );
    expect(chips).toEqual(["Redness (erythema)", "Coarse hair"]);
    expect(freeText).toBe("client mentioned some redness after");

    const coded = hydrateLegacyChips("Swelling, Coarse hair");
    expect(coded.chips).toEqual(["Coarse hair"]);
    expect(coded.freeText).toBe("Swelling");
  });
});

describe("toggleFindingChip — prevents contradictory reaction combinations", () => {
  it("selecting 'No visible reaction' removes any real reaction chips", () => {
    expect(toggleFindingChip(["Swelling", "Coarse hair"], "No visible reaction")).toEqual([
      "Coarse hair",
      "No visible reaction",
    ]);
  });
  it("selecting a real reaction removes 'No visible reaction'", () => {
    expect(toggleFindingChip(["No visible reaction", "Coarse hair"], "Swelling")).toEqual([
      "Coarse hair",
      "Swelling",
    ]);
  });
  it("multiple REAL reactions may coexist", () => {
    expect(toggleFindingChip(["Mild redness", "Coarse hair"], "Swelling")).toEqual([
      "Mild redness",
      "Coarse hair",
      "Swelling",
    ]);
  });
  it("ordinary observation chips toggle freely and never affect reactions", () => {
    expect(toggleFindingChip(["Swelling"], "Coarse hair")).toEqual(["Swelling", "Coarse hair"]);
  });
  it("deselecting never triggers exclusivity", () => {
    expect(toggleFindingChip(["Swelling", "No visible reaction"], "No visible reaction")).toEqual([
      "Swelling",
    ]);
  });
});

describe("legacy comments hydration NEVER string-guesses a reaction from free text", () => {
  it("an observation token still promotes to a chip", () => {
    expect(hydrateLegacyChips("Coarse hair, tender near jaw").chips).toEqual(["Coarse hair"]);
  });
  it("a free-text token equal to a reaction label stays as free-text, not a coded reaction", () => {
    const r = hydrateLegacyChips("Swelling, tender");
    expect(r.chips).toEqual([]);
    expect(r.freeText).toContain("Swelling");
  });
});

const SESSION = {
  id: "s1",
  client_id: "c1",
  client_name: "A",
  started_at: "2026-06-01T10:00:00Z",
  next_session_note: null,
};

describe("Clients needing attention — unified", () => {
  function block(over: Partial<Parameters<typeof buildClientsNeedingAttention>[1][number]> = {}) {
    return {
      session_id: "s1",
      caution_for_next_session: false,
      caution_note: null,
      reaction_type: null,
      tolerance_rating: null,
      observation_chips_list: [],
      ...over,
    };
  }
  it("(1) historical reaction_type still flags the client", () => {
    const r = buildClientsNeedingAttention([SESSION], [block({ reaction_type: "swelling" })], { limit: 5, scanCapped: false });
    expect(r.clients[0]?.notableReactionLabel).toBe("Swelling");
  });
  it("(2) a reaction only in observation_chips also flags the client", () => {
    const r = buildClientsNeedingAttention([SESSION], [block({ observation_chips_list: [["Irritation"]] })], { limit: 5, scanCapped: false });
    expect(r.clients[0]?.notableReactionLabel).toBe("Irritation");
  });

  it("D1 a safety-relevant NOTABLE response flags the client", () => {
    for (const label of ["Slight swelling (edema)", "Sensitive skin"]) {
      const r = buildClientsNeedingAttention(
        [SESSION],
        [block({ observation_chips_list: [[label, "Coarse hair"]] })],
        { limit: 5, scanCapped: false },
      );
      expect(r.clients[0]?.notableReactionLabel).toBe(label);
      expect(r.clients[0]?.previewLine).toBe(`Latest recorded reaction: ${label}`);
    }
  });

  it("D2 Redness (erythema) alone does NOT raise a dashboard alert", () => {
    const r = buildClientsNeedingAttention(
      [SESSION],
      [block({ observation_chips_list: [["Redness (erythema)"]] })],
      { limit: 5, scanCapped: false },
    );
    expect(r.totalClients).toBe(0);
  });

  it("D3 a legacy 'none' block never suppresses a safety-relevant response", () => {
    const r = buildClientsNeedingAttention(
      [SESSION],
      [block({ reaction_type: "none", observation_chips_list: [["Sensitive skin"]] })],
      { limit: 5, scanCapped: false },
    );
    expect(r.clients[0]?.notableReactionLabel).toBe("Sensitive skin");
  });
  it("(4) ordinary observation chips do NOT flag; (5) 'No visible reaction' does NOT flag", () => {
    const r = buildClientsNeedingAttention(
      [SESSION],
      [block({ observation_chips_list: [["Coarse hair", "No visible reaction"]] })],
      { limit: 5, scanCapped: false },
    );
    expect(r.clients[0]?.notableReactionLabel ?? null).toBeNull();
  });
});

describe("Treatment intelligence — unified", () => {
  function block(over = {}) {
    return {
      session_id: "s1",
      primary_area: "Chin",
      block_name: null,
      mode: "blend",
      apilus_modality: null,
      energy_level: null,
      machine_frequency: null,
      probe_label: null,
      minutes_performed: null,
      tolerance_rating: null,
      reaction_type: null,
      observation_chips_list: [],
      caution_for_next_session: false,
      caution_note: null,
      entry_hairs: [],
      ...over,
    };
  }
  it("(10) latest reaction reads the unified representation and retains all", () => {
    const intel = buildTreatmentIntelligence({
      sessionsNewestFirst: [{ id: "s1", started_at: "2026-06-01T10:00:00Z", record_status: "draft", electrolysis_entries: [], laser_entries: [] }],
      blocks: [block({ observation_chips_list: [["Mild redness", "Swelling"]] })],
    });
    expect(intel.latestReactionLabel).toBe("Mild redness, Swelling");
  });
  it("legacy reaction_type still summarized", () => {
    const intel = buildTreatmentIntelligence({
      sessionsNewestFirst: [{ id: "s1", started_at: "2026-06-01T10:00:00Z", record_status: "draft", electrolysis_entries: [], laser_entries: [] }],
      blocks: [block({ reaction_type: "swelling" })],
    });
    expect(intel.latestReactionLabel).toBe("Swelling");
    expect(intel.commonReactionLabel).toBe("Swelling");
  });

  it("D4 safety-relevant responses reach treatment intelligence", () => {
    const intel = buildTreatmentIntelligence({
      sessionsNewestFirst: [{ id: "s1", started_at: "2026-06-01T10:00:00Z", record_status: "draft", electrolysis_entries: [], laser_entries: [] }],
      blocks: [
        block({
          observation_chips_list: [
            ["Redness (erythema)", "Sensitive skin", "Coarse hair"],
          ],
        }),
      ],
    });
    expect(intel.latestReactionLabel).toBe("Redness (erythema), Sensitive skin");
  });
});

describe("Clinical summary — unified reaction line", () => {
  function block(over: Partial<ClinicalSummaryBlock> = {}): ClinicalSummaryBlock {
    return {
      sort_order: 1,
      block_name: null,
      primary_area: "Chin",
      side: null,
      custom_area_detail: null,
      mode: "blend",
      apilus_modality: null,
      energy_level: null,
      minutes_performed: null,
      probe_label: null,
      tolerance_rating: null,
      reaction_type: null,
      reaction_notes: null,
      caution_for_next_session: false,
      caution_note: null,
      observation_chips_list: [],
      ...over,
    };
  }
  it("(11) reads reactions from observation_chips too, retaining all", () => {
    const s = buildLastSessionSummary({
      blocks: [block({ observation_chips_list: [["Mild redness", "Swelling"]] })],
      nextSessionNote: null,
    });
    expect(s.areas[0]?.reactionLine).toBe("Mild redness, Swelling");
  });
  it("legacy reaction_type still shows", () => {
    const s = buildLastSessionSummary({
      blocks: [block({ reaction_type: "irritation" })],
      nextSessionNote: null,
    });
    expect(s.areas[0]?.reactionLine).toBe("Irritation");
  });

  it("D5 the prior-visit response line picks up safety-relevant responses", () => {
    const s = buildLastSessionSummary({
      blocks: [
        block({
          observation_chips_list: [
            ["Slight swelling (edema)", "Lots of anagen"],
          ],
        }),
      ],
      nextSessionNote: null,
    });
    expect(s.areas[0]?.reactionLine).toBe("Slight swelling (edema)");
  });
});
