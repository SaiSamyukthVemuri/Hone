import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Row = { studio_id: string; stripe_fees_tried_at: string | null };
const s = vi.hoisted(() => ({ rows: [] as Row[], order: [] as string[], alerts: [] as unknown[], throwsFor: "", unreadable: "" }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlertDurably: async (a: { event: string; studioId: string; dedupeKey: string }) => { s.alerts.push([a.event, a.studioId]); return true; } }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
// Postgres' own order: nulls first when asked, then the time, then the studio.
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ from: () => {
  const by: string[] = [];
  const q = {
    select: () => q, not: () => q, order: (column: string) => { by.push(column); return q; },
    limit: async () => ({ error: null, data: [...s.rows].sort((a, b) => by.map((c) => String(a[c as keyof Row] ?? "").localeCompare(String(b[c as keyof Row] ?? ""))).find((n) => n !== 0) ?? 0).map((r) => ({ ...r, studios: { timezone: "America/Toronto" } })) }),
    update: (p: Partial<Row>) => ({ eq: async (_c: string, id: string) => { Object.assign(s.rows.find((r) => r.studio_id === id)!, p); return { error: null }; } }),
  };
  return q;
} }) }));
vi.mock("@/lib/practice-finance/stripe-records", () => ({
  checkStripeForStudio: async (studio: { id: string }) => {
    s.order.push(studio.id);
    if (studio.id === s.throwsFor) throw new Error("unexpected");
    return { ok: true, complete: true, changed: 0, failure: null };
  },
  loadStripeFees: async (_db: unknown, studio: { id: string }) => (studio.id === s.unreadable ? null : { book: { pending: [] }, payments: [] }),
}));
const { checkAllStudios } = await import("@/lib/practice-finance/stripe-fee-check");
const run = (day: string) => checkAllStudios({ deadline: Date.now() + 60_000, now: new Date(`2026-12-${day}T10:00:00Z`) });
beforeEach(() => { s.rows = ["a", "b", "c", "d"].map((studio_id) => ({ studio_id, stripe_fees_tried_at: null })); s.order = []; s.alerts = []; s.throwsFor = ""; s.unreadable = ""; });

describe("the daily job takes every studio in turn", () => {
  it("starts with the one tried longest ago", async () => {
    s.rows = [["a", "2026-12-23"], ["b", "2026-12-22"], ["c", "2026-12-21"], ["d", null]].map(([studio_id, at]) => ({ studio_id: studio_id!, stripe_fees_tried_at: at! }));
    await run("24");
    expect(s.order).toEqual(["d", "c", "b", "a"]);
  });
  it("tells the operator of an unexpected error, goes on, and lets that studio wait its turn next time", async () => {
    s.throwsFor = "a";
    expect(await run("23")).toMatchObject({ studios: 4, checked: 3, failed: 1 });
    expect(s.order).toEqual(["a", "b", "c", "d"]);
    expect(s.alerts).toEqual([["books_stripe_fees_check_failed", "a"]]);
    s.rows.push({ studio_id: "e", stripe_fees_tried_at: null });
    s.order = [];
    await run("24");
    expect(s.order[0]).toBe("e");
  });
  it("tells the operator when the stored fees of a studio can't be read", async () => {
    s.unreadable = "b";
    expect(await run("23")).toMatchObject({ failed: 1 });
    expect(s.alerts).toEqual([["books_stripe_fees_check_failed", "b"]]);
  });
});
