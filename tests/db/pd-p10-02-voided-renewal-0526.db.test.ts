// PD-P10-02 / QA-P10-03 (Sam, 17 Dec 2026), migration 0526, proved at the database with synthetic studios.
// A renewal invoice Stripe voided stops locking the studio once a LATER renewal is paid. A voided current renewal, an
// uncollectible invoice and a newer unpaid failure still lock. Delayed, duplicate and out-of-order deliveries included.

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { verifyAuthUser, adminQuery, closePool, userQuery } from "./helpers/harness";

afterAll(closePool);

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

async function paidOwner() {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','Void studio','Test owner','US') as a", [user])).rows[0].a.id as string;
  const n = randomUUID();
  const billing = { customer: "cus_" + n, subscription: "sub_" + n };
  expect((await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now()) as r",
    ["evt_" + n, attempt, user, billing.customer, billing.subscription, "in_" + n])).rows[0].r).toBe("provisioned");
  const studio = (await adminQuery("select studio_id from public.hone_signup_attempts where id=$1", [attempt])).rows[0].studio_id as string;
  return { user, attempt, studio, ...billing };
}
type Owner = Awaited<ReturnType<typeof paidOwner>>;

const renewal = async (o: Owner, invoice: string, kind: "renewal_failed" | "renewal_paid", at: string, event = "evt_" + randomUUID()) =>
  (await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,$7,$8::timestamptz) as r",
    [event, o.attempt, o.user, o.customer, o.subscription, invoice, kind, at])).rows[0].r as string;
const voided = async (o: Owner, invoice: string, paidInvoice: string, event = "evt_" + randomUUID()) =>
  (await adminQuery("select public.record_hone_renewal_invoice_voided($1,$2,$3,$4) as r", [o.attempt, invoice, paidInvoice, event])).rows[0].r as string;
const owed = async (o: Owner) =>
  (await adminQuery("select invoice_id from public.read_hone_renewal_invoices_to_reconcile($1) where not paid", [o.attempt])).rows.map((r) => r.invoice_id);
const writtenOff = async (o: Owner, invoice: string) =>
  (await adminQuery("select public.record_hone_renewal_invoice_written_off($1,$2) as r", [o.attempt, invoice])).rows[0].r as string;
const status = async (o: Owner) =>
  (await userQuery(o.user, "select public.my_hone_billing_status($1) as s", [o.studio])).rows[0].s;
let slot = 0;
const book = async (o: Owner) => {
  const practitioner = (await adminQuery("select id from public.practitioners where studio_id=$1 and user_id=$2", [o.studio, o.user])).rows[0].id;
  const client = (await adminQuery("insert into public.clients(studio_id,name) values($1,'Example') returning id", [o.studio])).rows[0].id;
  slot += 1;
  return adminQuery(
    "insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes) " +
      "select $1,$2,$3,s,s+interval '1 hour',60 from (select date_trunc('hour',now())+interval '30 days'+$4::int*interval '2 hours' as s) t returning id",
    [o.studio, client, practitioner, slot],
  );
};
const inv = () => "in_" + randomUUID();

describe("0526: a voided renewal invoice stops locking once a later renewal is paid", () => {
  it("in order: A fails, Stripe voids A, B is paid; recording the void against B lifts the lock and the paused status", async () => {
    const o = await paidOwner();
    const a = inv();
    const b = inv();
    expect(await renewal(o, a, "renewal_failed", ago(9))).toBe("recorded");
    await expect(book(o)).rejects.toThrow("subscription_payment_required");
    expect(await renewal(o, b, "renewal_paid", ago(0))).toBe("recorded");
    await expect(book(o)).rejects.toThrow("subscription_payment_required");
    expect(await owed(o)).toEqual([a]);
    expect(await voided(o, a, b)).toBe("voided");
    expect(await owed(o)).toEqual([]);
    expect((await adminQuery("select voided_by_paid_invoice from public.hone_renewal_invoices where invoice_id=$1", [a])).rows[0].voided_by_paid_invoice).toBe(b);
    expect((await status(o)).status).toBe("active");
    await book(o);
  });

  it("a duplicate record of the same void changes nothing", async () => {
    const o = await paidOwner();
    const a = inv();
    const b = inv();
    await renewal(o, a, "renewal_failed", ago(9));
    await renewal(o, b, "renewal_paid", ago(0));
    expect(await voided(o, a, b, "evt_one")).toBe("voided");
    expect(await voided(o, a, b, "evt_two")).toBe("already_voided");
    expect((await adminQuery("select voided_event_id from public.hone_renewal_invoices where invoice_id=$1", [a])).rows[0].voided_event_id).toBe("evt_one");
  });

  it("a late payment_failed replay for the voided invoice (new event id) does not lock again", async () => {
    const o = await paidOwner();
    const a = inv();
    const b = inv();
    await renewal(o, a, "renewal_failed", ago(9));
    await renewal(o, b, "renewal_paid", ago(0));
    expect(await voided(o, a, b)).toBe("voided");
    expect(await renewal(o, a, "renewal_failed", ago(10))).toBe("recorded");
    expect(await owed(o)).toEqual([]);
    await book(o);
  });

  it("out of order: B's payment is delivered before A's failure; the void still records", async () => {
    const o = await paidOwner();
    const a = inv();
    const b = inv();
    expect(await renewal(o, b, "renewal_paid", ago(0))).toBe("recorded");
    expect(await renewal(o, a, "renewal_failed", ago(9))).toBe("recorded");
    await expect(book(o)).rejects.toThrow("subscription_payment_required");
    expect(await voided(o, a, b)).toBe("voided");
    await book(o);
  });

  it("refuses a void named against an invoice that is not a paid renewal of the attempt", async () => {
    const o = await paidOwner();
    const other = await paidOwner();
    const c = inv();
    await renewal(o, c, "renewal_failed", ago(9));
    const unpaid = inv();
    await renewal(o, unpaid, "renewal_failed", ago(8));
    const elsewhere = inv();
    await renewal(other, elsewhere, "renewal_paid", ago(0));
    expect(await voided(o, c, unpaid)).toBe("no_paid_renewal");
    expect(await voided(o, c, elsewhere)).toBe("no_paid_renewal");
    expect(await voided(o, c, c)).toBe("no_paid_renewal");
    await expect(book(o)).rejects.toThrow("subscription_payment_required");
  });

  it("a newer unpaid failure still locks after an older invoice is voided", async () => {
    const o = await paidOwner();
    const a = inv();
    const b = inv();
    await renewal(o, a, "renewal_failed", ago(40));
    await renewal(o, b, "renewal_paid", ago(30));
    const c = inv();
    await renewal(o, c, "renewal_failed", ago(9));
    expect(await voided(o, a, b)).toBe("voided");
    expect(await owed(o)).toEqual([c]);
    expect((await status(o)).status).toBe("paused");
    await expect(book(o)).rejects.toThrow("subscription_payment_required");
  });

  it("a voided older invoice no longer holds back the newer invoice's warning notice", async () => {
    const o = await paidOwner();
    const a = inv();
    const b = inv();
    await renewal(o, a, "renewal_failed", ago(40));
    await renewal(o, b, "renewal_paid", ago(30));
    await adminQuery("update public.hone_subscription_notices set sent_at=now() where attempt_id=$1", [o.attempt]);
    const c = inv();
    await renewal(o, c, "renewal_failed", ago(1));
    const due = async () => (await adminQuery(
      "select d.kind from public.hone_due_subscription_notices d join public.hone_subscription_notices n on n.id=d.id where n.attempt_id=$1 and d.invoice_id=$2",
      [o.attempt, c])).rows.map((r) => r.kind);
    expect(await due()).toEqual([]);
    expect(await voided(o, a, b)).toBe("voided");
    expect(await due()).toEqual(["warning"]);
  });

  it("refuses a paid invoice, another attempt's invoice and an unknown invoice", async () => {
    const o = await paidOwner();
    const other = await paidOwner();
    const paid = inv();
    await renewal(o, paid, "renewal_paid", ago(0));
    const b = inv();
    await renewal(o, b, "renewal_paid", ago(0));
    expect(await voided(o, paid, b)).toBe("refused");
    const a = inv();
    await renewal(o, a, "renewal_failed", ago(9));
    expect(await voided(other, a, b)).toBe("refused");
    expect(await voided(o, inv(), b)).toBe("not_found");
  });
});

describe("0526: a written-off (uncollectible) renewal invoice", () => {
  it("stays owed and keeps the studio paused; the owner's status says it was written off", async () => {
    const o = await paidOwner();
    const a = inv();
    await renewal(o, a, "renewal_failed", ago(9));
    await renewal(o, inv(), "renewal_paid", ago(0));
    expect(await writtenOff(o, a)).toBe("recorded");
    expect(await writtenOff(o, a)).toBe("already_recorded");
    expect(await owed(o)).toEqual([a]);
    const s = await status(o);
    expect(s.status).toBe("paused");
    expect(s.written_off).toBe(true);
    await expect(book(o)).rejects.toThrow("subscription_payment_required");
  });

  it("an owner who later pays it (a real payment) is unlocked by the ordinary paid event", async () => {
    const o = await paidOwner();
    const a = inv();
    await renewal(o, a, "renewal_failed", ago(9));
    await renewal(o, inv(), "renewal_paid", ago(1));
    await writtenOff(o, a);
    expect(await renewal(o, a, "renewal_paid", ago(0))).toBe("recorded");
    expect(await owed(o)).toEqual([]);
    await book(o);
  });

  it("refuses a paid invoice, another attempt's invoice and an unknown invoice", async () => {
    const o = await paidOwner();
    const other = await paidOwner();
    const paid = inv();
    await renewal(o, paid, "renewal_paid", ago(0));
    expect(await writtenOff(o, paid)).toBe("refused");
    const a = inv();
    await renewal(o, a, "renewal_failed", ago(9));
    expect(await writtenOff(other, a)).toBe("refused");
    expect(await writtenOff(o, inv())).toBe("not_found");
  });
});

describe("0526 grants", () => {
  it("is service-role only", async () => {
    const privileges = async (sig: string) => (await adminQuery(
      "select has_function_privilege('anon',$1::regprocedure,'execute') anon, has_function_privilege('authenticated',$1::regprocedure,'execute') authenticated, has_function_privilege('service_role',$1::regprocedure,'execute') service",
      [sig])).rows[0];
    for (const sig of [
      "public.record_hone_renewal_invoice_voided(uuid,text,text,text)",
      "public.record_hone_renewal_invoice_written_off(uuid,text)",
      "public.read_hone_renewal_invoices_to_reconcile(uuid)",
    ]) {
      expect(await privileges(sig)).toEqual({ anon: false, authenticated: false, service: true });
    }
  });
});
