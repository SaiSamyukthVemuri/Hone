import { describe, expect, it } from "vitest";
import { LEGACY_KEPT_TITLE, buildLegacyCarry, legacyCarriedRows, normalizeLegacyArea, legacyPassRows } from "@/lib/machines/legacy-area-shape";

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
  it("what the create cannot store (an inventory link without a catalogue probe) is shown as kept, not dropped", () => {
    const s = normalizeLegacyArea({ custom_area_detail: "upper lip", block_name: "Lip A", block_notes: "n", probe_inventory_item_id: "i" }, []);
    const kept = s.groups.find((g) => g.title === LEGACY_KEPT_TITLE)!;
    expect(kept.rows.map((r) => r.label)).toEqual(["Inventory link"]);
  });
  it("HON-8 (Sam, 6 Dec): the area's detail, name and notes are CARRIED, exactly as stored, and listed as carried", () => {
    const block = { primary_area: "Chin", side: "left", custom_area_detail: "left jaw corner", block_name: "Jaw line", block_notes: "Go slow." };
    expect(buildLegacyCarry(block, []).payload).toMatchObject({ customAreaDetail: "left jaw corner", blockName: "Jaw line", blockNotes: "Go slow." });
    expect(legacyCarriedRows(block, []).map((r) => `${r.label}=${r.value}`)).toEqual(expect.arrayContaining(["Area detail=left jaw corner", "Area name=Jaw line", "Area notes=Go slow."]));
  });
  it("only the FIRST pass's hairs, note and chips are carried; later passes are listed in full", () => {
    const s = normalizeLegacyArea({}, [
      { id: "a", deleted_at: null, hairs_treated: 12, comments: "one", intensity: 10 },
      { id: "b", deleted_at: null, hairs_treated: 7, comments: "two", intensity: 20 },
    ]);
    expect(s.carried).toMatchObject({ hairsTreated: 12, comments: "one" });
    expect(flat(s.groups)).toEqual(expect.arrayContaining(["Hairs treated=7", "Notes=two"]));
  });
  it("the carried list names EVERYTHING the carry payload sends (derived from the payload, so a new carried field fails here)", () => {
    const block = { primary_area: "Chin", side: "left", probe_key: "sterex-gold-two-piece-f3-short", probe_lot_number: "LOT-9", probe_lot_confirmed: true, minutes_performed: 14, tolerance_rating: 4, reaction_type: "redness", reaction_notes: "RxNote", caution_for_next_session: true, caution_note: "CautionNote", numbing_status: "used", numbing_notes: "NumbNote", custom_area_detail: "DetailText", block_name: "NameText", block_notes: "NotesText" };
    const entries = [{ id: "a", deleted_at: null, hairs_treated: 12, comments: "FirstNote", observation_chips: ["ChipOne"] }];
    const { payload } = buildLegacyCarry(block, entries);
    const text = JSON.stringify(legacyCarriedRows(block, entries));
    const expected: Record<string, string> = { minutesPerformed: "14", probeOptionKey: "Sterex", probeLotNumber: "LOT-9", areas: "Chin", readings: "FirstNote", toleranceRating: "4", reactionType: "redness", reactionNotes: "RxNote", cautionForNextSession: "CautionNote", cautionNote: "CautionNote", numbingStatus: "used", numbingNotes: "NumbNote", customAreaDetail: "DetailText", blockName: "NameText", blockNotes: "NotesText" };
    const skipped = ["probeInventoryItemId", "probeLotConfirmed"]; // shown inside the lot / probe lines
    for (const k of Object.keys(payload)) {
      if (skipped.includes(k)) continue;
      expect(expected[k], `new carried field ${k}: add it to legacyCarriedRows and here`).toBeDefined();
      expect(text, `${k} is listed as carried`).toContain(expected[k]!);
    }
  });
});

describe("finish panel: carried list is the TWIN's actual values; legacy-only values go to history (HON-8)", () => {
  const legacy = { primary_area: "Chin", side: "left", probe_key: "sterex-gold-two-piece-f3-short", probe_lot_number: "L1", minutes_performed: 12, tolerance_rating: 3, reaction_type: "redness", reaction_notes: "mild" } as never;
  const legacyPass = [{ id: "p1", deleted_at: null, hairs_treated: 40, comments: "legacy note" }] as never;
  // The twin an interrupted switch left: same area/probe/lot, but nothing else was copied.
  const twin = { primary_area: "Chin", side: "left", probe_key: "sterex-gold-two-piece-f3-short", probe_lot_number: "L1" } as never;
  it("lists only what the twin holds as carried, and the rest as kept in history", async () => {
    const { finishCarriedSplit } = await import("@/lib/machines/legacy-area-shape");
    const s = finishCarriedSplit(legacy, legacyPass, twin, []);
    const carried = s.carried.map((r) => r.label);
    expect(carried).toEqual(expect.arrayContaining(["Body areas", "Probe", "Lot"]));
    for (const l of ["Minutes performed", "Hairs treated (first pass)", "Notes (first pass)", "Client tolerance", "Reaction", "Reaction notes"]) expect(carried, l).not.toContain(l);
    const hist = s.history.map((r) => r.label);
    expect(hist).toEqual(expect.arrayContaining(["Minutes performed", "Hairs treated (first pass)", "Notes (first pass)", "Client tolerance", "Reaction", "Reaction notes"]));
  });
  it("a value the twin does hold, equal to the legacy value, is carried and not repeated in history", async () => {
    const { finishCarriedSplit } = await import("@/lib/machines/legacy-area-shape");
    const twin2 = { ...(twin as object), minutes_performed: 12 } as never;
    const s = finishCarriedSplit(legacy, legacyPass, twin2, []);
    expect(s.carried.map((r) => r.label)).toContain("Minutes performed");
    expect(s.history.map((r) => r.label)).not.toContain("Minutes performed");
  });
  it("a value the twin holds that DIFFERS from the legacy one is carried as the twin's and the legacy value goes to history", async () => {
    const { finishCarriedSplit } = await import("@/lib/machines/legacy-area-shape");
    const twin3 = { ...(twin as object), minutes_performed: 20 } as never;
    const s = finishCarriedSplit(legacy, legacyPass, twin3, []);
    expect(s.carried.find((r) => r.label === "Minutes performed")?.value).toBe("20");
    expect(s.history.find((r) => r.label === "Minutes performed")?.value).toBe("12");
  });
});
