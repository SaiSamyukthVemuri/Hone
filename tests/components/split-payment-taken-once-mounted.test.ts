// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// One $100 visit paid through the real checkout panel, the real server actions and the real charge and refund code, with
// the fake Stripe. Only the network and the database are stand-ins. The database keeps the rules the migrations enforce:
// one row per submission id, one claim per attempt, and never more prepared, charged or recorded than the bill.
// Each case ends with what matters: how often the card was charged, what was recorded, and what the owner reads.

type Row = Record<string, unknown>;
type Trouble = "slow" | "lost_before" | "lost_after" | "hold";
const RUN_ID = `run-interrupt-${process.pid}`;
const db = vi.hoisted(() => ({
  attempts: [] as Array<Record<string, unknown>>, externals: [] as Array<Record<string, unknown>>, refunds: [] as Array<Record<string, unknown>>,
  net: [] as Array<[string, "slow" | "lost_before" | "lost_after" | "hold"]>, release: [] as Array<() => void>, calls: [] as string[],
  signedOut: false, switchAnswers: [] as Array<{ data: unknown; error: unknown; status: number }>, loseClaim: false, n: 0,
  identityDown: 0, ledgerDown: 0, authorizationUnread: 0, loseCommands: 0, unread: null as null | { table: string; skip: number },
}));
const STUDIO = "11111111-1111-4111-8111-111111111111";
const APPT = "22222222-2222-4222-8222-222222222222";
const BILL = 10000;
const LOST = { data: null, error: { code: "", message: "TypeError: fetch failed" }, status: 0 };
const uuid = () => `00000000-0000-4000-8000-${String((db.n += 1)).padStart(12, "0")}`;
const held = () => [...db.attempts.filter((a) => ["ready", "pending_stripe", "succeeded"].includes(String(a.status))), ...db.externals.filter((e) => e.state !== "voided")]
  .reduce((n, r) => n + Number(r.amount_cents), 0);

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/dashboard" }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/stripe/session-payment-stripe", async () => {
  const { createFakeStripe } = await import("@/lib/stripe/e2e-fake-stripe");
  return { getSessionPaymentStripe: async () => createFakeStripe() };
});
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/lib/billing/charge-description", () => ({ buildChargeDescription: () => "visit" }));
vi.mock("@/lib/billing/auto-payment-receipt", () => ({ autoSendReceiptAfterCharge: async () => ({ kind: "skipped" }) }));
vi.mock("@/lib/billing/prepared-charge-expiry", async (actual) => ({ ...(await actual<object>()), expireStalePreparedCharges: async () => ({ ok: true, expired: 0 }) }));
vi.mock("@/lib/billing/authoritative-session-payment", async (actual) => ({ ...(await actual<object>()), getAuthoritativeSessionPaymentAmount: async () => ({ ok: true, result: { kind: "resolved", amountCents: 10000 } }) }));
vi.mock("@/lib/consent/current-card-authorization", () => ({ getChargeReadyCardAuthorizationStatus: async () => {
  if (db.authorizationUnread > 0) { db.authorizationUnread -= 1; return { kind: "authorization_unverified" }; }
  return { kind: "signed_current", signatureId: "sig-1" };
} }));
vi.mock("@/lib/billing/session-payment-eligibility", () => ({
  getSessionPaymentEligibility: async () => ({
    eligible: true, client: { id: "client-1" }, card: { id: "cpm-1" }, cardAuthorization: { signatureId: "sig-1" }, stripeAccountId: "acct_test",
    stripeCustomerId: "cus_test", stripePaymentMethodId: "pm_test", existingAttempts: [], jurisdiction: { currency: "cad" },
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => {
    if (db.identityDown > 0) { db.identityDown -= 1; throw new Error("Failed to load practitioner: unknown"); }
    if (db.signedOut) throw Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    return { practitioner: { id: "owner-1", role: "owner", active: true }, studio: { id: STUDIO, timezone: "UTC" } };
  },
}));
const CONFIG: Record<string, Row> = {
  client_payment_methods: { id: "cpm-1", studio_id: STUDIO, client_id: "client-1", status: "active", removed_at: null, stripe_livemode: false, stripe_account_id: "acct_test", stripe_customer_id: "cus_test", stripe_payment_method_id: "pm_test", card_authorization_signature_id: "sig-1" },
  studio_payment_settings: { stripe_account_id: "acct_test", stripe_livemode: false, stripe_account_status: "enabled", stripe_charges_enabled: true, stripe_account_country: "CA", stripe_account_country_conflict: null },
  studio_payment_jurisdictions: { payment_country: "CA", payment_currency: "cad" },
  client_stripe_customers: { stripe_customer_id: "cus_test" },
  sessions: { id: "session-1" },
};
function table(name: string) {
  const keep: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  const rows = () => (name === "payment_charge_attempts" ? db.attempts : name === "payment_refunds" ? db.refunds : []).filter((r) => keep.every((k) => k(r)));
  const answer = () => {
    if (CONFIG[name]) return [{ ...CONFIG[name] }];
    const found = rows();
    if (patch) for (const r of found) Object.assign(r, patch);
    return found.map((r) => ({ ...r }));
  };
  const q: Row = {};
  const self = () => q;
  const dropped = () => {
    if (db.unread?.table !== name || patch) return false;
    if (db.unread.skip > 0) { db.unread.skip -= 1; return false; }
    db.unread = null;
    return true;
  };
  Object.assign(q, {
    select: self, order: self, limit: self,
    eq: (c: string, v: unknown) => { keep.push((r) => r[c] === v); return q; },
    is: (c: string, v: unknown) => { keep.push((r) => (r[c] ?? null) === v); return q; },
    not: (c: string, _op: string, v: unknown) => { keep.push((r) => (r[c] ?? null) !== v); return q; },
    in: (c: string, v: unknown[]) => { keep.push((r) => v.includes(r[c])); return q; },
    update: (p: Row) => { patch = p; return q; },
    maybeSingle: async () => (dropped() ? LOST : { data: answer()[0] ?? null, error: null }),
    then: (done: (v: unknown) => unknown) => Promise.resolve({ data: answer(), error: null }).then(done),
    insert: (row: Row) => ({ select: () => ({ single: async () => {
      if (db.attempts.some((a) => a.submission_id === row.submission_id)) return { data: null, error: { code: "23505" } };
      if (held() + Number(row.amount_cents) > BILL) return { data: null, error: { code: "PY002" } };
      const saved = { ...row, id: uuid(), visit_bill_id: "bill-1", stripe_payment_intent_id: null, stripe_charge_id: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      db.attempts.push(saved);
      return { data: { id: saved.id }, error: null };
    } }) }),
  });
  return q;
}
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: table,
    rpc: async (fn: string, args: Row) => {
      if (fn === "platform_rollout_enabled_for") return db.switchAnswers.shift() ?? { data: true, error: null, status: 200 };
      if (fn === "claim_session_payment_charge_attempt") {
        const row = db.attempts.find((a) => a.id === args.p_attempt_id)!;
        const result = row.status === "ready" ? "claimed" : row.status === "pending_stripe" ? "already_pending" : row.status === "succeeded" ? "already_succeeded" : "not_ready";
        if (result === "claimed") Object.assign(row, { status: "pending_stripe", updated_at: new Date().toISOString() });
        if (db.loseClaim) { db.loseClaim = false; return LOST; }
        return { data: [{ ...row, result }], error: null, status: 200 };
      }
      if (fn === "finish_payment_refund") {
        const row = db.refunds.find((r) => r.id === args.p_refund_id)!;
        if (row.status !== "pending_stripe") return { data: [{ result: "already_settled" }], error: null };
        Object.assign(row, { status: args.p_outcome });
        return { data: [{ result: "finished" }], error: null };
      }
      return { data: null, error: null };
    },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: table,
    auth: { getUser: async () => ({ data: { user: null }, error: { name: "AuthSessionMissingError", status: 400 } }) },
    rpc: async (fn: string, a: Row) => {
      const out = command(fn, a);
      if (db.loseCommands > 0) { db.loseCommands -= 1; return LOST; }
      return out;
    },
  }),
}));
function command(fn: string, a: Row) {
      const ok = (result: string, id: unknown) => ({ data: [{ result, payment_id: id }], error: null, status: 200 });
      if (fn === "record_visit_external_payment") {
        const had = db.externals.find((e) => e.submission_id === a.p_submission_id);
        if (had) return ok("already_recorded", had.id);
        if (held() + Number(a.p_amount_cents) > BILL) return ok("exceeds_balance", null);
        const row = { id: uuid(), submission_id: a.p_submission_id, method: a.p_method, amount_cents: a.p_amount_cents, state: a.p_method === "paid_cash" ? "confirmed" : "pending_confirmation" };
        db.externals.push(row);
        return ok("recorded", row.id);
      }
      if (fn === "confirm_visit_external_payment") {
        const row = db.externals.find((e) => e.id === a.p_payment_id)!;
        if (row.state === "confirmed") return ok("already_confirmed", row.id);
        row.state = "confirmed";
        return ok("confirmed", row.id);
      }
      if (fn === "void_visit_external_payment") {
        const row = db.externals.find((e) => e.id === a.p_payment_id)!;
        if (row.state === "confirmed") return ok("confirmed_is_final", row.id);
        row.state = "voided";
        return ok("voided", row.id);
      }
      if (fn === "cancel_split_card_attempt") {
        const row = db.attempts.find((x) => x.id === a.p_attempt_id)!;
        if (row.status !== "ready") return ok("not_cancellable", row.id);
        row.status = "cancelled";
        return ok("cancelled", row.id);
      }
      if (fn === "request_payment_refund") {
        const had = db.refunds.find((r) => r.submission_id === a.p_submission_id);
        if (had) return { data: [{ result: "already_requested", refund_id: had.id }], error: null, status: 200 };
        const row = { id: uuid(), studio_id: STUDIO, submission_id: a.p_submission_id, attempt_id: a.p_attempt_id, amount_cents: a.p_amount_cents, kind: a.p_kind, status: "pending_stripe", source: "hone", requested_at: new Date().toISOString(), stripe_refund_id: null };
        db.refunds.push(row);
        return { data: [{ result: "requested", refund_id: row.id }], error: null, status: 200 };
      }
      throw new Error(`unexpected command ${fn}`);
}
function ledger(): VisitLedger {
  return {
    bill: { id: "bill-1", totalCents: BILL, currency: "cad", referenceFeeCents: null, feeAdjustmentReason: null, createdAt: "2026-12-01T00:00:00Z" },
    cards: db.attempts.map((a) => ({ kind: "card" as const, id: String(a.id), amountCents: Number(a.amount_cents), status: String(a.status), at: "2026-12-01T00:00:00Z", platformFeeCents: null, test: true })),
    externals: db.externals.map((e) => ({ kind: "external" as const, id: String(e.id), method: e.method as "paid_cash", amountCents: Number(e.amount_cents), state: e.state as "confirmed", at: "2026-12-01T00:00:00Z" })),
    refunds: db.refunds.map((r) => ({ id: String(r.id), attemptId: r.attempt_id as string, externalPaymentId: null, amountCents: Number(r.amount_cents), status: String(r.status), kind: r.kind as "payment_reversal", at: "2026-12-01T00:00:00Z", test: true })),
  } as unknown as VisitLedger;
}
vi.mock("@/lib/billing/visit-payments", async (actual) => ({ ...(await actual<object>()), loadVisitLedger: async () => {
  if (db.ledgerDown > 0) { db.ledgerDown -= 1; return { ok: false }; }
  return { ok: true, ledger: ledger() };
} }));
vi.mock("@/app/(app)/visit-payment-actions", async (actual) => {
  const real = await actual<Record<string, (fd: FormData) => Promise<unknown>>>();
  const overNetwork = (name: string) => async (fd: FormData) => {
    db.calls.push(name);
    const at = db.net.findIndex(([n]) => n === name);
    const trouble = at < 0 ? null : db.net.splice(at, 1)[0][1];
    if (trouble === "slow") await new Promise<void>((r) => setTimeout(r, 20_000));
    if (trouble === "hold") await new Promise<void>((r) => { db.release.push(r); });
    if (trouble === "lost_before") throw new TypeError("Failed to fetch");
    const out = await real[name](fd);
    if (trouble === "lost_after") throw new TypeError("Failed to fetch");
    return out;
  };
  return Object.fromEntries(Object.keys(real).map((name) => [name, overNetwork(name)]));
});
import { SplitVisitPayments } from "@/components/split-visit-payments";
import { cleanupFakeStripeFiles } from "@/lib/stripe/e2e-fake-ledger";
import { getFakeStripeCalls, resetFakeStripeState } from "@/lib/stripe/e2e-fake-stripe";
import { visitBalance, type VisitLedger } from "@/lib/billing/visit-payments-core";
import type { SplitState } from "@/app/(app)/visit-payment-actions";

type Tab = { host: HTMLElement; root: Root };
let tabs: Tab[] = [];
const fresh = (): SplitState => ({ ledger: ledger(), balance: visitBalance(ledger()) });
function Panel() {
  const [state, set] = useState(fresh);
  return createElement(SplitVisitPayments, { appointmentId: APPT, currency: "cad", state, onChanged: (n: SplitState | null) => { if (n) set(n); } });
}
function open(): Tab {
  const host = document.createElement("div");
  document.body.append(host);
  const tab = { host, root: createRoot(host) };
  act(() => tab.root.render(createElement(Panel)));
  tabs.push(tab);
  return tab;
}
const close = (tab: Tab) => { act(() => tab.root.unmount()); tab.host.remove(); tabs = tabs.filter((t) => t !== tab); };
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const button = (tab: Tab, re: RegExp) => [...tab.host.querySelectorAll("button")].find((b) => re.test(b.textContent ?? "") && !b.disabled && !b.closest("fieldset[disabled]"));
// Constraint: the panel takes a press only after its words have been at rest for 700 ms.
const press = async (tab: Tab, re: RegExp, settle = 1_000) => { await wait(800); const b = button(tab, re); if (!b) throw new Error(`no button ${re} in: ${tab.host.textContent}`); act(() => b.click()); await wait(settle); };
const fill = (el: Element, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const amount = (tab: Tab, v: string) => fill(tab.host.querySelector('fieldset input[inputmode="decimal"]')!, v);
const pay = (tab: Tab, how: string) => act(() => { [...tab.host.querySelectorAll("label")].find((l) => l.textContent === how)!.querySelector("input")!.click(); });
const reads = (tab: Tab) => tab.host.querySelector('[data-testid="split-note"]')?.textContent ?? "";
const history = (tab: Tab) => tab.host.querySelector('[data-testid="split-history"]')?.textContent ?? "";
const checking = (tab: Tab) => tab.host.querySelector('[data-testid="split-checking"]') !== null;
const charged = () => getFakeStripeCalls(RUN_ID).filter((c) => c.method === "pi_create" && !c.replay).map((c) => c.amountCents);
const refunded = () => getFakeStripeCalls(RUN_ID).filter((c) => c.method === "refund_create" && !c.replay).map((c) => c.amountCents);
const cards = () => db.attempts.map((a) => [a.amount_cents, a.status]);
const trouble = (action: string, what: Trouble) => { db.net.push([action, what]); };

beforeEach(() => {
  vi.stubEnv("HONE_E2E_FAKE_STRIPE", "1");
  vi.stubEnv("HONE_E2E_RUN_ID", RUN_ID);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(db, { attempts: [], externals: [], refunds: [], net: [], release: [], calls: [], signedOut: false, switchAnswers: [], loseClaim: false, n: 0, identityDown: 0, ledgerDown: 0, authorizationUnread: 0, loseCommands: 0, unread: null });
  window.sessionStorage.clear();
  resetFakeStripeState(RUN_ID);
});
afterEach(() => { for (const t of [...tabs]) close(t); cleanupFakeStripeFiles(RUN_ID); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const PAID = "Card payment received.";

describe("one part payment is taken once", () => {
  it("control: one press is one charge", async () => {
    const tab = open();
    await press(tab, /^Charge card/);
    expect({ charged: charged(), cards: cards(), reads: reads(tab) }).toEqual({ charged: [10000], cards: [[10000, "succeeded"]], reads: PAID });
  });

  it("a status check whose database answer is lost says 'checking', never 'failed', and no second payment can be started", async () => {
    db.loseClaim = true;
    trouble("runSplitCardPaymentAction", "lost_after");
    const tab = open();
    amount(tab, "50.00");
    await press(tab, /^Charge card/);
    expect(cards()).toEqual([[5000, "pending_stripe"]]);
    expect(checking(tab)).toBe(true);
    close(tab);
    db.loseClaim = true;
    const again = open();
    await wait(1_000);
    expect(db.loseClaim).toBe(false);
    expect({ checking: checking(again), reads: reads(again), canCharge: button(again, /^Charge card/) !== undefined }).toEqual({ checking: true, reads: "", canCharge: false });
    await wait(4_000);
    expect({ charged: charged(), cards: cards(), reads: reads(again) }).toEqual({ charged: [5000], cards: [[5000, "succeeded"]], reads: PAID });
  });

  it("closed while $40 is being prepared, reopened and pressed again: one payment", async () => {
    trouble("prepareSplitCardPaymentAction", "hold");
    const tab = open();
    amount(tab, "40.00");
    await press(tab, /^Charge card/);
    close(tab);
    const again = open();
    amount(again, "40.00");
    await press(again, /^Charge card/);
    await act(async () => { db.release.forEach((r) => r()); });
    await wait(5_000);
    expect({ charged: charged(), cards: cards() }).toEqual({ charged: [4000], cards: [[4000, "succeeded"]] });
  });

  it("after that payment has finished, a second $40 on purpose is a new payment", async () => {
    trouble("runSplitCardPaymentAction", "hold");
    const tab = open();
    amount(tab, "40.00");
    await press(tab, /^Charge card/);
    close(tab);
    await act(async () => { db.release.forEach((r) => r()); });
    await wait(5_000);
    const again = open();
    amount(again, "40.00");
    await press(again, /^Charge card/);
    expect(charged()).toEqual([4000, 4000]);
  });

  it("a second $40 on purpose is charged and recorded, also when the answer to the first one did not arrive", async () => {
    trouble("runSplitCardPaymentAction", "lost_after");
    const tab = open();
    amount(tab, "40.00");
    await press(tab, /^Charge card/);
    close(tab);
    const again = open();
    expect(again.host.textContent).toContain("Up to $60.00 CAD can be collected now");
    amount(again, "40.00");
    await press(again, /^Charge card/);
    expect({ charged: charged(), cards: cards(), reads: reads(again) }).toEqual({ charged: [4000, 4000], cards: [[4000, "succeeded"], [4000, "succeeded"]], reads: PAID });
    expect(again.host.textContent).toContain("Up to $20.00 CAD can be collected now");
  });

  it("closed while $40 cash is being recorded, reopened and pressed again: one record", async () => {
    trouble("recordExternalPaymentAction", "hold");
    const tab = open();
    pay(tab, "Cash");
    amount(tab, "40.00");
    await press(tab, /^Record cash received/);
    close(tab);
    const again = open();
    pay(again, "Cash");
    amount(again, "40.00");
    await press(again, /^Record cash received/);
    await act(async () => { db.release.forEach((r) => r()); });
    await wait(1_000);
    expect(db.externals.map((e) => e.amount_cents)).toEqual([4000]);
  });

  it("a second screen opened before the $40 was paid cannot take it again: it is told that the balance changed", async () => {
    const first = open();
    const second = open();
    amount(first, "40.00");
    amount(second, "40.00");
    await press(first, /^Charge card/);
    window.sessionStorage.clear();
    await press(second, /^Charge card/);
    expect({ charged: charged(), cards: cards() }).toEqual({ charged: [4000], cards: [[4000, "succeeded"]] });
    expect(reads(second)).toMatch(/payments for this visit changed/);
    expect(second.host.textContent).toContain("Up to $60.00 CAD can be collected now");
    await press(second, /^Charge card/);
    expect(charged()).toEqual([4000, 4000]);
  });

  it("a reason typed for a refund is never kept in the browser", async () => {
    const tab = open();
    await press(tab, /^Charge card/);
    await press(tab, /^Refund or reduce a payment$/);
    const box = tab.host.querySelector('[data-testid="split-refund-form"]')!;
    fill(box.querySelector('input[inputmode="decimal"]')!, "40.00");
    fill(box.querySelector('input[maxlength="500"]')!, "Treatment stopped early");
    trouble("refundCardPaymentAction", "lost_before");
    await press(tab, /^Record .+ refund$/);
    expect(window.sessionStorage.length).toBe(1);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toMatch(/Treatment/);
  });
});
