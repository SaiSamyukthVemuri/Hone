import { describe, expect, it, vi } from "vitest";
import {
  alertAfterBillingApply,
  drainPaidSignupAlert,
  heldPurchaseMessage,
  paidSignupAlertSettled,
  renderPaidStudioAlert,
  type PaidSignupAlertClaim,
  type PaidSignupAlertStore,
} from "@/lib/subscriptions/paid-studio-alert";
import type { PaidInvoiceCommand } from "@/lib/subscriptions/paid-signup";
import type { SignupAlertMessage, SignupAlertSummary } from "@/lib/platform-alerts/signup-alert";

// HON-84 + HON-70 (5 Dec): a paid studio's announcement is the ONE signup email per new studio (#1955, 0413). The paid path sends
// it through sendStudioSignupAlert with its own "Paid Hone studio created" content, and keeps only its retry state: done on
// sent:1, or claimed:0 with no skip; anything else is retried later. In-memory store and a fake sender only: nothing is sent.

const STUDIO = "5a0e4e1c-7b55-4d2b-9c43-1f1e2d3c4b5a";
const ATTEMPT = "0c7b1a8e-2f4d-4e6a-9b1c-3d5e7f9a1b2c";
const ORIGIN = "https://console.hone.test";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** The paid path's retry state, as 0389 keeps it on the attempt: owed until settled, claimable when due. */
function memoryStore() {
  const owed = new Map<string, { studio: string; plan: string; created: string; due: boolean }>([
    [ATTEMPT, { studio: STUDIO, plan: "studio", created: "2026-12-05T14:00:00.000Z", due: true }],
  ]);
  const finished: Array<[string, boolean]> = [];
  const store: PaidSignupAlertStore & { finished: typeof finished; owed: typeof owed } = {
    finished,
    owed,
    async claim(attempt) {
      for (const [id, r] of owed) {
        if (r.due && (attempt === null || attempt === id)) {
          r.due = false; // leased
          return { attempt: id, studio: r.studio, plan: r.plan, created: r.created } satisfies PaidSignupAlertClaim;
        }
      }
      return null;
    },
    async finish(attempt, settled) {
      finished.push([attempt, settled]);
      if (settled) owed.delete(attempt);
      else owed.get(attempt)!.due = true;
    },
  };
  return store;
}
/** 0413 as seen by the paid path: the studio's one record sends once, then claims nothing. */
function oneEmailPerStudio() {
  const sent: SignupAlertMessage[] = [];
  const announced = new Set<string>();
  const send = vi.fn(async (studioId: string, render?: () => SignupAlertMessage): Promise<SignupAlertSummary> => {
    if (announced.has(studioId)) return { claimed: 0, sent: 0 };
    announced.add(studioId);
    sent.push(render!());
    return { claimed: 1, sent: 1 };
  });
  return { send, sent };
}

describe("the paid-studio signup email content", () => {
  it("says a paid studio was created, with the plan, amount and time, and links to the Admin studio list (no record id, G-24)", () => {
    const m = renderPaidStudioAlert({ plan: "studio", created: "2026-12-05T14:00:00.000Z" }, ORIGIN);
    expect(m.subject).toBe("Paid Hone studio created (Studio, 2026-12-05 14:00 UTC)");
    expect(m.text).toMatch(/^Paid studio created/);
    expect(m.text).toContain("$99.00 USD per month");
    expect(m.text).toContain(`${ORIGIN}/admin/studios`);
    expect(m.subject + m.text + (m.html ?? "")).not.toMatch(UUID);
    expect(m.subject + m.text).not.toMatch(/signed up|sign-up|new owner|activated|@|cus_|sub_|in_|cs_/i);
    expect(renderPaidStudioAlert({ plan: "solo", created: "2026-12-05T14:00:00.000Z" }, ORIGIN).text).toContain("$49.00 USD per month");
  });

  it("is deterministic, so every attempt under the 0413 record's key sends the same bytes", () => {
    const a = renderPaidStudioAlert({ plan: "solo", created: "2026-12-05T14:00:00+00:00" }, ORIGIN);
    expect(renderPaidStudioAlert({ plan: "solo", created: "2026-12-05T14:00:00.000Z" }, ORIGIN)).toEqual(a);
  });
});

describe("the done rule", () => {
  it.each([
    [{ claimed: 1, sent: 1 }, true],
    [{ claimed: 0, sent: 0 }, true],
    [{ claimed: 1, sent: 0 }, false],
    [{ claimed: 0, sent: 0, skipped: "recipient_not_configured" }, false],
    [{ claimed: 0, sent: 0, skipped: "no_transport" }, false],
    [{ claimed: 0, sent: 0, skipped: "store_unavailable" }, false],
  ] as const)("%j settled: %s", (summary, settled) => {
    expect(paidSignupAlertSettled(summary as SignupAlertSummary)).toBe(settled);
  });
});

describe("draining a paid studio's signup email", () => {
  it("sends it through the one-per-studio sender with the paid content, once, then settles", async () => {
    const store = memoryStore();
    const one = oneEmailPerStudio();
    expect(await drainPaidSignupAlert(ATTEMPT, { store, send: one.send, origin: ORIGIN })).toBe("settled");
    expect(one.send).toHaveBeenCalledWith(STUDIO, expect.any(Function));
    expect(one.sent).toHaveLength(1);
    expect(one.sent[0].subject).toMatch(/^Paid Hone studio created/);
    expect(store.finished).toEqual([[ATTEMPT, true]]);
    expect(await drainPaidSignupAlert(ATTEMPT, { store, send: one.send, origin: ORIGIN })).toBe("none");
    expect(one.send).toHaveBeenCalledTimes(1);
  });

  it("settles without sending when the studio was already announced (by either path)", async () => {
    const store = memoryStore();
    const send = vi.fn(async () => ({ claimed: 0, sent: 0 }));
    expect(await drainPaidSignupAlert(null, { store, send, origin: ORIGIN })).toBe("settled");
    expect(store.finished).toEqual([[ATTEMPT, true]]);
  });

  it.each([
    { claimed: 1, sent: 0 },
    { claimed: 0, sent: 0, skipped: "recipient_not_configured" as const },
    { claimed: 0, sent: 0, skipped: "store_unavailable" as const },
  ])("keeps it owed for a later retry on %j", async (summary) => {
    const store = memoryStore();
    expect(await drainPaidSignupAlert(ATTEMPT, { store, send: async () => summary, origin: ORIGIN })).toBe("retry");
    expect(store.finished).toEqual([[ATTEMPT, false]]);
    expect(store.owed.get(ATTEMPT)?.due).toBe(true);
  });

  it("never throws: a failing sender or store keeps the email owed", async () => {
    const store = memoryStore();
    expect(await drainPaidSignupAlert(ATTEMPT, { store, send: async () => { throw new Error("boom"); }, origin: ORIGIN })).toBe("retry");
    const broken: PaidSignupAlertStore = { claim: async () => { throw new Error("db"); }, finish: async () => undefined };
    expect(await drainPaidSignupAlert(ATTEMPT, { store: broken, send: async () => ({ claimed: 1, sent: 1 }), origin: ORIGIN })).toBe("retry");
  });
});

describe("after a billing invoice is applied (webhook)", () => {
  const initial = { p_kind: "initial_paid", p_attempt: ATTEMPT } as PaidInvoiceCommand;
  const record = async () => true;
  const notHeld = async () => "already_provisioned";

  it.each(["provisioned", "bound_existing", "already_provisioned", "duplicate"])("drains this attempt's email after %s", async (result) => {
    const drain = vi.fn(async () => "settled" as const);
    await alertAfterBillingApply(initial, result, drain, record, notHeld);
    expect(drain).toHaveBeenCalledWith(ATTEMPT);
  });

  it("drains no email for a renewal, a restart or a refused command", async () => {
    const drain = vi.fn(async () => "settled" as const);
    await alertAfterBillingApply({ ...initial, p_kind: "renewal_paid" }, "recorded", drain, record, notHeld);
    await alertAfterBillingApply({ ...initial, p_restart: "restart-1" }, "restarted", drain, record, notHeld);
    await alertAfterBillingApply(initial, "refused", drain, record, notHeld);
    expect(drain).not.toHaveBeenCalled();
  });

  it("Stripe replays and concurrent deliveries leave exactly ONE email for the studio", async () => {
    const store = memoryStore();
    const one = oneEmailPerStudio();
    const drain = (attempt: string | null) => drainPaidSignupAlert(attempt, { store, send: one.send, origin: ORIGIN });
    await Promise.all([alertAfterBillingApply(initial, "provisioned", drain, record, notHeld), alertAfterBillingApply(initial, "duplicate", drain, record, notHeld)]);
    await alertAfterBillingApply(initial, "already_provisioned", drain, record, notHeld);
    await drain(null);
    expect(one.sent).toHaveLength(1);
  });

  it("a HELD purchase (0424) records one operator alert naming the attempt, subscription and invoice, and drains no email", async () => {
    const drain = vi.fn(async () => "settled" as const);
    const stored = vi.fn<(alert: unknown) => Promise<boolean>>(async () => true);
    const held = { ...initial, p_event: "evt_held", p_subscription: "sub_held", p_invoice: "in_held" };
    await alertAfterBillingApply(held, "held", drain, stored, notHeld);
    expect(drain).not.toHaveBeenCalled();
    expect(stored.mock.calls).toEqual([[{
      event: "paid_signup_held_for_operator",
      stripeEventId: "evt_held",
      message: heldPurchaseMessage(null),
      details: { attempt_id: ATTEMPT, subscription_id: "sub_held", invoice_id: "in_held", reason: "not_read" },
    }]]);
  });

  it("each hold reason names an action that the held-signup command accepts for it", () => {
    const say = (reason: string, intent = "first") => heldPurchaseMessage({ reason, intent, studio: null });
    const reasons = ["ambiguous_studio", "studio_currency", "seat_limit", "owner_works_elsewhere", "studio_unavailable", "studio_has_agreement"];
    for (const reason of reasons) for (const intent of ["first", "existing"]) {
      const words = say(reason, intent);
      expect(words, reason).toContain("within three days");
      expect(words, reason).toContain("cancel the subscription and refund every payment in Stripe, then release the purchase");
      expect(words, reason).not.toMatch(/undefined|could not read|has no studio/);
      expect(words.length).toBeLessThan(2000);
    }
    expect(new Set(reasons.map((reason) => say(reason))).size).toBe(reasons.length);
    // Linking is refused for these; a new studio is always refused for a purchase that names its own studio.
    for (const reason of ["studio_currency", "studio_unavailable", "studio_has_agreement"]) expect(say(reason)).toMatch(/cannot be linked/);
    for (const reason of reasons.filter((r) => !["ambiguous_studio", "owner_works_elsewhere", "studio_has_agreement"].includes(r))) expect(say(reason, "existing"), reason).not.toMatch(/new studio/);
  });

  it("a HELD alert that cannot be stored fails the delivery, so Stripe redelivers it", async () => {
    const drain = vi.fn(async () => "settled" as const);
    await expect(alertAfterBillingApply(initial, "held", drain, async () => false, notHeld)).rejects.toThrow("billing_alert_unavailable");
    await expect(alertAfterBillingApply(initial, "held", drain, async () => { throw new Error("boom"); }, notHeld)).rejects.toThrow("boom");
  });

  it("a duplicate of a purchase still held records the alert again; when the hold cannot be read the delivery fails", async () => {
    const drain = vi.fn(async () => "settled" as const);
    const stored = vi.fn(async () => true);
    await alertAfterBillingApply(initial, "duplicate", drain, stored, async () => "held");
    expect(stored).toHaveBeenCalledTimes(1);
    expect(drain).not.toHaveBeenCalled();
    await expect(alertAfterBillingApply(initial, "duplicate", drain, stored, async () => { throw new Error("billing_store_unavailable"); }))
      .rejects.toThrow("billing_store_unavailable");
  });

  it("an email failure never changes the webhook's answer", async () => {
    await expect(alertAfterBillingApply(initial, "provisioned", async () => { throw new Error("boom"); }, record, notHeld)).resolves.toBeUndefined();
  });
});
