import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntelligenceComparison } from "@/components/intelligence-comparison";
import { demoHistory } from "@/lib/treatment-review/intelligence";
import { changedFacts, profileComparisons, rankingInput, validateSelection } from "@/lib/treatment-review/intelligence-profile";

const { studioId, clientId, visits } = demoHistory;
const sessions = visits.map(v => ({ ...v, modality: "electrolysis", deleted_at: null }));
const blocks = visits.flatMap(v => v.blocks.map(b => ({
  ...b,
  session_id: v.id,
  electrolysis_entries: [{ deleted_at: "2026-12-15", observation_chips: ["Swelling"] }],
})));
const now = Date.parse("2026-12-26T00:00:00Z");

describe("profile intelligence", () => {
  it("renders dated source links without calling the model and ignores deleted observations", () => {
    const html = renderToStaticMarkup(createElement(IntelligenceComparison, {
      studioId, clientId, sessions, blocks, now, zone: "America/Toronto",
    }));
    expect(html).toContain("/clients/example-client/sessions/third");
    expect(html).toContain("/clients/example-client/sessions/second");
    expect(html).toContain("Mild redness");
    expect(html).not.toContain("Swelling");
    expect(html).toContain("Highlight changes");
  });

  it("excludes future sessions, foreign blocks and laser history, refusing scope mismatches", () => {
    const rows = profileComparisons(studioId, clientId,
      [sessions[0], { ...sessions[1], modality: "laser" }, sessions[2]], blocks, Date.parse("2026-12-01"));
    expect(rows).toHaveLength(1);
    expect(rows?.[0].latest.sessionId).toBe("first");
    expect(profileComparisons("other", clientId, sessions, blocks, now)).toBeNull();
    expect(profileComparisons(studioId, clientId, sessions, [], now)).toEqual([]);
  });

  it("supplies category metadata only and rejects invented IDs or generated prose", () => {
    const rows = profileComparisons(studioId, clientId, sessions, blocks, now);
    const input = rankingInput(changedFacts(rows ?? []));
    expect(input).toEqual([
      { id: 0, areaIndex: 0, category: "Energy level", cautionAdded: false },
      { id: 1, areaIndex: 0, category: "Reaction", cautionAdded: false },
    ]);
    expect(validateSelection({ ids: [1, 0] }, input.length)).toEqual([1, 0]);
    for (const bad of [null, {}, { ids: [1], advice: "text" }, { ids: [0, 0] }, { ids: [2] },
      { ids: [-1] }, { ids: ["1"] }, { ids: [0.5] }, { ids: [] }]) {
      expect(validateSelection(bad, input.length)).toBeNull();
    }
  });
});
