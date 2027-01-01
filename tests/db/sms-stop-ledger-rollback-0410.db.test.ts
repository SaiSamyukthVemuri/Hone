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

const event = (q: UserQuery, kind: string, source: string) => q(
  "insert into public.sms_keyword_events(sender_e164,phone_e164,kind,source,message_sid) values ($1,$2,$3,$4,$5)",
  [randomNanpTestNumber("555"), randomNanpTestNumber("555"), kind, source, source === "twilio_inbound" ? sid() : null]);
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

  it("runs, and runs again, when only rows copied from the client stamps and STARTs remain", () => inRolledBackTx(async (q) => {
    await empty(q);
    await event(q, "stop", "legacy_row_opt_out");
    await event(q, "start", "twilio_inbound");
    await q(down);
    expect(await standing(q)).toEqual({ ledger: false, holds: false });
    await q(down);
  }));
});
