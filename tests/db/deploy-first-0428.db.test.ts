import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readWaitlistStartOutcome } from "@/lib/sms/start-reply-waitlist";
import { waitlistTextChoiceReader } from "@/lib/sms/waitlist-reconsent-store";
import { textChoiceSkip } from "@/lib/waitlist/delivery/text-choice";
import { adminQuery, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { functionSql, inRolledBackTx, rpcOver, sid } from "./helpers/deploy-first";

// #2015 ships 0428 deploy-first-compatible: the application deploys first, then 0428 is applied. Each state is built inside a rolled-back
// transaction from the full chain. "#1997's app" is the stack before #2015: it calls none of 0428's objects.

const SENDER = "+15555550681";
const PHONE = "+16045550681";
const OBJECTS_0428 = [
  "waitlist_sms_reconsent_guard", "waitlist_sms_reconsent_assess", "waitlist_sms_reconsent_entry", "waitlist_sms_reconsent_state",
  "waitlist_start_reply_entries", "begin_waitlist_sms_reconsent", "record_waitlist_sms_reconsent", "record_waitlist_sms_email_only",
];
const chainHas0428 = Boolean((await adminQuery("select to_regproc('public.waitlist_sms_reconsent_state') is not null as a")).rows[0]?.a);

let S: SeededStudio;
beforeAll(async () => {
  S = await seedStudio("deploy-first-0428");
});
afterAll(async () => {
  await closePool();
});

// Reconstruct the historical reader before comparing both sides of 0428. The 0730 reader depends on its table.
const priorReader = functionSql("0426_sms_consent_renewal.sql", "sms_send_permission_facts");
// The chain without 0428: its two tables and every function it adds are gone. 0428 replaces no earlier function.
async function before0428(q: UserQuery) {
  await q(`drop table public.waitlist_sms_reconsent_events, public.waitlist_sms_reconsent_attempts cascade`);
  await q(
    `do $$ declare f regprocedure; begin
       for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1) loop
         execute 'drop function ' || f;
       end loop; end $$`.replace("$1", `array[${OBJECTS_0428.map((n) => `'${n}'`).join(", ")}]`),
  );
}
async function entry(q: UserQuery, phone = PHONE): Promise<string> {
  const id = randomUUID();
  await q(`set local session_replication_role = replica`);
  await q(
    `insert into public.new_client_waitlist_entries
       (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance, sms_consent_at, sms_consent_source,
        sms_consent_text_version, mobile_verified_at)
     values ($1, $2, 'Deploy-first entry', $3, $4, 'waiting', 'public_booking', now() - interval '1 day', 'form', now() - interval '1 day',
             'public_form', 'waitlist_sms_operational_v2', now() - interval '1 day')`,
    [id, S.studioId, `df-0428-${id.slice(0, 8)}@harness.local`, phone],
  );
  await q(`set local session_replication_role = origin`);
  return id;
}
// An email-only choice as 0428's writer stores it (the writer's own checks are pinned by waitlist-sms-reconsent-0428.db.test.ts).
async function chooseEmailOnly(q: UserQuery, entryId: string) {
  await q(
    `insert into public.waitlist_sms_reconsent_events
       (studio_id, entry_id, nonce_hash, phone_hash, hash_key_id, sender_e164, wording_text, wording_version, choice, verification_method,
        ledger_watermark)
     values ($1, $2, $3, $4, 'k1', $5, 'Email only (test wording)', 'waitlist_sms_reconsent_v3', 'email_only', 'signed_link', 0)`,
    [S.studioId, entryId, randomBytes(32), randomBytes(32), SENDER],
  );
}
const choice = (q: UserQuery, entryId: string) => waitlistTextChoiceReader(rpcOver(q), { studioId: S.studioId, entryId })();
const ledgerRows = async (q: UserQuery) => Number((await q(`select count(*)::int as n from public.sms_keyword_events`)).rows[0]!.n);
const stopStands = async (q: UserQuery, phone: string) => {
  const f = (await q(`select public.sms_send_permission_facts(p_studio_id => $1, p_phone => $2) as f`, [S.studioId, phone])).rows[0]!.f as {
    keywords: Array<{ sender: string | null; stop_stands: boolean }>;
  };
  return f.keywords.some((k) => k.sender === SENDER && k.stop_stands);
};
const definitions = async (q: UserQuery) =>
  (
    await q(
      `select p.oid::regprocedure::text as sig, md5(pg_get_functiondef(p.oid)) as h from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and not (p.proname = any($1)) order by 1`,
      [OBJECTS_0428],
    )
  ).rows;
const columns = async (q: UserQuery) =>
  (
    await q(
      `select table_name || '.' || column_name || ':' || data_type as c from information_schema.columns
        where table_schema = 'public' and table_name not like 'waitlist_sms_reconsent_%' order by 1`,
    )
  ).rows;

describe.runIf(chainHas0428)("0428 is deploy-first-compatible (#2015)", () => {
  it("old_app_new_schema: 0428 is additive. Every other public function and every other table's columns are identical with and without it", async () => {
    await inRolledBackTx(async (q) => {
      await q(priorReader);
      const withDefs = await definitions(q);
      const withCols = await columns(q);
      await before0428(q);
      expect(await definitions(q)).toEqual(withDefs);
      expect(await columns(q)).toEqual(withCols);
    });
  });

  it("new_app_old_schema: the missing reader means no choice can exist, so a waitlist text is not skipped for it; the START reply claims nothing", async () => {
    await inRolledBackTx(async (q) => {
      await q(priorReader);
      await before0428(q);
      const e = await entry(q);
      expect(await choice(q, e)).toEqual({ ok: true, emailOnly: false });
      expect(await textChoiceSkip(() => choice(q, e))).toBeNull();
      expect(await readWaitlistStartOutcome(rpcOver(q) as never, PHONE, SENDER)).toEqual({ ok: false });
    });
  });

  it("partial_rollout: on the applied schema, no choice reads exactly as not applied; an email-only choice is honoured by the new app", async () => {
    await inRolledBackTx(async (q) => {
      const e = await entry(q);
      expect(await choice(q, e)).toEqual({ ok: true, emailOnly: false });
      await chooseEmailOnly(q, e);
      expect(await choice(q, e)).toEqual({ ok: true, emailOnly: true });
      expect(await textChoiceSkip(() => choice(q, e))).toBe("no_consent");
    });
  });

  it("app_rollback_after_apply: an email-only choice survives (append-only) and the operator's pre-rollback count finds it", async () => {
    await inRolledBackTx(async (q) => {
      const e = await entry(q);
      const countEmailOnly = async () =>
        Number((await q(`select count(*)::int as n from public.waitlist_sms_reconsent_events where choice = 'email_only'`)).rows[0]!.n);
      const before = await countEmailOnly();
      await chooseEmailOnly(q, e);
      expect(await countEmailOnly()).toBe(before + 1);
      await q(`savepoint del`);
      await expect(q(`delete from public.waitlist_sms_reconsent_events where entry_id = $1`, [e])).rejects.toThrow();
      await q(`rollback to savepoint del`);
      expect(await choice(q, e)).toEqual({ ok: true, emailOnly: true });
    });
  });

  it("consent: a choice adds no consent and removes none; it touches neither the entry's consent nor the STOP ledger", async () => {
    await inRolledBackTx(async (q) => {
      const e = await entry(q);
      const row = async () => (await q(`select sms_consent_at, sms_opted_out_at from public.new_client_waitlist_entries where id = $1`, [e])).rows[0];
      const before = await row();
      const ledger = await ledgerRows(q);
      await chooseEmailOnly(q, e);
      expect(await row()).toEqual(before);
      expect(await ledgerRows(q)).toBe(ledger);
    });
  });

  it("stop_suppression: a STOP to the studio's number stands the same with and without 0428, and an email-only choice never lifts it", async () => {
    for (const state of ["current", "after0428", "before0428"]) {
      await inRolledBackTx(async (q) => {
        if (state !== "current") await q(priorReader);
        const applied = state !== "before0428";
        if (!applied) await before0428(q);
        const phone = `+1604555${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
        const e = await entry(q, phone);
        await q(`select public.record_sms_keyword(p_sender => $1, p_phone => $2, p_kind => 'stop', p_message_sid => $3)`, [SENDER, phone, sid()]);
        expect(await stopStands(q, phone), `applied=${applied}`).toBe(true);
        if (applied) {
          await chooseEmailOnly(q, e);
          expect(await stopStands(q, phone)).toBe(true);
        }
      });
    }
  });
});
