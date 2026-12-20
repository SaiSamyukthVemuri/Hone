import { afterAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { adminTx, closePool, type UserQuery } from "./helpers/harness";
const read = (p: string) => readFileSync(p, "utf8");
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const UP_0427 = read("supabase/migrations/0427_studio_sms_pause_and_shared_sender_stops.sql");
const UP = read("supabase/migrations/0458_studio_sms_toll_free_approval.sql");
const DOWN = read("supabase/rollbacks/0458_studio_sms_toll_free_approval.down.sql");
const carryBody = (sql: string) => {
  const start = sql.indexOf("create or replace function public.sms_carry_shared_stops(p_sender_id uuid)");
  const open = sql.indexOf("as $$", start) + "as $$".length;
  return sql.slice(open, sql.indexOf("$$;", open));
};
const ROLLBACK = new Error("rollback");
const inTx = async (fn: (q: UserQuery) => Promise<void>) => {
  await expect(
    adminTx(async (q) => {
      await fn(q);
      throw ROLLBACK;
    }),
  ).rejects.toBe(ROLLBACK);
};
const liveCarry = async (q: UserQuery) =>
  (await q(`select prosrc from pg_proc where oid = 'public.sms_carry_shared_stops(uuid)'::regprocedure`)).rows[0]!.prosrc as string;
afterAll(async () => {
  await closePool();
});
describe("0458 down then up, in one rolled-back transaction", () => {
  it("the down restores 0427's current carry (with its once-per-sender marker), and the up restores 0458's", async () => {
    expect(carryBody(UP_0427)).toContain("insert into public.sms_shared_stop_carries");
    await inTx(async (q) => {
      expect(await liveCarry(q)).toBe(carryBody(UP));
      await q(inner(DOWN));
      expect(await liveCarry(q)).toBe(carryBody(UP_0427));
      await q(inner(UP));
      expect(await liveCarry(q)).toBe(carryBody(UP));
    });
  });
});
