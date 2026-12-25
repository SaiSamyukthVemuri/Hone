import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { adminQuery, asRole, closePool } from "./helpers/harness";
import { act, call, copay, insure, on, pay, position, raw, sent, studio, studios, visit, type Studio } from "./helpers/insurance";

vi.mock("server-only", () => ({}));

// What the client is asked for on a $200 visit with a $30 copay: the portal's balance, after the visits that wait for the insurer are left out.
let us: Studio, plan: string;
beforeAll(async () => { us = await studio("usd"); plan = await insure(us, { copay_minor: 3000 }); }, 60_000);
afterAll(async () => { for (const id of studios) await raw(`delete from public.studios where id = $1`, [id]).catch(() => undefined); await closePool(); });

const asService = <T,>(fn: Parameters<typeof asRole<T>>[1]) => asRole<T>("service_role", async (q) => { await q(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`); return fn(q); });
type Shown = { appointment_id: string; owed_cents: number | null };
async function asked(v: string): Promise<number> {
  return asService(async (q) => {
    const waiting = new Set((await q(`select w as id from public.insurance_waiting_visits($1, $2::uuid[]) w`, [us.id, [v]])).rows.map((r) => (r as { id: string }).id));
    const row = ((await q(`select appointment_id, owed_cents from public.list_client_part_paid_visits($1, $2)`, [us.id, us.client])).rows as Shown[]).find((r) => r.appointment_id === v);
    return row && !waiting.has(v) ? (row.owed_cents ?? 0) : 0;
  });
}
const copayOf = async (v: string) => asService(async (q) => (await q(`select covered, copay_cents from public.insurance_visit_copay($1, $2)`, [us.id, v])).rows[0] as { covered: boolean; copay_cents: number });
let day = 0;
const paidCopay = async () => { const v = await visit(us, on(-(++day))); expect(await copay(us, v, 3000)).toEqual(["created", "recorded"]); return v; };
const saved = async (r: Promise<{ result: string }>) => expect((await r).result).toBe("saved");

describe("the client is never asked for the insurer's part", () => {
  it("before a claim exists", async () => {
    const v = await paidCopay();
    expect(await copayOf(v)).toEqual({ covered: true, copay_cents: 3000 });
    expect(await asked(v)).toBe(0);
  });
  it("while the claim is sent and waits", async () => { const v = await paidCopay(); await sent(us, v, plan); expect(await asked(v)).toBe(0); });
  it("when the claim is rejected, denied, or corrected and not sent again", async () => {
    const rejected = await paidCopay(), denied = await paidCopay(), corrected = await paidCopay();
    await saved(act(us, await sent(us, rejected, plan), "rejected", { reason: "Synthetic" }));
    await saved(act(us, await sent(us, denied, plan), "denied", { reason: "Synthetic" }));
    await saved(act(us, await sent(us, corrected, plan), "corrected", { reason: "Synthetic" }));
    expect([await asked(rejected), await asked(denied), await asked(corrected)]).toEqual([0, 0, 0]);
  });
  it("when the insurer paid a part and nobody has said who owes the rest", async () => {
    const v = await paidCopay();
    expect(await pay(us, await sent(us, v, plan), { paid: 10000 })).toMatchObject({ result: "saved" });
    expect(await position(us, v)).toEqual({ total: 20000, kept: 13000, open: 7000 });
    expect(await asked(v)).toBe(0);
  });
  it("when the client's share is recorded and already paid, and the rest belongs to nobody yet", async () => {
    const v = await paidCopay();
    expect(await pay(us, await sent(us, v, plan), { paid: 10000, share: 3000 })).toMatchObject({ result: "saved" });
    expect(await asked(v)).toBe(0);
  });
  it("when the client's share is $50 and $30 of it is paid: only $20", async () => {
    const v = await paidCopay();
    expect(await pay(us, await sent(us, v, plan), { paid: 10000, share: 5000 })).toMatchObject({ result: "saved" });
    expect(await asked(v)).toBe(2000);
  });
  it("when the owner says the client pays the whole denied visit, the rest is asked for", async () => {
    const v = await paidCopay(), claim = await sent(us, v, plan);
    await saved(act(us, claim, "denied", { reason: "Synthetic" }));
    await saved(act(us, claim, "client_share", { client_minor: 20000 }));
    expect(await asked(v)).toBe(17000);
  });
});

describe("later corrections", () => {
  it("an insurer payment taken back makes the visit wait again and leaves the client's own payment alone", async () => {
    const v = await paidCopay(), id = randomUUID();
    await pay(us, await sent(us, v, plan), { paid: 15000, off: 2000, share: 3000, id });
    expect(await asked(v)).toBe(0);
    expect(await call(us.ownerUser, "insurance_reverse_payment", { p_studio_id: us.id, p_payment_id: id, p_reason: "Synthetic" })).toBe("saved");
    expect(await position(us, v)).toEqual({ total: 20000, kept: 3000, open: 17000 });
    expect(await asked(v)).toBe(0);
  });
  it("the client's copay handed back does not make the insurer's part theirs", async () => {
    const v = await paidCopay();
    await sent(us, v, plan);
    const own = (await adminQuery(`select id from public.visit_external_payments where appointment_id = $1`, [v])).rows[0].id as string;
    const back = await call<{ result: string; status: string }>(us.ownerUser, "request_payment_refund", { p_studio_id: us.id, p_appointment_id: v, p_attempt_id: null, p_external_payment_id: own, p_amount_cents: 3000, p_kind: "payment_reversal", p_reason: "Synthetic", p_submission_id: randomUUID() });
    expect(back.status).toBe("succeeded");
    expect(await asked(v)).toBe(0);
  });
  it("an insurer's payment can't be refunded to the client", async () => {
    const v = await paidCopay();
    await pay(us, await sent(us, v, plan), { paid: 15000 });
    const theirs = (await adminQuery(`select external_payment_id as id from public.insurance_payments where appointment_id = $1`, [v])).rows[0].id as string;
    const args = { p_studio_id: us.id, p_appointment_id: v, p_attempt_id: null, p_external_payment_id: theirs, p_amount_cents: 15000, p_kind: "payment_reversal", p_reason: "Synthetic", p_submission_id: randomUUID() };
    await call(us.ownerUser, "request_payment_refund", args).catch(() => undefined);
    expect((await adminQuery(`select count(*)::int as n from public.payment_refunds where appointment_id = $1`, [v])).rows[0].n).toBe(0);
  });
});

it("the client's receipts list the copay and never what the insurer paid", async () => {
  const v = await paidCopay();
  await pay(us, await sent(us, v, plan), { paid: 15000, off: 2000, share: 3000 });
  const mine = (await adminQuery(`select id, amount_cents from public.visit_external_payments where appointment_id = $1`, [v])).rows as { id: string; amount_cents: number }[];
  const shown = await asService(async (q) => (await q(`select payment_id, amount_cents from public.list_client_payment_receipts($1, $2)`, [us.id, us.client])).rows as { payment_id: string; amount_cents: number }[]);
  expect(mine).toHaveLength(2);
  expect(shown.filter((r) => mine.some((m) => m.id === r.payment_id)).map((r) => r.amount_cents)).toEqual([3000]);
});
