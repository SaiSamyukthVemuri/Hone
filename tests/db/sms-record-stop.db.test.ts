import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { runRecord } from "../../scripts/sms-record-stop.mjs";
import { adminTx, closePool, type UserQuery } from "./helpers/harness";
import { registerStudioSenderNumbers } from "./helpers/sms-studio-sender-numbers";

const A = "+16045550100";
const B = "+16045550200";
const P = "+16475550341";
const Q = "+16475550342";
const K1 = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1 }), SMS_PHONE_HASH_ACTIVE_KEY: "k1" };
const ROTATED = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }), SMS_PHONE_HASH_ACTIVE_KEY: "k2" };
const K2_ONLY = { SMS_PHONE_HASH_KEYS: JSON.stringify({ k2: SMS_HASH_TEST_KEY_2 }), SMS_PHONE_HASH_ACTIVE_KEY: "k2" };
const sid = () => `SM${randomUUID().replaceAll("-", "")}`;
const args = (phone: string, env: Record<string, string>) => {
  const r = ledgerPhoneArgs(phone, env);
  if (!r.ok) throw new Error(r.reason);
  return r.args;
};

const ROLLBACK = new Error("rollback");
// The ledger is append-only and one unknown key stops every other suite, so the tool's own transaction runs inside one that is undone.
async function undone(fn: (q: UserQuery, run: (req: Record<string, unknown>, env?: Record<string, string>) => Promise<string>) => Promise<void>) {
  await adminTx(async (q) => {
    const client = {
      query: async (sql: string, values?: unknown[]) => {
        if (sql === "begin read only") {
          await q("savepoint tool");
          return q("set transaction read only");
        }
        if (sql.startsWith("begin")) return q("savepoint tool");
        if (sql === "commit") return q("release savepoint tool");
        if (sql === "rollback") return q("rollback to savepoint tool");
        return q(sql, values);
      },
    };
    await fn(q, (req, env = K1) => runRecord(client, { mode: "apply", to: A, ...req }, args(String(req.from), env)));
    throw ROLLBACK;
  }).catch((error) => {
    if (error !== ROLLBACK) throw error;
  });
}
const rows = async (q: UserQuery, id: string) =>
  (await q("select sender_e164, phone_e164, hash_key_id, encode(phone_hash, 'hex') as hash, kind, source from public.sms_keyword_events where message_sid = $1", [id])).rows;
const consents = async (q: UserQuery) => (await q("select count(*)::int as n from public.sms_consent_events")).rows[0]!.n;

beforeAll(async () => {
  await registerStudioSenderNumbers("sms-record-stop", [A, B]);
});
afterAll(async () => {
  await closePool();
});

describe("scripts/sms-record-stop.mjs against the real ledger", () => {
  it("a dry run writes nothing; --apply records one hashed STOP with no plain number; a repeat is a duplicate", async () => {
    await undone(async (q, run) => {
      const id = sid();
      const before = await consents(q);
      expect(await run({ mode: "dry-run", sid: id, from: P })).toBe("would_record");
      expect(await rows(q, id)).toEqual([]);
      expect(await run({ sid: id, from: P })).toBe("recorded");
      const stop = { sender_e164: A, phone_e164: null, hash_key_id: "k1", hash: args(P, K1).p_phone_hashes[0]!.hash, kind: "stop", source: "twilio_inbound" };
      expect(await rows(q, id)).toEqual([stop]);
      expect(await run({ sid: id, from: P })).toBe("duplicate");
      expect(await run({ mode: "dry-run", sid: id, from: P })).toBe("duplicate");
      expect(await rows(q, id)).toEqual([stop]);
      expect(await consents(q)).toBe(before);
    });
  });
  it("the send check reads it: that number only when the To is known, every number when it is not", async () => {
    await undone(async (q, run) => {
      const standing = async (phone: string) => {
        const a = args(phone, K1);
        const r = await q("select public.sms_send_permission_facts(null, $1, null, $2::jsonb, $3::text[]) as f", [phone, JSON.stringify(a.p_phone_hashes), a.p_key_ids]);
        return (r.rows[0]!.f as { keywords: Array<{ sender: string | null; stop_stands: boolean }> }).keywords.filter((k) => k.stop_stands).map((k) => k.sender);
      };
      expect(await run({ sid: sid(), from: P })).toBe("recorded");
      expect(await run({ sid: sid(), from: Q, to: null })).toBe("recorded");
      expect(await standing(P)).toEqual([A]);
      expect(await standing(Q)).toEqual([null]);
    });
  });
  it("refuses an id that belongs to another phone or to a START, swapped numbers, and a missing key", async () => {
    await undone(async (q, run) => {
      const [used, started, free] = [sid(), sid(), sid()];
      expect(await run({ sid: used, from: P })).toBe("recorded");
      expect(await run({ sid: used, from: Q })).toBe("refused_id_used_for_something_else");
      const a = args(P, K1);
      await q("select public.record_sms_keyword($1, $2, 'start', $3, $4::jsonb, $5, $6::text[])", [A, P, started, JSON.stringify(a.p_phone_hashes), a.p_active_key_id, a.p_key_ids]);
      expect(await run({ sid: started, from: P })).toBe("refused_id_used_for_something_else");
      expect(await run({ sid: free, from: A, to: P })).toBe("refused_from_is_a_hone_number");
      expect(await run({ sid: free, from: P, to: Q })).toBe("refused_to_is_not_a_hone_number");
      expect(await run({ sid: free, from: Q }, K2_ONLY)).toBe("refused_a_key_is_missing");
      expect(await rows(q, free)).toEqual([]);
    });
  });
  it("after a key change it still knows a STOP recorded under the old key, and writes new ones under the new key", async () => {
    await undone(async (q, run) => {
      const [old, next] = [sid(), sid()];
      expect(await run({ sid: old, from: P })).toBe("recorded");
      expect(await run({ sid: old, from: P }, ROTATED)).toBe("duplicate");
      expect(await run({ sid: next, from: P }, ROTATED)).toBe("recorded");
      expect(await rows(q, next)).toMatchObject([{ hash_key_id: "k2", phone_e164: null }]);
    });
  });
  it("leaves a STOP that waits for its signed retry to that retry", async () => {
    await undone(async (q, run) => {
      const id = sid();
      const studio = (await q("select studio_id from public.studio_sms_senders where phone_number = $1", [A])).rows[0]!.studio_id;
      const client = (await q("insert into public.clients (studio_id, name, email, phone) values ($1, 'Held', $2, $3) returning id", [studio, `${randomUUID()}@harness.local`, P])).rows[0]!.id;
      await q(
        `insert into public.sms_stop_holds (message_sid, held_at, client_id, proof_key_id, proof_digest, proof_phone_digest)
         values ($1, now(), $2, 'k1', sha256('a'), sha256('b'))`,
        [id, client],
      );
      expect(await run({ sid: id, from: P })).toBe("refused_waits_for_a_signed_retry");
      expect(await rows(q, id)).toEqual([]);
    });
  });
});
