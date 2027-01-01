import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { APPOINTMENT_SMS_CONSENT_DISCLOSURE, APPOINTMENT_SMS_CONSENT_VERSION, appointmentSmsConsentLabel } from "@/lib/sms/appointment-sms-copy";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";
import { adminQuery, adminTx, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { registerStudioSenderNumbers } from "./helpers/sms-studio-sender-numbers";

const SENDER = "+16045550100";
const SECOND_SENDER = "+16045550200";
const VERSION = "appointment_sms_consent_v4";
const WORDS = "Synthetic agreement, later version";
const PORTAL_WORDS = [appointmentSmsConsentLabel("Synthetic studio"), ...APPOINTMENT_SMS_CONSENT_DISCLOSURE].join("\n");
const LINK = "practitioner_requested";
const PORTAL = "client_portal";
const PURPOSES = ["appointment_confirmations", "appointment_reminders"];
const down = readFileSync("supabase/rollbacks/0731_personal_sms_renewal.down.sql", "utf8");
const env = {
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k2",
};

let studio: SeededStudio;
let other: SeededStudio;
let member: { userId: string };
beforeAll(async () => {
  studio = await seedStudio("renew-0731");
  other = await seedStudio("other-0731");
  member = await seedMember(studio, "staff-0731");
  await registerStudioSenderNumbers("renew-sender-0731", [SENDER, SECOND_SENDER]);
});
afterAll(closePool);

async function isolated(run: (q: UserQuery) => Promise<void>) {
  const rollback = new Error("rollback fixture");
  await expect(adminTx(async (q) => {
    await run(q);
    throw rollback;
  })).rejects.toBe(rollback);
}

type Subject = { id: string; studioId: string; phone: string; email: string };
async function seed(q: UserQuery, fields: Partial<Subject> = {}, agreed = true): Promise<Subject> {
  const id = randomUUID();
  const c = { id, studioId: studio.studioId, phone: randomNanpTestNumber("555"), email: id + "@harness.local", ...fields };
  await q(`insert into public.clients(id, studio_id, name, phone, email, sms_consent_at, sms_consent_source)
           values ($1,$2,'Synthetic renewal',$3,nullif($4,''),case when $5 then now() end,case when $5 then 'public_booking' end)`,
    [c.id, c.studioId, c.phone, c.email, agreed]);
  return c;
}

function ring(phone: string) {
  const keys = ledgerPhoneArgs(phone, env);
  if (!keys.ok) throw new Error("Missing synthetic keyring");
  return keys.args;
}

type KeyInput = [string | null, string[] | null];
function keyInput(phone: string): KeyInput {
  const k = ring(phone);
  return [JSON.stringify(k.p_phone_hashes), k.p_key_ids];
}

async function service(q: UserQuery, sql: string, args: unknown[]) {
  await q("set local role service_role");
  const result = await q(sql, args);
  await q("reset role");
  return result.rows[0]!.result;
}

async function context(q: UserQuery, c: Subject, keys = keyInput(c.phone)): Promise<{ revision: string } | null> {
  return service(q, "select public.sms_renewal_context($1,$2,$3,$4,$5::jsonb,$6::text[]) as result",
    [c.studioId, c.id, c.phone, c.email, ...keys]);
}

async function pending(q: UserQuery, c: Subject) {
  const ctx = await context(q, c);
  expect(ctx).toEqual({ revision: expect.any(String) });
  return ctx!.revision;
}

type Answer = { source?: string; session?: string; words?: string; version?: string; keys?: KeyInput };
async function redeem(q: UserQuery, c: Subject, revision: string, a: Answer = {}): Promise<number> {
  return service(q, "select public.renew_appointment_sms_consent($1,$2,$3,$4,$5::jsonb,$6::text[],$7,$8,$9,$10,$11) as result",
    [c.studioId, c.id, c.phone, c.email, ...(a.keys ?? keyInput(c.phone)), revision, a.words ?? WORDS, a.version ?? VERSION, a.source ?? LINK, a.session ?? null]);
}

async function receipt(q: UserQuery, c: Subject) {
  return (await q(`select e.purpose, e.source, e.wording_text, e.wording_version, e.phone_e164, e.phone_verified_at,
                          e.verification_method, b.event_id is not null as bound
                     from public.sms_consent_events e left join public.sms_client_consent_bindings b
                       on b.event_id=e.id and b.client_id=e.client_id
                    where e.client_id=$1 and e.studio_id=$2 order by e.purpose`, [c.id, c.studioId])).rows;
}

async function owner(q: UserQuery, after: string | null = null, limit = 51) {
  await q("set local role authenticated");
  await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: studio.userId, role: "authenticated" })]);
  const result = await q("select * from public.owner_sms_renewals($1,$2,$3)", [studio.studioId, after, limit]);
  await q("reset role");
  return result.rows;
}

async function portal(q: UserQuery, c: Subject, hold: string | null = null) {
  const session = randomUUID();
  await q(`insert into public.client_portal_sessions (id, studio_id, client_id, session_token_hash, expires_at, scope, booking_hold_id)
           values ($1,$2,$3,encode(sha256(convert_to($1::uuid::text,'UTF8')),'hex'),now()+interval '1 hour',$4,$5)`,
    [session, c.studioId, c.id, hold ? "booking" : "full", hold]);
  return { source: PORTAL, session };
}

function messageSid() {
  return "SM" + randomUUID().replaceAll("-", "");
}

async function keyword(
  q: UserQuery, c: Subject, kind: "stop" | "start", key: string, sender: string | null = SENDER, sid = messageSid(),
) {
  const [values, ids] = keyInput(c.phone);
  return service(q, "select public.record_sms_keyword($1,$2,$3,$4,$5::jsonb,$6,$7::text[]) as result",
    [sender, c.phone, kind, sid, values, key, ids]);
}

async function stoppedAt(q: UserQuery, c: Subject) {
  // Mirror inbound-sms: use the provider receipt's ledger event, truncated by JavaScript to milliseconds.
  const sid = messageSid();
  expect(await keyword(q, c, "stop", "k1", SENDER, sid)).toBe("recorded");
  const state = await service(q, "select public.sms_stop_event_state($1,$2::jsonb,$3) as result",
    [sid, keyInput(c.phone)[0], c.phone]);
  expect(state).toMatchObject({ lifted: false, occurred_at: expect.any(String) });
  return new Date(state.occurred_at).toISOString();
}

async function stamp(q: UserQuery, c: Subject, time: string) {
  await q("update public.clients set sms_opted_out_at=$2, sms_opt_out_source='twilio_stop' where id=$1 and sms_opted_out_at is null",
    [c.id, time]);
}

describe("0731 personal appointment renewal", () => {
  it("keeps all direct storage and helper privileges private and limits each endpoint to its intended role", async () => {
    const allowed = {
      "sms_renewal_context(uuid,uuid,text,text,jsonb,text[])": "service_role",
      "renew_appointment_sms_consent(uuid,uuid,text,text,jsonb,text[],uuid,text,text,text,uuid)": "service_role",
      "owner_sms_renewals(uuid,uuid,integer)": "authenticated",
      "rotate_sms_renewal_revision(uuid)": "none",
      "invalidate_sms_renewal_on_contact_change()": "none",
      "sms_renewal_agreement(uuid,uuid,text)": "none",
    };
    for (const role of ["anon", "authenticated", "service_role"]) {
      for (const [fn, caller] of Object.entries(allowed)) {
        const r = await adminQuery("select has_function_privilege($1,$2,'execute') as ok", [role, "public." + fn]);
        expect(r.rows[0]!.ok, fn + " " + role).toBe(caller === role);
      }
      const t = await adminQuery(`select relrowsecurity and relforcerowsecurity as guarded,
        has_table_privilege($1,oid,'select, insert, update, delete, truncate, references, trigger') as direct
        from pg_class where oid='public.sms_renewal_revisions'::regclass`, [role]);
      expect(t.rows).toEqual([{ guarded: true, direct: false }]);
    }
    const list = (q: UserQuery) => q("select * from public.owner_sms_renewals($1,null,51)", [studio.studioId]);
    for (const actor of [member.userId, other.userId]) {
      await expect(asUser(actor, list)).rejects.toMatchObject({ code: "42501" });
    }
    await expect(asRole("service_role", list)).rejects.toMatchObject({ code: "42501" });
    await expect(asUser(studio.userId, (q) => q("select public.sms_renewal_context(null,null,null,null,null,null)")))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("accepts a personal response once, stores exact unverified evidence for both purposes, and refuses destructive rollback", () =>
    isolated(async (q) => {
      const c = await seed(q);
      const revision = await pending(q, c);
      expect(await pending(q, c)).toBe(revision);
      expect(await receipt(q, c)).toEqual([]);
      expect(await redeem(q, c, revision, { source: "public_booking" })).toBe(0);
      expect(await redeem(q, c, revision, { source: "practitioner" })).toBe(0);
      expect(await redeem(q, c, revision, { words: "\t " })).toBe(0);
      expect(await redeem(q, c, revision, { version: "legacy_client_row_v1" })).toBe(0);
      expect(await redeem(q, c, revision, { version: "appointment_sms_consent_v9" })).toBe(0);
      expect(await redeem(q, { ...c, studioId: other.studioId }, revision)).toBe(0);
      expect(await redeem(q, { ...c, email: "wrong@harness.local" }, revision)).toBe(0);
      expect(await redeem(q, c, randomUUID())).toBe(0);
      expect(await redeem(q, c, revision)).toBe(2);
      expect(await redeem(q, c, revision)).toBe(0);
      expect(await context(q, c)).toBeNull();
      expect(await owner(q)).toEqual([{ client_id: c.id, status: "renewed", has_email: true }]);
      const guard = down.match(/do \$\$[\s\S]*?\n\$\$;/)?.[0];
      expect(guard).toContain("0731 rollback refused");
      expect(guard).not.toMatch(/\bdrop\b/i);
      await q("savepoint refuse_rollback");
      await expect(q(guard!)).rejects.toMatchObject({ code: "55000" });
      await q("rollback to savepoint refuse_rollback");
      expect(await receipt(q, c)).toEqual(PURPOSES.map((purpose) => ({
        purpose, source: LINK, wording_text: WORDS, wording_version: VERSION, phone_e164: c.phone,
        phone_verified_at: null, verification_method: null, bound: true,
      })));
    }));

  it("requires a live full session for this studio and client and allows the shared-number wording without email", () =>
    isolated(async (q) => {
      const c = await seed(q, { email: "" });
      const rev = await pending(q, c);
      expect(await redeem(q, c, rev)).toBe(0);
      expect(await redeem(q, c, rev, { source: PORTAL })).toBe(0);
      for (const neighbor of [await seed(q), await seed(q, { studioId: other.studioId })]) {
        expect(await redeem(q, c, rev, await portal(q, neighbor))).toBe(0);
      }
      const expired = await portal(q, c);
      await q("update public.client_portal_sessions set expires_at=now()-interval '1 minute' where id=$1", [expired.session]);
      expect(await redeem(q, c, rev, expired)).toBe(0);
      const revoked = await portal(q, c);
      await q("update public.client_portal_sessions set revoked_at=now() where id=$1", [revoked.session]);
      expect(await redeem(q, c, rev, revoked)).toBe(0);
      const svc = await q(`insert into public.services(studio_id,name,default_duration_minutes,price_cents,active)
                           values ($1,'Consult',60,0,true) returning id`, [studio.studioId]);
      const hold = await q(`insert into public.public_booking_holds (studio_id,client_id,service_id,practitioner_id,starts_at,ends_at,expires_at)
                            values ($1,$2,$3,$4,now()+interval '3 days',now()+interval '3 days 1 hour',now()+interval '10 minutes') returning id`,
        [studio.studioId, c.id, svc.rows[0]!.id, studio.practitionerId]);
      expect(await redeem(q, c, rev, await portal(q, c, hold.rows[0]!.id))).toBe(0);
      expect(await receipt(q, c)).toEqual([]);
      const answer = { ...await portal(q, c), version: APPOINTMENT_SMS_CONSENT_VERSION, words: PORTAL_WORDS };
      expect(await redeem(q, c, rev, answer)).toBe(2);
      expect(await redeem(q, c, rev, answer)).toBe(0);
      expect(await receipt(q, c)).toEqual(PURPOSES.map((purpose) => ({
        purpose, source: PORTAL, wording_version: APPOINTMENT_SMS_CONSENT_VERSION, wording_text: answer.words, phone_e164: c.phone,
        phone_verified_at: null, verification_method: null, bound: true,
      })));
      expect(await owner(q)).toContainEqual({ client_id: c.id, status: "renewed", has_email: false });
    }));

  it("invalidates earlier revisions across email, archive and number round trips, without invalidating cosmetic formatting", () =>
    isolated(async (q) => {
      const c = await seed(q);
      const original = await pending(q, c);
      const session = await portal(q, c);
      expect(await redeem(q, c, original, { session: session.session })).toBe(0);
      await q("update public.clients set phone=$2 where id=$1", [c.id, c.phone.slice(2)]);
      expect(await pending(q, c)).toBe(original);
      await q("update public.clients set email=null where id=$1", [c.id]);
      expect(await context(q, c)).toBeNull();
      const emailOff = await pending(q, { ...c, email: "" });
      await q("update public.clients set email=$2 where id=$1", [c.id, c.email]);
      expect(await redeem(q, c, original)).toBe(0);
      expect(await redeem(q, c, emailOff, session)).toBe(0);
      const restored = await pending(q, c);
      await q("update public.clients set archived_at=now() where id=$1", [c.id]);
      expect(await context(q, c)).toBeNull();
      expect(await owner(q)).toEqual([]);
      await q("update public.clients set archived_at=null where id=$1", [c.id]);
      expect(await redeem(q, c, restored)).toBe(0);
      const first = await pending(q, c);
      const changed = { ...c, phone: randomNanpTestNumber("556") };
      await q("update public.clients set phone=$2 where id=$1", [c.id, changed.phone]);
      expect(await context(q, c)).toBeNull();
      expect(await redeem(q, changed, first, session)).toBe(0);
      const second = await pending(q, changed);
      await q("update public.clients set phone=$2 where id=$1", [c.id, c.phone]);
      expect(await redeem(q, c, first)).toBe(0);
      expect(await redeem(q, c, second)).toBe(0);
      expect(await redeem(q, c, first, session)).toBe(0);
      expect(await receipt(q, c)).toEqual([]);
      const third = await pending(q, c);
      expect(await redeem(q, c, third)).toBe(2);
      await q("update public.clients set phone=$2 where id=$1", [c.id, changed.phone]);
      await q("update public.clients set phone=$2 where id=$1", [c.id, c.phone]);
      expect((await receipt(q, c)).map((row) => row.bound)).toEqual([false, false]);
      expect(await owner(q)).toEqual([{ client_id: c.id, status: "needed", has_email: true }]);
      expect(await redeem(q, c, third)).toBe(0);
      expect(await redeem(q, c, await pending(q, c))).toBe(2);
    }));

  it("preserves withdrawals after issuance, including separate rows and waitlist STOPs, without disclosing other studios", () =>
    isolated(async (q) => {
      const c = await seed(q);
      const rev = await pending(q, c);
      const session = await portal(q, c);
      await q("update public.clients set sms_opted_out_at=now(),sms_opt_out_source='practitioner' where id=$1", [c.id]);
      expect(await context(q, c)).toBeNull();
      expect(await redeem(q, c, rev)).toBe(0);
      expect(await redeem(q, c, rev, session)).toBe(0);
      expect(await receipt(q, c)).toEqual([]);
      expect(await owner(q)).toEqual([{ client_id: c.id, status: "unavailable", has_email: true }]);
      for (const scenario of ["withdrawn", "waitlist", "fallback"]) {
        const subject = await seed(q);
        const before = await pending(q, subject);
        const foreign = await seed(q, { studioId: other.studioId, phone: subject.phone });
        if (scenario === "withdrawn") {
          await q("update public.clients set sms_opted_out_at=now(),sms_opt_out_source='practitioner' where id=$1", [foreign.id]);
        } else if (scenario === "waitlist") {
          await q(`insert into public.new_client_waitlist_entries (id, studio_id, name, email, phone, status, sms_opted_out_at, sms_opt_out_source)
                   values ($1,$2,'Waiting',$3,$4,'waiting',now(),'twilio_stop')`, [randomUUID(), foreign.studioId, foreign.email, subject.phone]);
        } else {
          await q("select public.record_sms_stop_holds(null,now(),array[$1::uuid],null)", [foreign.id]);
        }
        expect(await context(q, subject)).toBeNull();
        expect(await redeem(q, subject, before)).toBe(0);
        expect(await owner(q)).toContainEqual({ client_id: subject.id, status: "needed", has_email: true });
        expect(await receipt(q, subject)).toEqual([]);
      }
    }));

  it("requires every active and historical keyword key and respects STOP before and during redemption", () =>
    isolated(async (q) => {
      const c = await seed(q);
      const rev = await pending(q, c);
      const k = ring(c.phone);
      const incomplete: KeyInput[] = [
        [null, null], ["[]", []], ["{}", k.p_key_ids], ["[{}]", ["k1"]],
        [JSON.stringify(k.p_phone_hashes), ["k2", "k2"]],
        [JSON.stringify(k.p_phone_hashes.slice(1)), k.p_key_ids],
      ];
      for (const keys of incomplete) {
        expect(await context(q, c, keys)).toBeNull();
        expect(await redeem(q, c, rev, { keys })).toBe(0);
      }
      expect(await keyword(q, c, "stop", "k1")).toBe("recorded");
      expect(await context(q, c)).toBeNull();
      expect(await redeem(q, c, rev, await portal(q, c))).toBe(0);
      expect(await redeem(q, c, rev)).toBe(0);
      const neighbor = await seed(q);
      const oldKeyMissing: KeyInput = [JSON.stringify(ring(neighbor.phone).p_phone_hashes.slice(1)), ["k2"]];
      expect(await context(q, neighbor, oldKeyMissing)).toBeNull();
      expect(await redeem(q, neighbor, await pending(q, neighbor), { keys: oldKeyMissing })).toBe(0);
      expect(await keyword(q, c, "start", "k2")).toBe("restored");
      expect(await receipt(q, c)).toEqual([]);
      const again = await pending(q, c);
      expect(await keyword(q, c, "stop", "k2", null)).toBe("recorded");
      expect(await keyword(q, c, "start", "k2")).toBe("noop");
      expect(await redeem(q, c, again)).toBe(0);
      expect(await receipt(q, c)).toEqual([]);
    }));

  it("accepts a new personal decision only after every sender has lifted its own STOP, leaving both stamps intact", () =>
    isolated(async (q) => {
      const c = await seed(q);
      const old = await pending(q, c);
      const entry = randomUUID();
      await q(`insert into public.new_client_waitlist_entries (id, studio_id, name, email, phone, status)
               values ($1,$2,'Waiting',$3,$4,'waiting')`, [entry, other.studioId, c.email, c.phone]);
      const time = await stoppedAt(q, c);
      await stamp(q, c, time);
      expect(await service(q, "select count(*)::int as result from public.suppress_waitlist_prospects(array[$1::uuid],$2)",
        [entry, time])).toBe(1);
      expect(await context(q, c)).toBeNull();
      expect(await redeem(q, c, old)).toBe(0);
      expect(await owner(q)).toEqual([{ client_id: c.id, status: "unavailable", has_email: true }]);
      expect(await keyword(q, c, "start", "k2", SECOND_SENDER)).toBe("noop");
      expect(await context(q, c)).toBeNull();
      expect(await keyword(q, c, "stop", "k1", SECOND_SENDER)).toBe("recorded");
      expect(await keyword(q, c, "start", "k2")).toBe("restored");
      expect(await context(q, c)).toBeNull();
      expect(await keyword(q, c, "start", "k2", SECOND_SENDER)).toBe("restored");
      expect(await receipt(q, c)).toEqual([]);
      const fresh = await pending(q, c);
      expect(fresh).not.toBe(old);
      expect(await redeem(q, c, old)).toBe(0);
      expect(await redeem(q, c, fresh)).toBe(2);
      expect(await redeem(q, c, fresh)).toBe(0);
      expect(await owner(q)).toEqual([{ client_id: c.id, status: "renewed", has_email: true }]);
      const unchanged = await q(`select sms_opted_out_at=$3 and sms_opt_out_source='twilio_stop' as intact
                                   from public.clients where id=$1
                                 union all
                                 select sms_opted_out_at=$3 and sms_opt_out_source='twilio_stop'
                                   from public.new_client_waitlist_entries where id=$2`, [c.id, entry, time]);
      expect(unchanged.rows).toEqual([{ intact: true }, { intact: true }]);
      expect((await receipt(q, c)).map((r) => r.purpose)).toEqual(PURPOSES);
      await q("update public.clients set phone=$2 where id=$1", [c.id, randomNanpTestNumber("556")]);
      expect(await owner(q)).toEqual([{ client_id: c.id, status: "unavailable", has_email: true }]);
    }));

  it("retires both pending paths on a second STOP after a stamped STOP was lifted, even though 0211 preserves the first stamp", () =>
    isolated(async (q) => {
      const c = await seed(q);
      const session = await portal(q, c);
      const initial = await pending(q, c);
      const firstStamp = await stoppedAt(q, c);
      await stamp(q, c, firstStamp);
      expect(await keyword(q, c, "start", "k2")).toBe("restored");
      const between = await pending(q, c);
      expect(between).not.toBe(initial);
      const secondStamp = await stoppedAt(q, c);
      // The route updates only unstamped rows. The revision stored for this contact cannot rotate again here.
      await stamp(q, c, secondStamp);
      expect(await context(q, c)).toBeNull();
      expect(await redeem(q, c, between, session)).toBe(0);
      expect(await keyword(q, c, "start", "k2")).toBe("restored");
      const after = await pending(q, c);
      expect(after).not.toBe(initial);
      expect(after).not.toBe(between);
      expect(await pending(q, c)).toBe(after);
      const kept = await q("select sms_opted_out_at=$2 and sms_opt_out_source='twilio_stop' as intact from public.clients where id=$1",
        [c.id, firstStamp]);
      expect(kept.rows).toEqual([{ intact: true }]);
      for (const prior of [initial, between]) {
        expect(await redeem(q, c, prior)).toBe(0);
        expect(await redeem(q, c, prior, session)).toBe(0);
      }
      expect(await receipt(q, c)).toEqual([]);
      expect(await redeem(q, c, after, session)).toBe(2);
      expect(await redeem(q, c, after)).toBe(0);
    }));

  it("retires ledger-only offers across sender and key changes without invalidating for a different phone or key ordering", () =>
    isolated(async (q) => {
      const c = await seed(q);
      const session = await portal(q, c);
      const original = await pending(q, c);
      expect(await keyword(q, c, "stop", "k1", SECOND_SENDER)).toBe("recorded");
      expect(await context(q, c)).toBeNull();
      expect(await keyword(q, c, "start", "k2", SECOND_SENDER)).toBe("restored");
      const between = await pending(q, c);
      expect(between).not.toBe(original);
      expect(await redeem(q, c, original)).toBe(0);
      expect(await redeem(q, c, original, session)).toBe(0);
      // A different recipient's STOP must neither change this approval nor reveal activity through a changed revision.
      const unrelated = await seed(q, { studioId: other.studioId, phone: randomNanpTestNumber("556") });
      expect(await keyword(q, unrelated, "stop", "k2")).toBe("recorded");
      const hashes = ring(c.phone);
      expect(await context(q, c, [JSON.stringify([...hashes.p_phone_hashes].reverse()), [...hashes.p_key_ids].reverse()]))
        .toEqual({ revision: between });
      expect(await keyword(q, c, "stop", "k2")).toBe("recorded");
      expect(await keyword(q, c, "start", "k1")).toBe("restored");
      const after = await pending(q, c);
      expect(after).not.toBe(between);
      expect(await redeem(q, c, between)).toBe(0);
      expect(await redeem(q, c, between, session)).toBe(0);
      expect(await receipt(q, c)).toEqual([]);
      expect((await q("select 1 from public.sms_renewal_revisions where client_id=$1", [c.id])).rows).toEqual([]);
      expect(await redeem(q, c, after)).toBe(2);
      expect(await redeem(q, c, after, session)).toBe(0);
    }));

  it("does not mistake a pre-STOP agreement, wrong phone or unrelated stamp for a personal decision after STOP", () =>
    isolated(async (q) => {
      const earlier = await seed(q);
      expect(await redeem(q, earlier, await pending(q, earlier))).toBe(2);
      await stamp(q, earlier, await stoppedAt(q, earlier));
      expect(await owner(q)).toContainEqual({ client_id: earlier.id, status: "unavailable", has_email: true });
      const c = await seed(q);
      const time = await stoppedAt(q, c);
      await stamp(q, c, time);
      const unrelated = await seed(q);
      await stamp(q, unrelated, time);
      expect(await keyword(q, c, "start", "k2")).toBe("restored");
      expect(await context(q, unrelated)).toBeNull();
      const fresh = await pending(q, c);
      const another = await seed(q, { studioId: other.studioId, phone: c.phone });
      await stamp(q, another, new Date(Date.parse(time) - 60_000).toISOString());
      expect(await context(q, c)).toBeNull();
      expect(await redeem(q, c, fresh, await portal(q, c))).toBe(0);
      expect(await receipt(q, c)).toEqual([]);
    }));

  it("requires a held row stamp to be explained by its recovered STOP and a later same-sender START before portal renewal", () =>
    isolated(async (q) => {
      const c = await seed(q);
      const held = new Date(Date.now() - 60_000).toISOString();
      const sid = messageSid();
      await stamp(q, c, held);
      expect(await service(q, "select public.record_sms_stop_holds($1,$2,array[$3::uuid],null) as result",
        [sid, held, c.id])).toBe(1);
      expect(await context(q, c)).toBeNull();
      expect(await keyword(q, c, "stop", "k1", SENDER, sid)).toBe("recorded");
      expect(await context(q, c)).toBeNull();
      expect(await keyword(q, c, "start", "k2")).toBe("restored");
      expect(await receipt(q, c)).toEqual([]);
      const revision = await pending(q, c);
      expect(await redeem(q, c, revision, await portal(q, c))).toBe(2);
      expect(await owner(q)).toEqual([{ client_id: c.id, status: "renewed", has_email: true }]);
    }));

  it("waits behind an uncommitted inbound STOP and then refuses the racing confirmation even before row stamping", async () => {
    // Use a different studio so the two committed fixture transactions cannot affect the owner pagination cases.
    const c = await adminTx((q) => seed(q, { studioId: other.studioId }));
    const revision = await adminTx((q) => pending(q, c));
    let verifierPid: number | undefined;
    const { pendingResult } = await adminTx(async (stopping) => {
      // 0423 refuses legacy fixture writes after a first hashed commit. Preserve the existing ledger mode.
      const hashed = (await stopping("select exists(select 1 from public.sms_keyword_events where phone_hash is not null) as used")).rows[0]!.used;
      const outcome = hashed
        ? await keyword(stopping, c, "stop", "k1")
        : await service(stopping, "select public.record_sms_keyword($1,$2,'stop',$3) as result", [SENDER, c.phone, messageSid()]);
      expect(outcome).toBe("recorded");
      const pendingResult = adminTx(async (confirming) => {
        await confirming("set local statement_timeout = '15s'");
        verifierPid = (await confirming("select pg_backend_pid() as pid")).rows[0]!.pid;
        const answer = await redeem(confirming, c, revision);
        expect(answer).toBe(0);
        return answer;
      }).then((value) => ({ value }), (error: unknown) => ({ error }));
      // Observe actual contention between these two sessions. A timer alone cannot prove ordering.
      await expect.poll(async () => {
        if (!verifierPid) return false;
        const state = await stopping("select pg_backend_pid() = any(pg_blocking_pids($1)) as blocked", [verifierPid]);
        return state.rows[0]!.blocked;
      }, { timeout: 8_000 }).toBe(true);
      // Do not await confirmation until the STOP transaction has committed and released its lock.
      return { pendingResult };
    });
    expect(await pendingResult).toEqual({ value: 0 });
    await adminTx(async (q) => {
      expect(await context(q, c)).toBeNull();
      expect(await receipt(q, c)).toEqual([]);
    });
  }, 25_000);

  it("rejects a missing key used only by a waitlist choice and never borrows that agreement", () =>
    isolated(async (q) => {
      const c = await seed(q);
      const entry = randomUUID();
      const keys = ring(c.phone);
      const revision = await pending(q, c);
      await q(`insert into public.new_client_waitlist_entries
                 (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance)
               values ($1,$2,'Waiting',$3,$4,'waiting','public_booking',now(),'form')`,
        [entry, studio.studioId, c.email, c.phone]);
      await q(`insert into public.waitlist_sms_reconsent_events
                 (studio_id,entry_id,nonce_hash,phone_hash,hash_key_id,sender_e164,wording_text,wording_version,choice,verification_method,ledger_watermark)
               values ($1,$2,$3,decode($4,'hex'),'k1',$5,'Waitlist only','v1','texts','sms_otp',0)`,
        [studio.studioId, entry, randomBytes(32), keys.p_phone_hashes[0]!.hash, SENDER]);
      const omitted: KeyInput = [JSON.stringify(keys.p_phone_hashes.slice(1)), ["k2"]];
      expect(await context(q, c, omitted)).toBeNull();
      expect(await redeem(q, c, revision, { keys: omitted })).toBe(0);
      expect(await pending(q, c)).toBe(revision);
      expect(await receipt(q, c)).toEqual([]);
      expect(await owner(q)).toEqual([{ client_id: c.id, status: "needed", has_email: true }]);
    }));

  it("keeps a legacy plaintext STOP effective even with every hash key present", () =>
    isolated(async (q) => {
      const c = await seed(q);
      const rev = await pending(q, c);
      await q(`insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source)
               values ($1,$2,'stop','twilio_inbound')`, [SENDER, c.phone]);
      expect(await context(q, c)).toBeNull();
      expect(await redeem(q, c, rev)).toBe(0);
      expect(await receipt(q, c)).toEqual([]);
    }));

  it("checks each purpose for this client only and preserves valid earlier wording", () =>
    isolated(async (q) => {
      const c = await seed(q);
      const missing = await seed(q, { phone: c.phone });
      const foreign = await seed(q, { studioId: other.studioId, phone: c.phone });
      const noStamp = await seed(q, {}, false);
      const noPhone = await seed(q, { phone: "12" });
      expect(await context(q, noStamp)).toBeNull();
      expect(await redeem(q, noStamp, noStamp.id)).toBe(0);
      expect(await context(q, { ...noPhone, phone: c.phone })).toBeNull();
      expect(await context(q, { ...c, phone: c.phone.slice(2) })).toBeNull();
      const book = async (client: Subject, purposes: string[], version: string) => {
        await q("select public.record_sms_consent($1,$2,$3,$4::public.sms_consent_purpose[],'Earlier appointment wording',$5)",
          [client.studioId, client.id, client.phone, purposes, version]);
      };
      const revision = await pending(q, c);
      await book(c, PURPOSES, "appointment_sms_consent_v1");
      await book(foreign, PURPOSES, "appointment_sms_consent_v3");
      expect(await context(q, c)).toBeNull();
      expect(await redeem(q, c, revision)).toBe(0);
      expect(await context(q, foreign)).toBeNull();
      const partial = await pending(q, missing);
      await book(missing, ["appointment_reminders"], "appointment_sms_consent_v2");
      expect(await pending(q, missing)).toBe(partial);
      const rows = await owner(q);
      expect(rows).toHaveLength(3);
      expect(rows).toContainEqual({ client_id: c.id, status: "current", has_email: true });
      expect(rows).toContainEqual({ client_id: missing.id, status: "needed", has_email: true });
      expect(rows).toContainEqual({ client_id: noPhone.id, status: "unavailable", has_email: true });
      expect(await redeem(q, missing, partial)).toBe(2);
      expect(await context(q, missing)).toBeNull();
      expect(await owner(q)).toContainEqual({ client_id: missing.id, status: "renewed", has_email: true });
      expect(await receipt(q, missing)).toHaveLength(3);
      expect(await receipt(q, c)).toHaveLength(2);
    }));

  it("returns a maximum of 51 rows per owner page with an exclusive cursor", () =>
    isolated(async (q) => {
      const seeded = await q(`insert into public.clients(studio_id,name,phone,sms_consent_at,sms_consent_source)
                              select $1,'Page ' || n,null,now(),'public_booking' from generate_series(1,54) n returning id`,
        [studio.studioId]);
      const ids = seeded.rows.map((r) => r.id as string).sort();
      const first = await owner(q, null, 1000);
      expect(first.map((r) => r.client_id)).toEqual(ids.slice(0, 51));
      expect((await owner(q, ids[50]!, 4)).map((r) => r.client_id)).toEqual(ids.slice(51));
      expect(await owner(q, null, 0)).toEqual([]);
    }));
});
