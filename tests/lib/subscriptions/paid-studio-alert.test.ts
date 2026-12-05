import { describe, expect, it, vi } from "vitest";
import {
  alertAfterBillingApply,
  deliverPaidStudioAlert,
  paidStudioAlertKey,
  renderPaidStudioAlert,
  type PaidStudioAlertClaim,
  type PaidStudioAlertStore,
} from "@/lib/subscriptions/paid-studio-alert";
import type { PaidInvoiceCommand } from "@/lib/subscriptions/paid-signup";

// HON-84 + HON-70: ONE operator email when a verified paid signup's payment is confirmed and its studio is created.
// Fake transport and an in-memory store only: nothing is sent. Only .test addresses and origins appear here.

const STUDIO = "5a0e4e1c-7b55-4d2b-9c43-1f1e2d3c4b5a";
const ATTEMPT = "0c7b1a8e-2f4d-4e6a-9b1c-3d5e7f9a1b2c";
const ORIGIN = "https://console.hone.test";
const env = { OPS_ALERT_EMAILS: "oncall@hone.test" };
const fast = { maxAttempts: 3, backoffMs: [0, 0], budgetMs: 2_000, minAttemptMs: 1 };

/** The durable record, as the database keeps it: one row per studio, claimable while unsent and unleased. */
function memoryStore(rows: Array<{ attempt: string; studio: string; plan: string; created: string }>) {
  const state = rows.map((r) => ({ ...r, lease: null as string | null, sent: false }));
  let n = 0;
  const store: PaidStudioAlertStore & { sent: () => number } = {
    async claim(attempt) {
      const r = state.find((x) => !x.sent && x.lease === null && (attempt === null || x.attempt === attempt));
      if (!r) return null;
      r.lease = "lease-" + ++n;
      return { studio: r.studio, plan: r.plan, created: r.created, lease: r.lease } satisfies PaidStudioAlertClaim;
    },
    async finish(studio, lease, sent) {
      const r = state.find((x) => x.studio === studio && x.lease === lease);
      if (!r) return;
      r.lease = null;
      if (sent) r.sent = true;
    },
    sent: () => state.filter((x) => x.sent).length,
  };
  return store;
}
function transport(result: () => unknown = () => ({ data: { id: "msg_1" }, error: null })) {
  const calls: Array<{ payload: { from: string; to: string[]; subject: string; text: string }; key?: string }> = [];
  return {
    calls,
    emails: {
      send: vi.fn(async (payload: { from: string; to: string[]; subject: string; text: string }, options?: { idempotencyKey: string }) => {
        calls.push({ payload, key: options?.idempotencyKey });
        return result() as never;
      }),
    },
  };
}
const row = { attempt: ATTEMPT, studio: STUDIO, plan: "studio", created: "2026-12-05T14:00:00.000Z" };
const deps = (store: PaidStudioAlertStore, t: ReturnType<typeof transport> | null, e: Record<string, string | undefined> = env) =>
  ({ store, transport: t, env: e, origin: ORIGIN, from: "Hone <hello@hone.test>", retry: fast });

describe("the paid-studio operator alert", () => {
  it("links to the Admin studio list on the configured origin (no record id, G-24), with the plan and amount and nothing else", () => {
    const m = renderPaidStudioAlert({ studio: STUDIO, plan: "studio", created: row.created }, ORIGIN);
    expect(m.text).toContain(`${ORIGIN}/admin/studios`);
    expect(m.text + m.subject + m.html).not.toContain(STUDIO);
    expect(m.text + m.subject + m.html).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    // It says "paid studio created", never "new owner signed up" (the owner-activation alert is a different email).
    expect(m.subject).toMatch(/^Paid Hone studio created/);
    expect(m.text).toMatch(/^Paid studio created/);
    expect(m.text + m.subject).not.toMatch(/signed up|sign-up|new owner|activated/i);
    expect(m.text).toContain("Studio");
    expect(m.text).toContain("$99.00");
    expect(m.subject).toBe("Paid Hone studio created (Studio, 2026-12-05 14:00 UTC)");
    // No owner, studio name, email, Stripe or invoice data: the record has none of it, and the subject names no studio.
    expect(m.text).not.toMatch(/@|cus_|sub_|in_|pi_|cs_|card|4242/);
    expect(renderPaidStudioAlert({ studio: STUDIO, plan: "solo", created: row.created }, ORIGIN).text).toContain("$49.00");
  });

  it("is deterministic per studio, so every retry sends the same bytes under the same key", () => {
    const a = renderPaidStudioAlert({ studio: STUDIO, plan: "studio", created: row.created }, ORIGIN);
    expect(renderPaidStudioAlert({ studio: STUDIO, plan: "studio", created: row.created }, ORIGIN)).toEqual(a);
    expect(paidStudioAlertKey(STUDIO)).toBe(`hone-paid-studio-created-${STUDIO}`);
  });

  it("sends ONE email to the ops list under the studio's key, then nothing on a second drain", async () => {
    const store = memoryStore([row]);
    const t = transport();
    expect(await deliverPaidStudioAlert(ATTEMPT, deps(store, t))).toBe("sent");
    expect(await deliverPaidStudioAlert(ATTEMPT, deps(store, t))).toBe("none");
    expect(await deliverPaidStudioAlert(null, deps(store, t))).toBe("none");
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0].payload.to).toEqual(["oncall@hone.test"]);
    expect(t.calls[0].key).toBe(paidStudioAlertKey(STUDIO));
    expect(store.sent()).toBe(1);
  });

  it("retries a failed send later under the same key and the same bytes, and sends once when it is accepted", async () => {
    const store = memoryStore([row]);
    let fail = true;
    const t = transport(() => (fail ? { data: null, error: { name: "rate_limit_exceeded" } } : { data: { id: "msg_2" }, error: null }));
    expect(await deliverPaidStudioAlert(ATTEMPT, deps(store, t))).toBe("not_sent");
    expect(store.sent()).toBe(0);
    fail = false;
    expect(await deliverPaidStudioAlert(null, deps(store, t))).toBe("sent");
    expect(new Set(t.calls.map((c) => c.key))).toEqual(new Set([paidStudioAlertKey(STUDIO)]));
    expect(new Set(t.calls.map((c) => JSON.stringify(c.payload))).size).toBe(1);
    expect(store.sent()).toBe(1);
  });

  it("sends nothing, and keeps the alert, when the ops list is not configured or mail is unavailable", async () => {
    const store = memoryStore([row]);
    const t = transport();
    expect(await deliverPaidStudioAlert(ATTEMPT, deps(store, t, {}))).toBe("not_sent");
    expect(await deliverPaidStudioAlert(ATTEMPT, deps(store, null))).toBe("not_sent");
    expect(t.calls).toHaveLength(0);
    expect(store.sent()).toBe(0);
  });

  it("never throws: a store failure is reported, not raised", async () => {
    const store: PaidStudioAlertStore = { claim: async () => { throw new Error("db down"); }, finish: async () => undefined };
    await expect(deliverPaidStudioAlert(ATTEMPT, deps(store, transport()))).resolves.toBe("not_sent");
  });
});

describe("after a billing invoice is applied (webhook)", () => {
  const initial = { p_kind: "initial_paid", p_attempt: ATTEMPT } as PaidInvoiceCommand;
  it.each(["provisioned", "already_provisioned", "duplicate"])("drains this attempt's alert after %s", async (result) => {
    const deliver = vi.fn(async () => "sent" as const);
    await alertAfterBillingApply(initial, result, deliver);
    expect(deliver).toHaveBeenCalledWith(ATTEMPT);
  });

  it("does nothing for a renewal, a restart or a refused command", async () => {
    const deliver = vi.fn(async () => "sent" as const);
    await alertAfterBillingApply({ ...initial, p_kind: "renewal_paid" }, "recorded", deliver);
    await alertAfterBillingApply({ ...initial, p_restart: "restart-1" }, "restarted", deliver);
    await alertAfterBillingApply(initial, "refused", deliver);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("a redelivered provisioning event leaves exactly one alert sent", async () => {
    const store = memoryStore([row]);
    const t = transport();
    const deliver = (attempt: string | null) => deliverPaidStudioAlert(attempt, deps(store, t));
    await alertAfterBillingApply(initial, "provisioned", deliver);
    await alertAfterBillingApply(initial, "duplicate", deliver);
    await Promise.all([alertAfterBillingApply(initial, "duplicate", deliver), alertAfterBillingApply(initial, "already_provisioned", deliver)]);
    expect(t.calls).toHaveLength(1);
    expect(store.sent()).toBe(1);
  });

  it("an alert failure never changes the webhook's answer", async () => {
    await expect(alertAfterBillingApply(initial, "provisioned", async () => { throw new Error("boom"); })).resolves.toBeUndefined();
  });
});
