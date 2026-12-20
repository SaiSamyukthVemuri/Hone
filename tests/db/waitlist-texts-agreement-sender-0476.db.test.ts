import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { adminQuery, adminTx, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";

const NUMBER_A = "+15555550702";
const NUMBER_B = "+15555550703";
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
async function entry(q: UserQuery, studio: SeededStudio): Promise<string> {
  const id = randomUUID();
  await q(`set local session_replication_role = replica`);
  await q(
    `insert into public.new_client_waitlist_entries
       (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance)
     values ($1, $2, 'Agreement Row', $3, '+16045550711', 'waiting', 'public_booking', now() - interval '1 day', 'form')`,
    [id, studio.studioId, `agreement-${id.slice(0, 8)}@harness.local`],
  );
  await q(`set local session_replication_role = origin`);
  return id;
}
async function choose(q: UserQuery, studio: SeededStudio, entryId: string, choice: "texts" | "email_only", sender: string) {
  const hash = `\\x${randomBytes(32).toString("hex")}`;
  await q(
    `insert into public.waitlist_sms_reconsent_events
       (studio_id, entry_id, nonce_hash, phone_hash, hash_key_id, sender_e164, wording_text, wording_version, choice, verification_method, ledger_watermark)
     values ($1, $2, $3::bytea, $3::bytea, 'k1', $4, 'w', 'v', $5, $6, 0)`,
    [studio.studioId, entryId, hash, sender, choice, choice === "texts" ? "sms_otp" : "signed_link"],
  );
}
const read = async (q: UserQuery, studio: SeededStudio, entryId: string) =>
  (await q(`select public.waitlist_sms_texts_agreement_sender($1, $2) as s`, [studio.studioId, entryId])).rows[0].s as string | null;

let A: SeededStudio, B: SeededStudio;
beforeAll(async () => {
  A = await seedStudio("hon93-agreement-sender-a");
  B = await seedStudio("hon93-agreement-sender-b");
});
afterAll(async () => {
  await closePool();
});

describe("0476: the number a waitlist texts agreement named (Codex P2, #2015)", () => {
  it("refuses rollback until every sender-bound studio is paused and retains the agreement", async () => {
    const down = readFileSync("supabase/rollbacks/0476_waitlist_texts_agreement_sender.down.sql", "utf8")
      .replace(/^begin;$/m, "").replace(/^commit;$/m, "");
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await choose(q, A, e, "texts", NUMBER_A);
      await q("savepoint before_down");
      await expect(q(down)).rejects.toMatchObject({ code: "55000", detail: expect.stringContaining(A.studioId) });
      await q("rollback to savepoint before_down");
      expect(await read(q, A, e)).toBe(NUMBER_A);
      // Isolate from other synthetic suites in this rolled-back transaction.
      const studios = await q("select distinct studio_id from public.waitlist_sms_reconsent_events where choice = 'texts' and not public.studio_sms_paused(studio_id)");
      for (const row of studios.rows) {
        await q("select public.set_studio_sms_pause($1, true, 'ops-handle', 'rollback test')", [row.studio_id]);
      }
      await q(down);
      await q(down);
      expect((await q("select to_regprocedure('public.waitlist_sms_texts_agreement_sender(uuid,uuid)') as fn")).rows[0].fn).toBeNull();
      expect((await q("select sender_e164 from public.waitlist_sms_reconsent_events where studio_id=$1 and entry_id=$2", [A.studioId, e])).rows).toEqual([{ sender_e164: NUMBER_A }]);
    });
  });
  it("no choice: null", async () => {
    await rolledBack(async (q) => {
      expect(await read(q, A, await entry(q, A))).toBeNull();
    });
  });
  it("the latest choice is texts: the number it named", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await choose(q, A, e, "texts", NUMBER_A);
      expect(await read(q, A, e)).toBe(NUMBER_A);
      await choose(q, A, e, "texts", NUMBER_B);
      expect(await read(q, A, e)).toBe(NUMBER_B);
    });
  });
  it("the latest choice is email only: explicit suppression, whatever an earlier texts agreement named", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await choose(q, A, e, "texts", NUMBER_A);
      await choose(q, A, e, "email_only", NUMBER_A);
      expect(await read(q, A, e)).toBe("email_only");
    });
  });
  it("another studio's view of the entry: null", async () => {
    await rolledBack(async (q) => {
      const e = await entry(q, A);
      await choose(q, A, e, "texts", NUMBER_A);
      expect(await read(q, B, e)).toBeNull();
    });
  });
  it("service_role only", async () => {
    for (const role of ["anon", "authenticated"]) {
      const r = await adminQuery(`select has_function_privilege($1, 'public.waitlist_sms_texts_agreement_sender(uuid, uuid)', 'execute') as ok`, [role]);
      expect(r.rows[0].ok, role).toBe(false);
    }
    const s = await adminQuery(`select has_function_privilege('service_role', 'public.waitlist_sms_texts_agreement_sender(uuid, uuid)', 'execute') as ok`);
    expect(s.rows[0].ok).toBe(true);
  });
});
