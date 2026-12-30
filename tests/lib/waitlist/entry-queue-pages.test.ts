import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { loadEntryQueuePages } from "@/lib/waitlist/decline-visibility-read";

vi.mock("@/lib/waitlist/followups-owner", () => ({ readFollowUps: vi.fn() }));

const joinedAt = "2026-11-24T11:00:00.123456+00:00";
const queue = Array.from({ length: 112 }, (_, i) => ({ id: `e${String(i).padStart(3, "0")}`, status: "waiting", joinedAt }));
const targets = queue.slice(99).reverse();
const sections = (total: number) => new Map([["waiting", { total }]]);

function fixture(prefix: () => Response) {
  const calls: { method: string; query: URLSearchParams; signal?: AbortSignal | null }[] = [];
  let active = 0;
  let peak = 0;
  const db = createClient("https://local.invalid", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (url, init) => {
        const query = new URL(String(url)).searchParams;
        const method = init?.method ?? "GET";
        calls.push({ method, query, signal: init?.signal });
        peak = Math.max(peak, ++active);
        await new Promise<void>((resolve) => setImmediate(resolve));
        active--;
        if (method === "GET") return prefix();
        const id = query.get("or")?.match(/id\.lt\.(\w+)/)?.[1];
        if (id === "failed") return new Response(null, { status: 400 });
        const ahead = id === "moved" ? 205 : queue.findIndex((e) => e.id === id);
        return new Response(null, { headers: { "Content-Range": `*/${ahead}` } });
      },
    },
  });
  return { db, calls, peak: () => peak };
}

describe("queue pages for declined entries", () => {
  it("uses the ordered studio and status prefix at the cap, preserving decline order across tied joins", async () => {
    const { db, calls } = fixture(() => Response.json(queue.map(({ id }) => ({ id }))));
    const pages = await loadEntryQueuePages(db, "studio", targets, 100, sections(1000));
    expect([...pages]).toEqual(targets.map(({ id }) => [id, id === "e099" ? 1 : 2]));
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("GET");
    expect(Object.fromEntries(calls[0].query)).toEqual({
      select: "id", studio_id: "eq.studio", status: "eq.waiting", order: "joined_at.asc,id.asc", limit: "1000",
    });
  });

  it("counts clipped and moved entries in their original section and omits unreadable positions", async () => {
    const { db, calls } = fixture(() => Response.json([{ id: "moved" }, ...queue.slice(1, 110).map(({ id }) => ({ id }))]));
    const moved = { id: "moved", status: "released", joinedAt };
    const failed = { id: "failed", status: "waiting", joinedAt };
    const pages = await loadEntryQueuePages(db, "studio", [moved, ...targets, failed], 100, sections(112));
    expect(pages.get("moved")).toBe(3);
    expect(pages.has("failed")).toBe(false);
    expect(pages.get("e109")).toBe(2);
    expect(pages.get("e110")).toBe(2);
    expect(pages.size).toBe(targets.length + 1);
    const counts = calls.filter((c) => c.method === "HEAD");
    expect(counts).toHaveLength(4);
    expect(counts.find((c) => c.query.get("or")?.includes("id.lt.moved"))?.query.get("status")).toBe("eq.released");
  });

  it("uses the exact individual positions when a prefix contains an invalid or repeated id", async () => {
    for (const bad of [{ id: "e000" }, {}, { id: null }]) {
      const prefix: unknown[] = queue.map(({ id }) => ({ id }));
      prefix.splice(99, 0, bad);
      const { db, calls } = fixture(() => Response.json(prefix));
      const pages = await loadEntryQueuePages(db, "studio", targets, 100, sections(112));
      expect([...pages]).toEqual(targets.map(({ id }) => [id, id === "e099" ? 1 : 2]));
      expect(calls.filter(c => c.method === "HEAD")).toHaveLength(targets.length);
    }
  });

  it("omits a malformed exact count instead of linking to page zero", async () => {
    const { db } = fixture(() => Response.json([]));
    const missing = { ...targets[0], id: "missing" };
    const pages = await loadEntryQueuePages(db, "studio", [missing], 100);
    expect([...pages]).toEqual([]);
  });

  it("tries the prefix once and falls back to bounded exact counts even on an SDK-retryable response", async () => {
    const { db, calls, peak } = fixture(() => new Response(null, { status: 503, headers: { "Retry-After": "0" } }));
    const pages = await loadEntryQueuePages(db, "studio", targets, 100, sections(112));
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(calls.filter((c) => c.method === "HEAD")).toHaveLength(targets.length);
    expect(peak()).toBe(10);
    expect([...pages]).toEqual(targets.map(({ id }) => [id, id === "e099" ? 1 : 2]));
  });

  it.each([
    { n: 1, total: undefined },
    { n: 10, total: 112 },
    { n: 11, total: 1001 },
    { n: 11, total: undefined },
    { n: 11, total: 0 },
  ])("keeps individual counts for $n entries with section total $total", async ({ n, total }) => {
    const { db, calls } = fixture(() => Response.json([]));
    const entries = targets.slice(0, n);
    const pages = await loadEntryQueuePages(db, "studio", entries, 100, total === undefined ? undefined : sections(total));
    expect(calls.map((c) => c.method)).toEqual(entries.map(() => "HEAD"));
    expect(calls[0].query.get("or")).toBe(`(joined_at.lt.${joinedAt},and(joined_at.eq.${joinedAt},id.lt.e111))`);
    expect([...pages]).toEqual(entries.map(({ id }) => [id, 2]));
  });
});
