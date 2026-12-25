import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { adminQuery, asUser, closePool } from "./helpers/harness";
import { act, call, claimRow, copay, insure, LINES, on, pay, position, prepare, raw, sent, studio, studios, today, visit, type Studio } from "./helpers/insurance";

vi.mock("server-only", () => ({}));

// One test for each fault the independent review of claims found.
let us: Studio, ca: Studio, usCase: string, caCase: string;
beforeAll(async () => { us = await studio("usd"); ca = await studio("cad"); usCase = await insure(us, { copay_minor: 3000 }); caCase = await insure(ca); }, 60_000);
afterAll(async () => { for (const id of studios) await raw(`delete from public.studios where id = $1`, [id]).catch(() => undefined); await closePool(); });

const money = async (s: Studio, v: string, user = s.ownerUser) => (await asUser(user, (q) => q(`select total, received, open from public.insurance_visit_money($1, array[$2]::uuid[])`, [s.id, v]))).rows[0] ?? null;
const card = (s: Studio, v: string, cents: number, status = "succeeded", x: { bill?: string; refunded?: number } = {}) =>
  raw(`insert into public.payment_charge_attempts (id, studio_id, charge_reason, client_id, appointment_id, session_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, stripe_account_id, stripe_payment_intent_id, charged_at, visit_bill_id, refund_status, refund_amount_cents)
       values ($1,$2,'session_payment',$3,$4,(select id from public.sessions where appointment_id = $4),$5,$6,$7,$8,true,'acct_synthetic1234567',$9,now(),$10,$11,$12)`, [randomUUID(), s.id, s.client, v, s.owner, cents, s.currency, status, `pi_synthetic_${randomUUID()}`, x.bill ?? null, x.refunded ? "succeeded" : null, x.refunded ?? null]);
const external = async (id: string) => (await adminQuery(`select external_payment_id as id from public.insurance_payments where id = $1`, [id])).rows[0].id as string;
const reverse = (s: Studio, id: string) => call<string>(s.ownerUser, "insurance_reverse_payment", { p_studio_id: s.id, p_payment_id: id, p_reason: "The insurer took it back" });
const waiting = async (s: Studio, v: string) => (await asUser(s.ownerUser, (q) => q(`select * from public.insurance_waiting_visits($1, array[$2]::uuid[])`, [s.id, v]))).rows.length === 1;
const list = (s: Studio, id: string, claims: string[]) => call<string>(s.ownerUser, "insurance_make_batch", { p_studio_id: s.id, p_id: id, p_claims: claims, p_data: { from: on(-60), to: today } });
const ready = async (s: Studio, v: string, k: string) => { const { claim_id } = await prepare(s, v, k); expect((await act(s, claim_id, "ready")).result).toBe("saved"); return claim_id; };

describe("the insurer's money and the client's own records", () => {
  it("1: a payment from an insurer is never the client's receipt, and the client's copay still is", async () => {
    const v = await visit(us, on(-1)), c = await sent(us, v, usCase), id = randomUUID();
    await copay(us, v, 3000);
    await pay(us, c, { id, paid: 15000, off: 2000 });
    const { rows } = await adminQuery(`select method, amount_cents from public.list_client_payment_receipts($1, $2)`, [us.id, us.client]);
    expect(rows).toEqual([{ method: "paid_cash", amount_cents: 3000 }]);
    expect((await adminQuery(`select public.payment_receipt_eligible($1, 'visit_external_payment', $2) as ok`, [us.id, await external(id)])).rows[0].ok).toBe(false);
    expect((await call<{ result: string }>(us.ownerUser, "issue_payment_receipt", { p_studio_id: us.id, p_source: "visit_external_payment", p_payment_id: await external(id) })).result).toBe("not_eligible");
  });
  it("2 and 12: a card taken without a bill counts as the client's, and a card only prepared counts as nothing", async () => {
    const v = await visit(us, on(-2)), c = await sent(us, v, usCase);
    await card(us, v, 20000);
    expect(await money(us, v)).toEqual({ total: 20000, received: 20000, open: 0 });
    expect(await pay(us, c, { paid: 15000 })).toEqual({ result: "saved", posted: 0, credit: 15000 });
    const w = await visit(us, on(-2));
    await copay(us, w, 3000);
    const bill = (await adminQuery(`select id from public.visit_bills where appointment_id = $1 and superseded_at is null`, [w])).rows[0].id;
    await card(us, w, 4000, "ready", { bill });
    expect(await money(us, w)).toMatchObject({ total: 20000, received: 3000 });
    const x = await visit(us, on(-2));
    await card(us, x, 20000, "succeeded", { refunded: 5000 });
    expect(await money(us, x)).toEqual({ total: 20000, received: 15000, open: 5000 });
  });
  it("3: a part payment by card without a bill gives a reason the owner can act on", async () => {
    const v = await visit(us, on(-3)), c = await sent(us, v, usCase);
    await card(us, v, 3000);
    expect((await pay(us, c, { paid: 15000 })).result).toBe("card_outside_bill");
  });
  it("4: an insurer's payment can't be refunded or changed from checkout, only taken back on its claim", async () => {
    const v = await visit(us, on(-4)), c = await sent(us, v, usCase), id = randomUUID();
    await copay(us, v, 3000);
    await pay(us, c, { id, paid: 15000, off: 2000 });
    const ext = await external(id);
    await expect(call(us.ownerUser, "request_payment_refund", { p_studio_id: us.id, p_appointment_id: v, p_attempt_id: null, p_external_payment_id: ext, p_amount_cents: 15000, p_kind: "payment_reversal", p_reason: "x", p_submission_id: randomUUID() })).rejects.toThrow(/on its claim/);
    await expect(call(us.ownerUser, "correct_visit_payment", { p_studio_id: us.id, p_appointment_id: v, p_payment_id: ext, p_method: "paid_other_external", p_amount_cents: 0, p_reason: "x", p_submission_id: randomUUID() })).rejects.toThrow(/on its claim/);
    expect(await position(us, v)).toEqual({ total: 18000, kept: 18000, open: 0 });
    expect(await reverse(us, id)).toBe("saved");
    expect(await position(us, v)).toMatchObject({ open: 17000 });
    expect((await adminQuery(`select amount_cents from public.payment_refunds where external_payment_id = $1`, [ext])).rows).toEqual([{ amount_cents: 15000 }]);
  });
  it("5: a visit changed to self-pay after its copay can still take the rest", async () => {
    const v = await visit(us, on(-5));
    await copay(us, v, 3000);
    const { revision } = (await adminQuery(`select revision from public.insurance_visits where appointment_id = $1`, [v])).rows[0];
    expect((await call<{ result: string }>(us.ownerUser, "insurance_set_visit", { p_studio_id: us.id, p_appointment_id: v, p_revision: revision, p_data: { coverage: "self_pay" } })).result).toBe("saved");
    expect((await call<{ result: string }>(us.ownerUser, "record_visit_external_payment", { p_studio_id: us.id, p_appointment_id: v, p_method: "paid_cash", p_amount_cents: 17000, p_submission_id: randomUUID(), p_note: null })).result).toBe("recorded");
    expect(await position(us, v)).toMatchObject({ kept: 20000, open: 0 });
  });
  it("6: the client isn't asked while another insurance still has the claim", async () => {
    const s = await studio("usd"), first = await insure(s), second = await insure(s, { rank: "secondary", details: { member_id: "S2" } });
    const v = await visit(s, on(-1)), a = await sent(s, v, first), b = await sent(s, v, second);
    await pay(s, a, { paid: 12000, share: 8000 });
    expect(await waiting(s, v)).toBe(true);
    await act(s, b, "denied", { reason: "Not covered" });
    expect(await waiting(s, v)).toBe(false);
  });
  it("7: taking one payment back keeps the tax that another payment's write-off removed", async () => {
    const v = await visit(ca, on(-1)), c = await sent(ca, v, caCase), tax = randomUUID(), one = randomUUID(), two = randomUUID();
    await raw(`insert into public.studio_tax_settings (id, studio_id, version, created_by_kind, created_by_practitioner_id) values ($1,$2,1,'owner',$3)`, [tax, ca.id, ca.owner]);
    await raw(`insert into public.visit_bills (id, studio_id, appointment_id, currency, total_cents, subtotal_cents, tax_cents, tax_settings_id, tax_date, created_by_practitioner_id) values ($1,$2,$3,'cad',22600,20000,2600,$4,$5,$6)`, [randomUUID(), ca.id, v, tax, on(-1), ca.owner]);
    const bill = async () => (await adminQuery(`select total_cents as total, tax_cents as tax, subtotal_cents as before from public.visit_bills where appointment_id = $1 and superseded_at is null`, [v])).rows[0];
    expect((await pay(ca, c, { id: one, paid: 10000, off: 5650 })).result).toBe("saved");
    expect(await bill()).toEqual({ total: 16950, tax: 1950, before: 15000 });
    expect((await pay(ca, c, { id: two, paid: 1000 })).result).toBe("saved");
    expect(await reverse(ca, two)).toBe("saved");
    expect(await bill()).toEqual({ total: 16950, tax: 1950, before: 15000 });
    expect(await reverse(ca, one)).toBe("saved");
    expect(await bill()).toEqual({ total: 22600, tax: 2600, before: 20000 });
    await raw(`delete from public.studio_tax_settings where id = $1`, [tax]);
  });
  it("11: a claim charges what the visit was billed at, and the full price again after a write-off", async () => {
    const s = await studio("usd"), k = await insure(s), other = await insure(s, { rank: "secondary", details: { member_id: "S2" } }), v = await visit(s, on(-1));
    await call(s.ownerUser, "ensure_visit_bill", { p_studio_id: s.id, p_appointment_id: v, p_final_cents: 15000, p_fee_adjustment_reason: "Agreed discount", p_livemode: true });
    const c = await sent(s, v, k);
    expect((await claimRow(c)).charge_minor).toBe(15000);
    await pay(s, c, { paid: 10000, off: 5000 });
    expect((await claimRow((await prepare(s, v, other)).claim_id)).charge_minor).toBe(15000);
  });
  it("the copay on file is known before the visit has a bill, and only where insurance answers", async () => {
    const v = await visit(us, on(-6)), plain = await studio("cad"), w = await visit(plain, on(-1));
    const at = async (s: Studio, x: string) => (await adminQuery(`select covered, copay_cents from public.insurance_visit_copay($1,$2)`, [s.id, x])).rows[0];
    expect(await at(us, v)).toEqual({ covered: true, copay_cents: 3000 });
    expect(await at(plain, w)).toEqual({ covered: false, copay_cents: null });
  });
});

describe("repeats, lists and closed claims", () => {
  it("8: a repeat with the same details is harmless, and one with other details says so", async () => {
    const v = await visit(us, on(-7)), c = await sent(us, v, usCase), id = randomUUID();
    expect((await pay(us, c, { id, paid: 10000, ref: "N1" })).result).toBe("saved");
    expect((await pay(us, c, { id, paid: 10000, ref: "N1" })).result).toBe("saved");
    expect((await pay(us, c, { id, paid: 10000, off: 2000, ref: "N1" })).result).toBe("request_changed");
    const { claim_id } = await prepare(us, await visit(us, on(-7)), usCase), request = randomUUID();
    expect((await act(us, claim_id, "edited", { lines: LINES, charge_minor: 20000 }, { request })).result).toBe("saved");
    expect((await act(us, claim_id, "edited", { lines: LINES, charge_minor: 20000 }, { request })).result).toBe("saved");
    expect((await act(us, claim_id, "edited", { lines: LINES, charge_minor: 9900 }, { request })).result).toBe("request_changed");
  });
  it("9: a claim is on one list at a time, and leaves it when it is edited or closed", async () => {
    const [a, b] = [await ready(us, await visit(us, on(-8)), usCase), await ready(us, await visit(us, on(-9)), usCase)], first = randomUUID(), second = randomUUID();
    expect(await list(us, first, [a, b])).toBe("saved");
    expect(await list(us, second, [a, b])).toBe("changed");
    await act(us, a, "edited", { lines: LINES, charge_minor: 19000 });
    await act(us, a, "ready");
    expect(await list(us, second, [a])).toBe("saved");
    await act(us, b, "closed", { reason: "Not needed" });
    expect((await adminQuery(`select batch_id from public.insurance_claims where id = $1`, [b])).rows[0].batch_id).toBeNull();
  });
  it("14: another studio's payment id tells nothing", async () => {
    const id = randomUUID();
    await pay(us, await sent(us, await visit(us, on(-10)), usCase), { id, paid: 15000 });
    expect(await pay(ca, await sent(ca, await visit(ca, on(-10)), caCase), { id, paid: 15000 })).toEqual({ result: "invalid", posted: null, credit: null });
  });
  it("16: a closed denial opens again as a denial, with its reason, and not onto other insurance", async () => {
    const s = await studio("usd"), k = await insure(s), v = await visit(s, on(-1)), c = await sent(s, v, k);
    await act(s, c, "denied", { reason: "Not covered" });
    await act(s, c, "closed", { reason: "Settled another way" });
    await act(s, c, "reopened");
    expect(await claimRow(c)).toMatchObject({ status: "denied", reason: "Not covered" });
    await act(s, c, "closed", { reason: "Wrong insurance" });
    const other = await insure(s, { rank: "secondary", details: { member_id: "S2" } }), { revision } = (await adminQuery(`select revision from public.insurance_visits where appointment_id = $1`, [v])).rows[0];
    expect((await call<{ result: string }>(s.ownerUser, "insurance_set_visit", { p_studio_id: s.id, p_appointment_id: v, p_revision: revision, p_data: { coverage: "insurance", case_id: other } })).result).toBe("saved");
    expect((await act(s, c, "reopened")).result).toBe("self_pay_visit");
  });
  it("a denial after an answer ends the share the client was told about", async () => {
    const v = await visit(us, on(-11)), c = await sent(us, v, usCase);
    await pay(us, c, { paid: 10000, share: 5000 });
    await act(us, c, "denied", { reason: "They reviewed it again" });
    expect((await claimRow(c)).client_minor).toBeNull();
  });
  it("only the owner reads what a visit came to", async () => {
    const v = await visit(us, on(-12));
    await copay(us, v, 3000);
    expect(await money(us, v)).toEqual({ total: 20000, received: 3000, open: 17000 });
    expect(await money(us, v, us.dovUser)).toBeNull();
    expect(await money(us, v, ca.ownerUser)).toBeNull();
  });
});
