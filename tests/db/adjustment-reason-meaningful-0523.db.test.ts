import { afterAll, describe, expect, it } from "vitest";
import { hasMeaningfulAdjustmentReason } from "@/lib/billing/checkout-final-amount";
import { adminQuery, adminTx, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

// 0523 (QA-P23-01, PD-P23-01). The database refuses a changed price whose reason has no letter or number, at the two
// commands that author a reason, and never at a copy of an existing row.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;
const created: string[] = [];

afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = any($1::uuid[])`, [created])
    .catch(() => undefined);
  await closePool();
});

async function visit(): Promise<PaymentScenario> {
  const s = await seedQuickCheckoutScenario({
    appointmentStatus: "completed", withSession: true, attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: 8000 },
  });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [s.studioId]);
  return s;
}
const asOwner = <T,>(s: PaymentScenario, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn as never) as Promise<T>;
const ensure = (s: PaymentScenario, final: number | null, reason: string | null) =>
  asOwner(s, (q) => q(`select * from public.ensure_visit_bill($1,$2,$3,$4,false)`, [s.studioId, s.appointmentId, final, reason])).then((r) => r.rows[0]);
const adjusted = (s: PaymentScenario, method: string, amount: number, final: number, reason: string) =>
  asOwner(s, (q) => q(`select * from public.record_adjusted_appointment_settlement($1,$2,$3,$4,null,false,8000,$5,$6)`,
    [s.studioId, s.appointmentId, method, amount, final, reason])).then((r) => r.rows[0]);
const meaningful = (texts: string[]) =>
  adminQuery(`select t, public.adjustment_reason_is_meaningful(t) as m from unnest($1::text[]) as t`, [texts])
    .then((r) => Object.fromEntries(r.rows.map((row) => [row.t, row.m])));

const REFUSED = ["", " ", "\u200B", "\u2800", "\u3164", "\u115F\u1160", "\uFFA0", ".", "-", "---", "\u200B.\u200B", "\u2122", "\u{1F642}"];
const ACCEPTED = [
  "Loyalty discount", "R\u00E9duction client", "\u5024\u5F15\u304D", "\u062E\u0635\u0645 \u0644\u0644\u0639\u0645\u064A\u0644",
  "\u5BA2\u6237\u6298\u6263", "\uACE0\uAC1D \uD560\uC778", "\u0917\u094D\u0930\u093E\u0939\u0915 \u091B\u0942\u091F",
  "Rabatt 10%", "50% promo", "10", "Promo \u2122 client", "Courtesy \u{1F468}\u200D\u{1F469}\u200D\u{1F467}",
  "\u0661\u0660", "\u00BD", "\u2460", "\uFF11\uFF10", "\u0967\u0966", "\u{1D7CE}",
  // Unicode 16 letters (Garay, Todhri), newer than PostgreSQL 17's Unicode 15.1 tables.
  "\u{10D50}", "\u{105C0}",
];

describe("0523 helper: the same verdicts as the application on the reasons the application tests", () => {
  it("refuses the reasons the application refuses", async () => {
    const verdicts = await meaningful(REFUSED);
    for (const t of REFUSED) {
      expect(hasMeaningfulAdjustmentReason(t), JSON.stringify(t)).toBe(false);
      expect(verdicts[t], JSON.stringify(t)).toBe(false);
    }
  });
  it("accepts reasons in words in any script, a bare number in any script, and symbols beside words", async () => {
    const verdicts = await meaningful(ACCEPTED);
    for (const t of ACCEPTED) {
      expect(hasMeaningfulAdjustmentReason(t), JSON.stringify(t)).toBe(true);
      expect(verdicts[t], JSON.stringify(t)).toBe(true);
    }
  });
  it("a null reason is null, so each command's own null check decides", async () => {
    const r = await adminQuery(`select public.adjustment_reason_is_meaningful(null) as m`);
    expect(r.rows[0].m).toBeNull();
  });
});

describe("0523 helper: every code point, compared with the application rule", () => {
  it("agrees with the application on every code point, including those newer than PostgreSQL's Unicode tables", { timeout: 120_000 }, async () => {
    const looser: string[] = [];
    const stricter: string[] = [];
    const STEP = 0x10000;
    for (let start = 1; start <= 0x10FFFF; start += STEP) {
      const r = await adminQuery(
        `select i, public.adjustment_reason_is_meaningful(chr(i)) as m from generate_series($1::int, $2::int) as i
          where i not between 55296 and 57343`,
        [start, Math.min(start + STEP - 1, 0x10FFFF)],
      );
      for (const { i, m } of r.rows) {
        const app = hasMeaningfulAdjustmentReason(String.fromCodePoint(i));
        if (m && !app) looser.push(i.toString(16));
        if (!m && app) stricter.push(i.toString(16));
      }
    }
    expect({ looser, stricter }).toEqual({ looser: [], stricter: [] });
  });
});

describe("0523 commands refuse a weak reason with the existing invalid_input result", () => {
  it("ensure_visit_bill: a changed total with a weak reason makes no bill; a reason in words does", async () => {
    const s = await visit();
    for (const reason of [".", "\u200B", "\u2800", "\u3164", "-"]) {
      expect(await ensure(s, 6000, reason)).toMatchObject({ result: "invalid_input", bill_id: null });
    }
    expect((await adminQuery(`select count(*)::int as n from public.visit_bills where appointment_id = $1`, [s.appointmentId])).rows[0].n).toBe(0);
    const ok = await ensure(s, 6000, "Loyalty discount");
    expect(ok.result).toBe("created");
    const bill = (await adminQuery(`select reference_fee_cents, fee_adjustment_reason from public.visit_bills where id = $1`, [ok.bill_id])).rows[0];
    expect(bill).toEqual({ reference_fee_cents: 8000, fee_adjustment_reason: "Loyalty discount" });
  });
  it("ensure_visit_bill: an unchanged total ignores the reason, as before", async () => {
    const s = await visit();
    const ok = await ensure(s, 8000, ".");
    expect(ok.result).toBe("created");
    expect((await adminQuery(`select fee_adjustment_reason from public.visit_bills where id = $1`, [ok.bill_id])).rows[0].fee_adjustment_reason).toBeNull();
  });
  it("record_adjusted_appointment_settlement: a weak reason records nothing, for a payment and for a waiver", async () => {
    const s = await visit();
    for (const reason of [".", "\u200B", "\uFFA0"]) {
      expect(await adjusted(s, "paid_cash", 6000, 6000, reason)).toMatchObject({ result: "invalid_input", settlement_id: null });
      expect(await adjusted(s, "waived", 8000, 0, reason)).toMatchObject({ result: "invalid_input", settlement_id: null });
    }
    expect((await adminQuery(`select count(*)::int as n from public.appointment_settlements where appointment_id = $1`, [s.appointmentId])).rows[0].n).toBe(0);
    expect(await adjusted(s, "waived", 8000, 0, "Courtesy")).toMatchObject({ result: "recorded" });
  });
});

describe("0523 never blocks a copy of an existing weak reason", () => {
  const weaken = (table: string, id: string) => adminTx(async (q) => {
    await q("set local session_replication_role = replica");
    await q(`update public.${table} set fee_adjustment_reason = '.' where id = $1`, [id]);
  });
  it("a settlement correction copies a historical '.' reason into the new row", async () => {
    const s = await visit();
    const first = await adjusted(s, "paid_cash", 6000, 6000, "Loyalty discount");
    expect(first.result).toBe("recorded");
    await weaken("appointment_settlements", first.settlement_id);
    const out = await asOwner(s, (q) => q(`select * from public.supersede_appointment_settlement($1,$2,$3,$4,$5,$6,false)`,
      [s.studioId, first.settlement_id, "paid_e_transfer", 6000, "wrong method", null])).then((r) => r.rows[0]);
    expect(out.result).toBe("corrected");
    const next = (await adminQuery(`select fee_adjustment_reason from public.appointment_settlements where id = $1`, [out.settlement_id])).rows[0];
    expect(next.fee_adjustment_reason).toBe(".");
  });
  it("a bill version written by visit_bill_supersede copies a historical '.' reason", async () => {
    const s = await visit();
    const first = await ensure(s, 6000, "Loyalty discount");
    expect(first.result).toBe("created");
    await weaken("visit_bills", first.bill_id);
    const next = await adminQuery(`select public.visit_bill_supersede($1,$2,5000,'synthetic correction',$3) as id`,
      [s.studioId, s.appointmentId, s.practitionerId]);
    const row = (await adminQuery(`select fee_adjustment_reason, supersedes_id from public.visit_bills where id = $1`, [next.rows[0].id])).rows[0];
    expect(row).toEqual({ fee_adjustment_reason: ".", supersedes_id: first.bill_id });
  });
});

describe("0523 grants", () => {
  it("the helper is executable by no API role; each command by authenticated only", async () => {
    const r = await adminQuery(`
      select role, has_function_privilege(role, 'public.adjustment_reason_is_meaningful(text)', 'execute') as helper,
             has_function_privilege(role, 'public.ensure_visit_bill(uuid,uuid,integer,text,boolean)', 'execute') as bill,
             has_function_privilege(role, 'public.record_adjusted_appointment_settlement(uuid,uuid,text,integer,text,boolean,integer,integer,text)', 'execute') as settle
        from unnest(array['anon','authenticated','service_role']) as role order by role`);
    expect(r.rows).toEqual([
      { role: "anon", helper: false, bill: false, settle: false },
      { role: "authenticated", helper: false, bill: true, settle: true },
      { role: "service_role", helper: false, bill: false, settle: false },
    ]);
  });
});

// Session checkout (Sam, 17 Dec): the charge attempt carries the booked price the server resolved and the reason.
const CARD = `(select id from public.client_payment_methods where client_id = $2 and studio_id = $1 limit 1)`;
const SIGNATURE = `(select id from public.client_consent_signatures where client_id = $2 and studio_id = $1 order by template_version desc limit 1)`;
const prepare = (s: PaymentScenario, subtotal: number, reference: number | null, reason: string | null) =>
  adminQuery(
    `select * from public.create_taxed_session_charge_attempt($1,$2,$3,$4,$5,$6,'cad',${CARD},${SIGNATURE},
       'acct_test','cus_test','pm_test',false,'Checkout adjusted.',$7,$8)`,
    [s.studioId, s.clientId, s.appointmentId, s.sessionId, s.practitionerId, subtotal, reference, reason],
  ).then((r) => r.rows[0]);
const insertAttempt = (s: PaymentScenario, amount: number, reference: number | null, reason: string | null) =>
  adminQuery(
    `insert into public.payment_charge_attempts (studio_id, charge_reason, client_id, appointment_id, session_id, created_by_practitioner_id,
       amount_cents, currency, status, client_payment_method_id, card_authorization_signature_id, stripe_account_id, stripe_customer_id,
       stripe_payment_method_id, stripe_livemode, internal_note, reference_amount_cents, adjustment_reason)
     values ($1, 'session_payment', $2, $3, $4, $5, $6, 'cad', 'ready', ${CARD}, ${SIGNATURE}, 'acct_test', 'cus_test', 'pm_test', false,
       'Checkout adjusted.', $7, $8) returning id, reference_amount_cents, adjustment_reason`,
    [s.studioId, s.clientId, s.appointmentId, s.sessionId, s.practitionerId, amount, reference, reason],
  ).then((r) => r.rows[0]);
const sqlstate = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code);

describe("0523 session checkout: a changed price needs a reason in words on the charge attempt", () => {
  it("the taxed command refuses a weak reason before writing anything", async () => {
    for (const reason of [".", "​", "ㅤ", null]) {
      const s = await visit();
      expect(await prepare(s, 6000, 8000, reason)).toMatchObject({ result: "adjustment_reason_required", attempt_id: null });
      expect((await adminQuery(`select count(*)::int as n from public.payment_charge_attempts where studio_id = $1`, [s.studioId])).rows[0].n).toBe(0);
    }
  });
  it("the taxed command stores the booked price and the reason, and the audit note as given", async () => {
    const s = await visit();
    const out = await prepare(s, 6000, 8000, "Loyalty discount");
    expect(out.result).toBe("created");
    const row = (await adminQuery(`select reference_amount_cents, adjustment_reason, internal_note from public.payment_charge_attempts where id = $1`,
      [out.attempt_id])).rows[0];
    expect(row).toEqual({ reference_amount_cents: 8000, adjustment_reason: "Loyalty discount", internal_note: "Checkout adjusted." });
  });
  it("the taxed command keeps no reason for an unchanged price", async () => {
    const s = await visit();
    const out = await prepare(s, 8000, 8000, "Loyalty discount");
    expect(out.result).toBe("created");
    expect((await adminQuery(`select adjustment_reason from public.payment_charge_attempts where id = $1`, [out.attempt_id])).rows[0].adjustment_reason).toBeNull();
  });
  it("the direct insert (tax off) is refused for a changed price with a weak or missing reason", async () => {
    for (const reason of [".", "⠀", null]) {
      const s = await visit();
      expect(await sqlstate(insertAttempt(s, 6000, 8000, reason))).toBe("23514");
    }
  });
  it("the direct insert keeps the booked price and a reason in words, and drops a reason for an unchanged price", async () => {
    const changed = await visit();
    expect(await insertAttempt(changed, 6000, 8000, "値引き")).toMatchObject({ reference_amount_cents: 8000, adjustment_reason: "値引き" });
    const unchanged = await visit();
    expect(await insertAttempt(unchanged, 8000, 8000, "Loyalty discount")).toMatchObject({ reference_amount_cents: 8000, adjustment_reason: null });
  });
  it("a reason without a booked price is refused", async () => {
    const s = await visit();
    expect(await sqlstate(insertAttempt(s, 6000, null, "Loyalty discount"))).toBe("23514");
  });
  it("the booked price and the reason never change after the row is written; other updates still work", async () => {
    const s = await visit();
    const row = await insertAttempt(s, 6000, 8000, "Loyalty discount");
    expect(await sqlstate(adminQuery(`update public.payment_charge_attempts set adjustment_reason = 'Other' where id = $1`, [row.id]))).toBe("23514");
    expect(await sqlstate(adminQuery(`update public.payment_charge_attempts set reference_amount_cents = 7000 where id = $1`, [row.id]))).toBe("23514");
    expect(await sqlstate(adminQuery(`update public.payment_charge_attempts set internal_note = 'edited' where id = $1`, [row.id]))).toBe("ok");
  });
  it("the 14-argument command still works for an application that predates 0523", async () => {
    const s = await visit();
    const r = await adminQuery(
      `select * from public.create_taxed_session_charge_attempt($1,$2,$3,$4,$5,$6,'cad',${CARD},${SIGNATURE},'acct_test','cus_test','pm_test',false,null)`,
      [s.studioId, s.clientId, s.appointmentId, s.sessionId, s.practitionerId, 6000]);
    expect(r.rows[0].result).toBe("created");
    expect((await adminQuery(`select reference_amount_cents, adjustment_reason from public.payment_charge_attempts where id = $1`, [r.rows[0].attempt_id])).rows[0])
      .toEqual({ reference_amount_cents: null, adjustment_reason: null });
  });
  it.each(["no_show_fee", "late_cancellation_fee"])("a %s charge attempt cannot carry a booked price or a reason", async (chargeReason) => {
    const fee = (s: PaymentScenario, reference: number | null, reason: string | null) =>
      adminQuery(
        `insert into public.payment_charge_attempts (studio_id, charge_reason, client_id, appointment_id, created_by_practitioner_id,
           amount_cents, currency, status, client_payment_method_id, card_authorization_signature_id, stripe_account_id, stripe_livemode,
           reference_amount_cents, adjustment_reason)
         values ($1, $5, $2, $3, $4, 5000, 'cad', 'ready', ${CARD}, ${SIGNATURE}, 'acct_test', false, $6, $7) returning id`,
        [s.studioId, s.clientId, s.appointmentId, s.practitionerId, chargeReason, reference, reason],
      );
    const refused = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string; message?: string }) => `${e.code} ${e.message}`);
    const rule = "23514 Only a session payment carries a booked price and an adjustment reason";
    for (const [reference, reason] of [[8000, null], [null, "Loyalty discount"], [8000, "Loyalty discount"]] as const) {
      const s = await visit();
      expect(await refused(fee(s, reference, reason))).toBe(rule);
      expect((await adminQuery(`select count(*)::int as n from public.payment_charge_attempts where studio_id = $1`, [s.studioId])).rows[0].n).toBe(0);
    }
    const control = await visit();
    expect(await refused(fee(control, null, null))).toBe("ok");
  });
  it("grants: the new command is service_role only and the guards run for nobody", async () => {
    const r = await adminQuery(`
      select role,
        has_function_privilege(role, 'public.create_taxed_session_charge_attempt(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,boolean,text,integer,text)', 'execute') as cmd,
        has_function_privilege(role, 'public.payment_charge_attempts_adjustment_reason_guard()', 'execute') as guard,
        has_function_privilege(role, 'public.payment_charge_attempts_adjustment_reason_immutable()', 'execute') as frozen
        from unnest(array['anon','authenticated','service_role']) as role order by role`);
    expect(r.rows).toEqual([
      { role: "anon", cmd: false, guard: false, frozen: false },
      { role: "authenticated", cmd: false, guard: false, frozen: false },
      { role: "service_role", cmd: true, guard: false, frozen: false },
    ]);
  });
});
