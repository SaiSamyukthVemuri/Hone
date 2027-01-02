import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, closePool, seedMember, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario } from "./helpers/payment-seed";
import { useTaxPilot } from "./helpers/tax-pilot";

const token = () => (randomUUID() + randomUUID()).replaceAll("-", "");
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const noon = (offset: number) => day(offset) + "T12:00:00.000Z";

async function createStaffService(s: SeededStudio, name: string, modality = "electrolysis"): Promise<string> {
  const { rows } = await userQuery(s.userId,
    `insert into public.services (studio_id, name, default_duration_minutes, price_cents, modality, active, staff_booking)
     values ($1, $2, 30, 8500, $3, false, 'enabled') returning id, active, staff_booking`,
    [s.studioId, name, modality]);
  expect(rows[0]).toMatchObject({ active: false, staff_booking: "enabled" });
  return rows[0].id;
}

async function book(s: SeededStudio, serviceId: string, at: string) {
  const { rows } = await adminQuery(
    `select * from public.create_internal_appointment_v2($1,$2,$2,$3,$4,$5,$6,null,null,false)`,
    [s.studioId, s.practitionerId, s.clientId, serviceId, at, token()]);
  return rows[0];
}

describe("Staff only services", () => {
  let s: SeededStudio;
  let consultation: string;
  let visible: string;
  beforeAll(async () => {
    s = await seedStudio("staff-services");
    await adminTx(async (q) => {
      await q("select set_config('hone.admission_mode_studio_id', $1, true)", [s.studioId]);
      await q(`update public.studios set timezone='UTC', buffer_minutes=0, public_booking_horizon_months=3,
                public_practitioner_choice_enabled=true, booking_steps_v6_enabled=true,
                new_client_admission_mode='open', new_client_admission_mode_set_at=now() where id=$1`, [s.studioId]);
    });
    await adminQuery(`insert into public.studio_availability_default (studio_id, day_of_week, is_open, open_time, close_time)
       select $1, d, true, '09:00', '17:00' from generate_series(0,6) d`, [s.studioId]);
    visible = (await adminQuery(`insert into public.services (studio_id, name, default_duration_minutes, modality, active)
       values ($1, 'Public consultation', 30, 'consultation', true) returning id`, [s.studioId])).rows[0].id;
    consultation = await createStaffService(s, "Private consultation", "consultation");
  });
  afterAll(closePool);

  it("keeps the consultation out of public practitioner options, waitlist eligibility and direct booking", async () => {
    const options = (id: string) => adminQuery(
      "select practitioner_id from public.public_booking_practitioner_options_for_service($1,$2)", [s.studioId, id]);
    expect((await options(visible)).rows).toEqual([{ practitioner_id: s.practitionerId }]);
    expect((await options(consultation)).rows).toEqual([]);
    const eligible = await adminQuery(
      `select id from public.services where studio_id=$1 and id in ($2,$3)
       and public.service_is_bookable_by_new_client(active, modality, name)`, [s.studioId, consultation, visible]);
    expect(eligible.rows).toEqual([{ id: visible }]);

    const direct = async (id: string, practitioner: string | null) =>
      (await adminQuery(`select * from public.create_public_appointment_v2($1,$2,$3,$4,$5,null,null,$6)`,
        [s.studioId, s.clientId, id, noon(3), token(), practitioner])).rows[0];
    for (const practitioner of [null, s.practitionerId]) {
      expect(await direct(consultation, practitioner)).toMatchObject({ result: "invalid_service", appointment_id: null });
    }
    expect((await direct(visible, s.practitionerId)).result).toBe("created");
  });

  it("refuses a portal hold, new-client booking and first-visit signup without creating a client", async () => {
    const hold = await adminQuery("select * from public.create_public_booking_hold($1,$2,$3,$4,null)",
      [s.studioId, s.clientId, consultation, noon(4)]);
    expect(hold.rows[0]).toMatchObject({ result: "invalid_service", hold_id: null });
    const email = randomUUID() + "@example.test";
    const newClient = await adminQuery(
      `select * from public.create_public_appointment_for_new_client_v2(
         $1,null,'New visitor',$2,null,null,$3,$4,$5,false,null,null,null,$6)`,
      [s.studioId, email, consultation, noon(4), token(), s.practitionerId]);
    expect(newClient.rows[0]).toMatchObject({ result: "invalid_service", client_id: null, appointment_id: null });
    const first = await adminQuery(
      `select * from public.start_first_visit_booking($1,$2,null,$3,'Test visitor',$4,'+14165550100',$5,now()+interval '2 hours',null)`,
      [s.studioId, consultation, noon(4), email, token()]);
    expect(first.rows[0]).toMatchObject({ result: "invalid_service", client_id: null, hold_id: null });
    expect((await adminQuery("select id from public.clients where studio_id=$1 and email=$2", [s.studioId, email])).rows).toEqual([]);
  });

  it("refuses a waitlist invitation for the service and leaves the person waiting", async () => {
    const round = await adminQuery("select * from public.open_new_client_waitlist_admission_round($1,$2,5)", [s.studioId, s.userId]);
    expect(round.rows[0].result).toBe("opened");
    const joined = await adminQuery("select * from public.create_practitioner_waitlist_entry($1,$2,'Prospect',$3,null,null)",
      [s.studioId, s.userId, randomUUID() + "@example.test"]);
    const entry = joined.rows[0].entry_id;
    const invite = async (serviceId: string) => (await adminQuery(
      "select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,null,72,1000)",
      [s.studioId, s.userId, entry, serviceId, day(1), day(30)])).rows[0];
    expect(await invite(consultation)).toMatchObject({ result: "invalid_service", invitation_id: null, raw_token: null });
    expect((await adminQuery("select status from public.new_client_waitlist_entries where id=$1", [entry])).rows).toEqual([{ status: "waiting" }]);
    expect((await invite(visible)).result).toBe("admitted");
  });

  it("blocks publication by stale Show controls and direct updates, even while archived", async () => {
    const id = await createStaffService(s, "Staff treatment");
    for (const state of ["enabled", "archived"]) {
      await userQuery(s.userId, "update public.services set staff_booking=$2 where id=$1", [id, state]);
      await expect(userQuery(s.userId, "select public.show_studio_service($1,$2)", [s.studioId, id]))
        .rejects.toMatchObject({ code: "23514" });
      await expect(userQuery(s.userId, "update public.services set active=true where id=$1", [id]))
        .rejects.toMatchObject({ code: "23514" });
      await expect(userQuery(s.userId, "update public.services set staff_booking=null where id=$1", [id]))
        .rejects.toMatchObject({ code: "23514" });
    }
    expect((await book(s, id, noon(5))).result).toBe("invalid_service");
    await userQuery(s.userId, "update public.services set staff_booking='enabled' where id=$1", [id]);
    expect((await book(s, id, noon(5))).result).toBe("created");
    expect((await adminQuery("select active from public.services where id=$1", [id])).rows).toEqual([{ active: false }]);
  });

  it("preserves the owner boundary and keeps ordinary hidden services unavailable to staff", async () => {
    const member = await seedMember(s, "staff-only-member");
    const result = await userQuery(member.userId, "update public.services set staff_booking='archived' where id=$1", [consultation]);
    expect(result.rowCount).toBe(0);
    const other = await seedStudio("staff-services-other");
    expect((await book(other, consultation, noon(6))).result).toBe("invalid_service");
    const hidden = (await adminQuery(`insert into public.services(studio_id,name,default_duration_minutes,active)
      values ($1,'Old service',30,false) returning id`, [s.studioId])).rows[0].id;
    expect((await book(s, hidden, noon(6))).result).toBe("invalid_service");
    await userQuery(s.userId, "select public.show_studio_service($1,$2)", [s.studioId, hidden]);
    expect((await book(s, hidden, noon(6))).result).toBe("created");
  });

  it("lets Front Desk find and book the service", async () => {
    const desk = randomUUID();
    await adminQuery("insert into auth.users(id,email) values ($1,$2)", [desk, desk + "@harness.local"]);
    await adminQuery("insert into public.studio_receptionists(studio_id,user_id,display_name,active) values ($1,$2,'Desk',true)",
      [s.studioId, desk]);
    const options = await userQuery(desk, "select id from public.receptionist_booking_options($1) where kind='service'", [s.studioId]);
    expect(options.rows).toContainEqual({ id: consultation });
    const openings = await userQuery(desk, "select * from public.receptionist_find_openings_v2($1,$2,$3,$4,$4,'09:00','17:00')",
      [s.studioId, consultation, [s.practitionerId], day(7)]);
    expect(openings.rows.length).toBeGreaterThan(0);
    const { starts_at, ends_at } = openings.rows[0];
    const booked = await userQuery(desk, "select * from public.receptionist_book_opening($1,$2,$3,$4,$5,$6)",
      [s.studioId, s.clientId, consultation, s.practitionerId, starts_at, ends_at]);
    expect(booked.rows[0].result).toBe("created");
  });

  it("counts staff-only services for tax setup and ignores archived ones", async () => {
    const owner = await seedStudio("staff-services-tax");
    const { studioId, userId } = owner;
    const restore = await useTaxPilot();
    try {
      await adminQuery("insert into public.platform_rollout_studios(rollout_key,studio_id) values ('studio_taxes',$1)", [studioId]);
      await adminQuery("update public.services set active=false where studio_id=$1", [studioId]);
      const taxed = await createStaffService(owner, "Taxed treatment");
      const undecided = await createStaffService(owner, "Unclassified treatment");
      const tax = await userQuery(userId, "select * from public.create_studio_tax($1,'Test tax',13000,'2099-01-01',true)", [studioId]);
      const choice = await userQuery(userId,
        "select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')",
        [studioId, taxed, tax.rows[0].studio_tax_id]);
      expect(choice.rows[0].result).toBe("saved");
      const confirm = async () =>
        (await userQuery(userId, "select * from public.confirm_studio_tax_collection($1,0,null,true)", [studioId])).rows[0].result;
      expect(await confirm()).toBe("services_undecided");
      await userQuery(userId, "update public.services set staff_booking='archived' where id=$1", [undecided]);
      expect(await confirm()).toBe("on");
      await userQuery(userId, "select * from public.set_studio_tax_collection($1,3,false)", [studioId]);
    } finally {
      await restore();
      await adminQuery("delete from public.platform_rollout_studios where rollout_key='studio_taxes' and studio_id=$1", [studioId]);
    }
  });

  it("books, charts and prepares the booked price on the same visit after the service is archived", async () => {
    const p = await seedEligibleQuickCheckoutScenario({ label: "staff-only", withSession: false });
    try {
      const owner = { ...p, userId: p.practitionerUserId };
      const id = await createStaffService(owner, "Individual treatment");
      const booked = await book(owner, id, noon(8));
      expect(booked.result).toBe("created");
      const visit = booked.appointment_id;
      // Advance just the synthetic visit to the point where completion is allowed.
      await adminQuery(`update public.appointments set starts_at=now()-interval '4 hours',
        ends_at=now()-interval '210 minutes' where id=$1`, [visit]);
      await userQuery(owner.userId, "update public.services set staff_booking='archived' where id=$1", [id]);
      const started = await userQuery(owner.userId, "select * from public.start_session($1,'electrolysis',$2,0,$3)",
        [p.clientId, visit, p.studioId]);
      const session = started.rows[0].session_id;
      await userQuery(owner.userId, "select public.set_next_session_note($1,$2,'Synthetic chart')", [session, p.clientId]);
      await adminQuery("select public.mark_appointment_complete($1,$2,$3)", [visit, p.studioId, p.practitionerId]);
      const quote = await adminQuery("select public.appointment_quoted_amount_cents($1,$2) as cents", [p.studioId, visit]);
      expect(quote.rows[0].cents).toBe(8500);
      const prepared = await adminQuery(
        `select a.* from public.client_payment_methods m
         cross join lateral public.create_taxed_session_charge_attempt($1,$2,$3,$4,$5,$6,'cad',m.id,
           m.card_authorization_signature_id,m.stripe_account_id,m.stripe_customer_id,m.stripe_payment_method_id,false,null) a
         where m.studio_id=$1 and m.client_id=$2 and not m.stripe_livemode`,
        [p.studioId, p.clientId, visit, session, p.practitionerId, quote.rows[0].cents]);
      expect(prepared.rows[0]).toMatchObject({ result: "created", amount_cents: 8500 });
      const readback = await adminQuery(
        `select a.amount_cents, a.status, a.stripe_livemode, c.next_session_note from public.payment_charge_attempts a
         join public.sessions c on c.id=a.session_id and c.appointment_id=a.appointment_id
         where a.id=$1 and a.appointment_id=$2 and c.id=$3`, [prepared.rows[0].attempt_id, visit, session]);
      expect(readback.rows).toEqual([{ amount_cents: 8500, status: "ready", stripe_livemode: false, next_session_note: "Synthetic chart" }]);
    } finally {
      await cleanupPaymentScenario(p.studioId);
    }
  });
});
