import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { appointmentSmsConsentText, smsConsentWording } from "@/lib/sms/appointment-sms-copy";
import { clientAppointmentText, consentPurposes } from "@/lib/sms/client-sms-availability";
import { recordedConsent } from "@/lib/sms/setup-consent";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { ACCEPTED_PLAN_SQL, OPEN_CANADA_SQL } from "@/tests/fixtures/shared-texting-sql";
import { SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { adminTx, asRole, closePool, type UserQuery } from "./helpers/harness";
import { inRolledBackTx } from "./helpers/deploy-first";

afterAll(closePool);

const inner = (path: string) => readFileSync(path, "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const up = inner("supabase/migrations/0740_us_sms_pilot.sql");
const down = inner("supabase/rollbacks/0740_us_sms_pilot.down.sql");
const terms = "us_sms_pilot_v1";
const sid = (prefix: string) => prefix + randomBytes(16).toString("hex");
const fake = () => ({ id: randomUUID(), owner: randomUUID(), grant: randomUUID() });
type Studio = ReturnType<typeof fake>;

async function studio(q: UserQuery, country: "US" | "CA" = "US") {
  const s = fake();
  const email = s.owner + "@harness.local";
  await q("insert into auth.users (id,email,email_confirmed_at) values ($1,$2,now())", [s.owner, email]);
  await q(`insert into auth.identities(provider_id,user_id,identity_data,provider)
    select u.id::text, u.id, jsonb_build_object('sub',u.id::text,'email',u.email,'email_verified',true),'email'
    from auth.users u where u.id=$1`, [s.owner]);
  await q(`insert into public.studios
    (id,name,owner_email,send_confirmation_sms,send_24h_sms_reminders,send_2h_sms_reminders,send_waitlist_invitation_sms)
    values ($1,'Synthetic SMS pilot',$2,true,true,true,true)`, [s.id, email]);
  await q(`insert into public.practitioners (id,studio_id,user_id,display_name,email,role,active)
    values (gen_random_uuid(),$1,$2,'Synthetic owner',$3,'owner',true)`, [s.id, s.owner, email]);
  expect((await q(`select out_result from public.set_studio_payment_jurisdiction(
    $1,$2,$3,'fixture:db-harness','Synthetic verification',false,$4)`,
  [s.id, country, country === "US" ? "usd" : "cad", "fixture:" + s.id])).rows).toEqual([{ out_result: "initialized" }]);
  return s;
}

const decide = async (q: UserQuery, revision: number, action: string, studioId: string | null = null) => {
  const r = await q(`select public.record_us_texting_decision($1,$2,gen_random_uuid(),$3,
    'synthetic-operator',null,null,null)::integer as n`, [revision, action, studioId]);
  expect(r.rows).toEqual([{ n: revision + 1 }]);
};

async function enabled(q: UserQuery) {
  const s = await studio(q);
  await decide(q, 0, "all");
  await decide(q, 1, "include", s.id);
  await decide(q, 2, "provision_all");
  await decide(q, 3, "filing_all");
  await decide(q, 4, "launch_all");
  return s;
}

const read = async (q: UserQuery, s: Studio) =>
  (await q("select public.read_us_sms_pilot($1,$2) as r", [s.id, s.owner])).rows[0]!.r;
const entitlement = async (q: UserQuery, s: Studio, stage = "setup") =>
  (await q("select public.us_texting_entitlement($1,$2,$3) as r",
    [s.id, stage, stage === "send" || stage === "status" ? null : s.owner])).rows[0]!.r;
const record = async (q: UserQuery, s: Studio, action: string, maxParts = 4, period = "2 hours") =>
  (await q(`select public.record_us_sms_pilot($1,$2,$3,$4,'synthetic-operator',
    clock_timestamp() + $5::interval,$6) as r`, [
    action, s.grant, s.id, s.owner, action === "offer" ? period : null, action === "offer" ? maxParts : null,
  ])).rows[0]!.r;
const accept = async (q: UserQuery, s: Studio, choices: (boolean | null)[] = [true, false, true], version = terms) =>
  (await q("select public.accept_us_sms_pilot($1,$2,$3,$4,$5,$6,$7) as r", [s.id, s.owner, s.grant, version, ...choices])).rows[0]!.r;
const withdraw = async (q: UserQuery, s: Studio) =>
  (await q("select public.withdraw_us_sms_pilot($1,$2,$3) as r", [s.id, s.owner, s.grant])).rows[0]!.r;
const reserve = async (q: UserQuery, account: string, purpose = "appointment_confirmation", parts = 1) =>
  (await q("select decision from public.reserve_scoped_studio_texts($1,$2,$3)", [account, parts, purpose])).rows[0]!.decision;
const permitted = async (q: UserQuery, account: string, purpose = "appointment_confirmation") =>
  (await q("select public.scoped_studio_text_still_permitted($1,$2) as ok", [account,purpose])).rows[0]!.ok;
const legacy = async (q: UserQuery, account: string) =>
  (await q("select decision from public.reserve_studio_texts($1,1)", [account])).rows[0]!.decision;

const kinds = async (q: UserQuery, s: Studio) =>
  (await q("select public.studio_text_choice($1) as r", [s.id])).rows[0]!.r;
const saveKinds = async (q: UserQuery, s: Studio) =>
  (await q("select public.choose_studio_texts($1,true,true,true) as r", [s.id])).rows[0]!.r;

async function checkout(q: UserQuery, s: Studio) {
  const opened = await q("select public.claim_hone_studio_plan($1,$2,'studio',gen_random_uuid(),'Test owner','US') as r", [s.owner, s.id]);
  expect(opened.rows[0]!.r.state).toBe("open");
  return opened.rows[0]!.r.id as string;
}

async function pay(q: UserQuery, s: Studio) {
  const id = await checkout(q, s);
  await q("select public.apply_hone_billing_invoice($1,$2,$3,'studio',$4,$5,$6,'initial_paid',now())",
    ["evt_" + id, id, s.owner, "cus_" + id, "sub_" + id, "in_" + id]);
  expect((await q("select state from public.hone_signup_attempts where id=$1", [id])).rows).toEqual([{ state: "paid" }]);
  return id;
}

async function claim(q: UserQuery, s: Studio) {
  const account = sid("AC");
  const phone = "+18335550142";
  await q("insert into public.studio_twilio_accounts(studio_id,account_sid,state) values ($1,$2,'active')", [s.id,account]);
  const c = (await q("select * from public.claim_studio_sms_provisioning($1,$2,'US',null,$3)", [s.id,s.owner,phone])).rows[0]!;
  expect(c.result).toBe("claimed");
  const buy = async () => (await q("select answer from public.allow_studio_number_purchase($1,$2,$3,true)",
    [s.id,c.claim_key,c.lease_generation])).rows[0]!.answer;
  const park = async () => {
    const row = await q("select public.park_studio_sms_toll_free_for_verification($1,$2,$3,$4,$5,$6) as r",
      [s.id,c.claim_key,c.lease_generation,phone,sid("PN"),sid("MG")]);
    expect(row.rows).toEqual([{ r: "awaiting_verification" }]);
  };
  const approve = async () => {
    await q(`insert into public.studio_sms_sender_registrations (studio_id,sender_id,phone_number,kind,status)
      values ($1,$2,$3,'toll_free_verification','approved')`, [s.id,c.sender_id,phone]);
  };
  const activate = async () => (await q("select public.activate_verified_studio_sms_sender($1,$2,$3) as r",
    [s.id,c.sender_id,phone])).rows[0]!.r;
  return { account, phone, buy, park, approve, activate };
}

async function selectConsent(q: UserQuery, s: Studio) {
  const result = await q(`select result from public.record_studio_sms_sender_owner_consent(
    $1,$2,'sms_sender_owner_consent_v12','Synthetic carrier disclosure','Synthetic opt in',true,true,
    'select','Fixture','help@harness.local')`, [s.id,s.owner]);
  expect(result.rows).toEqual([{ result: "recorded" }]);
}

function hashes(to: string) {
  const out = ledgerPhoneArgs(to, {
    SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }),
    SMS_PHONE_HASH_ACTIVE_KEY: "k2",
  });
  if (!out.ok) throw new Error("Missing synthetic keyring");
  return out.args;
}

async function keyword(q: UserQuery, sender: string | null, to: string, kind: "stop" | "start", key = "k2") {
  const message = sid("SM");
  const ring = hashes(to);
  const out = await q("select public.record_sms_keyword($1,$2,$3,$4,$5::jsonb,$6,$7::text[]) as result",
    [sender,to,kind,message,JSON.stringify(ring.p_phone_hashes),key,ring.p_key_ids]);
  expect(out.rows[0]!.result).toBe(kind === "stop" ? "recorded" : "restored");
  return message;
}

function pilotChoices(mask: number) {
  return [!!(mask & 1), !!(mask & 2), !!(mask & 4)];
}

function pilotReceipt(mask: number) {
  const name = "Fixture";
  const scope = { confirmations: !!(mask & 1), reminder_24h: !!(mask & 2), reminder_2h: !!(mask & 4) };
  const text = clientAppointmentText(appointmentSmsConsentText(name),scope,name);
  if (!text) throw new Error("Missing named personal consent");
  const purposes = consentPurposes(text.version);
  return { version: text.version, words: smsConsentWording(text), purposes, scope };
}

type Subject = { client: string; to: string };

async function recordChoice(q: UserQuery, s: Studio, r: Subject, proof: ReturnType<typeof pilotReceipt>) {
  return (await q(`select public.record_sms_consent($1,$2,$3,$4::public.sms_consent_purpose[],
    $5,$6,'public_booking') as n`, [s.id,r.client,r.to,[...proof.purposes],proof.words,proof.version])).rows[0]!.n;
}

async function currentChoice(q: UserQuery, s: Studio, r: Subject & { appointment: string }) {
  return (await q(`select public.sms_client_consent_version($1,$2,'appointment_confirmations',$3,null) as confirmation,
    public.sms_client_consent_version($1,$2,'appointment_reminders',null,$4) as reminder,
    public.sms_renewal_agreement($1,$3,$2) as agreement`, [s.id,r.to,r.client,r.appointment])).rows[0];
}

async function pilotReminder(q: UserQuery, s: Studio, sender: string, phone?: string) {
  const r = await preparedReminder(q,s,sender,"reminder_2h",phone,null);
  expect(await recordChoice(q,s,r,pilotReceipt(5))).toBe(2);
  return r;
}

async function preparedReminder(
  q: UserQuery, s: Studio, sender: string, kind: "reminder_2h" | "reminder_24h" = "reminder_2h",
  to = randomNanpTestNumber("555"), wording: string | null = "appointment_sms_consent_v4",
) {
  const client = randomUUID();
  const appointment = randomUUID();
  const service = randomUUID();
  const hours = kind === "reminder_24h" ? 24 : 2;
  await q("update public.studios set timezone='UTC' where id=$1", [s.id]);
  await q(`insert into public.clients(id,studio_id,name,phone,sms_consent_at,sms_consent_source)
    values ($1,$2,'Synthetic pilot reminder',$3,now(),'public_booking')`, [client,s.id,to]);
  if (wording !== null) {
    expect((await q(`select public.record_sms_consent($1,$2,$3,array['appointment_reminders']::public.sms_consent_purpose[],
      'Synthetic personal agreement to appointment reminders',$4) as n`, [s.id,client,to,wording])).rows).toEqual([{ n: 1 }]);
  }
  await q(`insert into public.services(id,studio_id,name,default_duration_minutes,price_cents,active)
    values ($1,$2,'Synthetic service',30,0,true)`, [service,s.id]);
  await q(`insert into public.appointments
     (id,studio_id,practitioner_id,client_id,service_id,starts_at,ends_at,duration_minutes,status,cancellation_token_hash)
    select $1,$2,p.id,$3,$4,now()+make_interval(hours=>$7),now()+make_interval(hours=>$7,mins=>30),30,'confirmed',$5
      from public.practitioners p where p.studio_id=$2 and p.user_id=$6`,
    [appointment,s.id,client,service,randomBytes(32).toString("hex"),s.owner,hours]);
  const c = (await q(`select result,starts_at::text,generation::text,claim_token::text
    from public.claim_appointment_reminder_v2($1,'sms',$2,now()+make_interval(hours=>$3),now()+make_interval(hours=>$4))`,
  [appointment,kind,hours-1,hours+1])).rows[0]!;
  expect(c.result).toBe("claimed");
  const digest = (v: string) => createHash("sha256").update(appointment + "\n" + v).digest("hex");
  const args = [appointment,kind,c.generation,c.claim_token,c.starts_at,s.id,client,digest(to)];
  const call = `select public.begin_appointment_reminder_handoff(
    $1::uuid,'sms',$2,$3::bigint,$4::timestamptz,$5::timestamptz,$6,$7,$8,'UTC',false`;
  const old = async (tx = q) => (await tx(call + ") as ok",args)).rows[0]!.ok;
  const handoff = async (shared = "over", tx = q, route = sender, ring = hashes(to), prefix = "") => {
    const reach = shared.startsWith("+") ? digest(shared) : shared;
    return (await tx(call + ",$9,$10,$11::jsonb,$12::text[]) as ok",
      [...args,prefix + digest(route),reach,JSON.stringify(ring.p_phone_hashes),ring.p_key_ids])).rows[0]!.ok;
  };
  const sharedHandoff = (mode: "counted" | "listed", shared = sender, route = sender) =>
    handoff(shared,q,route,hashes(to),mode + ":");
  const state = async (tx = q) => (await tx(`select state from public.appointment_reminder_deliveries
    where appointment_id=$1 and channel='sms' and kind=$2`, [appointment,kind])).rows[0]!.state;
  return { appointment, client, to, old, handoff, sharedHandoff, state };
}

async function canadianSender(q: UserQuery, s: Studio, phone: string) {
  const account = sid("AC");
  const service = sid("MG");
  await q("insert into public.studio_twilio_accounts(studio_id,account_sid,state) values ($1,$2,'active')", [s.id,account]);
  const c = (await q("select * from public.claim_studio_sms_provisioning($1,$2,'CA','416',$3)", [s.id,s.owner,phone])).rows[0]!;
  expect(c.result).toBe("claimed");
  expect((await q("select public.finalize_studio_sms_provisioning($1,$2,$3,$4,$5,$6,true) as result",
    [s.id,c.claim_key,c.lease_generation,phone,sid("PN"),service])).rows).toEqual([{ result: "activated" }]);
  await q(`insert into public.studio_sms_sender_campaign_bindings
    (studio_id,sender_id,phone_number,messaging_service_sid,campaign_sid,campaign_status,context,checked_at,verified_at)
    values ($1,$2,$3,$4,$5,'verified','evidence',now(),now())`,[s.id,c.sender_id,phone,service,sid("QE")]);
  expect((await q("select * from public.resolve_approved_studio_sms_sender($1)",[s.id])).rows)
    .toEqual([{ phone_number: phone, messaging_service_sid: service }]);
  return account;
}

describe("0740 Canadian reminder route after the shared reservation", () => {
  it.each(["last part", "closed", "own number", "changed attribution"] as const)(
    "rechecks the counted route without recharging at the handoff (%s)", condition =>
      inRolledBackTx(async (q) => {
        const s = await studio(q,"CA");
        const from = "+14165550194";
        await q(ACCEPTED_PLAN_SQL,[s.id]);
        const configured = await q(`select public.configure_canadian_enrollment('controlled',array[$1::uuid],
          enrollment_revision,gen_random_uuid()) as revision from public.shared_texting_switch`,[s.id]);
        expect(configured.rows[0]!.revision).toBeTruthy();
        await q(OPEN_CANADA_SQL);
        expect((await q(`select public.enroll_canadian_texting($1,$2,enrollment_revision,'shared_texting_agreement_v2',
          'Synthetic owner agreement',
          jsonb_build_object('confirmation', t.send_confirmation_sms, 'day', t.send_24h_sms_reminders,
            'hours', t.send_2h_sms_reminders, 'waitlist', t.send_waitlist_invitation_sms)) as result
          from public.shared_texting_switch join public.studios t on t.id=$1`,[s.id,s.owner])).rows)
          .toEqual([{ result: "turned_on" }]);
        await q("update public.texting_limit_settings set studio_day_parts=1");
        const reminder = await preparedReminder(q,s,from);
        expect((await q("select decision from public.reserve_shared_texts($1,1)",[s.id])).rows).toEqual([{ decision: "open" }]);
        expect((await q("select decision from public.shared_texting_limit_state($1,1)",[s.id])).rows)
          .toEqual([{ decision: "studio_day" }]);
        if (condition === "closed") {
          expect((await q("select result from public.set_shared_texting_open(false,public.shared_texting_count_if(true),'fixture')")).rows)
            .toEqual([{ result: "closed" }]);
        } else if (condition === "own number") {
          await canadianSender(q,s,"+14165550193");
        } else if (condition === "changed attribution") {
          const other = "+14165550192";
          await q("select public.register_sms_platform_number($1,null,'fixture-0740')",[other]);
          expect((await q("select public.attribute_legacy_sms_stops($1,'fixture-0740')->>'result' as result",[other])).rows)
            .toEqual([{ result: "attributed" }]);
        }
        expect(await reminder.handoff(from)).toBe(false);
        expect(await reminder.sharedHandoff("counted","unknown")).toBe(false);
        expect(await reminder.sharedHandoff("counted","+14165550191")).toBe(false);
        expect(await reminder.sharedHandoff("counted")).toBe(condition === "last part");
        expect(await reminder.state()).toBe(condition === "last part" ? "pending" : "prepared");
        expect(await reminder.sharedHandoff("counted")).toBe(false);
        expect((await q("select parts from public.studio_shared_texting_days where studio_id=$1",[s.id])).rows)
          .toEqual([{ parts: 1 }]);
      }));

  it("preserves the unmetered Canadian list without an agreement and refuses an unapproved or counted route", () =>
    inRolledBackTx(async (q) => {
      const s = await studio(q,"CA");
      const reminder = await preparedReminder(q,s,"+14165550194");
      expect(await reminder.sharedHandoff("counted")).toBe(false);
      expect(await reminder.handoff()).toBe(false);
      expect(await reminder.sharedHandoff("listed","unknown")).toBe(false);
      expect(await reminder.sharedHandoff("listed","over")).toBe(true);
      expect((await q("select parts from public.studio_shared_texting_days where studio_id=$1",[s.id])).rows).toEqual([]);
    }));

  it("never treats a non-Canadian sender as listed or counted", () => inRolledBackTx(async (q) => {
    const s = await studio(q,"US");
    const reminder = await preparedReminder(q,s,"+14165550194");
    expect(await reminder.sharedHandoff("listed")).toBe(false);
    expect(await reminder.sharedHandoff("counted")).toBe(false);
    expect(await reminder.state()).toBe("prepared");
  }));
});

async function managed(q: UserQuery, funding: "paid" | "sponsored", period = "2 hours") {
  const s = await enabled(q);
  const payment = funding === "paid" ? await pay(q,s) : null;
  if (funding === "sponsored") {
    const agreement = await q(`insert into public.hone_studio_agreements (
        studio_id, version, state, plan, practitioner_limit, receptionist_limit, arrangement, list_price_minor, statement,
        text_version, basis, sent_at, accepted_at, accepted_by, accepted_email, terms_version, privacy_version,
        created_by, created_by_email)
      select $1,1,'accepted','studio',3,1,'complimentary',9900,
        '{"headline":"Fixture","rows":[],"sentences":[]}'::jsonb,'fixture','owner_accepted',now(),now(),u.id,u.email,
        public.current_terms_version(),public.current_privacy_version(),gen_random_uuid(),'operator@harness.local'
        from auth.users u where u.id=$2 returning id`, [s.id,s.owner]);
    expect((await q(`select public.record_us_texting_decision(5,'sponsor',gen_random_uuid(),$1,'synthetic-operator',
      $2,$3,clock_timestamp()+$4::interval)::integer n`, [s.id,s.owner,agreement.rows[0]!.id,period])).rows).toEqual([{ n: 6 }]);
  }
  const c = await claim(q,s);
  await selectConsent(q,s);
  expect(await c.buy()).toBe("allowed");
  await c.park();
  await c.approve();
  expect(await c.activate()).toBe("activated");
  expect(await entitlement(q,s,"send")).toBe(funding);
  return { s, payment, ...c };
}

async function accepted(q: UserQuery, period = "2 hours", choices = pilotChoices(5)) {
  const s = await enabled(q);
  expect(await record(q,s,"offer",4,period)).toBe("offered");
  expect(await accept(q,s,choices)).toBe("accepted");
  return s;
}

async function active(q: UserQuery, period = "2 hours", choices = pilotChoices(5)) {
  const s = await accepted(q,period,choices);
  expect(await record(q,s,"provision")).toBe("recorded");
  const c = await claim(q,s);
  await selectConsent(q,s);
  expect(await c.buy()).toBe("allowed");
  await c.park();
  expect(await record(q,s,"filing")).toBe("recorded");
  await c.approve();
  expect(await record(q,s,"launch")).toBe("recorded");
  expect(await c.activate()).toBe("activated");
  return { s, ...c };
}

async function refused(q: UserQuery, command: string, code = "23514") {
  await q("savepoint pilot_refused");
  await expect(q(command)).rejects.toMatchObject({ code });
  await q("rollback to savepoint pilot_refused");
  await q("release savepoint pilot_refused");
}

const clientScope = async (q: UserQuery, id: string | null) =>
  (await q("select public.client_sms_scope($1) as r", [id])).rows[0]!.r;

describe("0740 personal agreement at the last possible decision", () => {
  it.each([1,2,3,4,5,6,7])("records only the exact offered categories and intervals (%i)", mask =>
    inRolledBackTx(async (q) => {
      const { s, phone } = await active(q,"2 hours",pilotChoices(mask));
      const proof = pilotReceipt(mask);
      expect(proof.version).toBe(`appointment_sms_pilot_v1_${mask}`);
      expect(await clientScope(q,s.id)).toEqual(proof.scope);
      const r = await preparedReminder(q,s,phone,"reminder_2h",undefined,null);
      const other = await preparedReminder(q,s,phone,"reminder_24h",r.to,null);
      expect((await q(`select public.record_sms_consent($1,$2,$3,array['appointment_reminders']::public.sms_consent_purpose[],
        'Previous ordinary wording','appointment_sms_consent_v4') as n`, [s.id,r.client,r.to])).rows).toEqual([{ n: 0 }]);
      expect(await recordChoice(q,s,r,pilotReceipt(mask === 7 ? 1 : 7))).toBe(0);
      expect(await recordChoice(q,s,r,{ ...proof, words: proof.words.replace("Fixture", "Another studio") })).toBe(0);
      expect(await recordChoice(q,s,r,{ ...proof, purposes: [...proof.purposes,...proof.purposes] })).toBe(0);
      expect(await recordChoice(q,s,{ ...r,to: "+14165550189" },proof)).toBe(0);
      expect(await recordChoice(q,s,r,proof)).toBe((mask & 1 ? 1 : 0) + (mask & 6 ? 1 : 0));
      expect(await currentChoice(q,s,r)).toEqual({
        confirmation: mask & 1 ? proof.version : "", reminder: mask & 6 ? proof.version : "", agreement: "current",
      });
      expect(await currentChoice(q,s,other)).toEqual({ confirmation: "", reminder: "", agreement: "needed" });
      expect((await q(`select purpose,wording_text from public.sms_consent_events
        where studio_id=$1 and client_id=$2 and source='public_booking' order by purpose::text`,
      [s.id,r.client])).rows).toEqual(proof.purposes.map(purpose => ({ purpose, wording_text: proof.words })));
      expect((await q(`select count(distinct created_at)::int n from public.sms_consent_events
        where studio_id=$1 and client_id=$2 and source='public_booking'`,[s.id,r.client])).rows).toEqual([{ n: 1 }]);
      await q("update public.clients set phone='+14165550189' where id=$1",[r.client]);
      await q("update public.clients set phone=$2 where id=$1",[r.client,r.to]);
      expect(await currentChoice(q,s,r)).toEqual({ confirmation: "", reminder: "", agreement: "needed" });
    }));

  it.each([["reminder_2h",2],["reminder_24h",4]] as const)(
    "reopening the other interval cannot authorize %s after the client signed only one", (kind,mask) =>
      inRolledBackTx(async (q) => {
        const { s, phone, account } = await active(q,"2 hours",pilotChoices(7));
        const r = await preparedReminder(q,s,phone,kind,undefined,null);
        await q(`update public.studios set send_confirmation_sms=false,
          send_24h_sms_reminders=$2,send_2h_sms_reminders=$3 where id=$1`, [s.id,mask===2,mask===4]);
        const proof = pilotReceipt(mask);
        expect(await recordChoice(q,s,r,proof)).toBe(1);
        expect((await currentChoice(q,s,r)).agreement).toBe("current");
        await q("update public.studios set send_24h_sms_reminders=true,send_2h_sms_reminders=true where id=$1",[s.id]);
        expect(await currentChoice(q,s,r)).toEqual({ confirmation: "", reminder: proof.version, agreement: "needed" });
        expect(await reserve(q,account,`appointment_${kind}`)).toBe("open");
        expect(await r.handoff()).toBe(false);
        expect(await r.state()).toBe("prepared");
        expect(await recordChoice(q,s,r,proof)).toBe(0);
        expect(await recordChoice(q,s,r,pilotReceipt(6))).toBe(1);
        expect(await r.handoff()).toBe(true);
        expect(await r.handoff()).toBe(false);
      }));

  it("uses only the most recent complete answer, even where an older receipt also covered reminders", () =>
    inRolledBackTx(async (q) => {
      const { s, phone, account } = await active(q,"2 hours",pilotChoices(7));
      const r = await preparedReminder(q,s,phone,"reminder_2h",undefined,null);
      expect(await recordChoice(q,s,r,pilotReceipt(7))).toBe(2);
      await q("update public.studios set send_24h_sms_reminders=false,send_2h_sms_reminders=false where id=$1",[s.id]);
      expect(await recordChoice(q,s,r,pilotReceipt(1))).toBe(1);
      expect((await currentChoice(q,s,r)).reminder).toBe("");
      await q("update public.studios set send_24h_sms_reminders=true,send_2h_sms_reminders=true where id=$1",[s.id]);
      expect(await currentChoice(q,s,r)).toEqual({ confirmation: pilotReceipt(1).version, reminder: "", agreement: "needed" });
      expect((await q("select count(*)::int as n from public.sms_consent_events where client_id=$1 and source='public_booking'",
        [r.client])).rows).toEqual([{ n: 3 }]);
      expect(await reserve(q,account,"appointment_reminder_2h")).toBe("open");
      expect(await r.handoff()).toBe(false);
    }));

  it.each(["client_portal","practitioner_requested"] as const)(
    "enforces a named one-category agreement and consumes the %s renewal only once", source =>
      inRolledBackTx(async (q) => {
        const { s, phone } = await active(q,"2 hours",pilotChoices(4));
        const r = await preparedReminder(q,s,phone,"reminder_2h",undefined,null);
        const ring = hashes(r.to);
        const email = source === "practitioner_requested" ? "test-renewal@harness.local" : "";
        const session = source === "client_portal" ? randomUUID() : null;
        if (email) await q("update public.clients set email=$2 where id=$1",[r.client,email]);
        if (session) await q(`insert into public.client_portal_sessions (id,studio_id,client_id,session_token_hash,expires_at,scope)
          values ($1,$2,$3,encode(sha256(convert_to($1::uuid::text,'UTF8')),'hex'),now()+interval '1 hour','full')`,
        [session,s.id,r.client]);
        const data = [s.id,r.client,r.to,email,JSON.stringify(ring.p_phone_hashes),ring.p_key_ids];
        const revision = async () => (await q(`select public.sms_renewal_context($1,$2,$3,$4,$5::jsonb,$6::text[])->>'revision' as current`,
          data)).rows[0]!.current;
        const old = await revision();
        expect(old).toEqual(expect.any(String));
        const proof = pilotReceipt(4);
        const renew = async (version: string, words: string) => (await q(`select public.renew_appointment_sms_consent(
          $1,$2,$3,$4,$5::jsonb,$6::text[],$7,$8,$9,$10,$11) as n`, [...data,old,words,version,source,session])).rows[0]!.n;
        expect(await renew("appointment_sms_consent_v4",proof.words)).toBe(0);
        expect(await renew(proof.version,proof.words+" ")).toBe(0);
        await q("update public.studios set send_2h_sms_reminders=false where id=$1",[s.id]);
        expect(await renew(proof.version,proof.words)).toBe(0);
        await q("update public.studios set send_2h_sms_reminders=true where id=$1",[s.id]);
        expect(await renew(proof.version,proof.words)).toBe(1);
        expect(await renew(proof.version,proof.words)).toBe(0);
        expect(await currentChoice(q,s,r)).toEqual({ confirmation: "", reminder: proof.version, agreement: "renewed" });
        expect(await revision()).toBeNull();
      }));
});

describe("0740 client purpose restrictions", () => {
  const subset = { confirmations: true, reminder_24h: false, reminder_2h: true };

  it("limits only the enrolled studio without treating an offer as an active number", () => inRolledBackTx(async (q) => {
    const s = await enabled(q);
    const ca = await studio(q,"CA");
    const other = await studio(q);
    expect(await clientScope(q,null)).toBe("closed");
    expect(await clientScope(q,randomUUID())).toBe("closed");
    expect(await clientScope(q,s.id)).toBe("ordinary");
    expect(await record(q,s,"offer")).toBe("offered");
    expect(await clientScope(q,s.id)).toBe("closed");
    expect(await accept(q,s)).toBe("accepted");
    expect(await clientScope(q,s.id)).toBe("closed");
    expect(await clientScope(q,ca.id)).toBe("ordinary");
    expect(await clientScope(q,other.id)).toBe("ordinary");
    expect(await withdraw(q,s)).toBe("revoked");
    expect(await clientScope(q,s.id)).toBe("closed");
  }));

  it("intersects an active owner's selection with current switches and never reserves capacity for a read", () => inRolledBackTx(async (q) => {
    const { s, account } = await active(q);
    expect(await clientScope(q,s.id)).toEqual(subset);
    await q("update public.studios set send_confirmation_sms=false where id=$1",[s.id]);
    expect(await clientScope(q,s.id)).toEqual({ ...subset, confirmations: false });
    await q("update public.studios set send_2h_sms_reminders=false where id=$1",[s.id]);
    expect(await clientScope(q,s.id)).toBe("closed");
    await q("update public.studios set send_2h_sms_reminders=true,send_confirmation_sms=true where id=$1",[s.id]);
    expect(await clientScope(q,s.id)).toEqual(subset);
    expect((await q("select count(*)::int as n from public.us_sms_pilot_events where studio_id=$1 and action='reserve'",[s.id])).rows)
      .toEqual([{ n: 0 }]);
    expect(await reserve(q,account,"appointment_confirmation",3)).toBe("open");
    expect(await clientScope(q,s.id)).toEqual(subset);
    expect(await reserve(q,account,"appointment_reminder_2h")).toBe("open");
    expect(await clientScope(q,s.id)).toBe("closed");
  }));

  it("closes offers on an inbound hold, pause, unverifiable owner, loss of eligibility or withdrawal", () => inRolledBackTx(async (q) => {
    const { s, account } = await active(q);
    await q("update public.studio_twilio_accounts set inbound_unchecked_at=clock_timestamp() where account_sid=$1",[account]);
    expect(await clientScope(q,s.id)).toBe("closed");
    await q("update public.studio_twilio_accounts set inbound_unchecked_at=null where account_sid=$1",[account]);
    expect(await clientScope(q,s.id)).toEqual(subset);
    await q("select public.set_studio_sms_pause($1,true,'fixture','synthetic pause')",[s.id]);
    expect(await clientScope(q,s.id)).toBe("closed");
    await q("select public.set_studio_sms_pause($1,false,'fixture','synthetic resume')",[s.id]);
    await q("update auth.users set email_confirmed_at=null where id=$1",[s.owner]);
    expect(await clientScope(q,s.id)).toBe("closed");
    await q("update auth.users set email_confirmed_at=now() where id=$1",[s.owner]);
    await decide(q,5,"exclude",s.id);
    expect(await clientScope(q,s.id)).toBe("closed");
    await decide(q,6,"include",s.id);
    expect(await clientScope(q,s.id)).toEqual(subset);
    expect(await withdraw(q,s)).toBe("revoked");
    expect(await clientScope(q,s.id)).toBe("closed");
    expect(await reserve(q,account)).toBe("not_on");
  }));

  it("keeps appointment change delivery disabled and lets the owner turn stale settings off", () => inRolledBackTx(async (q) => {
    const s = await enabled(q);
    await q("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: s.owner, role: "authenticated" })]);
    const changes = async (on: boolean | null) =>
      (await q("select public.owner_appointment_change_sms($1,$2,$2) as r",[s.id,on])).rows[0]!.r;
    expect(await changes(true)).toEqual({ cancellations: true, reschedules: true });
    expect(await record(q,s,"offer")).toBe("offered");
    expect(await changes(null)).toEqual({ cancellations: false, reschedules: false });
    await q("savepoint blocked_owner_change");
    await expect(changes(true)).rejects.toMatchObject({ code: "42501" });
    await q("rollback to savepoint blocked_owner_change");
    await q("release savepoint blocked_owner_change");
    expect(await changes(false)).toEqual({ cancellations: false, reschedules: false });
    expect((await q("select cancellations,reschedules from public.appointment_change_sms_settings where studio_id=$1",[s.id])).rows)
      .toEqual([{ cancellations: false, reschedules: false }]);
  }));

  it("keeps existing appointment change consent withdrawable while refusing stale portal offers", () => inRolledBackTx(async (q) => {
    const { s, phone } = await active(q);
    const { client } = await pilotReminder(q,s,phone);
    const session = randomUUID();
    await q(`insert into public.client_portal_sessions (id,studio_id,client_id,session_token_hash,expires_at,scope)
      values ($1,$2,$3,encode(sha256(convert_to($1::uuid::text,'UTF8')),'hex'),now()+interval '1 hour','full')`,
      [session,s.id,client]);
    await q("insert into public.appointment_change_sms_settings(studio_id,cancellations,reschedules) values($1,true,true)",[s.id]);
    await q(`insert into public.appointment_change_sms_choices(studio_id,client_id,accepted,contact_revision,
      authority,sender_tag,wording_version,wording_text)
      values ($1,$2,true,gen_random_uuid(),repeat('a',64),repeat('b',64),'appointment_changes_v1','Synthetic prior choice')`,
      [s.id,client]);
    const state = async () => (await q("select public.appointment_change_sms_consent($1,$2,$3,'status') as r",
      [s.id,client,session])).rows[0]!.r;
    const before = await state();
    expect(before).toEqual({ accepting: false, withdrawal: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const revoke = async () => (await q("select public.appointment_change_sms_consent($1,$2,$3,'withdraw',p_revision=>$4) as r",
      [s.id,client,session,before.withdrawal])).rows[0]!.r;
    expect(await revoke()).toBe(true);
    expect(await revoke()).toBeNull();
    expect(await state()).toEqual({ accepting: false, withdrawal: null });
    expect((await q("select accepted from public.appointment_change_sms_choices where client_id=$1 order by seq",[client])).rows)
      .toEqual([{ accepted: true },{ accepted: false }]);
  }));
});

describe("0740 authority and the owner receipt", () => {
  it("only a named US member may receive one strictly bounded offer and no other account inherits it", () => inRolledBackTx(async (q) => {
    const s = await enabled(q);
    const other = await studio(q);
    const ca = await studio(q,"CA");
    expect(await record(q,ca,"offer")).toBe("denied");
    expect(await record(q,other,"offer")).toBe("denied");
    expect(await entitlement(q,other)).toBe("no_plan");
    expect(await record(q,{ ...s, owner: other.owner },"offer")).toBe("denied");
    for (const n of [0,-1,501]) expect(await record(q,s,"offer",n)).toBe("denied");
    for (const period of ["-1 hour","0 seconds","721 hours"]) expect(await record(q,s,"offer",1,period)).toBe("denied");
    await q("update public.texting_limit_settings set studio_day_parts=8");
    expect(await record(q,s,"offer",9)).toBe("denied");
    expect(await record(q,s,"offer",8,"720 hours")).toBe("offered");
    await decide(q,5,"include",other.id);
    expect(await record(q,other,"offer")).toBe("denied");
    expect(await record(q,s,"provision")).toBe("denied");
    expect(await read(q,other)).toEqual({ state: "unavailable" });
    expect(await read(q,{ ...s, owner: other.owner })).toEqual({ state: "unavailable" });
    expect(await entitlement(q,s)).toBe("no_plan");
    const offer = await read(q,s);
    expect(offer).toEqual({ grant_id: s.grant, state: "offered", expires_at: expect.any(String),
      terms_version: terms, max_parts: 8, confirmations: false, reminder_24h: false, reminder_2h: false });
    expect(new Date(offer.expires_at).toISOString()).toBe(offer.expires_at);
    expect(await withdraw(q,s)).toBe("revoked");
    expect(await accept(q,s)).toBe("denied");
    expect(await record(q,s,"offer")).toBe("denied");
    expect(await record(q,other,"offer")).toBe("offered");
    expect(await entitlement(q,other)).toBe("no_plan");
  }));

  it("requires the verified current owner, original terms and a positive explicit subset even when all switches are already on", () => inRolledBackTx(async (q) => {
    const s = await enabled(q);
    const other = await studio(q);
    expect(await record(q,s,"offer")).toBe("offered");
    const original = await read(q,s);
    expect(await accept(q,other)).toBe("denied");
    expect(await accept(q,{ ...s, grant: other.grant })).toBe("denied");
    expect(await accept(q,{ ...s, owner: other.owner })).toBe("denied");
    expect(await accept(q,s,[true,true,true],"us_sms_pilot_old")).toBe("denied");
    expect(await accept(q,s,[false,false,false])).toBe("denied");
    expect(await accept(q,s,[true,null,false])).toBe("denied");
    await q("update auth.users set email_confirmed_at=null where id=$1", [s.owner]);
    expect(await read(q,s)).toEqual({ state: "unavailable" });
    expect(await accept(q,s)).toBe("denied");
    await q("update auth.users set email_confirmed_at=now() where id=$1", [s.owner]);
    await q("select public.set_studio_sms_pause($1,true,'fixture','synthetic pause')", [s.id]);
    expect(await accept(q,s)).toBe("denied");
    await q("select public.set_studio_sms_pause($1,false,'fixture','synthetic resume')", [s.id]);
    expect(await accept(q,s)).toBe("accepted");
    expect(await accept(q,s)).toBe("already_accepted");
    expect(await accept(q,s,[true,true,true])).toBe("denied");
    expect(await read(q,s)).toEqual({ ...original, state: "accepted", confirmations: true, reminder_2h: true });
    expect(await withdraw(q,{ ...s, owner: other.owner })).toBe("denied");
    await decide(q,5,"off");
    expect(await withdraw(q,s)).toBe("revoked");
    expect(await withdraw(q,s)).toBe("revoked");
    expect(await read(q,s)).toEqual({ ...original, state: "revoked", confirmations: true, reminder_2h: true });
    expect(await accept(q,s)).toBe("denied");
    expect((await q("select action from public.us_sms_pilot_events order by action")).rows)
      .toEqual([{ action: "accept" },{ action: "offer" },{ action: "withdraw" }]);
  }));

  it.each(["claim","paid","checkout","0662"] as const)("refuses prior %s evidence, including changes between offer and acceptance", (conflict) =>
    inRolledBackTx(async (q) => {
      const s = await enabled(q);
      expect(await record(q,s,"offer")).toBe("offered");
      if (conflict === "claim") await claim(q,s);
      if (conflict === "paid") await pay(q,s);
      if (conflict === "checkout") await checkout(q,s);
      if (conflict === "0662") await q(`insert into public.studio_text_choices(studio_id,confirmations,reminder_24h,reminder_2h)
        values ($1,true,true,true)`, [s.id]);
      expect(await accept(q,s)).toBe("denied");
      expect(await withdraw(q,s)).toBe("revoked");
      expect(await record(q,{ ...s, grant: randomUUID() },"offer")).toBe("denied");
      if (conflict === "paid") expect(await entitlement(q,s)).toBe("paid");
    }));

  it("excludes stale 0662 choices throughout an offer and acceptance, including after withdrawal", () => inRolledBackTx(async (q) => {
    const s = await enabled(q);
    const ordinary = await studio(q);
    expect(await kinds(q,s)).toEqual({ open: true, chosen: null });
    expect(await record(q,s,"offer")).toBe("offered");
    expect(await kinds(q,s)).toEqual({ open: false, chosen: null });
    expect(await saveKinds(q,s)).toBe("not_open");
    expect(await saveKinds(q,ordinary)).toBe("saved");
    expect(await accept(q,s)).toBe("accepted");
    expect(await saveKinds(q,s)).toBe("not_open");
    expect(await withdraw(q,s)).toBe("revoked");
    expect(await saveKinds(q,s)).toBe("not_open");
    expect(await kinds(q,s)).toEqual({ open: false, chosen: null });
    expect((await q("select 1 from public.studio_text_choices where studio_id=$1", [s.id])).rows).toEqual([]);
  }));

  it("does not suppress 0662 after an unaccepted offer ends, or adopt a choice submitted first", () => inRolledBackTx(async (q) => {
    const s = await enabled(q);
    expect(await record(q,s,"offer")).toBe("offered");
    expect(await withdraw(q,s)).toBe("revoked");
    expect(await kinds(q,s)).toEqual({ open: true, chosen: null });
    expect(await saveKinds(q,s)).toBe("saved");
    expect(await record(q,{...s, grant:randomUUID()},"offer")).toBe("denied");
    expect(await entitlement(q,s)).toBe("no_plan");
  }));

  it("preserves ordinary paid setup, 0662 choices and both reservation routes if billing wins before acceptance", () => inRolledBackTx(async (q) => {
    const s = await enabled(q);
    expect(await record(q,s,"offer")).toBe("offered");
    await pay(q,s);
    expect(await entitlement(q,s)).toBe("paid");
    expect(await kinds(q,s)).toEqual({ open: true, chosen: null });
    expect(await saveKinds(q,s)).toBe("saved");
    expect(await accept(q,s)).toBe("denied");
    const c = await claim(q,s);
    await selectConsent(q,s);
    expect(await c.buy()).toBe("allowed");
    await c.park();
    await c.approve();
    expect(await c.activate()).toBe("activated");
    expect(await entitlement(q,s,"send")).toBe("paid");
    expect(await reserve(q,c.account,"appointment_confirmation",2)).toBe("open");
    expect(await clientScope(q,s.id)).toBe("ordinary");
    expect(await permitted(q,c.account)).toBe(true);
    expect(await legacy(q,c.account)).toBe("open");
    expect((await q("select parts from public.studio_texting_days where account_sid=$1",[c.account])).rows).toEqual([{ parts: 3 }]);
    expect((await q("select action from public.us_sms_pilot_events where studio_id=$1",[s.id])).rows).toEqual([{ action: "offer" }]);
  }));

  it("keeps billing available after pilot acceptance without automatically converting the sender or its choices", () => inRolledBackTx(async (q) => {
    const s = await accepted(q);
    expect(await record(q,s,"provision")).toBe("recorded");
    await pay(q,s);
    expect((await q("select public.studio_has_running_plan($1) as r", [s.id])).rows).toEqual([{ r: true }]);
    expect(await entitlement(q,s,"funding")).toBe("paid");
    expect(await entitlement(q,s)).toBe("billing_review");
    expect(await saveKinds(q,s)).toBe("not_open");
    expect(await withdraw(q,s)).toBe("revoked");
    expect(await entitlement(q,s)).toBe("sponsor_revoked");
    expect(await saveKinds(q,s)).toBe("not_open");
  }));

  it("holds the separate grant when its clock expires inside the same transaction", () => inRolledBackTx(async (q) => {
    const s = await enabled(q);
    expect(await record(q,s,"offer",1,"1 second")).toBe("offered");
    expect(await accept(q,s)).toBe("accepted");
    expect(await record(q,s,"provision")).toBe("recorded");
    expect(await entitlement(q,s)).toBe("sponsored");
    await q("select pg_sleep(1.05)");
    expect(await entitlement(q,s)).toBe("sponsor_expired");
    expect((await read(q,s)).state).toBe("expired");
    expect(await accept(q,s)).toBe("denied");
    expect(await record(q,s,"filing")).toBe("denied");
  }));
});

describe("0740 operational gates and the final lock", () => {
  it("does not turn a general opening into permission to provision, file or launch, or create a plan", () => inRolledBackTx(async (q) => {
    const s = await accepted(q);
    expect(await entitlement(q,s,"funding")).toBe("no_plan");
    expect(await entitlement(q,s,"setup")).toBe("out_of_scope");
    expect(await record(q,s,"filing")).toBe("denied");
    expect(await record(q,s,"launch")).toBe("denied");
    expect(await record(q,s,"provision")).toBe("recorded");
    expect(await entitlement(q,s)).toBe("sponsored");
    const c = await claim(q,s);
    expect(await c.buy()).toBe("no_plan");
    await selectConsent(q,s);
    expect(await c.buy()).toBe("allowed");
    expect(await c.buy()).toBe("reconcile");
    await c.park();
    expect(await entitlement(q,s,"filing")).toBe("out_of_scope");
    expect(await record(q,s,"filing")).toBe("recorded");
    expect(await entitlement(q,s,"filing")).toBe("sponsored");
    expect(await entitlement(q,s,"correction")).toBe("sponsored");
    await c.approve();
    expect(await c.activate()).toBe("launch_held");
    expect(await reserve(q,c.account)).toBe("not_on");
    await decide(q,5,"launch_off");
    expect(await record(q,s,"launch")).toBe("recorded");
    expect(await c.activate()).toBe("launch_held");
    await decide(q,6,"launch_pilot");
    expect(await c.activate()).toBe("activated");
    expect(await entitlement(q,s,"send")).toBe("sponsored");
    expect((await q(`select send_confirmation_sms,send_24h_sms_reminders,send_2h_sms_reminders,
      send_waitlist_invitation_sms from public.studios where id=$1`, [s.id])).rows).toEqual([{
      send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true, send_waitlist_invitation_sms: true,
    }]);
    expect((await q("select * from public.hone_admin_subscriptions($1)",[s.id])).rows).toEqual([]);
    expect((await q("select 1 from public.hone_studio_agreements where studio_id=$1",[s.id])).rows).toEqual([]);
    expect((await q("select 1 from public.hone_signup_attempts where studio_id=$1 or target_studio_id=$1",[s.id])).rows).toEqual([]);
    expect((await q("select public.studio_has_running_plan($1) as r",[s.id])).rows).toEqual([{ r: false }]);
  }));

  it("limits the whole term by parts and purpose, without using old switch values or the purpose-free RPC", () => inRolledBackTx(async (q) => {
    const { s, account } = await active(q);
    expect(await legacy(q,account)).toBe("not_on");
    for (const purpose of ["appointment_reminder_24h","waitlist_invitation","waitlist_join_acknowledgement",
      "appointment_reschedule","appointment_cancellation","unrecognized"]) {
      expect(await reserve(q,account,purpose)).toBe("not_on");
    }
    await q("update public.studios set send_confirmation_sms=false where id=$1", [s.id]);
    expect(await reserve(q,account)).toBe("not_on");
    await q("update public.studios set send_confirmation_sms=true where id=$1", [s.id]);
    await q("update public.studio_twilio_accounts set inbound_unchecked_at=clock_timestamp() where account_sid=$1", [account]);
    expect(await reserve(q,account)).toBe("unchecked_texts");
    await q("update public.studio_twilio_accounts set inbound_unchecked_at=null where account_sid=$1", [account]);
    expect(await reserve(q,account,"appointment_confirmation",3)).toBe("open");
    expect(await reserve(q,account,"appointment_reminder_2h",2)).toBe("not_on");
    expect(await reserve(q,account,"appointment_reminder_2h")).toBe("open");
    expect(await reserve(q,account)).toBe("not_on");
    expect((await q("select parts from public.studio_texting_days where account_sid=$1", [account])).rows).toEqual([{ parts: 4 }]);
    expect((await q("select purpose,parts from public.us_sms_pilot_events where action='reserve' order by purpose")).rows).toEqual([
      { purpose: "appointment_confirmation", parts: 3 }, { purpose: "appointment_reminder_2h", parts: 1 },
    ]);
  }));

  it.each(["last part","withdrawal","expiry"] as const)("rechecks %s at the 0507 handoff without charging again", (condition) =>
    inRolledBackTx(async (q) => {
      const { s, account, phone } = await active(q, condition === "expiry" ? "2 seconds" : "2 hours");
      const reminder = await pilotReminder(q,s,phone);
      expect(await reminder.state()).toBe("prepared");
      expect(await reminder.handoff()).toBe(false);
      expect(await permitted(q,account,"appointment_reminder_2h")).toBe(false);
      expect(await reserve(q,account,"appointment_confirmation",3)).toBe("open");
      expect(await reminder.handoff()).toBe(false);
      expect(await reserve(q,account,"appointment_reminder_2h")).toBe("open");
      expect(await reminder.old()).toBe(false);
      expect(await reminder.handoff("over",q,"+14165550191")).toBe(false);
      expect(await permitted(q,account)).toBe(true);
      expect(await permitted(q,account,"appointment_reminder_2h")).toBe(true);
      expect(await permitted(q,account,"appointment_reminder_24h")).toBe(false);
      if (condition === "withdrawal") expect(await withdraw(q,s)).toBe("revoked");
      if (condition === "expiry") {
        await q(`select pg_sleep(greatest(0,extract(epoch from (expires_at-clock_timestamp())))::double precision+0.03)
          from public.us_sms_pilot_events where grant_id=$1 and action='offer'`, [s.grant]);
        expect((await read(q,s)).state).toBe("expired");
      }
      const allowed = condition === "last part";
      expect(await permitted(q,account)).toBe(allowed);
      expect(await reminder.handoff()).toBe(allowed);
      expect(await reminder.handoff()).toBe(false);
      expect(await reminder.state()).toBe(allowed ? "pending" : "prepared");
      expect((await q("select parts from public.studio_texting_days where account_sid=$1",[account])).rows).toEqual([{ parts: 4 }]);
    }));

  it("waits behind an inbound writer and vetoes a newly committed STOP hold before a sponsored handoff", () =>
    inRolledBackTx(async (q) => {
      const { s, account, phone } = await active(q);
      const reminder = await preparedReminder(q,s,phone,"reminder_2h",undefined,null);
      // The booking and the worker are separate transactions in service. Keep the fixture
      // rollback-only while releasing the booking's phone lock before the second connection.
      await q("savepoint booking");
      expect(await recordChoice(q,s,reminder,pilotReceipt(5))).toBe(2);
      const cols = "studio_id,client_id,phone_e164,purpose,source,wording_text,wording_version,created_at";
      const events = (await q(`select jsonb_agg(r) as rows from (select ${cols} from public.sms_consent_events
        where studio_id=$1 and client_id=$2 and source='public_booking') r`,[s.id,reminder.client])).rows[0]!.rows;
      expect(events).toHaveLength(2);
      await q("rollback to savepoint booking");
      await q(`insert into public.sms_consent_events (${cols})
        select ${cols} from jsonb_populate_recordset(null::public.sms_consent_events,$1::jsonb)`,[JSON.stringify(events)]);
      expect((await q("select * from public.us_sms_pilot_client_receipt($1,$2,$3)",
        [s.id,reminder.client,reminder.to])).rows).toEqual([{ choices: 5, origin: "public_booking" }]);
      expect(await reserve(q,account,"appointment_reminder_2h")).toBe("open");
      await q("set local lock_timeout='8s'");
      await q("savepoint before_race");
      expect(await reminder.handoff()).toBe(true);
      await q("rollback to savepoint before_race");
      expect(await reminder.state()).toBe("prepared");
      const pid = Number((await q("select pg_backend_pid() as pid")).rows[0]!.pid);
      let handoff: Promise<boolean> | undefined;
      try {
        await adminTx(async (writer) => {
          await writer("set local lock_timeout='3s'");
          const other = await studio(writer,"CA");
          await writer(`insert into public.clients(id,studio_id,name,phone)
            values (gen_random_uuid(),$1,'Synthetic second contact',$2)`,[other.id,reminder.to]);
          expect((await writer("select pg_try_advisory_xact_lock(hashtextextended('sms_keyword:' || $1::text,0)) as held",
            [reminder.to])).rows).toEqual([{ held: true }]);
          handoff = reminder.handoff();
          for (let i=0; i<150; i++) {
            const r = await writer("select pg_backend_pid()=any(pg_blocking_pids($1)) as waiting",[pid]);
            if (r.rows[0]!.waiting) {
              const out = await writer(`select public.record_signed_sms_keyword(
                $1,$2,'hold',null,'legacy',null,true,null,null,null) as result`,["+14165550194",reminder.to]);
              expect(out.rows[0]!.result).toMatchObject({ result: "held", held: 1 });
              return;
            }
            await new Promise((resolve) => setTimeout(resolve,10));
          }
          throw new Error("The handoff did not wait for the inbound writer");
        });
      } finally {
        if (handoff) expect(await handoff).toBe(false);
      }
      expect(await reminder.state()).toBe("prepared");
      expect((await q("select sms_opted_out_at is null as unchanged from public.clients where id=$1",[reminder.client])).rows)
        .toEqual([{ unchanged: true }]);
      expect((await q("select parts from public.studio_texting_days where account_sid=$1",[account])).rows).toEqual([{ parts: 1 }]);
    }));

  it("vetoes a repeated carrier STOP even with an older explained row stamp and requires the entire keyring", () =>
    inRolledBackTx(async (q) => {
      const { s, account, phone } = await active(q);
      const to = randomNanpTestNumber("555");
      const earlier = await keyword(q,"+14165550193",to,"stop","k1");
      const reminder = await pilotReminder(q,s,phone,to);
      await q(`update public.clients set sms_opted_out_at=(select occurred_at from public.sms_keyword_events where message_sid=$1),
        sms_opt_out_source='twilio_stop' where id=$2`,[earlier,reminder.client]);
      expect(await reserve(q,account,"appointment_reminder_2h")).toBe("open");
      const ring = hashes(to);
      const current = ring.p_phone_hashes.filter(h => h.key_id === "k2");
      expect(await reminder.handoff("over",q,phone,{ ...ring, p_phone_hashes: current })).toBe(false);
      expect(await reminder.handoff("over",q,phone,{ ...ring, p_phone_hashes: current, p_key_ids: ["k2"] })).toBe(false);
      await keyword(q,phone,to,"stop");
      expect(await reminder.handoff()).toBe(false);
      expect(await reminder.state()).toBe("prepared");
      await keyword(q,phone,to,"start");
      expect(await reminder.handoff()).toBe(true);
      expect(await reminder.handoff()).toBe(false);
    }));

  it.each(["reminder_24h","reminder_2h"] as const)("keeps Canadian %s sender scope and the shared-number hold", kind =>
    inRolledBackTx(async (q) => {
      const s = await studio(q,"CA");
      const sender = "+14165550193";
      const shared = "+14165550194";
      const independent = "+14165550195";
      await q(ACCEPTED_PLAN_SQL,[s.id]);
      const account = await canadianSender(q,s,sender);
      const reminder = await preparedReminder(q,s,sender,kind);
      expect(await reserve(q,account,"appointment_" + kind)).toBe("open");
      await q("savepoint before_lost_approval");
      await q("update public.studio_sms_sender_campaign_bindings set campaign_status='suspended',verified_at=null where studio_id=$1",[s.id]);
      expect(await reminder.handoff(shared)).toBe(false);
      expect(await reminder.state()).toBe("prepared");
      await q("rollback to savepoint before_lost_approval");
      const stop = await keyword(q,independent,reminder.to,"stop","k1");
      await q(`update public.clients set sms_opted_out_at=(select occurred_at from public.sms_keyword_events where message_sid=$1),
        sms_opt_out_source='twilio_stop' where id=$2`,[stop,reminder.client]);
      expect(await reminder.handoff("unknown")).toBe(false);
      expect(await reminder.handoff(shared,q,shared)).toBe(false);
      expect(await reminder.sharedHandoff("listed",shared,shared)).toBe(false);
      await keyword(q,shared,reminder.to,"stop");
      expect(await reminder.handoff(shared)).toBe(false);
      await keyword(q,shared,reminder.to,"start");
      expect(await reminder.handoff(shared,q,shared)).toBe(false);
      expect(await reminder.handoff(shared)).toBe(true);
      expect(await reminder.state()).toBe("pending");
    }));

  it("keeps a Canadian shared restart for a proven copy, and holds an independent STOP on the copied number", () =>
    inRolledBackTx(async (q) => {
      const s = await studio(q,"CA");
      const shared = "+14165550194";
      const own = "+14165550195";
      await q("select public.register_sms_platform_number($1,null,'fixture-0740')",[shared]);
      const reminder = await preparedReminder(q,s,shared);
      const stop = await keyword(q,shared,reminder.to,"stop");
      await q(`insert into public.sms_keyword_events(sender_e164,phone_hash,hash_key_id,kind,source,occurred_at)
        select $1,phone_hash,hash_key_id,'stop','carried_from_shared',occurred_at from public.sms_keyword_events where message_sid=$2`,[own,stop]);
      expect(await reminder.sharedHandoff("listed")).toBe(false);
      await q("select pg_sleep(0.003)");
      await keyword(q,shared,reminder.to,"start");
      await q("savepoint before_independent");
      await keyword(q,own,reminder.to,"stop");
      expect(await reminder.sharedHandoff("listed")).toBe(false);
      await q("rollback to savepoint before_independent");
      expect(await reminder.sharedHandoff("listed")).toBe(true);
    }));

  it("requires sender evidence on both paid and Canadian SMS, preserving unrelated history while vetoing a new STOP", () =>
    inRolledBackTx(async (q) => {
      const { s, phone, account } = await managed(q,"paid");
      const ca = await studio(q,"CA");
      const sender = "+14165550194";
      await keyword(q,sender,randomNanpTestNumber("555"),"stop");
      const paid = await preparedReminder(q,s,phone);
      const shared = await preparedReminder(q,ca,sender);
      expect(await reserve(q,account,"appointment_reminder_2h")).toBe("open");
      expect(await paid.old()).toBe(false);
      expect(await shared.old()).toBe(false);
      expect(await paid.state()).toBe("prepared");
      expect(await shared.state()).toBe("prepared");
      expect(await paid.handoff()).toBe(true);
      await q("savepoint before_stop");
      await keyword(q,sender,shared.to,"stop");
      expect(await shared.old()).toBe(false);
      expect(await shared.sharedHandoff("listed")).toBe(false);
      expect(await shared.state()).toBe("prepared");
      await q("rollback to savepoint before_stop");
      expect(await shared.old()).toBe(false);
      expect(await shared.sharedHandoff("listed")).toBe(true);
    }));

  it.each(["paid","sponsored"] as const)("rechecks the approved %s sender and funding after reserving the last part", funding =>
    inRolledBackTx(async (q) => {
      const { s, phone, account, payment } = await managed(q,funding);
      const reminder = await preparedReminder(q,s,phone,"reminder_24h");
      await q("update public.texting_limit_settings set studio_day_parts=1");
      expect(await reserve(q,account,"appointment_reminder_24h")).toBe("open");
      expect(await permitted(q,account,"appointment_reminder_24h")).toBe(true);
      expect(await reminder.handoff("over",q,"+18335550193")).toBe(false);
      await q("savepoint funded");
      if (funding === "paid") {
        await q("update public.hone_signup_attempts set canceled_at=now() where id=$1", [payment]);
      } else {
        await decide(q,6,"revoke",s.id);
      }
      expect(await permitted(q,account,"appointment_reminder_24h")).toBe(false);
      expect(await reminder.handoff()).toBe(false);
      expect(await reminder.state()).toBe("prepared");
      await q("rollback to savepoint funded");
      expect(await reminder.handoff()).toBe(true);
      expect(await reminder.handoff()).toBe(false);
      expect(await reminder.state()).toBe("pending");
      expect((await q("select parts from public.studio_texting_days where account_sid=$1",[account])).rows).toEqual([{ parts: 1 }]);
    }));

  it("vetoes an ordinary sponsor expiry during the phone lock wait", () =>
    inRolledBackTx(async (q) => {
      const { s, phone, account } = await managed(q,"sponsored","2 seconds");
      const reminder = await preparedReminder(q,s,phone);
      expect(await reserve(q,account,"appointment_reminder_2h")).toBe("open");
      const row = (await q(`select expires_at::text as expiry, pg_backend_pid() as pid
        from public.us_texting_decisions where studio_id=$1 and action='sponsor'`,[s.id])).rows[0]!;
      await q("set local lock_timeout='8s'");
      let pending: Promise<boolean> | undefined;
      try {
        await adminTx(async (other) => {
          await other("select pg_advisory_xact_lock(hashtextextended('sms_keyword:' || $1::text,0))",[reminder.to]);
          expect(await permitted(q,account,"appointment_reminder_2h")).toBe(true);
          pending = reminder.handoff();
          for (let i=0; i<150; i++) {
            const waiting = await other("select pg_backend_pid()=any(pg_blocking_pids($1)) as blocked",[row.pid]);
            if (waiting.rows[0]!.blocked) {
              await other("select pg_sleep(greatest(0,extract(epoch from ($1::timestamptz-clock_timestamp())))::double precision+0.03)",[row.expiry]);
              return;
            }
            await new Promise((resolve) => setTimeout(resolve,10));
          }
          throw new Error("The sponsored handoff did not wait for the phone lock");
        });
      } finally {
        if (pending) expect(await pending).toBe(false);
      }
      expect(await entitlement(q,s,"send")).toBe("sponsor_expired");
      expect(await reminder.state()).toBe("prepared");
      expect((await q("select parts from public.studio_texting_days where account_sid=$1",[account])).rows).toEqual([{ parts: 1 }]);
    }));

  it.each(["appointment_sms_consent_v2","appointment_sms_consent_v4"] as const)(
    "requires personal reminder consent even if another client agreed and preserves %s through formatting changes", wording =>
      inRolledBackTx(async (q) => {
        const s = await studio(q,"CA");
        const sender = "+14165550194";
        const r = await preparedReminder(q,s,sender,"reminder_2h",undefined,wording);
        const other = await preparedReminder(q,s,sender,"reminder_24h",r.to,null);
        expect(await other.handoff(sender)).toBe(false);
        expect(await other.sharedHandoff("listed")).toBe(false);
        expect((await q(`select public.record_sms_consent($1,$2,$3,array['appointment_confirmations']::public.sms_consent_purpose[],
          'Synthetic confirmation only',$4) as n`,[s.id,other.client,r.to,wording])).rows).toEqual([{ n: 1 }]);
        expect(await other.handoff(sender)).toBe(false);
        expect(await other.sharedHandoff("listed")).toBe(false);
        expect(await other.state()).toBe("prepared");
        await q("update public.clients set phone=$2 where id=$1",[r.client,r.to.slice(2)]);
        expect(await r.handoff(sender)).toBe(false);
        expect(await r.sharedHandoff("listed")).toBe(true);
      }));

  it("refuses a fresh unexplained STOP stamp on both handoff contracts and a keyed unknown sender", () =>
    inRolledBackTx(async (q) => {
      const s = await studio(q,"CA");
      const reminder = await preparedReminder(q,s,"+14165550194");
      await q("savepoint before_stamp");
      await q("update public.clients set sms_opted_out_at=clock_timestamp(),sms_opt_out_source='twilio_stop' where id=$1",
        [reminder.client]);
      expect(await reminder.old()).toBe(false);
      expect(await reminder.handoff()).toBe(false);
      expect(await reminder.sharedHandoff("listed")).toBe(false);
      await q("rollback to savepoint before_stamp");
      await keyword(q,null,reminder.to,"stop");
      expect(await reminder.sharedHandoff("listed")).toBe(false);
      expect(await reminder.handoff()).toBe(false);
      expect(await reminder.state()).toBe("prepared");
    }));

  it.each(["revoke","withdraw"] as const)("makes %s immediate, preserving prior parts and the inbound STOP path", (kind) =>
    inRolledBackTx(async (q) => {
      const { s, account, phone } = await active(q);
      expect(await reserve(q,account)).toBe("open");
      expect(await (kind === "withdraw" ? withdraw(q,s) : record(q,s,"revoke"))).toBe("revoked");
      expect(await entitlement(q,s,"send")).toBe("sponsor_revoked");
      expect(await permitted(q,account)).toBe(false);
      expect(await reserve(q,account)).toBe("not_on");
      expect(await legacy(q,account)).toBe("not_on");
      expect((await q("select * from public.resolve_approved_studio_sms_sender($1)",[s.id])).rows).toEqual([]);
      expect((await q("select parts from public.studio_texting_days where account_sid=$1",[account])).rows).toEqual([{ parts: 1 }]);
      expect((await q("select public.record_sms_keyword(p_sender=>$1,p_phone=>'+12125550142',p_kind=>'stop',p_message_sid=>$2) as r",
        [phone,sid("SM")])).rows).toEqual([{ r: "recorded" }]);
    }));

  it("makes a pause, owner change, unrelated entitlement or late checkout a hold rather than a fallback", () => inRolledBackTx(async (q) => {
    const { s, account } = await active(q);
    await decide(q,5,"exclude",s.id);
    expect(await reserve(q,account)).toBe("not_on");
    await decide(q,6,"include",s.id);
    await q("select public.set_studio_sms_pause($1,true,'fixture','synthetic pause')", [s.id]);
    expect(await reserve(q,account)).toBe("not_on");
    await q("select public.set_studio_sms_pause($1,false,'fixture','synthetic resume')", [s.id]);
    await q("update auth.users set email_confirmed_at=null where id=$1",[s.owner]);
    expect(await reserve(q,account)).toBe("not_on");
    await q("update auth.users set email_confirmed_at=now() where id=$1",[s.owner]);
    expect(await reserve(q,account)).toBe("open");
    await checkout(q,s);
    expect(await entitlement(q,s,"send")).toBe("billing_review");
    expect(await reserve(q,account)).toBe("not_on");
    expect(await withdraw(q,s)).toBe("revoked");
  }));

  it("honors existing cost limits and a later recorded 0662 preference cannot authorize more messages", () => inRolledBackTx(async (q) => {
    const { s, account } = await active(q);
    await q("update public.texting_limit_settings set studio_day_parts=1");
    expect(await reserve(q,account,"appointment_confirmation",2)).toBe("studio_day");
    expect(await reserve(q,account)).toBe("open");
    await q("update public.texting_limit_settings set studio_day_parts=500");
    await q(`insert into public.studio_text_choices(studio_id,confirmations,reminder_24h,reminder_2h)
      values ($1,true,true,true)`, [s.id]);
    expect(await reserve(q,account)).toBe("not_on");
    expect(await reserve(q,account,"appointment_reminder_24h")).toBe("not_on");
    expect((await q("select parts from public.us_sms_pilot_events where action='reserve'")).rows).toEqual([{ parts: 1 }]);
  }));

  it("preserves ordinary counted reservations and holds the shared locks through settlement", () => inRolledBackTx(async (q) => {
    const a = await claim(q, await studio(q));
    expect(await reserve(q,a.account)).toBe("open");
    expect(await legacy(q,a.account)).toBe("open");
    await inRolledBackTx(async (other) => {
      expect((await other(`select pg_try_advisory_xact_lock(hashtextextended('texting_all_month',0)) as budget,
        pg_try_advisory_xact_lock(hashtextextended('us_texting_decisions',0)) as policy`)).rows)
        .toEqual([{ budget: false, policy: false }]);
    });
    expect((await q("select parts from public.studio_texting_days where account_sid=$1",[a.account])).rows).toEqual([{ parts: 2 }]);
    expect((await q("select count(*)::integer n from public.us_sms_pilot_events")).rows).toEqual([{ n: 0 }]);
  }));
});

describe("0740 operational history", () => {
  it.each(["anon","authenticated","service_role"] as const)("%s cannot grant an offer or read operational evidence", async (role) => {
    const s = fake();
    await expect(asRole(role,(q) => record(q,s,"offer"))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role,(q) => q("select action from public.us_sms_pilot_events"))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role,(q) => q("delete from public.us_sms_pilot_events"))).rejects.toMatchObject({ code: "42501" });
    if (role === "service_role") {
      expect(await asRole(role,(q) => read(q,s))).toEqual({ state: "unavailable" });
      expect(await asRole(role,(q) => clientScope(q,s.id))).toBe("closed");
      expect(await asRole(role,(q) => accept(q,s))).toBe("denied");
      expect(await asRole(role,(q) => withdraw(q,s))).toBe("denied");
      expect(await asRole(role,(q) => reserve(q,sid("AC")))).toBe("unknown_account");
      expect(await asRole(role,(q) => permitted(q,sid("AC")))).toBe(false);
    } else {
      await expect(asRole(role,(q) => read(q,s))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role,(q) => clientScope(q,s.id))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role,(q) => accept(q,s))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role,(q) => withdraw(q,s))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role,(q) => reserve(q,sid("AC")))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role,(q) => permitted(q,sid("AC")))).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("reverses an empty journal to 0732 only and keeps evidence after an offer expires or is declined", () => inRolledBackTx(async (q) => {
    const bodies = async () => (await q(`select proname,md5(prosrc) as pin,proacl::text as grants from pg_proc
      where oid in ('public.us_texting_entitlement(uuid,text,uuid)'::regprocedure,
        'public.reserve_studio_texts(text,integer)'::regprocedure,
        'public.studio_text_choice_open(uuid)'::regprocedure,
        'public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean)'::regprocedure)
      order by proname`)).rows;
    const before = await bodies();
    const extended = "public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean,text,text,jsonb,text[])";
    const handoffPin = async () => (await q("select md5(prosrc) as pin,proacl::text as grants from pg_proc where oid=to_regprocedure($1)",[extended])).rows;
    const scoped = await handoffPin();
    expect(scoped).toHaveLength(1);
    const internal = ["us_sms_pilot_client_limit(uuid)", "us_sms_pilot_client_receipt(uuid,uuid,text)", "us_sms_pilot_client_proof(uuid,text,text)"];
    for (const signature of internal) {
      expect((await q(`select has_function_privilege(rolname,$1::text,'execute') can_run from pg_roles
        where rolname in ('anon','authenticated','service_role')`,["public."+signature])).rows)
        .toEqual([{ can_run: false },{ can_run: false },{ can_run: false }]);
    }
    await q(down);
    for (const signature of internal) {
      expect((await q("select to_regprocedure($1) as f",["public."+signature])).rows).toEqual([{ f: null }]);
    }
    expect((await q("select to_regprocedure('public.client_sms_scope(uuid)') as f")).rows).toEqual([{ f: null }]);
    expect(await handoffPin()).toEqual([]);
    expect((await q(`select to_regclass('public.us_sms_pilot_events') as journal,
      to_regprocedure('public.reserve_scoped_studio_texts(text,integer,text)') as f`)).rows).toEqual([{ journal: null, f: null }]);
    expect((await q("select to_regprocedure('public.scoped_studio_text_still_permitted(text,text)') as f")).rows).toEqual([{ f: null }]);
    expect(await bodies()).toMatchObject([
      { proname: "begin_appointment_reminder_handoff", pin: "15051df06f62c18181b733f9c53c6942" },
      { proname: "reserve_studio_texts", pin: "888dea9f46c886aad68b70b8c2deca42" },
      { proname: "studio_text_choice_open", pin: "10c6659857d10c9694268d58556ef7c0" },
      { proname: "us_texting_entitlement", pin: "c8c959d1e59419739a3545c295c204d9" },
    ]);
    const ordinary = await studio(q);
    expect(await saveKinds(q,ordinary)).toBe("saved");
    const ca = await studio(q,"CA");
    const previous = await preparedReminder(q,ca,"+14165550194");
    expect(await previous.old()).toBe(true);
    expect(await previous.old()).toBe(false);
    expect(await previous.state()).toBe("pending");
    const prepared = await preparedReminder(q,ca,"+14165550194","reminder_24h");
    await q(up);
    expect(await previous.handoff()).toBe(false);
    expect(await previous.sharedHandoff("listed")).toBe(false);
    expect(await prepared.old()).toBe(false);
    expect(await prepared.state()).toBe("prepared");
    expect(await prepared.handoff("+14165550194")).toBe(false);
    expect(await prepared.sharedHandoff("listed")).toBe(true);
    expect(await prepared.state()).toBe("pending");
    expect((await kinds(q,ordinary)).chosen).toEqual({ send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true });
    expect(await bodies()).toEqual(before);
    expect(await handoffPin()).toEqual(scoped);
    const s = await enabled(q);
    expect(await record(q,s,"offer")).toBe("offered");
    expect(await withdraw(q,s)).toBe("revoked");
    await refused(q,"update public.us_sms_pilot_events set action='revoke'");
    await refused(q,"delete from public.us_sms_pilot_events");
    await refused(q,"truncate public.us_sms_pilot_events");
    await refused(q,down);
    expect((await q("select action from public.us_sms_pilot_events order by action")).rows).toEqual([{ action: "offer" },{ action: "withdraw" }]);
  }));
});

describe("0740 sponsored number choice after a lost candidate", () => {
  const alternate = "+18335550143";

  async function firstChoice(q: UserQuery) {
    const s = await accepted(q);
    expect(await record(q,s,"provision")).toBe("recorded");
    await selectConsent(q,s);
    const c = await claim(q,s);
    const { id, key, generation } = (await q(`select id,provisioning_claim_key as key,
      provisioning_lease_generation as generation from public.studio_sms_senders where studio_id=$1`, [s.id])).rows[0]!;
    expect(generation).toBe(1);
    const decline = async (code = 21422) => {
      expect((await q("select public.record_us_number_purchase_refusal($1,$2,$3,400,$4) as ok",
        [s.id,key,generation,code])).rows).toEqual([{ ok: true }]);
    };
    const fail = async (reason = "number_no_longer_available") => {
      expect((await q("select public.fail_studio_sms_provisioning($1,$2,$3,$4) as r",
        [s.id,key,generation,reason])).rows).toEqual([{ r: "failed" }]);
    };
    const release = async () => (await q("select public.release_unpurchased_studio_sms_claim($1,$2,$3,$4,$5) as r",
      [s.id,s.owner,id,key,generation])).rows[0]!.r;
    const pick = async (phone = alternate) =>
      (await q("select * from public.claim_studio_sms_provisioning($1,$2,'US',null,$3)",
        [s.id,s.owner,phone])).rows[0]!;
    const allow = async (k: string, generation: number) =>
      (await q("select * from public.allow_studio_number_purchase($1,$2,$3,false)", [s.id,k,generation])).rows[0]!;
    return { s, c, key, decline, fail, release, pick, allow };
  }

  it.each(["before ordering", "confirmed unavailable"] as const)(
    "requires a new explicit choice after an empty release (%s), without repeating the first order", (when) =>
      inRolledBackTx(async (q) => {
        const { s, c, key, decline, fail, release, pick, allow } = await firstChoice(q);
        const attempted = when === "confirmed unavailable";
        if (attempted) {
          expect(await c.buy()).toBe("allowed");
          await decline();
        }
        await fail();
        expect(await release()).toBe("released");
        expect(await c.buy()).toBe("lease_lost");
        expect(await entitlement(q,s)).toBe("sponsored");
        expect(await entitlement(q,s,"filing")).toBe("account_stopped");
        expect(await reserve(q,c.account)).toBe("not_on");
        expect((await q("select count(*)::int as n from public.studio_number_purchases where studio_id=$1", [s.id])).rows)
          .toEqual([{ n: attempted ? 1 : 0 }]);
        await selectConsent(q,s);
        const next = await pick();
        expect(next.result).toBe("claimed");
        expect(next.claim_key).not.toBe(key);
        expect(await allow(next.claim_key,next.lease_generation)).toEqual({ answer: "allowed", bought_today: 1, held_now: 1 });
        expect((await allow(next.claim_key,next.lease_generation)).answer).toBe("reconcile");
        expect((await q("select public.park_studio_sms_toll_free_for_verification($1,$2,$3,$4,$5,$6) as r",
          [s.id,next.claim_key,next.lease_generation,alternate,sid("PN"),sid("MG")])).rows)
          .toEqual([{ r: "awaiting_verification" }]);
        expect(await record(q,s,"filing")).toBe("recorded");
        expect(await entitlement(q,s,"filing")).toBe("sponsored");
        expect(await entitlement(q,s,"send")).toBe("out_of_scope");
        expect((await q(`select n.status,n.claimed_phone_number,o.outcome
          from public.studio_sms_senders n left join public.us_texting_number_orders o
            on o.claim_key=n.provisioning_claim_key where n.studio_id=$1 order by n.claimed_phone_number`, [s.id])).rows)
          .toEqual([
            { status: "released", claimed_phone_number: c.phone, outcome: attempted ? "refused" : null },
            { status: "awaiting_verification", claimed_phone_number: alternate, outcome: "bound" },
          ]);
      }));

  it.each(["pending","bound"] as const)("never releases or replaces a %s order", (outcome) =>
    inRolledBackTx(async (q) => {
      const { s, c, key, fail, release, pick } = await firstChoice(q);
      expect(await c.buy()).toBe("allowed");
      if (outcome === "pending") {
        await fail();
        await q("savepoint held_order");
        await expect(release()).rejects.toMatchObject({ code: "23514" });
        await q("rollback to savepoint held_order");
        await q("release savepoint held_order");
      } else {
        await c.park();
        expect(await release()).toBe("not_releasable");
      }
      expect((await pick()).result).not.toBe("claimed");
      expect((await q("select status,provisioning_claim_key as key from public.studio_sms_senders where studio_id=$1",
        [s.id])).rows).toEqual([{ key, status: outcome === "pending" ? "error" : "awaiting_verification" }]);
      expect((await q("select outcome from public.us_texting_number_orders where claim_key=$1", [key])).rows).toEqual([{ outcome }]);
    }));

  it.each(["missing receipt","wrong refusal","unknown outcome","unexpected generation"] as const)(
    "keeps released history held for %s", (issue) => inRolledBackTx(async (q) => {
      const { s, c, key, decline, fail, release } = await firstChoice(q);
      if (issue === "wrong refusal") {
        expect(await c.buy()).toBe("allowed");
        await decline(20099);
      }
      await fail(issue === "unknown outcome" ? "provider_resource_mismatch" : "number_no_longer_available");
      expect(await release()).toBe("released");
      if (issue === "missing receipt") {
        await q("insert into public.studio_number_purchases(claim_key,studio_id,account_sid) values($1,$2,$3)", [key,s.id,c.account]);
      }
      if (issue === "unexpected generation") {
        await q("insert into public.us_texting_number_orders(claim_key,lease_generation) values($1,2)", [key]);
      }
      expect(await entitlement(q,s)).toBe("account_stopped");
      expect(await entitlement(q,s,"purchase")).toBe("account_stopped");
    }));

  it.each(["before ordering", "confirmed unavailable"] as const)(
    "rolls back a stale first choice and accepts the distinct replacement (%s)", (when) => inRolledBackTx(async (q) => {
      const { s, c, key, decline, fail, release, allow } = await firstChoice(q);
      if (when === "confirmed unavailable") {
        expect(await c.buy()).toBe("allowed");
        await decline();
      }
      await fail();
      expect(await release()).toBe("released");
      const terms = recordedConsent("toll_free");
      const select = async (phone: string) => (await q(`select * from public.claim_confirmed_studio_sms_sender(
        $1,$2,'US',null,$3,null,null,$4,$5,$6,true,true,'select','New choice','different@chosen.example')`,
      [s.id,s.owner,phone,terms.version,terms.second,terms.clientsOptIn])).rows[0]!;
      const history = async () => (await q(`select c.id, i.sms_display_name, i.sms_help_contact from public.studio_sms_sender_owner_consents c
        left join public.studio_sms_identities i on i.consent_id=c.id where c.studio_id=$1 order by c.id`, [s.id])).rows;
      const before = await history();
      expect(before).toHaveLength(1);
      expect(await select(c.phone)).toMatchObject({ result: "not_claimable", claim_key: null });
      expect(await history()).toEqual(before);
      expect((await q("select status from public.studio_sms_senders where studio_id=$1", [s.id])).rows)
        .toEqual([{ status: "released" }]);
      expect(await entitlement(q,s)).toBe("sponsored");
      const next = await select(alternate);
      expect(next).toMatchObject({ result: "claimed", lease_generation: 1 });
      expect(next.claim_key).not.toBe(key);
      const receipts = await history();
      expect(receipts).toHaveLength(2);
      expect(receipts.find((r) => r.sms_display_name)).toMatchObject({
        sms_display_name: "New choice", sms_help_contact: "different@chosen.example",
      });
      expect((await allow(next.claim_key,next.lease_generation)).answer).toBe("allowed");
      expect((await allow(next.claim_key,next.lease_generation)).answer).toBe("reconcile");
    }));

  it("does not adopt an earlier release when provisioning is opened later", () => inRolledBackTx(async (q) => {
    const s = await accepted(q);
    await selectConsent(q,s);
    await claim(q,s);
    const row = (await q(`select id,provisioning_claim_key as key,provisioning_lease_generation as generation
      from public.studio_sms_senders where studio_id=$1`, [s.id])).rows[0]!;
    expect((await q("select public.fail_studio_sms_provisioning($1,$2,$3,'number_no_longer_available') as r",
      [s.id,row.key,row.generation])).rows).toEqual([{ r: "failed" }]);
    expect((await q("select public.release_unpurchased_studio_sms_claim($1,$2,$3,$4,$5) as r",
      [s.id,s.owner,row.id,row.key,row.generation])).rows).toEqual([{ r: "released" }]);
    expect(await record(q,s,"provision")).toBe("recorded");
    expect(await entitlement(q,s)).toBe("account_stopped");
  }));

  it("does not infer an empty order history after a lease takeover", () => inRolledBackTx(async (q) => {
    const { s, c, key, fail, pick } = await firstChoice(q);
    await fail("provider_unavailable");
    const retry = await pick(c.phone);
    expect(retry).toMatchObject({ result: "claimed", claim_key: key, lease_generation: 2 });
    expect((await q("select public.fail_studio_sms_provisioning($1,$2,$3,'number_no_longer_available') as r",
      [s.id,key,retry.lease_generation])).rows).toEqual([{ r: "failed" }]);
    expect((await q("select public.release_unpurchased_studio_sms_claim($1,$2,$3,$4,$5) as r",
      [s.id,s.owner,retry.sender_id,key,retry.lease_generation])).rows).toEqual([{ r: "released" }]);
    expect(await entitlement(q,s)).toBe("account_stopped");
  }));

  it.each(["same number","stale selection","withdrawn","disabled","checkout","paused","stale owner"] as const)(
    "requires a new number, fresh owner proof and current eligibility (%s)", (issue) => inRolledBackTx(async (q) => {
      const { s, c, decline, fail, release, pick, allow } = await firstChoice(q);
      expect(await c.buy()).toBe("allowed");
      await decline();
      await fail();
      expect(await release()).toBe("released");
      if (issue !== "stale selection") await selectConsent(q,s);
      const next = await pick(issue === "same number" ? c.phone : alternate);
      expect(next.result).toBe("claimed");
      if (issue === "withdrawn") expect(await withdraw(q,s)).toBe("revoked");
      if (issue === "disabled") await decide(q,5,"provision_off");
      if (issue === "checkout") await checkout(q,s);
      if (issue === "paused") await q("select public.set_studio_sms_pause($1,true,'fixture','synthetic pause')", [s.id]);
      if (issue === "stale owner") await q("update auth.users set banned_until=now()+interval '1 hour' where id=$1", [s.owner]);
      expect((await allow(next.claim_key,next.lease_generation)).answer).toBe("no_plan");
      expect((await q("select 1 from public.us_texting_number_orders where claim_key=$1", [next.claim_key])).rows).toEqual([]);
      expect((await q("select count(*)::int as n from public.studio_number_purchases where studio_id=$1", [s.id])).rows)
        .toEqual([{ n: 1 }]);
    }));

  it("holds the studio after a second lost choice, keeping both releases and no new order", () =>
    inRolledBackTx(async (q) => {
      const { s, key, fail, release, pick, allow } = await firstChoice(q);
      await fail();
      expect(await release()).toBe("released");
      expect(await entitlement(q,s)).toBe("sponsored");
      await selectConsent(q,s);
      const next = await pick();
      expect(next.result).toBe("claimed");
      expect(next.claim_key).not.toBe(key);
      expect((await q("select public.fail_studio_sms_provisioning($1,$2,$3,'number_no_longer_available') as r",
        [s.id,next.claim_key,next.lease_generation])).rows).toEqual([{ r: "failed" }]);
      expect((await q("select public.release_unpurchased_studio_sms_claim($1,$2,$3,$4,$5) as r",
        [s.id,s.owner,next.sender_id,next.claim_key,next.lease_generation])).rows).toEqual([{ r: "released" }]);
      expect(await entitlement(q,s)).toBe("account_stopped");
      expect(await entitlement(q,s,"purchase")).toBe("account_stopped");
      expect((await allow(next.claim_key,next.lease_generation)).answer).toBe("lease_lost");
      expect((await q(`select provisioning_claim_key as key,status,phone_number_sid
        from public.studio_sms_senders where studio_id=$1 order by claimed_phone_number`, [s.id])).rows)
        .toEqual([
          { key, status: "released", phone_number_sid: null },
          { key: next.claim_key, status: "released", phone_number_sid: null },
        ]);
      expect((await q("select 1 from public.studio_number_purchases where studio_id=$1", [s.id])).rows).toEqual([]);
    }));
});
