import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { parseSmsPermissionFacts, rowStopStands, smsSendVerdict } from "@/lib/sms/consent-ledger";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";
import { adminQuery, adminTx, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx } from "./helpers/deploy-first";
import { makeNumberAllocator } from "./helpers/sms-numbers";

const down = readFileSync("supabase/rollbacks/0738_inbound_sms_stop_receipts.down.sql", "utf8")
  .replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const sid = () => "SM" + randomUUID().replaceAll("-", "");
const numberFor = makeNumberAllocator();
const phone = () => randomNanpTestNumber("555");
let first: SeededStudio;
let second: SeededStudio;
beforeAll(async () => {
  first = await seedStudio("held-stop-0738");
  second = await seedStudio("other-stop-0738");
});
afterAll(closePool);

type Key = "k1" | "k2";
type Sender = { sender: string | null; account?: string; shared?: boolean };
type Options = { active?: Key; only?: Key; noKeys?: boolean };
function ring(to: string, opt: Options = {}) {
  const keys = { k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 };
  const keyring = ledgerPhoneArgs(to, {
    SMS_PHONE_HASH_KEYS: JSON.stringify(opt.only ? { [opt.only]: keys[opt.only] } : keys),
    SMS_PHONE_HASH_ACTIVE_KEY: opt.active ?? opt.only ?? "k1",
  });
  if (!keyring.ok) throw new Error("Missing synthetic keyring");
  const k = keyring.args;
  return [JSON.stringify(k.p_phone_hashes), k.p_active_key_id, k.p_key_ids] as const;
}

async function signed(
  q: UserQuery, sender: Sender, to: string, kind: "stop" | "hold" | "start", message: string | null = sid(), opt: Options = {},
) {
  await q("set local role service_role");
  const reply = await q(
    `select public.record_signed_sms_keyword($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::text[]) as r`,
    [sender.sender, to, kind, message, sender.account ? "hone" : "legacy", sender.account ?? null, sender.shared ?? false,
      ...(opt.noKeys ? [null, null, null] : ring(to, opt))],
  );
  await q("reset role");
  return reply.rows[0]!.r as { result: string; held?: number; phone_held?: boolean; clients?: number; prospects?: number };
}

async function shared(q: UserQuery): Promise<Sender> {
  const sender = phone();
  await q("select public.register_sms_platform_number($1, null, 'synthetic-0738')", [sender]);
  // Constraint: a studio number another suite approved moments ago would rightly get a copy of a STOP held here.
  await q("set local session_replication_role = replica");
  await q("update public.sms_shared_stop_carries set created_at = created_at - interval '1 day'");
  await q("set local session_replication_role = origin");
  return { sender, shared: true };
}

async function assigned(q: UserQuery, studio: SeededStudio): Promise<Sender> {
  const account = "AC" + randomUUID().replaceAll("-", "");
  const sender = numberFor(studio.studioId, "A");
  const lease = randomUUID();
  expect((await q("select * from public.begin_studio_twilio_account($1, $2)", [studio.studioId, lease])).rows[0]!.result).toBe("make");
  expect((await q("select public.save_studio_twilio_account($1,$2,$3) as r", [studio.studioId, lease, account])).rows[0]!.r).toBe("saved");
  const claim = await q("select result from public.claim_studio_sms_provisioning($1,$2,'US',null,$3)",
    [studio.studioId, studio.userId, sender]);
  expect(claim.rows[0]!.result).toBe("claimed");
  await q(`update public.studio_sms_senders set phone_number_sid = $2, phone_number = claimed_phone_number
           where studio_id = $1 and status='provisioning'`, [studio.studioId, "PN" + randomUUID().replaceAll("-", "")]);
  return { sender, account };
}

async function client(q: UserQuery, to: string, s = first) {
  const id = randomUUID();
  await q("insert into public.clients (id, studio_id, name, phone) values ($1,$2,'Synthetic STOP client',$3)", [id, s.studioId, to]);
  return id;
}

async function prospect(q: UserQuery, to: string, agreed = true) {
  await q("select set_config('hone.admission_mode_studio_id',$1,true)", [second.studioId]);
  await q(`update public.studios set new_client_admission_mode='waitlist', new_client_admission_mode_set_at=now(),
    send_waitlist_invitation_sms=true where id=$1`, [second.studioId]);
  const signup = await q(
    "select * from public.join_new_client_waitlist_with_phone_and_sms_answer($1,'Synthetic STOP prospect',$2,$3,false,$4)",
    [second.studioId, randomUUID() + "@example.test", to, agreed],
  );
  expect(signup.rows[0]!.entry_id).toBeTruthy();
  return signup.rows[0]!.entry_id as string;
}

async function state(q: UserQuery, message: string) {
  return (await q(`select
    (select count(*)::int from public.sms_inbound_receipts where message_sid = $1) as receipts,
    (select count(*)::int from public.sms_keyword_events where message_sid = $1) as events,
    (select count(*)::int from public.sms_stop_holds where message_sid = $1) as holds,
    (select count(*)::int from public.sms_stop_holds where message_sid = $1 and octet_length(proof_digest)=32) as proofs`,
  [message])).rows[0]!;
}

async function facts(q: UserQuery, id: string, to: string) {
  const [values, , keys] = ring(to);
  const event = (await q(
    `select sms_opted_out_at::text stamp, public.sms_send_permission_facts(
      c.studio_id,$2,c.sms_opted_out_at,$3::jsonb,$4::text[]) facts from public.clients c where c.id=$1`,
    [id, to, values, keys],
  )).rows[0]!;
  const parsed = parseSmsPermissionFacts(event.facts);
  expect(parsed).not.toBeNull();
  return { facts: parsed!, stamp: event.stamp as string | null };
}

async function refuse(q: UserQuery, work: () => Promise<unknown>, code: string) {
  await q("savepoint refusal");
  await expect(work()).rejects.toMatchObject({ code });
  await q("rollback to savepoint refusal");
}

describe("0738 · the signed STOP transaction", () => {
  it("uses only the two service commands, never exposes erase-linked proofs or either internal function", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      const row = (await adminQuery(`select
        has_function_privilege($1, 'public.record_signed_sms_keyword(text,text,text,text,text,text,boolean,jsonb,text,text[])','execute') as signed,
        has_function_privilege($1, 'public.record_sms_keyword(text,text,text,text,jsonb,text,text[])','execute') as legacy,
        has_function_privilege($1, 'public.record_sms_keyword_0423(text,text,text,text,jsonb,text,text[])','execute') as core,
        has_function_privilege($1, 'public.sms_stop_hold_proof(text,bytea,jsonb,timestamptz,uuid,uuid)','execute') as digest,
        has_any_column_privilege($1,'public.sms_stop_holds','select,update,insert,references') as cols,
        relrowsecurity and relforcerowsecurity as forced from pg_class where oid='public.sms_stop_holds'::regclass`, [role])).rows[0];
      expect(row).toEqual({ signed: role === "service_role", legacy: role === "service_role", core: false, digest: false, cols: false, forced: true });
    }
  });

  it("real keyring refusal, two studios, one prospect, a rotated-key retry and a fresh START", () => inRolledBackTx(async (q) => {
    const from = phone();
    const sharedNumber = await shared(q);
    const a = await client(q, from);
    const b = await client(q, from.slice(2), second);
    const other = await client(q, phone());
    const waiting = await prospect(q, from);
    const message = sid();
    const oldStart = sid();
    expect((await signed(q, sharedNumber, phone(), "stop", sid(), { active: "k2" })).result).toBe("recorded");
    expect(await signed(q, sharedNumber, from, "stop", message, { only: "k1" }))
      .toEqual({ result: "held", held: 3, phone_held: true, clients: 2, prospects: 1, assigned: true, audit_failed: false });
    expect(await state(q, message)).toEqual({ receipts: 0, events: 0, holds: 3, proofs: 3 });
    const stamps = await q(`select h.held_at::text as at, h.proof_key_id as kid,
      h.held_at=coalesce(c.sms_opted_out_at,w.sms_opted_out_at) as exact,
      coalesce(c.sms_opt_out_source,w.sms_opt_out_source)='twilio_stop' as twilio
      from public.sms_stop_holds h left join public.clients c on h.client_id=c.id
      left join public.new_client_waitlist_entries w on h.entry_id=w.id
      where h.message_sid=$1 and (h.client_id=any($2::uuid[]) or h.entry_id=$3)`, [message, [a,b], waiting]);
    expect(stamps.rows).toHaveLength(3);
    for (const row of stamps.rows) expect(row).toEqual({ at: stamps.rows[0]!.at, kid: "k1", exact: true, twilio: true });
    expect((await facts(q, other, from)).stamp).toBeNull();
    expect((await facts(q, b, from)).facts.keywords).toContainEqual(expect.objectContaining({ sender: null, stopStands: true }));
    expect((await signed(q, sharedNumber, from, "start", oldStart)).result).toBe("noop");
    expect(await signed(q, sharedNumber, from, "hold", message))
      .toMatchObject({ result: "held", held: 3, phone_held: true, clients: 0, prospects: 0 });
    expect(await signed(q, sharedNumber, from, "hold", message, { active: "k2" }))
      .toMatchObject({ result: "held", held: 3, phone_held: true, clients: 0, prospects: 0 });
    await refuse(q, () => q("select public.record_sms_keyword($1,$2,'stop',$3,$4::jsonb,$5,$6::text[])",
      [sharedNumber.sender, from, message, ...ring(from)]), "55000");
    await refuse(q, () => signed(q, sharedNumber, from, "stop", message, { only: "k2" }), "P0002");
    expect((await signed(q, sharedNumber, from, "stop", message, { active: "k2" })).result).toBe("recorded");
    expect((await signed(q, sharedNumber, from, "hold", message)).result).toBe("duplicate");
    expect((await signed(q, sharedNumber, from, "start", oldStart)).result).toBe("duplicate");
    expect((await facts(q, a, from)).facts.keywords).toContainEqual(expect.objectContaining({ sender: sharedNumber.sender, stopStands: true }));
    expect((await signed(q, sharedNumber, from, "start")).result).toBe("restored");
    expect((await signed(q, sharedNumber, from, "stop", message)).result).toBe("duplicate");
    expect(await state(q, message)).toEqual({ receipts: 1, events: 1, holds: 3, proofs: 3 });
    for (const id of [a, b]) {
      const { facts: f, stamp } = await facts(q, id, from);
      expect(stamp).toBe(stamps.rows[0]!.at);
      expect(f.stampExplained).toBe(true);
      expect(rowStopStands(f.keywords, sharedNumber.sender, stamp, f.stampExplained)).toBe(false);
      expect(f.keywords.every((k) => !k.stopStands)).toBe(true);
      expect(smsSendVerdict(f, { purpose: "appointment_reminders", sender: sharedNumber.sender, rowStopAt: stamp }).ok).toBe(false);
    }
    const proof = await q(`select hash_key_id as kid, phone_e164 is null as masked,
        (select count(*)::int from public.audit_logs where action='sms_opt_out' and metadata->>'twilio_message_sid'=$1) as audits
        from public.sms_keyword_events where message_sid=$1`, [message]);
    expect(proof.rows).toEqual([{ kid: "k2", masked: true, audits: 3 }]);
    await refuse(q, () => q(down), "55000");
  }));

  it("a rejected hold insert leaves neither orphan stamps nor a consumed receipt", () => inRolledBackTx(async (q) => {
    const from = phone();
    const s = await shared(q);
    const id = await client(q, from);
    const entry = await prospect(q, from);
    const message = sid();
    await q("savepoint temporary_constraint");
    await q("alter table public.sms_stop_holds add constraint synthetic_refusal check (proof_digest is null) not valid");
    await refuse(q, () => signed(q, s, from, "hold", message), "23514");
    expect(await state(q, message)).toEqual({ receipts: 0, events: 0, holds: 0, proofs: 0 });
    expect((await facts(q, id, from)).stamp).toBeNull();
    expect((await q("select sms_opted_out_at from public.new_client_waitlist_entries where id=$1", [entry])).rows[0]!.sms_opted_out_at).toBeNull();
    await q("rollback to savepoint temporary_constraint");
    expect(await signed(q, s, from, "stop", message)).toMatchObject({ result: "recorded", clients: 1, prospects: 1 });
    expect(await state(q, message)).toEqual({ receipts: 1, events: 1, holds: 0, proofs: 0 });
  }));

  it("a contact or sender which no longer matches cannot retire a pending hold, even after A to B to A", () => inRolledBackTx(async (q) => {
    const from = phone();
    const sharedNumber = await shared(q);
    const alternate = await shared(q);
    const a = await client(q, from);
    const b = await client(q, from, second);
    const message = sid();
    expect((await signed(q, sharedNumber, from, "hold", message)).held).toBe(2);
    expect((await signed(q, sharedNumber, phone(), "stop", message)).result).toBe("refused");
    expect((await signed(q, alternate, from, "stop", message)).result).toBe("refused");
    expect((await signed(q, sharedNumber, from, "start", message)).result).toBe("refused");
    await q("update public.clients set phone=$1 where id=$2", [phone(), b]);
    expect((await signed(q, sharedNumber, from, "stop", message)).result).toBe("refused");
    await q("update public.clients set phone=$1 where id=$2", [from, b]);
    expect((await signed(q, sharedNumber, from, "stop", message)).result).toBe("refused");
    expect((await signed(q, sharedNumber, from, "start")).result).toBe("noop");
    expect(await state(q, message)).toEqual({ receipts: 0, events: 0, holds: 2, proofs: 2 });
    expect((await facts(q, a, from)).facts.keywords).toContainEqual(expect.objectContaining({ sender: null, stopStands: true }));
  }));

  it("retains a failed Canadian STOP for the original phone after its only contact moves and another studio adds it", () => inRolledBackTx(async (q) => {
    const original = phone();
    const changed = phone();
    const current = await client(q, original);
    const s = await shared(q);
    const message = sid();
    expect((await signed(q, s, phone(), "stop", sid(), { active: "k2" })).result).toBe("recorded");
    expect(await signed(q, s, original, "stop", message, { only: "k1" })).toMatchObject({ result: "held", held: 1, phone_held: true });
    const blocked = expect.objectContaining({ sender: null, stopStands: true });
    const initial = await facts(q, current, original);
    expect(initial.facts.keywords).toEqual([blocked]);
    expect(initial.stamp).toBeTruthy();
    await q("update public.clients set phone=$1 where id=$2", [changed, current]);
    expect((await facts(q, current, changed)).facts.keywords).toEqual([blocked]);
    const [hashes, , keys] = ring(original, { active: "k2" });
    const read = await q("select public.sms_send_permission_facts(null,$1,null,$2::jsonb,$3::text[]) as f", [original, hashes, keys]);
    expect(parseSmsPermissionFacts(read.rows[0]!.f)?.keywords).toEqual([blocked]);
    const replacement = await client(q, original, second);
    expect((await signed(q, s, original, "stop", message)).result).toBe("refused");
    expect((await signed(q, s, original, "start")).result).toBe("noop");
    const waiting = await facts(q, replacement, original);
    expect(waiting.stamp).toBeNull();
    expect(waiting.facts.keywords).toEqual([blocked]);
    expect(smsSendVerdict(waiting.facts, { purpose: "appointment_reminders", sender: s.sender }))
      .toEqual({ ok: false, reason: "stopped" });
    expect((await facts(q, current, changed)).stamp).toEqual(initial.stamp);
    const unrelated = phone();
    expect((await facts(q, await client(q, unrelated), unrelated)).facts.keywords).toEqual([]);
    expect(await state(q, message)).toEqual({ receipts: 0, events: 0, holds: 1, proofs: 1 });
    await refuse(q, () => q(down), "55000");
  }));

  it.each(["key", "SID"])("reports a row-only hold without a %s, including when the contact moves", missing =>
    inRolledBackTx(async (q) => {
      const original = phone();
      const changed = phone();
      const id = await client(q, original);
      const s = await shared(q);
      const message = sid();
      expect(await signed(q, s, original, "stop", missing === "SID" ? null : message, { noKeys: missing === "key" }))
        .toMatchObject({ result: "held", held: 1, phone_held: false, clients: 1 });
      expect((await q(`select message_sid, proof_key_id, proof_phone_digest, proof_digest
        from public.sms_stop_holds where client_id=$1`, [id])).rows)
        .toEqual([{ message_sid: null, proof_key_id: null, proof_phone_digest: null, proof_digest: null }]);
      const before = await facts(q, id, original);
      expect(before.stamp).toBeTruthy();
      expect(before.facts.keywords).toContainEqual(expect.objectContaining({ sender: null, stopStands: true }));
      await q("update public.clients set phone=$1 where id=$2", [changed, id]);
      expect((await facts(q, id, changed)).facts.keywords).toContainEqual(expect.objectContaining({ sender: null, stopStands: true }));
      const replacement = await client(q, original, second);
      expect((await facts(q, replacement, original)).facts.keywords).toEqual([]);
      expect((await signed(q, s, original, "stop", message)).result).toBe("recorded");
      expect((await facts(q, replacement, original)).facts.keywords)
        .toContainEqual(expect.objectContaining({ sender: s.sender, stopStands: true }));
      expect((await facts(q, id, changed)).stamp).toEqual(before.stamp);
    }));

  it("requires recovery if a failed STOP has no matching subject, but can record the retry before a new contact exists", () =>
    inRolledBackTx(async (q) => {
      const s = await shared(q);
      const from = phone();
      const message = sid();
      expect((await signed(q, s, phone(), "stop", sid(), { active: "k2" })).result).toBe("recorded");
      expect(await signed(q, s, from, "stop", message, { only: "k1" }))
        .toMatchObject({ result: "held", held: 0, phone_held: false, clients: 0, prospects: 0 });
      expect(await state(q, message)).toEqual({ receipts: 0, events: 0, holds: 0, proofs: 0 });
      expect(await signed(q, s, from, "stop", message)).toMatchObject({ result: "recorded", held: 0 });
      expect((await facts(q, await client(q, from), from)).facts.keywords)
        .toContainEqual(expect.objectContaining({ sender: s.sender, stopStands: true }));
    }));

  it("never reports erased evidence as phone coverage after the last subject leaves", () => inRolledBackTx(async (q) => {
    const from = phone();
    const s = await shared(q);
    const id = await client(q, from);
    const message = sid();
    expect(await signed(q, s, from, "hold", message)).toMatchObject({ result: "held", held: 1, phone_held: true });
    await q("delete from public.clients where id=$1", [id]);
    expect(await state(q, message)).toEqual({ receipts: 0, events: 0, holds: 0, proofs: 0 });
    expect(await signed(q, s, from, "hold", message)).toMatchObject({ result: "held", held: 0, phone_held: false });
    expect((await signed(q, s, from, "stop", message)).result).toBe("recorded");
    expect(await state(q, message)).toEqual({ receipts: 1, events: 1, holds: 0, proofs: 0 });
  }));

  it("checks each unresolved proof key even before the first hashed event and retires its key dependency only on exact repair", () => inRolledBackTx(async (q) => {
    const from = phone();
    const s = await shared(q);
    const id = await client(q, from);
    const message = sid();
    expect((await signed(q, s, from, "hold", message, { only: "k1" })).held).toBe(1);
    const [k2Hashes, , k2Keys] = ring(from, { only: "k2" });
    const [bothHashes, , bothKeys] = ring(from);
    const gap = async (hashes: string, keys: string[]) =>
      (await q("select public.sms_send_permission_facts(null,$1,null,$2::jsonb,$3::text[])->'keyring_gap' as gap",
        [from, hashes, keys])).rows[0]!.gap;
    await refuse(q, () => q("select public.sms_send_permission_facts(null,$1)", [from]), "55000");
    expect(await gap(k2Hashes, k2Keys)).toBe(true);
    expect(await gap(k2Hashes, bothKeys)).toBe(true);
    expect(await gap(bothHashes, k2Keys)).toBe(true);
    expect(await gap(bothHashes, bothKeys)).toBe(false);
    expect((await signed(q, s, from, "stop", message, { active: "k2" })).result).toBe("recorded");
    expect(await gap(k2Hashes, k2Keys)).toBe(false);
    expect((await facts(q, id, from)).facts.keywords).toEqual([expect.objectContaining({ sender: s.sender, stopStands: true })]);
  }));

  it("erases the departed row's proof and refuses both a partial group and a same-size replacement", () => inRolledBackTx(async (q) => {
    const from = phone();
    const s = await shared(q);
    const a = await client(q, from);
    const b = await client(q, from, second);
    const message = sid();
    expect((await signed(q, s, from, "hold", message)).held).toBe(2);
    expect((await q("select count(distinct proof_digest)::int n from public.sms_stop_holds where message_sid=$1",
      [message])).rows[0]!.n).toBe(2);
    await q("savepoint existing_group");
    await q("update public.clients set phone=$1 where id=$2", [phone(), b]);
    await client(q, from, second);
    expect((await signed(q, s, from, "stop", message)).result).toBe("refused");
    await q("rollback to savepoint existing_group");
    await q("delete from public.clients where id=$1", [b]);
    expect(await state(q, message)).toEqual({ receipts: 0, events: 0, holds: 1, proofs: 1 });
    expect((await signed(q, s, from, "stop", message)).result).toBe("refused");
    const replacement = await client(q, from, second);
    expect((await signed(q, s, from, "stop", message)).result).toBe("refused");
    expect((await facts(q, replacement, from)).stamp).toBeNull();
    expect((await facts(q, a, from)).facts.keywords).toContainEqual(expect.objectContaining({ sender: null, stopStands: true }));
  }));

  it("reconciles an exact STOP without reversing a waitlist decline or a separate practitioner withdrawal", () => inRolledBackTx(async (q) => {
    const from = phone();
    const s = await shared(q);
    const id = await client(q, from);
    const entry = await prospect(q, from, false);
    await q("update public.clients set sms_opted_out_at=now()-interval '1 day',sms_opt_out_source='practitioner' where id=$1", [id]);
    const message = sid();
    expect((await signed(q, s, from, "hold", message)).held).toBe(2);
    expect((await signed(q, s, from, "stop", message)).result).toBe("recorded");
    expect((await signed(q, s, from, "start")).result).toBe("restored");
    const read = await facts(q, id, from);
    expect(read.facts.withdrawn).toBe(true);
    expect(smsSendVerdict(read.facts, { purpose: "appointment_confirmations", sender: s.sender, rowStopAt: read.stamp }))
      .toEqual({ ok: false, reason: "stopped" });
    expect((await q(`select sms_consent_at is null as declined,sms_opted_out_at is not null as stamped
      from public.new_client_waitlist_entries where id=$1`, [entry])).rows[0]).toEqual({ declined: true, stamped: true });
  }));

  it("a mixed legacy and signed hold is refused by both callers", () => inRolledBackTx(async (q) => {
    const from = phone();
    const s = await shared(q);
    const id = await client(q, from);
    const message = sid();
    expect((await signed(q, s, from, "hold", message)).held).toBe(1);
    await q("select public.record_sms_stop_holds($1,clock_timestamp()+interval '1 second',$2::uuid[],'{}'::uuid[])", [message, [id]]);
    expect((await signed(q, s, from, "stop", message)).result).toBe("refused");
    await refuse(q, () => q("select public.record_sms_keyword($1,$2,'stop',$3,$4::jsonb,$5,$6::text[])",
      [s.sender, from, message, ...ring(from)]), "55000");
    expect(await state(q, message)).toEqual({ receipts: 0, events: 0, holds: 2, proofs: 1 });
  }));

  it("distinct senders share the immutable original stamp but only the right START lifts each STOP", () => inRolledBackTx(async (q) => {
    const from = phone();
    const a = await assigned(q, first);
    const b = await assigned(q, second);
    const id = await client(q, from);
    const firstStop = sid();
    const secondStop = sid();
    expect((await signed(q, a, from, "hold", firstStop)).held).toBe(1);
    expect((await signed(q, a, from, "stop", firstStop)).result).toBe("recorded");
    const original = (await facts(q, id, from)).stamp;
    expect((await signed(q, b, from, "hold", secondStop)).held).toBe(1);
    expect((await signed(q, { ...b, account: a.account }, from, "stop", secondStop)).result).toBe("refused");
    expect((await signed(q, b, from, "stop", secondStop)).result).toBe("recorded");
    expect((await signed(q, b, from, "start")).result).toBe("restored");
    const read = await facts(q, id, from);
    expect(read.stamp).toBe(original);
    expect(read.facts.keywords).toContainEqual(expect.objectContaining({ sender: a.sender, stopStands: true }));
    expect(read.facts.keywords).toContainEqual(expect.objectContaining({ sender: b.sender, stopStands: false }));
    expect((await signed(q, a, from, "start")).result).toBe("restored");
    expect((await facts(q, id, from)).facts.keywords.every((k) => !k.stopStands)).toBe(true);
    expect((await signed(q, a, from, "stop", firstStop)).result).toBe("duplicate");
    expect(await state(q, firstStop)).toEqual({ receipts: 1, events: 1, holds: 1, proofs: 1 });
  }));

  it("a released number cannot accept a delayed retry or START, while later STOPs still count", () => inRolledBackTx(async (q) => {
    const from = phone();
    const a = await assigned(q, first);
    const id = await client(q, from);
    const pending = sid();
    expect((await signed(q, a, from, "hold", pending)).held).toBe(1);
    await q("update public.studio_sms_senders set status='releasing' where studio_id=$1", [first.studioId]);
    await q("update public.studio_sms_senders set status='released', released_at=now() where studio_id=$1", [first.studioId]);
    expect((await signed(q, a, from, "stop", pending)).result).toBe("refused");
    const start = sid();
    expect((await signed(q, a, from, "start", start)).result).toBe("ignored");
    expect((await signed(q, a, from, "stop")).result).toBe("recorded");
    expect((await signed(q, a, from, "start", start)).result).toBe("duplicate");
    expect(await state(q, start)).toEqual({ receipts: 1, events: 0, holds: 0, proofs: 0 });
    expect((await facts(q, id, from)).facts.keywords).toEqual(expect.arrayContaining([
      expect.objectContaining({ sender: null, stopStands: true }),
      expect.objectContaining({ sender: a.sender, stopStands: true }),
    ]));
  }));

  it("W4 keeps a released studio number that returned as a shared number from lifting the former account's STOP", () => inRolledBackTx(async (q) => {
    const from = phone();
    const id = await client(q, from);
    const former = await assigned(q, first);
    expect((await signed(q, former, from, "stop")).result).toBe("recorded");
    await q("update public.studio_sms_senders set status='releasing' where studio_id=$1", [first.studioId]);
    await q("update public.studio_sms_senders set status='released', released_at=now() where studio_id=$1", [first.studioId]);
    const sharedAgain = { sender: former.sender, shared: true };
    const registration = await q("select public.register_sms_platform_number($1,null,'synthetic-0738')->>'result' as r", [former.sender]);
    expect(registration.rows[0]!.r).toBe("registered");
    const restart = sid();
    expect((await signed(q, sharedAgain, from, "start", restart)).result).toBe("ignored");
    expect((await signed(q, sharedAgain, from, "start", restart)).result).toBe("duplicate");
    expect(await state(q, restart)).toEqual({ receipts: 1, events: 0, holds: 0, proofs: 0 });
    expect((await facts(q, id, from)).facts.keywords).toEqual([expect.objectContaining({ sender: former.sender, stopStands: true })]);
  }));

  it("W4 consumes unassigned START and UNSTOP equivalents even when the number later becomes assigned", () => inRolledBackTx(async (q) => {
    const from = phone();
    const sender = numberFor(first.studioId, "A");
    const ignored = sid();
    expect((await signed(q, { sender }, from, "start", ignored)).result).toBe("ignored");
    const a = await assigned(q, first);
    expect((await signed(q, a, from, "stop")).result).toBe("recorded");
    expect((await signed(q, a, from, "start", ignored)).result).toBe("duplicate");
    expect((await signed(q, { sender }, from, "start")).result).toBe("ignored");
    expect((await signed(q, a, from, "start")).result).toBe("restored");
  }));

  it("keeps historical terminal opt-outs and missing or incomplete proof independent", () => inRolledBackTx(async (q) => {
    const from = phone();
    const sender = await shared(q);
    const a = await client(q, from);
    const b = await client(q, from, second);
    await q(`update public.clients set sms_opted_out_at='2025-01-01 00:00:00+00'::timestamptz,
      sms_opt_out_source=case when id=$1 then 'twilio_stop' else 'practitioner' end where id in ($1,$2)`, [a,b]);
    const old = sid();
    await q("select public.record_sms_stop_holds($1,clock_timestamp(),$2::uuid[],'{}'::uuid[])", [old, [a]]);
    expect((await signed(q, sender, from, "stop", old)).result).toBe("refused");
    const current = sid();
    expect((await signed(q, sender, from, "hold", current)).held).toBe(2);
    expect((await signed(q, sender, from, "stop", current)).result).toBe("recorded");
    expect((await signed(q, sender, from, "start")).result).toBe("restored");
    for (const id of [a,b]) {
      const read = await facts(q, id, from);
      expect(read.facts.stampExplained).toBe(false);
      expect(read.facts.withdrawn).toBe(true);
      expect(rowStopStands(read.facts.keywords, sender.sender, read.stamp, read.facts.stampExplained)).toBe(true);
    }
    expect(await state(q, old)).toEqual({ receipts: 0, events: 0, holds: 1, proofs: 0 });
    const noKey = sid();
    expect((await signed(q, sender, from, "stop", noKey, { noKeys: true })).result).toBe("held");
    expect((await q(`select count(*)::int as n from public.sms_stop_holds where client_id=any($1::uuid[])
      and message_sid is null and proof_key_id is null and proof_digest is null`, [[a,b]])).rows[0]!.n).toBe(2);
    expect(await state(q, noKey)).toEqual({ receipts: 0, events: 0, holds: 0, proofs: 0 });
    expect((await signed(q, sender, from, "start", null)).result).toBe("refused");
  }));

  it("retains pre-existing consent for an exact retry without creating or changing any agreement", () => inRolledBackTx(async (q) => {
    const from = phone();
    const s = await shared(q);
    const id = await client(q, from);
    const grant = await q(`select public.record_sms_consent($1,$2,$3,
      '{appointment_confirmations,appointment_reminders}'::public.sms_consent_purpose[],
      'Synthetic studio confirms appointment and reminder texts. Reply STOP to opt out.',
      'appointment_sms_consent_v2','public_booking') as n`, [first.studioId,id,from]);
    expect(grant.rows[0]!.n).toBe(2);
    const message = sid();
    expect((await signed(q, s, from, "hold", message)).result).toBe("held");
    expect((await signed(q, s, from, "stop", message)).result).toBe("recorded");
    expect((await signed(q, s, from, "start")).result).toBe("restored");
    const read = await facts(q, id, from);
    expect(smsSendVerdict(read.facts, { purpose: "appointment_reminders", sender: s.sender, rowStopAt: read.stamp })).toEqual({ ok: true });
    expect((await q("select count(*)::int n from public.sms_consent_events where client_id=$1", [id])).rows[0]!.n).toBe(2);
  }));

  async function approveOwnNumber(q: UserQuery, studio: SeededStudio) {
    const sender = phone();
    const hex = randomUUID().replaceAll("-", "");
    const id = (await q(`insert into public.studio_sms_senders
      (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
       provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
      values ($1,'twilio','active','US',$2,$2,$3,$4,$5,now(),$6,1,now(),now()) returning id`,
    [studio.studioId, sender, "PN" + hex, "MG" + hex, "hone-sms-" + hex, studio.practitionerId])).rows[0]!.id;
    await q(`insert into public.studio_sms_sender_campaign_bindings
      (studio_id, sender_id, phone_number, messaging_service_sid, campaign_sid, campaign_status, context, checked_at, verified_at)
      values ($1,$2,$3,$4,$5,'verified','evidence',now(),now())`, [studio.studioId, id, sender, "MG" + hex, "QE" + "9".repeat(32)]);
    expect((await q("select 1 from public.sms_shared_stop_carries where sender_id=$1", [id])).rows).toHaveLength(1);
    return sender;
  }
  const blocks = async (q: UserQuery, id: string, to: string, sender: string) => {
    const read = await facts(q, id, to);
    return smsSendVerdict(read.facts, { purpose: "appointment_reminders", sender, rowStopAt: read.stamp });
  };
  const agree = (q: UserQuery, id: string, to: string) => q(`select public.record_sms_consent($1,$2,$3,
    '{appointment_confirmations,appointment_reminders}'::public.sms_consent_purpose[],
    'Synthetic studio confirms appointment and reminder texts. Reply STOP to opt out.','appointment_sms_consent_v2','public_booking')`,
  [first.studioId, id, to]);

  it.each(["signed", "older"])("a STOP held while the studio moved to its own number still blocks that number once the %s writer records it", writer =>
    inRolledBackTx(async (q) => {
      const from = phone();
      const s = await shared(q);
      const settled = await approveOwnNumber(q, second);
      const id = await client(q, from);
      await agree(q, id, from);
      const message = sid();
      if (writer === "signed") expect((await signed(q, s, from, "hold", message)).held).toBe(1);
      else {
        const at = (await q("update public.clients set sms_opted_out_at=clock_timestamp(), sms_opt_out_source='twilio_stop' where id=$1 returning sms_opted_out_at::text as at", [id])).rows[0]!.at;
        await q("select public.record_sms_stop_holds($1,$2,$3::uuid[],'{}'::uuid[])", [message, at, [id]]);
      }
      // The second studio moved long before this STOP, so the shared number's later STOPs are not its own.
      await q("set local session_replication_role = replica");
      await q("update public.sms_shared_stop_carries set created_at = created_at - interval '1 day' where sender_e164=$1", [settled]);
      await q("set local session_replication_role = origin");
      const own = await approveOwnNumber(q, first);
      expect(await blocks(q, id, from, own)).toMatchObject({ ok: false });
      if (writer === "signed") expect((await signed(q, s, from, "stop", message)).result).toBe("recorded");
      else expect((await q("select public.record_sms_keyword($1,$2,'stop',$3,$4::jsonb,$5,$6::text[]) as r", [s.sender, from, message, ...ring(from)])).rows[0]!.r).toBe("recorded");
      expect(await blocks(q, id, from, own)).toMatchObject({ ok: false, reason: "stopped" });
      expect(await blocks(q, id, from, s.sender!)).toMatchObject({ ok: false, reason: "stopped" });
      const copies = (await q("select sender_e164 from public.sms_keyword_events where source='carried_from_shared' and sender_e164 = any($1::text[])", [[own, settled]])).rows;
      expect(copies).toEqual([{ sender_e164: own }]);
      expect((await signed(q, s, from, "start")).result).toBe("restored");
      expect(await blocks(q, id, from, own)).toMatchObject({ ok: false, reason: "stopped" });
    }));

  // The older application stamps the client and writes no hold. Recovery writes the hold afterwards, with the time of the stamp.
  it.each([
    ["before", "1 hour", true],
    ["long after", "3 hours", false],
  ] as const)("recovers a STOP the older application took %s the studio's own number was approved", (_order, approvedAgo, copied) =>
    inRolledBackTx(async (q) => {
      const from = phone();
      const s = await shared(q);
      const id = await client(q, from);
      await agree(q, id, from);
      const message = sid();
      const at = (await q(`update public.clients set sms_opted_out_at=clock_timestamp() - interval '2 hours', sms_opt_out_source='twilio_stop'
        where id=$1 returning sms_opted_out_at::text as at`, [id])).rows[0]!.at;
      const own = await approveOwnNumber(q, first);
      await q("set local session_replication_role = replica");
      await q("update public.sms_shared_stop_carries set created_at = now() - $2::interval where sender_e164=$1", [own, approvedAgo]);
      await q("set local session_replication_role = origin");
      expect((await q("select public.record_sms_stop_holds($1,$2,$3::uuid[],'{}'::uuid[]) as held", [message, at, [id]])).rows[0]!.held).toBe(1);
      const order = (await q(`select h.held_at < c.created_at as stop_first, c.created_at < h.created_at - interval '5 minutes' as hold_last
        from public.sms_stop_holds h, public.sms_shared_stop_carries c where h.message_sid=$1 and c.sender_e164=$2`, [message, own])).rows[0]!;
      expect(order).toEqual({ stop_first: copied, hold_last: true });
      expect((await q("select public.record_sms_keyword($1,$2,'stop',$3,$4::jsonb,$5,$6::text[]) as r", [s.sender, from, message, ...ring(from)])).rows[0]!.r).toBe("recorded");
      const copies = (await q("select source from public.sms_keyword_events where sender_e164=$1 and kind='stop'", [own])).rows;
      expect(copies).toEqual(copied ? [{ source: "carried_from_shared" }] : []);
      expect((await signed(q, s, from, "start")).result).toBe("restored");
      if (copied) expect(await blocks(q, id, from, own)).toMatchObject({ ok: false, reason: "stopped" });
    }));

  it("a STOP that was never held stays on the shared number it was sent to", () => inRolledBackTx(async (q) => {
    const from = phone();
    const s = await shared(q);
    const id = await client(q, from);
    await agree(q, id, from);
    const own = await approveOwnNumber(q, first);
    expect((await signed(q, s, from, "stop")).result).toBe("recorded");
    expect(await blocks(q, id, from, s.sender!)).toMatchObject({ ok: false, reason: "stopped" });
    expect((await q("select 1 from public.sms_keyword_events where sender_e164=$1", [own])).rows).toHaveLength(0);
  }));

  it("an empty rollback restores the prior service-only writer and drops only the additive evidence", () => inRolledBackTx(async (q) => {
    await q(down);
    const row = (await q(`select md5(prosrc) as body, has_function_privilege('service_role',oid,'execute') ok,
      has_function_privilege('authenticated',oid,'execute') exposed from pg_proc
      where oid='public.record_sms_keyword(text,text,text,text,jsonb,text,text[])'::regprocedure`)).rows[0]!;
    expect(row).toEqual({ body: "d943bacbcc6b230d01fd00b4964b3a27", ok: true, exposed: false });
    const reader = (await q(`select md5(prosrc) as body, has_function_privilege('service_role',oid,'execute') ok,
      has_function_privilege('authenticated',oid,'execute') exposed from pg_proc
      where oid='public.sms_send_permission_facts(uuid,text,timestamptz,jsonb,text[])'::regprocedure`)).rows[0]!;
    expect(reader).toEqual({ body: "13dca735ed786fbdee4931806470f878", ok: true, exposed: false });
    expect((await q(`select count(*)::int as n from information_schema.columns where table_schema='public'
      and table_name='sms_stop_holds' and column_name in ('proof_digest','proof_key_id','proof_phone_digest')`)).rows[0]!.n).toBe(0);
  }));
});

describe("0738 · committed contact edits during suppression", () => {
  it("observes an actual competing phone replacement before stamping, without claiming the replacement", async () => {
    const from = phone();
    const next = phone();
    const replacement = await adminTx((q) => client(q, from));
    const message = sid();
    const s: Sender = { sender: phone(), shared: true };
    let finish: Promise<void> | undefined;
    try {
      await adminTx(async (edit) => {
        await edit("update public.clients set phone=$1 where id=$2", [next,replacement]);
        let identify!: (pid: number) => void;
        const identified = new Promise<number>((resolve) => { identify = resolve; });
        finish = inRolledBackTx(async (q) => {
          await q("set local lock_timeout='8s'");
          identify(Number((await q("select pg_backend_pid() as pid")).rows[0]!.pid));
          expect(await signed(q, s, from, "stop", message)).toMatchObject({ result: "recorded", clients: 0 });
          expect(await state(q, message)).toEqual({ receipts: 1, events: 1, holds: 0, proofs: 0 });
          const fresh = await q("select sms_opted_out_at is null as unchanged, sms_phone=$1 as edited from public.clients where id=$2",
            [next,replacement]);
          expect(fresh.rows[0]).toEqual({ unchanged: true, edited: true });
        });
        const pid = await Promise.race([identified, finish.then(() => { throw new Error("Missing competing transaction"); })]);
        for (let attempt = 0; attempt < 120; attempt++) {
          const waiting = await edit("select pg_backend_pid()=any(pg_blocking_pids($1)) as waiting", [pid]);
          if (waiting.rows[0]!.waiting) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error("STOP did not wait for the real edit");
      });
    } finally {
      await finish;
    }
  });
});
