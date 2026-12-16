import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, closePool } from "./helpers/harness";
import { dropSynthStudio, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

// 0495: a first visit booked with an existing client's email links to that client only after a verified sign-in.
// Synthetic studio and clients only.
let B: SynthStudio;
let serviceId: string;
let existing: string;
let existingEmail: string;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

function startsAt(daysAhead: number, hour: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
}
type Started = { result: string; client_id: string | null; hold_id: string | null };
const start = (email: string, at = startsAt(3, 12)) =>
  adminQuery(
    `select * from public.start_first_visit_booking($1,$2,null,$3::timestamptz,'Synthetic Returner',$4,'+14165550100',$5,now() + interval '2 hours',null)`,
    [B.studioId, serviceId, at, email, hash64()],
  ).then((r) => r.rows[0] as Started);
const confirm = (s: Started) =>
  adminQuery(`select * from public.confirm_public_booking_hold($1,$2,$3)`, [s.hold_id, s.client_id, hash64()])
    .then((r) => r.rows[0] as { result: string; appointment_id: string | null });
const link = (clientId: string) =>
  adminQuery(`select * from public.link_first_visit_to_verified_client($1,$2)`, [B.studioId, clientId])
    .then((r) => r.rows as Array<{ isolated_client_id: string; result: string }>);
const clientRow = (id: string) =>
  adminQuery(
    `select email, pending_email, first_visit_match_client_id, first_visit_linked_client_id,
            first_visit_linked_at is not null as linked, archived_at is not null as archived
       from public.clients where id = $1`, [id],
  ).then((r) => r.rows[0]);

beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set timezone='UTC', buffer_minutes=0, public_booking_horizon_months=3, booking_steps_v6_enabled=true,
            booking_intake_policy='after_booking' where id=$1`,
    [B.studioId],
  );
  await adminTx(async (q) => {
    await q("select set_config('hone.admission_mode_studio_id', $1, true)", [B.studioId]);
    await q(`update public.studios set new_client_admission_mode = 'open', new_client_admission_mode_set_at = now() where id = $1`, [B.studioId]);
  });
  serviceId = (await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active) values ($1,$2,'Consult',60,0,true) returning id`,
    [randomUUID(), B.studioId],
  )).rows[0].id as string;
  await adminQuery(
    `insert into public.studio_availability_default (id, studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
     select gen_random_uuid(), $1, null, g, true, '09:00', '17:00' from generate_series(0,6) g`,
    [B.studioId],
  );
  existingEmail = `returning-${randomUUID().slice(0, 8)}@example.test`;
  existing = (await adminQuery(`insert into public.clients (studio_id, name, email) values ($1,'Synthetic Returning', $2) returning id`, [B.studioId, existingEmail])).rows[0].id as string;
});
afterEach(async () => {
  if (B) await dropSynthStudio(B);
});
afterAll(closePool);

describe("first-visit match", () => {
  it("records the existing client only when the typed address collides, and a fresh address records none", async () => {
    const collided = await start(existingEmail.toUpperCase());
    expect(await clientRow(collided.client_id!)).toMatchObject({ email: null, pending_email: existingEmail, first_visit_match_client_id: existing, linked: false });
    const fresh = await start(`fresh-${randomUUID().slice(0, 8)}@example.test`, startsAt(4, 12));
    expect(await clientRow(fresh.client_id!)).toMatchObject({ first_visit_match_client_id: null });
  });

  it("refuses a match or link on a client that is not isolated", async () => {
    await expect(adminQuery(`update public.clients set first_visit_match_client_id = $2 where id = $1`, [existing, existing])).rejects.toThrow(/clients_first_visit_link_isolated/);
  });
});

describe("link_first_visit_to_verified_client", () => {
  it("moves a confirmed first visit to the verified client and archives the isolated record", async () => {
    const s = await start(existingEmail);
    const c = await confirm(s);
    expect(c.result).toBe("created");
    expect(await link(existing)).toEqual([{ isolated_client_id: s.client_id, result: "linked" }]);
    const appt = await adminQuery(`select client_id from public.appointments where id = $1`, [c.appointment_id]);
    expect(appt.rows).toEqual([{ client_id: existing }]);
    expect(await clientRow(s.client_id!)).toMatchObject({ first_visit_linked_client_id: existing, linked: true, archived: true });
    const live = await adminQuery(`select count(*)::int as n from public.client_portal_sessions where client_id = $1 and revoked_at is null`, [s.client_id]);
    expect(live.rows[0].n).toBe(0);
    expect(await link(existing)).toEqual([]);
  });

  it("clears the verified client's first-booking state when a booking moves to it", async () => {
    await adminQuery(`update public.clients set awaiting_first_booking = true where id = $1`, [existing]);
    const s = await start(existingEmail);
    await confirm(s);
    expect(await link(existing)).toEqual([{ isolated_client_id: s.client_id, result: "linked" }]);
    const row = await adminQuery(`select awaiting_first_booking from public.clients where id = $1`, [existing]);
    expect(row.rows).toEqual([{ awaiting_first_booking: false }]);
  });

  it("leaves a booking still in progress for a later sign-in", async () => {
    const s = await start(existingEmail);
    expect(await link(existing)).toEqual([{ isolated_client_id: s.client_id, result: "booking_in_progress" }]);
    expect(await clientRow(s.client_id!)).toMatchObject({ linked: false, archived: false });
  });

  it("never moves a first visit that already has clinical records, and leaves it for staff", async () => {
    const s = await start(existingEmail);
    const c = await confirm(s);
    await adminQuery(
      `insert into public.sessions (studio_id, client_id, practitioner_id, modality, started_at) values ($1,$2,$3,'electrolysis',now())`,
      [B.studioId, s.client_id, B.practitionerId],
    );
    expect(await link(existing)).toEqual([{ isolated_client_id: s.client_id, result: "needs_staff" }]);
    expect(await clientRow(s.client_id!)).toMatchObject({ linked: false, archived: false, first_visit_match_client_id: existing });
    const appt = await adminQuery(`select client_id from public.appointments where id = $1`, [c.appointment_id]);
    expect(appt.rows).toEqual([{ client_id: s.client_id }]);
  });

  it("leaves a first visit with a stored payment-provider customer on its isolated client", async () => {
    const s = await start(existingEmail);
    const c = await confirm(s);
    const acct = `acct_fvl_${randomUUID().slice(0, 8)}`;
    await adminQuery(`insert into public.studio_payment_settings (studio_id, stripe_account_id, stripe_livemode) values ($1,$2,false)`, [B.studioId, acct]);
    await adminQuery(
      `insert into public.client_stripe_customers (client_id, studio_id, stripe_account_id, stripe_livemode, stripe_customer_id) values ($1,$2,$3,false,$4)`,
      [s.client_id, B.studioId, acct, `cus_fvl_${randomUUID().slice(0, 8)}`],
    );
    try {
      expect(await link(existing)).toEqual([{ isolated_client_id: s.client_id, result: "needs_staff" }]);
      expect(await clientRow(s.client_id!)).toMatchObject({ linked: false, archived: false });
      const appt = await adminQuery(`select client_id from public.appointments where id = $1`, [c.appointment_id]);
      expect(appt.rows).toEqual([{ client_id: s.client_id }]);
    } finally {
      await adminQuery(`delete from public.client_stripe_customers where client_id = $1`, [s.client_id]);
    }
  });

  it("links a later visit to a client the inline flow created, once that client signs in verified", async () => {
    const email = `inline-${randomUUID().slice(0, 8)}@example.test`;
    const first = await start(email, startsAt(5, 10));
    expect((await confirm(first)).result).toBe("created");
    expect(await clientRow(first.client_id!)).toMatchObject({ email, pending_email: null });
    const later = await start(email, startsAt(6, 10));
    expect(await clientRow(later.client_id!)).toMatchObject({ email: null, pending_email: email, first_visit_match_client_id: first.client_id });
    const c = await confirm(later);
    expect(await link(first.client_id!)).toEqual([{ isolated_client_id: later.client_id, result: "linked" }]);
    const appt = await adminQuery(`select client_id from public.appointments where id = $1`, [c.appointment_id]);
    expect(appt.rows).toEqual([{ client_id: first.client_id }]);
  });

  it("links nothing for another client, an archived client, or a duplicate that only typed the address", async () => {
    const s = await start(existingEmail);
    await confirm(s);
    const stranger = (await adminQuery(`insert into public.clients (studio_id, name, email) values ($1,'Synthetic Stranger', $2) returning id`, [B.studioId, `x-${randomUUID().slice(0, 8)}@example.test`])).rows[0].id as string;
    expect(await link(stranger)).toEqual([]);
    expect(await link(s.client_id!)).toEqual([]);
    await adminQuery(`update public.clients set archived_at = now() where id = $1`, [existing]);
    expect(await link(existing)).toEqual([]);
    expect(await clientRow(s.client_id!)).toMatchObject({ linked: false });
  });

  it("is a service-role command only", async () => {
    const { rows } = await adminQuery(
      `select has_function_privilege('anon', 'public.link_first_visit_to_verified_client(uuid,uuid)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.link_first_visit_to_verified_client(uuid,uuid)', 'execute') as authed,
              has_function_privilege('service_role', 'public.link_first_visit_to_verified_client(uuid,uuid)', 'execute') as service`,
    );
    expect(rows).toEqual([{ anon: false, authed: false, service: true }]);
  });
});
