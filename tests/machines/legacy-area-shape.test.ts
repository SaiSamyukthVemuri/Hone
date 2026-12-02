import { describe, expect, it } from "vitest";
import { LEGACY_KEPT_TITLE, normalizeLegacyArea, legacyPassRows } from "@/lib/machines/legacy-area-shape";

// HON-8: ONE reader of a legacy area, as the chart displays it, feeds the preview AND the carry-forward. One fixture per legacy shape.
const flat = (g: { rows: { label: string; value: string }[] }[]) => g.flatMap((x) => x.rows.map((r) => `${r.label}=${r.value}`));

describe("legacy area shapes", () => {
  it("areas only in primary_area + side (no area rows) are carried, exactly as areaTitle shows them", () => {
    const s = normalizeLegacyArea({ primary_area: "Chin", side: "left", structured_areas: [] }, []);
    expect(s.areas).toEqual([{ area: "Chin", laterality: "left" }]);
  });
  it("structured rows win over primary_area (as the chart shows them)", () => {
    const s = normalizeLegacyArea({ primary_area: "Chin", side: "left", structured_areas: [{ area: "Lip", laterality: "right" } as never] }, []);
    expect(s.areas).toEqual([{ area: "Lip", laterality: "right" }]);
  });
  it("a probe typed only in probe_label / probe_type / probe_size is not carried, and is SHOWN as kept with the earlier area", () => {
    const s = normalizeLegacyArea({ probe_label: null, probe_type: "gold", probe_size: "F3" }, []);
    expect(s.probeKey).toBeNull();
    const kept = s.groups.find((g) => g.title === LEGACY_KEPT_TITLE);
    expect(kept?.rows.map((r) => r.value)).toContain("gold · F3");
  });
  it("a catalogue probe key is carried and not listed as kept", () => {
    const s = normalizeLegacyArea({ probe_key: "sterex-gold-two-piece-f3-short" }, []);
    expect(s.probeKey).toBe("sterex-gold-two-piece-f3-short");
    expect(s.groups.find((g) => g.title === LEGACY_KEPT_TITLE)).toBeUndefined();
  });
  it("a pass with ONLY the older intensity and duration_seconds is listed (entry-row still shows them), so the panel never says 'no readings'", () => {
    const s = normalizeLegacyArea({ mode: "thermo" }, [{ id: "e1", deleted_at: null, intensity: 35, duration_seconds: 2 }]);
    expect(flat(s.groups)).toEqual(expect.arrayContaining(["Intensity (earlier record)=35%", "Duration (earlier record)=2 s"]));
    expect(s.passCount).toBe(1);
  });
  it("the pulse count and delay are listed with the pass, as entry-row shows them", () => {
    expect(legacyPassRows({ pulse_count: 1 }).map((r) => r.label)).toEqual(["Pulse count"]);
    expect(legacyPassRows({ intensity: 20, pulse_count: 3, pulse_delay_seconds: 0.5 }).map((r) => r.label)).toEqual(expect.arrayContaining(["Pulse count", "Pulse delay"]));
  });
  it("what the create cannot store (area detail, name, notes, inventory link) is shown as kept, not dropped", () => {
    const s = normalizeLegacyArea({ custom_area_detail: "upper lip", block_name: "Lip A", block_notes: "n", probe_inventory_item_id: "i" }, []);
    const kept = s.groups.find((g) => g.title === LEGACY_KEPT_TITLE)!;
    expect(kept.rows.map((r) => r.label)).toEqual(expect.arrayContaining(["Area detail", "Area name", "Area notes", "Inventory link"]));
  });
  it("only the FIRST pass's hairs, note and chips are carried; later passes are listed in full", () => {
    const s = normalizeLegacyArea({}, [
      { id: "a", deleted_at: null, hairs_treated: 12, comments: "one", intensity: 10 },
      { id: "b", deleted_at: null, hairs_treated: 7, comments: "two", intensity: 20 },
    ]);
    expect(s.carried).toMatchObject({ hairsTreated: 12, comments: "one" });
    expect(flat(s.groups)).toEqual(expect.arrayContaining(["Hairs treated=7", "Notes=two"]));
  });
});
