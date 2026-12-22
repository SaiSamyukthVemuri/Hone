import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
type Answer = { data: unknown; error: unknown };
const db = vi.hoisted(() => ({ calls: [] as string[], answers: {} as Record<string, unknown> }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "is", "neq", "not"]) {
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
import { readXcellStanding } from "@/lib/machines/xcell-standing";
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
  it("a retired xCell unit means the studio no longer has one, whatever it charted before", async () => {
    expect(await read(row, row)).toBe("none");
  });
  it("any retired registered unit counts, not only a retired xCell: a retired Senior also means a saved xCell area proves nothing", async () => {
    expect(await read(row, row)).toBe("none");
    expect(db.calls).toContain("studio_machines.not:retired_at,is,null");
    expect(db.calls.join(" ")).not.toMatch(/studio_machines\.\w+:machine_profile_id/);
  });
  it("either read failing is unknown, never a yes or a no", async () => {
    expect(await read(failed, none)).toBe("unknown");
    expect(await read(row, failed)).toBe("unknown");
    expect(await read(new Error("network"), none)).toBe("unknown");
  });
  it("only this studio's live records that NAME the machine count: a stored mode is not evidence", async () => {
    await read(row, none);
    expect(db.calls).toContain("session_blocks.eq:studio_id,s1");
    expect(db.calls).toContain("studio_machines.eq:studio_id,s1");
    expect(db.calls).toContain("session_blocks.in:machine_profile_id,dectro-apilus:xcell,dectro-apilus:xcell-pur");
    expect(db.calls).toContain("session_blocks.is:deleted_at,null");
    expect(db.calls).toContain("session_blocks.is:sessions.deleted_at,null");
    expect(db.calls).toContain("session_blocks.neq:sessions.record_status,void");
    expect(db.calls).toContain("studio_machines.eq:is_unspecified,false");
    expect(db.calls.join(" ")).not.toMatch(/session_blocks\.\w+:mode/);
  });
});
