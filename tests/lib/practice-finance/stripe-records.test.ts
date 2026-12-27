import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { booksStripeFeesOn, checkStripeForStudio, recordFromTransaction, syncStripeRecords, wantedFrom, type StripeReader } from "@/lib/practice-finance/stripe-records";

const NOW = new Date("2026-12-23T12:00:00Z");
const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const txn = (id: string, created: number, over: Partial<Stripe.BalanceTransaction> = {}) => ({
  id: `txn_${id}`, object: "balance_transaction", type: "charge", reporting_category: "charge", amount: 10_000, fee: 412, net: 9_588, currency: "cad", exchange_rate: null, created, available_on: created, status: "available", description: "Visit for Synthetic Client",
  fee_details: [{ type: "stripe_fee", amount: 320, currency: "cad", application: null, description: null }, { type: "tax", amount: 42, currency: "cad", application: null, description: null }, { type: "application_fee", amount: 50, currency: "cad", application: "ca_1", description: null }],
  source: { id: `ch_${id}`, object: "charge", payment_intent: `pi_${id}`, billing_details: { name: "Synthetic Client", email: "synthetic@example.test" } }, ...over,
}) as unknown as Stripe.BalanceTransaction;

// Stripe's own list: newest first, filtered by created, cursor by id.
function stripeAccount(all: Stripe.BalanceTransaction[], pageSize = 2) {
  const state = { range: { readFrom: null as string | null, readThrough: null as string | null }, stored: new Set<string>(), saves: [] as Array<{ failure: string | null; ranged: boolean }>, calls: 0, failAt: 0, error: new Error("network") as Error & { statusCode?: number } };
  const reader: StripeReader = {
    async list(p) {
      state.calls += 1;
      if (state.failAt && state.calls === state.failAt) throw state.error;
      const rows = all.filter((t) => t.created >= (p.created.gte ?? 0) && t.created <= (p.created.lte ?? Infinity)).sort((a, b) => b.created - a.created || b.id.localeCompare(a.id));
      const from = p.starting_after ? rows.findIndex((t) => t.id === p.starting_after) + 1 : 0;
      return { data: rows.slice(from, from + pageSize), has_more: rows.length > from + pageSize };
    },
    async save(s) {
      s.records.forEach((r) => state.stored.add(r.id));
      state.saves.push({ failure: s.failure, ranged: s.range !== null });
      if (s.range) state.range = {
        readFrom: state.range.readFrom && state.range.readFrom < s.range.from ? state.range.readFrom : s.range.from,
        readThrough: state.range.readThrough && state.range.readThrough > s.range.through ? state.range.readThrough : s.range.through,
      };
      return { ok: true, changed: 0 };
    },
  };
  return { state, reader };
}
const days = (n: number) => Array.from({ length: n }, (_, i) => txn(String(i).padStart(3, "0"), at("2026-11-01T12:00:00Z") + i * 86_400));
const WANTED = "2026-11-01T04:00:00.000Z";

describe("what is kept of a Stripe record", () => {
  it("splits the fee into Stripe, tax and platform, and links it to the payment", () => {
    expect(recordFromTransaction(txn("a", 1_800_000_000))).toMatchObject({ amount_cents: 10_000, fee_cents: 412, net_cents: 9_588, stripe_fee_cents: 320, fee_tax_cents: 42, application_fee_cents: 50, other_fee_cents: 0, payment_intent_id: "pi_a", charge_id: "ch_a" });
  });
  it("keeps no client name, email or description", () => {
    expect(JSON.stringify(recordFromTransaction(txn("a", 1)))).not.toMatch(/Synthetic|example\.test/);
  });
  it("names an unknown kind of fee instead of losing it", () => {
    expect(recordFromTransaction(txn("a", 1, { fee: 500, net: 9_500 }))).toMatchObject({ other_fee_cents: 88 });
  });
  it("links a refund to the payment it returns", () => {
    expect(recordFromTransaction(txn("r", 1, { type: "refund", source: { id: "re_1", object: "refund", charge: "ch_a", payment_intent: "pi_a" } as never }))).toMatchObject({ source_id: "re_1", charge_id: "ch_a", payment_intent_id: "pi_a" });
  });
});

describe("a returned Hone fee as Stripe sends it", () => {
  it("is tied to its charge, and its description is not kept", () => {
    const row = recordFromTransaction(txn("f", 1, { type: "adjustment", reporting_category: "fee", amount: 25, fee: 0, net: 25, fee_details: [], description: "Application fee refund for ch_a", source: { id: "ch_a", object: "charge", payment_intent: "pi_a" } as never }));
    expect(row).toMatchObject({ type: "adjustment", category: "fee", source_id: "ch_a", charge_id: "ch_a", payment_intent_id: "pi_a", amount_cents: 25, fee_cents: 0, application_fee_cents: 0 });
    expect(JSON.stringify(row)).not.toContain("Application fee refund");
  });
});

describe("reading Stripe", () => {
  it("reads the whole wanted stretch the first time and says so", async () => {
    const { state, reader } = stripeAccount(days(7));
    expect(await syncStripeRecords(reader, { range: state.range, wantedFrom: WANTED, now: NOW })).toMatchObject({ ok: true, complete: true });
    expect(state.stored.size).toBe(7);
    expect(state.range).toEqual({ readFrom: WANTED, readThrough: NOW.toISOString() });
  });
  it("goes on where an interrupted read stopped, without claiming more than it read", async () => {
    const { state, reader } = stripeAccount(days(9));
    expect(await syncStripeRecords(reader, { range: state.range, wantedFrom: WANTED, now: NOW, maxPages: 2 })).toMatchObject({ ok: true, complete: false });
    expect(state.range.readFrom! > WANTED).toBe(true);
    expect(await syncStripeRecords(reader, { range: { ...state.range }, wantedFrom: WANTED, now: NOW })).toMatchObject({ complete: true });
    expect(state.stored.size).toBe(9);
  });
  it("gets past many records of one second", async () => {
    const same = Array.from({ length: 7 }, (_, i) => txn(`s${i}`, at("2026-11-05T12:00:00Z")));
    const { state, reader } = stripeAccount(same);
    expect(await syncStripeRecords(reader, { range: state.range, wantedFrom: WANTED, now: NOW, maxPages: 20 })).toMatchObject({ complete: true });
    expect(state.stored.size).toBe(7);
  });
  const atTheBound = (n: number) => Array.from({ length: n }, (_, i) => txn(`b${String(i).padStart(4, "0")}`, at(WANTED)));
  it("reads every record of the first wanted second when a page ends inside it", async () => {
    const { state, reader } = stripeAccount(atTheBound(101), 100);
    expect(await syncStripeRecords(reader, { range: state.range, wantedFrom: WANTED, now: NOW })).toMatchObject({ ok: true, complete: true });
    expect(state.stored.size).toBe(101);
  });
  it("does not claim the first wanted second when it is stopped inside it, and finishes it the next time", async () => {
    const { state, reader } = stripeAccount(atTheBound(101), 100);
    expect(await syncStripeRecords(reader, { range: state.range, wantedFrom: WANTED, now: NOW, maxPages: 1 })).toMatchObject({ ok: true, complete: false });
    expect(at(state.range.readFrom!)).toBeGreaterThan(at(WANTED));
    expect(await syncStripeRecords(reader, { range: { ...state.range }, wantedFrom: WANTED, now: NOW })).toMatchObject({ complete: true });
    expect(state.stored.size).toBe(101);
    expect(state.range).toEqual({ readFrom: WANTED, readThrough: NOW.toISOString() });
  });
  it("stops at its page limit inside a very full second instead of looping", async () => {
    const { state, reader } = stripeAccount(atTheBound(1_000), 100);
    expect(await syncStripeRecords(reader, { range: state.range, wantedFrom: WANTED, now: NOW, maxPages: 4 })).toMatchObject({ ok: true, complete: false });
    expect(state.calls).toBe(4);
    expect(at(state.range.readFrom!)).toBeGreaterThan(at(WANTED));
    expect(await syncStripeRecords(reader, { range: { ...state.range }, wantedFrom: WANTED, now: NOW, maxPages: 11 })).toMatchObject({ complete: true });
    expect(state.stored.size).toBe(1_000);
  });
  it("does not move the range when Stripe fails half way through the new records", async () => {
    const { state, reader } = stripeAccount(days(20));
    const range = { readFrom: WANTED, readThrough: "2026-11-10T00:00:00.000Z" };
    state.range = { ...range };
    state.failAt = 2;
    expect(await syncStripeRecords(reader, { range, wantedFrom: WANTED, now: NOW })).toMatchObject({ ok: false, failure: "stripe_unavailable" });
    expect(state.range).toEqual(range);
    expect(state.saves.at(-1)).toEqual({ failure: "stripe_unavailable", ranged: false });
  });
  it("tells a refusal by Stripe from an outage", async () => {
    const { state, reader } = stripeAccount(days(1));
    state.failAt = 1;
    state.error = Object.assign(new Error("no"), { statusCode: 403 });
    expect(await syncStripeRecords(reader, { range: state.range, wantedFrom: WANTED, now: NOW })).toMatchObject({ failure: "stripe_refused" });
  });
  it("reads an account with no records as read, not as unknown", async () => {
    const { state, reader } = stripeAccount([]);
    expect(await syncStripeRecords(reader, { range: state.range, wantedFrom: WANTED, now: NOW })).toMatchObject({ complete: true });
    expect(state.range.readFrom).toBe(WANTED);
  });
});

describe("the switch and the stretch", () => {
  beforeEach(() => { vi.unstubAllEnvs(); });
  it("is off unless the server says exactly on", () => {
    expect([undefined, "", "true", "1", "ON", "on "].map((v) => booksStripeFeesOn({ HONE_BOOKS_STRIPE_FEES: v }))).toEqual([false, false, false, false, false, false]);
    expect(booksStripeFeesOn({ HONE_BOOKS_STRIPE_FEES: "on" })).toBe(true);
  });
  it("calls nothing while it is off", async () => {
    vi.stubEnv("HONE_BOOKS_STRIPE_FEES", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(await checkStripeForStudio({ id: "s", timezone: "America/Toronto" })).toMatchObject({ ok: false, failure: "not_started" });
  });
  it("reads back to a payment made ahead of its visit", () => {
    const p = { id: "a", visitDate: "2026-11-20", paymentIntentId: "pi", chargeId: null, amountCents: 1, paidAt: "2026-10-02T10:00:00Z" };
    expect(wantedFrom("2026-11-01", "America/Toronto", [])).toBe(WANTED);
    expect(wantedFrom("2026-11-01", "America/Toronto", [p])).toBe("2026-10-02T09:59:00.000Z");
    expect(wantedFrom("2026-11-01", "America/Toronto", [{ ...p, visitDate: "2026-10-05" }])).toBe(WANTED);
  });
});
