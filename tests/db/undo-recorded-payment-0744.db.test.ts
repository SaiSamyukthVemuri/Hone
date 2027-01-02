import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV } from "@/e2e/helpers/local-env";
import { adminQuery, adminTx, asRole, asUser, closePool, resolveLocalDbUrl, seedMember } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario, type PaymentScenario, type SeedOptions } from "./helpers/payment-seed";
import { useTaxPilot } from "./helpers/tax-pilot";
import { expectBlockedOn } from "./helpers/waitlist-concurrency";

// 0744: the owner undoes a payment recorded by mistake. The row stays, stops counting, and the visit can be charged once.
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const signedIn = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => signedIn.client }));

const TEST_MODE = false;
const REASON = "Recorded as cash by mistake; the client pays by card";
const PAYMENTS = ["paid_cash", "paid_e_transfer", "paid_other_external"] as const;
const PRICE = 22500;
type Visit = PaymentScenario & { sessionId: string };
type Row = Record<string, unknown>;
type Q = (text: string, params?: unknown[]) => Promise<{ rows: Row[] }>;

const created: string[] = [];
const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 6 });
let restoreTaxMode: () => Promise<void>;
beforeAll(async () => { restoreTaxMode = await useTaxPilot(); });
afterAll(async () => {
  vi.unstubAllEnvs();
  await pool.end();
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await restoreTaxMode();
  await closePool();
});

async function visit(opts: SeedOptions = {}): Promise<Visit> {
  const s = (await seedEligibleQuickCheckoutScenario({ label: "undo0744", bookedService: { name: "Synthetic service", priceCents: PRICE }, ...opts })) as Visit;
  created.push(s.studioId);
  return s;
}
const RECORD = `select * from public.record_appointment_settlement($1,$2,$3,$4,null,false)`;
const UNDO = `select * from public.undo_recorded_payment($1,$2,$3,$4)`;
const CORRECT = `select * from public.supersede_appointment_settlement($1,$2,$3,$4,'corrected at the desk',null,false)`;
const CLAIM = `select result from public.claim_session_payment_charge_attempt($1,$2,$3)`;
const claimArgs = (s: Visit, id: string) => [id, s.practitionerId, `hone:session_payment:${id}:v1`];

const one = (userId: string, sql: string, args: unknown[]) => asUser(userId, async (q) => (await q(sql, args)).rows[0] as Row);
async function record(s: Visit, method: string, cents = PRICE): Promise<string> {
  const r = await one(s.practitionerUserId, RECORD, [s.studioId, s.appointmentId, method, cents]);
  expect(r.result).toBe("recorded");
  return r.settlement_id as string;
}
const undo = (s: Visit, id: string, o: { userId?: string; studioId?: string; reason?: string | null; livemode?: boolean | null } = {}) =>
  one(o.userId ?? s.practitionerUserId, UNDO, [o.studioId ?? s.studioId, id, o.reason === undefined ? REASON : o.reason, o.livemode === undefined ? TEST_MODE : o.livemode]);
const claim = async (s: Visit, id: string) => (await adminQuery(CLAIM, claimArgs(s, id))).rows[0].result as string;

async function rows(s: Visit): Promise<Row[]> {
  return (await adminQuery(`select * from public.appointment_settlements where studio_id = $1 order by recorded_at, id`, [s.studioId])).rows;
}
const live = async (s: Visit) => (await rows(s)).filter((r) => r.superseded_at === null);

async function chart(s: Visit): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, appointment_id, started_at)
     values ($1,$2,$3,$4,$4,'electrolysis',$5,now())`,
    [id, s.studioId, s.clientId, s.practitionerId, s.appointmentId],
  );
  return id;
}
async function attempt(s: Visit, sessionId: string, o: { status?: string; refunded?: boolean; livemode?: boolean; sent?: boolean } = {}): Promise<string> {
  const status = o.status ?? "ready";
  const paid = status === "succeeded";
  const r = await adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency,
        status, stripe_livemode, client_payment_method_id, card_authorization_signature_id, stripe_account_id,
        stripe_payment_intent_id, stripe_charge_id, charged_at, refund_status, refund_amount_cents)
     values ($1,'session_payment',$2,$3,$4,$5,$6,'cad',$7,$8,
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
        'acct_undo_synthetic',$9,$10,$11,$12,$13)
     returning id`,
    [s.studioId, s.clientId, sessionId, s.appointmentId, s.practitionerId, PRICE, status, o.livemode ?? TEST_MODE,
      paid || o.sent || status === "pending_stripe" ? `pi_undo_${randomUUID().slice(0, 12)}` : null,
      paid ? `ch_undo_${randomUUID().slice(0, 12)}` : null, paid ? new Date().toISOString() : null,
      o.refunded ? "succeeded" : null, o.refunded ? PRICE : null],
  );
  return r.rows[0].id as string;
}
const inFlight = async (s: Visit) =>
  Number((await adminQuery(`select count(*) n from public.payment_charge_attempts where studio_id=$1 and status in ('pending_stripe','succeeded')`, [s.studioId])).rows[0].n);

async function enroll(s: Visit, key: string) {
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = $1 and mode = 'off'`, [key]);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ($1,$2) on conflict do nothing`, [key, s.studioId]);
}
const bill = (s: Visit) => one(s.practitionerUserId, `select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]);

describe("the mistake and the way back", () => {
  it("before: correcting the record can only name another outside payment, and the card stays refused", async () => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    const ready = await attempt(s, s.sessionId);
    expect(await claim(s, ready)).toBe("settled_externally");
    expect((await one(s.practitionerUserId, CORRECT, [s.studioId, id, "paid_e_transfer", PRICE])).result).toBe("corrected");
    expect(await claim(s, ready)).toBe("settled_externally");
  });

  it.each(PAYMENTS)("%s: after the undo the card is charged once, and a second charge on another chart is refused", async (method) => {
    const s = await visit();
    const id = await record(s, method);
    const before = (await rows(s))[0];
    const first = await attempt(s, s.sessionId);
    expect(await claim(s, first)).toBe("settled_externally");

    const r = await undo(s, id);
    expect(r).toMatchObject({ result: "undone", settlement_id: id });

    const second = await attempt(s, await chart(s));
    expect(await claim(s, first)).toBe("claimed");
    expect(await claim(s, second)).not.toBe("claimed");
    expect(await inFlight(s)).toBe(1);

    const after = await rows(s);
    expect(after).toHaveLength(1);
    expect(after[0]).toEqual({
      ...before, updated_at: after[0].updated_at, superseded_at: r.undone_at, retire_reason: REASON, retired_by_practitioner_id: s.practitionerId,
    });
  });

  it("a part payment, and a payment recorded over an amount owed, are undone without reviving the older record", async () => {
    const s = await visit();
    const owed = await record(s, "still_owes", 10000);
    const paid = await one(s.practitionerUserId, CORRECT, [s.studioId, owed, "paid_cash", 10000]);
    expect(paid.result).toBe("corrected");
    expect((await undo(s, owed)).result).toBe("stale_target");
    expect((await undo(s, paid.settlement_id as string)).result).toBe("undone");
    expect(await live(s)).toEqual([]);
    expect(await rows(s)).toHaveLength(2);
  });

  it("a payment with a changed fee is undone, and its fee evidence stays on the kept record", async () => {
    const s = await visit();
    const r = await one(s.practitionerUserId,
      `select * from public.record_adjusted_appointment_settlement(p_studio_id => $1, p_appointment_id => $2, p_method => 'paid_cash', p_amount_cents => 18000,
         p_note => null, p_livemode => false, p_reference_fee_cents => $3, p_final_fee_cents => 18000, p_fee_adjustment_reason => 'Agreed discount')`,
      [s.studioId, s.appointmentId, PRICE]);
    expect(r.result).toBe("recorded");
    const before = (await rows(s))[0];
    expect((await undo(s, r.settlement_id as string)).result).toBe("undone");
    expect((await rows(s))[0]).toMatchObject({ amount_cents: before.amount_cents, quoted_amount_cents: 18000 });
  });

  it("writes no charge attempt and no tax line", async () => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    await attempt(s, s.sessionId);
    const snap = async () => (await adminQuery(
      `select (select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_charge_attempts a where a.studio_id=$1) attempts,
              (select jsonb_agg(to_jsonb(l)) from public.sale_tax_lines l where l.studio_id=$1) lines`, [s.studioId])).rows[0];
    const before = await snap();
    await undo(s, id);
    expect(await snap()).toEqual(before);
  });
});

describe("taxes", () => {
  it("the undone sale keeps its tax line as history, and the next record computes its own tax", async () => {
    const s = await visit();
    await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
    await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
    await adminQuery(`update public.appointments set starts_at = '2027-01-15T17:00:00Z', ends_at = '2027-01-15T18:00:00Z' where id = $1`, [s.appointmentId]);
    await enroll(s, "studio_taxes");
    const own = (sql: string, args: unknown[]) => one(s.practitionerUserId, sql, args);
    await own(`select * from public.set_studio_tax_settings($1,0,'123456789RT0001','2020-01-01'::date)`, [s.studioId]);
    await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,'support@example.test')`, [s.studioId, randomUUID()]);
    const tax = (await own(`select * from public.create_studio_tax($1,'Studio tax',10000,'2027-01-01'::date,true)`, [s.studioId])).studio_tax_id;
    expect((await own(`select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')`, [s.studioId, s.serviceId, tax])).result).toBe("saved");
    expect((await own(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).result).toBe("on");

    const lines = async () => (await adminQuery(`select * from public.sale_tax_lines where studio_id = $1 order by created_at`, [s.studioId])).rows;
    const first = await record(s, "paid_cash", 24750);
    const before = await lines();
    expect(before).toHaveLength(1);
    expect((await undo(s, first)).result).toBe("undone");
    expect(await lines()).toEqual(before);
    const second = await record(s, "paid_e_transfer", 24750);
    const after = await lines();
    expect(after.map((l) => l.sale_id)).toEqual([first, second]);
    expect(after[1].tax_cents).toBe(before[0].tax_cents);
  });
});

describe("refusals change nothing", () => {
  async function refused(s: Visit, run: () => Promise<Row>, code: string) {
    const before = await rows(s);
    expect((await run()).result).toBe(code);
    expect(await rows(s)).toEqual(before);
  }

  it("only the owner of this studio can undo", async () => {
    const a = await visit();
    const b = await visit();
    const id = await record(a, "paid_cash");
    const member = await seedMember({ studioId: a.studioId, userId: a.practitionerUserId, practitionerId: a.practitionerId, clientId: a.clientId }, "undo-member");
    await refused(a, () => undo(a, id, { userId: member.userId }), "not_owner");
    await refused(a, () => undo(a, id, { userId: b.practitionerUserId, studioId: b.studioId }), "not_found");
    await expect(undo(a, id, { userId: b.practitionerUserId })).rejects.toMatchObject({ code: "23514" });
    expect(await live(a)).toHaveLength(1);
  });

  it.each([["missing", null], ["blank", "   "], ["too long", "x".repeat(501)]])("a %s reason", async (_l, reason) => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    await refused(s, () => undo(s, id, { reason }), "invalid_input");
  });

  it("a waived fee and an amount still owed are not payments", async () => {
    const s = await visit();
    const owed = await record(s, "still_owes");
    await refused(s, () => undo(s, owed), "not_a_payment");
    const t = await visit();
    const waived = await one(t.practitionerUserId, `select * from public.waive_appointment_fee($1,$2,$3,'synthetic',false)`, [t.studioId, t.appointmentId, PRICE]);
    expect(waived.result).toBe("recorded");
    await refused(t, () => undo(t, waived.settlement_id as string), "not_a_payment");
  });

  it.each([
    ["went through", { status: "succeeded" }],
    ["was refunded in full", { status: "succeeded", refunded: true }],
    ["is in flight", { status: "pending_stripe" }],
    ["was prepared and already reached Stripe", { status: "ready", sent: true }],
  ])("a card payment that %s", async (_l, o) => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    await attempt(s, s.sessionId, o);
    await refused(s, () => undo(s, id), "card_charge_exists");
  });

  it("live card money counts whatever mode the caller names; test money does not count for a live caller", async () => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    await attempt(s, s.sessionId, { status: "succeeded", livemode: true });
    await refused(s, () => undo(s, id, { livemode: false }), "card_charge_exists");
    await refused(s, () => undo(s, id, { livemode: null }), "card_charge_exists");
    const t = await visit();
    const other = await record(t, "paid_cash");
    await attempt(t, t.sessionId, { status: "succeeded", livemode: false });
    expect((await undo(t, other, { livemode: true })).result).toBe("undone");
  });

  it("a payment inside a split visit, whichever record is named", async () => {
    const s = await visit();
    await enroll(s, "split_payments");
    const b = await bill(s);
    expect(b.result).toBe("created");
    const ext = await one(s.practitionerUserId,
      `select * from public.record_visit_external_payment($1,$2,'paid_cash',5000,$3,null)`, [s.studioId, s.appointmentId, randomUUID()]);
    expect(ext).toMatchObject({ result: "recorded", state: "confirmed" });
    expect((await undo(s, ext.payment_id as string)).result).toBe("split_payment");

    // Constraint: 0394 forbids a bill beside a live settlement, so this state is forced to prove the undo refuses it anyway.
    const id = randomUUID();
    await adminTx(async (q) => {
      await q(`set local session_replication_role = replica`);
      await q(
        `insert into public.appointment_settlements (id, studio_id, appointment_id, method, amount_cents, currency, recorded_by_practitioner_id)
         values ($1,$2,$3,'paid_cash',5000,'cad',$4)`,
        [id, s.studioId, s.appointmentId, s.practitionerId],
      );
    });
    await refused(s, () => undo(s, id), "split_payment");
  });
});

describe("the history stays as it was written", () => {
  it("an undone record cannot be revived, re-pointed, rewritten or deleted", async () => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    await undo(s, id);
    for (const set of [
      "superseded_at = null, retire_reason = null, retired_by_practitioner_id = null",
      "retire_reason = 'another reason'",
      `superseded_by_settlement_id = '${randomUUID()}', retire_reason = null, retired_by_practitioner_id = null`,
      "superseded_at = now() + interval '1 day'",
    ]) {
      await expect(adminQuery(`update public.appointment_settlements set ${set} where id = $1`, [id]), set).rejects.toMatchObject({ code: "23514" });
    }
    await expect(adminQuery(`delete from public.appointment_settlements where id = $1`, [id])).rejects.toMatchObject({ code: "23514" });
  });

  it("who and why are both needed, and never sit on a live or new record", async () => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    for (const set of [
      `retire_reason = '${REASON}'`,
      `superseded_at = now(), retire_reason = '${REASON}'`,
      `superseded_at = now(), retired_by_practitioner_id = '${s.practitionerId}'`,
      "superseded_at = now()",
    ]) {
      await expect(adminQuery(`update public.appointment_settlements set ${set} where id = $1`, [id]), set).rejects.toMatchObject({ code: "23514" });
    }
    const t = await visit();
    await adminQuery(
      `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, recorded_by_practitioner_id, retire_reason, retired_by_practitioner_id)
       values ($1,$2,'paid_cash',4500,'cad',$3,$4,$3)`, [t.studioId, t.appointmentId, t.practitionerId, REASON]);
    expect((await rows(t))[0]).toMatchObject({ superseded_at: null, retire_reason: null, retired_by_practitioner_id: null });
  });

  it("only a signed-in user may call the command", async () => {
    await expect(asRole("anon", (q) => q(UNDO, [randomUUID(), randomUUID(), REASON, false]))).rejects.toMatchObject({ code: "42501" });
    const r = await adminQuery(
      `select has_function_privilege('authenticated', f, 'execute') a, has_function_privilege('anon', f, 'execute') b, has_function_privilege('service_role', f, 'execute') c
         from (select 'public.undo_recorded_payment(uuid,uuid,text,boolean)'::regprocedure f) x`);
    expect(r.rows[0]).toEqual({ a: true, b: false, c: false });
    await expect(asUser((await visit()).practitionerUserId, (q) => q(`update public.appointment_settlements set retire_reason = 'x'`))).rejects.toMatchObject({ code: "42501" });
  });
});

describe("two things at the same time", () => {
  async function asOwnerConn(s: Visit): Promise<{ c: PoolClient; pid: number }> {
    const c = await pool.connect();
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: s.practitionerUserId, role: "authenticated" })]);
    return { c, pid: (await c.query("select pg_backend_pid() as pid")).rows[0].pid };
  }
  async function serverConn(): Promise<{ c: PoolClient; pid: number }> {
    const c = await pool.connect();
    await c.query("begin");
    return { c, pid: (await c.query("select pg_backend_pid() as pid")).rows[0].pid };
  }
  // Runs `first`, sends `second` while the first transaction is still open, proves it waits, then commits both.
  async function race(a: { c: PoolClient; pid: number }, first: [string, unknown[]], b: { c: PoolClient; pid: number }, second: [string, unknown[]]) {
    try {
      const r1 = (await a.c.query(...first)).rows[0] as Row;
      const pending = b.c.query(...second);
      pending.catch(() => undefined);
      await expectBlockedOn(b.pid, "the second command must wait for the first");
      await a.c.query("commit");
      const r2 = (await pending).rows[0] as Row;
      await b.c.query("commit");
      return [r1, r2];
    } finally {
      for (const x of [a, b]) { await x.c.query("rollback").catch(() => undefined); x.c.release(); }
    }
  }
  const undoCall = (s: Visit, id: string, reason = REASON): [string, unknown[]] => [UNDO, [s.studioId, id, reason, false]];

  it("two undos: one is done, the other says it was already done, and the first reason stays", async () => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    const [r1, r2] = await race(await asOwnerConn(s), undoCall(s, id), await asOwnerConn(s), undoCall(s, id, "Second press"));
    expect([r1.result, r2.result]).toEqual(["undone", "already_undone"]);
    expect(r2.undone_at).toEqual(r1.undone_at);
    expect(await rows(s)).toEqual([expect.objectContaining({ id, retire_reason: REASON })]);
    expect(await undo(s, id)).toMatchObject({ result: "already_undone", settlement_id: id });
  });

  it("an undo and a card charge, undo first: the charge waits, then goes through once", async () => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    const ready = await attempt(s, s.sessionId);
    const [r1, r2] = await race(await asOwnerConn(s), undoCall(s, id), await serverConn(), [CLAIM, claimArgs(s, ready)]);
    expect([r1.result, r2.result]).toEqual(["undone", "claimed"]);
    expect(await claim(s, ready)).not.toBe("claimed");
    expect(await inFlight(s)).toBe(1);
    expect(await live(s)).toEqual([]);
  });

  it("an undo and a card charge, charge first: the charge is refused, the undo goes through, and the charge then works once", async () => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    const ready = await attempt(s, s.sessionId);
    const [r1, r2] = await race(await serverConn(), [CLAIM, claimArgs(s, ready)], await asOwnerConn(s), undoCall(s, id));
    expect([r1.result, r2.result]).toEqual(["settled_externally", "undone"]);
    expect(await inFlight(s)).toBe(0);
    expect(await claim(s, ready)).toBe("claimed");
    expect(await inFlight(s)).toBe(1);
  });

  it("card money that lands while the undo waits is seen, so the record stays", async () => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    const ready = await attempt(s, s.sessionId);
    const holder = await serverConn();
    await holder.c.query(`select pg_advisory_xact_lock(public.appointment_settlement_lock_key($1))`, [s.appointmentId]);
    const [, r2] = await race(holder, [`update public.payment_charge_attempts set status = 'pending_stripe', stripe_payment_intent_id = 'pi_undo_race' where id = $1`, [ready]],
      await asOwnerConn(s), undoCall(s, id));
    expect(r2.result).toBe("card_charge_exists");
    expect(await live(s)).toHaveLength(1);
  });

  it("an undo and a correction: whichever is first wins, and the other changes nothing", async () => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    const correct: [string, unknown[]] = [CORRECT, [s.studioId, id, "paid_e_transfer", PRICE]];
    const a = await race(await asOwnerConn(s), undoCall(s, id), await asOwnerConn(s), correct);
    expect(a.map((r) => r.result)).toEqual(["undone", "stale_target"]);
    expect(await live(s)).toEqual([]);

    const t = await visit();
    const other = await record(t, "paid_cash");
    const b = await race(await asOwnerConn(t), [CORRECT, [t.studioId, other, "paid_e_transfer", PRICE]], await asOwnerConn(t), undoCall(t, other));
    expect(b.map((r) => r.result)).toEqual(["corrected", "stale_target"]);
    expect(await live(t)).toHaveLength(1);
  });

  it("an undo and a new record: the new record waits and is the one live record", async () => {
    const s = await visit();
    const id = await record(s, "paid_cash");
    const [r1, r2] = await race(await asOwnerConn(s), undoCall(s, id), await asOwnerConn(s), [RECORD, [s.studioId, s.appointmentId, "paid_e_transfer", PRICE]]);
    expect([r1.result, r2.result]).toEqual(["undone", "recorded"]);
    expect((await live(s)).map((r) => r.method)).toEqual(["paid_e_transfer"]);
    expect((await undo(s, id)).result).toBe("already_undone");
    expect(await live(s)).toHaveLength(1);
  });

  it("a visit bill is refused while the record counts and can be opened after the undo", async () => {
    const s = await visit();
    await enroll(s, "split_payments");
    const id = await record(s, "paid_cash");
    expect((await bill(s)).result).toBe("already_settled");
    expect((await undo(s, id)).result).toBe("undone");
    expect((await bill(s)).result).toBe("created");
  });
});

describe("what the application reads, signed in as the owner", () => {
  async function signIn(s: Visit) {
    const ANON = E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const email = `undo-${randomUUID().slice(0, 8)}@harness.local`;
    const password = randomUUID();
    const post = async (path: string, key: string, body: unknown) => {
      const r = await fetch(`${E2E_SUPABASE_URL}${path}`, {
        method: "POST", headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`local sign-in failed: ${r.status}`);
      return (await r.json()) as { id: string; access_token: string };
    };
    const user = await post("/auth/v1/admin/users", E2E_SERVICE_ROLE_KEY, { email, password, email_confirm: true });
    await adminQuery(`update public.practitioners set user_id = $2, email = $3 where id = $1`, [s.practitionerId, user.id, email]);
    s.practitionerUserId = user.id;
    const { access_token } = await post("/auth/v1/token?grant_type=password", ANON, { email, password });
    for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "STRIPE_SECRET_KEY"]) vi.stubEnv(key, E2E_WEB_SERVER_ENV[key]);
    signedIn.client = createClient(E2E_SUPABASE_URL, ANON, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${access_token}` } } });
  }

  it("the payment leaves the visit state, the money rows and the receipts, and the history line names it", async () => {
    const { getAppointmentPaymentStates } = await import("@/lib/billing/appointment-payment-state");
    const { readMoneyForAppointments } = await import("@/lib/finance/statement-money-read");
    const { loadOwnerReceiptDocuments } = await import("@/lib/billing/issued-receipt-documents");
    const { getUndonePayments } = await import("@/lib/billing/undone-payments");
    const s = await visit();
    await signIn(s);
    const id = await record(s, "paid_cash");
    const read = async () => {
      const money = await readMoneyForAppointments(signedIn.client as never, s.studioId, [s.appointmentId]);
      const receipt = await loadOwnerReceiptDocuments({
        viewer: { role: "owner" }, studioId: s.studioId, clientId: s.clientId, references: [{ source: "settlement", id }],
      });
      return {
        state: (await getAppointmentPaymentStates(s.studioId, [s.appointmentId], "America/Toronto", true)).get(s.appointmentId),
        money: money.ok ? money.settlementRows.map((r) => r.amountCents) : "failed",
        receipt: receipt.ok ? receipt.documents.map((d) => d.headline) : receipt.reason,
        undone: await getUndonePayments(s.studioId, s.appointmentId, true),
      };
    };
    expect(await read()).toEqual({ state: "settled_cash", money: [PRICE], receipt: ["Studio-recorded payment receipt"], undone: { ok: true, records: [] } });
    expect((await undo(s, id)).result).toBe("undone");
    expect(await read()).toEqual({
      state: "chargeable", money: [], receipt: ["Studio-recorded payment receipt (no longer valid)"],
      undone: { ok: true, records: [expect.objectContaining({ id, method: "paid_cash", amountCents: PRICE, reason: REASON, undoneBy: expect.stringContaining("Harness") })] },
    });
  });
});
