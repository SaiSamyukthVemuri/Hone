import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { buildPolicySnapshot } from "@/lib/booking/policy-acknowledgement";
import { appointmentSmsConsentWording } from "@/lib/sms/appointment-sms-copy";
import { appointmentChangeConsentWording, type AppointmentChangeOffer } from "@/lib/sms/appointment-change";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";
import { adminQuery, adminTx, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { registerStudioSenderNumbers } from "./helpers/sms-studio-sender-numbers";

const SENDER = "+16045550100";
const TAG = "a".repeat(64);
const NAME = "Synthetic studio";
const WORDS = appointmentChangeConsentWording(NAME);
const down = readFileSync("supabase/rollbacks/0734_appointment_change_sms.down.sql", "utf8");
const env = {
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k2",
};
let studio: SeededStudio;
let other: SeededStudio;
let member: { userId: string };
beforeAll(async () => {
  studio = await seedStudio("change-0734");
  other = await seedStudio("other-0734");
  member = await seedMember(studio, "staff-0734");
  await registerStudioSenderNumbers("change-sender-0734", [SENDER]);
});
afterAll(closePool);

async function isolated(run: (q: UserQuery) => Promise<void>) {
  const rollback = new Error("rollback fixture");
  try {
    await adminTx(async (q) => {
      await run(q);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

async function service(q: UserQuery, sql: string, args: unknown[]) {
  await q("set local role service_role");
  const result = await q(sql, args);
  await q("reset role");
  return result.rows[0]!.result;
}

async function switches(q: UserQuery, cancellations: boolean | null = null, reschedules: boolean | null = null) {
  await q("set local role authenticated");
  await q("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: studio.userId, role: "authenticated" })]);
  const result = await q("select public.owner_appointment_change_sms($1,$2,$3) as result",
    [studio.studioId, cancellations, reschedules]);
  await q("reset role");
  await q("select set_config('request.jwt.claims','{}',true)");
  return result.rows[0]!.result;
}

function at(days: number) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(14, 0, 0, 0);
  return d.toISOString();
}

type Subject = { id: string; session: string; phone: string; appointment: string; token: string };
async function seed(q: UserQuery, version = "appointment_sms_consent_v4"): Promise<Subject> {
  const c = { id: randomUUID(), session: randomUUID(), phone: randomNanpTestNumber("555"),
    appointment: randomUUID(), token: randomBytes(32).toString("hex") };
  const id = studio.studioId;
  await q(`update public.studios set timezone='UTC',buffer_minutes=0,cancellation_policy_text=null,no_show_policy_text=null,
           public_booking_horizon_months=3,practitioner_capacity_enabled=false where id=$1`, [id]);
  await q(`insert into public.clients(id,studio_id,name,phone,email,sms_consent_at,sms_consent_source)
           values ($1,$2,'Synthetic consent',$3,$4,now(),'public_booking')`, [c.id, id, c.phone, c.id + "@harness.local"]);
  if (version) await q(`select public.record_sms_consent($1,$2,$3,
    '{appointment_confirmations,appointment_reminders}'::public.sms_consent_purpose[],$4,$5)`,
    [id, c.id, c.phone, appointmentSmsConsentWording(NAME), version]);
  await q(`insert into public.client_portal_sessions (id,studio_id,client_id,session_token_hash,expires_at,scope)
    values ($1,$2,$3,encode(sha256(convert_to($1::uuid::text,'UTF8')),'hex'),now()+interval '1 hour','full')`,
    [c.session, id, c.id]);
  const serviceId = randomUUID();
  await q(`insert into public.services(id,studio_id,name,default_duration_minutes,active)
    values ($1,$2,'Synthetic',60,true)`, [serviceId, id]);
  await q(`insert into public.studio_availability_default(studio_id,day_of_week,is_open,open_time,close_time,practitioner_id)
    select $1,g,true,'00:00','23:59',null from generate_series(0,6) g`, [id]);
  await q(`insert into public.appointments(id,studio_id,client_id,practitioner_id,service_id,starts_at,ends_at,
    duration_minutes,status,cancellation_token_hash)
    values ($1,$2,$3,$4,$5,$6,$6::timestamptz+interval '60 minutes',60,'confirmed',$7)`,
    [c.appointment, id, c.id, studio.practitionerId, serviceId, at(10), c.token]);
  return c;
}

function keys(phone: string) {
  const ring = ledgerPhoneArgs(phone, env);
  if (!ring.ok) throw new Error("Missing synthetic keyring");
  return [JSON.stringify(ring.args.p_phone_hashes), ring.args.p_key_ids] as const;
}

async function choice(q: UserQuery, c: Subject, action: "status" | "offer" | "agree" | "withdraw", answer?: AppointmentChangeOffer,
  tag = TAG, studioId = studio.studioId, hashes: readonly unknown[] = keys(c.phone)) {
  return service(q, "select public.appointment_change_sms_consent($1,$2,$3,$4,$5,$6::jsonb,$7::text[],$8,$9,$10,$11,$12) as result",
    [studioId, c.id, c.session, action, c.phone, ...hashes, tag, NAME, answer?.revision, answer?.version, answer?.wording]);
}
async function enroll(q: UserQuery) {
  const c = await seed(q);
  await switches(q, true, true);
  const offer = await choice(q, c, "offer");
  expect(offer).toEqual({ version: "appointment_changes_v1", wording: WORDS, revision: expect.any(String), enabled: false });
  expect(await choice(q, c, "agree", offer)).toBe(true);
  return c;
}

async function keyword(q: UserQuery, c: Subject, kind: "start" | "stop") {
  const [values, ids] = keys(c.phone);
  return service(q, "select public.record_sms_keyword($1,$2,$3,$4,$5::jsonb,$6,$7::text[]) as result",
    [SENDER, c.phone, kind, "SM" + randomUUID().replaceAll("-", ""), values, "k1", ids]);
}

async function localHour(q: UserQuery, day = true) {
  const zones = ["America/Toronto", "Asia/Tokyo", "Pacific/Honolulu", "Europe/London", "Asia/Dubai", "Pacific/Auckland"];
  const tz = await q(`select z from unnest($1::text[]) z where case when $2 then
    extract(hour from clock_timestamp() at time zone z) between 9 and 18
    else extract(hour from clock_timestamp() at time zone z) not between 6 and 21 end limit 1`, [zones, day]);
  await q("update public.studios set timezone=$2 where id=$1", [studio.studioId, tz.rows[0]!.z]);
}

async function cancel(q: UserQuery, c: Subject) {
  const result = await q("select public.practitioner_cancel_appointment($1,$2,$3,'synthetic') as result",
    [c.appointment, studio.studioId, studio.practitionerId]);
  expect(result.rows[0]!.result).toBe("cancelled");
}
async function move(q: UserQuery, c: Subject, from: number, to: number) {
  const result = await q(`select result from public.move_or_reassign_appointment($1,$2,$3,$3,
    $4,$4::timestamptz+interval '60 minutes',$5,false)`, [c.appointment, studio.studioId, studio.practitionerId, at(from), at(to)]);
  expect(result.rows[0]!.result).toBe("moved");
}

type Lease = { eventId: string; leaseId: string; timezone: string };
function claim(q: UserQuery, appointment: string, id = studio.studioId) {
  return service(q, "select public.claim_appointment_change_sms($1,$2) as result", [id, appointment]);
}
async function pending(q: UserQuery, c: Subject) {
  await cancel(q, c);
  await localHour(q);
  const lease = await claim(q, c.appointment);
  expect(lease).toMatchObject({ state: "leased", purpose: "appointment_cancellation", phone: c.phone, senderTag: TAG });
  return lease as Lease;
}
function authorize(q: UserQuery, c: Subject, lease: Lease, tag = TAG) {
  return service(q, "select public.authorize_appointment_change_sms($1,$2,$3,$4::jsonb,$5::text[],$6,$7,$8) as result",
    [lease.eventId, lease.leaseId, c.phone, ...keys(c.phone), SENDER, tag, lease.timezone]);
}
function finish(q: UserQuery, lease: Lease, retry: boolean) {
  return service(q, "select public.finish_appointment_change_sms($1,$2,$3) as result", [lease.eventId, lease.leaseId, retry]);
}
async function overdue(q: UserQuery, appointment: string) {
  await q("update public.appointment_change_sms_events set due_at=clock_timestamp()-interval '1 second' where appointment_id=$1", [appointment]);
}

describe("0734 appointment-change texts", () => {
  it("pins every SQL entry point and denies direct storage access to every application role", async () => {
    const allowed = {
      "owner_appointment_change_sms(uuid,boolean,boolean)": "authenticated",
      "appointment_change_sms_consent(uuid,uuid,uuid,text,text,jsonb,text[],text,text,text,text,text)": "service_role",
      "appointment_change_sms_legacy_confirmation(uuid,uuid)": "service_role",
      "claim_appointment_change_sms(uuid,uuid)": "service_role",
      "authorize_appointment_change_sms(uuid,uuid,text,jsonb,text[],text,text,text)": "service_role",
      "finish_appointment_change_sms(uuid,uuid,boolean)": "service_role",
      "appointment_change_sms_immutable()": "none",
      "appointment_change_sms_authority(uuid,uuid,text,jsonb,text[])": "none",
      "enqueue_appointment_change_sms()": "none",
      "supersede_appointment_change_sms()": "none",
      "guard_successor_sms_confirmation()": "none",
      "appointment_change_sms_window(text,timestamptz)": "none",
      "appointment_change_sms_target(uuid)": "none",
    };
    for (const role of ["anon", "authenticated", "service_role"]) {
      for (const [fn, caller] of Object.entries(allowed)) {
        const r = await adminQuery("select has_function_privilege($1,$2,'execute') as ok", [role, "public." + fn]);
        expect(r.rows[0]!.ok, fn + " " + role).toBe(caller === role);
      }
      for (const table of ["settings", "choices", "events"]) {
        const grants = await adminQuery(`select relrowsecurity and relforcerowsecurity as guarded,
          has_table_privilege($1,oid,'select, insert, update, delete, truncate, references, trigger') as direct
          from pg_class where oid=$2::regclass`, [role, "public.appointment_change_sms_" + table]);
        expect(grants.rows).toEqual([{ guarded: true, direct: false }]);
      }
    }
    const save = (q: UserQuery) => q("select public.owner_appointment_change_sms($1,true,true)", [studio.studioId]);
    for (const actor of [member.userId, other.userId]) {
      await expect(asUser(actor, save)).rejects.toMatchObject({ code: "42501" });
    }
    await expect(asRole("service_role", save)).rejects.toMatchObject({ code: "42501" });
  });

  it.each([1, 2, 3, 4])("does not extend v%i or retroactively notify after later opt-in", (version) =>
    isolated(async (q) => {
      const c = await seed(q, "appointment_sms_consent_v" + version);
      expect(await switches(q)).toEqual({ cancellations: false, reschedules: false });
      expect(await choice(q, c, "offer")).toBeNull();
      expect(await switches(q, true)).toEqual({ cancellations: true, reschedules: false });
      expect(await switches(q, null, true)).toEqual({ cancellations: true, reschedules: true });
      await cancel(q, c);
      expect(await choice(q, c, "agree", await choice(q, c, "offer"))).toBe(true);
      expect(await claim(q, c.appointment)).toEqual({ state: "idle" });
    }));

  it("requires bound personal consent, not a row stamp", () => isolated(async (q) => {
    const c = await seed(q, "");
    await switches(q, true, true);
    expect(await choice(q, c, "offer")).toBeNull();
  }));

  it("refuses an unrecognized personal confirmation version", () => isolated(async (q) => {
    const c = await seed(q, "unknown_appointment_texts");
    await switches(q, true, true);
    expect(await choice(q, c, "offer")).toBeNull();
  }));

  it("keeps a separate change agreement when a repeat booking refreshes the same personal consent", () =>
    isolated(async (q) => {
      const c = await enroll(q);
      const lease = await pending(q, c);
      // Constraint: use a later stamp because now() is constant within the rollback fixture.
      const added = await q(`insert into public.sms_consent_events
        (studio_id,client_id,phone_e164,purpose,source,wording_text,wording_version,created_at)
        select studio_id,client_id,phone_e164,purpose,source,wording_text,wording_version,clock_timestamp()
        from public.sms_consent_events where studio_id=$1 and client_id=$2 returning id`, [studio.studioId, c.id]);
      expect(added.rows).toHaveLength(2);
      expect(await choice(q, c, "offer")).toMatchObject({ enabled: true });
      expect(await authorize(q, c, lease)).toBe(true);
    }));

  it("retires the prior agreement across a new sender assignment even with the same route tag", () =>
    isolated(async (q) => {
      const c = await enroll(q);
      const lease = await pending(q, c);
      const hex = randomUUID().replaceAll("-", "");
      await q(`insert into public.studio_sms_senders
        (studio_id,provider,status,country,claimed_phone_number,phone_number,phone_number_sid,messaging_service_sid,
         provisioning_claim_key,provisioning_claim_at,provisioning_claim_by_practitioner_id,
         provisioning_lease_generation,provisioned_at,last_test_ok_at)
        values ($1,'twilio','active','CA',$2,$2,$3,$4,$5,now(),$6,1,now(),now())`,
        [studio.studioId, randomNanpTestNumber("555"), "PN" + hex, "MG" + hex, "hone-sms-" + hex, studio.practitionerId]);
      expect(await choice(q, c, "offer")).toMatchObject({ enabled: false });
      expect(await authorize(q, c, lease)).toBe(false);
    }));

  it("binds the exact choice once to the live portal, studio, sender, switch revision and contact", () =>
    isolated(async (q) => {
      const c = await seed(q);
      await switches(q, true, true);
      const offer = await choice(q, c, "offer");
      expect(await choice(q, c, "agree", { ...offer, wording: WORDS + " " })).toBeNull();
      expect(await choice(q, c, "agree", { ...offer, version: "appointment_sms_consent_v4" })).toBeNull();
      expect(await choice(q, c, "agree", offer, "b".repeat(64))).toBeNull();
      expect(await choice(q, c, "agree", offer, TAG, other.studioId)).toBeNull();
      expect(await choice(q, c, "agree", offer, TAG, studio.studioId, [null, null])).toBeNull();
      expect(await choice(q, { ...c, session: randomUUID() }, "agree", offer)).toBeNull();
      await switches(q, false, false);
      await switches(q, true, true);
      expect(await choice(q, c, "agree", offer)).toBeNull();
      const next = await choice(q, c, "offer");
      expect(await choice(q, c, "agree", next)).toBe(true);
      expect(await choice(q, c, "agree", next)).toBeNull();
      expect(await choice(q, c, "offer")).toMatchObject({ enabled: true });
      await switches(q, false, false);
      const state = await choice(q, c, "status");
      expect(state).toEqual({ accepting: false, withdrawal: expect.any(String) });
      const withdraw = () => service(q, "select public.appointment_change_sms_consent($1,$2,$3,'withdraw',p_revision=>$4) as result",
        [studio.studioId, c.id, c.session, state.withdrawal]);
      expect(await withdraw()).toBe(true);
      expect(await withdraw()).toBeNull();
      const records = await q(`select accepted,wording_version,wording_text from public.appointment_change_sms_choices
        where client_id=$1 order by seq`, [c.id]);
      expect(records.rows).toEqual([
        { accepted: true, wording_version: "appointment_changes_v1", wording_text: WORDS },
        { accepted: false, wording_version: null, wording_text: null },
      ]);
      await q("update public.client_portal_sessions set revoked_at=now() where id=$1", [c.session]);
      expect(await withdraw()).toBeNull();
      const guard = down.match(/do \$\$[\s\S]*?end \$\$;/)?.[0];
      expect(guard).toContain("0734 rollback refused");
      for (const [sql, code] of [[guard!, "55000"], ["delete from public.appointment_change_sms_choices", "23514"]] as const) {
        await q("savepoint preserve_history");
        await expect(q(sql)).rejects.toMatchObject({ code });
        await q("rollback to savepoint preserve_history");
      }
    }));

  it.each([true, false])("preserves exactly one path for public reschedules (change opt-in %s)", (enabled) =>
    isolated(async (q) => {
      const c = enabled ? await enroll(q) : await seed(q);
      await switches(q, true, true);
      const r = (await q("select * from public.reschedule_appointment_v2($1,$2,$3,$4,true,null)",
        [c.appointment, c.token, at(12), randomBytes(32).toString("hex")])).rows[0]!;
      expect(r.result).toBe("success");
      const next = r.new_appointment_id;
      expect(await claim(q, c.appointment)).toEqual({ state: "idle" });
      expect(await service(q, "select public.appointment_change_sms_legacy_confirmation($1,$2) as result",
        [studio.studioId, next])).toBe(!enabled);
      expect(await service(q, "select public.claim_sms_send($1,'confirmation') as result", [next])).toBe(!enabled);
      await localHour(q);
      const lease = await claim(q, next);
      expect(lease).toMatchObject(enabled ? { state: "leased", purpose: "appointment_reschedule" } : { state: "idle" });
      if (enabled) {
        expect(await authorize(q, c, lease)).toBe(true);
        expect(await service(q, "select public.claim_sms_send($1,'confirmation') as result", [next])).toBe(false);
      }
    }));

  it("captures a public cancellation exactly once without reason or private text in the claim", () =>
    isolated(async (q) => {
      const c = await enroll(q);
      const { policySnapshotHash } = buildPolicySnapshot({ cancellationPolicyText: null, noShowPolicyText: null });
      const r = await q(`select result from public.public_cancel_appointment_with_token(
        $1,'schedule_conflict','Schedule conflict','Private note',false,false,$2)`, [c.token, policySnapshotHash]);
      expect(r.rows[0]!.result).toBe("cancelled");
      await localHour(q);
      const lease = await claim(q, c.appointment);
      expect(lease).toMatchObject({ state: "leased", purpose: "appointment_cancellation" });
      expect(JSON.stringify(lease)).not.toMatch(/schedule_conflict|Private note|Schedule conflict/);
      expect(await claim(q, c.appointment)).toEqual({ state: "idle" });
    }));

  it("keeps an A-B-A change generation separate and supersedes the earlier lease", () =>
    isolated(async (q) => {
      const c = await enroll(q);
      await move(q, c, 10, 12);
      await localHour(q);
      const first = await claim(q, c.appointment);
      expect(first).toMatchObject({ state: "leased", purpose: "appointment_reschedule" });
      await q("update public.studios set timezone='UTC' where id=$1", [studio.studioId]);
      await move(q, c, 12, 10);
      await localHour(q);
      const second = await claim(q, c.appointment);
      expect(second).toMatchObject({ state: "leased", purpose: "appointment_reschedule" });
      expect(second.eventId).not.toBe(first.eventId);
      expect(await authorize(q, c, first)).toBe(false);
      expect(await authorize(q, c, second)).toBe(true);
    }));

  it.each(["withdraw", "phone", "owner", "sender", "expiry", "timezone", "keyword"])(
    "disallows a leased change at the last handoff after %s changed", (reason) => isolated(async (q) => {
      const c = await enroll(q);
      const lease = await pending(q, c);
      if (reason === "withdraw") {
        const state = await choice(q, c, "status");
        expect(await choice(q, c, "withdraw", { ...state, revision: state.withdrawal })).toBe(true);
      }
      if (reason === "phone") {
        await q("update public.clients set phone=$2 where id=$1", [c.id, randomNanpTestNumber("556")]);
        await q("update public.clients set phone=$2 where id=$1", [c.id, c.phone]);
      }
      if (reason === "owner") {
        await switches(q, false, null);
        await switches(q, true, null);
      }
      if (reason === "expiry") await q("update public.appointment_change_sms_events set expires_at=now() where event_id=$1", [lease.eventId]);
      if (reason === "timezone") await localHour(q, false);
      if (reason === "keyword") {
        expect(await keyword(q, c, "stop")).toBe("recorded");
        expect(await choice(q, c, "offer")).toBeNull();
        expect(await keyword(q, c, "start")).toBe("restored");
        expect(await choice(q, c, "offer")).toMatchObject({ enabled: false });
        expect(await authorize(q, c, lease)).toBe(false);
        expect(await keyword(q, c, "stop")).toBe("recorded");
      }
      expect(await authorize(q, c, lease, reason === "sender" ? "b".repeat(64) : TAG)).toBe(false);
      expect((await q("select id from public.sms_outbound_messages where id=$1", [lease.leaseId])).rows).toEqual([]);
    }),
  );

  it("defers quiet hours without consuming attempts and refuses stale claims and wrong-studio targets", () =>
    isolated(async (q) => {
      const c = await enroll(q);
      await cancel(q, c);
      await localHour(q, false);
      expect(await claim(q, c.appointment, other.studioId)).toEqual({ state: "idle" });
      expect(await claim(q, c.appointment)).toEqual({ state: "deferred" });
      expect((await q("select attempts from public.appointment_change_sms_events where appointment_id=$1",
        [c.appointment])).rows).toEqual([{ attempts: 0 }]);
      await localHour(q);
      await overdue(q, c.appointment);
      const first = await claim(q, c.appointment);
      expect(first.state).toBe("leased");
      await overdue(q, c.appointment);
      const next = await claim(q, c.appointment);
      expect(next.leaseId).not.toBe(first.leaseId);
      expect(await finish(q, first, true)).toBe("stale");
      expect(await authorize(q, c, first)).toBe(false);
      expect(await authorize(q, c, next)).toBe(true);
      expect(await authorize(q, c, next)).toBe(false);
    }));

  it.each(["accepted", "unknown", "lost", "refused"])("settles %s without uncertain replays", (outcome) =>
    isolated(async (q) => {
      const c = await enroll(q);
      const lease = await pending(q, c);
      expect(await authorize(q, c, lease)).toBe(true);
      await overdue(q, c.appointment);
      expect(await claim(q, c.appointment)).toEqual({ state: "idle" });
      const sid = outcome === "accepted" ? "SM" + randomUUID().replaceAll("-", "") : null;
      if (outcome !== "lost") {
        expect(await service(q, "select public.settle_sms_message($1,$2,$3,null,null) as result",
          [lease.leaseId, outcome, sid])).toBe("settled");
      }
      expect(await finish(q, lease, true)).toBe(outcome === "refused" ? "retry" : "closed");
      await overdue(q, c.appointment);
      const next = await claim(q, c.appointment);
      expect(next.state).toBe(outcome === "refused" ? "leased" : "idle");
      if (outcome === "refused") {
        expect(next.leaseId).not.toBe(lease.leaseId);
        expect(await finish(q, next, true)).toBe("retry");
        await overdue(q, c.appointment);
        const last = await claim(q, c.appointment);
        expect(await finish(q, last, true)).toBe("closed");
        await overdue(q, c.appointment);
        expect(await claim(q, c.appointment)).toEqual({ state: "idle" });
      }
    }));
});
