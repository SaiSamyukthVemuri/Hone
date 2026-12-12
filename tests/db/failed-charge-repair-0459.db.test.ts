import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// 0459 (HON-196): the one audited way to record a charge Hone marked failed that Stripe shows as paid. Synthetic values only; run it only on an owned
// stack (E2E_SUPABASE_URL + HONE_LOCAL_DB_URL). Each refusal test checks the attempt AND the audit table did not change.
const studios: string[] = [];
afterAll(async () => {
  for (const id of studios) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [studios]).catch(() => undefined);
  await closePool();
});

type Row = Record<string, unknown>;
const q = async <T = Row>(text: string, params: unknown[] = []): Promise<T[]> => (await adminQuery(text, params)).rows as T[];
const tok = () => randomUUID().replace(/-/g, "").slice(0, 16);
const OPERATOR = "00000000-0000-4000-8000-0000000000a1";
const CHARGED_AT = "2026-12-01T15:30:00.000Z";

type Failed = PaymentScenario & { attemptId: string; pi: string; account: string; customer: string };

async function failedAttempt(s: PaymentScenario, attemptId: string): Promise<Failed> {
  const pi = `pi_test_repair_${tok()}`;
  const account = `acct_test_e2e_${s.runId}`;
  const customer = `cus_test_e2e_${s.runId}`;
  await adminQuery(
    `update public.payment_charge_attempts
        set stripe_account_id = $2, stripe_customer_id = $3, stripe_payment_intent_id = $4, failure_code = 'card_declined', failure_message_safe = 'Declined', failed_at = now()
      where id = $1`,
    [attemptId, account, customer, pi],
  );
  return { ...s, attemptId, pi, account, customer };
}

async function scenario(): Promise<Failed> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "failed" });
  studios.push(s.studioId);
  const [row] = await q<{ id: string }>(`select id from public.payment_charge_attempts where studio_id = $1`, [s.studioId]);
  return failedAttempt(s, row.id);
}

const evidence = (f: Failed, over: Row = {}): Row => ({
  studio_id: f.studioId,
  stripe_account_id: f.account,
  livemode: false,
  customer_id: f.customer,
  payment_intent_id: f.pi,
  payment_intent_status: "succeeded",
  charge_id: `ch_test_repair_${f.attemptId.replace(/-/g, "").slice(0, 16)}`,
  amount_received_cents: f.expectedAmountMinor,
  amount_refunded_cents: 0,
  currency: "cad",
  charged_at: CHARGED_AT,
  ...over,
});

const repair = async (f: Failed, ev: Row = evidence(f), reason = "Stripe shows the charge paid; checked in the dashboard") =>
  (await q<{ result: string }>(`select * from public.repair_failed_charge_as_paid($1, $2, $3, $4::jsonb)`, [f.attemptId, OPERATOR, reason, JSON.stringify(ev)]))[0];

const attempt = async (id: string) =>
  (await q<Row>(
    `select status, charged_at, stripe_charge_id, failure_code, failure_message_safe, failed_at from public.payment_charge_attempts where id = $1`,
    [id],
  ))[0];
const repairs = async (id: string) => q<Row>(`select * from public.payment_charge_repairs where attempt_id = $1`, [id]);
const refused = (p: Promise<unknown>, message: RegExp) => expect(p).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(message) });

async function unchanged(f: Failed, result: string, run: () => Promise<{ result: string }>) {
  const before = await attempt(f.attemptId);
  expect((await run()).result).toBe(result);
  expect(await attempt(f.attemptId)).toEqual(before);
  expect(await repairs(f.attemptId)).toEqual([]);
}

describe("0459 the guard: failed -> succeeded only together with an audit row written in the same transaction", () => {
  it("a direct failed -> succeeded update is still refused for postgres and service_role (no audit row)", async () => {
    const f = await scenario();
    await refused(adminQuery(`update public.payment_charge_attempts set status = 'succeeded', charged_at = now() where id = $1`, [f.attemptId]), /status cannot move from failed to succeeded/);
    await refused(
      asRole("service_role", (u) => u(`update public.payment_charge_attempts set status = 'succeeded', charged_at = now() where id = $1`, [f.attemptId])),
      /status cannot move from failed to succeeded/,
    );
    expect((await attempt(f.attemptId)).status).toBe("failed");
  });

  it("an audit row written in an EARLIER transaction does not open the door", async () => {
    const f = await scenario();
    await adminQuery(
      `begin; set local session_replication_role = replica;
       insert into public.payment_charge_repairs (attempt_id, studio_id, repaired_by, reason, stripe_payment_intent_id, stripe_charge_id, stripe_charged_at, stripe_evidence)
       values ('${f.attemptId}', '${f.studioId}', '${OPERATOR}', 'planted', '${f.pi}', 'ch_planted', now(), '{}'::jsonb);
       commit;`,
    );
    await refused(adminQuery(`update public.payment_charge_attempts set status = 'succeeded', charged_at = now() where id = $1`, [f.attemptId]), /status cannot move from failed to succeeded/);
    expect((await attempt(f.attemptId)).status).toBe("failed");
    await adminQuery(`begin; set local session_replication_role = replica; delete from public.payment_charge_repairs where attempt_id = '${f.attemptId}'; commit;`);
  });

  it("cancelled -> succeeded and blocked -> succeeded stay refused, and every 0438 move is unchanged", async () => {
    const f = await scenario();
    await refused(adminQuery(`update public.payment_charge_attempts set status = 'ready' where id = $1`, [f.attemptId]), /status cannot move from failed to ready/);
    const c = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "ready" });
    studios.push(c.studioId);
    const [cr] = await q<{ id: string }>(`select id from public.payment_charge_attempts where studio_id = $1`, [c.studioId]);
    await adminQuery(`update public.payment_charge_attempts set status = 'cancelled', cancelled_at = now(), cancelled_reason = 'synthetic' where id = $1`, [cr.id]);
    await refused(adminQuery(`update public.payment_charge_attempts set status = 'succeeded', charged_at = now() where id = $1`, [cr.id]), /status cannot move from cancelled to succeeded/);
    const p = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "pending_stripe" });
    studios.push(p.studioId);
    const [pr] = await q<{ id: string }>(`select id from public.payment_charge_attempts where studio_id = $1`, [p.studioId]);
    await adminQuery(`update public.payment_charge_attempts set status = 'succeeded', charged_at = now(), stripe_charge_id = 'ch_ctl_${tok()}' where id = $1`, [pr.id]);
    expect((await attempt(pr.id)).status).toBe("succeeded");
  });
});

describe("0459 privileges", () => {
  it("the command is executable by service_role only", async () => {
    const [r] = await q(
      `select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s`,
      ["public.repair_failed_charge_as_paid(uuid,uuid,text,jsonb)"],
    );
    expect(r).toEqual({ a: false, u: false, s: true });
  });

  it("the audit table: no client role reads it, and not even service_role can write, change or delete a repair row", async () => {
    for (const role of ["anon", "authenticated"]) {
      for (const priv of ["select", "insert", "update", "delete", "truncate"]) {
        expect((await q<{ x: boolean }>(`select has_table_privilege($1, 'public.payment_charge_repairs', $2) x`, [role, priv]))[0].x, `${role} ${priv}`).toBe(false);
      }
    }
    for (const priv of ["insert", "update", "delete", "truncate"]) {
      expect((await q<{ x: boolean }>(`select has_table_privilege('service_role', 'public.payment_charge_repairs', $1) x`, [priv]))[0].x, `service_role ${priv}`).toBe(false);
    }
    expect((await q<{ x: boolean }>(`select has_table_privilege('service_role', 'public.payment_charge_repairs', 'select') x`))[0].x).toBe(true);
    const f = await scenario();
    await expect(
      asRole("service_role", (u) =>
        u(
          `insert into public.payment_charge_repairs (attempt_id, studio_id, repaired_by, reason, stripe_payment_intent_id, stripe_charge_id, stripe_charged_at, stripe_evidence)
           values ($1, $2, $3, 'x', $4, 'ch_x', now(), '{}'::jsonb)`,
          [f.attemptId, f.studioId, OPERATOR, f.pi],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("a repair row is append-only: even the table owner cannot change or delete one", async () => {
    const f = await scenario();
    expect((await repair(f)).result).toBe("repaired");
    await expect(adminQuery(`update public.payment_charge_repairs set reason = 'rewritten' where attempt_id = $1`, [f.attemptId])).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery(`delete from public.payment_charge_repairs where attempt_id = $1`, [f.attemptId])).rejects.toMatchObject({ code: "23514" });
    expect((await repairs(f.attemptId))[0].reason).toBe("Stripe shows the charge paid; checked in the dashboard");
  });
});

describe("0459 repair_failed_charge_as_paid: the repair", () => {
  it("records the charge as paid on Stripe's date, keeps the failure in the audit row, and says repaired", async () => {
    const f = await scenario();
    const ev = evidence(f);
    expect(await repair(f, ev)).toMatchObject({ result: "repaired", attempt_id: f.attemptId, studio_id: f.studioId });
    const a = await attempt(f.attemptId);
    expect(a.status).toBe("succeeded");
    expect((a.charged_at as Date).toISOString()).toBe(CHARGED_AT);
    expect(a).toMatchObject({ stripe_charge_id: ev.charge_id, failure_code: null, failure_message_safe: null, failed_at: null });
    const [r] = await repairs(f.attemptId);
    expect(r).toMatchObject({
      studio_id: f.studioId, repaired_by: OPERATOR, stripe_payment_intent_id: f.pi, stripe_charge_id: ev.charge_id, stripe_evidence: ev, prior_failure_code: "card_declined",
    });
    expect((r.stripe_charged_at as Date).toISOString()).toBe(CHARGED_AT);
    expect(r.prior_failed_at).not.toBeNull();
  });

  const studioCharges = async (studioId: string) =>
    (await q<{ total: number; paid: number }>(
      `select count(*)::int as total, count(*) filter (where status = 'succeeded')::int as paid from public.payment_charge_attempts where studio_id = $1`,
      [studioId],
    ))[0];

  it("a second call says already_repaired and changes nothing", async () => {
    const f = await scenario();
    const chargesBefore = await studioCharges(f.studioId);
    expect((await repair(f)).result).toBe("repaired");
    const before = await attempt(f.attemptId);
    expect((await repair(f)).result).toBe("already_repaired");
    expect(await attempt(f.attemptId)).toEqual(before);
    expect(await repairs(f.attemptId)).toHaveLength(1);
    expect(await studioCharges(f.studioId), "no double collection: the repair adds no charge and exactly one paid record").toEqual({
      total: chargesBefore.total,
      paid: chargesBefore.paid + 1,
    });
  });

  it("two operators at once: exactly one repairs, the other is told already_repaired", async () => {
    const f = await scenario();
    const chargesBefore = await studioCharges(f.studioId);
    const results = (await Promise.all([repair(f), repair(f), repair(f)])).map((r) => r.result).sort();
    expect(results).toEqual(["already_repaired", "already_repaired", "repaired"]);
    expect(await repairs(f.attemptId)).toHaveLength(1);
    expect(await studioCharges(f.studioId), "no double collection under a race").toEqual({ total: chargesBefore.total, paid: chargesBefore.paid + 1 });
  });
});

describe("0459 repair_failed_charge_as_paid: every refusal changes nothing", () => {
  it.each([
    ["studio", { studio_id: randomUUID() }],
    ["account", { stripe_account_id: "acct_other" }],
    ["mode", { livemode: true }],
    ["customer", { customer_id: "cus_other" }],
    ["intent", { payment_intent_id: "pi_other" }],
    ["intent status", { payment_intent_status: "processing" }],
    ["amount", { amount_received_cents: 1 }],
    ["currency", { currency: "usd" }],
    ["refunded", { amount_refunded_cents: 100 }],
    ["no charge", { charge_id: "" }],
    ["no charge time", { charged_at: null }],
  ])("identity_mismatch: %s", async (_label, over) => {
    const f = await scenario();
    await unchanged(f, "identity_mismatch", () => repair(f, evidence(f, over)));
  });

  it("identity_mismatch: the row never reached Stripe (no stored PaymentIntent)", async () => {
    const f = await scenario();
    await adminQuery(`update public.payment_charge_attempts set stripe_payment_intent_id = null where id = $1`, [f.attemptId]);
    await unchanged(f, "identity_mismatch", () => repair(f));
  });

  it("invalid_input: no operator, no reason, or evidence that is not an object", async () => {
    const f = await scenario();
    await unchanged(f, "invalid_input", async () => (await q<{ result: string }>(`select * from public.repair_failed_charge_as_paid($1, null, 'r', $2::jsonb)`, [f.attemptId, JSON.stringify(evidence(f))]))[0]);
    await unchanged(f, "invalid_input", () => repair(f, evidence(f), "  "));
    await unchanged(f, "invalid_input", async () => (await q<{ result: string }>(`select * from public.repair_failed_charge_as_paid($1, $2, 'r', '[]'::jsonb)`, [f.attemptId, OPERATOR]))[0]);
  });

  it("not_found: an unknown attempt", async () => {
    const [r] = await q<{ result: string }>(`select * from public.repair_failed_charge_as_paid($1, $2, 'r', '{}'::jsonb)`, [randomUUID(), OPERATOR]);
    expect(r.result).toBe("not_found");
  });

  it("not_failed: a ready, pending or succeeded (never repaired) attempt", async () => {
    for (const kind of ["ready", "pending_stripe", "succeeded"] as const) {
      const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: kind });
      studios.push(s.studioId);
      const [row] = await q<{ id: string }>(`select id from public.payment_charge_attempts where studio_id = $1`, [s.studioId]);
      const f: Failed = { ...s, attemptId: row.id, pi: `pi_x_${tok()}`, account: `acct_test_e2e_${s.runId}`, customer: `cus_test_e2e_${s.runId}` };
      await unchanged(f, "not_failed", () => repair(f));
    }
  });

  it("collected_elsewhere: another card attempt for the same visit already succeeded (the client paid again)", async () => {
    const f = await scenario();
    await adminQuery(
      `insert into public.payment_charge_attempts (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status,
         stripe_livemode, stripe_payment_intent_id, stripe_charge_id, charged_at)
       select studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, 'succeeded', stripe_livemode,
         'pi_test_second_${tok()}', 'ch_test_second_${tok()}', now()
         from public.payment_charge_attempts where id = $1`,
      [f.attemptId],
    );
    await unchanged(f, "collected_elsewhere", () => repair(f));
  });

  it("collected_elsewhere: another card attempt for the same visit is still in flight", async () => {
    const f = await scenario();
    await adminQuery(
      `insert into public.payment_charge_attempts (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode)
       select studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, 'ready', stripe_livemode
         from public.payment_charge_attempts where id = $1`,
      [f.attemptId],
    );
    await unchanged(f, "collected_elsewhere", () => repair(f));
  });

  it("collected_elsewhere: the visit was recorded as paid another way (cash)", async () => {
    const f = await scenario();
    await adminQuery(
      `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, recorded_by_practitioner_id) values ($1, $2, 'paid_cash', $3, 'cad', $4)`,
      [f.studioId, f.appointmentId, f.expectedAmountMinor, f.practitionerId],
    );
    await unchanged(f, "collected_elsewhere", () => repair(f));
  });
});

describe("0459 a billed visit (split payments): the repair must fit the balance", () => {
  async function billed(): Promise<Failed> {
    const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 22500 } });
    studios.push(s.studioId);
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
    const bill = await asUser(s.practitionerUserId, (u) => u(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
    expect(bill.rows[0].result).toBe("created");
    const [row] = await q<{ id: string }>(
      `insert into public.payment_charge_attempts (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode)
       values ($1, 'session_payment', $2, $3, $4, $5, 22500, 'cad', 'ready', false) returning id`,
      [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId],
    );
    await adminQuery(`update public.payment_charge_attempts set status = 'failed' where id = $1`, [row.id]);
    return failedAttempt({ ...s, expectedAmountMinor: 22500 }, row.id);
  }

  it("exceeds_balance: the balance was paid in cash after the card failed, so the card money cannot also be recorded", async () => {
    const f = await billed();
    const cash = await asUser(f.practitionerUserId, (u) => u(`select * from public.record_visit_external_payment($1,$2,'paid_cash',22500,$3,null)`, [f.studioId, f.appointmentId, randomUUID()]));
    expect(cash.rows[0].result).toBe("recorded");
    await unchanged(f, "exceeds_balance", () => repair(f));
  });

  it("billed_after_failure: the card failed BEFORE the visit had a bill, so the bill would never count the repaired money", async () => {
    const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: 22500 } });
    studios.push(s.studioId);
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
    const [row] = await q<{ id: string }>(
      `insert into public.payment_charge_attempts (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode)
       values ($1, 'session_payment', $2, $3, $4, $5, 22500, 'cad', 'ready', false) returning id`,
      [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId],
    );
    await adminQuery(`update public.payment_charge_attempts set status = 'failed' where id = $1`, [row.id]);
    const f = await failedAttempt({ ...s, expectedAmountMinor: 22500 }, row.id);
    const bill = await asUser(s.practitionerUserId, (u) => u(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
    expect(bill.rows[0].result).toBe("created");
    const [link] = await q<{ visit_bill_id: string | null }>(`select visit_bill_id from public.payment_charge_attempts where id = $1`, [row.id]);
    expect(link.visit_bill_id, "the failed attempt predates the bill, so it carries no bill").toBeNull();
    await unchanged(f, "billed_after_failure", () => repair(f));
  });

  it("control: with the balance still open the repair lands, bound to the visit's live bill, and the visit is paid", async () => {
    const f = await billed();
    const before = await asUser(f.practitionerUserId, (u) => u(`select * from public.get_visit_payment_position($1,$2)`, [f.studioId, f.appointmentId]));
    expect(Number(before.rows[0].test_card_room_cents)).toBe(22500);
    expect((await repair(f)).result).toBe("repaired");
    const [bound] = await q<{ visit_bill_id: string | null; live_bill: string | null; status: string }>(
      `select a.visit_bill_id, a.status,
              (select b.id from public.visit_bills b where b.studio_id = a.studio_id and b.appointment_id = $2 and b.superseded_at is null) as live_bill
         from public.payment_charge_attempts a where a.id = $1`,
      [f.attemptId, f.appointmentId],
    );
    expect(bound.status).toBe("succeeded");
    expect(bound.live_bill).not.toBeNull();
    expect(bound.visit_bill_id, "the repaired charge is bound to the current visit bill").toBe(bound.live_bill);
    const pos = await asUser(f.practitionerUserId, (u) => u(`select * from public.get_visit_payment_position($1,$2)`, [f.studioId, f.appointmentId]));
    expect(Number(pos.rows[0].test_card_room_cents), "a TEST card counts toward its own room; outstanding_cents counts real money only (0394)").toBe(0);
  });
});

describe("0459 webhook replays after a repair", () => {
  const bound = (f: Failed, type: string, ev: Row) =>
    q<{ result: string }>(`select * from public.reconcile_bound_payment_event($1,$2,$3,$4,$5,$6,$7::jsonb)`, [
      f.attemptId, `evt_test_${tok()}`, type, f.studioId, f.account, false,
      JSON.stringify({ customer_id: f.customer, payment_intent_id: f.pi, amount_cents: f.expectedAmountMinor, currency: "cad", charge_id: ev.charge_id, evidence_kind: "signed_event", event_created: 100 }),
    ]).then((r) => r[0]);

  it("before the repair a replayed success is still terminal_mismatch (the webhook never repairs on its own)", async () => {
    const f = await scenario();
    await unchanged(f, "terminal_mismatch", () => bound(f, "payment_intent.succeeded", evidence(f)));
  });

  it("a replayed success says already_succeeded and a late failure says local_succeeded_mismatch; neither changes the repaired row", async () => {
    const f = await scenario();
    const ev = evidence(f);
    expect((await repair(f, ev)).result).toBe("repaired");
    const after = await attempt(f.attemptId);
    expect((await bound(f, "payment_intent.succeeded", ev)).result).toBe("already_succeeded");
    expect((await bound(f, "payment_intent.payment_failed", ev)).result).toBe("local_succeeded_mismatch");
    expect(await attempt(f.attemptId)).toEqual(after);
  });
});
