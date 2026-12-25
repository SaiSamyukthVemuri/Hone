// @vitest-environment jsdom
import { renderToReadableStream } from "react-dom/server.edge";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };
const db = vi.hoisted(() => ({ rows: {} as Record<string, Row[]>, fail: "" }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/admin/business/book-reads", () => ({ loadSample: async () => null }));
vi.mock("@/app/admin/actions", () => ({ markDemoContactedAction: "/x", retryLeadAlertAction: "/x" }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ from: (table: string) => {
  let rows = db.rows[table] ?? [];
  let count = rows.length;
  const q: Record<string, unknown> = {};
  for (const step of ["select", "order"]) q[step] = () => q;
  const keep = (test: (row: Row) => boolean) => { rows = rows.filter(test); count = rows.length; return q; };
  q.in = (column: string, values: unknown[]) => keep((row) => values.includes(row[column]));
  q.eq = (column: string, value: unknown) => keep((row) => row[column] === value);
  q.range = (from: number, to: number) => { rows = rows.slice(from, to + 1); return q; };
  q.then = (answer: (value: unknown) => void) => answer(db.fail === table ? { data: null, error: { code: "57014", message: "x" }, count: null } : { data: rows, error: null, count });
  return q;
} }) }));
const { default: LeadsPage } = await import("@/app/admin/leads/page");

const DAY = 86_400_000;
const request = (i: number, status: string | null, over: object = {}) => ({ id: "d" + String(i).padStart(3, "0"), name: `Person ${i} end`, email: i + "@example.test", practice_name: null, location: null, practice_type: null, practitioner_count: null, current_tool: null, status, created_at: new Date(Date.now() - i * DAY - 60_000).toISOString(), ...over });
const page = async (params: Record<string, string> = {}) => {
  const html = await new Response(await renderToReadableStream(await LeadsPage({ searchParams: Promise.resolve(params) }))).text();
  const doc = new DOMParser().parseFromString(html, "text/html");
  return { doc, text: doc.body.textContent!, people: [...doc.querySelectorAll("tbody th")].map((th) => th.firstElementChild!.textContent) };
};
beforeEach(() => { db.rows = {}; db.fail = ""; });

describe("Leads", () => {
  it("an old request that waits for an answer is never hidden by newer answered ones", async () => {
    db.rows.demo_requests = Array.from({ length: 125 }, (_, i) => request(i, i === 124 ? null : "contacted"));
    const { doc, text, people } = await page();
    expect(people).toEqual(["Person 124 end"]);
    expect(text).toContain("Waiting 124 days");
    expect(doc.querySelectorAll('tbody form input[name="id"]')).toHaveLength(1);
  });
  it("shows every request on pages, and says so when there are none", async () => {
    expect((await page()).text).toContain("None to answer.");
    db.rows.demo_requests = Array.from({ length: 60 }, (_, i) => request(i, "new"));
    expect((await page()).text).toContain("60 requests");
    expect((await page({ page: "3" })).people).toEqual(Array.from({ length: 10 }, (_, i) => `Person ${50 + i} end`));
  });
  it("searches all fields and keeps the answered ones apart", async () => {
    db.rows.demo_requests = [request(1, "new", { location: "Halifax" }), request(2, "new"), request(3, "contacted", { location: "Halifax" })];
    expect((await page({ q: "halifax" })).people).toEqual(["Person 1 end"]);
    const answered = await page({ view: "answered", q: "halifax" });
    expect(answered.people).toEqual(["Person 3 end"]);
    expect(answered.text).not.toContain("Mark contacted");
  });
  it("shows which leads own a studio now, by the same email in any case", async () => {
    db.rows.waitlist = [{ id: "w1", email: "Owner@Example.test", practice_name: "Linden", created_at: new Date().toISOString() }, { id: "w2", email: "other@example.test", practice_name: null, created_at: new Date().toISOString() }];
    db.rows.studios = [{ id: "s1", name: "Linden Studio", owner_email: "owner@example.test" }];
    const { doc, text } = await page({ view: "waitlist" });
    expect(text).toContain("Became studios1");
    expect(doc.querySelector('a[href="/admin/studios/s1"]')!.textContent).toBe("Linden Studio");
    expect((await page({ view: "waitlist", became: "no" })).people).toEqual(["other@example.test"]);
  });
  it("says that the studios could not be read, and never calls a lead lost", async () => {
    db.rows.demo_requests = [request(1, "new")];
    db.fail = "studios";
    const { text } = await page();
    expect(text).toContain("Became studiosUnknown");
    expect(text).not.toContain("No studio yet");
  });
  it("a failed read of the leads is an error, never an empty list", async () => {
    db.fail = "demo_requests";
    await expect(page()).rejects.toThrow("db_error:57014");
  });
});
