import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, userQuery, verifyAuthUser } from "./helpers/harness";

// Terms, section 8: after a cancellation or seven unpaid days a studio can still view and edit its records and chart visits
// booked before. Everything here runs as the signed-in owner through the commands the app calls.
afterAll(closePool);

async function studioWithRecords() {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','Pause test','Owner','US') as a", [user])).rows[0].a.id as string;
  const ids = { customer: "cus_" + user, subscription: "sub_" + user };
  await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now())",
    ["evt_" + user, attempt, user, ids.customer, ids.subscription, "in_" + user]);
  const owner = (await adminQuery("select id, studio_id from public.practitioners where user_id=$1", [user])).rows[0];
  const client = async (name: string) =>
    (await adminQuery("insert into public.clients(studio_id,name) values($1,$2) returning id", [owner.studio_id, name])).rows[0].id as string;
  const booked = await client("Booked before");
  const visit = (await adminQuery(
    "insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes,created_at) " +
    "values($1,$2,$3,date_trunc('hour',now())+interval '2 days',date_trunc('hour',now())+interval '2 days 30 minutes',30,now()-interval '20 days') returning id, starts_at, ends_at",
    [owner.studio_id, booked, owner.id])).rows[0];
  return { user, attempt, ...ids, studio: owner.studio_id as string, practitioner: owner.id as string, booked, other: await client("Not booked"), visit };
}
type Studio = Awaited<ReturnType<typeof studioWithRecords>>;

const chart = (s: Studio, client: string, appointment: string | null) =>
  userQuery(s.user, "select * from public.start_session(p_client_id=>$1,p_modality=>'electrolysis',p_appointment_id=>$2,p_coalesce_minutes=>0,p_studio_id=>$3)",
    [client, appointment, s.studio]);

describe.each([
  ["a cancellation", "subscription_canceled", (s: Studio) =>
    adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [s.subscription, s.customer, s.attempt, s.user])],
  ["seven unpaid days", "subscription_payment_required", (s: Studio) =>
    adminQuery("insert into public.hone_renewal_invoices(invoice_id,attempt_id,failed_at) values($1,$2,now()-interval '8 days')", ["in_late_" + s.user, s.attempt])],
] as const)("what stays possible after %s", (_name, refusal, pause) => {
  it("view, edit, move and chart what was there; only a new booking and a new chart are refused", async () => {
    const s = await studioWithRecords();
    await pause(s);
    await expect(chart(s, s.other, null)).rejects.toThrow(refusal);
    await expect(adminQuery("insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes) " +
      "values($1,$2,$3,now()+interval '9 days',now()+interval '9 days 30 minutes',30)", [s.studio, s.other, s.practitioner])).rejects.toThrow(refusal);

    expect((await userQuery(s.user, "select name from public.clients where studio_id=$1 order by name", [s.studio])).rows.map((r) => r.name))
      .toEqual(["Booked before", "Not booked"]);
    expect((await userQuery(s.user, "update public.clients set name='Corrected name' where id=$1", [s.booked])).rowCount).toBe(1);

    const later = new Date(s.visit.starts_at.getTime() + 24 * 3600_000).toISOString();
    const moved = (await adminQuery("select result, appointment_id from public.move_or_reassign_appointment($1,$2,$3,$3,$4,$5,$6,true)",
      [s.visit.id, s.studio, s.practitioner, s.visit.starts_at, s.visit.ends_at, later])).rows[0];
    expect(moved).toEqual({ result: "moved", appointment_id: s.visit.id });

    const session = (await chart(s, s.booked, s.visit.id)).rows[0].session_id as string;
    expect((await userQuery(s.user, "select appointment_id from public.sessions where id=$1", [session])).rows).toEqual([{ appointment_id: s.visit.id }]);
  });
});
