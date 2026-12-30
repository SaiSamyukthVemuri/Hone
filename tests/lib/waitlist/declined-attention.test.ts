import { describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { DECLINED_SHOW_LIMIT, loadDeclinedAttention } from "@/lib/waitlist/declined-attention";
import { statusMeaning } from "@/lib/waitlist/admission-model";
function fakeDb(
  tables: Record<string, { data: unknown; count?: number | null; error?: unknown }>,
  selects: string[] = [],
): SupabaseClient {
  return {
    from(table: string) {
      const result = { error: null, ...tables[table] };
      const b: Record<string, unknown> = {
        select(cols: string) { selects.push(`${table}:${cols}`); return b; },
        eq() { return b; }, in() { return b; }, not() { return b; },
        order() { return b; }, limit() { return b; },
        then(res: (v: unknown) => unknown) { return Promise.resolve(result).then(res); },
      };
      return b;
    },
  } as unknown as SupabaseClient;
}
const T1 = "2026-11-01T10:00:00.000Z";
const T2 = "2026-11-02T10:00:00.000Z";
const rel = (id: string, released_at: string | null = T1) => ({ id, name: `N-${id}`, released_at });

async function loadMany({ count = 1000, failAt = 0 } = {}) {
  const entries = Array.from({ length: 1000 }, (_, i) => rel(`e${i}`));
  const requests: URLSearchParams[] = [];
  let active = 0;
  let peak = 0;
  const db = createClient("https://local.invalid", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (url) => {
        const { pathname, searchParams } = new URL(String(url));
        if (pathname.endsWith("/new_client_waitlist_entries")) {
          return Response.json(entries, { headers: { "Content-Range": `0-999/${count}` } });
        }
        const index = requests.push(searchParams);
        active++;
        peak = Math.max(peak, active);
        if (index % 2) await new Promise((resolve) => setImmediate(resolve));
        active--;
        if (index === failAt) return Response.json({ code: "57014" }, { status: 400 });
        const entry_id = searchParams.get("entry_id")?.slice(4, -1).split(",")[0];
        return Response.json([T2, T1, T1].map((declined_at) => ({ entry_id, declined_at })));
      },
    },
  });
  const result = await loadDeclinedAttention(db, "s");
  return { result, requests, peak, active };
}

describe("loadDeclinedAttention", () => {
  it("overlaps at most two scoped reads and keeps release order when the second finishes first", async () => {
    const { result, requests, peak } = await loadMany();
    expect(peak).toBe(2);
    expect(requests).toHaveLength(10);
    const queried = requests.flatMap((q) => {
      expect(q.get("studio_id")).toBe("eq.s");
      expect(q.get("declined_at")).toBe("not.is.null");
      const ids = q.get("entry_id")?.slice(4, -1).split(",") ?? [];
      expect(ids).toHaveLength(100);
      return ids;
    });
    expect(new Set(queried)).toEqual(new Set(Array.from({ length: 1000 }, (_, i) => `e${i}`)));
    const ids = Array.from({ length: 10 }, (_, i) => `e${100 * i}`);
    expect(result).toEqual({ kind: "ok", total: 10, shown: ids.map((id) => ({ id, name: `N-${id}` })), ids: new Set(ids) });
  });
  it.each([1, 7])("returns unknown and starts no further pair after invitation read %i fails", async (failAt) => {
    const { result, requests } = await loadMany({ failAt });
    expect(result).toEqual({ kind: "unknown" });
    expect(requests.length).toBeGreaterThanOrEqual(failAt);
    expect(requests.length).toBeLessThanOrEqual(failAt + 1);
  });
  it("can report a failed read while its partner is still pending", async () => {
    const { result, requests, active } = await loadMany({ failAt: 2 });
    expect(result).toEqual({ kind: "unknown" });
    expect(active).toBe(1);
    expect(requests).toHaveLength(2);
  });
  it("skips invitation reads when the released list exceeds the server row cap", async () => {
    const { result, requests } = await loadMany({ count: 1001 });
    expect(result).toEqual({ kind: "unknown" });
    expect(requests).toHaveLength(0);
  });
  it("counts only entries released at the very instant their invitation was declined", async () => {
    const db = fakeDb({
      new_client_waitlist_entries: { data: [rel("a"), rel("b"), rel("c"), rel("d", null)], count: 4 },
      new_client_waitlist_invitations: {
        data: [
          { entry_id: "a", declined_at: T1 },
          { entry_id: "b", declined_at: T2 },
          { entry_id: "d", declined_at: T1 },
        ],
      },
    });
    const r = await loadDeclinedAttention(db, "s");
    expect(r).toEqual({ kind: "ok", total: 1, shown: [{ id: "a", name: "N-a" }], ids: new Set(["a"]) });
  });
  it("reads only ids and names: no invitation or reply text is selected", async () => {
    const selects: string[] = [];
    const db = fakeDb(
      { new_client_waitlist_entries: { data: [rel("a")], count: 1 }, new_client_waitlist_invitations: { data: [] } },
      selects,
    );
    await loadDeclinedAttention(db, "s");
    expect(selects).toEqual(["new_client_waitlist_entries:id,name,released_at", "new_client_waitlist_invitations:entry_id,declined_at"]);
  });
  it("reports the true total beyond the shown limit", async () => {
    const many = Array.from({ length: DECLINED_SHOW_LIMIT + 3 }, (_, i) => rel(`e${i}`));
    const db = fakeDb({
      new_client_waitlist_entries: { data: many, count: many.length },
      new_client_waitlist_invitations: { data: many.map((m) => ({ entry_id: m.id, declined_at: T1 })) },
    });
    const r = await loadDeclinedAttention(db, "s");
    expect(r.kind === "ok" && r.total).toBe(DECLINED_SHOW_LIMIT + 3);
    expect(r.kind === "ok" && r.shown.length).toBe(DECLINED_SHOW_LIMIT);
  });
  it("is unknown, never zero, on a read error or an incomplete count", async () => {
    expect(
      (await loadDeclinedAttention(fakeDb({ new_client_waitlist_entries: { data: null, error: { message: "x" } } }), "s")).kind,
    ).toBe("unknown");
    expect(
      (await loadDeclinedAttention(fakeDb({ new_client_waitlist_entries: { data: [rel("a")], count: 5 } }), "s")).kind,
    ).toBe("unknown");
    expect(
      (
        await loadDeclinedAttention(
          fakeDb({
            new_client_waitlist_entries: { data: [rel("a")], count: 1 },
            new_client_waitlist_invitations: { data: null, error: { message: "x" } },
          }),
          "s",
        )
      ).kind,
    ).toBe("unknown");
  });
  it("ok with zero when nothing is released", async () => {
    const r = await loadDeclinedAttention(fakeDb({ new_client_waitlist_entries: { data: [], count: 0 } }), "s");
    expect(r).toMatchObject({ kind: "ok", total: 0 });
  });
});
describe("statusMeaning for a released entry that declined", () => {
  it("says the times didn’t work and that returning restores the original place", () => {
    const s = statusMeaning("released", { declinedByRecipient: true });
    expect(s).toContain("They said the offered times didn’t work. Return them to the waitlist to restore their original place.");
    expect(s).toContain("different one");
  });
  it("leaves the ordinary released sentence alone otherwise", () => {
    expect(statusMeaning("released", {})).toBe("Off the waitlist for now. Return them to it to put them back in line.");
  });
});
