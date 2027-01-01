import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx, sid } from "./helpers/deploy-first";

const down = readFileSync("supabase/rollbacks/0410_sms_stop_start_ledger.down.sql", "utf8")
  .replace(/^begin;$/m, "").replace(/^commit;$/m, "");
let studio: SeededStudio;
beforeAll(async () => { studio = await seedStudio("rollback-0410"); });
afterAll(closePool);

const event = (q: UserQuery, kind: string, source: string, phone = randomNanpTestNumber("555")) => q(
  "insert into public.sms_keyword_events(sender_e164,phone_e164,kind,source,message_sid) values ($1,$2,$3,$4,$5)",
  [randomNanpTestNumber("555"), phone, kind, source, source === "twilio_inbound" ? sid() : null]);

// 0410's own copy statement, so the copied rows are the real ones and not a fixture's idea of them.
const up = readFileSync("supabase/migrations/0410_sms_stop_start_ledger.sql", "utf8");
const copyStart = up.indexOf("insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, message_sid, occurred_at)\nselect null");
const COPY = up.slice(copyStart, up.indexOf(";", copyStart) + 1);
const STOPPED_AT = "2026-11-02 10:00:00.123456+00";
const stoppedClient = async (q: UserQuery) => {
  const phone = randomNanpTestNumber("555");
  const id = (await q(
    `insert into public.clients(studio_id,name,phone,sms_consent_at,sms_consent_source,sms_opted_out_at,sms_opt_out_source)
     values ($1,'Rollback fixture',$2,'2026-11-01 10:00+00','public_booking',$3,'twilio_stop') returning id`,
    [studio.studioId, phone, STOPPED_AT])).rows[0]!.id as string;
  return { id, phone };
};
const stoppedEntry = async (q: UserQuery) => {
  const phone = randomNanpTestNumber("555");
  await q("set local session_replication_role = replica");
  const id = (await q(
    `insert into public.new_client_waitlist_entries(studio_id,name,email,phone,sms_opted_out_at,sms_opt_out_source)
     values ($1,'Rollback fixture',$2,$3,$4,'twilio_stop') returning id`,
    [studio.studioId, `${phone.slice(1)}@harness.local`, phone, STOPPED_AT])).rows[0]!.id as string;
  await q("set local session_replication_role = origin");
  return { id, phone };
};
const copied = async (q: UserQuery, phone: string) =>
  (await q("select count(*)::int as n from public.sms_keyword_events where phone_e164=$1 and source='legacy_row_opt_out'", [phone])).rows[0]!.n;
const empty = async (q: UserQuery) => {
  await q("set local session_replication_role = replica");
  await q("delete from public.sms_stop_holds");
  await q("delete from public.sms_keyword_events");
  await q("set local session_replication_role = origin");
};
const standing = async (q: UserQuery) => (await q("select to_regclass('public.sms_keyword_events') is not null as ledger, to_regclass('public.sms_stop_holds') is not null as holds")).rows[0];

describe("0410 rollback keeps every STOP that exists nowhere else", () => {
  it.each([
    ["a STOP sent to a number", (q: UserQuery) => event(q, "stop", "twilio_inbound")],
    ["a STOP the provider reported", (q: UserQuery) => event(q, "stop", "provider_21610")],
    ["a STOP carried to a studio number", (q: UserQuery) => event(q, "stop", "carried_from_shared")],
    ["a hold", (q: UserQuery) => q("insert into public.sms_stop_holds(message_sid,held_at,client_id) values ($1,now(),$2)", [sid(), studio.clientId])],
  ])("refuses while %s is recorded", (_label, record) => inRolledBackTx(async (q) => {
    await empty(q);
    await record(q);
    await q("savepoint refused");
    await expect(q(down)).rejects.toMatchObject({ code: "55000" });
    await q("rollback to savepoint refused");
    expect(await standing(q)).toEqual({ ledger: true, holds: true });
  }));

  it.each([
    ["the client was deleted", stoppedClient, "delete from public.clients where id=$1"],
    ["the client's number was changed", stoppedClient, "update public.clients set phone='+16045550177' where id=$1"],
    ["the waitlist entry was deleted", stoppedEntry, "delete from public.new_client_waitlist_entries where id=$1"],
  ])("refuses when a copied STOP lost its stamp: %s", (_label, seed, lose) => inRolledBackTx(async (q) => {
    await empty(q);
    const row = await seed(q);
    await q(COPY);
    expect(await copied(q, row.phone)).toBe(1);
    await q("set local session_replication_role = replica");
    await q(lose, [row.id]);
    await q("set local session_replication_role = origin");
    await q("savepoint refused");
    await expect(q(down)).rejects.toMatchObject({ code: "55000", message: expect.stringContaining("no longer has its client or waitlist stamp") });
    await q("rollback to savepoint refused");
    expect(await copied(q, row.phone)).toBe(1);
  }));

  it("runs, and runs again, when every copied STOP still has its stamp, whatever STARTs remain", () => inRolledBackTx(async (q) => {
    await empty(q);
    const rows = [await stoppedClient(q), await stoppedEntry(q)];
    await q(COPY);
    for (const row of rows) expect(await copied(q, row.phone)).toBe(1);
    await event(q, "start", "twilio_inbound");
    await q(down);
    expect(await standing(q)).toEqual({ ledger: false, holds: false });
    await q(down);
  }));

  // The copy in 0410 runs once. A STOP that today's application takes after it stamps the client only, and the same statement picks it up later.
  it("running 0410's copy again adds a STOP stamped since, once, and changes no client row", () => inRolledBackTx(async (q) => {
    await empty(q);
    await q(COPY);
    const late = await stoppedClient(q);
    const client = () => q("select to_jsonb(c) as row from public.clients c where id=$1", [late.id]).then((r) => r.rows);
    const before = await client();
    expect(await copied(q, late.phone)).toBe(0);
    await q(COPY);
    await q(COPY);
    expect(await copied(q, late.phone)).toBe(1);
    expect(await client()).toEqual(before);
  }));
});
