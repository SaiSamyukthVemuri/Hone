// HON-87 (Sam, 6 Dec): no ACCIDENTAL second studio across paid signup, the operator's admin path and webhook
// retries, and no orphaned subscription. Migration 0424. The rules proved here:
//   R1 one signup attempt maps to at most one studio (also paid-studio-signup.db.test.ts);
//   R3 a first paid invoice, under the attempt lock, BINDS to the one studio the operator already made for this
//      owner (owner membership or pending owner invitation) instead of inserting one; when that is not safe
//      (several candidates, a non-US currency, the plan's seats exceeded, or the owner already works elsewhere)
//      it is HELD for the operator with the subscription recorded on the attempt, never dropped and never a studio;
//   R4 an operator resolves a held purchase explicitly: bind to a named studio, provision a SECOND studio, or
//      release it (cancel and refund at Stripe first);
//   R5 a paid self-serve studio is US/usd (6b), and a bound studio with no currency gets US/usd.

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, verifyAuthUser } from "./helpers/harness";

afterAll(closePool);

const applySql = "select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,$8,now()) as result";
const resolveSql = "select public.resolve_held_hone_signup($1,$2,$3,'operator-test') as result";

async function owner(plan: "solo" | "studio" = "solo") {
  const user = randomUUID();
  const email = user + "@example.test";
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,$2,'Test studio','Test owner','US') as a", [user, plan])).rows[0].a;
  expect(attempt.state).toBe("open");
  const n = randomUUID();
  const ids = { event: "evt_" + n, customer: "cus_" + n, subscription: "sub_" + n, invoice: "in_" + n };
  const pay = async (event = ids.event) =>
    (await adminQuery(applySql, [event, attempt.id, user, plan, ids.customer, ids.subscription, ids.invoice, "initial_paid"])).rows[0].result as string;
  const adminStudio = async (opts: { accepted?: boolean; country?: "US" | "CA" } = {}) => {
    const id = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Admin studio',$1,$2) returning id", [email, "s-" + randomUUID()])).rows[0].id as string;
    if (opts.country) {
      const r = (await adminQuery("select out_result from public.set_studio_payment_jurisdiction($1,$2,$3,'operator-test','test',false,'test')", [id, opts.country, opts.country === "US" ? "usd" : "cad"])).rows[0];
      expect(r.out_result).toBe("initialized");
    }
    if (opts.accepted) {
      await adminQuery("insert into public.practitioners(studio_id,user_id,display_name,email,role,active) values($1,$2,'Test owner',$3,'owner',true)", [id, user, email]);
    } else {
      await adminQuery("insert into public.pending_invitations(studio_id,email,role,operator_origin) values($1,$2,'owner',true)", [id, email]);
    }
    return id;
  };
  const row = async () => (await adminQuery("select * from public.hone_signup_attempts where id=$1", [attempt.id])).rows[0];
  const studiosByEmail = async () => (await adminQuery("select count(*)::int as n from public.studios where lower(owner_email)=lower($1)", [email])).rows[0].n as number;
  const jurisdiction = async (studio: string) =>
    (await adminQuery("select payment_country, payment_currency from public.studio_payment_jurisdictions where studio_id=$1", [studio])).rows[0] ?? null;
  const receipts = async () => (await adminQuery("select count(*)::int as n from public.hone_subscription_notices where attempt_id=$1 and kind='receipt'", [attempt.id])).rows[0].n as number;
  return { user, email, attempt, ids, pay, adminStudio, row, studiosByEmail, jurisdiction, receipts };
}

describe("0424: one paid purchase, one studio, no orphaned subscription", () => {
  it("R5: a plain paid signup provisions ONE studio recorded as US/usd", async () => {
    const o = await owner("studio");
    expect(await o.pay()).toBe("provisioned");
    const a = await o.row();
    expect(await o.jurisdiction(a.studio_id)).toEqual({ payment_country: "US", payment_currency: "usd" });
    expect(await o.studiosByEmail()).toBe(1);
  });

  it("R3: Checkout open, operator creates the studio and invites the owner, owner pays: the payment BINDS to that studio", async () => {
    const o = await owner("solo");
    const studio = await o.adminStudio();
    expect(await o.pay()).toBe("bound_existing");
    const a = await o.row();
    expect(a).toMatchObject({ state: "paid", studio_id: studio, customer_id: o.ids.customer, subscription_id: o.ids.subscription });
    expect(await o.studiosByEmail()).toBe(1);
    expect(await o.jurisdiction(studio)).toEqual({ payment_country: "US", payment_currency: "usd" });
    expect(await o.receipts()).toBe(1);
    // Redelivery and a second event for the same invoice change nothing.
    expect(await o.pay()).toBe("duplicate");
    expect(await o.pay("evt_" + randomUUID())).toBe("already_provisioned");
    expect(await o.studiosByEmail()).toBe(1);
    expect(await o.receipts()).toBe(1);
  });

  it("R3: the owner already ACCEPTED the operator's studio: bound to it, still one owner membership", async () => {
    const o = await owner("studio");
    const studio = await o.adminStudio({ accepted: true, country: "US" });
    expect(await o.pay()).toBe("bound_existing");
    expect((await o.row()).studio_id).toBe(studio);
    expect((await adminQuery("select count(*)::int as n from public.practitioners where user_id=$1", [o.user])).rows[0].n).toBe(1);
    expect(await o.studiosByEmail()).toBe(1);
  });

  it("R3: a studio in another currency is HELD: no studio, subscription kept on the attempt, replay stays held", async () => {
    const o = await owner("solo");
    await o.adminStudio({ country: "CA" });
    expect(await o.pay()).toBe("held");
    const a = await o.row();
    expect(a).toMatchObject({ state: "open", studio_id: null, customer_id: o.ids.customer, subscription_id: o.ids.subscription, held_invoice: o.ids.invoice, held_reason: "studio_currency" });
    expect(a.held_at).not.toBeNull();
    expect(await o.studiosByEmail()).toBe(1);
    expect(await o.pay()).toBe("duplicate");
    expect(await o.pay("evt_" + randomUUID())).toBe("held");
    expect(await o.studiosByEmail()).toBe(1);
    expect(await o.receipts()).toBe(0);
  });

  it("R3: two candidate studios are HELD as ambiguous; R4: the operator binds explicitly to one", async () => {
    const o = await owner("studio");
    const first = await o.adminStudio({ accepted: true });
    await o.adminStudio(); // one membership and one pending owner invitation (one pending invitation per email at most)
    expect(await o.pay()).toBe("held");
    expect((await o.row()).held_reason).toBe("ambiguous_studio");
    expect((await adminQuery(resolveSql, [o.attempt.id, "bind", first])).rows[0].result).toBe("bound_existing");
    expect(await o.row()).toMatchObject({ state: "paid", studio_id: first, held_at: null });
    expect(await o.receipts()).toBe(1);
    expect(await o.studiosByEmail()).toBe(2); // the operator made both; the purchase added none
  });

  it("R3: binding Solo to a studio already using more seats is HELD, never a failed (endlessly retried) delivery", async () => {
    const o = await owner("solo");
    const studio = await o.adminStudio({ accepted: true });
    const other = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [other, other + "@example.test"]);
    await verifyAuthUser(other);
    await adminQuery("insert into public.practitioners(studio_id,user_id,display_name,email,role,active) values($1,$2,'Second',$3,'practitioner',true)", [studio, other, other + "@example.test"]);
    expect(await o.pay()).toBe("held");
    expect((await o.row()).held_reason).toBe("seat_limit");
  });

  it("R4: the operator may provision an explicit SECOND studio for a held purchase; it is US/usd", async () => {
    const o = await owner("solo");
    const studio = await o.adminStudio({ country: "CA" });
    expect(await o.pay()).toBe("held");
    expect((await adminQuery(resolveSql, [o.attempt.id, "bind", studio])).rows[0].result).toBe("refused");
    expect((await adminQuery(resolveSql, [o.attempt.id, "new_studio", null])).rows[0].result).toBe("provisioned");
    const a = await o.row();
    expect(a.state).toBe("paid");
    expect(a.studio_id).not.toBe(studio);
    expect(await o.jurisdiction(a.studio_id)).toEqual({ payment_country: "US", payment_currency: "usd" });
    expect(await o.studiosByEmail()).toBe(2);
    expect((await adminQuery(resolveSql, [o.attempt.id, "new_studio", null])).rows[0].result).toBe("refused");
  });

  // Codex P2 on aa756c0dc: once held, a purchase stays held until the operator resolves it, even when the reason for
  // holding it goes away (an invitation revoked, a currency cleared) and a later initial-invoice event arrives, such as a
  // delayed invoice.payment_failed that acceptBillingInvoice classifies as initial_paid once the refetched invoice is paid.
  it("R3: a HELD purchase stays held for every later first-invoice event, even after the hold reason is gone", async () => {
    const o = await owner("solo");
    const elsewhere = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Other studio',$1,$2) returning id", ["other-" + randomUUID() + "@example.test", "s-" + randomUUID()])).rows[0].id;
    await adminQuery("insert into public.pending_invitations(studio_id,email,role,operator_origin) values($1,$2,'practitioner',true)", [elsewhere, o.email]);
    expect(await o.pay()).toBe("held");
    expect((await o.row()).held_reason).toBe("owner_works_elsewhere");
    await adminQuery("update public.pending_invitations set status='revoked' where studio_id=$1 and lower(email)=lower($2)", [elsewhere, o.email]);
    expect(await o.pay("evt_" + randomUUID())).toBe("held");
    expect(await o.pay("evt_" + randomUUID())).toBe("held");
    const a = await o.row();
    expect(a).toMatchObject({ state: "open", studio_id: null, held_reason: "owner_works_elsewhere" });
    expect(a.held_at).not.toBeNull();
    expect((await adminQuery("select count(*)::int as n from public.practitioners where user_id=$1", [o.user])).rows[0].n).toBe(0);
    expect(await o.receipts()).toBe(0);
    // Only the operator's explicit action moves it on.
    expect((await adminQuery(resolveSql, [o.attempt.id, "new_studio", null])).rows[0].result).toBe("provisioned");
    expect(await o.pay("evt_" + randomUUID())).toBe("already_provisioned");
  });

  it("R4: release ends a held purchase with no studio; only a held attempt can be resolved", async () => {
    const o = await owner("solo");
    await o.adminStudio({ country: "CA" });
    expect(await o.pay()).toBe("held");
    expect((await adminQuery(resolveSql, [o.attempt.id, "release", null])).rows[0].result).toBe("released");
    expect((await o.row()).state).toBe("expired");
    const p = await owner("solo");
    expect((await adminQuery(resolveSql, [p.attempt.id, "new_studio", null])).rows[0].result).toBe("refused");
  });

  it("R2 support: the admin precheck sees owned studios and open or paid purchases, case-insensitively", async () => {
    const o = await owner("solo");
    const state = async () => (await adminQuery("select public.hone_owner_signup_state($1) as s", [o.email.toUpperCase()])).rows[0].s;
    expect(await state()).toMatchObject({ owned_studios: 0, open_attempt: true, paid_attempt: false });
    expect(await o.pay()).toBe("provisioned");
    expect(await state()).toMatchObject({ owned_studios: 1, open_attempt: false, paid_attempt: true });
  });

  it("the new commands are service_role only", async () => {
    for (const sig of ["public.resolve_held_hone_signup(uuid,text,uuid,text)", "public.hone_owner_signup_state(text)"]) {
      const rows = (await adminQuery(
        `select r, has_function_privilege(r, '${sig}', 'execute') as ok from unnest(array['anon','authenticated','service_role']) r`,
      )).rows as { r: string; ok: boolean }[];
      expect(Object.fromEntries(rows.map((x) => [x.r, x.ok]))).toEqual({ anon: false, authenticated: false, service_role: true });
    }
  });
});
