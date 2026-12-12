import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readProfileIntelligenceBlocks } from "@/lib/clients/profile-intelligence-blocks";

// The client profile's Treatment Intelligence block read is CHUNKED: 200
// session ids in one `.in()` overran the gateway's ~8 KiB request line, and the
// read had no row-cap check. Synthetic ids only.

type Call = { ids: string[]; studio: unknown };

/** Answers each request from ITS OWN id list; `fail` errors one request, `cap` returns 1000 rows for one. */
function fakeDb(opts: { fail?: number; cap?: number } = {}) {
  const calls: Call[] = [];
  const db = {
    from() {
      let ids: string[] = [];
      let studio: unknown = null;
      const b: Record<string, unknown> = {};
      Object.assign(b, {
        select: () => b,
        eq: (col: string, v: unknown) => { if (col === "studio_id") studio = v; return b; },
        in: (_c: string, v: string[]) => { ids = v; return b; },
        is: () => b,
        then: (res: (v: unknown) => unknown) => {
          const n = calls.push({ ids, studio }) - 1;
          if (n === opts.fail) return Promise.resolve({ data: null, error: { code: "57014", message: "private" } }).then(res);
          if (n === opts.cap) return Promise.resolve({ data: Array.from({ length: 1000 }, () => ({ session_id: ids[0] })), error: null }).then(res);
          return Promise.resolve({ data: ids.map((session_id) => ({ id: `b-${session_id}`, session_id })), error: null }).then(res);
        },
      });
      return b;
    },
  } as unknown as SupabaseClient;
  return { db, calls };
}

const IDS = Array.from({ length: 210 }, (_, i) => `s${String(i).padStart(3, "0")}`);

describe("readProfileIntelligenceBlocks", () => {
  it("210 session ids: three studio-scoped requests of at most 80 ids, every block returned", async () => {
    const { db, calls } = fakeDb();
    const out = await readProfileIntelligenceBlocks<{ session_id: string }>(db, "studio-a", IDS);
    if (!out.ok) throw new Error("expected ok");
    expect(out.rows.map((r) => r.session_id).sort()).toEqual(IDS);
    expect(calls.length).toBe(3);
    for (const c of calls) {
      expect(c.studio).toBe("studio-a");
      expect(c.ids.length).toBeLessThanOrEqual(80);
    }
  });

  it("one errored chunk fails the whole read with its classified code, never the message", async () => {
    const { db } = fakeDb({ fail: 2 });
    const out = await readProfileIntelligenceBlocks(db, "studio-a", IDS);
    expect(out).toEqual({ ok: false, code: "57014" });
  });

  it("a chunk at the row cap fails the whole read (code null: nothing errored)", async () => {
    const { db } = fakeDb({ cap: 1 });
    expect(await readProfileIntelligenceBlocks(db, "studio-a", IDS)).toEqual({ ok: false, code: null });
  });

  it("no sessions: no request, an empty complete read", async () => {
    const { db, calls } = fakeDb();
    expect(await readProfileIntelligenceBlocks(db, "studio-a", [])).toEqual({ ok: true, rows: [] });
    expect(calls.length).toBe(0);
  });
});
