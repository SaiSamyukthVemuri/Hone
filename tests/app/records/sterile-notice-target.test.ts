import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement } from "react";
import { buildDashboardTodo, type BuildDashboardTodoInput } from "@/lib/dashboard/todo-model";

const LISTED = "22222222-2222-4222-8222-222222222222";
const OLDER = "33333333-3333-4333-8333-333333333333";
const item = (id: string, over: Record<string, unknown> = {}) => ({
  id, lot_number: "LOT", item_description: `Item ${id}`, date_purchased: "2026-10-01", expiry_date: "2020-01-01",
  date_discarded: null, used_up_on: null, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z", ...over,
});
type Call = [table: string, method: string, ...args: unknown[]];
const state = vi.hoisted(() => ({ calls: [] as unknown[][], older: null as unknown, error: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const query: unknown = new Proxy({}, {
        get: (_t, prop) => {
          if (prop === "then") return (resolve: (v: unknown) => unknown) => Promise.resolve({ data: table === "record_keeping_sterile_items" ? [item("first"), item(LISTED)] : [], error: null }).then(resolve);
          return (...args: unknown[]) => {
            state.calls.push([table, String(prop), ...args] satisfies Call);
            return prop === "maybeSingle" ? Promise.resolve({ data: state.older, error: state.error }) : query;
          };
        },
      });
      return query;
    },
  }),
}));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/queries")>()),
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "prac-1", role: "owner", display_name: "Owner", email: "owner@example.test" },
    studio: { id: "studio-1", name: "Studio", slug: "studio", timezone: "UTC" },
  }),
}));
const { default: RecordsPage } = await import("@/app/(app)/records/page");

type Row = { anchor: string; open: boolean };
async function rowsAt(href: string): Promise<Row[]> {
  const params = Object.fromEntries(new URL(href, "https://hone.test").searchParams);
  const rows: Row[] = [];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement(n)) return;
    const props = n.props as Record<string, unknown>;
    if (n.type === "li" && typeof props.id === "string") {
      const details = props.children;
      rows.push({ anchor: props.id, open: isValidElement(details) && (details.props as { open?: boolean }).open === true });
    }
    walk(props.children);
  };
  walk(await RecordsPage({ searchParams: Promise.resolve(params) }));
  return rows;
}
const reminderHref = (id: string) =>
  buildDashboardTodo({
    assistant: { items: [], hasItems: false, totalFound: 0 },
    supplies: [{ id, item_description: "Probes", manufacturer_name: "", expiry_date: "2020-01-01" }],
    metrics: { reviewedSessions: 0, incompleteRecords: 0, missingProbeLots: 0, aftercareNotMarked: 0, recordsMissingDetails: 0 },
    studio: { isOwner: false, intakesAwaitingReviewCount: 0, activeServicesCount: 1, paymentStatus: null },
    todayLocal: "2026-07-13",
  } satisfies BuildDashboardTodoInput).items[0].action.href;
const singleReads = () => state.calls.filter((c) => c[1] === "maybeSingle").length;

beforeEach(() => { state.calls = []; state.older = null; state.error = null; });

describe("an expiry reminder's link opens the item it is about", () => {
  it("opens that row, and no other, at the address the link points to", async () => {
    const href = reminderHref(LISTED);
    const rows = await rowsAt(href);
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.open).map((r) => `#${r.anchor}`)).toEqual([new URL(href, "https://hone.test").hash]);
    expect(singleReads(), "a listed item needs no second read").toBe(0);
  });
  it("an item older than the newest 200 is read for this studio only and placed first, open", async () => {
    state.older = item(OLDER);
    const href = reminderHref(OLDER);
    const rows = await rowsAt(href);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({ anchor: new URL(href, "https://hone.test").hash.slice(1), open: true });
    expect(state.calls).toContainEqual(["record_keeping_sterile_items", "eq", "id", OLDER]);
    expect(state.calls.filter((c) => c[0] === "record_keeping_sterile_items" && c[1] === "eq" && c[2] === "studio_id" && c[3] === "studio-1")).toHaveLength(2);
  });
  it.each([["an unknown item, or another studio's", null], ["a failed read", { code: "57014" }]])("%s leaves the list as it was", async (_name, error) => {
    state.error = error;
    const rows = await rowsAt(reminderHref(OLDER));
    expect(rows.map((r) => r.open)).toEqual([false, false]);
  });
  it("an id that is not a record id never reaches the database", async () => {
    await rowsAt("/records?section=sterile&record=not-an-id");
    expect(singleReads()).toBe(0);
  });
  it("the ordinary register opens nothing", async () => {
    expect((await rowsAt("/records?section=sterile")).map((r) => r.open)).toEqual([false, false]);
  });
});
