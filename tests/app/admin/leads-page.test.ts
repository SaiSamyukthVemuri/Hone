import { renderToReadableStream } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import LeadsPage from "@/app/admin/leads/page";

type Row = Record<string, unknown> & { status: string | null };
const db = vi.hoisted(() => ({ demo: [] as Row[] }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/app/admin/actions", () => ({ markDemoContactedAction: "/x", retryLeadAlertAction: "/x" }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ from: (table: string) => {
  let rows = table === "demo_requests" ? db.demo : [];
  let count = rows.length;
  const q: Record<string, unknown> = {};
  for (const step of ["select", "in", "range", "order"]) q[step] = () => q;
  const keep = (test: (row: Row) => boolean) => { rows = rows.filter(test); count = rows.length; return q; };
  q.or = (rule: string) => { expect(rule).toBe("status.is.null,status.neq.contacted"); return keep((row) => row.status !== "contacted"); };
  q.eq = (column: string, value: unknown) => keep((row) => row[column] === value);
  q.limit = (n: number) => { rows = rows.slice(0, n); return q; };
  q.then = (answer: (value: unknown) => void) => answer({ data: rows, error: null, count });
  return q;
} }) }));

const request = (i: number, status: string | null) => ({ id: "d" + i, name: `Person ${i} end`, email: i + "@example.test", status, created_at: new Date(Date.UTC(2026, 11, 24) - i * 86_400_000).toISOString() });
const page = async () => (await new Response(await renderToReadableStream(await LeadsPage({}))).text()).replaceAll("<!-- -->", "");
beforeEach(() => { db.demo = []; });

it("an old request that waits for an answer is shown first, however many newer ones were answered", async () => {
  db.demo = Array.from({ length: 25 }, (_, i) => request(i, i === 24 ? null : "contacted"));
  const html = await page();
  expect(html).toContain("1 to answer. The latest answered ones follow.");
  expect(html.indexOf("Person 24 end")).toBeGreaterThan(-1);
  expect(html.indexOf("Person 24 end")).toBeLessThan(html.indexOf("Person 0 end"));
  expect(html.match(/Mark contacted/g)).toHaveLength(1);
});

it("says how many there are when not all are shown, and when there are none", async () => {
  expect(await page()).toContain("No requests yet.");
  db.demo = Array.from({ length: 101 }, (_, i) => request(i, "new"));
  expect(await page()).toContain("101 to answer. The newest 100 are shown.");
  db.demo = [request(1, "contacted")];
  expect(await page()).toContain("None to answer. The latest answered ones follow.");
});
