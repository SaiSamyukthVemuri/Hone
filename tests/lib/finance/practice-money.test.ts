import { beforeEach, describe, expect, it, vi } from "vitest";

type Read = { table: string; columns: string; filters: Array<[string, string, unknown]>; order: string[]; range: [number, number] };
const fixture = vi.hoisted(() => ({ reads: [] as Read[], rows: {} as Record<string, unknown[]>, fail: "", failFrom: 0, livemode: false }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => fixture.livemode }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const read: Read = { table, columns: "", filters: [], order: [], range: [0, 999] };
      fixture.reads.push(read);
      const query: Record<string, unknown> = {
        select: (columns: string) => { read.columns = columns; return query; },
        order: (column: string) => { read.order.push(column); return query; },
        range: (from: number, to: number) => { read.range = [from, to]; return query; },
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve(
            fixture.fail === table && read.range[0] >= fixture.failFrom
              ? { data: null, error: { message: "synthetic private row diagnostic" } }
              : { data: (fixture.rows[table] ?? []).slice(read.range[0], Math.min(read.range[1] + 1, read.range[0] + 1000)), error: null },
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
  fixture.failFrom = 0;
  fixture.livemode = false;
  fixture.rows = {
    appointments: [
      { id: "a", status: "completed", service: { price_cents: 6000 } },
      { id: "b", status: "completed", service: [{ price_cents: 12000 }] },
      { id: "c", status: "confirmed", service: { price_cents: 6000 } },
      { id: "d", status: "confirmed", service: { price_cents: 6000 } },
      { id: "e", status: "cancelled", service: { price_cents: 6000 } },
      { id: "f", status: "no_show", service: { price_cents: 6000 } },
      { id: "g", status: "completed", service: null },
    ],
    payment_charge_attempts: [
      { id: "split", status: "succeeded", refund_status: null },
      { id: "single", status: "succeeded", refund_status: "succeeded" },
      { id: "pending", status: "pending_stripe", refund_status: null },
      { id: "ready", status: "ready", refund_status: null },
      { id: "failed", status: "failed", refund_status: "failed" },
    ],
    payment_refunds: [{ id: "r1", attempt_id: "split" }, { id: "r2", attempt_id: "split" }, { id: "r3", attempt_id: null }, { id: "r4", attempt_id: "another-period" }],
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
  it("charged counts succeeded attempts; refunds counts a single card refund and each recorded refund of a split payment", () => {
    expect(countCharges(fixture.rows.payment_charge_attempts as never, [])).toEqual({ charged: 2, refunds: 1 });
    expect(countCharges(fixture.rows.payment_charge_attempts as never, fixture.rows.payment_refunds as never)).toEqual({ charged: 2, refunds: 3 });
  });
});

describe("the loader", () => {
  it("returns the same totals from the rows", async () => {
    expect(await load()).toEqual({
      period: "week", periodLabel: "this week", livemode: false,
      bookedValueCents: 30000, completedValueCents: 18000, charged: 2, refunds: 3,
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
        columns: "id, status, service:services(price_cents)",
        filters: [["eq", "studio_id", "studio-A"], ["gte", "starts_at", start], ["lt", "starts_at", end]],
        order: ["starts_at", "id"],
        range: [0, 999],
      },
      {
        table: "payment_charge_attempts",
        columns: "id, status, refund_status",
        filters: [["eq", "studio_id", "studio-A"], ["eq", "stripe_livemode", false], ["gte", "created_at", start], ["lt", "created_at", end]],
        order: ["created_at", "id"],
        range: [0, 999],
      },
      {
        table: "payment_refunds",
        columns: "id, attempt_id",
        filters: [["eq", "studio_id", "studio-A"], ["eq", "legacy", false], ["eq", "status", "succeeded"], ["gte", "requested_at", start]],
        order: ["requested_at", "id"],
        range: [0, 999],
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
  it.each(["appointments", "payment_charge_attempts", "payment_refunds"])("a failed %s read is an error, never zero", async (table) => {
    fixture.fail = table;
    await expect(load()).rejects.toThrow(/^Failed to load practice money figures$/);
  });

  const many = <T,>(n: number, row: (i: number) => T) => Array.from({ length: n }, (_, i) => row(i));
  it("counts every visit, payment and refund when there are more than one answer can hold", async () => {
    fixture.rows = {
      appointments: many(1200, (i) => ({ id: "v" + i, status: "completed", service: { price_cents: 6500 } })),
      payment_charge_attempts: many(2300, (i) => ({ id: "k" + i, status: "succeeded", refund_status: null })),
      payment_refunds: many(1001, (i) => ({ id: "r" + i, attempt_id: "k" + i })),
    };
    expect(await load()).toMatchObject({ bookedValueCents: 7_800_000, completedValueCents: 7_800_000, charged: 2300, refunds: 1001 });
  });
  it.each(["appointments", "payment_charge_attempts", "payment_refunds"])("a %s read that fails after its first page is an error, never the first page alone", async (table) => {
    fixture.rows[table] = many(1200, (i) => ({ id: "x" + i, status: "completed", service: null, refund_status: null, attempt_id: null }));
    Object.assign(fixture, { fail: table, failFrom: 1 });
    await expect(load()).rejects.toThrow(/^Failed to load practice money figures$/);
  });
});
