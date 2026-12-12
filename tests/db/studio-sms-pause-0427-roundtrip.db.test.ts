import { afterAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { adminTx, closePool, type UserQuery } from "./helpers/harness";
const root = join(__dirname, "..", "..", "supabase");
const read = (p: string) => readFileSync(join(root, p), "utf8");
// Each file opens and commits its own transaction; the round trip runs inside one test transaction and rolls back, so the stack keeps
// every migration after 0427.
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const UP = inner(read("migrations/0427_studio_sms_pause_and_shared_sender_stops.sql"));
const DOWN = inner(read("rollbacks/0427_studio_sms_pause_and_shared_sender_stops.down.sql"));
// Later migrations that build on 0427's objects are rolled back first, newest first, as an operator would.
const LATER_DOWNS: string[] = ["rollbacks/0458_studio_sms_toll_free_approval.down.sql"];
const ROLLBACK = new Error("rollback");
const inTx = async (fn: (q: UserQuery) => Promise<void>) => {
  await expect(
    adminTx(async (q) => {
      await fn(q);
      throw ROLLBACK;
    }),
  ).rejects.toBe(ROLLBACK);
};
const exists = async (q: UserQuery, name: string) => (await q(`select to_regclass($1) is not null as r`, [name])).rows[0]!.r as boolean;
const fn = async (q: UserQuery, sig: string) => (await q(`select to_regprocedure($1) is not null as r`, [sig])).rows[0]!.r as boolean;
afterAll(async () => {
  await closePool();
});
describe("0427 down then up, in one rolled-back transaction", () => {
  it("the down runs to the end, removing the carry marker before the guard its triggers use, and the up restores both", async () => {
    await inTx(async (q) => {
      for (const r of (await q(`select s.id from public.studios s where public.studio_sms_paused(s.id)`)).rows) {
        await q(`select public.set_studio_sms_pause($1, false, 'ops-handle', 'round-trip test')`, [r.id]);
      }
      for (const f of LATER_DOWNS) await q(inner(read(f)));
      expect(await exists(q, "public.sms_shared_stop_carries")).toBe(true);
      await q(DOWN);
      expect(await exists(q, "public.sms_shared_stop_carries")).toBe(false);
      expect(await exists(q, "public.sms_platform_numbers")).toBe(false);
      expect(await fn(q, "public.sms_platform_numbers_guard()")).toBe(false);
      expect(await fn(q, "public.sms_carry_shared_stops(uuid)")).toBe(false);
      expect(await fn(q, "public.studio_sms_shared_fallback_refused(uuid)")).toBe(false);
      await q(UP);
      expect(await exists(q, "public.sms_shared_stop_carries")).toBe(true);
      expect(await fn(q, "public.sms_platform_numbers_guard()")).toBe(true);
      expect(await fn(q, "public.studio_sms_shared_fallback_refused(uuid)")).toBe(true);
    });
  });
});
