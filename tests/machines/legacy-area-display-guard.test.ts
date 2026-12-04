import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { legacyCarriedRows, legacyReadingGroups, type LegacyPass } from "@/lib/machines/legacy-area-shape";

// GUARD (Sam: "show clearly what carries forward"): every field the chart's READINGS display of a pass (components/entry-row.tsx, the variant used inside an area) must
// appear in the switch's preview, under "carried" or "kept in history". The field list is DERIVED from entry-row's own source, so a new display field fails here until
// it is listed (or it is named below as belonging only to the standalone 'full' render).
const src = readFileSync("components/entry-row.tsx", "utf8");
const readingsVariant = src.slice(0, src.indexOf("const params = (entry.equipment_params"));
const displayed = [...new Set([...readingsVariant.matchAll(/\bentry\.([a-z_]+)/g)].map((m) => m[1]!))].sort();

// Each displayed field -> a distinctive value and the text the preview must contain for it.
const PROBE: Record<string, { value: unknown; shows: string }> = {
  mode: { value: "blend", shows: "Blend" },
  apilus_modality: { value: "ModalityZed", shows: "ModalityZed" },
  energy_level: { value: 77, shows: "77" },
  machine_frequency: { value: "FreqZed", shows: "FreqZed" },
  minutes_performed: { value: 41, shows: "41" },
  probe_type: { value: "TypeZed", shows: "TypeZed" },
  probe_size: { value: "SizeZed", shows: "SizeZed" },
  area: { value: "AreaZed", shows: "AreaZed" },
  areas: { value: ["AreaZed"], shows: "AreaZed" },
  hairs_treated: { value: 9, shows: "9" },
  comments: { value: "NoteZed", shows: "NoteZed" },
  observation_chips: { value: ["ChipZed"], shows: "ChipZed" },
  intensity: { value: 31, shows: "31%" },
  duration_seconds: { value: 6, shows: "6 s" },
  pulse_count: { value: 4, shows: "4" },
  pulse_delay_seconds: { value: 0.5, shows: "0.5 s" },
  galvanic_ma: { value: 3.5, shows: "3.5 mA" },
  galvanic_duration_seconds: { value: 8, shows: "8 s" },
  units_of_lye: { value: 5.5, shows: "5.5" },
  thermolysis_duration_seconds: { value: 1.25, shows: "1.25 s" },
  thermolysis_intensity_percent: { value: 22, shows: "22%" },
};

describe("every field the chart shows for a pass is shown by the switch preview", () => {
  it("entry-row's readings display only uses fields this guard knows", () => {
    expect(displayed.filter((f) => !(f in PROBE)), "a NEW display field in entry-row: list it in legacy-area-shape.ts and here").toEqual([]);
  });
  it.each(displayed)("%s appears under carried or kept-in-history", (field) => {
    const p = PROBE[field]!;
    const pass = (id: string): LegacyPass => ({ id, deleted_at: null, [field]: p.value } as LegacyPass);
    // two passes: the first's hairs/notes/chips are CARRIED, a later pass is listed in full under history
    const entries = [pass("a"), pass("b")];
    const text = JSON.stringify([...legacyReadingGroups({}, entries), ...legacyCarriedRows({}, entries)]);
    expect(text, `${field} must be visible in the preview`).toContain(p.shows);
  });
});
