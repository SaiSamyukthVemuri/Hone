import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, closePool } from "./helpers/harness";
import { dropSynthStudio, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

// 0471: a new client books inline. Synthetic studio and clients only.
let B: SynthStudio;
let serviceId: string;
let otherClient: string;
let otherEmail: string;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

function startsAt(daysAhead: number, hour: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
}
type Started = { result: string; client_id: string | null; hold_id: string | null };
const start = (opts: { email?: string; name?: string; at?: string; token?: string; previous?: string | null } = {}) =>
  adminQuery(
    `select * from public.start_first_visit_booking($1,$2,null,$3::timestamptz,$4,$5,'+14165550100',$6,now() + interval '2 hours',$7)`,
    [B.studioId, serviceId, opts.at ?? startsAt(3, 12), opts.name ?? "Synthetic Newcomer", opts.email ?? `new-${randomUUID().slice(0, 8)}@example.test`, opts.token ?? hash64(), opts.previous ?? null],
  ).then((r) => r.rows[0] as Started);
const steps = (clientId: string) =>
  adminQuery(`select public.client_booking_steps_pending($1,$2) as s`, [B.studioId, clientId]).then((r) => r.rows[0].s as string | null);

async function setAdmissionMode(mode: "open" | "closed" | "waitlist") {
  await adminTx(async (q) => {
    await q("select set_config('hone.admission_mode_studio_id', $1, true)", [B.studioId]);
    await q(`update public.studios set new_client_admission_mode = $2, new_client_admission_mode_set_at = now() where id = $1`, [B.studioId, mode]);
  });
}

beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set timezone='UTC', buffer_minutes=0, public_booking_horizon_months=3, booking_steps_v6_enabled=true where id=$1`,
    [B.studioId],
  );
  await setAdmissionMode("open");
  serviceId = (await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active) values ($1,$2,'Consult',60,0,true) returning id`,
    [randomUUID(), B.studioId],
  )).rows[0].id as string;
  await adminQuery(
    `insert into public.studio_availability_default (id, studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
     select gen_random_uuid(), $1, null, g, true, '09:00', '17:00' from generate_series(0,6) g`,
    [B.studioId],
  );
  otherEmail = `other-${randomUUID().slice(0, 8)}@example.test`;
  otherClient = (await adminQuery(`insert into public.clients (studio_id, name, email) values ($1,'Synthetic Other', $2) returning id`, [B.studioId, otherEmail])).rows[0].id as string;
});
afterEach(async () => {
  if (B) await dropSynthStudio(B);
});
afterAll(closePool);

describe("start_first_visit_booking", () => {
  it("creates a fresh isolated client, a hold and a booking-scoped session bound to it", async () => {
    const r = await start();
    expect(r.result).toBe("created");
    const { rows } = await adminQuery(
      `select c.awaiting_first_booking, c.first_visit_isolated_at is not null as isolated, c.email is not null as has_email, c.pending_email,
              ps.scope, ps.booking_hold_id = $2 as bound
         from public.clients c join public.client_portal_sessions ps on ps.client_id = c.id where c.id = $1`,
      [r.client_id, r.hold_id],
    );
    expect(rows).toEqual([{ awaiting_first_booking: true, isolated: true, has_email: true, pending_email: null, scope: "booking", bound: true }]);
    expect(await steps(r.client_id!)).toBe("intake");
  });

  it("never claims an existing client: a used address is kept only as pending_email", async () => {
    const r = await start({ email: otherEmail.toUpperCase() });
    expect(r.result).toBe("created");
    expect(r.client_id).not.toBe(otherClient);
    const { rows } = await adminQuery(`select email, pending_email from public.clients where id = $1`, [r.client_id]);
    expect(rows).toEqual([{ email: null, pending_email: otherEmail }]);
    const other = await adminQuery(`select email from public.clients where id = $1`, [otherClient]);
    expect(other.rows).toEqual([{ email: otherEmail }]);
  });

  it("writes nothing when the hold is refused", async () => {
    const at = startsAt(4, 13);
    const held = await adminQuery(`select * from public.create_public_booking_hold($1,$2,$3,$4::timestamptz,null)`, [B.studioId, otherClient, serviceId, at]);
    expect(held.rows[0].result).toBe("created");
    const name = `Synthetic Refused ${randomUUID().slice(0, 6)}`;
    const r = await start({ at, name });
    expect(r.result).toBe("slot_held");
    expect(r.client_id).toBeNull();
    expect((await adminQuery(`select 1 from public.clients where studio_id = $1 and name = $2`, [B.studioId, name])).rowCount).toBe(0);
  });

  it("reuses the same booking session's client for a new time and releases the earlier hold", async () => {
    const firstToken = hash64();
    const first = await start({ token: firstToken });
    const again = await start({ token: hash64(), previous: firstToken, at: startsAt(5, 14) });
    expect(again.result).toBe("reused");
    expect(again.client_id).toBe(first.client_id);
    const { rows } = await adminQuery(`select count(*)::int as n from public.client_portal_sessions where client_id = $1`, [first.client_id]);
    expect(rows[0].n).toBe(1);
    const old = await adminQuery(`select released_at is not null as released from public.public_booking_holds where id = $1`, [first.hold_id]);
    expect(old.rows).toEqual([{ released: true }]);
  });

  it("refuses while new-client admission is not open", async () => {
    await setAdmissionMode("closed");
    expect((await start()).result).toBe("new_client_admission_refused");
  });
});

describe("owner booking policies", () => {
  it("drops the intake step when the studio asks for it after booking, and asks for a card when one is required", async () => {
    const r = await start();
    await adminQuery(`update public.studios set booking_intake_policy = 'after_booking' where id = $1`, [B.studioId]);
    expect(await steps(r.client_id!)).toBeNull();
    await adminQuery(`update public.studios set booking_card_policy = 'required' where id = $1`, [B.studioId]);
    expect(await steps(r.client_id!)).toBe("card");
    expect(await steps(otherClient)).toBeNull();
  });

  it("uses the current hold for optional selection and permits a verified portal method only on the ordinary path", async () => {
    const token = hash64();
    const first = await start({ token });
    const retry = await start({ previous: token, at: startsAt(5, 14) });
    expect(retry.result).toBe("reused");
    const client = retry.client_id;
    expect(client).toBe(first.client_id);
    const rollback = new Error("discard synthetic payment records");
    await expect(adminTx(async (q) => {
      const studio = B.studioId;
      const account = "acct_" + hash64().slice(0, 16);
      const customer = "cus_" + hash64().slice(0, 16);
      const guard = async () => (await q(
        "select public.booking_card_requirement_met($1,$2,null) as ok", [studio, client],
      )).rows[0].ok;
      await q("update public.studios set booking_card_policy='optional' where id=$1", [studio]);
      const template = (await q(
        `insert into public.consent_form_templates (studio_id,title,body,form_type,version,status,is_live)
         values ($1,'Test','Body','card_authorization',1,'active',true) returning id`, [studio],
      )).rows[0].id;
      const signature = (await q(
        `insert into public.client_consent_signatures
         (studio_id,client_id,template_id,template_title_snapshot,template_body_snapshot,template_version,template_hash,signature_name,response)
         values ($1,$2,$3,'Test','Body',1,encode(sha256(convert_to($4,'UTF8')),'hex'),'Test Client','accepted') returning id`,
        [studio, client, template, "Test\n---\nBody\n---\n1"],
      )).rows[0].id;
      await q(
        `insert into public.studio_payment_settings
         (studio_id,stripe_account_id,stripe_account_status,stripe_charges_enabled,stripe_payouts_enabled,stripe_livemode)
         values ($1,$2,'enabled',true,true,false)`, [studio, account],
      );
      await q(
        `insert into public.first_visit_card_attempts (hold_id,studio_id,client_id,signature_id,settings_id,account_digest,stripe_livemode)
         select $1,$2,$3,$4,id,sha256(convert_to(stripe_account_id,'UTF8')),false from public.studio_payment_settings
          where studio_id=$2 and stripe_account_id=$5`, [first.hold_id, studio, client, signature, account],
      );
      expect(await guard()).toBe(true);
      await q("savepoint current_attempt");
      await q(
        `insert into public.first_visit_card_attempts (hold_id,studio_id,client_id,signature_id,settings_id,account_digest,stripe_livemode)
         select $1,$2,$3,$4,id,sha256(convert_to(stripe_account_id,'UTF8')),false from public.studio_payment_settings
          where studio_id=$2 and stripe_account_id=$5`, [retry.hold_id, studio, client, signature, account],
      );
      expect(await guard()).toBe(false);
      await q("update public.studios set booking_card_policy='disabled' where id=$1", [studio]);
      expect(await guard()).toBe(true);
      await q("update public.studios set booking_card_policy='required' where id=$1", [studio]);
      expect(await guard()).toBe(false);
      await q("rollback to savepoint current_attempt");
      await q("update public.studios set booking_card_policy='required' where id=$1", [studio]);
      expect(await guard()).toBe(false);
      await q(
        `insert into public.client_stripe_customers (client_id,studio_id,stripe_account_id,stripe_livemode,stripe_customer_id)
         values ($1,$2,$3,false,$4)`, [client, studio, account, customer],
      );
      await q(
        `insert into public.client_payment_methods
         (studio_id,client_id,stripe_account_id,stripe_livemode,stripe_customer_id,stripe_payment_method_id,
          stripe_setup_intent_id,brand,last4,exp_month,exp_year,status,card_authorization_signature_id)
         values ($1,$2,$3,false,$4,$5,$6,'visa','4242',12,2035,'active',$7)`,
        [studio, client, account, customer, "pm_" + hash64(), "seti_" + hash64(), signature],
      );
      expect(await guard()).toBe(false);
      await q("update public.clients set pending_email=null, first_visit_isolated_at=null where studio_id=$1 and id=$2", [studio, client]);
      expect(await guard()).toBe(true);
      // Exercise the post-cutover constraint in this rollback-only local transaction.
      await q("alter table public.studios drop constraint studios_booking_card_rollout");
      await q("update public.studios set booking_all_card_mode='test' where id=$1", [studio]);
      const saved = async (id = client) => (await q(
        "select public.all_booking_card_ready($1,$2) as ok", [studio, id],
      )).rows[0].ok;
      expect(await saved()).toBe(true);
      expect(await saved(otherClient)).toBe(false);
      await q("update public.studios set booking_all_card_mode='live' where id=$1", [studio]);
      expect(await saved()).toBe(false);
      await q("update public.studios set booking_all_card_mode='test' where id=$1", [studio]);
      await q("update public.client_payment_methods set exp_year=extract(year from now())::int - 1 where studio_id=$1", [studio]);
      expect(await saved()).toBe(false);
      await q("update public.client_payment_methods set exp_year=2035 where studio_id=$1", [studio]);
      expect(await saved()).toBe(true);
      // Both authenticated desk RPCs reach the same trigger, including direct PostgREST calls.
      const user = randomUUID();
      await q("insert into auth.users(id,email) values ($1,$2)", [user, user + "@harness.local"]);
      await q("update public.platform_rollouts set mode='pilot' where key='front_desk' and mode='off'");
      await q("insert into public.platform_rollout_studios(rollout_key,studio_id) values ('front_desk',$1) on conflict do nothing", [studio]);
      await q("insert into public.studio_front_desk_seats(studio_id,seats,source,reason,granted_by_admin) values ($1,1,'custom_agreed','test seat','ops@example.test')", [studio]);
      const desk = (await q("insert into public.studio_receptionists(studio_id,user_id,display_name) values ($1,$2,'Desk') returning id",
        [studio, user])).rows[0].id;
      const at = startsAt(12, 10);
      const end = startsAt(12, 11);
      const proof = (await q(`select public.issue_desk_card_proof($1,$2,$3,m.id,m.stripe_payment_method_id,
        m.stripe_customer_id,m.stripe_account_id,false,$4,$5,$6,$7) as token
        from public.client_payment_methods m where m.studio_id=$1 and m.client_id=$2`,
        [studio, client, desk, serviceId, B.practitionerId, at, end])).rows[0].token;
      await q("set local role authenticated");
      await q("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: user, role: "authenticated" })]);
      expect((await q("select has_function_privilege(current_user,p.oid,'execute') as allowed from pg_proc p where proname='issue_desk_card_proof'")).rows)
        .toEqual([{ allowed: false }]);
      const direct = (time: string) => q("select * from public.receptionist_create_appointment($1,$2,$3,$4,$5)",
        [studio, B.practitionerId, client, serviceId, time]);
      const book = () => q("select * from public.receptionist_book_opening($1,$2,$3,$4,$5,$6)",
        [studio, client, serviceId, B.practitionerId, at, end]);
      const denied = async (call: () => Promise<unknown>) => {
        await q("savepoint direct_call");
        await expect(call()).rejects.toMatchObject({ code: "HB071" });
        await q("rollback to savepoint direct_call");
      };
      await denied(() => direct(at));
      await denied(book);
      await q("select set_config('request.headers',$1,true)", [JSON.stringify({ "x-hone-card-proof": proof })]);
      await denied(() => direct(startsAt(13, 10)));
      expect((await book()).rows[0].result).toBe("created");
      await q("reset role");
      expect((await q("select 1 from booking_card_internal.desk_proofs where receptionist_id=$1", [desk])).rows).toEqual([]);
      await q("update public.consent_form_templates set version=2 where id=$1", [template]);
      expect(await saved()).toBe(false);
      expect(await guard()).toBe(false);
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it.each([false, true])("preserves confirmed visits and refuses new cardless free consultations (historical null fields = %s)", async historical => {
    const rollback = new Error("discard local enforcement");
    await expect(adminTx(async (q) => {
      const originalToken = hash64();
      const insert = (at: string, token = hash64()) => q(
        `insert into public.appointments
         (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
         values ($1,$2,$3,$4,$5::timestamptz,$5::timestamptz + interval '1 hour',60,'confirmed',$6) returning id`,
        [B.studioId, B.practitionerId, otherClient, serviceId, at, token],
      );
      const original = (await insert(startsAt(7, 10), originalToken)).rows[0].id;
      if (historical) {
        await q("update public.studios set practitioner_capacity_enabled=false where id=$1", [B.studioId]);
        await q("update public.appointments set practitioner_id=null, service_id=null where id=$1", [original]);
      }
      await q("alter table public.studios drop constraint studios_booking_card_rollout");
      await q("update public.studios set booking_card_policy='required', booking_all_card_mode='test' where id=$1", [B.studioId]);
      await q("savepoint before_refusal");
      await expect(insert(startsAt(2, 10))).rejects.toMatchObject({ code: "HB071" });
      await q("rollback to savepoint before_refusal");
      expect((await q("select id,status from public.appointments where studio_id=$1", [B.studioId])).rows)
        .toEqual([{ id: original, status: "confirmed" }]);
      const moved = await q("select * from public.reschedule_appointment_v3($1,$2,$3::timestamptz,$4,false,null)",
        [original, originalToken, startsAt(10, 11), hash64()]);
      expect(moved.rows[0].result).toBe("success");
      expect((await q("select status, practitioner_id, service_id from public.appointments where rescheduled_from_appointment_id=$1", [original])).rows)
        .toEqual([{ status: "confirmed", practitioner_id: historical ? null : B.practitionerId, service_id: historical ? null : serviceId }]);
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it("binds the null-hold confirmation path to the single current hold and rejects a different hold", async () => {
    const r = await start();
    expect(r.result).toBe("created");
    const guard = async (id: string | null) => (await adminQuery(
      "select public.booking_card_requirement_met($1,$2,$3) as allowed",
      [B.studioId, r.client_id, id],
    )).rows[0].allowed;
    expect(await guard(null)).toBe(true);
    expect(await guard(randomUUID())).toBe(false);
    await adminQuery("update public.studios set booking_card_policy='required' where id=$1", [B.studioId]);
    expect(await guard(null)).toBe(false);
    expect(await guard(r.hold_id)).toBe(false);
    await adminQuery("update public.studios set booking_card_policy='disabled' where id=$1", [B.studioId]);
    await adminQuery("update public.public_booking_holds set released_at=now() where id=$1", [r.hold_id]);
    expect(await guard(null)).toBe(false);
  });

  it("lets a consent form be moved out of the booking steps", async () => {
    const r = await start();
    await adminQuery(`update public.studios set booking_intake_policy = 'not_requested' where id = $1`, [B.studioId]);
    const t = await adminQuery(
      `insert into public.consent_form_templates (studio_id, title, body, form_type, version, status, is_live) values ($1,'Synthetic policy','Body','policy_acknowledgement',1,'active',true) returning id`,
      [B.studioId],
    );
    expect(await steps(r.client_id!)).toBe("consents");
    await adminQuery(`update public.consent_form_templates set booking_requirement = 'after_booking' where id = $1`, [t.rows[0].id]);
    expect(await steps(r.client_id!)).toBeNull();
  });

  it("keeps a booking-scoped session tied to a hold", async () => {
    await expect(
      adminQuery(`insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at, scope) values ($1,$2,$3, now() + interval '1 hour', 'booking')`, [B.studioId, otherClient, hash64()]),
    ).rejects.toMatchObject({ code: "23514" });
  });
});
