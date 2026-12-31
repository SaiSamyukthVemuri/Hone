import { randomBytes, randomUUID } from "node:crypto";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { prepareHashedSnapshot, continuitySql } from "../../scripts/sms-continuity-check.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminTx, asRole, closePool, type UserQuery } from "./helpers/harness";
import { registerStudioSenderNumbers } from "./helpers/sms-studio-sender-numbers";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { contractGate, planBackfill, verifyBackfill } from "@/lib/sms/phone-hash-backfill";
import { parseSmsPermissionFacts } from "@/lib/sms/consent-ledger";
import { SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";
const A = "+16045550100";
const B = "+16045550200";
const P = "+16475550301";
const Q = "+16475550302";
const K1 = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1 }), SMS_PHONE_HASH_ACTIVE_KEY: "k1" };
const ROTATED = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }), SMS_PHONE_HASH_ACTIVE_KEY: "k2" };
const K2_ONLY = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k2: SMS_HASH_TEST_KEY_2 }), SMS_PHONE_HASH_ACTIVE_KEY: "k2" };
const ROLLBACK = new Error("rollback");
async function rolledBack(fn: (q: UserQuery) => Promise<void>) {
  try {
    await adminTx(async (q) => {
      await fn(q);
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
}
const hashArgs = (env: Record<string, string>, phone: string) => {
  const r = ledgerPhoneArgs(phone, env);
  if (!r.ok) throw new Error("keyring");
  return r.args;
};
const rec = async (q: UserQuery, env: Record<string, string>, sender: string, phone: string, kind: "stop" | "start", sid: string | null) => {
  const a = hashArgs(env, phone);
  return String(
    (
      await q(`select public.record_sms_keyword($1, $2, $3, $4, $5::jsonb, $6, $7::text[]) as r`, [
        sender,
        phone,
        kind,
        sid,
        JSON.stringify(a.p_phone_hashes),
        a.p_active_key_id,
        a.p_key_ids,
      ])
    ).rows[0].r,
  );
};
const facts = async (q: UserQuery, env: Record<string, string>, phone: string, rowStopAt: string | null = null) => {
  const a = hashArgs(env, phone);
  const r = await q(`select public.sms_send_permission_facts(null, $1, $2::timestamptz, $3::jsonb, $4::text[]) as f`, [
    phone,
    rowStopAt,
    JSON.stringify(a.p_phone_hashes),
    a.p_key_ids,
  ]);
  return r.rows[0].f as { keyring_gap: boolean; stamp_explained: boolean; keywords: Array<{ sender: string | null; last_stop_at: string | null; last_start_at: string | null; stop_stands: boolean }> };
};
const stands = (f: Awaited<ReturnType<typeof facts>>, sender: string) => f.keywords.find((k) => k.sender === sender)?.stop_stands;
beforeAll(async () => {
  await registerStudioSenderNumbers("sms-hash-num", [A, B]);
});
afterAll(async () => {
  await closePool();
});
describe("operator continuity checks against a protected ledger", () => {
  it("counts independent choices through rotation without exporting contact details, and refuses a missing old key", async () => {
    const first = randomBytes(32).toString("base64");
    const next = randomBytes(32).toString("base64");
    const old = { SMS_PHONE_HASH_ACTIVE_KEY: "k1", SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: first }) };
    const both = { SMS_PHONE_HASH_ACTIVE_KEY: "k2", SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: first, k2: next }) };
    const partial = { SMS_PHONE_HASH_ACTIVE_KEY: "k2", SMS_PHONE_HASH_KEYS: JSON.stringify({ k2: next }) };
    // Constraint: a production inbound writer needs a current snapshot after acquiring
    // the receipt lock. The continuity reader must keep the same snapshot throughout.
    // Use real writes, then replay only their synthetic, hash-only rows as reader fixtures.
    const history: Array<{ sender_e164: string; kind: string; hash_key_id: string;
      phone_hash: Buffer; source: string; message_sid: string; occurred_at: string }> = [];
    await rolledBack(async (q) => {
      expect((await q("show transaction_isolation")).rows[0].transaction_isolation).toBe("read committed");
      expect(await rec(q, old, A, P, "stop", "SMprotect0001")).toBe("recorded");
      expect(await rec(q, both, B, P, "stop", "SMprotect0002")).toBe("recorded");
      expect(await rec(q, both, A, P, "start", "SMprotect0003")).toBe("restored");
      expect(await rec(q, both, B, P, "start", "SMprotect0004")).toBe("restored");
      const rows = await q(`select sender_e164,kind,hash_key_id,phone_hash,source,message_sid,occurred_at::text
        from public.sms_keyword_events where message_sid = any($1::text[]) and phone_e164 is null order by seq`,
      [["SMprotect0001","SMprotect0002","SMprotect0003","SMprotect0004"]]);
      expect(rows.rows.map((r) => [r.sender_e164, r.kind, r.hash_key_id])).toEqual([
        [A, "stop", "k1"], [B, "stop", "k2"], [A, "start", "k2"], [B, "start", "k2"],
      ]);
      history.push(...rows.rows);
    });
    await rolledBack(async (q) => {
      await q("set transaction isolation level repeatable read");
      // A receipt-bearing writer must never run inside the continuity read.
      await q("savepoint deny_stale");
      await expect(rec(q, old, A, P, "stop", "SMprotect0001")).rejects.toMatchObject({ code: "55000" });
      await q("rollback to savepoint deny_stale");
      const includeEvent = async (position: number) => {
        const h = history[position]!;
        await q(`insert into public.sms_keyword_events
          (sender_e164, kind, hash_key_id, phone_hash, source, message_sid, occurred_at)
          values ($1,$2,$3,$4,$5,$6,$7::timestamptz)`,
        [h.sender_e164, h.kind, h.hash_key_id, h.phone_hash, h.source, h.message_sid, h.occurred_at]);
      };
      const id = randomUUID();
      const neighbor = randomUUID();
      for (const studio of [id, neighbor]) {
        await q("insert into public.studios(id,name,owner_email) values($1,'Continuity test',$2)", [studio, studio + "@harness.local"]);
      }
      const request = { studio:id, phase:"after", at:"2099-12-30T12:55:00Z" };
      const read = await prepareHashedSnapshot(request, both);
      const lost = await prepareHashedSnapshot(request, partial);
      const neighborRead = await prepareHashedSnapshot({...request,studio:neighbor},both);
      // Only a waitlist choice depends on k1. A phone-wide send with k2 alone must hold,
      // including when the studio being compared has no clients and no keyword history.
      const entry = randomUUID();
      await q(`insert into public.new_client_waitlist_entries
        (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance)
        values ($1,$2,'Waiting',$3,$4,'waiting','public_booking',now(),'form')`, [entry,neighbor,entry+"@harness.local",Q]);
      await q(`insert into public.waitlist_sms_reconsent_events
        (studio_id,entry_id,nonce_hash,phone_hash,hash_key_id,sender_e164,wording_text,wording_version,choice,verification_method,ledger_watermark)
        values ($1,$2,$3,decode($4,'hex'),'k1',$5,'Test','v1','texts','sms_otp',0)`,
        [neighbor, entry, randomBytes(32), hashArgs(old,Q).p_phone_hashes[0].hash, A]);
      expect((await q(continuitySql(request,{}))).rows[0].result).toBeNull();
      expect(await lost(q)).toBeNull();
      expect(await read(q)).toMatchObject({textable:{reminders:0}});
      await includeEvent(0);
      expect(await read(q)).toMatchObject({ textable:{reminders:0},not_textable:{stopped:0} });
      expect(await lost(q)).toBeNull();
      for (const number of [P,Q,null]) {
        const client = randomUUID();
        await q("insert into public.clients(id,studio_id,name,email,phone,sms_consent_at,sms_consent_source) values ($1,$2,'Fixture',$4,$3,case when $3::text is null then null else now() end,case when $3::text is null then null else 'public_booking' end)", [client,id,number,`${client}@harness.invalid`]);
        if (number) {
          const {rows} = await q("select public.record_sms_consent($1,$2,$3,'{appointment_confirmations,appointment_reminders}','Test reminder agreement','appointment_sms_consent_v3','public_booking') as n", [id,client,number]);
          expect(rows[0].n).toBe(2);
        }
      }
      const check = async (count:number) => {
        const result = await read(q);
        expect(result).toMatchObject({textable:{confirmations:count,reminders:count},not_textable:{stopped:2-count,no_consent:1}});
        for (const value of [P,Q,first,next,...hashArgs(both,P).p_phone_hashes.map((item) => item.hash)]) expect(JSON.stringify(result)).not.toContain(value);
      };
      await check(1);
      expect(await neighborRead(q)).toMatchObject({textable:{reminders:0},not_textable:{stopped:0}});
      expect(await lost(q)).toBeNull();
      await includeEvent(1);
      await includeEvent(2);
      await check(1);
      await includeEvent(3);
      await check(2);
    });
  });
});

describe("new rows are written hash-only", () => {
  it("a STOP stores the keyed hash and key id and NO plaintext number", async () => {
    await rolledBack(async (q) => {
      expect(await rec(q, K1, A, P, "stop", "SMhash0001")).toBe("recorded");
      const row = (await q(`select phone_e164, hash_key_id, octet_length(phone_hash) as n from public.sms_keyword_events where message_sid = 'SMhash0001'`)).rows[0];
      expect(row).toEqual({ phone_e164: null, hash_key_id: "k1", n: 32 });
    });
  });
  it("the 21610 recorder is hash-only too, and idempotent while the STOP stands", async () => {
    await rolledBack(async (q) => {
      const a = hashArgs(K1, P);
      const call = () => q(`select public.record_sms_provider_stop($1, $2, $3::jsonb, $4, $5::text[]) as r`, [A, P, JSON.stringify(a.p_phone_hashes), a.p_active_key_id, a.p_key_ids]);
      expect((await call()).rows[0].r).toBe("recorded");
      expect((await call()).rows[0].r).toBe("already_stopped");
      const rows = (await q(
        `select phone_e164 from public.sms_keyword_events
          where source = 'provider_21610' and sender_e164 = $1 and (phone_e164 = $2 or (hash_key_id = $3 and phone_hash = decode($4, 'hex')))`,
        [A, P, a.p_active_key_id, a.p_phone_hashes.find((h) => h.key_id === a.p_active_key_id)!.hash],
      )).rows;
      expect(rows).toEqual([{ phone_e164: null }]);
    });
  });
  it("the table cannot hold a row that names its number neither way, or half a hash", async () => {
    await rolledBack(async (q) => {
      await expect(q(`insert into public.sms_keyword_events (sender_e164, kind, source) values ($1, 'stop', 'twilio_inbound')`, [A])).rejects.toMatchObject({ code: "23514" });
    });
    await rolledBack(async (q) => {
      await expect(
        q(`insert into public.sms_keyword_events (sender_e164, phone_e164, hash_key_id, kind, source) values ($1, $2, 'k1', 'stop', 'twilio_inbound')`, [A, P]),
      ).rejects.toMatchObject({ code: "23514" });
    });
  });
});
describe("PROOF 1: key rotation preserves existing opt-outs", () => {
  it("a STOP under k1 still blocks after the active key moves to k2", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMrot00001");
      const f = await facts(q, ROTATED, P);
      expect(f.keyring_gap).toBe(false);
      expect(stands(f, A)).toBe(true);
    });
  });
  it("a START under k2 lifts the k1 STOP, and the other number's STOP is untouched", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMrot00002");
      await rec(q, K1, B, P, "stop", "SMrot00003");
      expect(await rec(q, ROTATED, A, P, "start", "SMrot00004")).toBe("restored");
      const f = await facts(q, ROTATED, P);
      expect(stands(f, A)).toBe(false);
      expect(stands(f, B)).toBe(true);
    });
  });
  it("nothing is copied under the new key: one row per keyword, each under the key it was written with", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMrot00005");
      await rec(q, ROTATED, A, P, "start", "SMrot00006");
      await facts(q, ROTATED, P);
      const rows = (await q(`select hash_key_id, kind from public.sms_keyword_events where message_sid in ('SMrot00005','SMrot00006') order by seq`)).rows;
      expect(rows).toEqual([{ hash_key_id: "k1", kind: "stop" }, { hash_key_id: "k2", kind: "start" }]);
      expect(Number((await q(`select count(*) as n from public.sms_keyword_events where hash_key_id = 'k2'`)).rows[0].n)).toBe(1);
    });
  });
  it("a START lifts only on a STOP that stands: a STOP written AFTER the START (under k2) blocks again", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMrot00007");
      await rec(q, ROTATED, A, P, "start", "SMrot00008");
      await rec(q, ROTATED, A, P, "stop", "SMrot00009");
      expect(stands(await facts(q, ROTATED, P), A)).toBe(true);
    });
  });
  it("the STOP state sees a START written under another key (the inbound route's row-stamp decision)", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMrot00010");
      await rec(q, ROTATED, A, P, "start", "SMrot00011");
      const a = hashArgs(ROTATED, P);
      const r = (await q(`select public.sms_stop_event_state('SMrot00010', $1::jsonb) as s`, [JSON.stringify(a.p_phone_hashes)])).rows[0].s;
      expect(r.lifted).toBe(true);
      const blind = (await q(`select public.sms_stop_event_state('SMrot00010') as s`)).rows[0].s;
      expect(blind.lifted).toBe(false);
    });
  });
});
describe("transition window: a plaintext STOP and a hashed START read as lifted exactly", () => {
  it("the route passes the phone too, so a legacy plaintext STOP lifted by a hashed START is lifted=true", async () => {
    await rolledBack(async (q) => {
      await q(`insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, message_sid) values ($1, $2, 'stop', 'twilio_inbound', 'SMtr000001')`, [A, P]);
      await rec(q, K1, A, P, "start", "SMtr000002");
      const h = JSON.stringify(hashArgs(K1, P).p_phone_hashes);
      expect((await q(`select public.sms_stop_event_state('SMtr000001', $1::jsonb, $2) as s`, [h, P])).rows[0].s.lifted).toBe(true);
      expect((await q(`select public.sms_stop_event_state('SMtr000001', $1::jsonb, $2) as s`, [h, Q])).rows[0].s.lifted).toBe(false);
    });
  });
});
describe("PROOF 2: a missing or unlisted key stops sending and loses nothing", () => {
  it("a ledger row hashed under k1 and a keyring without k1 reads keyring_gap (the app then fails closed, however sendable the rest looks)", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMgap00001");
      expect((await facts(q, K2_ONLY, P)).keyring_gap).toBe(true);
    });
  });
  it("a replacement key does not re-enable sending: the gap holds for a number never seen under the lost key", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMgap00002");
      expect((await facts(q, K2_ONLY, Q)).keyring_gap).toBe(true);
    });
  });
  it("hashes without a key list is a gap too", async () => {
    await rolledBack(async (q) => {
      const a = hashArgs(K1, P);
      const f = (await q(`select public.sms_send_permission_facts(null, $1, null, $2::jsonb, null) as f`, [P, JSON.stringify(a.p_phone_hashes)])).rows[0].f;
      expect(f.keyring_gap).toBe(true);
    });
  });
  it("a keyword write while a key is missing RAISES and leaves no receipt, so the provider's retry is not answered 'duplicate'", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMgap00003");
      const a = hashArgs(K2_ONLY, Q);
      await q(`savepoint s`);
      await expect(
        q(`select public.record_sms_keyword($1, $2, 'stop', 'SMgap00004', $3::jsonb, $4, $5::text[])`, [A, Q, JSON.stringify(a.p_phone_hashes), a.p_active_key_id, a.p_key_ids]),
      ).rejects.toMatchObject({ code: "55000" });
      await q(`rollback to savepoint s`);
      expect(Number((await q(`select count(*) as n from public.sms_inbound_receipts where message_sid = 'SMgap00004'`)).rows[0].n)).toBe(0);
    });
  });
  it("an active key that is not in the key list, and hashes with no hash under the active key, are refused", async () => {
    await rolledBack(async (q) => {
      await q(`savepoint s1`);
      await expect(
        q(`select public.record_sms_keyword($1, $2, 'stop', 'SMgap00005', $3::jsonb, 'k9', $4::text[])`, [A, P, JSON.stringify(hashArgs(K1, P).p_phone_hashes), ["k1"]]),
      ).rejects.toMatchObject({ code: "22023" });
      await q(`rollback to savepoint s1`);
      await q(`savepoint s2`);
      await expect(
        q(`select public.record_sms_keyword($1, $2, 'stop', 'SMgap00006', '[]'::jsonb, 'k1', $3::text[])`, [A, P, ["k1"]]),
      ).rejects.toMatchObject({ code: "22023" });
      await q(`rollback to savepoint s2`);
    });
  });
  it("malformed hashes are refused", async () => {
    await rolledBack(async (q) => {
      await expect(q(`select public.sms_send_permission_facts(null, $1, null, '[{"key_id":"k1","hash":"zz"}]'::jsonb, array['k1'])`, [P])).rejects.toMatchObject({ code: "22023" });
    });
  });
});
describe("deploy skew: a roll-back to the pre-hash application cannot read a hash-only STOP as 'no STOP'", () => {
  it("once the ledger holds a hashed row, a read WITHOUT hashes RAISES (the old application turns that into 'do not send')", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMskew00001");
      await q(`savepoint s`);
      await expect(q(`select public.sms_send_permission_facts(null, $1)`, [P])).rejects.toMatchObject({ code: "55000" });
      await q(`rollback to savepoint s`);
    });
  });
  it("a keyword or 21610 write WITHOUT hashes raises too, leaves no receipt and writes no plaintext row", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMskew00002");
      await q(`savepoint s1`);
      await expect(q(`select public.record_sms_keyword($1, $2, 'stop', 'SMskew00003')`, [A, Q])).rejects.toMatchObject({ code: "55000" });
      await q(`rollback to savepoint s1`);
      await q(`savepoint s2`);
      await expect(q(`select public.record_sms_provider_stop($1, $2)`, [A, Q])).rejects.toMatchObject({ code: "55000" });
      await q(`rollback to savepoint s2`);
      expect(Number((await q(`select count(*) as n from public.sms_inbound_receipts where message_sid = 'SMskew00003'`)).rows[0].n)).toBe(0);
      expect(Number((await q(`select count(*) as n from public.sms_keyword_events where phone_e164 = $1`, [Q])).rows[0].n)).toBe(0);
    });
  });
  it("before any hashed row exists, the hash-less path still behaves exactly as 0410 (the roll-forward window)", async () => {
    await rolledBack(async (q) => {
      expect((await q(`select public.record_sms_keyword($1, $2, 'stop', 'SMskew00004') as r`, [A, P])).rows[0].r).toBe("recorded");
      const f = (await q(`select public.sms_send_permission_facts(null, $1) as f`, [P])).rows[0].f;
      expect(f.keywords).toEqual([expect.objectContaining({ sender: A, stop_stands: true })]);
    });
  });
});
describe("PROOF 3: a later START still leaves waitlist texts blocked, under hashing too", () => {
  it("STOP then START on the same number: the standing STOP is lifted, but the ledger still holds a STOP for the phone, and the waitlist reads that", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMwl000001");
      await rec(q, K1, A, P, "start", "SMwl000002");
      const raw = await facts(q, K1, P);
      expect(stands(raw, A)).toBe(false);
      const parsed = parseSmsPermissionFacts({ phone: P, purposes: [], unworded_consent: false, keywords: raw.keywords });
      expect(parsed?.keywords.some((k) => k.lastStopAt !== null)).toBe(true);
    });
  });
  it("a STOP to A (hashed) is visible to a read for any other number's text, and a never-stopped phone is not", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMwl000003");
      expect((await facts(q, K1, P)).keywords.some((k) => k.last_stop_at !== null)).toBe(true);
      expect((await facts(q, K1, Q)).keywords).toEqual([]);
    });
  });
});
describe("a stamp is explained by a hashed ledger STOP, across keys", () => {
  it("stamp_explained is true for the STOP's own time whichever key the read holds, false 5 ms later", async () => {
    await rolledBack(async (q) => {
      await rec(q, K1, A, P, "stop", "SMstamp001");
      const t = String((await q(`select date_trunc('milliseconds', occurred_at)::text as t from public.sms_keyword_events where message_sid = 'SMstamp001'`)).rows[0].t);
      expect((await facts(q, ROTATED, P, t)).stamp_explained).toBe(true);
      const later = String((await q(`select ($1::timestamptz + interval '5 milliseconds')::text as t`, [t])).rows[0].t);
      expect((await facts(q, ROTATED, P, later)).stamp_explained).toBe(false);
    });
  });
});
describe("PROOF 4: the backfill is verified before plaintext removal is proposed", () => {
  const insertLegacy = async (q: UserQuery, phone: string, sender: string | null, kind: "stop" | "start" = "stop") =>
    (
      await q(
        `insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source) values ($1, $2, $3, $4) returning id::text as id`,
        [sender, phone, kind, kind === "stop" ? "legacy_row_opt_out" : "twilio_inbound"],
      )
    ).rows[0].id as string;
  const counts = async (q: UserQuery) => (await q(`select public.sms_keyword_backfill_counts() as c`)).rows[0].c;
  const fetchRows = async (q: UserQuery) =>
    (await q(`select id::text as id, phone_e164, hash_key_id, encode(phone_hash, 'hex') as phone_hash_hex from public.sms_keyword_events order by id`)).rows;
  it("a plaintext STOP is still found before it is backfilled, and exactly once after it", async () => {
    await rolledBack(async (q) => {
      await insertLegacy(q, P, null);
      const before = await facts(q, K1, P);
      expect(before.keywords).toEqual([expect.objectContaining({ sender: null, stop_stands: true })]);
      const rows = (await q(`select id::text as id, phone_e164 from public.sms_keyword_events where phone_e164 = $1`, [P])).rows;
      const plan = planBackfill(rows, K1);
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      await q(`select public.sms_keyword_backfill_hashes($1::jsonb, $2, 'maple-test')`, [JSON.stringify(plan.fills), plan.keyId]);
      expect((await facts(q, K1, P)).keywords).toEqual([expect.objectContaining({ sender: null, stop_stands: true })]);
    });
  });
  it("fills the hash and key id, KEEPS the plaintext, records who ran it, and then verification passes and the contract gate opens", async () => {
    await rolledBack(async (q) => {
      await insertLegacy(q, P, null);
      await insertLegacy(q, Q, A);
      const before = await counts(q);
      expect(before.plaintext_only).toBeGreaterThanOrEqual(2);
      const rows = (await q(`select id::text as id, phone_e164 from public.sms_keyword_events where phone_hash is null and phone_e164 is not null`)).rows;
      const plan = planBackfill(rows, K1);
      if (!plan.ok) throw new Error("plan");
      const filled = (await q(`select public.sms_keyword_backfill_hashes($1::jsonb, $2, 'maple-test') as n`, [JSON.stringify(plan.fills), plan.keyId])).rows[0].n;
      expect(filled).toBe(rows.length);
      const after = await counts(q);
      expect(after.plaintext_only).toBe(0);
      expect(after.both).toBe(before.both + rows.length);
      expect(Number((await q(`select count(*) as n from public.sms_keyword_events where phone_e164 is not null and phone_hash is not null`)).rows[0].n)).toBeGreaterThanOrEqual(rows.length);
      const run = (await q(`select ran_by, db_user, key_id, rows_filled from public.sms_keyword_backfill_runs order by ran_at desc limit 1`)).rows[0];
      expect(run).toMatchObject({ ran_by: "maple-test", key_id: "k1", rows_filled: rows.length });
      const v = verifyBackfill(await fetchRows(q), K1);
      expect(v.ok && v.counts.differing).toBe(0);
      expect(v.ok && v.counts.null_hash).toBe(0);
      if (v.ok) expect(contractGate(after, v.counts).allowed).toBe(true);
    });
  });
  it("a hash-only row under a key not in the operator's keyring is unknown_key, and the contract gate stays shut", async () => {
    await rolledBack(async (q) => {
      const k2Hash = hashArgs(K2_ONLY, Q).p_phone_hashes[0].hash;
      await q(
        `insert into public.sms_keyword_events (sender_e164, phone_e164, phone_hash, hash_key_id, kind, source)
         values ($1, null, decode($2, 'hex'), 'k2', 'stop', 'twilio_inbound')`,
        [A, k2Hash],
      );
      const db = await counts(q);
      expect(db.hash_only).toBeGreaterThanOrEqual(1);
      const v = verifyBackfill(await fetchRows(q), K1);
      expect(v.ok && v.counts.unknown_key).toBeGreaterThanOrEqual(1);
      expect(v.ok && v.counts.hash_only).toBe(db.hash_only);
      if (v.ok) expect(contractGate(db, v.counts).allowed).toBe(false);
    });
  });
  it("a WRONG stored hash makes verification fail and the contract gate stay shut", async () => {
    await rolledBack(async (q) => {
      const id = await insertLegacy(q, P, null);
      const wrong = hashArgs(K2_ONLY, Q).p_phone_hashes[0].hash;
      await q(`select public.sms_keyword_backfill_hashes($1::jsonb, 'k1', 'maple-test')`, [JSON.stringify([{ id, hash: wrong }])]);
      const v = verifyBackfill(await fetchRows(q), K1);
      expect(v.ok && v.counts.differing).toBeGreaterThanOrEqual(1);
      if (v.ok) expect(contractGate(await counts(q), v.counts).allowed).toBe(false);
    });
  });
  it("never overwrites an existing hash, and skips hash-only rows", async () => {
    await rolledBack(async (q) => {
      const id = await insertLegacy(q, P, null);
      const good = hashArgs(K1, P).p_phone_hashes[0].hash;
      expect((await q(`select public.sms_keyword_backfill_hashes($1::jsonb, 'k1', 'maple-test') as n`, [JSON.stringify([{ id, hash: good }])])).rows[0].n).toBe(1);
      const other = hashArgs(K1, Q).p_phone_hashes[0].hash;
      expect((await q(`select public.sms_keyword_backfill_hashes($1::jsonb, 'k1', 'maple-test') as n`, [JSON.stringify([{ id, hash: other }])])).rows[0].n).toBe(0);
      expect((await q(`select encode(phone_hash, 'hex') as h from public.sms_keyword_events where id = $1::uuid`, [id])).rows[0].h).toBe(good);
      await rec(q, K1, A, Q, "stop", "SMbf000001");
      const hashOnly = (await q(`select id::text as id from public.sms_keyword_events where message_sid = 'SMbf000001'`)).rows[0].id;
      expect((await q(`select public.sms_keyword_backfill_hashes($1::jsonb, 'k1', 'maple-test') as n`, [JSON.stringify([{ id: hashOnly, hash: other }])])).rows[0].n).toBe(0);
    });
  });
  it("the append-only guard still refuses every other change, with or without the backfill flag", async () => {
    await rolledBack(async (q) => {
      const id = await insertLegacy(q, P, null);
      await q(`savepoint a`);
      await expect(q(`update public.sms_keyword_events set sender_e164 = $2 where id = $1::uuid`, [id, B])).rejects.toMatchObject({ code: "23514" });
      await q(`rollback to savepoint a`);
      await q(`savepoint b`);
      await expect(q(`delete from public.sms_keyword_events where id = $1::uuid`, [id])).rejects.toMatchObject({ code: "23514" });
      await q(`rollback to savepoint b`);
      await q(`select set_config('hone.sms_keyword_backfill', 'on', true)`);
      await q(`savepoint c`);
      await expect(q(`update public.sms_keyword_events set sender_e164 = $2, phone_hash = decode(repeat('ab', 32), 'hex'), hash_key_id = 'k1' where id = $1::uuid`, [id, B])).rejects.toMatchObject({ code: "23514" });
      await q(`rollback to savepoint c`);
      await q(`savepoint d`);
      await expect(q(`update public.sms_keyword_events set phone_e164 = null where id = $1::uuid`, [id])).rejects.toMatchObject({ code: "23514" });
      await q(`rollback to savepoint d`);
    });
  });
  it("refuses a malformed row, a missing operator name, and a bad key id", async () => {
    await rolledBack(async (q) => {
      for (const [rows, key, who] of [
        ['[{"id":"nope","hash":"' + "ab".repeat(32) + '"}]', "k1", "x"],
        ['[{"id":"00000000-0000-0000-0000-000000000000","hash":"zz"}]', "k1", "x"],
        ["[]", "K 1", "x"],
        ["[]", "k1", ""],
      ] as const) {
        await q(`savepoint s`);
        await expect(q(`select public.sms_keyword_backfill_hashes($1::jsonb, $2, $3)`, [rows, key, who])).rejects.toMatchObject({ code: "22023" });
        await q(`rollback to savepoint s`);
      }
    });
  });
});
describe("grants: service_role only, by name", () => {
  const CALLS: Array<[string, string]> = [
    ["sms_send_permission_facts", `select public.sms_send_permission_facts(null, '+16475550301', null, '[]'::jsonb, array['k1'])`],
    ["record_sms_keyword", `select public.record_sms_keyword('+16045550100', 'not a number', 'stop', null, '[]'::jsonb, 'k1', array['k1'])`],
    ["record_sms_provider_stop", `select public.record_sms_provider_stop('+16045550100', 'not a number', '[]'::jsonb, 'k1', array['k1'])`],
    ["sms_stop_event_state", `select public.sms_stop_event_state('SMnone00001', '[]'::jsonb)`],
    ["sms_keyword_backfill_hashes", `select public.sms_keyword_backfill_hashes('[]'::jsonb, 'k1', 'x')`],
    ["sms_keyword_backfill_counts", `select public.sms_keyword_backfill_counts()`],
  ];
  for (const [name, sql] of CALLS) {
    it(`${name}: anon and authenticated are refused (42501), service_role may call it`, async () => {
      for (const role of ["anon", "authenticated"] as const) {
        await expect(asRole(role, (q) => q(sql))).rejects.toMatchObject({ code: "42501" });
      }
      await expect(asRole("service_role", (q) => q(sql))).resolves.toBeDefined();
    });
  }
  it("the internal hash-set helper is callable by no API role, service_role included", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await expect(asRole(role, (q) => q(`select * from public.sms_phone_hash_set('[]'::jsonb)`))).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("the audit table and the ledger itself are reachable by no API role", async () => {
    for (const table of ["sms_keyword_backfill_runs", "sms_keyword_events"]) {
      for (const role of ["anon", "authenticated", "service_role"] as const) {
        await expect(asRole(role, (q) => q(`select count(*) from public.${table}`))).rejects.toMatchObject({ code: "42501" });
      }
    }
  });
});
