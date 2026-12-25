// 0630 to 0638 stop before they change something when the database is not what they were written for. All in one transaction that is rolled back.
import { afterAll, describe, expect, it } from "vitest";
import { ADMIN_MIGRATIONS as NUMBERS, EMPTY_ADMIN_RECORDS, migrationText } from "./helpers/admin-migrations";
import { adminTx, closePool } from "./helpers/harness";

afterAll(closePool);
type Run = Parameters<Parameters<typeof adminTx>[0]>[0];
class Undo extends Error {}
const undone = (work: (q: Run) => Promise<void>) => adminTx(async (q) => { await q(EMPTY_ADMIN_RECORDS); await work(q); throw new Undo(); }).catch((e) => { if (!(e instanceof Undo)) throw e; });
const refusal = async (q: Run, sql: string) => {
  await q("savepoint attempt");
  const said = await q(sql).then(() => "applied", (e: Error & { code?: string }) => e.code + " " + e.message);
  await q("rollback to savepoint attempt");
  return said;
};

const CHANGED: [string, string, string][] = [
  ["0630", "public.hone_admin_subscriptions(uuid)", "alter table public.hone_checkout_consents rename column price_minor to price_other"],
  ["0632", "public.platform_rollout_check_actor(uuid, text)", "alter table public.hone_signup_attempts rename column canceled_at to canceled_other"],
  ["0633", "public.hone_studio_pays(uuid)", "alter table public.studio_front_desk_seats rename column granted_by_admin to granted_by_other"],
  ["0634", "public.hone_commercial_audit(uuid, text, uuid, text, text, text, jsonb)", "alter table public.ops_alerts rename column resolution_note to resolution_other"],
  ["0635", "public.hone_support_state(public.hone_support_sessions)", "alter table public.hone_support_views rename column viewed_at to viewed_other"],
  ["0636", "public.take_refused_text_fallbacks(integer)", "alter table public.studios rename column hone_closed_at to closed_other"],
  ["0637", "public.claim_studio_message(uuid)", "alter table public.hone_studio_closures rename column ended_at to ended_other"],
  ["0638", "public.hone_business_people()", "alter table public.studio_receptionists rename column active to active_other"],
];

describe("0630 to 0638 on a database that differs", () => {
  it("each goes back and applies again, and refuses a second time", () => undone(async (q) => {
    for (const n of NUMBERS.toReversed()) await q(migrationText("rollbacks", n));
    for (const n of NUMBERS) await q(migrationText("migrations", n));
    for (const n of NUMBERS) expect(await refusal(q, migrationText("migrations", n)), n).not.toBe("applied");
  }));

  it.each(CHANGED)("%s refuses another text of %s, and a missing column", (n, name, rename) => undone(async (q) => {
    for (const later of NUMBERS.filter((x) => x >= n).toReversed()) await q(migrationText("rollbacks", later));
    const up = migrationText("migrations", n);
    await q("savepoint before");
    await q("do $do$ declare f record; begin select p.prosrc, pg_get_functiondef(p.oid) as def into strict f from pg_proc p where p.oid = to_regprocedure('" + name + "'); execute replace(f.def, f.prosrc, f.prosrc || ' '); end $do$");
    expect(await refusal(q, up)).toBe("23514 " + n + ": " + name + " is not the text this file expects to find");
    await q("rollback to savepoint before");
    await q(rename);
    expect(await refusal(q, up)).toMatch(new RegExp("^23514 " + n + ": .* is missing$"));
    await q("rollback to savepoint before");
    expect(await refusal(q, up)).toBe("applied");
  }));
});
