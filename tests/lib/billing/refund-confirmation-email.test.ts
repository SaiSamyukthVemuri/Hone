// HON-311 email 2: the client is told once when a refund settles, full or partial, card or cash. It ships off.
// Synthetic data only. The database and the 0514 claim store are in-memory fakes; nothing reaches a provider.
import { beforeEach, describe, expect, it, vi } from "vitest";

const alerts = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: Record<string, unknown>) => { alerts.push(a); } }));

import {
  REFUND_CONFIRMATION_TEMPLATE_KEY,
  notifyClientOfExternalRefundSafely,
  notifyClientOfRefund,
  notifyClientsOfStripeRefundEventSafely,
  refundConfirmationDedupeKey,
  refundConfirmationEmailEnabled,
  stripeRefundIdsOfEvent,
  type RefundConfirmationDeps,
} from "@/lib/billing/refund-confirmation-email";

const STUDIO = "22222222-2222-4222-8222-222222222222";
const OTHER_STUDIO = "99999999-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const APPT = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "44444444-4444-4444-8444-444444444444";
const CASH = "55555555-5555-4555-8555-555555555555";
const REFUND = "66666666-6666-4666-8666-666666666666";
const NOW = new Date("2026-12-17T12:00:00.000Z");
const ON = { HONE_CLIENT_REFUND_EMAIL_ENABLED: "true" } as unknown as NodeJS.ProcessEnv;

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let claims: Map<string, string>;
let claimError: unknown;
let readErrors: Record<string, unknown>;
let recordResult: { data: unknown; error: unknown } | null;
let rpcLog: string[];
let sent: Array<{ to: string; subject: string; text: string; html: string; idempotencyKey: string }>;
let sendOk: boolean;
let sendRetryable: boolean;

// Like the real database: service_role holds nothing on payment_refunds or visit_external_payments (0393), so the email reads
// them only through 0557's two service-role functions, which this fake mirrors (studio-scoped, no free text).
const SERVICE_ROLE_DENIED = new Set(["payment_refunds", "visit_external_payments"]);
function readForEmail(args: Record<string, unknown>): Row[] {
  const r = (tables.payment_refunds ?? []).find((x) => x.id === args.p_refund_id && x.studio_id === args.p_studio_id);
  if (!r) return [];
  const e = (tables.visit_external_payments ?? []).find((x) => x.id === r.external_payment_id && x.studio_id === r.studio_id);
  const a = (tables.payment_charge_attempts ?? []).find((x) => x.id === r.attempt_id && x.studio_id === r.studio_id);
  if (!e && !a) return [];
  return [{ id: r.id, studio_id: r.studio_id, appointment_id: r.appointment_id, attempt_id: r.attempt_id, external_payment_id: r.external_payment_id,
    amount_cents: r.amount_cents, currency: r.currency, status: r.status, settled_at: r.settled_at ?? null,
    external_method: e?.method ?? null, external_appointment_id: e?.appointment_id ?? null,
    external_amount_cents: e?.amount_cents ?? null, external_currency: e?.currency ?? null }];
}

function fakeAdmin() {
  return {
    from(table: string) {
      if (SERVICE_ROLE_DENIED.has(table)) {
        const denied = { data: null, error: { code: "42501", message: `permission denied for table ${table}` } };
        const q = { select: () => q, eq: () => q, in: () => Promise.resolve(denied), maybeSingle: () => Promise.resolve(denied) };
        return q;
      }
      const filters: Array<[string, unknown]> = [];
      let inFilter: [string, unknown[]] | null = null;
      const rows = () => (tables[table] ?? []).filter((r) =>
        filters.every(([c, v]) => r[c] === v) && (!inFilter || inFilter[1].includes(r[inFilter[0]])));
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        in: (c: string, v: unknown[]) => { inFilter = [c, v]; return Promise.resolve({ data: rows(), error: null }); },
        maybeSingle: () => Promise.resolve(readErrors[table] ? { data: null, error: readErrors[table] } : { data: rows()[0] ?? null, error: null }),
      };
      return q;
    },
    rpc(name: string, args: Record<string, unknown>) {
      if (readErrors[name]) return Promise.resolve({ data: null, error: readErrors[name] });
      if (name === "read_payment_refund_for_email") return Promise.resolve({ data: readForEmail(args), error: null });
      if (name === "read_payment_refund_ids_for_email") {
        const ids = args.p_stripe_refund_ids as string[];
        const data = (tables.payment_refunds ?? []).filter((x) => x.studio_id === args.p_studio_id && ids.includes(x.stripe_refund_id as string))
          .map((x) => ({ id: x.id }));
        return Promise.resolve({ data, error: null });
      }
      rpcLog.push(name);
      const key = `${args.p_studio_id}/${args.p_template_key}/${args.p_dedupe_key}`;
      if (name === "claim_client_email_send") {
        if (claimError) return Promise.resolve({ data: null, error: claimError });
        const state = claims.get(key);
        if (state) return Promise.resolve({ data: state === "sent" ? "duplicate" : state === "claimed" ? "in_flight" : "claimed", error: null });
        claims.set(key, "claimed");
        return Promise.resolve({ data: "claimed", error: null });
      }
      if (name === "record_client_email_result") {
        if (recordResult) return Promise.resolve(recordResult);
        claims.set(key, args.p_sent ? "sent" : "failed");
        return Promise.resolve({ data: true, error: null });
      }
      throw new Error(`unexpected rpc ${name}`);
    },
  };
}

function deps(env: NodeJS.ProcessEnv | undefined = ON): RefundConfirmationDeps {
  return {
    admin: fakeAdmin() as never,
    env,
    now: () => NOW,
    send: async (m) => { sent.push(m); return { ok: sendOk, retryable: sendRetryable }; },
  };
}

function refundRow(over: Row = {}): Row {
  return {
    id: REFUND, studio_id: STUDIO, appointment_id: APPT, attempt_id: ATTEMPT, external_payment_id: null,
    amount_cents: 3000, currency: "cad", status: "succeeded", requested_at: "2026-12-17T11:00:00.000Z",
    settled_at: "2026-12-17T11:00:00.000Z", stripe_refund_id: "re_synthetic1", ...over,
  };
}

beforeEach(() => {
  tables = {
    payment_refunds: [refundRow()],
    payment_charge_attempts: [{ id: ATTEMPT, studio_id: STUDIO, client_id: CLIENT, appointment_id: APPT, amount_cents: 9000, currency: "cad", status: "succeeded" }],
    visit_external_payments: [{ id: CASH, studio_id: STUDIO, appointment_id: APPT, method: "paid_cash", amount_cents: 5000, currency: "cad", state: "confirmed" }],
    appointments: [{ id: APPT, studio_id: STUDIO, client_id: CLIENT, starts_at: "2026-12-10T19:30:00.000Z" }],
    studios: [{ id: STUDIO, name: "Synthetic Studio", timezone: "America/Toronto", owner_email: "owner@example.invalid", postcare_contact_email: null }],
    clients: [{ id: CLIENT, studio_id: STUDIO, name: "Sam Synthetic", preferred_name: null, email: "client@example.invalid", archived_at: null }],
  };
  claims = new Map();
  claimError = null;
  readErrors = {};
  alerts.length = 0;
  recordResult = null;
  rpcLog = [];
  sent = [];
  sendOk = true;
  sendRetryable = false;
});

const notify = (env?: NodeJS.ProcessEnv) => notifyClientOfRefund({ studioId: STUDIO, refundId: REFUND }, deps(env));

describe("refund confirmation: ships disabled", () => {
  it("is off unless the activation variable is exactly \"true\", and then touches nothing", async () => {
    for (const env of [{}, { HONE_CLIENT_REFUND_EMAIL_ENABLED: "1" }, { HONE_CLIENT_REFUND_EMAIL_ENABLED: "TRUE" }] as unknown as NodeJS.ProcessEnv[]) {
      expect(refundConfirmationEmailEnabled(env)).toBe(false);
      expect(await notify(env)).toBe("disabled");
    }
    delete process.env.HONE_CLIENT_REFUND_EMAIL_ENABLED;
    expect(refundConfirmationEmailEnabled()).toBe(false);
    expect(await notifyClientsOfStripeRefundEventSafely({ type: "refund.updated", data: { object: { object: "refund", id: "re_synthetic1" } } }, STUDIO)).toEqual([]);
    expect(rpcLog).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("refund confirmation: amounts, currency and full vs partial", () => {
  it("a partial card refund names the refunded amount, the original payment and the currency", async () => {
    expect(await notify()).toBe("sent");
    expect(sent).toHaveLength(1);
    const { to, subject, text } = sent[0];
    expect(to).toBe("client@example.invalid");
    expect(subject).toContain("Part of your payment was refunded");
    expect(text).toContain("Synthetic Studio refunded $30.00 CAD of your $90.00 CAD payment.");
    expect(text).toContain("Type: Partial refund");
    expect(text).toContain("back to the card you paid with");
  });

  it("a full card refund says so, with the full amount", async () => {
    tables.payment_refunds = [refundRow({ amount_cents: 9000 })];
    await notify();
    expect(sent[0].subject).toContain("Your payment was refunded");
    expect(sent[0].text).toContain("refunded your payment of $90.00 CAD in full.");
    expect(sent[0].text).toContain("Type: Full refund");
  });

  it("uses the refund's own currency (USD) and never mixes currencies", async () => {
    tables.payment_refunds = [refundRow({ currency: "usd" })];
    tables.payment_charge_attempts[0].currency = "usd";
    await notify();
    expect(sent[0].text).toContain("$30.00 USD of your $90.00 USD payment");
    sent = [];
    tables.payment_charge_attempts[0].currency = "cad";
    claims.clear();
    expect(await notify()).toBe("unknown_currency");
    expect(sent).toEqual([]);
  });

  it("a cash refund recorded by the studio (external payment) is confirmed, full or partial, with how it was returned", async () => {
    tables.payment_refunds = [refundRow({ attempt_id: null, external_payment_id: CASH, amount_cents: 5000, stripe_refund_id: null, settled_at: "2026-12-17T11:30:00.000Z" })];
    await notify();
    expect(sent[0].text).toContain("refunded your payment of $50.00 CAD in full.");
    expect(sent[0].text).toContain("returned it to you in cash");
    sent = [];
    claims.clear();
    tables.payment_refunds = [refundRow({ attempt_id: null, external_payment_id: CASH, amount_cents: 1250, stripe_refund_id: null, settled_at: "2026-12-17T11:30:00.000Z" })];
    tables.visit_external_payments[0].method = "paid_e_transfer";
    await notify();
    expect(sent[0].text).toContain("$12.50 CAD of your $50.00 CAD payment");
    expect(sent[0].text).toContain("by e-transfer");
  });

  it("the copy carries no free-text refund reason and no internal note", async () => {
    tables.payment_refunds = [refundRow({ reason: "PRIVATE internal reason" })];
    await notify();
    expect(sent[0].text + sent[0].html).not.toContain("PRIVATE");
  });
});

describe("refund confirmation: only a settled refund, only once", () => {
  it("a pending or failed refund sends nothing and claims nothing", async () => {
    for (const status of ["pending_stripe", "failed"]) {
      tables.payment_refunds = [refundRow({ status })];
      expect(await notify()).toBe("not_settled");
    }
    expect(rpcLog).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("the action path, the webhook and a redelivered webhook for the same refund send one email", async () => {
    const event = { type: "charge.refunded", data: { object: { refunds: { data: [{ id: "re_synthetic1" }] } } } };
    expect(await notify()).toBe("sent");
    expect(await notifyClientsOfStripeRefundEventSafely(event, STUDIO, deps())).toEqual(["duplicate"]);
    expect(await notifyClientsOfStripeRefundEventSafely({ type: "refund.updated", data: { object: { object: "refund", id: "re_synthetic1" } } }, STUDIO, deps())).toEqual(["duplicate"]);
    expect(sent).toHaveLength(1);
    expect([...claims.keys()]).toEqual([`${STUDIO}/${REFUND_CONFIRMATION_TEMPLATE_KEY}/${refundConfirmationDedupeKey(REFUND)}`]);
  });

  it("a webhook that arrives while the action is still sending asks Stripe to come back, so a failed send is not lost", async () => {
    const event = { type: "charge.refunded", data: { object: { refunds: { data: [{ id: "re_synthetic1" }] } } } };
    claims.set(`${STUDIO}/${REFUND_CONFIRMATION_TEMPLATE_KEY}/${refundConfirmationDedupeKey(REFUND)}`, "claimed");
    expect(await notifyClientsOfStripeRefundEventSafely(event, STUDIO, deps())).toEqual(["send_retry"]);
    expect(sent).toHaveLength(0);
    claims.set(`${STUDIO}/${REFUND_CONFIRMATION_TEMPLATE_KEY}/${refundConfirmationDedupeKey(REFUND)}`, "failed");
    expect(await notifyClientsOfStripeRefundEventSafely(event, STUDIO, deps())).toEqual(["sent"]);
    expect(sent).toHaveLength(1);
  });

  it("a webhook first, then the action, still sends once", async () => {
    await notifyClientsOfStripeRefundEventSafely({ type: "refund.updated", data: { object: { object: "refund", id: "re_synthetic1" } } }, STUDIO, deps());
    expect(await notify()).toBe("duplicate");
    expect(sent).toHaveLength(1);
  });

  it("a failed refund retried as a NEW row is confirmed only once that row settles; the failed row never sends", async () => {
    const RETRY = "77777777-7777-4777-8777-777777777777";
    tables.payment_refunds = [refundRow({ status: "failed" }), refundRow({ id: RETRY, status: "pending_stripe", stripe_refund_id: "re_synthetic2" })];
    expect(await notify()).toBe("not_settled");
    expect(await notifyClientOfRefund({ studioId: STUDIO, refundId: RETRY }, deps())).toBe("not_settled");
    tables.payment_refunds[1].status = "succeeded";
    expect(await notifyClientOfRefund({ studioId: STUDIO, refundId: RETRY }, deps())).toBe("sent");
    expect(sent).toHaveLength(1);
  });

  it("a send the provider refuses is recorded as failed, so a later settle observation may retry it (bounded by 0514's 3 attempts)", async () => {
    sendOk = false;
    expect(await notify()).toBe("send_failed");
    expect(rpcLog).toEqual(["claim_client_email_send", "record_client_email_result"]);
    sendOk = true;
    expect(await notify()).toBe("sent");
    expect(sent).toHaveLength(2);
  });

  it("without the 0514 claim store (not applied) nothing is sent", async () => {
    claimError = { code: "PGRST202", message: "function not found" };
    expect(await notify()).toBe("claim_failed");
    expect(sent).toEqual([]);
  });

  it("an old refund (for example one backfilled before the ledger existed) never triggers an email", async () => {
    tables.payment_refunds = [refundRow({ requested_at: "2026-10-01T00:00:00.000Z", settled_at: "2026-10-01T00:00:00.000Z" })];
    expect(await notify()).toBe("too_old");
    expect(rpcLog).toEqual([]);
  });

  it("a card refund requested weeks ago that settled an hour ago is confirmed: the age runs from settlement", async () => {
    tables.payment_refunds = [refundRow({ requested_at: "2026-11-20T00:00:00.000Z", settled_at: "2026-12-17T11:00:00.000Z" })];
    expect(await notify()).toBe("sent");
  });

  describe("a cash or e-transfer refund, which no Stripe event retries", () => {
    const external = (pauses: number[], sendOutcomes: Array<{ ok: boolean; retryable?: boolean }>) =>
      notifyClientOfExternalRefundSafely({ studioId: STUDIO, refundId: REFUND }, {
        ...deps(),
        send: async (m) => { sent.push(m); return sendOutcomes.shift() ?? { ok: true }; },
      }, async (ms) => { pauses.push(ms); });

    it("tries again after a temporary failure, under the same provider key", async () => {
      const pauses: number[] = [];
      expect(await external(pauses, [{ ok: false, retryable: true }, { ok: true }])).toBe(true);
      expect(new Set(sent.map((m) => m.idempotencyKey)).size).toBe(1);
      expect(sent).toHaveLength(2);
      expect(pauses).toHaveLength(1);
    });

    it("stops after three tries and says the email is not confirmed", async () => {
      const pauses: number[] = [];
      expect(await external(pauses, Array(5).fill({ ok: false, retryable: true }))).toBe(false);
      expect(sent).toHaveLength(3);
      expect(pauses).toHaveLength(2);
    });

    it("does not repeat a refusal, and says it is not confirmed", async () => {
      expect(await external([], [{ ok: false }])).toBe(false);
      expect(sent).toHaveLength(1);
    });

    it("has nothing to report when the email is off", async () => {
      expect(await notifyClientOfExternalRefundSafely({ studioId: STUDIO, refundId: REFUND }, deps({} as NodeJS.ProcessEnv))).toBe(true);
      expect(sent).toHaveLength(0);
    });
  });

  it.each([
    ["the database errors", { data: null, error: { code: "57014" } }],
    ["the claim is no longer this worker's", { data: false, error: null }],
  ])("a send whose result is not recorded asks Stripe to come back instead of reporting sent: %s", async (_name, result) => {
    recordResult = result;
    expect(await notify()).toBe("send_retry");
    expect(sent).toHaveLength(1);
  });

  it("a temporary failure is reported as retryable, and its retry carries the same provider key", async () => {
    sendOk = false;
    sendRetryable = true;
    expect(await notify()).toBe("send_retry");
    sendOk = true;
    expect(await notify()).toBe("sent");
    expect(sent.map((m) => m.idempotencyKey)).toEqual(Array(2).fill(`hone-client-email-v1/${STUDIO}/refund_confirmation/refund:${REFUND}`));
  });

  it("a refund with no settlement time (settled before 0557 was applied) never sends, by design", async () => {
    tables.payment_refunds = [refundRow({ settled_at: null })];
    expect(await notify()).toBe("too_old");
    expect(rpcLog).toEqual([]);
  });
});

describe("refund confirmation: recipients", () => {
  it("archived clients and clients without a usable address get nothing", async () => {
    tables.clients[0].archived_at = "2026-11-01T00:00:00Z";
    expect(await notify()).toBe("client_archived");
    tables.clients[0].archived_at = null;
    for (const email of [null, "", "nope"]) {
      tables.clients[0].email = email;
      expect(await notify()).toBe("no_recipient");
    }
    expect(sent).toEqual([]);
    expect(rpcLog).toEqual([]);
  });

  it("reads are scoped to the studio: another studio's refund id finds nothing", async () => {
    expect(await notifyClientOfRefund({ studioId: OTHER_STUDIO, refundId: REFUND }, deps())).toBe("read_failed");
    expect(await notifyClientsOfStripeRefundEventSafely({ type: "refund.updated", data: { object: { object: "refund", id: "re_synthetic1" } } }, OTHER_STUDIO, deps())).toEqual([]);
    expect(await notifyClientsOfStripeRefundEventSafely({ type: "refund.updated", data: { object: { object: "refund", id: "re_synthetic1" } } }, null, deps())).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("refund confirmation: Stripe event parsing", () => {
  it("takes refund ids from refund.* and charge.refunded only, deduplicated and shape-checked", () => {
    expect(stripeRefundIdsOfEvent({ type: "refund.updated", data: { object: { object: "refund", id: "re_A1" } } })).toEqual(["re_A1"]);
    expect(stripeRefundIdsOfEvent({ type: "charge.refunded", data: { object: { refunds: { data: [{ id: "re_A1" }, { id: "re_A1" }, { id: "re_B2" }, { id: "bad id" }] } } } })).toEqual(["re_A1", "re_B2"]);
    expect(stripeRefundIdsOfEvent({ type: "charge.refunded", data: { object: { refunds: null } } })).toEqual([]);
    expect(stripeRefundIdsOfEvent({ type: "payment_intent.succeeded", data: { object: { object: "refund", id: "re_A1" } } })).toEqual([]);
  });
});

describe("refund confirmation: a brief database error or a refusal", () => {
  const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };
  const EVENT = { type: "refund.updated", data: { object: { object: "refund", id: "re_synthetic1" } } };
  const webhook = () => notifyClientsOfStripeRefundEventSafely(EVENT, STUDIO, deps());
  const external = (pauses: number[] = []) =>
    notifyClientOfExternalRefundSafely({ studioId: STUDIO, refundId: REFUND }, deps(), async (ms) => { pauses.push(ms); });

  it.each(["read_payment_refund_ids_for_email", "read_payment_refund_for_email", "payment_charge_attempts", "appointments", "studios", "clients"])("a timeout reading %s asks Stripe to come back, and the redelivery sends", async (source) => {
    readErrors = { [source]: TIMEOUT };
    expect(await webhook()).toEqual(["send_retry"]);
    expect(sent).toEqual([]);
    expect(alerts).toEqual([]);
    readErrors = {};
    expect(await webhook()).toEqual(["sent"]);
  });

  it("a claim that times out asks Stripe to come back", async () => {
    claimError = TIMEOUT;
    expect(await webhook()).toEqual(["send_retry"]);
    expect(alerts).toEqual([]);
  });

  it("a refusal is final and raises one alert that names the refund and no client", async () => {
    sendOk = false;
    expect(await webhook()).toEqual(["send_failed"]);
    expect(alerts).toEqual([expect.objectContaining({
      severity: "warning", event: "client_payment_email_not_sent", studioId: STUDIO,
      safeDetails: { email_template: REFUND_CONFIRMATION_TEMPLATE_KEY, payment_reference: REFUND, outcome: "send_failed" },
    })]);
    expect(JSON.stringify(alerts)).not.toMatch(/client@example|Sam Synthetic/);
  });

  it("a missing function or a payment that cannot be read is final and raises an alert", async () => {
    readErrors = { read_payment_refund_ids_for_email: { code: "PGRST202", message: "function not found" } };
    expect(await webhook()).toEqual(["read_failed"]);
    readErrors = { payment_charge_attempts: { code: "42501", message: "permission denied" } };
    expect(await webhook()).toEqual(["payment_unreadable"]);
    expect(alerts).toHaveLength(2);
  });

  it("a refund email 0514 no longer retries is reported as not sent", async () => {
    claims.set(`${STUDIO}/${REFUND_CONFIRMATION_TEMPLATE_KEY}/${refundConfirmationDedupeKey(REFUND)}`, "sent");
    tables.client_email_sends = [{ studio_id: STUDIO, template_key: REFUND_CONFIRMATION_TEMPLATE_KEY, dedupe_key: refundConfirmationDedupeKey(REFUND), status: "failed" }];
    expect(await webhook()).toEqual(["send_failed"]);
    expect(alerts).toHaveLength(1);
    tables.client_email_sends[0].status = "sent";
    expect(await webhook()).toEqual(["duplicate"]);
    expect(alerts).toHaveLength(1);
  });

  describe("cash or e-transfer", () => {
    beforeEach(() => {
      tables.payment_refunds = [refundRow({ attempt_id: null, external_payment_id: CASH, amount_cents: 1250, stripe_refund_id: null })];
    });

    it("is not confirmed when the client cannot be read, after trying again", async () => {
      readErrors = { clients: TIMEOUT };
      const pauses: number[] = [];
      expect(await external(pauses)).toBe(false);
      expect(pauses).toHaveLength(2);
      expect(alerts).toHaveLength(1);
    });

    it("is not confirmed when the payment is unreadable", async () => {
      tables.payment_refunds = [refundRow({ appointment_id: null, attempt_id: null, external_payment_id: CASH, amount_cents: 1250 })];
      tables.visit_external_payments[0].appointment_id = null;
      expect(await external()).toBe(false);
      expect(sent).toEqual([]);
      expect(alerts).toEqual([expect.objectContaining({ safeDetails: expect.objectContaining({ outcome: "payment_unreadable" }) })]);
    });

    it("raises no alert when it is sent, or when the client has no address", async () => {
      expect(await external()).toBe(true);
      claims.clear();
      tables.clients[0].email = null;
      expect(await external()).toBe(true);
      expect(alerts).toEqual([]);
    });
  });

  it("nothing alerts while the email is off", async () => {
    readErrors = { read_payment_refund_ids_for_email: { code: "PGRST202", message: "function not found" } };
    expect(await notifyClientsOfStripeRefundEventSafely(EVENT, STUDIO, deps({} as NodeJS.ProcessEnv))).toEqual([]);
    expect(alerts).toEqual([]);
  });
});
