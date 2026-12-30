import { beforeEach, describe, expect, it, vi } from "vitest";

type Read = { table: string; columns: string; filters: Array<[string, string, unknown]>; order: string[] };
const API_ROW_LIMIT = 1000;
const fixture = vi.hoisted(() => ({ reads: [] as Read[], rows: {} as Record<string, unknown[]>, fail: "", livemode: false }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => fixture.livemode }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const read: Read = { table, columns: "", filters: [], order: [] };
      let page: [number, number] = [0, API_ROW_LIMIT - 1];
      fixture.reads.push(read);
      const query: Record<string, unknown> = {
        select: (columns: string) => { read.columns = columns; return query; },
        returns: () => query,
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve(
            fixture.fail === "no-body-" + table ? { data: null, error: null } : fixture.fail === table
              ? { data: null, error: { message: "synthetic private row diagnostic" } }
              : { data: (fixture.rows[table] ?? []).slice(page[0], Math.min(page[1] + 1, page[0] + API_ROW_LIMIT)), error: null },
          ).then(resolve),
      };
      for (const op of ["eq", "gte", "lt"]) {
        query[op] = (column: string, value: unknown) => { read.filters.push([op, column, value]); return query; };
      }
      query.not = (column: string, op: string, value: unknown) => { read.filters.push([`not ${op}`, column, value]); return query; };
      query.order = (column: string) => { read.order.push(column); return query; };
      query.range = (from: number, to: number) => { page = [from, to]; return query; };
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
      { id: "split", status: "succeeded", refund_status: null },
      { id: "single", status: "succeeded", refund_status: "succeeded" },
      { id: "pending", status: "pending_stripe", refund_status: null },
      { id: "ready", status: "ready", refund_status: null },
      { id: "failed", status: "failed", refund_status: "failed" },
    ],
    payment_refunds: [{ attempt_id: "split" }, { attempt_id: "split" }, { attempt_id: null }, { attempt_id: "another-period" }],
  };
  for (const table of ["appointments", "payment_refunds"]) {
    fixture.rows[table] = fixture.rows[table].map((row, i) => ({ id: table + "-" + i, ...(row as object) }));
  }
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
    ).toEqual({ bookedValueCents: 30000, completedValueCents: 18000, bookedWithoutPrice: 0, completedWithoutPrice: 0 });
  });
  it("a visit with no price is counted and left out, and a free visit is priced at zero", () => {
    expect(
      summarizeServiceValue([
        { status: "completed", price_cents: 9000 },
        { status: "completed", price_cents: null },
        { status: "confirmed", price_cents: null },
        { status: "confirmed", price_cents: 0 },
        { status: "cancelled", price_cents: null },
      ]),
    ).toEqual({ bookedValueCents: 9000, completedValueCents: 9000, bookedWithoutPrice: 2, completedWithoutPrice: 1 });
  });
  it("a value is unknown, not zero, when no visit has a price, and zero when there are no visits", () => {
    expect(summarizeServiceValue([{ status: "completed", price_cents: null }])).toEqual({ bookedValueCents: null, completedValueCents: null, bookedWithoutPrice: 1, completedWithoutPrice: 1 });
    expect(summarizeServiceValue([{ status: "completed", price_cents: null }, { status: "confirmed", price_cents: 5000 }])).toMatchObject({ bookedValueCents: 5000, completedValueCents: null });
    expect(summarizeServiceValue([])).toEqual({ bookedValueCents: 0, completedValueCents: 0, bookedWithoutPrice: 0, completedWithoutPrice: 0 });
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
      bookedValueCents: 30000, completedValueCents: 18000, bookedWithoutPrice: 1, completedWithoutPrice: 1, charged: 2, refunds: 3,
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
        order: ["id"],
        filters: [["eq", "studio_id", "studio-A"], ["gte", "starts_at", start], ["lt", "starts_at", end]],
      },
      {
        table: "payment_charge_attempts",
        columns: "id, status, refund_status",
        order: ["id"],
        filters: [["eq", "studio_id", "studio-A"], ["eq", "stripe_livemode", false], ["gte", "created_at", start], ["lt", "created_at", end]],
      },
      {
        table: "payment_refunds",
        columns: "id, attempt_id",
        order: ["id"],
        filters: [["eq", "studio_id", "studio-A"], ["eq", "legacy", false], ["eq", "status", "succeeded"], ["not is", "attempt_id", null], ["gte", "requested_at", start]],
      },
    ]);
  });
  it("counts every visit, payment and refund of a studio with more rows than one answer holds", async () => {
    const many = (n: number, row: (i: number) => object) => Array.from({ length: n }, (_, i) => ({ id: `row-${i}`, ...row(i) }));
    fixture.rows = {
      appointments: many(1200, () => ({ status: "completed", service: { price_cents: 6500 } })),
      payment_charge_attempts: many(1100, () => ({ status: "succeeded", refund_status: null })),
      payment_refunds: many(1002, (i) => ({ attempt_id: i < 1000 ? "another-period" : "row-1099" })),
    };
    expect(await load("month")).toMatchObject({ bookedValueCents: 7_800_000, completedValueCents: 7_800_000, charged: 1100, refunds: 2 });
  });
  it.each(["appointments", "payment_charge_attempts", "payment_refunds"])("refuses an empty HTTP body for %s", async (table) => {
    fixture.fail = "no-body-" + table;
    await expect(load()).rejects.toThrow(/^Failed to load practice money figures$/);
  });
  it("retains the selected week even if a later read starts on Sunday", async () => {
    vi.setSystemTime(new Date("2027-03-14T05:00:01.000Z"));
    await loadPracticeMoneyFigures("studio-A", "America/Toronto", "week", OWNER, new Date("2027-03-14T04:59:59.999Z"));
    expect(fixture.reads[0].filters).toContainEqual(["gte", "starts_at", "2027-03-07T05:00:00.000Z"]);
    expect(fixture.reads[0].filters).toContainEqual(["lt", "starts_at", "2027-03-14T05:00:00.000Z"]);
  });
  it("refuses a duplicate row in the same period", async () => {
    fixture.rows.appointments.push(fixture.rows.appointments[0]);
    await expect(load()).rejects.toThrow(/^Failed to load practice money figures$/);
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
});
