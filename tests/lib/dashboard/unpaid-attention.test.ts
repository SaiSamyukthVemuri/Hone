import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Rows = Record<string, unknown[]>;
const db = vi.hoisted(() => ({ rows: {} as Rows, errors: new Set<string>(), queried: [] as string[], eqs: [] as string[], insurer: { data: null, error: { code: "PGRST202" } } as { data: unknown; error: unknown }, ins: [] as Array<{ table: string; col: string; n: number; chars: number }> }));
// The studio-live probe runs on the service role: serve it the same fixture client the user client uses.
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => (globalThis as { __uaClient?: unknown }).__uaClient }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => (((globalThis as { __uaClient?: unknown }).__uaClient = {
    rpc: async () => db.insurer,
    from(table: string) {
      db.queried.push(table);
      const b: Record<string, unknown> = {};
      const done = () => ({ data: db.errors.has(table) ? null : (db.rows[table] ?? []), error: db.errors.has(table) ? { code: "XX000" } : null });
      for (const m of ["select", "eq", "is", "not", "lte", "gte", "order", "limit"]) b[m] = () => b;
      b.eq = (col: string, val: unknown) => {
        db.eqs.push(`${table}.${col}=${String(val)}`);
        return b;
      };
      // Records every id list a request carries, to prove no request URL grows past the gateway budget.
      b.in = (col: string, vals: unknown[]) => {
        db.ins.push({ table, col, n: vals.length, chars: vals.map((v) => encodeURIComponent(String(v))).join("%2C").length });
        return b;
      };
      b.then = (res: (v: unknown) => unknown) => Promise.resolve(done()).then(res);
      return b;
    },
  }))),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
const juris = vi.hoisted(() => ({ value: { ok: true, jurisdiction: { country: "CA", currency: "cad" } } as unknown }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: vi.fn(async () => juris.value) }));

const { loadUnpaidAttention, UNPAID_ROW_CAP } = await import("@/lib/dashboard/unpaid-attention");

const NOW = new Date("2026-11-04T12:00:00Z");
const base = { studioId: "s1", studioTimezone: "America/Toronto", viewerIsOwner: true, now: NOW, windowDays: 90 as number | null };
const appt = (id: string, over: Record<string, unknown> = {}) => ({
  id, client_id: `c-${id}`, service_id: "svc", duration_minutes: 60, ends_at: "2026-11-01T15:00:00Z", status: "completed",
  clients: { name: `Client ${id}`, preferred_name: null }, ...over,
});

beforeEach(() => {
  db.errors.clear();
  db.queried = [];
  db.insurer = { data: null, error: { code: "PGRST202" } };
  db.eqs = [];
  db.ins = [];
  juris.value = { ok: true, jurisdiction: { country: "CA", currency: "cad" } };
  db.rows = {
    appointments: [appt("a1")],
    sessions: [{ id: "ss1", appointment_id: "a1", deleted_at: null, price_paid_cents: null }],
    manual_fee_charge_attempts: [],
    payment_charge_attempts: [],
    appointment_settlements: [],
    services: [{ id: "svc", name: "Facial", price_cents: 10000 }],
    client_pricing: [],
  };
});

describe("a visit that waits for its insurer", () => {
  it("is left off the list", async () => {
    db.insurer = { data: ["a1"], error: null };
    expect(await loadUnpaidAttention(base)).toMatchObject({ ok: true, items: [] });
  });
  it("makes the list unavailable when it cannot be read, so nobody is asked for the insurer's part", async () => {
    db.insurer = { data: null, error: { code: "57014" } };
    expect(await loadUnpaidAttention(base)).toEqual({ ok: false });
  });
  it("changes nothing where the database has no insurance", async () => {
    expect(await loadUnpaidAttention(base)).toMatchObject({ ok: true, items: [{ appointmentId: "a1" }] });
  });
});

describe("0446: a taxed settlement is short of the quote plus its tax", () => {
  it("$75.00 cash on an $80.00 visit at 10% lists $13.00 owed, read through the settlement's tax line", async () => {
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: 8000 }];
    db.rows.appointment_settlements = [{ id: "st1", appointment_id: "a1", method: "paid_cash", amount_cents: 7500, quoted_amount_cents: 8000, tax_settings_id: "ts1", tax_cents: 682 }];
    db.rows.sale_tax_lines = [{ sale_id: "st1", rate_milli_pct: 10000 }];
    const r = await loadUnpaidAttention(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0].balance).toEqual({ kind: "owed", outstandingCents: 1300, currency: "cad" });
    expect(db.eqs).toContain("sale_tax_lines.sale_kind=settlement");
  });
  it("exactly $88.00 collected is not listed", async () => {
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: 8000 }];
    db.rows.appointment_settlements = [{ id: "st1", appointment_id: "a1", method: "paid_cash", amount_cents: 8800, quoted_amount_cents: 8000, tax_settings_id: "ts1", tax_cents: 800 }];
    db.rows.sale_tax_lines = [{ sale_id: "st1", rate_milli_pct: 10000 }];
    expect(await loadUnpaidAttention(base)).toMatchObject({ ok: true, items: [] });
  });
  it("a taxed settlement whose own tax rounds to $0 (4 cents collected) still owes the quote's tax: $87.96", async () => {
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: 8000 }];
    db.rows.appointment_settlements = [{ id: "st1", appointment_id: "a1", method: "paid_cash", amount_cents: 4, quoted_amount_cents: 8000, tax_settings_id: "ts1", tax_cents: 0 }];
    db.rows.sale_tax_lines = [{ sale_id: "st1", rate_milli_pct: 10000 }];
    const r = await loadUnpaidAttention(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0].balance).toEqual({ kind: "owed", outstandingCents: 8796, currency: "cad" });
  });
  it("before 0446 (tax columns empty) sale_tax_lines is never read, and the balance is the pre-tax quote as today", async () => {
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: 8000 }];
    db.rows.appointment_settlements = [{ id: "st1", appointment_id: "a1", method: "paid_cash", amount_cents: 7500, quoted_amount_cents: 8000, tax_settings_id: null, tax_cents: null }];
    db.errors.add("sale_tax_lines");
    const r = await loadUnpaidAttention(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0].balance).toEqual({ kind: "owed", outstandingCents: 500, currency: "cad" });
    expect(db.queried).not.toContain("sale_tax_lines");
  });
  it("a failed tax line read makes the list unavailable rather than guessing", async () => {
    db.rows.appointment_settlements = [{ id: "st1", appointment_id: "a1", method: "paid_cash", amount_cents: 4, quoted_amount_cents: 8000, tax_settings_id: "ts1", tax_cents: 0 }];
    db.errors.add("sale_tax_lines");
    expect(await loadUnpaidAttention(base)).toEqual({ ok: false });
  });
});

describe("a settled visit keeps the price it was settled against", () => {
  it("settled at $100, then the service price rises to $120: nothing is owed", async () => {
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "paid_cash", amount_cents: 10000, quoted_amount_cents: 10000 }];
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: 12000 }];
    expect(await loadUnpaidAttention(base)).toMatchObject({ ok: true, items: [] });
  });
  it("a client's custom price raised after settlement does not reopen it either", async () => {
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "paid_cash", amount_cents: 10000, quoted_amount_cents: 10000 }];
    db.rows.client_pricing = [{ client_id: "c-a1", service_name: "Facial", price_cents: 15000, notes: null, effective_from: "2026-11-02" }];
    expect(await loadUnpaidAttention(base)).toMatchObject({ ok: true, items: [] });
  });
  it("a part payment is still short of the recorded quote, not of the new price", async () => {
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "paid_cash", amount_cents: 6000, quoted_amount_cents: 10000 }];
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: 12000 }];
    const r = await loadUnpaidAttention(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0].balance).toEqual({ kind: "owed", outstandingCents: 4000, currency: "cad" });
  });
  it("card-paid in full at an old price, price raised: not listed (HON-65: an unknown amount is not a reason to nag)", async () => {
    db.rows.payment_charge_attempts = [{ session_id: "ss1", status: "succeeded", amount_cents: 10000, refund_status: null, refund_amount_cents: null, currency: "cad" }];
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: 12000 }];
    const r = await loadUnpaidAttention(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items).toEqual([]);
  });
  it("card-paid at the same price is still simply paid; an unpaid visit keeps today's quote", async () => {
    db.rows.payment_charge_attempts = [{ session_id: "ss1", status: "succeeded", amount_cents: 10000, refund_status: null, refund_amount_cents: null, currency: "cad" }];
    expect(await loadUnpaidAttention(base)).toMatchObject({ ok: true, items: [] });
    db.rows.payment_charge_attempts = [];
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: 12000 }];
    const r = await loadUnpaidAttention(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0].balance).toEqual({ kind: "owed", outstandingCents: 12000, currency: "cad" });
  });
  it("a collected settlement with no recorded quote, price raised: not listed (HON-65: an unknown amount is not a reason to nag) (Insurance Q-1 / Privacy AS1)", async () => {
    for (const method of ["paid_cash", "paid_e_transfer"]) {
      db.rows.appointment_settlements = [{ appointment_id: "a1", method, amount_cents: 10000, quoted_amount_cents: null }];
      db.rows.services = [{ id: "svc", name: "Facial", price_cents: 12000 }];
      const r = await loadUnpaidAttention(base);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.items).toEqual([]);
    }
  });
  it("a collected settlement with no recorded quote and nothing short of today's price is simply paid", async () => {
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "paid_cash", amount_cents: 10000, quoted_amount_cents: null }];
    expect(await loadUnpaidAttention(base)).toMatchObject({ ok: true, items: [] });
  });
  it("nothing collected keeps today's quote even when a note-only settlement exists", async () => {
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "still_owes", amount_cents: 0, quoted_amount_cents: null }];
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: 12000 }];
    const r = await loadUnpaidAttention(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0].balance).toEqual({ kind: "owed", outstandingCents: 12000, currency: "cad" });
  });
});

describe("Codex P2 (9d9982f1c): a row-capped page is never treated as authoritative", () => {
  const pricingRows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ client_id: i === 0 ? "c-a1" : `other-${i}`, service_name: `Other ${i}`, price_cents: 100, notes: null, effective_from: "2026-01-01" }));
  it("a full (1000-row) client_pricing page is a FAILED CHECK, never an empty list that reads as nothing owed", async () => {
    db.rows.client_pricing = pricingRows(1000);
    expect(await loadUnpaidAttention(base)).toEqual({ ok: false });
  });
  it("a page just under the cap is read normally", async () => {
    db.rows.client_pricing = pricingRows(999);
    const r = await loadUnpaidAttention(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0].balance).toEqual({ kind: "owed", outstandingCents: 10000, currency: "cad" });
  });
  it("a capped services page is also a failed check", async () => {
    db.rows.services = Array.from({ length: 1000 }, (_, i) => ({ id: i === 0 ? "svc" : `s${i}`, name: "Facial", price_cents: 10000 }));
    expect(await loadUnpaidAttention(base)).toEqual({ ok: false });
  });
  it("a capped page on any other read fails the whole load rather than presenting a partial list", async () => {
    db.rows.payment_charge_attempts = Array.from({ length: 1000 }, () => ({ session_id: "ss1", status: "failed", amount_cents: 1, currency: "cad" }));
    expect(await loadUnpaidAttention(base)).toEqual({ ok: false });
  });
});

describe("owner-only", () => {
  it("a non-owner is refused before ANY query is issued", async () => {
    const r = await loadUnpaidAttention({ ...base, viewerIsOwner: false });
    expect(r).toEqual({ ok: false });
    expect(db.queried).toEqual([]);
  });
});

describe("the authoritative balance", () => {
  it("nothing paid: the whole quote is owed, in the studio currency", async () => {
    const r = await loadUnpaidAttention(base);
    expect(r).toMatchObject({ ok: true, notReturned: 0, windowDays: 90 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items).toEqual([expect.objectContaining({ appointmentId: "a1", clientName: "Client a1", balance: { kind: "owed", outstandingCents: 10000, currency: "cad" } })]);
  });
  it("a partial card payment with no recorded quote cannot prove the price at visit time: 'Amount unavailable', refunded or not", async () => {
    // Ruled by OPS (#1356): the current price is not proof of the price on the day, so no remainder is claimed.
    for (const row of [
      { session_id: "ss1", status: "succeeded", amount_cents: 6000, refund_status: null, refund_amount_cents: null, currency: "cad" },
      { session_id: "ss1", status: "succeeded", amount_cents: 6000, refund_status: "succeeded", refund_amount_cents: 2000, currency: "cad" },
    ]) {
      db.rows.payment_charge_attempts = [row];
      const r = await loadUnpaidAttention(base);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.items).toEqual([]);
    }
  });
  it("fully paid by card, or by a cash settlement, or waived: the appointment disappears", async () => {
    db.rows.payment_charge_attempts = [{ session_id: "ss1", status: "succeeded", amount_cents: 10000, refund_status: null, refund_amount_cents: null, currency: "cad" }];
    expect(await loadUnpaidAttention(base)).toMatchObject({ ok: true, items: [] });
    db.rows.payment_charge_attempts = [];
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "paid_cash", amount_cents: 10000 }];
    expect(await loadUnpaidAttention(base)).toMatchObject({ ok: true, items: [] });
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "waived", amount_cents: 0 }];
    expect(await loadUnpaidAttention(base)).toMatchObject({ ok: true, items: [] });
  });
  it("a still_owes note cannot create or change an amount", async () => {
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "still_owes", amount_cents: 99999 }];
    const r = await loadUnpaidAttention(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0].balance).toEqual({ kind: "owed", outstandingCents: 10000, currency: "cad" });
  });
  it("an unknown quote is Amount unavailable, never 0 and never dropped", async () => {
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: null }];
    const r = await loadUnpaidAttention(base);
    expect(r).toMatchObject({ ok: true });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items).toEqual([]);
  });
  it("an unreadable studio jurisdiction is a failed check, not an empty list", async () => {
    juris.value = { ok: false, reason: "missing" };
    expect(await loadUnpaidAttention(base)).toEqual({ ok: false });
  });
  it("a failed services read or a failed client_pricing read is a failed check, never a guessed price and never an empty list", async () => {
    for (const table of ["services", "client_pricing"]) {
      db.errors.clear();
      db.errors.add(table);
      expect(await loadUnpaidAttention(base)).toEqual({ ok: false });
    }
  });
  it("a PER-VISIT unknown (no price on record) is skipped but COUNTED, never silent", async () => {
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: null }];
    const r = await loadUnpaidAttention(base);
    expect(r).toMatchObject({ ok: true, items: [], unlisted: 1 });
  });
});

describe("a failed read is a failed check, never an empty list", () => {
  it.each(["appointments", "sessions", "payment_charge_attempts", "appointment_settlements"])("%s failing", async (table) => {
    db.errors.add(table);
    if (table === "payment_charge_attempts") db.rows.sessions = [{ id: "ss1", appointment_id: "a1" }];
    expect(await loadUnpaidAttention(base)).toEqual({ ok: false });
  });
});

describe("bounds", () => {
  it("All outstanding (windowDays null) reports no window; the row cap says what it cut", async () => {
    db.rows.appointments = Array.from({ length: UNPAID_ROW_CAP + 5 }, (_, i) => appt(`a${i}`));
    db.rows.sessions = [];
    const r = await loadUnpaidAttention({ ...base, windowDays: null });
    expect(r).toMatchObject({ ok: true, windowDays: null });
    if (r.ok) {
      expect(r.items).toHaveLength(UNPAID_ROW_CAP);
      expect(r.notReturned).toBe(5);
    }
  });
});

describe("read-only", () => {
  it("only reads: no insert, update, delete, rpc or upsert exists in the module", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("lib/dashboard/unpaid-attention.ts", "utf8").replace(/\/\/.*$/gm, "");
    expect(src).not.toMatch(/\.(insert|update|delete|upsert|rpc)\(/);
  });
});

// ---------------------------------------------------------------------------
// #1356 fix round: Privacy AO1 / AO2 and Insurance U1 / U2 / U3.
// ---------------------------------------------------------------------------
const card = (over: Record<string, unknown> = {}) => ({
  session_id: "ss1", status: "succeeded", amount_cents: 4000, refund_status: null, refund_amount_cents: null, stripe_refund_status: null, currency: "cad", ...over,
});
const balanceOf = async () => {
  const r = await loadUnpaidAttention(base);
  expect(r.ok).toBe(true);
  return r.ok ? r.items.map((i) => i.balance) : [];
};

describe("AO1: a refund that cannot be read is never 'no refund'", () => {
  it("a succeeded refund with no amount makes the item 'Amount unavailable', not paid and not the full quote", async () => {
    db.rows.payment_charge_attempts = [card({ amount_cents: 10000, refund_status: "succeeded", refund_amount_cents: null })];
    expect(await balanceOf()).toEqual([]);
  });
  it("a refund still pending at the provider is 'Amount unavailable'", async () => {
    db.rows.payment_charge_attempts = [card({ stripe_refund_status: "pending" })];
    expect(await balanceOf()).toEqual([]);
  });
});

describe("AO2 / U2: every other money form either counts or forces 'Amount unavailable'", () => {
  it("a charge on a soft-deleted session is not subtracted and is not ignored", async () => {
    db.rows.sessions = [{ id: "ss1", appointment_id: "a1", deleted_at: "2026-11-02T00:00:00Z", price_paid_cents: null }];
    db.rows.payment_charge_attempts = [card({ amount_cents: 10000 })];
    expect(await balanceOf()).toEqual([]);
  });
  it("a BILLED visit whose card payment sits on a soft-deleted chart is never reported as owing the money it already collected (Codex P2)", async () => {
    db.rows.sessions = [{ id: "ss1", appointment_id: "a1", deleted_at: "2026-11-02T00:00:00Z", price_paid_cents: null }];
    db.rows.payment_charge_attempts = [card({ amount_cents: 10000, appointment_id: "a1", charge_reason: "session_payment", visit_bill_id: "bill-1" })];
    db.rows.visit_bills = [{ appointment_id: "a1", total_cents: 10000, currency: "cad" }];
    const out = await balanceOf();
    expect(out.some((b) => (b as { kind: string }).kind === "owed")).toBe(false);
  });
  it("a PAID billed visit whose chart was soft-deleted is not on the attention list at all (parity with the roster: paid, not 'Amount unavailable')", async () => {
    db.rows.sessions = [{ id: "ss1", appointment_id: "a1", deleted_at: "2026-11-02T00:00:00Z", price_paid_cents: null }];
    db.rows.payment_charge_attempts = [card({ amount_cents: 10000, appointment_id: "a1", charge_reason: "session_payment", visit_bill_id: "bill-1", stripe_livemode: true })];
    db.rows.visit_bills = [{ appointment_id: "a1", total_cents: 10000, currency: "cad" }];
    const r = await loadUnpaidAttention(base);
    expect(r.ok && r.items.length).toBe(0);
    expect(r.ok && r.unlisted).toBe(0);                 // paid: not "Amount unavailable" either
  });
  it("a failed charge on a deleted session is nothing", async () => {
    db.rows.sessions = [{ id: "ss1", appointment_id: "a1", deleted_at: "2026-11-02T00:00:00Z", price_paid_cents: null }];
    db.rows.payment_charge_attempts = [card({ status: "failed" })];
    expect(await balanceOf()).toEqual([{ kind: "owed", outstandingCents: 10000, currency: "cad" }]);
  });
  it("a late-cancellation or no-show fee charge on the appointment forces 'Amount unavailable'", async () => {
    db.rows.payment_charge_attempts = [{ appointment_id: "a1", session_id: null, status: "succeeded", charge_reason: "no_show_fee" }];
    expect(await balanceOf()).toEqual([]);
  });
  it("a manual fee charge on the appointment forces 'Amount unavailable'", async () => {
    db.rows.manual_fee_charge_attempts = [{ appointment_id: "a1", status: "succeeded" }];
    expect(await balanceOf()).toEqual([]);
  });
  it("a price recorded on the session forces 'Amount unavailable'; zero or none does not", async () => {
    db.rows.sessions = [{ id: "ss1", appointment_id: "a1", deleted_at: null, price_paid_cents: 5000 }];
    expect(await balanceOf()).toEqual([]);
    db.rows.sessions = [{ id: "ss1", appointment_id: "a1", deleted_at: null, price_paid_cents: 0 }];
    expect(await balanceOf()).toEqual([{ kind: "owed", outstandingCents: 10000, currency: "cad" }]);
  });
  it("a failed read of a money-form table is an unavailable check, never an empty answer", async () => {
    db.errors.add("manual_fee_charge_attempts");
    expect(await loadUnpaidAttention(base)).toEqual({ ok: false });
  });
});

describe("U3: currencies", () => {
  it("card money in a currency other than the studio's, or in two currencies, is 'Amount unavailable'", async () => {
    db.rows.payment_charge_attempts = [card({ currency: "usd" })];
    expect(await balanceOf()).toEqual([]);
    db.rows.payment_charge_attempts = [card({ currency: "cad" }), card({ currency: "usd" })];
    expect(await balanceOf()).toEqual([]);
  });
  it("a settlement in another currency is 'Amount unavailable'", async () => {
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "paid_cash", amount_cents: 1000, currency: "usd" }];
    expect(await balanceOf()).toEqual([]);
  });
});

describe("U1: no request carries an id list near the gateway limit", () => {
  it("600 appointments: every id list is chunked, each request stays under 4 KB, and nothing is dropped", async () => {
    const many = Array.from({ length: 600 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}` }));
    db.rows.appointments = many.map(({ id }) => appt(id, { client_id: `10000000-0000-4000-8000-${id.slice(-12)}` }));
    db.rows.sessions = many.map(({ id }, i) => ({ id: `20000000-0000-4000-8000-${String(i).padStart(12, "0")}`, appointment_id: id, deleted_at: null, price_paid_cents: null }));
    const r = await loadUnpaidAttention(base);
    expect(r.ok).toBe(true);
    expect(db.ins.length).toBeGreaterThan(0);
    for (const q of db.ins) {
      expect(q.n, `${q.table}.${q.col}`).toBeLessThanOrEqual(80);
      expect(q.chars, `${q.table}.${q.col} id list ${q.chars} chars`).toBeLessThan(4096);
    }
    const covered = (table: string, col: string) => db.ins.filter((q) => q.table === table && q.col === col).reduce((n, q) => n + q.n, 0);
    expect(covered("sessions", "appointment_id")).toBe(600);
    expect(covered("appointment_settlements", "appointment_id")).toBe(600);
    expect(covered("payment_charge_attempts", "session_id")).toBe(600);
  });
});

// ---------------------------------------------------------------------------
// HON-65 acceptance matrix (Photos' nine cases): the same rows through the appointment page's reducer and through Needs attention.
// Synthetic data only. The rule: a visit the page calls "Paid" is never listed, and a visit is listed only when money is provably owed.
// ---------------------------------------------------------------------------
const { deriveAppointmentPaymentState } = await import("@/lib/billing/appointment-payment-state");
const pageWord = () => {
  const attempts = (db.rows.payment_charge_attempts as Array<Record<string, unknown>>)
    .filter((a) => a.session_id === "ss1")
    .sort((x, y) => String(x.created_at ?? "").localeCompare(String(y.created_at ?? "")) || String(x.id ?? "").localeCompare(String(y.id ?? "")));
  return deriveAppointmentPaymentState(true, attempts.map((a) => ({ status: a.status as string, refund_status: a.refund_status as string | null, amount_cents: a.amount_cents as number, refund_amount_cents: a.refund_amount_cents as number | null, stripe_refund_status: (a.stripe_refund_status as string | null) ?? null, stripe_refund_id: (a.stripe_refund_id as string | null) ?? null, cumulative_full_refund_verified: typeof a.stripe_charge_refund_event_id === "string" && a.stripe_charge_refund_event_id.length > 0 })));
};
const listed = async () => {
  const r = await loadUnpaidAttention(base);
  expect(r.ok).toBe(true);
  // R2-1: a visit the page calls Paid is neither listed NOR counted as "no price Hone can verify".
  if (r.ok && pageWord() === "paid") expect(r.unlisted).toBe(0);
  return r.ok ? r.items.length : -1;
};

describe("HON-65: the page's 'Paid' and Needs attention never contradict each other", () => {
  beforeEach(() => {
    db.rows.payment_charge_attempts = [card({ amount_cents: 10000 })];
  });
  it("1. card = quote, nothing else: page Paid, not listed", async () => {
    expect(pageWord()).toBe("paid");
    expect(await listed()).toBe(0);
  });
  it("2. card = quote plus a price recorded on the session: page Paid, not listed (a typed price is not Hone-verified money, and not a reason to nag)", async () => {
    db.rows.sessions = [{ id: "ss1", appointment_id: "a1", deleted_at: null, price_paid_cents: 10000 }];
    expect(pageWord()).toBe("paid");
    expect(await listed()).toBe(0);
  });
  it("3. card = quote plus a charge on a soft-deleted session: page Paid, not listed", async () => {
    db.rows.sessions = [
      { id: "ss1", appointment_id: "a1", deleted_at: null, price_paid_cents: null },
      { id: "ss0", appointment_id: "a1", deleted_at: "2026-11-02T00:00:00Z", price_paid_cents: null },
    ];
    db.rows.payment_charge_attempts = [card({ amount_cents: 10000 }), card({ session_id: "ss0", amount_cents: 10000 })];
    expect(pageWord()).toBe("paid");
    expect(await listed()).toBe(0);
  });
  it("4. card = quote plus a refund still pending: page Refund pending (HON-159), not listed", async () => {
    db.rows.payment_charge_attempts = [card({ amount_cents: 10000, refund_status: "pending_stripe" })];
    expect(pageWord()).toBe("refund_pending");
    expect(await listed()).toBe(0);
  });
  it("5. card below the settled quote: page Paid, so not listed", async () => {
    db.rows.payment_charge_attempts = [card({ amount_cents: 6000 })];
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "still_owes", amount_cents: 0, quoted_amount_cents: 10000 }];
    expect(pageWord()).toBe("paid");
    expect(await listed()).toBe(0);
  });
  it("6. card below today's price, no settlement: page Paid, not listed", async () => {
    db.rows.payment_charge_attempts = [card({ amount_cents: 10000 })];
    db.rows.services = [{ id: "svc", name: "Facial", price_cents: 12000 }];
    expect(pageWord()).toBe("paid");
    expect(await listed()).toBe(0);
  });
  it("7. two attempts, one fully refunded, in both orders: the page word follows (created_at, id) and the dashboard never lists a visit the page calls Paid", async () => {
    const refunded = (at: string) => card({ id: `r-${at}`, created_at: at, amount_cents: 10000, refund_status: "succeeded", refund_amount_cents: 10000, stripe_refund_status: "succeeded" });
    const repaid = (at: string) => card({ id: `p-${at}`, created_at: at, amount_cents: 10000 });
    // The rows are handed over in the WRONG array order on purpose: the order is the timestamp, on both surfaces.
    db.rows.payment_charge_attempts = [repaid("2026-11-02T10:00:00Z"), refunded("2026-11-01T10:00:00Z")]; // refunded first, then repaid
    expect(pageWord()).toBe("refunded_full");
    expect(await listed()).toBe(0);
    db.rows.payment_charge_attempts = [refunded("2026-11-02T10:00:00Z"), repaid("2026-11-01T10:00:00Z")]; // repaid first, then refunded
    expect(pageWord()).toBe("paid");
    expect(await listed()).toBe(0);
  });
  it("8. cash settlement = quote: not listed", async () => {
    db.rows.payment_charge_attempts = [];
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "paid_cash", amount_cents: 10000, quoted_amount_cents: 10000 }];
    expect(await listed()).toBe(0);
  });
  it("9. waived: not listed", async () => {
    db.rows.payment_charge_attempts = [];
    db.rows.appointment_settlements = [{ appointment_id: "a1", method: "waived", amount_cents: 0, quoted_amount_cents: 10000 }];
    expect(await listed()).toBe(0);
  });
  it("control: nothing paid at all is still listed with the whole quote (the check is not simply off)", async () => {
    db.rows.payment_charge_attempts = [];
    const r = await loadUnpaidAttention(base);
    expect(r.ok && r.items.map((i) => i.balance)).toEqual([{ kind: "owed", outstandingCents: 10000, currency: "cad" }]);
  });
});

describe("HON-48 B1: Mine narrows the unpaid read to the owner's own appointments", () => {
  it("with a practitioner id the appointments read is narrowed to it; without one it is the studio's, as before", async () => {
    await loadUnpaidAttention({ ...base, practitionerId: "p-me" });
    expect(db.eqs).toContain("appointments.practitioner_id=p-me");
    expect(db.eqs).toContain("appointments.studio_id=s1");
    db.eqs = [];
    await loadUnpaidAttention(base);
    expect(db.eqs.some((e) => e.startsWith("appointments.practitioner_id="))).toBe(false);
  });
  it("with an appointment id the read is narrowed to that one visit of the same studio", async () => {
    await loadUnpaidAttention({ ...base, windowDays: null, appointmentId: "a1" });
    expect(db.eqs).toContain("appointments.id=a1");
    expect(db.eqs).toContain("appointments.studio_id=s1");
    db.eqs = [];
    await loadUnpaidAttention(base);
    expect(db.eqs.some((e) => e.startsWith("appointments.id="))).toBe(false);
  });
});
