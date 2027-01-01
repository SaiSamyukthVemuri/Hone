import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { APPOINTMENT_SMS_CONSENT_VERSION } from "@/lib/sms/appointment-sms-copy";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_ENV } from "@/tests/stubs/sms-hash-test-env";
import { baseAppStop, inRolledBackTx } from "./helpers/deploy-first";
import { closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";

const script = readFileSync("scripts/ops/sms-renewal-trigger-remove.sql", "utf8");
const body = script.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
let studio: SeededStudio;
beforeAll(async () => { studio = await seedStudio("trigger-remove"); });
afterAll(closePool);

type Client = { id: string; phone: string; email: string };
async function client(q: UserQuery): Promise<Client> {
  const c = { id: randomUUID(), phone: randomNanpTestNumber("555"), email: `${randomUUID()}@harness.local` };
  await q(
    `insert into public.clients(id,studio_id,name,phone,email,sms_consent_at,sms_consent_source)
     values ($1,$2,'Trigger fixture',$3,$4,'2026-11-01 10:00+00','public_booking')`, [c.id, studio.studioId, c.phone, c.email]);
  return c;
}
const lookup = (c: Client) => {
  const keys = ledgerPhoneArgs(c.phone, SMS_HASH_TEST_ENV);
  if (!keys.ok) throw new Error("no synthetic keys");
  return [studio.studioId, c.id, c.phone, c.email, JSON.stringify(keys.args.p_phone_hashes), keys.args.p_key_ids];
};
async function asService<T>(q: UserQuery, run: () => Promise<T>): Promise<T> {
  await q("set local role service_role");
  const value = await run();
  await q("reset role");
  return value;
}
const offer = (q: UserQuery, c: Client) => asService(q, async () =>
  (await q("select public.sms_renewal_context($1,$2,$3,$4,$5::jsonb,$6::text[]) as r", lookup(c))).rows[0]!.r as { revision: string } | null);
const redeem = (q: UserQuery, c: Client, revision: string) => asService(q, async () =>
  (await q("select public.renew_appointment_sms_consent($1,$2,$3,$4,$5::jsonb,$6::text[],$7,'Synthetic agreement',$8,'practitioner_requested',null) as r",
    [...lookup(c), revision, APPOINTMENT_SMS_CONSENT_VERSION])).rows[0]!.r as number);
async function refused(q: UserQuery, run: () => Promise<unknown>) {
  await q("savepoint refused");
  await expect(run()).rejects.toMatchObject({ code: "42501" });
  await q("rollback to savepoint refused");
}
const evidence = async (q: UserQuery) => (await q(`select
  (select md5(coalesce(string_agg(to_jsonb(e)::text, ',' order by e.id), '')) from public.sms_consent_events e) as agreements,
  (select md5(coalesce(string_agg(to_jsonb(b)::text, ',' order by b.event_id), '')) from public.sms_client_consent_bindings b) as bindings,
  (select md5(coalesce(string_agg(to_jsonb(k)::text, ',' order by k.seq), '')) from public.sms_keyword_events k) as stops,
  (select md5(coalesce(string_agg(to_jsonb(h)::text, ',' order by h.id), '')) from public.sms_stop_holds h) as holds,
  (select md5(coalesce(string_agg(to_jsonb(r)::text, ',' order by r.client_id), '')) from public.sms_renewal_revisions r) as revisions,
  (select md5(string_agg(to_jsonb(c)::text, ',' order by c.id)) from public.clients c) as clients`)).rows[0];
const triggers = async (q: UserQuery) =>
  (await q("select tgname from pg_trigger where tgrelid='public.clients'::regclass and not tgisinternal order by 1")).rows.map((r) => r.tgname as string);

describe("the emergency removal of the renewal trigger", () => {
  it("is one transaction with a lock timeout and writes no row", () => {
    expect(script.match(/^(?:begin|commit);$/gm)).toEqual(["begin;", "commit;"]);
    expect(script).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
    expect(body.replace(/^--.*$/gm, "")).not.toMatch(/\b(insert|update|delete|truncate)\b/i);
  });

  it("removes one trigger, keeps every record, and afterwards edits and STOPs work while an open offer and a new one are refused", () =>
    inRolledBackTx(async (q) => {
      const [open, renewed, broken] = [await client(q), await client(q), await client(q)];
      expect(await redeem(q, renewed, (await offer(q, renewed))!.revision)).toBe(2);
      const openOffer = (await offer(q, open))!.revision;
      const before = { rows: await evidence(q), triggers: await triggers(q) };
      expect(before.triggers).toContain("invalidate_sms_renewal_on_contact_change");

      // The emergency: the trigger's own work fails, so the edit of the client fails.
      await q("alter table public.sms_renewal_revisions add constraint broken_for_test check (false) not valid");
      await q("savepoint broken");
      await expect(q("update public.clients set email='new@harness.local' where id=$1", [broken.id])).rejects.toMatchObject({ code: "23514" });
      await q("rollback to savepoint broken");

      await q(body);
      await q(body);
      expect(await evidence(q)).toEqual(before.rows);
      expect(await triggers(q)).toEqual(before.triggers.filter((t) => t !== "invalidate_sms_renewal_on_contact_change"));

      await q("update public.clients set email='new@harness.local' where id=$1", [broken.id]);
      await q("update public.clients set archived_at=now() where id=$1", [broken.id]);
      await baseAppStop(q, broken.phone, new Date().toISOString());
      expect((await q("select sms_opted_out_at is not null as stopped, sms_opt_out_source from public.clients where id=$1", [broken.id])).rows)
        .toEqual([{ stopped: true, sms_opt_out_source: "twilio_stop" }]);

      // A -> B -> A no longer rotates a revision, so only the closed commands keep the old offer out.
      await q("update public.clients set phone='+16045550177' where id=$1", [open.id]);
      await q("update public.clients set phone=$2 where id=$1", [open.id, open.phone]);
      await refused(q, () => redeem(q, open, openOffer));
      await refused(q, () => offer(q, open));
      await q("update public.clients set phone='+16045550178' where id=$1", [renewed.id]);
      expect((await q("select count(*)::int as n from public.sms_client_consent_bindings where client_id=$1", [renewed.id])).rows[0]!.n).toBe(0);
      expect((await q("select count(*)::int as n from public.sms_consent_events where client_id=$1", [renewed.id])).rows[0]!.n).toBe(2);
    }));

  it("the 0731 rollback refuses after one ordinary edit, and still runs when the trigger is already gone and nothing was edited", () =>
    inRolledBackTx(async (q) => {
      const down = readFileSync("supabase/rollbacks/0731_personal_sms_renewal.down.sql", "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
      await q("set local session_replication_role = replica");
      await q("delete from public.sms_renewal_revisions");
      await q("delete from public.sms_client_consent_bindings");
      await q("delete from public.sms_consent_events");
      await q("set local session_replication_role = origin");
      const c = await client(q);
      await q("savepoint edited");
      await q("update public.clients set email='one-edit@harness.local' where id=$1", [c.id]);
      await expect(q(down)).rejects.toMatchObject({ code: "55000", message: expect.stringContaining("0731 rollback refused") });
      await q("rollback to savepoint edited");
      await q(body);
      await q(down);
      expect((await q("select to_regclass('public.sms_renewal_revisions') as t")).rows[0]!.t).toBeNull();
    }));
});
