import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { adminQuery, asRole, asUser, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

vi.mock("server-only", () => ({}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;
const FN = "select * from public.list_client_part_paid_visits($1,$2)";
const TOTAL = 22500;
const created: string[] = [];

beforeAll(async () => {
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
});
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});

async function visit(split = true): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none", bookedService: { name: "Synthetic service", priceCents: TOTAL } });
  created.push(s.studioId);
  if (split) {
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
    await owner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [s.studioId, s.appointmentId]));
  }
  return s;
}
const owner = <T,>(s: PaymentScenario, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;
const pay = (s: PaymentScenario, method: string, cents: number) =>
  owner(s, (q) => q(`select * from public.record_visit_external_payment($1,$2,$3,$4,$5,null)`, [s.studioId, s.appointmentId, method, cents, randomUUID()])).then((r) => r.rows[0]);
const refund = (s: PaymentScenario, external: string, cents: number, kind: string) =>
  owner(s, (q) => q(`select * from public.request_payment_refund($1,$2,null,$3,$4,$5,'synthetic refund',$6)`, [s.studioId, s.appointmentId, external, cents, kind, randomUUID()])).then((r) => r.rows[0]);
const settle = (s: PaymentScenario, method: string, cents: number) =>
  adminQuery(
    `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id)
     values ($1,$2,$3,$4,'cad',$5,$6) returning id`, [s.studioId, s.appointmentId, method, cents, TOTAL, s.practitionerId]).then((r) => r.rows[0].id as string);
const token = () => randomUUID().replaceAll("-", "").slice(0, 16);
const card = (s: PaymentScenario, cents: number, live: boolean, status: "ready" | "pending_stripe" | "succeeded" = "succeeded") =>
  adminQuery(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, stripe_account_id,
        client_payment_method_id, card_authorization_signature_id, stripe_payment_intent_id, stripe_charge_id, charged_at)
     select $1,'session_payment',$2,$3,$4,$5,$6,'cad',$7,$8,(case when $8 then 'acct_synthetic_live' else (select stripe_account_id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1) end),
        (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
        (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1), $9, $10, $11
     returning id`,
    [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, cents, status, live,
      status === "ready" ? null : `pi_${token()}`, status === "succeeded" ? `ch_${token()}` : null, status === "succeeded" ? new Date().toISOString() : null],
  ).then((r) => r.rows[0].id as string);

const portal = (studioId: string, clientId: string) => asRole("service_role", (q) => q(FN, [studioId, clientId])).then((r) => r.rows as Row[]);
const mine = (s: PaymentScenario) => portal(s.studioId, s.clientId);
const owned = (s: PaymentScenario) =>
  owner(s, (q) => q(`select * from public.get_visit_payment_position($1,$2)`, [s.studioId, s.appointmentId])).then((r) => r.rows[0]);

async function rolledBack<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: resolveLocalDbUrl() });
  await db.connect();
  try {
    await db.query("begin");
    return await fn(db);
  } finally {
    await db.query("rollback").catch(() => undefined);
    await db.end();
  }
}

describe("0585 who can read part-paid visits", () => {
  it("lets no browser role call it: anon and authenticated are refused, a studio owner included", async () => {
    const s = await visit();
    await pay(s, "paid_cash", 5000);
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(FN, [s.studioId, s.clientId]))).rejects.toMatchObject({ code: "42501" });
    }
    await expect(owner(s, (q) => q(FN, [s.studioId, s.clientId]))).rejects.toMatchObject({ code: "42501" });
    const grants = await adminQuery(
      `select r.rolname, has_function_privilege(r.rolname, 'public.list_client_part_paid_visits(uuid,uuid)', 'execute') as ok
       from pg_roles r where r.rolname in ('anon','authenticated','service_role') order by 1`);
    expect(grants.rows).toEqual([{ rolname: "anon", ok: false }, { rolname: "authenticated", ok: false }, { rolname: "service_role", ok: true }]);
  });

  it("gives another client of the studio, and another studio, nothing", async () => {
    const s = await visit();
    const other = await visit();
    await pay(s, "paid_cash", 5000);
    expect(await mine(s)).toHaveLength(1);
    const stranger = (await adminQuery(`insert into public.clients (studio_id, name) values ($1, 'Synthetic other client') returning id`, [s.studioId])).rows[0].id;
    expect(await portal(s.studioId, stranger)).toEqual([]);
    expect(await portal(other.studioId, s.clientId)).toEqual([]);
    expect(await portal(s.studioId, other.clientId)).toEqual([]);
    expect(await mine(other)).toEqual([]);
  });

  it("gives an archived client nothing", async () => {
    const s = await visit();
    await pay(s, "paid_cash", 5000);
    await adminQuery(`update public.clients set archived_at = now() where id = $1`, [s.clientId]);
    expect(await mine(s)).toEqual([]);
  });

  it("gives nothing while the studio's portal is off, and never turns it on", async () => {
    const s = await visit();
    await pay(s, "paid_cash", 5000);
    const columns = await adminQuery(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'studios' and column_name in ('client_portal_enabled','studio_managed_appointments')`);
    const has = (name: string) => columns.rows.some((r) => r.column_name === name);
    for (const [name, off] of [["client_portal_enabled", false], ["studio_managed_appointments", true]] as const) {
      const rows = await rolledBack(async (db) => {
        if (!has(name)) await db.query(`alter table public.studios add column ${name} boolean`);
        expect((await db.query(FN, [s.studioId, s.clientId])).rows).toHaveLength(1);
        await db.query(`update public.studios set ${name} = $2 where id = $1`, [s.studioId, off]);
        const hidden = (await db.query(FN, [s.studioId, s.clientId])).rows;
        expect((await db.query(`select ${name} as v from public.studios where id = $1`, [s.studioId])).rows[0].v).toBe(off);
        return hidden;
      });
      expect(rows, name).toEqual([]);
    }
  });
});

describe("0585 the amounts agree with the owner's screens", () => {
  it("part paid: total, balance and nothing unconfirmed", async () => {
    const s = await visit();
    await pay(s, "paid_cash", 5000);
    expect(await mine(s)).toMatchObject([{ appointment_id: s.appointmentId, currency: "cad", amounts_known: true, total_cents: TOTAL, owed_cents: TOTAL - 5000, returned_cents: 0, unconfirmed_cents: 0 }]);
    expect((await owned(s)).outstanding_cents).toBe(TOTAL - 5000);
  });

  it("an unconfirmed transfer never lowers the balance until the owner confirms it, then it does", async () => {
    const s = await visit();
    const transfer = await pay(s, "paid_e_transfer", 10000);
    const pending = await adminQuery(`select id, state from public.visit_external_payments where appointment_id = $1`, [s.appointmentId]);
    expect(transfer.result).toBe("recorded");
    expect(pending.rows[0].state).toBe("pending_confirmation");
    expect(await mine(s)).toMatchObject([{ total_cents: TOTAL, owed_cents: TOTAL, unconfirmed_cents: 10000 }]);
    await owner(s, (q) => q(`select * from public.confirm_visit_external_payment($1,$2)`, [s.studioId, pending.rows[0].id]));
    expect(await mine(s)).toMatchObject([{ owed_cents: TOTAL - 10000, unconfirmed_cents: 0 }]);
  });

  it("a voided transfer, and a Stripe test payment, count as nothing", async () => {
    const s = await visit();
    await pay(s, "paid_e_transfer", 10000);
    const id = (await adminQuery(`select id from public.visit_external_payments where appointment_id = $1`, [s.appointmentId])).rows[0].id;
    await owner(s, (q) => q(`select * from public.void_visit_external_payment($1,$2,'synthetic void')`, [s.studioId, id]));
    expect(await mine(s)).toEqual([]);
    await card(s, 9000, false);
    expect(await mine(s)).toEqual([]);
  });

  it("a live card payment counts once Stripe reports it; while it is in progress no amount is given", async () => {
    const s = await visit();
    await pay(s, "paid_cash", 5000);
    const attempt = await card(s, 9000, true, "pending_stripe");
    expect(await mine(s)).toMatchObject([{ amounts_known: false, total_cents: null, owed_cents: null, returned_cents: null, unconfirmed_cents: null }]);
    await adminQuery(`update public.payment_charge_attempts set status = 'succeeded', stripe_charge_id = $2, charged_at = now() where id = $1`, [attempt, `ch_${token()}`]);
    expect(await mine(s)).toMatchObject([{ amounts_known: true, owed_cents: TOTAL - 14000 }]);
  });

  it("a visit paid in full, or with nothing paid, is not listed", async () => {
    const full = await visit();
    await pay(full, "paid_cash", TOTAL);
    expect(await mine(full)).toEqual([]);
    expect(await mine(await visit())).toEqual([]);
  });

  it("a refund shows as returned money, and a price reduction lowers the total instead", async () => {
    const s = await visit();
    await pay(s, "paid_cash", 10000);
    const id = (await adminQuery(`select id from public.visit_external_payments where appointment_id = $1`, [s.appointmentId])).rows[0].id;
    expect((await refund(s, id, 2000, "payment_reversal")).result).toBe("requested");
    expect(await mine(s)).toMatchObject([{ total_cents: TOTAL, owed_cents: TOTAL - 10000, returned_cents: 2000 }]);
    expect((await refund(s, id, 3000, "price_reduction")).result).toBe("requested");
    const [row] = await mine(s);
    expect(row).toMatchObject({ total_cents: TOTAL - 3000, returned_cents: 2000 });
    expect(row.owed_cents).toBe((await owned(s)).outstanding_cents);
  });
});

describe("0585 a single recorded payment below the fee", () => {
  it("shows the balance, with the tax recorded at the time and never today's settings", async () => {
    const s = await visit(false);
    await settle(s, "paid_cash", 10000);
    expect(await mine(s)).toMatchObject([{ total_cents: TOTAL, owed_cents: TOTAL - 10000, unconfirmed_cents: 0 }]);
  });

  const returned = async (attempt: string, cents: number, state: "pending_stripe" | "succeeded", provider = state === "succeeded" ? "succeeded" : "pending") => {
    await adminQuery(`update public.payment_charge_attempts set refund_status = 'pending_stripe', refund_amount_cents = $2, stripe_refund_status = 'pending', stripe_refund_id = $3 where id = $1`, [attempt, cents, `re_${token()}`]);
    if (state === "succeeded") {
      await adminQuery(`update public.payment_charge_attempts set refund_status = 'succeeded', stripe_refund_status = $2, refunded_at = now() where id = $1`, [attempt, provider]);
    }
  };

  it("a balance bill (0622) counts the first payment once: 150.00, then 100.00 paid, 50.00 left, and gone when paid", async () => {
    const s = await visit(false);
    await adminQuery(
      `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id)
       values ($1,$2,'paid_cash',10000,'cad',15000,$3)`, [s.studioId, s.appointmentId, s.practitionerId]);
    const owing = [{ appointment_id: s.appointmentId, amounts_known: true, total_cents: 15000, owed_cents: 5000, returned_cents: 0, unconfirmed_cents: 0 }];
    expect(await mine(s)).toMatchObject(owing);
    const [bill] = (await owner(s, (q) => q(`select * from public.ensure_visit_balance_bill($1,$2,5000,true)`, [s.studioId, s.appointmentId]))).rows;
    expect(bill).toMatchObject({ result: "created", total_cents: 5000 });
    expect(await mine(s)).toMatchObject(owing);
    expect((await pay(s, "paid_cash", 2000)).result).toBe("recorded");
    expect(await mine(s)).toMatchObject([{ total_cents: 15000, owed_cents: 3000 }]);
    expect((await pay(s, "paid_cash", 3000)).result).toBe("recorded");
    expect(await mine(s)).toEqual([]);
  });

  it("a card payment refunded in full holds no money, so the later part payment shows its balance", async () => {
    const s = await visit(false);
    await returned(await card(s, TOTAL, true), TOTAL, "succeeded");
    await settle(s, "paid_cash", 5000);
    expect(await mine(s)).toMatchObject([{ appointment_id: s.appointmentId, amounts_known: true, total_cents: TOTAL, owed_cents: TOTAL - 5000, returned_cents: 0, unconfirmed_cents: 0 }]);
  });

  it("a card payment kept, refunded in part, or whose refund has not finished still leaves the visit out", async () => {
    const cases: Array<(attempt: string) => Promise<unknown>> = [
      async () => undefined,
      (id) => returned(id, TOTAL - 1, "succeeded"),
      (id) => returned(id, TOTAL, "pending_stripe"),
      (id) => returned(id, TOTAL, "succeeded", "requires_action"),
    ];
    for (const refund of cases) {
      const s = await visit(false);
      await refund(await card(s, TOTAL, true));
      await settle(s, "paid_cash", 5000);
      expect(await mine(s)).toEqual([]);
    }
  });

  it.each(["waived", "still_owes"])("a %s outcome is not a part payment", async (method) => {
    const s = await visit(false);
    await settle(s, method, 10000);
    expect(await mine(s)).toEqual([]);
  });

  it("agrees with the owner's settledPayment rule for recorded tax", async () => {
    const { settledPayment } = await import("@/lib/billing/part-paid");
    const { taxOnRecordedFee } = await import("@/lib/billing/tax/recorded-sale-tax");
    const s = await visit(false);
    const id = await settle(s, "paid_e_transfer", 11300);
    await rolledBack(async (db) => {
      await db.query("set local session_replication_role = replica");
      await db.query(`update public.appointment_settlements set subtotal_cents = 10000, tax_cents = 1300, tax_date = current_date, tax_settings_id = gen_random_uuid() where id = $1`, [id]);
      await db.query(`insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents) values ($1,'settlement',$2,gen_random_uuid(),'HST',13000,'exclusive',current_date,10000,1300)`, [s.studioId, id]);
      const [row] = (await db.query(FN, [s.studioId, s.clientId])).rows;
      const expected = settledPayment({
        method: "paid_e_transfer", amountCents: 11300, quotedAmountCents: TOTAL, subtotalCents: 10000, otherCurrency: false,
        feeTax: taxOnRecordedFee(TOTAL, { taxCents: 1300, taxLines: [{ label: "HST", rateMilliPct: 13000, taxCents: 1300 }] }),
      });
      if (expected.kind !== "part") throw new Error("expected a part payment");
      expect(row).toMatchObject({ amounts_known: true, total_cents: expected.partPaid.totalCents, owed_cents: expected.partPaid.owedCents });
      await db.query(`delete from public.sale_tax_lines where sale_id = $1`, [id]);
      expect((await db.query(FN, [s.studioId, s.clientId])).rows).toMatchObject([{ amounts_known: false, total_cents: null, owed_cents: null }]);
    });
  });
});
