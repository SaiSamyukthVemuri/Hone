import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
type Appt = {
  id: string; studio_id: string; practitioner_id: string; status: string; client_id: string; starts_at: string; ends_at: string;
  client: { id: string; name: string; archived_at: string | null };
  sessions: Array<{ id: string; studio_id: string; deleted_at: string | null }>;
};
const h = vi.hoisted(() => ({ table: [] as unknown[], failRead: false, recs: [] as string[] }));
function get(row: Record<string, unknown>, path: string): unknown {
  const [head, ...rest] = path.split(".");
  const v = row[head];
  if (!rest.length) return v;
  const inner = Array.isArray(v) ? v : [v];
  return inner.map((x) => get(x as Record<string, unknown>, rest.join(".")));
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (t: string) => {
      h.recs.push(t);
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      const orders: Array<{ col: string; asc: boolean }> = [];
      let range: [number, number] | null = null;
      let head = false;
      let columns = "";
      const q: Record<string, unknown> = {};
      q.select = (c: string, o?: { count?: string; head?: boolean }) => { columns = c; head = !!o?.head; return q; };
      const embeds = new Map<string, Array<(v: unknown) => boolean>>();
      // A filter on a left-joined relation empties that relation; it does not drop the appointment (PostgREST).
      const on = (c: string, test: (v: unknown) => boolean) => {
        const [rel, field] = c.split(".");
        if (field && !columns.includes(`${rel}:clients!inner`) && !columns.includes(`${rel}!inner`)) { embeds.set(rel, [...(embeds.get(rel) ?? []), (row) => test((row as Record<string, unknown>)[field])]); return; }
        filters.push((r) => [get(r, c)].flat().some(test));
      };
      q.eq = (c: string, v: unknown) => { on(c, (x) => x === v); return q; };
      q.lte = (c: string, v: string) => { filters.push((r) => String(get(r, c)) <= v); return q; };
      q.is = (c: string, v: null) => { on(c, (x) => x === v); return q; };
      q.order = (col: string, o: { ascending: boolean }) => { orders.push({ col, asc: o.ascending }); return q; };
      q.range = (a: number, b: number) => { range = [a, b]; return q; };
      q.then = (resolve: (v: unknown) => unknown) => {
        if (h.failRead) return resolve({ data: null, error: { message: "boom" }, count: null });
        let rows = (h.table as Array<Record<string, unknown>>).filter((r) => filters.every((f) => f(r)));
        const count = rows.length;
        rows = [...rows].sort((x, y) => {
          for (const o of orders) {
            const a = String(x[o.col]), b = String(y[o.col]);
            if (a !== b) return (a < b ? -1 : 1) * (o.asc ? 1 : -1);
          }
          return 0;
        });
        if (range) rows = rows.slice(range[0], range[1] + 1);
        rows = rows.map((r) => ({ ...r, ...Object.fromEntries([...embeds].map(([rel, tests]) => [rel, (r[rel] as unknown[]).filter((x) => tests.every((ok) => ok(x)))])) }));
        return resolve({ data: head ? null : rows, error: null, count });
      };
      return q;
    },
  }),
}));
import { countUnfinishedVisits, loadUnfinishedPage, parseUnfinishedPage, UNFINISHED_PAGE_SIZE } from "@/lib/dashboard/unfinished-visits";
import { UnfinishedVisitsNote, unfinishedTotalLabel } from "@/app/(app)/dashboard/unfinished-visits-note";
const NOW = "2026-11-18T12:00:00.000Z";
const mk = (i: number, over: Partial<Appt> = {}): Appt => ({
  id: `a${String(i).padStart(4, "0")}`,
  studio_id: "S1",
  practitioner_id: i % 2 === 0 ? "P-even" : "P-odd",
  status: "confirmed",
  client_id: `c${i}`,
  starts_at: "2026-09-01T10:00:00.000Z",
  ends_at: `2026-09-${String(1 + (i % 20)).padStart(2, "0")}T11:00:00.000Z`,
  client: { id: `c${i}`, name: `Client ${i}`, archived_at: null },
  sessions: [{ id: `s${i}`, studio_id: "S1", deleted_at: null }],
  ...over,
});
beforeEach(() => { h.table = []; h.failRead = false; h.recs.length = 0; });
describe("the exact total", () => {
  it("counts beyond 100 (never capped), and the head count equals the list total", async () => {
    h.table = Array.from({ length: 130 }, (_, i) => mk(i));
    expect(await countUnfinishedVisits("S1", NOW)).toBe(130);
    expect((await loadUnfinishedPage("S1", NOW, 1)).total).toBe(130);
  });
  it("counts only what is waiting to be finished: confirmed, ended, active client, with or without a chart", async () => {
    h.table = [
      mk(1),
      mk(2, { status: "completed" }),
      mk(3, { status: "cancelled" }),
      mk(7, { status: "no_show", sessions: [] }),
      mk(8, { status: "cancelled", sessions: [] }),
      mk(9, { status: "completed", sessions: [] }),
      mk(10, { sessions: [] }),
      mk(4, { ends_at: "2026-11-19T11:00:00.000Z" }),
      mk(5, { sessions: [{ id: "s5", studio_id: "S1", deleted_at: "2026-10-01T00:00:00Z" }] }),
      mk(6, { client: { id: "c6", name: "X", archived_at: "2026-01-01T00:00:00Z" } }),
    ];
    expect(await countUnfinishedVisits("S1", NOW)).toBe(3);
    expect((await loadUnfinishedPage("S1", NOW, 1)).rows.map((r) => [r.appointmentId, r.sessionId, r.href]).sort()).toEqual([
      ["a0001", "s1", "/clients/c1/sessions/s1"],
      ["a0005", null, "/calendar/a0005"],
      ["a0010", null, "/calendar/a0010"],
    ]);
  });
  it("another studio's visits are never counted or listed", async () => {
    h.table = [
      ...Array.from({ length: 30 }, (_, i) => mk(i)),
      ...Array.from({ length: 40 }, (_, i) => mk(1000 + i, { studio_id: "S2", sessions: [{ id: `x${i}`, studio_id: "S2", deleted_at: null }] })),
    ];
    expect(await countUnfinishedVisits("S1", NOW)).toBe(30);
    const ids: string[] = [];
    const first = await loadUnfinishedPage("S1", NOW, 1);
    for (let p = 1; p <= first.pageCount; p++) ids.push(...(await loadUnfinishedPage("S1", NOW, p)).rows.map((r) => r.appointmentId));
    expect(ids).toHaveLength(30);
    expect(ids.some((id) => Number(id.slice(1)) >= 1000)).toBe(false);
  });
});
describe("pagination", () => {
  it("the pages cover every row exactly once (no gaps, no duplicates), newest ended first with id as the tie-break", async () => {
    h.table = Array.from({ length: 130 }, (_, i) => mk(i));
    const first = await loadUnfinishedPage("S1", NOW, 1);
    expect(first.pageCount).toBe(Math.ceil(130 / UNFINISHED_PAGE_SIZE));
    const all: Array<{ id: string; endsAt: string }> = [];
    for (let p = 1; p <= first.pageCount; p++) {
      const pg = await loadUnfinishedPage("S1", NOW, p);
      expect(pg.rows.length).toBe(p < first.pageCount ? UNFINISHED_PAGE_SIZE : 130 - UNFINISHED_PAGE_SIZE * (first.pageCount - 1));
      all.push(...pg.rows.map((r) => ({ id: r.appointmentId, endsAt: r.endsAt })));
    }
    expect(new Set(all.map((r) => r.id)).size).toBe(130);
    expect([...all.map((r) => r.id)].sort()).toEqual(Array.from({ length: 130 }, (_, i) => mk(i).id).sort());
    const expected = [...all].sort((a, b) => (a.endsAt === b.endsAt ? (a.id < b.id ? 1 : -1) : a.endsAt < b.endsAt ? 1 : -1));
    expect(all).toEqual(expected);
  });
  it("a page past the end is empty but still reports the exact total", async () => {
    h.table = Array.from({ length: 3 }, (_, i) => mk(i));
    const pg = await loadUnfinishedPage("S1", NOW, 9);
    expect(pg.rows).toEqual([]);
    expect(pg.total).toBe(3);
  });
  it("parses the page parameter safely", () => {
    expect([parseUnfinishedPage(undefined), parseUnfinishedPage("0"), parseUnfinishedPage("-3"), parseUnfinishedPage("abc"), parseUnfinishedPage("4"), parseUnfinishedPage(["2", "5"])]).toEqual([1, 1, 1, 1, 4, 2]);
  });
});
describe("a failed read refuses instead of showing nothing", () => {
  it("the list and the count throw a fixed message", async () => {
    h.failRead = true;
    await expect(loadUnfinishedPage("S1", NOW, 1)).rejects.toThrow(/^Failed to load unfinished visits$/);
    await expect(countUnfinishedVisits("S1", NOW)).rejects.toThrow(/^Failed to load unfinished visits$/);
  });
  it("the dashboard line says it could not check, never a zero or an empty line", async () => {
    h.failRead = true;
    const html = renderToStaticMarkup(await UnfinishedVisitsNote({ studioId: "S1", nowIso: NOW }));
    expect(html).toContain('data-testid="unfinished-total-unavailable"');
    expect(html).not.toContain("not finished");
  });
});
describe("the dashboard line", () => {
  it("says nothing when there is nothing to finish, and uses the singular for one", async () => {
    expect(await UnfinishedVisitsNote({ studioId: "S1", nowIso: NOW })).toBeNull();
    expect(unfinishedTotalLabel(1)).toBe("1 visit not finished");
    expect(unfinishedTotalLabel(12)).toBe("12 visits not finished");
  });
});
describe("each filter is load-bearing (rows that only ONE filter excludes)", () => {
  const mismatchedAppt = () => mk(2001, { studio_id: "S2", sessions: [{ id: "s2001", studio_id: "S1", deleted_at: null }] });
  const mismatchedChart = () => mk(2002, { studio_id: "S1", sessions: [{ id: "s2002", studio_id: "S2", deleted_at: null }] });
  const archived = () => mk(2003, { client: { id: "c2003", name: "Gone", archived_at: "2026-01-01T00:00:00Z" } });
  it("the appointment's own studio_id is required: a S2 appointment with an S1 chart is neither counted nor listed", async () => {
    h.table = [mk(1), mismatchedAppt()];
    expect(await countUnfinishedVisits("S1", NOW)).toBe(1);
    const pg = await loadUnfinishedPage("S1", NOW, 1);
    expect(pg.total).toBe(1);
    expect(pg.rows.map((r) => r.appointmentId)).toEqual(["a0001"]);
  });
  it("the chart's studio_id is required: an S1 appointment is never linked to an S2 chart", async () => {
    h.table = [mismatchedChart()];
    const pg = await loadUnfinishedPage("S1", NOW, 1);
    expect(pg.rows.map((r) => [r.sessionId, r.href])).toEqual([[null, "/calendar/a2002"]]);
  });
  it("archived clients are excluded from the LIST as well as the count", async () => {
    h.table = [mk(1), archived()];
    const pg = await loadUnfinishedPage("S1", NOW, 1);
    expect(pg.total).toBe(1);
    expect(pg.rows.map((r) => r.appointmentId)).toEqual(["a0001"]);
    expect(await countUnfinishedVisits("S1", NOW)).toBe(1);
  });
});
describe("HON-48 B1: Mine narrows the count and the list to the viewer's own visits", () => {
  it("with a practitioner id, only that practitioner's unfinished visits are counted and listed; without one, all of the studio's", async () => {
    h.table = Array.from({ length: 30 }, (_, i) => mk(i));
    expect(await countUnfinishedVisits("S1", NOW)).toBe(30);
    expect(await countUnfinishedVisits("S1", NOW, null)).toBe(30);
    expect(await countUnfinishedVisits("S1", NOW, "P-even")).toBe(15);
    const pg = await loadUnfinishedPage("S1", NOW, 1, "P-odd");
    expect(pg.total).toBe(15);
    expect(pg.rows.every((r) => Number(r.appointmentId.slice(1)) % 2 === 1)).toBe(true);
  });
  it("Mine never reaches another studio: the studio filter still applies", async () => {
    h.table = [mk(2), mk(4, { studio_id: "S2", sessions: [{ id: "x4", studio_id: "S2", deleted_at: null }] })];
    expect(await countUnfinishedVisits("S1", NOW, "P-even")).toBe(1);
  });
  it("the dashboard line's View all keeps the choice, and says whose visits it counts", async () => {
    h.table = Array.from({ length: 6 }, (_, i) => mk(i));
    const mine = renderToStaticMarkup(await UnfinishedVisitsNote({ studioId: "S1", nowIso: NOW, practitionerId: "P-even", viewAllHref: "/dashboard/unfinished?who=mine" }));
    expect(mine).toContain("3 of your visits not finished");
    expect(mine).toContain('href="/dashboard/unfinished?who=mine"');
    expect(unfinishedTotalLabel(1, true)).toBe("1 of your visits not finished");
    expect(unfinishedTotalLabel(2, true)).toBe("2 of your visits not finished");
    expect(unfinishedTotalLabel(1)).toBe("1 visit not finished");
    const all = renderToStaticMarkup(await UnfinishedVisitsNote({ studioId: "S1", nowIso: NOW }));
    expect(all).toContain("6 visits not finished");
    expect(all).toContain('href="/dashboard/unfinished"');
  });
});
