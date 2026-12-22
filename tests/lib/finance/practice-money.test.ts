import { beforeEach, describe, expect, it, vi } from "vitest";

type Read = { table: string; columns: string; filters: Array<[string, string, unknown]> };
const fixture = vi.hoisted(() => ({ reads: [] as Read[], rows: {} as Record<string, unknown[]>, fail: "", livemode: false }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => fixture.livemode }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const read: Read = { table, columns: "", filters: [] };
      fixture.reads.push(read);
      const query: Record<string, unknown> = {
        select: (columns: string) => { read.columns = columns; return query; },
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve(
            fixture.fail === table
              ? { data: null, error: { message: "synthetic private row diagnostic" } }
              : { data: fixture.rows[table] ?? [], error: null },
          ).then(resolve),
      };
      for (const op of ["eq", "gte", "lt"]) {
        query[op] = (column: string, value: unknown) => { read.filters.push([op, column, value]); return query; };
      }
      return query;
    },
  }),
}));

import { countCharges, loadPracticeMoneyFigures, summarizeServiceValue } from "@/lib/finance/practice-money";

const OWNER = { viewerIsOwner: true } as const;
const load = (period: "today" | "week" | "month" = "week") => loadPracticeMoneyFigures("studio-A", "America/Toronto", period, OWNER);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-11T12:00:00.000Z"));
  fixture.reads = [];
  fixture.fail = "";
  fixture.livemode = false;
  fixture.rows = {
    appointments: [
      { status: "completed", service: { price_cents: 6000 } },
      { status: "completed", service: [{ price_cents: 12000 }] },
      { status: "confirmed", service: { price_cents: 6000 } },
      { status: "confirmed", service: { price_cents: 6000 } },
      { status: "cancelled", service: { price_cents: 6000 } },
      { status: "no_show", service: { price_cents: 6000 } },
      { status: "completed", service: null },
    ],
    payment_charge_attempts: [
      { status: "succeeded", refund_status: null },
      { status: "succeeded", refund_status: "succeeded" },
      { status: "pending_stripe", refund_status: null },
      { status: "ready", refund_status: null },
      { status: "failed", refund_status: "failed" },
    ],
  };
});

describe("the figures the dashboard used to show keep their rules", () => {
  it("booked adds confirmed and completed visits at the service price; completed adds completed only", () => {
    expect(
      summarizeServiceValue([
        { status: "completed", price_cents: 6000 },
        { status: "completed", price_cents: 12000 },
        { status: "confirmed", price_cents: 6000 },
        { status: "confirmed", price_cents: 6000 },
        { status: "cancelled", price_cents: 6000 },
        { status: "cancelled", price_cents: 6000 },
        { status: "no_show", price_cents: 6000 },
      ]),
    ).toEqual({ bookedValueCents: 30000, completedValueCents: 18000 });
  });
  it("a missing service price contributes nothing and never crashes", () => {
    expect(summarizeServiceValue([{ status: "completed", price_cents: null }])).toEqual({ bookedValueCents: 0, completedValueCents: 0 });
  });
  it("charged counts succeeded attempts; refunds counts succeeded refunds", () => {
    expect(countCharges(fixture.rows.payment_charge_attempts as never)).toEqual({ charged: 2, refunds: 1 });
  });
});

describe("the loader", () => {
  it("returns the same totals from the rows", async () => {
    expect(await load()).toEqual({
      period: "week", periodLabel: "this week", livemode: false,
      bookedValueCents: 30000, completedValueCents: 18000, charged: 2, refunds: 1,
    });
  });
  it.each([
    ["today", "2026-06-11T04:00:00.000Z", "2026-06-12T04:00:00.000Z"],
    ["week", "2026-06-07T04:00:00.000Z", "2026-06-14T04:00:00.000Z"],
    ["month", "2026-06-01T04:00:00.000Z", "2026-07-01T04:00:00.000Z"],
  ] as const)("%s reads one studio, that period and the current payment mode only", async (period, start, end) => {
    await load(period);
    expect(fixture.reads).toEqual([
      {
        table: "appointments",
        columns: "status, service:services(price_cents)",
        filters: [["eq", "studio_id", "studio-A"], ["gte", "starts_at", start], ["lt", "starts_at", end]],
      },
      {
        table: "payment_charge_attempts",
        columns: "status, refund_status",
        filters: [["eq", "studio_id", "studio-A"], ["eq", "stripe_livemode", false], ["gte", "created_at", start], ["lt", "created_at", end]],
      },
    ]);
  });
  it("live mode counts live payments", async () => {
    fixture.livemode = true;
    expect((await load()).livemode).toBe(true);
    expect(fixture.reads[1].filters).toContainEqual(["eq", "stripe_livemode", true]);
  });
  it("refuses a non-owner before any read", async () => {
    await expect(
      loadPracticeMoneyFigures("studio-A", "America/Toronto", "week", { viewerIsOwner: false as unknown as true }),
    ).rejects.toThrow("Practice money figures are owner-only");
    expect(fixture.reads).toEqual([]);
  });
  it.each(["appointments", "payment_charge_attempts"])("a failed %s read is an error, never zero", async (table) => {
    fixture.fail = table;
    await expect(load()).rejects.toThrow(/^Failed to load practice money figures$/);
  });
});
