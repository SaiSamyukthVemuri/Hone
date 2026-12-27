import { describe, expect, it } from "vitest";
import { compareTreatments, demoHistory, type TreatmentHistory } from "@/lib/treatment-review/intelligence";

const [first, second, latest] = demoHistory.visits;
const block = first.blocks[0];
const read = (...visits: TreatmentHistory["visits"]) => compareTreatments({ ...demoHistory, visits });

describe("treatment comparisons", () => {
  it("pairs only the two newest visits to the same area and links each source", () => {
    const [chin, lip] = read(second, latest, first);
    expect(chin).toMatchObject({
      area: "Chin", visits: 3, warning: null,
      latest: { startedAt: latest.started_at, href: "/clients/example-client/sessions/third" },
      previous: { sessionId: "second" },
    });
    expect(chin.fields.filter(f => f.changed)).toEqual([
      { label: "Energy level", before: "4", after: "3", changed: true },
      { label: "Reaction", before: "Mild redness", after: "No visible reaction", changed: true },
    ]);
    expect(lip.previous).toBeNull();
    expect(lip.fields.find(f => f.label === "Reaction")?.after).toBeNull();
    expect(lip.fields.some(f => f.changed)).toBe(false);
  });

  it("preserves a note-only caution without reproducing private text", () => {
    const [row] = read({ ...first, blocks: [{ ...block, caution_note: "Private sample" }] });
    expect(row.fields.find(f => f.label === "Caution flag")?.after).toEqual("Flagged");
    expect(JSON.stringify(row)).not.toContain("Private sample");
  });

  it("uses editable charts and excludes empty, deleted or void charts", () => {
    expect(read({ ...first, record_status: "draft" })).toHaveLength(1);
    expect(read({ ...first, deleted_at: latest.started_at }, { ...second, blocks: [] }, { ...latest, record_status: "void" })).toEqual([]);
  });

  it("keeps opposite sides separate and prioritizes structured areas", () => {
    const rows = read({ ...first, blocks: [{ ...block, side: "left" }] }, {
      ...latest, blocks: [{ ...block, side: "left", structured_areas: [{ area: "Chin", laterality: "right" }] }],
    });
    expect(rows.map(r => r.area)).toEqual(["Right Chin", "Left Chin"]);
  });

  it("does not attribute a shared response to either individual area", () => {
    const rows = read({ ...first, blocks: [{ ...block, structured_areas: [
      { area: "Chin", laterality: "midline" }, { area: "Neck", laterality: "midline" },
    ] }] });
    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.warning && !row.fields.length)).toBe(true);
  });

  it("does not silently pick a setting when blocks or timestamps are ambiguous", () => {
    expect(read(first, { ...latest, blocks: [block, block] })[0].fields).toEqual([]);
    expect(read(first, { ...latest, started_at: first.started_at })[0].fields).toEqual([]);
  });

  it("does not compare energy across machines or interpret missing values as zero", () => {
    const [row] = read(first, { ...latest, blocks: [{ ...block, studio_machine_id: null, energy_level: 0, probe_label: null }] });
    expect(row.warning).toContain("Energy");
    expect(row.fields.some(f => f.changed)).toBe(false);
    expect(row.fields.find(f => f.label === "Energy level")?.after).toEqual("0");
  });

  it("refuses mixed histories, ambiguous identifiers and undated records", () => {
    for (const override of [{ studio_id: "other" }, { client_id: "other" }, { id: first.id }, { started_at: "" }]) {
      expect(() => read(first, { ...latest, ...override })).toThrow();
    }
  });
});
