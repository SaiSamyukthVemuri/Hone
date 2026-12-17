// GOLDEN DB-WRITE PROOF: billing (a card charge attempt for a visit, from prepare to Stripe's outcome and a refund).
// scripts/golden-paths.mjs `dbWrites`. The spec is tests/golden/models/billing.model.ts.
//
// Drives the real path on the shared synthetic payment fixture (tests/db/helpers/payment-seed.ts, TEST mode, fake
// Stripe identifiers only; no network): claim_session_payment_charge_attempt, the app's PaymentIntent write-back to
// the pending row (lib/billing/session-payment-charge.ts, same predicate), reconcile_bound_payment_event for every
// Stripe outcome, and the refund claim (lib/billing/payment-refund.ts, same predicate). After every step the
// studio's payment_charge_attempts are projected into the model's World; every invariant and status edge is checked,
// and a refused write (double claim, a second active attempt, replays, stale refund evidence) must change nothing.
//
// PROJECTION:
//   stripe ........... Stripe's own truth has no column: it is this test's fake-Stripe ledger, written when the test
//                      decides the PaymentIntent's outcome, before Hone hears of it.
//   pi ............... stripe_payment_intent_id is not null.
//   captures ......... 1 when charged_at is stamped, else 0. Replays are separately required to change no byte.
//   refund ........... refund_status (null -> "none").
//   providerRefund ... stripe_refund_status when it is a final 'succeeded' / 'failed'; an interim provider status
//                      ('pending', 'requires_action') is not a model value and projects to null.
//   firstTerminal, refundEverSucceeded: HISTORY carried forward from earlier snapshots.
//   noShowListed ..... false: no studio is on HONE_NO_SHOW_FEE_LIVE_STUDIO_IDS here.
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
import { check } from "../golden/machine";
import { CHARGE_REASONS, STATUSES, TERMINAL_STATUSES, billingModel as model, statusesOf, type Attempt, type World } from "../golden/models/billing.model";

const created: string[] = [];
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id);
  await closePool();
});

const ALLOWED_EDGES = check(model, { statusOf: statusesOf }).edges;

type Ctx = {
  s: PaymentScenario;
  ids: string[];
  stripe: Map<string, "succeeded" | "failed">;
  hist: Map<string, { firstTerminal: Attempt["status"] | null; refundEverSucceeded: boolean }>;
};

async function setup(): Promise<Ctx> {
  const s = await seedEligibleQuickCheckoutScenario({ attempt: "ready" });
  created.push(s.studioId);
  // Prepare-time provider facts (account and customer) come from the client's saved card, as the prepare step writes them.
  await adminQuery(
    `update public.payment_charge_attempts a set stripe_account_id = m.stripe_account_id, stripe_customer_id = m.stripe_customer_id
       from public.client_payment_methods m where a.studio_id = $1 and m.id = a.client_payment_method_id`,
    [s.studioId],
  );
  const ids = (await adminQuery(`select id from public.payment_charge_attempts where studio_id = $1 order by created_at`, [s.studioId])).rows.map((r) => r.id as string);
  expect(ids, "the fixture prepares exactly one ready attempt").toHaveLength(1);
  return { s, ids, stripe: new Map(), hist: new Map() };
}

type DbRow = { id: string; charge_reason: string; stripe_livemode: boolean; status: string; stripe_payment_intent_id: string | null; charged_at: Date | null; refund_status: string | null; stripe_refund_status: string | null };

async function project(c: Ctx): Promise<World> {
  const all = await adminQuery(`select id from public.payment_charge_attempts where studio_id = $1`, [c.s.studioId]);
  expect(all.rows.map((r) => r.id as string).sort(), "every attempt of the studio is tracked").toEqual([...c.ids].sort());
  const r = await adminQuery(
    `select id, charge_reason, stripe_livemode, status, stripe_payment_intent_id, charged_at, refund_status, stripe_refund_status
       from public.payment_charge_attempts where studio_id = $1`,
    [c.s.studioId],
  );
  const byId = new Map((r.rows as DbRow[]).map((x) => [x.id, x]));
  const attempts: Attempt[] = c.ids.map((id) => {
    const x = byId.get(id)!;
    expect(STATUSES as readonly string[]).toContain(x.status);
    expect(CHARGE_REASONS as readonly string[]).toContain(x.charge_reason);
    expect([null, "pending_stripe", "succeeded", "failed"], `refund_status of ${id}`).toContain(x.refund_status);
    const status = x.status as Attempt["status"];
    const refund = (x.refund_status ?? "none") as Attempt["refund"];
    const h = c.hist.get(id) ?? { firstTerminal: null, refundEverSucceeded: false };
    if (h.firstTerminal === null && TERMINAL_STATUSES.includes(status)) h.firstTerminal = status;
    if (refund === "succeeded") h.refundEverSucceeded = true;
    c.hist.set(id, h);
    return {
      reason: x.charge_reason as Attempt["reason"],
      live: x.stripe_livemode,
      status,
      pi: x.stripe_payment_intent_id !== null,
      stripe: c.stripe.get(id) ?? null,
      firstTerminal: h.firstTerminal,
      captures: x.charged_at !== null ? 1 : 0,
      refund,
      providerRefund: x.stripe_refund_status === "succeeded" || x.stripe_refund_status === "failed" ? x.stripe_refund_status : null,
      refundEverSucceeded: h.refundEverSucceeded,
    };
  });
  return { attempts, noShowListed: false };
}

/** Every invariant holds (ReconcileIdempotent re-runs the MODEL's reconcile; the real replays are checked below), and every status change is a model edge. */
function expectInModel(before: World, after: World, name: string) {
  for (const inv of model.invariants) expect(inv.holds(after), `${name}: invariant ${inv.name}\n${JSON.stringify(after)}`).toBe(true);
  const b = statusesOf(before);
  const a = statusesOf(after);
  b.forEach((s, i) => {
    if (s !== a[i]) expect(ALLOWED_EDGES.has(`${s}->${a[i]}`), `${name}: edge ${s}->${a[i]} is in the model`).toBe(true);
  });
}

async function step(c: Ctx, before: World, name: string, run: () => Promise<void>): Promise<World> {
  await run();
  const after = await project(c);
  expectInModel(before, after, name);
  return after;
}

async function snapshot(c: Ctx): Promise<string> {
  const r = await adminQuery(`select coalesce(jsonb_agg(to_jsonb(a) order by a.id), '[]') as rows from public.payment_charge_attempts a where studio_id = $1`, [c.s.studioId]);
  return JSON.stringify(r.rows[0].rows);
}

async function expectRefused(c: Ctx, name: string, run: () => Promise<string>, refused: RegExp) {
  const before = await snapshot(c);
  let outcome: string;
  try {
    outcome = await run();
  } catch (e) {
    outcome = `raised: ${(e as Error).message}`;
  }
  expect(outcome, `${name} is refused`).toMatch(refused);
  expect(await snapshot(c), `${name} wrote nothing`).toBe(before);
}

// ---------------------------------------------------------------------------------------------------------------------
// The real writers.
// ---------------------------------------------------------------------------------------------------------------------
const claim = async (c: Ctx, id: string) =>
  (await adminQuery(`select result from public.claim_session_payment_charge_attempt($1, $2, $3)`, [id, c.s.practitionerId, `idem_${id}`])).rows[0].result as string;

/** A new ready session_payment attempt for the same visit and mode (the prepare step's insert). */
async function prepareAnother(c: Ctx): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.payment_charge_attempts
       (id, studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency,
        status, stripe_livemode, client_payment_method_id, card_authorization_signature_id, stripe_account_id, stripe_customer_id)
     select $1, studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency,
            'ready', stripe_livemode, client_payment_method_id, card_authorization_signature_id, stripe_account_id, stripe_customer_id
       from public.payment_charge_attempts where id = $2`,
    [id, c.ids[0]],
  );
  c.ids.push(id);
  return id;
}

/** sendToStripe: the fake PaymentIntent id written back to the PENDING row only (the app's own predicate). */
async function sendToStripe(c: Ctx, id: string): Promise<{ pi: string; changed: number }> {
  const pi = `pi_golden_${randomUUID()}`;
  const r = await adminQuery(
    `update public.payment_charge_attempts set stripe_payment_intent_id = $2, stripe_status = 'processing'
      where id = $1 and studio_id = $3 and stripe_livemode = false and status = 'pending_stripe' and stripe_payment_intent_id is null`,
    [id, pi, c.s.studioId],
  );
  return { pi, changed: r.rowCount ?? 0 };
}

async function row(id: string) {
  return (await adminQuery(`select * from public.payment_charge_attempts where id = $1`, [id])).rows[0];
}

/** A signed Stripe event for this attempt, delivered through reconcile_bound_payment_event. */
async function deliver(id: string, type: string, payload: Record<string, unknown> = {}, eventId = `evt_golden_${randomUUID()}`): Promise<string> {
  const a = await row(id);
  const object = {
    customer_id: a.stripe_customer_id,
    payment_intent_id: a.stripe_payment_intent_id,
    charge_id: chargeOf.get(id) ?? (chargeOf.set(id, `ch_golden_${randomUUID()}`), chargeOf.get(id)),
    amount_cents: a.amount_cents,
    currency: a.currency,
    evidence_kind: "signed_event",
    event_created: 100,
    ...payload,
  };
  const r = await adminQuery(`select * from public.reconcile_bound_payment_event($1, $2, $3, $4, $5, $6, $7::jsonb)`, [
    id, eventId, type, a.studio_id, a.stripe_account_id, a.stripe_livemode, JSON.stringify(object),
  ]);
  return r.rows[0].result as string;
}
const chargeOf = new Map<string, string>();

/** The refund claim (payment-refund.ts): null|failed -> pending_stripe on a succeeded row with no provider refund yet. */
async function requestRefund(c: Ctx, id: string): Promise<number> {
  const r = await adminQuery(
    `update public.payment_charge_attempts
        set refund_status = 'pending_stripe', refund_idempotency_key = $3, refund_amount_cents = amount_cents,
            refund_initiated_by_practitioner_id = $4, refund_failure_code = null, refund_failure_message_safe = null, refunded_at = null
      where id = $1 and studio_id = $2 and status = 'succeeded' and stripe_livemode = false
        and (refund_status is null or refund_status = 'failed')
        and stripe_refund_id is null and stripe_refund_status is null and stripe_refund_event_created is null and stripe_refund_event_id is null`,
    [id, c.s.studioId, `refund_${id}`, c.s.practitionerId],
  );
  return r.rowCount ?? 0;
}

const refundPayload = async (id: string, status: string, refundId: string) => {
  const a = await row(id);
  return { refund_id: refundId, refund_amount_cents: a.amount_cents, refund_currency: a.currency, refund_charge_id: chargeOf.get(id), refund_status: status };
};

// =====================================================================================================================

describe("golden billing writes: claim, charge, replay, refund", () => {
  it("every real write stays inside the billing model, and a double claim never makes a second live charge", async () => {
    const c = await setup();
    const [first] = c.ids;
    let w = await project(c);
    expect(w.attempts[0]).toMatchObject({ reason: "session_payment", live: false, status: "ready", pi: false });

    w = await step(c, w, "claim", async () => {
      expect(await claim(c, first)).toBe("claimed");
    });
    // Double claim: the same attempt again is refused with no write.
    await expectRefused(c, "claim the pending attempt again", () => claim(c, first), /^already_pending$/);
    // A second ACTIVE session_payment attempt in the same mode cannot even be prepared (OneActiveSessionPaymentPerMode).
    await expectRefused(c, "prepare a second active attempt", async () => {
      await prepareAnother(c);
      return "prepared";
    }, /payment_charge_attempts_active_session_payment_uniq|duplicate key/);
    expect(c.ids, "the refused prepare is not tracked").toEqual([first]);

    w = await step(c, w, "sendToStripe", async () => {
      expect((await sendToStripe(c, first)).changed).toBe(1);
    });
    await expectRefused(c, "a second PaymentIntent write-back", async () => String((await sendToStripe(c, first)).changed), /^0$/);

    c.stripe.set(first, "succeeded"); // stripeDecides
    const successEventId = `evt_golden_${randomUUID()}`;
    w = await step(c, w, "reconcile payment_intent.succeeded", async () => {
      expect(await deliver(first, "payment_intent.succeeded", {}, successEventId)).toBe("reconciled");
    });
    expect(w.attempts[0]).toMatchObject({ status: "succeeded", captures: 1 });

    // ReconcileIdempotent and TerminalStaysTerminal, on the real command.
    await expectRefused(c, "replay payment_intent.succeeded", () => deliver(first, "payment_intent.succeeded", {}, successEventId), /^already_succeeded$/);
    await expectRefused(c, "payment_failed after success", () => deliver(first, "payment_intent.payment_failed", { failure_code: "card_declined" }), /^local_succeeded_mismatch$/);
    await expectRefused(c, "claim a succeeded attempt", () => claim(c, first), /^already_succeeded$/);

    // Refund: claim, provider success, replay, and a stale observation after success.
    w = await step(c, w, "requestRefund", async () => {
      expect(await requestRefund(c, first)).toBe(1);
    });
    const refundId = `re_golden_${randomUUID()}`;
    const refundEventId = `evt_golden_${randomUUID()}`;
    w = await step(c, w, "reconcile charge.refunded", async () => {
      expect(await deliver(first, "charge.refunded", await refundPayload(first, "succeeded", refundId), refundEventId)).toBe("reconciled");
    });
    expect(w.attempts[0]).toMatchObject({ refund: "succeeded", providerRefund: "succeeded" });
    await expectRefused(c, "replay charge.refunded", async () => deliver(first, "charge.refunded", await refundPayload(first, "succeeded", refundId), refundEventId), /^already_refunded$/);
    await expectRefused(c, "a pending refund observation after success", async () => deliver(first, "charge.refunded", await refundPayload(first, "pending", refundId)), /^stale_observation$/);
    await expectRefused(c, "a second refund claim", async () => String(await requestRefund(c, first)), /^0$/);
  });

  it("two concurrent claims of one attempt produce exactly one claim", async () => {
    const c = await setup();
    const [only] = c.ids;
    const before = await project(c);
    const results = await Promise.all([claim(c, only), claim(c, only)]);
    expect(results.sort(), "exactly one claim wins").toEqual(["already_pending", "claimed"]);
    const after = await project(c);
    expectInModel(before, after, "concurrent claims");
    expect(after.attempts).toHaveLength(1);
    expect(after.attempts[0].status).toBe("pending_stripe");
  });

  it("a declined charge, then a fresh attempt that succeeds, records one charge", async () => {
    const c = await setup();
    const [first] = c.ids;
    let w = await project(c);
    w = await step(c, w, "claim", async () => {
      expect(await claim(c, first)).toBe("claimed");
    });
    w = await step(c, w, "sendToStripe", async () => {
      expect((await sendToStripe(c, first)).changed).toBe(1);
    });
    c.stripe.set(first, "failed");
    w = await step(c, w, "reconcile payment_intent.payment_failed", async () => {
      expect(await deliver(first, "payment_intent.payment_failed", { failure_code: "card_declined" })).toBe("reconciled");
    });
    expect(w.attempts[0]).toMatchObject({ status: "failed", captures: 0 });
    await expectRefused(c, "a late success for the failed attempt", () => deliver(first, "payment_intent.succeeded"), /^terminal_mismatch$/);
    await expectRefused(c, "refund a failed attempt", async () => String(await requestRefund(c, first)), /^0$/);

    // A failed attempt is not active, so the visit can be prepared again; that attempt then succeeds.
    let second = "";
    w = await step(c, w, "prepare again", async () => {
      second = await prepareAnother(c);
    });
    w = await step(c, w, "claim the new attempt", async () => {
      expect(await claim(c, second)).toBe("claimed");
    });
    w = await step(c, w, "sendToStripe", async () => {
      expect((await sendToStripe(c, second)).changed).toBe(1);
    });
    c.stripe.set(second, "succeeded");
    w = await step(c, w, "reconcile payment_intent.succeeded", async () => {
      expect(await deliver(second, "payment_intent.succeeded")).toBe("reconciled");
    });
    expect(w.attempts.map((a) => a.status)).toEqual(["failed", "succeeded"]);
    expect(w.attempts.filter((a) => a.captures === 1)).toHaveLength(1);
  });
});
