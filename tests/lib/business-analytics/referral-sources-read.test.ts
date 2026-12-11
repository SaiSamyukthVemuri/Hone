import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { SupabaseClient } from "@supabase/supabase-js";

import { readReferralSources } from "@/lib/business-analytics/server/referral-sources-read";

type Row = { id: string; studio_id: string; referral_source: string | null };
// A fake PostgREST that records every filter and answers from rows the test supplies, so a test can hand back a row the query should never return.
function fake(answer: (q: { eq: Array<[string, unknown]>; ids: string[] }) => Row[] | { error: unknown }) {
  const calls: Array<{ table: string; select: string; eq: Array<[string, unknown]>; ids: string[] }> = [];
  const client = {
    from(table: string) {
      const call = { table, select: "", eq: [] as Array<[string, unknown]>, ids: [] as string[] };
      calls.push(call);
      const b = {
        select(cols: string) { call.select = cols; return b; },
        eq(col: string, v: unknown) { call.eq.push([col, v]); return b; },
        in(col: string, v: string[]) {
          expect(col).toBe("id");
          call.ids = v;
          const out = answer({ eq: call.eq, ids: v });
          return Promise.resolve(Array.isArray(out) ? { data: out, error: null } : { data: null, error: out.error });
        },
      };
      return b;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}
const row = (id: string, referral_source: string | null, studio_id = "studio-a"): Row => ({ id, studio_id, referral_source });

describe("HON-222: reading each appointment's referral source", () => {
  it("asks only for this studio's appointments, by id, and returns every source", async () => {
    const f = fake(({ ids }) => ids.map((id) => row(id, id === "a2" ? null : "google")));
    const r = await readReferralSources(f.client, "studio-a", ["a1", "a2"]);
    expect(r).toEqual({ ok: true, value: new Map([["a1", "google"], ["a2", null]]) });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toMatchObject({ table: "appointments", eq: [["studio_id", "studio-a"]], ids: ["a1", "a2"] });
  });
  it("reads many ids in chunks and still checks every one", async () => {
    const ids = Array.from({ length: 200 }, (_, i) => `a${i}`);
    const f = fake(({ ids: chunk }) => chunk.map((id) => row(id, "instagram")));
    const r = await readReferralSources(f.client, "studio-a", ids);
    expect(r.ok && r.value.size).toBe(200);
    expect(f.calls.length).toBeGreaterThan(1);
    for (const c of f.calls) expect(c.eq).toEqual([["studio_id", "studio-a"]]);
  });
  it("another studio's row, a row nobody asked for, a duplicate or a missing id fails the whole read", async () => {
    const cases: Array<(ids: string[]) => Row[]> = [
      (ids) => ids.map((id) => row(id, "google", id === "a1" ? "studio-b" : "studio-a")),
      (ids) => [...ids.map((id) => row(id, "google")), row("someone-else", "google")],
      (ids) => [...ids.map((id) => row(id, "google")), row("a1", "google")],
      (ids) => ids.filter((id) => id !== "a2").map((id) => row(id, "google")),
    ];
    for (const answer of cases) {
      const f = fake(({ ids }) => answer(ids));
      expect(await readReferralSources(f.client, "studio-a", ["a1", "a2"])).toEqual({ ok: false, reason: "read_failed" });
    }
  });
  it("a database error is a failed read; no ids is an empty answer with no query", async () => {
    const f = fake(() => ({ error: { message: "down" } }));
    expect(await readReferralSources(f.client, "studio-a", ["a1"])).toEqual({ ok: false, reason: "read_failed" });
    const g = fake(() => []);
    expect(await readReferralSources(g.client, "studio-a", [])).toEqual({ ok: true, value: new Map() });
    expect(g.calls).toHaveLength(0);
  });
});
