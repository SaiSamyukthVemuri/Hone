// Written-off renewal invoices keep the studio paused until an operator acts. The recovery
// command is explicit, dry run by default, and refuses unless Stripe shows the invoice void (with a later paid renewal)
// or paid. Every applied recovery stores an audit alert first. Synthetic ids, faked Stripe and database.

import { describe, expect, it, vi } from "vitest";
// @ts-expect-error - .mjs utility ships without type declarations
import { parseArgs, recoverWrittenOffRenewal } from "../../scripts/billing/recover-written-off-renewal.mjs";

const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const JAN = 1_790_000_000;
const FEB = JAN + 31 * 86_400;
const opts = (over = {}) => ({ attempt: ATTEMPT, invoice: "in_a", operator: "ops-test", reason: "reviewed", apply: false, ...over });
const invoice = (id: string, status: string, created: number, over = {}) => ({
  id, live: false, status, customer: "cus_a", subscription: "sub_a", reason: "subscription_cycle", created, total: 4900, amountPaid: status === "paid" ? 4900 : 0, credit: 0, ...over,
});

function deps(status: string, over: Record<string, unknown> = {}) {
  const atStripe: Record<string, ReturnType<typeof invoice>> = {
    in_a: invoice("in_a", status, JAN),
    in_b: invoice("in_b", "paid", FEB),
  };
  return {
    live: false,
    atStripe,
    readRenewals: vi.fn(async () => [{ invoice_id: "in_a", paid: false }, { invoice_id: "in_b", paid: true }]),
    readInvoice: vi.fn(async (id: string) => atStripe[id]),
    retrieveSubscription: vi.fn(async () => ({
      id: "sub_a", customer: "cus_a", livemode: false, status: "active",
      metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: "solo" },
    })),
    recordVoided: vi.fn(async () => "voided"),
    applyPaid: vi.fn(async () => "recorded"),
    alert: vi.fn(async () => true),
    now: () => "2026-12-17T12:00:00.000Z",
    ...over,
  };
}

const writes = (d: ReturnType<typeof deps>) => d.recordVoided.mock.calls.length + d.applyPaid.mock.calls.length + d.alert.mock.calls.length;

describe("recover-written-off-renewal: arguments", () => {
  it("needs the attempt, invoice, operator and reason, and is a dry run unless --apply is given", () => {
    expect(parseArgs(["--attempt", ATTEMPT, "--invoice", "in_a", "--operator", "ops-test", "--reason", "reviewed"])).toMatchObject({ apply: false });
    expect(parseArgs(["--attempt", ATTEMPT, "--invoice", "in_a", "--operator", "ops-test", "--reason", "reviewed", "--apply"])).toMatchObject({ apply: true });
    expect(() => parseArgs(["--attempt", ATTEMPT, "--invoice", "in_a", "--operator", "ops-test"])).toThrow();
    expect(() => parseArgs(["--attempt", "nope", "--invoice", "in_a", "--operator", "ops-test", "--reason", "r"])).toThrow();
  });
});

describe("recover-written-off-renewal: refusals", () => {
  it.each(["uncollectible", "open", "draft"])("refuses while Stripe shows the invoice %s, and writes nothing", async (status) => {
    const d = deps(status);
    const r = await recoverWrittenOffRenewal(opts({ apply: true }), d);
    expect(r).toMatchObject({ outcome: "refused_status", status, exitCode: 1 });
    expect(writes(d)).toBe(0);
  });

  it("refuses a void when no paid renewal was created after it at Stripe", async () => {
    const d = deps("void");
    d.atStripe.in_b = invoice("in_b", "paid", JAN - 86_400);
    const r = await recoverWrittenOffRenewal(opts({ apply: true }), d);
    expect(r).toMatchObject({ outcome: "no_later_paid_renewal", exitCode: 1 });
    expect(writes(d)).toBe(0);
  });

  it("refuses an invoice of another attempt, customer, mode or kind", async () => {
    for (const over of [{ customer: "cus_other" }, { live: true }, { reason: "manual" }]) {
      const d = deps("void");
      d.atStripe.in_a = invoice("in_a", "void", JAN, over);
      expect(await recoverWrittenOffRenewal(opts({ apply: true }), d)).toMatchObject({ outcome: "foreign_invoice", exitCode: 2 });
      expect(writes(d)).toBe(0);
    }
    const d = deps("void");
    d.retrieveSubscription.mockResolvedValueOnce({ id: "sub_a", customer: "cus_a", livemode: false, status: "active",
      metadata: { hone_attempt_id: "33333333-3333-4333-8333-333333333333", hone_user_id: USER, hone_plan: "solo" } });
    expect(await recoverWrittenOffRenewal(opts({ apply: true }), d)).toMatchObject({ outcome: "foreign_invoice", exitCode: 2 });
  });

  it("refuses an invoice Hone does not hold as owed for the attempt", async () => {
    const d = deps("void");
    d.readRenewals.mockResolvedValueOnce([{ invoice_id: "in_b", paid: true }]);
    expect(await recoverWrittenOffRenewal(opts({ apply: true }), d)).toMatchObject({ outcome: "not_owed", exitCode: 1 });
    expect(writes(d)).toBe(0);
  });

  it("writes nothing when the audit alert cannot be stored", async () => {
    const d = deps("void", { alert: vi.fn(async () => false) });
    expect(await recoverWrittenOffRenewal(opts({ apply: true }), d)).toMatchObject({ outcome: "audit_unavailable", exitCode: 1 });
    expect(d.recordVoided).not.toHaveBeenCalled();
  });
});

describe("recover-written-off-renewal: the two recovery paths", () => {
  it("dry run (the default) reports the action and writes nothing", async () => {
    const d = deps("void");
    expect(await recoverWrittenOffRenewal(opts(), d)).toMatchObject({ outcome: "dry_run", action: "record_void", paid_invoice: "in_b", exitCode: 0 });
    expect(writes(d)).toBe(0);
  });

  it("void: stores the audit alert, then records the void against the later paid renewal", async () => {
    const d = deps("void");
    const r = await recoverWrittenOffRenewal(opts({ apply: true }), d);
    expect(r).toMatchObject({ outcome: "voided", exitCode: 0 });
    expect(d.alert).toHaveBeenCalledWith(expect.objectContaining({
      event: "renewal_written_off_recovered",
      safe_details: expect.objectContaining({ attempt_id: ATTEMPT, invoice_id: "in_a", action: "record_void", operator: "ops-test", reason: "reviewed", paid_invoice: "in_b" }),
    }));
    expect(d.recordVoided).toHaveBeenCalledWith({ p_attempt: ATTEMPT, p_invoice: "in_a", p_paid_invoice: "in_b", p_event: "operator:ops-test:in_a" });
    expect(d.alert.mock.invocationCallOrder[0]).toBeLessThan(d.recordVoided.mock.invocationCallOrder[0]);
  });

  it("paid: stores the audit alert, then applies the payment through the ordinary renewal command", async () => {
    const d = deps("paid");
    const r = await recoverWrittenOffRenewal(opts({ apply: true }), d);
    expect(r).toMatchObject({ outcome: "recorded", exitCode: 0 });
    expect(d.applyPaid).toHaveBeenCalledWith({
      p_event: "operator:ops-test:in_a", p_attempt: ATTEMPT, p_user: USER, p_plan: "solo", p_customer: "cus_a",
      p_subscription: "sub_a", p_invoice: "in_a", p_kind: "renewal_paid", p_event_at: "2026-12-17T12:00:00.000Z",
    });
    expect(d.recordVoided).not.toHaveBeenCalled();
  });

  it("paid only in part is refused", async () => {
    const d = deps("paid");
    d.atStripe.in_a = invoice("in_a", "paid", JAN, { amountPaid: 1000 });
    expect(await recoverWrittenOffRenewal(opts({ apply: true }), d)).toMatchObject({ outcome: "refused_status", exitCode: 1 });
    expect(writes(d)).toBe(0);
  });

  it("paid by a credit, wholly or together with the card, counts as paid", async () => {
    for (const parts of [{ amountPaid: 0, credit: 4900 }, { amountPaid: 3900, credit: 1000 }]) {
      const d = deps("paid");
      d.atStripe.in_a = invoice("in_a", "paid", JAN, parts);
      expect(await recoverWrittenOffRenewal(opts({ apply: true }), d)).toMatchObject({ outcome: "recorded", exitCode: 0 });
    }
  });

  it("a database answer other than success exits 1", async () => {
    const d = deps("void", { recordVoided: vi.fn(async () => "refused") });
    expect(await recoverWrittenOffRenewal(opts({ apply: true }), d)).toMatchObject({ outcome: "refused", exitCode: 1 });
  });
});
