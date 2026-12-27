import { describe, expect, it } from "vitest";
import { pairsWith, pendingMultiplexConversions } from "@/lib/machines/multiplex-convert";
const legacy = { id: "L", sort_order: 1, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null, probe_key: "p", probe_lot_number: "LOT", primary_area: "Chin", side: "left", structured_areas: [{ area: "Chin", laterality: "left" }] };
const twin = { ...legacy, id: "N", sort_order: 2, machine_profile_id: "dectro-apilus:xcell-pur", machine_mode_key: "multiplex" };
const claim = (oldId: string, newId: string, generation = 0) => ({ oldId: oldId.toLowerCase(), newId, generation });
describe("HON-8: an interrupted switch is found again when the visit is reopened, by its own record", () => {
  it("a live legacy area whose record names a later MultiPlex twin is pending", () => {
    expect([...pendingMultiplexConversions([legacy, twin], [claim("L", "N")])]).toEqual([["L", "N"]]);
  });
  it("so is one that carries the default machine's name, but not one with a unit", () => {
    const labelled = { ...legacy, machine_profile_id: "dectro-apilus:xcell" };
    expect([...pendingMultiplexConversions([labelled, twin], [claim("L", "N")])]).toEqual([["L", "N"]]);
    expect(pendingMultiplexConversions([{ ...labelled, studio_machine_id: "u" } as never, twin], [claim("L", "N")]).size).toBe(0);
  });
  it("the pair does not depend on the two areas still looking alike (every field edited in the same Save)", () => {
    const edited = { ...twin, probe_key: "other", probe_lot_number: "OTHER", structured_areas: [{ area: "Lip", laterality: "left" }], primary_area: "Lip" };
    expect([...pendingMultiplexConversions([legacy, edited], [claim("L", "N")])]).toEqual([["L", "N"]]);
  });
  it("the look-alike fallback is removed: a twin with the same areas, probe and lot but NO record, or only an unrelated (plain create) record, is never offered", () => {
    expect(pendingMultiplexConversions([legacy, twin], []).size).toBe(0);
    expect(pendingMultiplexConversions([legacy, twin], [claim("0b7f6b50-1111-4111-8111-111111111111", "N")]).size).toBe(0);
    expect(pairsWith(legacy, twin, [], true)).toBe(false);
  });
  it("a failed claim read pairs nothing, for the banner and for Finish's predicate", () => {
    expect(pendingMultiplexConversions([legacy, twin], [claim("L", "N")], false).size).toBe(0);
    expect(pairsWith(legacy, twin, [claim("L", "N")], false)).toBe(false);
  });
  it("it never offers on a finished switch (the old area is retired and no longer in the list)", () => {
    expect(pendingMultiplexConversions([twin], [claim("L", "N")]).size).toBe(0);
  });
  it("a record never overrides the other checks: an earlier or non-MultiPlex or deleted replacement is not paired", () => {
    expect(pendingMultiplexConversions([legacy, { ...twin, sort_order: 0 }], [claim("L", "N")]).size).toBe(0);
    expect(pendingMultiplexConversions([legacy, { ...twin, machine_mode_key: "other" }], [claim("L", "N")]).size).toBe(0);
    expect(pendingMultiplexConversions([legacy, { ...twin, machine_profile_id: "another-profile" }], [claim("L", "N")]).size).toBe(0);
    expect(pendingMultiplexConversions([legacy, { ...twin, deleted_at: "x" }], [claim("L", "N")]).size).toBe(0);
  });
  it("a retired area is never pending, and a native area is never offered a switch", () => {
    expect(pendingMultiplexConversions([{ ...legacy, deleted_at: "x" }, twin], [claim("L", "N")]).size).toBe(0);
    expect(pendingMultiplexConversions([{ ...legacy, machine_profile_id: "x" }, twin], [claim("L", "N")]).size).toBe(0);
  });
  it("identical copies L1 and L2 with only L1 converted: only L1 is paired, whichever copy sorts first", () => {
    for (const l2sort of [0.5, 1.5]) {
      const l2 = { ...legacy, id: "L2", sort_order: l2sort };
      const out = pendingMultiplexConversions([legacy, l2, twin], [claim("L", "N")]);
      expect([...out], `copy sorted at ${l2sort}`).toEqual([["L", "N"]]);
      expect(pairsWith(l2, twin, [claim("L", "N")], true)).toBe(false);
    }
  });
  it("g0 deleted and g1 live: the live generation pairs; with two live recorded replacements the HIGHEST generation is the banner's pick and any recorded one satisfies Finish", () => {
    const g0 = { ...twin, id: "G0", deleted_at: "x" };
    expect([...pendingMultiplexConversions([legacy, g0, twin], [claim("L", "G0", 0), claim("L", "N", 1)])]).toEqual([["L", "N"]]);
    const a = { ...twin, id: "A" };
    const claims = [claim("L", "A", 0), claim("L", "N", 2)];
    expect([...pendingMultiplexConversions([legacy, a, twin], claims)]).toEqual([["L", "N"]]);
    expect(pairsWith(legacy, a, claims, true)).toBe(true);
    expect(pairsWith(legacy, twin, claims, true)).toBe(true);
  });
  it("a record that names another block, and a record for another legacy area, pair nothing", () => {
    expect(pendingMultiplexConversions([legacy, twin], [claim("L", "SOMEONE-ELSE")]).size).toBe(0);
    expect(pendingMultiplexConversions([legacy, twin], [claim("ANOTHER", "N")]).size).toBe(0);
  });
});
