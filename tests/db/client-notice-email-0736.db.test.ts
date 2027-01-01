import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";
import { adminQuery, adminTx, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { registerStudioSenderNumbers } from "./helpers/sms-studio-sender-numbers";

const call = "select public.claim_client_notice_email($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::text[]) as slot";
const rollback = readFileSync("supabase/rollbacks/0736_client_notice_email.down.sql", "utf8");
const env = {
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k2",
};
const sender = "+16045550100";
let studio: SeededStudio;
let other: SeededStudio;
beforeAll(async () => {
  studio = await seedStudio("client-notice-0736");
  other = await seedStudio("other-client-notice-0736");
  await registerStudioSenderNumbers("client-notice-sender-0736", [sender]);
});
afterAll(closePool);

async function isolated(run: (q: UserQuery) => Promise<void>) {
  const end = new Error("rollback synthetic fixture");
  try {
    await adminTx(async q => { await run(q); throw end; });
  } catch (e) {
    if (e !== end) throw e;
  }
}
function at(days: number) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(14, 0, 0, 0);
  return d.toISOString();
}
function keys(phone: string) {
  const hash = ledgerPhoneArgs(phone, env);
  if (!hash.ok) throw new Error("Missing synthetic keyring");
  return [JSON.stringify(hash.args.p_phone_hashes), hash.args.p_key_ids] as const;
}

async function setup(q: UserQuery, consumed = true, s = studio) {
  const c = { client: randomUUID(), appointment: randomUUID(), link: randomUUID(), email: randomUUID() + "@harness.local",
    phone: randomNanpTestNumber("555"), service: randomUUID(), studio: s.studioId, start: at(10) };
  await q(`update public.studios set send_confirmation_emails=true,timezone='UTC',buffer_minutes=0,
    cancellation_policy_text=null,no_show_policy_text=null,public_booking_horizon_months=3,
    practitioner_capacity_enabled=false where id=$1`, [s.studioId]);
  await q(`insert into public.clients(id,studio_id,name,phone,email,sms_consent_at,sms_consent_source)
    values ($1,$2,'Fictional client',$3,$4,now(),'public_booking')`, [c.client,c.studio,c.phone,c.email]);
  await q(`insert into public.client_portal_magic_links (id,studio_id,client_id,token_hash,email_normalized,expires_at)
    values ($1,$2,$3,$4,$5,now()+interval '30 minutes')`,
    [c.link,c.studio,c.client,randomBytes(32).toString("hex"),c.email]);
  if (consumed) await q("update public.client_portal_magic_links set consumed_at=now() where id=$1", [c.link]);
  await q(`insert into public.services(id,studio_id,name,default_duration_minutes,active,modality)
    values ($1,$2,'Fictional visit',60,true,'consultation')`, [c.service,c.studio]);
  await q(`insert into public.appointments
    (id,studio_id,client_id,practitioner_id,service_id,starts_at,ends_at,duration_minutes,status,cancellation_token_hash)
    values ($1,$2,$3,$4,$5,$6,$6::timestamptz+interval '60 minutes',60,'confirmed',$7)`,
    [c.appointment,c.studio,c.client,s.practitionerId,c.service,c.start,randomBytes(32).toString("hex")]);
  return c;
}
type Subject = {
  studio: string;
  client: string;
  appointment: string;
  email: string;
  start: string;
  phone: string;
};

function args(c: Subject, recovery: string | null = null, purpose = "appointment_confirmation"): unknown[] {
  return [c.studio,purpose,c.appointment,c.client,c.email,c.start,recovery,
    recovery ? c.phone : null,...(recovery ? keys(c.phone) : [null,null])];
}
async function claim(q: UserQuery, params: unknown[]) {
  await q("set local role service_role");
  const result = await q(call, params);
  await q("reset role");
  return result.rows[0]!.slot;
}

describe("0736 preserves one already authorized email per committed event", () => {
  it("limits the handoff to service and makes both triggers internal", async () => {
    for (const signature of [
      "claim_client_notice_email(uuid,text,uuid,uuid,text,timestamptz,text,text,jsonb,text[])",
      "notice_email_identity_guard()", "bind_notice_email_revision()",
    ]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        const result = await adminQuery("select has_function_privilege($1,$2,'execute') as allowed", [role,"public."+signature]);
        expect(result.rows).toEqual([{ allowed: role === "service_role" && signature.startsWith("claim_") }]);
      }
    }
  });

  it("does not grant a claim from an email, person, time or studio mismatch, or a disabled preference", () =>
    isolated(async q => {
      const c = await setup(q);
      for (const mismatch of [{ studio: other.studioId }, { client: other.clientId }, { start: at(9) },
        { appointment: randomUUID() }, { email: "wrong@harness.local" }]) {
        expect(await claim(q, args({ ...c, ...mismatch }))).toBeNull();
      }
      for (const purpose of ["appointment_reminder_2h", "appointment_reminder_24h", "appointment_postcare",
        "appointment_cancellation", "appointment_reschedule", "waitlist_invitation"]) {
        expect(await claim(q, args(c, null, purpose))).toBeNull();
      }
      await q("update public.studios set send_confirmation_emails=false where id=$1", [c.studio]);
      expect(await claim(q, args(c))).toBeNull();
      expect(await claim(q, args(c, "outside_sender_scope"))).toBeNull();
    }));

  it("only lets the original recipient recover once and keeps an ambiguous outcome closed", () =>
    isolated(async q => {
      const c = await setup(q);
      const slot = await claim(q, args(c, "outside_sender_scope"));
      expect(slot).toEqual({ id: expect.any(String), recovery: true });
      expect((await q("select public.settle_email_message($1,'unknown',null,null,null) as result",
        [slot.id])).rows[0]!.result).toBe("settled");
      expect(await claim(q, args(c))).toBeNull();
      expect(await claim(q, args(c, "destination_blocked"))).toBeNull();
      const email = (await q("select * from public.email_outbound_messages where id=$1", [slot.id])).rows[0];
      expect(email).toMatchObject({ appointment_id: c.appointment, notice_event_id: c.appointment,
        notice_recovery: true, status: "unknown", provider_email_id: null });
      expect(JSON.stringify(email)).not.toContain(c.email);
      expect(JSON.stringify(email)).not.toContain(c.phone);
    }));

  it.each(["unconsumed", "changed", "different_phone", "expired", "no_hashes", "incomplete", "handoff",
    "wrong_admin", "stop", "withdrawn", "sms_sent"])("blocks %s proof while retaining ordinary email authority", kind =>
    isolated(async q => {
      const c = await setup(q, kind !== "unconsumed");
      const p = args(c, "outside_sender_scope");
      if (kind === "changed") {
        await q("update public.clients set email=$2 where id=$1", [c.client,randomUUID()+"@harness.local"]);
        await q("update public.clients set email=$2 where id=$1", [c.client,c.email]);
      }
      if (kind === "different_phone") p[7] = randomNanpTestNumber("555");
      if (kind === "expired") await q("update public.client_portal_magic_links set expires_at=now() where id=$1", [c.link]);
      if (kind === "no_hashes") p[8] = null;
      if (kind === "incomplete") p[9] = ["k1"];
      if (kind === "handoff") await q("select public.begin_appointment_sms_message($1,$2,'appointment_confirmation')",
        [c.studio,c.appointment]);
      if (kind === "wrong_admin") p[0] = other.studioId;
      if (kind === "stop") {
        const [hashes,ids] = keys(c.phone);
        await q("select public.record_sms_keyword($1,$2,'stop',$3,$4::jsonb,'k1',$5::text[])",
          [sender,c.phone,"SM"+randomUUID().replaceAll("-",""),hashes,ids]);
      }
      if (kind === "withdrawn") {
        await q(`insert into public.clients(studio_id,name,phone,sms_opted_out_at,sms_opt_out_source)
          values ($1,'Fictional withdrawal',$2,now(),'twilio_stop')`, [other.studioId,c.phone]);
      }
      if (kind === "sms_sent") await q("update public.appointments set sms_confirmation_sent_at=now() where id=$1",
        [c.appointment]);
      expect(await claim(q, p)).toBeNull();
      expect(await claim(q, args(c))).toEqual({ id: expect.any(String), recovery: false });
    }));

  it.each(["current", "unknown", "different"])("checks the %s terminal SMS destination and refuses undocumented reasons", route =>
    isolated(async q => {
      const c = await setup(q);
      for (const failure of ["terminal", "quiet_hours_deferred", "timeout", "phone_opted_out"]) {
        expect(await claim(q, args(c, failure))).toBeNull();
      }
      const message = (await q("select public.begin_appointment_sms_message($1,$2,'appointment_confirmation') as id",
        [c.studio,c.appointment])).rows[0]!.id;
      if (route !== "unknown") {
        const to = route === "current" ? c.phone : "+16045550156";
        expect((await q("select public.note_sms_send_destination($1,$2,$3) as ok", [message,sender,to])).rows[0]!.ok)
          .toBe(true);
      }
      await q("select public.settle_sms_message($1,'refused',null,null,null)", [message]);
      expect(await claim(q, args(c,"terminal"))).toEqual(route === "current" ? { id: expect.any(String), recovery: true } : null);
    }));

  it.each([
    ["failed", "stamped"], ["undelivered", "stamped"], ["failed", "unverified_email"],
    ["undelivered", "prior_email"], ["failed", "claimed_email"], ["failed", "changed_contact"],
  ] as const)("keeps a late %s confirmation in history without generating new mail (%s)", (status, situation) =>
    isolated(async q => {
      const c = await setup(q, situation !== "unverified_email");
      const sid = () => "SM" + randomUUID().replaceAll("-", "");
      const accepted = sid();
      if (situation === "prior_email") {
        const primary = await claim(q, args(c));
        expect(primary).toEqual({ id: expect.any(String), recovery: false });
        expect((await q("select public.settle_email_message($1,'unknown',null,null,null) as result",
          [primary.id])).rows).toEqual([{ result: "settled" }]);
      }
      await q("select public.record_email_attempt($1,'confirmation',false)", [c.appointment]);
      expect((await q("select public.claim_sms_send($1,'confirmation') as ok", [c.appointment])).rows)
        .toEqual([{ ok: true }]);
      const message = (await q("select public.begin_appointment_sms_message($1,$2,'appointment_confirmation') as id",
        [c.studio,c.appointment])).rows[0]!.id;
      expect((await q("select public.note_sms_send_destination($1,$2,$3) as ok", [message,sender,c.phone])).rows)
        .toEqual([{ ok: true }]);
      if (situation === "stamped") await q("select public.record_sms_result($1,'confirmation',true)", [c.appointment]);
      expect((await q("select public.settle_sms_message($1,'accepted',$2,null,null) as result", [message,accepted])).rows)
        .toEqual([{ result: "settled" }]);
      const report = async (id: string, state: string) => (await q(
        "select result,status from public.record_sms_delivery_status($1,$2,$3,$4)",
        [message,id,state,state === "delivered" ? null : 30003])).rows;
      expect(await report(sid(),status)).toEqual([{ result: "sid_mismatch", status: "accepted" }]);
      expect(await claim(q, args(c,"terminal"))).toBeNull();
      if (situation === "claimed_email") {
        expect((await q("select public.claim_email_send($1,'confirmation') as ok", [c.appointment])).rows)
          .toEqual([{ ok: true }]);
      }
      if (situation === "changed_contact") {
        await q("update public.clients set email=$2 where id=$1", [c.client,randomUUID()+"@harness.local"]);
        await q("update public.clients set email=$2 where id=$1", [c.client,c.email]);
      }
      expect(await report(accepted,status)).toEqual([{ result: "updated", status }]);
      expect(await report(accepted,status)).toEqual([{ result: "stale", status }]);
      expect(await report(accepted,"delivered")).toEqual([{ result: "stale", status }]);
      expect(await claim(q, args(c,"terminal"))).toBeNull();
      expect((await q(`select sms_confirmation_sent_at is not null as acknowledged,
        sms_confirmation_claimed_at is not null as unresolved,
        confirmation_sent_at is not null as emailed from public.appointments where id=$1`, [c.appointment])).rows)
        .toEqual([{ acknowledged: situation === "stamped", unresolved: situation !== "stamped", emailed: false }]);
      expect((await q("select status,notice_recovery from public.email_outbound_messages where appointment_id=$1",
        [c.appointment])).rows).toEqual(situation === "prior_email" ? [{ status: "unknown", notice_recovery: false }] : []);
      await q("set local role authenticated");
      await q("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ role: "authenticated", sub: studio.userId })]);
      const history = (await q("select * from public.owner_delivery_history($1,true,null,null)", [c.studio])).rows;
      expect(history.map(row => [row.channel,row.purpose,row.status])).toEqual([
        ["sms","appointment_confirmation",status],
        ...(situation === "prior_email" ? [["email","appointment_confirmation","unknown"]] : []),
      ]);
      for (const hidden of [c.phone,c.email,c.appointment,c.client,message,accepted]) {
        expect(JSON.stringify(history)).not.toContain(hidden);
      }
    }));

  it("preserves primary delivery against a simultaneous recovery and a lost RPC reply", async () => {
    const separate = await seedStudio("client-notice-race-0736");
    const c = await adminTx(q => setup(q,true,separate));
    // Constraint: Each service-role contender must commit so later attempts see the winner.
    const claims = await Promise.all([null,"outside_sender_scope",null].map(reason =>
      adminTx(q => claim(q,args(c,reason)))));
    expect(claims.filter(Boolean)).toHaveLength(1);
    const winner = claims.find(Boolean);
    expect(winner).toEqual({ id: expect.any(String), recovery: expect.any(Boolean) });
    expect(await adminTx(q => claim(q,args(c)))).toBeNull();
    expect(await adminTx(q => claim(q,args(c,"outside_sender_scope")))).toBeNull();
    expect((await adminQuery("select count(*)::int as n from public.email_outbound_messages where appointment_id=$1",
      [c.appointment])).rows).toEqual([{ n: 1 }]);
    expect((await adminQuery(`select id,notice_recovery as recovery from public.email_outbound_messages
      where studio_id=$1 and appointment_id=$2 and notice_event_id=$2 and purpose='appointment_confirmation'`,
      [c.studio,c.appointment])).rows).toEqual([winner]);
  });

  it("deduplicates staff changes by audit event and rejects recovery on a cancelled visit", () =>
    isolated(async q => {
      const c = await setup(q);
      await q(`insert into public.studio_availability_default(studio_id,day_of_week,is_open,open_time,close_time,practitioner_id)
        select $1,g,true,'00:00','23:59',null from generate_series(0,6) g`, [c.studio]);
      const ids = new Set<string>();
      for (const next of [at(11),at(10)]) {
        const result = await q(`select result from public.move_or_reassign_appointment($1,$2,$3,$3,
          $4,$4::timestamptz+interval '60 minutes',$5,false)`, [c.appointment,c.studio,studio.practitionerId,c.start,next]);
        expect(result.rows[0]!.result).toBe("moved");
        expect(await claim(q, args(c,null,"appointment_reschedule"))).toBeNull();
        c.start = next;
        const move = args(c,null,"appointment_reschedule");
        const slot = await claim(q,move);
        expect(slot).toEqual({ id: expect.any(String), recovery: false });
        ids.add(slot.id);
        expect(await claim(q,move)).toBeNull();
      }
      expect(ids.size).toBe(2);
      const canceled = await q("select public.practitioner_cancel_appointment($1,$2,$3,'synthetic') as result",
        [c.appointment,c.studio,studio.practitionerId]);
      expect(canceled.rows[0]!.result).toBe("cancelled");
      expect(await claim(q, args(c,"outside_sender_scope"))).toBeNull();
      const cancel = args(c,null,"appointment_cancellation");
      expect(await claim(q,cancel)).toEqual({ id: expect.any(String), recovery: false });
      expect(await claim(q,cancel)).toBeNull();
    }));

  it("accepts the same change made at the front desk, once, under the same checks", () =>
    isolated(async q => {
      const c = await setup(q);
      await q(`insert into public.studio_availability_default(studio_id,day_of_week,is_open,open_time,close_time,practitioner_id)
        select $1,g,true,'00:00','23:59',null from generate_series(0,6) g`, [c.studio]);
      const user = randomUUID();
      await q("insert into auth.users(id,email) values ($1,$2)", [user, user + "@harness.local"]);
      const desk = (await q(`insert into public.studio_receptionists(studio_id,user_id,display_name,active)
        values ($1,$2,'Fictional desk',true) returning id`, [c.studio,user])).rows[0]!.id;
      const next = at(11);
      const moved = await q(`select result from public.move_appointment_core('receptionist',$1,$2,$3,$4,$5,
        $5::timestamptz+interval '60 minutes',$6,false)`, [c.appointment,c.studio,desk,studio.practitionerId,c.start,next]);
      expect(moved.rows[0]!.result).toBe("moved");
      expect(await claim(q, args(c,null,"appointment_reschedule"))).toBeNull();
      c.start = next;
      const expected = { id: expect.any(String), recovery: false };
      expect(await claim(q, args({ ...c, email: "wrong@harness.local" },null,"appointment_reschedule"))).toBeNull();
      expect(await claim(q, args(c,null,"appointment_reschedule"))).toEqual(expected);
      expect(await claim(q, args(c,null,"appointment_reschedule"))).toBeNull();
      const cancel = args(c,null,"appointment_cancellation");
      expect(await claim(q,cancel)).toBeNull();
      expect((await q("select public.cancel_appointment_core('receptionist',$1,$2,$3,'synthetic') as result",
        [c.appointment,c.studio,desk])).rows[0]!.result).toBe("cancelled");
      expect(await claim(q,cancel)).toEqual(expected);
      expect(await claim(q,cancel)).toBeNull();
    }));

  it("only accepts email for the same public join or current issued invitation and entry", () =>
    isolated(async q => {
      const c = await setup(q);
      await q("select set_config('hone.admission_mode_studio_id',$1,true)", [c.studio]);
      await q("update public.studios set new_client_admission_mode='waitlist',new_client_admission_mode_set_at=now() where id=$1", [c.studio]);
      const recipient = randomUUID()+"@harness.local";
      const joined = (await q(`select * from public.join_new_client_waitlist_with_phone_and_sms_answer(
        $1,'Fictional person',$2,'604-555-0158',false,false)`, [c.studio,recipient])).rows[0]!;
      expect(joined.result).toBe("created");
      const entry = joined.entry_id;
      const wait = (id: string, purpose: string, email = recipient) =>
        [c.studio,purpose,id,null,email,null,null,null,null,null];
      const purpose = "waitlist_join_acknowledgement";
      expect(await claim(q,wait(entry,purpose,c.email))).toBeNull();
      expect(await claim(q,wait(entry,purpose))).toEqual({ id: expect.any(String), recovery: false });
      expect(await claim(q,wait(entry,purpose))).toBeNull();
      await q("update auth.users set email_confirmed_at=now() where id=$1", [studio.userId]);
      await q("select * from public.open_new_client_waitlist_admission_round($1,$2,20)", [c.studio,studio.userId]);
      const issued = (await q(`select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,null,72,5)`,
        [c.studio,studio.userId,entry,c.service,at(1).slice(0,10),at(30).slice(0,10)])).rows[0]!;
      expect(issued.result).toBe("admitted");
      const invite = issued.invitation_id;
      expect(await claim(q,wait(invite,"waitlist_invitation",c.email))).toBeNull();
      const slot = await claim(q,wait(invite,"waitlist_invitation"));
      expect(slot).toEqual({ id: expect.any(String), recovery: false });
      expect(await claim(q,wait(invite,"waitlist_invitation"))).toBeNull();
      expect((await q("select waitlist_entry_id,waitlist_invitation_id,notice_event_id from public.email_outbound_messages where id=$1",
        [slot.id])).rows[0]).toEqual({ waitlist_entry_id: entry, waitlist_invitation_id: invite, notice_event_id: invite });
    }));

  it("refuses a populated downgrade and forbids editing a claimed identity", async () => {
    await expect(isolated(async q => {
      const c = await setup(q);
      const slot = await claim(q,args(c));
      await q("update public.email_outbound_messages set notice_recovery=true where id=$1", [slot.id]);
    })).rejects.toMatchObject({ code: "23514" });
    await expect(isolated(async q => {
      const c = await setup(q);
      await claim(q,args(c));
      await q(rollback.slice(rollback.indexOf("do $$"),rollback.indexOf("drop function")));
    })).rejects.toMatchObject({ code: "55000" });
  });
});
