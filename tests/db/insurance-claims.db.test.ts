import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { draftStatement, openBook, statementLines, type Source } from "@/lib/commissions/book";
import { adminQuery, adminTx, asUser, closePool } from "./helpers/harness";
import { act, call, claimRow, copay, insure, LINES, on, pay, position, prepare, raw, save, sent, studio, studios, today, visit, type Studio } from "./helpers/insurance";

vi.mock("server-only", () => ({}));

let us: Studio, ca: Studio, usCase: string, caCase: string;
beforeAll(async () => { us = await studio("usd", { commissions: true }); ca = await studio("cad"); usCase = await insure(us); caCase = await insure(ca); }, 60_000);
afterAll(async () => { for (const id of studios) await raw(`delete from public.studios where id = $1`, [id]).catch(() => undefined); await closePool(); });

const month = { start: `${today.slice(0, 7)}-01`, end: today };
const source = async (s: Studio) => (await call<Source>(s.ownerUser, "commission_source", { p_studio_id: s.id, p_livemode: true }));
const earned = async (s: Studio, v: string) => openBook(await source(s)).entries.filter((e) => e.visit === v).reduce((n, e) => ({ counted: n.counted + e.qualifying, amount: n.amount + e.amount }), { counted: 0, amount: 0 });
const reverse = (s: Studio, id: string, reason = "The insurer took it back") => call<string>(s.ownerUser, "insurance_reverse_payment", { p_studio_id: s.id, p_payment_id: id, p_reason: reason });
const fortyPercent = async (s: Studio) => {
  expect(await call(s.ownerUser, "save_commission_settings", { p_studio_id: s.id, p_expected_revision: 0, p_enabled: true, p_tracks_from: on(-60), p_period_kind: "month", p_period_anchor: on(-60), p_practitioner_access: false })).toBe("saved");
  await asUser(s.ownerUser, (q) => q(`select public.add_commission_agreement($1,$2,0,$3,null,$4::jsonb,null,$5)`, [s.id, s.dov, on(-60), JSON.stringify([{ id: "all", for: { all: true }, pay: { type: "percent", bps: 4000 } }]), randomUUID()]));
};

describe("the eight payment situations", () => {
  beforeAll(() => fortyPercent(us));

  it("A: $200 with a $30 copay, $150 from the insurer and $20 written off settles at $0, collects $180, and pays 40% of it: $72", async () => {
    const v = await visit(us, today);
    expect(await copay(us, v, 3000)).toEqual(["created", "recorded"]);
    const c = await sent(us, v, usCase);
    expect(await position(us, v)).toEqual({ total: 20000, kept: 3000, open: 17000 });
    expect(await pay(us, c, { paid: 15000, off: 2000, share: 3000 })).toEqual({ result: "saved", posted: 15000, credit: 0 });
    expect(await position(us, v)).toEqual({ total: 18000, kept: 18000, open: 0 });
    expect(await earned(us, v)).toEqual({ counted: 18000, amount: 7200 });
  });

  it("B: an expected $170 is not money: $30 collected, $170 still open, and a sent claim changes neither", async () => {
    const v = await visit(us, on(-1));
    await copay(us, v, 3000);
    const c = await sent(us, v, usCase, { lines: LINES, expected_minor: 17000 });
    expect(await position(us, v)).toEqual({ total: 20000, kept: 3000, open: 17000 });
    expect(await earned(us, v)).toEqual({ counted: 3000, amount: 1200 });
    expect((await claimRow(c)).status).toBe("submitted");
  });

  it("C: $300 with $50 from the client and $150 from the insurer leaves $100 with nobody; it never becomes the client's by itself", async () => {
    const s = await studio("cad", { price: 30000 });
    const k = await insure(s), v = await visit(s, on(-1));
    await copay(s, v, 5000);
    const c = await sent(s, v, k);
    await pay(s, c, { paid: 15000 });
    expect(await position(s, v)).toEqual({ total: 30000, kept: 20000, open: 10000 });
    expect((await claimRow(c)).client_minor).toBeNull();
    expect((await act(s, c, "client_share", { client_minor: 5000 })).result).toBe("saved");
    expect((await claimRow(c)).client_minor).toBe(5000);
  });

  it("D: a denied claim keeps its reason and its record, can be corrected and sent again, and takes nothing from the client", async () => {
    const v = await visit(us, on(-2));
    const c = await sent(us, v, usCase);
    expect((await act(us, c, "denied", {})).result).toBe("reason_needed");
    expect((await act(us, c, "denied", { reason: "Approval number missing" })).result).toBe("saved");
    const before = await claimRow(c);
    const fixed = await act(us, c, "corrected", { reason: "Added the approval number", lines: [{ code: "EX175", text: "Electrolysis", units: "4" }] });
    expect(fixed.result).toBe("saved");
    expect(await claimRow(c)).toMatchObject({ status: "corrected", snapshot: before.snapshot, reason: "Approval number missing" });
    expect(await claimRow(fixed.claim_id)).toMatchObject({ status: "draft", version: 2, root_id: c, replaces_id: c, lines: [{ code: "EX175", text: "Electrolysis", units: "4" }] });
    expect((await act(us, fixed.claim_id, "ready")).result).toBe("saved");
    expect((await act(us, fixed.claim_id, "submitted", { on: today, by: "insurer_site" })).result).toBe("saved");
    expect((await adminQuery(`select count(*)::int as n from public.visit_external_payments where appointment_id = $1`, [v])).rows[0].n).toBe(0);
    expect((await adminQuery(`select count(*)::int as n from public.payment_charge_attempts where appointment_id = $1`, [v])).rows[0].n).toBe(0);
  });

  it("E: a payment corrected after the commission statement closed leaves that statement alone and shows as a change in the next one", async () => {
    const s = await studio("usd", { commissions: true });
    await fortyPercent(s);
    const k = await insure(s), v = await visit(s, on(-1));
    const c = await sent(s, v, k), first = randomUUID();
    await pay(s, c, { paid: 20000, id: first });
    const live = await source(s);
    const draft = draftStatement(live, openBook(live), s.dov, "usd", month);
    expect(draft.due).toBe(8000);
    const closed = (await asUser(s.ownerUser, (q) => q(`select * from public.finalize_commission_statement($1,$2,'usd',$3,$4,true,$5,$6::jsonb,$7)`,
      [s.id, s.dov, month.start, month.end, live.fingerprint, JSON.stringify(statementLines(draft)), randomUUID()]))).rows[0] as { result: string; statement_id: string };
    expect(closed.result).toBe("finalized");
    const kept = JSON.stringify((await source(s)).statements);
    expect(await reverse(s, first)).toBe("saved");
    expect(await pay(s, c, { paid: 15000, ref: "corrected" })).toMatchObject({ result: "saved", posted: 15000, credit: 0 });
    const after = await source(s);
    expect(JSON.stringify(after.statements)).toBe(kept);
    const open = openBook(after).entries.filter((e) => e.visit === v && !e.statement);
    expect(open.reduce((n, e) => n + e.amount, 0)).toBe(-2000);
  });

  it("F: the same payment notice twice makes one payment, whether it is a retry or a second copy", async () => {
    const v = await visit(ca, on(-1)), c = await sent(ca, v, caCase), id = randomUUID();
    expect(await pay(ca, c, { paid: 10000, ref: "EFT 77", id })).toMatchObject({ result: "saved" });
    expect(await pay(ca, c, { paid: 10000, ref: "EFT 77", id })).toMatchObject({ result: "saved" });
    expect(await pay(ca, c, { paid: 10000, ref: " eft 77 " })).toMatchObject({ result: "already_recorded" });
    expect(await position(ca, v)).toMatchObject({ kept: 10000 });
  });

  it("F: two people recording the same notice at once still make one payment", async () => {
    const v = await visit(ca, on(-2)), c = await sent(ca, v, caCase);
    const both = await Promise.all([1, 2, 3].map(() => pay(ca, c, { paid: 10000, ref: "same" })));
    expect(both.map((r) => r.result).sort()).toEqual(["already_recorded", "already_recorded", "saved"]);
    expect(await position(ca, v)).toMatchObject({ kept: 10000 });
  });

  it("G: a visit uses the insurance of its own date, and changing insurance later never moves it", async () => {
    const s = await studio("usd"), old = await insure(s, { starts_on: on(-90) });
    const before = await visit(s, on(-20));
    const next = randomUUID();
    expect((await save(s, s.ownerUser, "case", next, null, { client_id: s.client, payer_id: s.payer, starts_on: on(-10), replaces_id: old, details: { member_id: "NEW" } })).result).toBe("saved");
    const after = await visit(s, on(-3));
    expect((await prepare(s, before, next)).result).toBe("self_pay_visit");
    const c1 = await prepare(s, before, old), c2 = await prepare(s, after, next);
    expect((await claimRow(c1.claim_id)).snapshot).toMatchObject({ insurance: { member_id: "M1" } });
    expect((await claimRow(c2.claim_id)).snapshot).toMatchObject({ insurance: { member_id: "NEW" } });
  });

  it("H: what an insurer pays above the open amount is credit to look at, not income", async () => {
    const v = await visit(us, on(-3));
    await copay(us, v, 3000);
    const c = await sent(us, v, usCase), id = randomUUID();
    expect(await pay(us, c, { paid: 20000, id })).toEqual({ result: "saved", posted: 17000, credit: 3000 });
    expect(await position(us, v)).toEqual({ total: 20000, kept: 20000, open: 0 });
    expect((await earned(us, v)).counted).toBe(20000);
    expect(await call(us.ownerUser, "insurance_review_credit", { p_studio_id: us.id, p_payment_id: id, p_note: "Sent back by cheque" })).toBe("saved");
    expect(await call(us.ownerUser, "insurance_review_credit", { p_studio_id: us.id, p_payment_id: id, p_note: "Again" })).toBe("not_found");
  });
});

describe("money taken back", () => {
  it("restores what the visit owes, so the client or the insurer can pay it, and undoes the write-off", async () => {
    const v = await visit(ca, on(-4)), c = await sent(ca, v, caCase), id = randomUUID();
    await pay(ca, c, { paid: 15000, off: 2000, id });
    expect(await position(ca, v)).toEqual({ total: 18000, kept: 15000, open: 3000 });
    expect(await reverse(ca, id)).toBe("saved");
    expect(await reverse(ca, id)).toBe("saved");
    expect(await position(ca, v)).toEqual({ total: 20000, kept: 0, open: 20000 });
    expect((await claimRow(c)).status).toBe("pending");
    expect((await call<{ result: string }>(ca.ownerUser, "record_visit_external_payment", { p_studio_id: ca.id, p_appointment_id: v, p_method: "paid_e_transfer", p_amount_cents: 20000, p_submission_id: randomUUID(), p_note: null })).result).toBe("recorded");
  });
  it("two payments for one claim add up, and each can be taken back alone", async () => {
    const v = await visit(ca, on(-5)), c = await sent(ca, v, caCase), one = randomUUID();
    await pay(ca, c, { paid: 6000, id: one });
    await pay(ca, c, { paid: 4000 });
    expect(await position(ca, v)).toEqual({ total: 20000, kept: 10000, open: 10000 });
    await reverse(ca, one);
    expect(await position(ca, v)).toEqual({ total: 20000, kept: 4000, open: 16000 });
    expect((await claimRow(c)).status).toBe("answered");
  });
  it("a write-off larger than what is open is refused, and nothing is recorded", async () => {
    const v = await visit(ca, on(-6)), c = await sent(ca, v, caCase);
    expect((await pay(ca, c, { paid: 0, off: 20001 })).result).toBe("written_off_too_much");
    expect((await adminQuery(`select 1 from public.insurance_payments where claim_id = $1`, [c])).rowCount).toBe(0);
  });
  it("a second insurance pays what the first left", async () => {
    const s = await studio("usd"), first = await insure(s), second = await insure(s, { rank: "secondary", details: { member_id: "S2" } });
    const v = await visit(s, on(-1)), a = await sent(s, v, first), b = await sent(s, v, second);
    await pay(s, a, { paid: 12000 });
    expect(await pay(s, b, { paid: 9000 })).toEqual({ result: "saved", posted: 8000, credit: 1000 });
    expect(await position(s, v)).toEqual({ total: 20000, kept: 20000, open: 0 });
  });
  it("a visit the client already paid in full keeps the insurer's payment as credit", async () => {
    const v = await visit(ca, on(-7));
    await raw(`insert into public.appointment_settlements (id, studio_id, appointment_id, method, amount_cents, quoted_amount_cents, currency, recorded_by_practitioner_id, recorded_at) values ($1,$2,$3,'paid_cash',20000,20000,'cad',$4,now())`, [randomUUID(), ca.id, v, ca.owner]);
    const c = await sent(ca, v, caCase);
    expect(await pay(ca, c, { paid: 15000 })).toEqual({ result: "saved", posted: 0, credit: 15000 });
  });
});

describe("a claim's steps", () => {
  it("lists what is missing, by country, and cannot go until it is filled in", async () => {
    const s = await studio("usd");
    await raw(`update public.clients set date_of_birth = null, address = null where id = $1`, [s.client]);
    const k = await insure(s, { diagnoses: [], details: {} }), v = await visit(s, on(-1), { done: false });
    const c = (await prepare(s, v, k, {})).claim_id;
    expect((await claimRow(c)).missing).toEqual(["chart", "member_id", "birth_date", "address", "diagnosis", "codes"]);
    expect((await act(s, c, "ready")).result).toBe("incomplete");
    expect((await act(s, c, "submitted", { on: today })).result).toBe("wrong_step");
    const c2 = (await prepare(ca, await visit(ca, on(-8)), caCase)).claim_id;
    expect((await claimRow(c2)).missing).toEqual([]);
  });
  it("one visit has one live claim for one insurance, however often it is prepared", async () => {
    const v = await visit(ca, on(-9));
    const made = await Promise.all([1, 2, 3].map(() => prepare(ca, v, caCase)));
    expect(new Set(made.map((m) => m.claim_id)).size).toBe(1);
  });
  it("refuses an unfinished visit, a self-pay visit and an outdated page", async () => {
    expect((await prepare(ca, await visit(ca, on(2), { status: "confirmed" }), caCase)).result).toBe("visit_not_finished");
    const v = await visit(ca, on(-10));
    expect((await call<{ result: string }>(ca.ownerUser, "insurance_set_visit", { p_studio_id: ca.id, p_appointment_id: v, p_revision: null, p_data: { coverage: "self_pay" } })).result).toBe("saved");
    expect((await prepare(ca, v, caCase)).result).toBe("self_pay_visit");
    const c = (await prepare(ca, await visit(ca, on(-11)), caCase)).claim_id;
    const seen = (await claimRow(c)).revision;
    expect((await act(ca, c, "ready", {}, { revision: seen })).result).toBe("saved");
    expect((await act(ca, c, "edited", { charge_minor: 1 }, { revision: seen })).result).toBe("changed");
  });
  it("a repeated press does one step", async () => {
    const c = (await prepare(ca, await visit(ca, on(-12)), caCase)).claim_id, request = randomUUID();
    expect((await act(ca, c, "ready", {}, { request })).result).toBe("saved");
    expect((await act(ca, c, "ready", {}, { request })).result).toBe("saved");
    expect((await adminQuery(`select action from public.insurance_claim_events where claim_id = $1 order by id`, [c])).rows.map((r) => r.action)).toEqual(["prepared", "ready"]);
  });
  it("month end: a list holds only ready claims, records being sent once, and marks each claim sent", async () => {
    const c = (await prepare(ca, await visit(ca, on(-13)), caCase)).claim_id, d = (await prepare(ca, await visit(ca, on(-14)), caCase)).claim_id, id = randomUUID();
    await act(ca, c, "ready");
    const make = (claims: string[], b = id) => asUser(ca.ownerUser, async (q) => (await q(`select public.insurance_make_batch($1,$2,$3::uuid[],$4::jsonb) as r`, [ca.id, b, claims, JSON.stringify({ from: on(-30), to: today })])).rows[0].r);
    expect(await make([c, d])).toBe("changed");
    expect(await make([c])).toBe("saved");
    expect((await claimRow(c)).status).toBe("ready");
    const send = () => call(ca.ownerUser, "insurance_batch_sent", { p_studio_id: ca.id, p_id: id, p_request_id: randomUUID(), p_data: { on: today, by: "office_ally", reference: "UP-1" } });
    expect(await send()).toBe("saved");
    expect(await send()).toBe("saved");
    expect(await claimRow(c)).toMatchObject({ status: "submitted", submitted_by: "office_ally", reference: "UP-1" });
    expect((await adminQuery(`select count(*)::int as n from public.insurance_claim_events where claim_id = $1 and action = 'submitted'`, [c])).rows[0].n).toBe(1);
  });
});

describe("who can use it", () => {
  it("only the owner of the studio reads or changes claims", async () => {
    const v = await visit(ca, on(-15)), c = await sent(ca, v, caCase);
    for (const u of [ca.dovUser, us.ownerUser]) {
      expect((await prepare(ca, v, caCase, {}, randomUUID(), u)).result).toBe("not_authorized");
      expect((await act(ca, c, "denied", { reason: "x" }, { user: u })).result).toBe("not_authorized");
      expect((await pay(ca, c, { paid: 100, user: u })).result).toBe("not_authorized");
      for (const t of ["insurance_claims", "insurance_claim_events", "insurance_payments", "insurance_batches"]) expect((await asUser(u, (q) => q(`select 1 from public.${t} where studio_id = $1`, [ca.id]))).rowCount).toBe(0);
    }
  });
  it("a visit of a studio without insurance keeps the ordinary rule, and an insured visit opens a bill without split payments", async () => {
    const s = await studio("cad"), v = await visit(s, on(-1));
    const open = () => call<{ result: string }>(s.ownerUser, "ensure_visit_bill", { p_studio_id: s.id, p_appointment_id: v, p_final_cents: null, p_fee_adjustment_reason: null, p_livemode: true });
    expect((await open()).result).toBe("split_payments_off");
    await insure(s);
    expect((await open()).result).toBe("created");
    expect((await adminQuery(`select coverage from public.insurance_visits where appointment_id = $1`, [v])).rows).toEqual([{ coverage: "insurance" }]);
  });
  it("a recorded amount is never edited", async () => {
    const c = await sent(ca, await visit(ca, on(-16)), caCase), id = randomUUID();
    await pay(ca, c, { paid: 100, id });
    await expect(adminQuery(`update public.insurance_payments set paid_minor = 5, posted_minor = 5 where id = $1`, [id])).rejects.toThrow(/never edited/);
  });
});

describe("0671: undo", () => {
  const inTransaction = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
  const NOW = `select (select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'insurance%') as commands,
    (select count(*)::int from pg_tables where schemaname = 'public' and tablename like 'insurance%') as tables,
    (select count(*)::int from pg_trigger where tgname = 'visit_bills_keep_insurance') as triggers,
    md5(pg_get_functiondef('public.ensure_visit_bill(uuid,uuid,integer,text,boolean)'::regprocedure)) as opens, md5(pg_get_functiondef('public.visit_takes_bill_payments(uuid,uuid)'::regprocedure)) as takes`;
  it("refuses while claims exist, keeps every recorded payment when told to go on, and applies again to the same state", async () => {
    const undone = new Error("undone");
    await expect(adminTx(async (q) => {
      const before = (await q(NOW)).rows[0], money = `select count(*)::int as n, coalesce(sum(amount_cents), 0)::int as cents from public.visit_external_payments`;
      const paid = (await q(money)).rows[0];
      expect(paid.n).toBeGreaterThan(0);
      await q(inTransaction("supabase/rollbacks/0673_insurance_claim_keeps_visit_finished.down.sql"));
      await q(inTransaction("supabase/rollbacks/0672_insurance_open_claims.down.sql"));
      await q("savepoint a");
      await expect(q(inTransaction("supabase/rollbacks/0671_insurance_claims.down.sql"))).rejects.toThrow(/insurance claims exist/);
      await q("rollback to savepoint a");
      await q("set local hone.insurance_rollback_confirmed = 'yes'");
      await q(inTransaction("supabase/rollbacks/0671_insurance_claims.down.sql"));
      expect((await q(NOW)).rows[0]).toMatchObject({ tables: 9, triggers: 0 });
      expect((await q(money)).rows[0]).toEqual(paid);
      expect((await q(`select prosrc like '%platform_rollout_enabled_for(''split_payments''%' as old from pg_proc where proname = 'ensure_visit_bill'`)).rows).toEqual([{ old: true }]);
      await q(inTransaction("supabase/migrations/0671_insurance_claims.sql"));
      await q(inTransaction("supabase/migrations/0672_insurance_open_claims.sql"));
      await q(inTransaction("supabase/migrations/0673_insurance_claim_keeps_visit_finished.sql"));
      expect((await q(NOW)).rows[0]).toEqual(before);
      throw undone;
    })).rejects.toBe(undone);
  });
});
