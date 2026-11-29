import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-130 r4 (Codex P2): a FAILED draft read is not "no drafts". The page must be able to tell them apart.
const S = "11111111-1111-4111-8111-111111111111";
const C = "33333333-3333-4333-8333-333333333333";
const G = "55555555-5555-4555-8555-555555555555";
const result = vi.hoisted(() => ({ value: { data: [] as unknown, error: null as unknown }, throws: false, calls: 0 }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({
        eq: async () => {
          result.calls += 1;
          if (result.throws) throw new Error("network");
          return result.value;
        },
      }),
    }),
  }),
}));
const { loadNoteDrafts } = await import("@/lib/note-drafts/load-drafts");

beforeEach(() => {
  result.value = { data: [], error: null };
  result.throws = false;
  result.calls = 0;
  process.env.HONE_NOTE_DRAFTS_STUDIO_IDS = S;
});

describe("loadNoteDrafts", () => {
  it("an ERRORING read is `unavailable`, never an empty list", async () => {
    result.value = { data: null, error: { message: "boom" } };
    expect(await loadNoteDrafts(C, S)).toEqual({ status: "unavailable" });
  });
  it("a read that THROWS is `unavailable`", async () => {
    result.throws = true;
    expect(await loadNoteDrafts(C, S)).toEqual({ status: "unavailable" });
  });
  it("a missing result body is `unavailable`", async () => {
    result.value = { data: null, error: null };
    expect(await loadNoteDrafts(C, S)).toEqual({ status: "unavailable" });
  });
  it("an EMPTY read is the normal path: ok with no drafts", async () => {
    expect(await loadNoteDrafts(C, S)).toEqual({ status: "ok", drafts: [] });
  });
  it("live drafts are returned; a cleared (NULL text) row is not a draft", async () => {
    result.value = {
      data: [
        { kind: "consultation", target: "new", fields: { body: "mine" }, revision: 2, updated_at: "t", generation: G },
        { kind: "budget", target: "current", fields: null, revision: 3, updated_at: "t", generation: null },
      ],
      error: null,
    };
    const r = await loadNoteDrafts(C, S);
    expect(r.status).toBe("ok");
    expect(r.status === "ok" && r.drafts.map((d) => d.key.kind)).toEqual(["consultation"]);
  });
  it("with the switch OFF it is ok and empty WITHOUT reading anything (that is a genuine 'no drafts')", async () => {
    delete process.env.HONE_NOTE_DRAFTS_STUDIO_IDS;
    expect(await loadNoteDrafts(C, S)).toEqual({ status: "ok", drafts: [] });
    expect(result.calls).toBe(0);
  });
  it("LsZJ: with the switch OFF the blocked-Save state is unreachable: even a read that WOULD fail is never made, so the page never says unavailable", async () => {
    delete process.env.HONE_NOTE_DRAFTS_STUDIO_IDS;
    result.throws = true;
    expect(await loadNoteDrafts(C, S)).toEqual({ status: "ok", drafts: [] });
    expect(result.calls).toBe(0);
  });
});
