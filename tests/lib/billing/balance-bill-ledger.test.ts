import { beforeEach, describe, expect, it, vi } from "vitest";
import { PART_PAID_SCENARIOS, SCENARIOS, STUDIO, fakeSupabase, scenarioRows, type Rows } from "../finance/fixtures/recorded-tax-scenarios";

const db = vi.hoisted(() => ({ rows: {} as Rows, queried: [] as string[], currency: "cad" }));
const client = () => Object.assign(fakeSupabase(db), { rpc: async () => ({ data: db.rows.position ?? [], error: null }) });
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => client() }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/billing/studio-live", () => ({ readStudioLive: async () => true }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "CA", currency: db.currency } }) }));

const { loadVisitLedger } = await import("@/lib/billing/visit-payments");
const { balanceBillsFollow } = await import("@/lib/billing/opening-payment");
const { visitBalance, visitPaymentStatus, historyLines } = await import("@/lib/billing/visit-payments-core");
const { visitMoneySummary } = await import("@/lib/billing/visit-money");

const VISIT = "22222222-2222-4222-8222-222222222222";
const ALL = [...SCENARIOS, ...PART_PAID_SCENARIOS];
const rowsFor = (name: string) => {
  const s = ALL.find((x) => x.name === name);
  if (!s) throw new Error(name);
  // The earlier-card read takes only real ids, so the fixture's short visit id becomes one.
  return JSON.parse(JSON.stringify(scenarioRows(s)).replaceAll('"a1"', `"${VISIT}"`)) as Rows;
};
const load = async () => {
  const r = await loadVisitLedger(STUDIO.id, VISIT);
  if (!r.ok) throw new Error("ledger read failed");
  return r.ledger;
};
beforeEach(() => { db.rows = {}; db.queried = []; db.currency = "cad"; });

describe("checkout shows the balance of a part payment before anything is written", () => {
  it.each([
    ["part paid in cash, tax included", 11300, 5000, 6300, 725],
    ["paid the pre-tax price but not all of the tax", 11300, 10500, 800, 92],
    ["$50 cash against an untaxed $113 fee", 11300, 5000, 6300, null],
    ["a card payment refunded in full, then $50 cash against the same fee", 11300, 5000, 6300, 725],
  ] as const)("%s", async (name, total, paid, owed, balanceTax) => {
    db.rows = rowsFor(name);
    const ledger = await load();
    expect(ledger.bill).toMatchObject({ unsaved: true, id: "", totalCents: owed, opening: { id: "st1", amountCents: paid } });
    expect(ledger.bill?.tax?.liveTaxCents ?? null).toBe(balanceTax);
    expect(visitBalance(ledger)).toMatchObject({ totalCents: total, confirmedCents: paid, owedCents: owed, collectableCents: owed });
    expect(visitPaymentStatus(ledger)).toMatchObject({ kind: "part", partPaid: { totalCents: total, paidCents: paid, owedCents: owed } });
    expect(visitMoneySummary(ledger).collectedCents).toBe(paid);
    expect(historyLines(ledger).filter((l) => l.key.startsWith("opening:"))).toMatchObject([{ amountCents: paid, status: "received", direction: "in" }]);
  });

  it.each(["paid in full with tax", "a waived fee", "a historical visit with no tax recorded, in a studio that charges tax now", "$50 of a taxed fee whose recorded tax cannot be read", "$50 recorded in another currency"])(
    "offers none for %s", async (name) => {
      db.rows = rowsFor(name);
      expect((await load()).bill).toBeNull();
    });

  it("offers none beside a card payment that still holds money", async () => {
    const rows = rowsFor("a card payment refunded in full, then $50 cash against the same fee");
    db.rows = { ...rows, payment_charge_attempts: [{ ...rows.payment_charge_attempts[0], refund_amount_cents: 11299 }] };
    expect((await load()).bill).toBeNull();
  });
});

describe("a stored balance bill", () => {
  it("reads the whole visit from the first payment plus the bill", async () => {
    db.rows = { ...rowsFor("$50 recorded first, then $20 cash on the balance"), position: [{ refunded_cents: 0, review_open: false }] };
    const ledger = await load();
    expect(ledger.bill?.unsaved).toBeUndefined();
    expect(visitBalance(ledger)).toMatchObject({ totalCents: 11300, confirmedCents: 7000, owedCents: 4300, collectableCents: 4300 });
    expect(historyLines(ledger).map((l) => l.amountCents).sort()).toEqual([2000, 5000]);
  });

  it("fails the read when the first payment it names cannot be found, rather than show a smaller visit", async () => {
    db.rows = { ...rowsFor("$50 recorded first, then $20 cash on the balance"), appointment_settlements: [], position: [{ refunded_cents: 0 }] };
    expect((await loadVisitLedger(STUDIO.id, VISIT)).ok).toBe(false);
  });

  it("only a bill that names the recorded payment lets both stand on one visit", async () => {
    const supabase = client() as never;
    db.rows = rowsFor("$50 recorded first, then $20 cash on the balance");
    expect(await balanceBillsFollow(supabase, "s1", new Map([[VISIT, "st1"]]))).toBe(true);
    expect(await balanceBillsFollow(supabase, "s1", new Map([[VISIT, "st2"]]))).toBe(false);
    db.rows = rowsFor("$50 cash against a $113 bill");
    expect(await balanceBillsFollow(supabase, "s1", new Map([[VISIT, "st1"]]))).toBe(false);
    expect(await balanceBillsFollow(supabase, "s1", new Map())).toBe(true);
  });
});
