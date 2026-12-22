import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
type Answer = { data: unknown; error: unknown };
const db = vi.hoisted(() => ({ calls: [] as string[], answers: {} as Record<string, unknown> }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "is", "neq", "not", "or"]) {
        chain[m] = (...a: unknown[]) => {
          db.calls.push(`${table}.${m}:${a.map(String).join(",")}`);
          return chain;
        };
      }
      chain.limit = async () => {
        const a = db.answers[table];
        if (a instanceof Error) throw a;
        return a;
      };
      return chain;
    },
  }),
}));
import { readXcellStanding, XCELL_ONLY_PROGRAMMES } from "@/lib/machines/xcell-standing";
import { selectableApilusModalities } from "@/lib/machines/apilus-modality-options";
const row: Answer = { data: [{ id: "1" }], error: null };
const none: Answer = { data: [], error: null };
const failed: Answer = { data: null, error: { code: "57014" } };
const read = (saved: Answer | Error, retired: Answer | Error) => {
  db.answers = { session_blocks: saved, studio_machines: retired };
  return readXcellStanding("s1");
};
beforeEach(() => { db.calls.length = 0; });
describe("readXcellStanding (a studio with no live xCell unit)", () => {
  it("a saved area that names the xCell is use; nothing saved is nothing", async () => {
    expect(await read(row, none)).toBe("used");
    expect(await read(none, none)).toBe("none");
  });
  it("a retired xCell Pur unit means the studio removed it, whatever it charted before", async () => {
    expect(await read(row, row)).toBe("removed");
    expect(await read(none, row)).toBe("removed");
  });
  it("only a retired xCell Pur counts as removed: a retired Senior says nothing about the xCell", async () => {
    await read(row, none);
    expect(db.calls).toContain("studio_machines.not:retired_at,is,null");
    expect(db.calls).toContain("studio_machines.eq:machine_profile_id,dectro-apilus:xcell-pur");
  });
  it("either read failing is unknown, never a yes or a no", async () => {
    expect(await read(failed, none)).toBe("unknown");
    expect(await read(row, failed)).toBe("unknown");
    expect(await read(new Error("network"), none)).toBe("unknown");
  });
  it("only this studio's live records count, and only those that name an xCell or one of its own programmes", async () => {
    await read(row, none);
    expect(db.calls).toContain("session_blocks.eq:studio_id,s1");
    expect(db.calls).toContain("studio_machines.eq:studio_id,s1");
    expect(db.calls).toContain(`session_blocks.or:machine_profile_id.in.(dectro-apilus:xcell,dectro-apilus:xcell-pur),apilus_modality.in.(${XCELL_ONLY_PROGRAMMES.join(",")})`);
    expect(db.calls).toContain("session_blocks.is:deleted_at,null");
    expect(db.calls).toContain("session_blocks.is:sessions.deleted_at,null");
    expect(db.calls).toContain("session_blocks.neq:sessions.record_status,void");
    expect(db.calls).toContain("studio_machines.eq:is_unspecified,false");
    expect(db.calls.join(" ")).not.toMatch(/session_blocks\.\w+:mode/);
  });
  it("no programme that a Senior or Junior also has is a sign of an xCell", () => {
    const xcell = [...selectableApilusModalities("thermo", "Apilus xCell Pur", null), ...selectableApilusModalities("blend", "Apilus xCell Pur", null)];
    const others = ["Apilus Senior 3G", "Apilus Junior 3G"].flatMap((m) => ["thermo", "blend"].flatMap((mode) => selectableApilusModalities(mode, m, null)));
    expect([...XCELL_ONLY_PROGRAMMES].sort()).toEqual(xcell.filter((p) => !others.includes(p)).sort());
  });
});
