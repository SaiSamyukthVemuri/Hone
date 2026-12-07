import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ATTENTION_SHOW_LIMIT, loadNeedsAttention } from "@/lib/waitlist/needs-attention";

// A chainable fake: every builder method returns the builder, awaiting it yields
// the canned result for the table, and the select list is recorded.
function fakeDb(
  tables: Record<string, { data: unknown; count?: number | null; error?: unknown }>,
  selects: string[] = [],
): SupabaseClient {
  return {
    from(table: string) {
      const result = { error: null, ...tables[table] };
      const b: any = {
        select(cols: string) { selects.push(`${table}:${cols}`); return b; },
        eq() { return b; }, in() { return b; }, not() { return b; },
        order() { return b; }, limit() { return b; },
        then(res: (v: unknown) => unknown) { return Promise.resolve(result).then(res); },
      };
      return b;
    },
  } as unknown as SupabaseClient;
}

const entry = (id: string) => ({ id, name: `N-${id}` });

describe("loadNeedsAttention", () => {
  it("counts ALL invited entries with a redeemed invitation, in the given order", async () => {
    const db = fakeDb({
      new_client_waitlist_entries: { data: [entry("a"), entry("b"), entry("c")], count: 3 },
      new_client_waitlist_invitations: { data: [{ entry_id: "c" }, { entry_id: "a" }] },
    });
    const r = await loadNeedsAttention(db, "s");
    expect(r).toEqual({ kind: "ok", total: 2, shown: [entry("a"), entry("c")] });
  });

  it("reports the true total when more than the shown limit are affected", async () => {
    const many = Array.from({ length: ATTENTION_SHOW_LIMIT + 5 }, (_, i) => entry(`e${i}`));
    const db = fakeDb({
      new_client_waitlist_entries: { data: many, count: many.length },
      new_client_waitlist_invitations: { data: many.map((m) => ({ entry_id: m.id })) },
    });
    const r = await loadNeedsAttention(db, "s");
    expect(r.kind === "ok" && r.total).toBe(ATTENTION_SHOW_LIMIT + 5);
    expect(r.kind === "ok" && r.shown.length).toBe(ATTENTION_SHOW_LIMIT);
  });

  it("is unknown, never an empty list, when a read fails", async () => {
    const db = fakeDb({
      new_client_waitlist_entries: { data: [entry("a")], count: 1 },
      new_client_waitlist_invitations: { data: null, error: { code: "x" } },
    });
    expect(await loadNeedsAttention(db, "s")).toEqual({ kind: "unknown" });
  });

  it("reads only ids, names and the redeemed marker: never a response text or reason", async () => {
    const selects: string[] = [];
    await loadNeedsAttention(
      fakeDb({
        new_client_waitlist_entries: { data: [entry("a")], count: 1 },
        new_client_waitlist_invitations: { data: [] },
      }, selects),
      "s",
    );
    expect(selects).toEqual([
      "new_client_waitlist_entries:id,name",
      "new_client_waitlist_invitations:entry_id",
    ]);
  });

  it("is unknown when the server cut the response below the true count (max_rows)", async () => {
    // The request asked for 1,001 rows but the server returned 1,000 of 1,500.
    const cut = Array.from({ length: 1000 }, (_, i) => entry(`e${i}`));
    const db = fakeDb({
      new_client_waitlist_entries: { data: cut, count: 1500 },
      new_client_waitlist_invitations: { data: [] },
    });
    expect(await loadNeedsAttention(db, "s")).toEqual({ kind: "unknown" });
  });

  it("is unknown when the exact count is missing, never assumed complete", async () => {
    const db = fakeDb({
      new_client_waitlist_entries: { data: [entry("a")], count: null },
      new_client_waitlist_invitations: { data: [] },
    });
    expect(await loadNeedsAttention(db, "s")).toEqual({ kind: "unknown" });
  });
});

// The redeemed-invitation read is CHUNKED (lib/dashboard/in-chunks.ts): up to
// 1,000 entry ids in one `.in()` overran the gateway's ~8 KiB request line.
describe("loadNeedsAttention — chunked redeemed read", () => {
  // Answers each invitations request from ITS OWN id list, so a dropped or
  // duplicated chunk changes the total; `failChunk` errors one request.
  function chunkDb(entries: Array<{ id: string; name: string }>, failChunk: number | null) {
    const calls: Array<{ ids: string[]; studio: unknown }> = [];
    const db = {
      from(table: string) {
        let ids: string[] = [];
        let studio: unknown = null;
        const b: Record<string, unknown> = {};
        Object.assign(b, {
          select() { return b; },
          eq(col: string, v: unknown) { if (col === "studio_id") studio = v; return b; },
          in(_c: string, v: string[]) { ids = v; return b; },
          not() { return b; }, order() { return b; }, limit() { return b; },
          then(res: (v: unknown) => unknown) {
            if (table === "new_client_waitlist_entries") {
              return Promise.resolve({ data: entries, count: entries.length, error: null }).then(res);
            }
            calls.push({ ids, studio });
            if (failChunk !== null && calls.length - 1 === failChunk) {
              return Promise.resolve({ data: null, error: { code: "x" } }).then(res);
            }
            return Promise.resolve({ data: ids.map((entry_id) => ({ entry_id })), error: null }).then(res);
          },
        });
        return b;
      },
    } as unknown as SupabaseClient;
    return { db, calls };
  }
  const many = Array.from({ length: 250 }, (_, i) => entry(`e${String(i).padStart(3, "0")}`));

  it("250 invited entries: every chunk is read, studio-scoped, and the total is complete", async () => {
    const { db, calls } = chunkDb(many, null);
    const r = await loadNeedsAttention(db, "studio-a");
    expect(r.kind === "ok" && r.total).toBe(250);
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const c of calls) {
      expect(c.studio).toBe("studio-a");
      expect(c.ids.length).toBeLessThanOrEqual(80);
    }
    expect(calls.flatMap((c) => c.ids).sort()).toEqual(many.map((m) => m.id).sort());
  });

  it("one failed chunk makes the whole answer unknown, never a smaller total", async () => {
    const { db, calls } = chunkDb(many, 1);
    expect(await loadNeedsAttention(db, "studio-a")).toEqual({ kind: "unknown" });
    expect(calls.length).toBeGreaterThanOrEqual(3); // the seam fired on a later chunk
  });
});
