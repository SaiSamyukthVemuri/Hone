// 0630 to 0635 stop before they change something when the database is not what they were written for. All in one transaction that is rolled back.
import { readdirSync, readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminTx, closePool } from "./helpers/harness";

afterAll(closePool);
const NUMBERS = ["0630", "0631", "0632", "0633", "0634", "0635"];
const read = (folder: string, n: string, end: string) => {
  const file = readdirSync("supabase/" + folder).find((name) => name.startsWith(n + "_") && name.endsWith(end))!;
  return readFileSync("supabase/" + folder + "/" + file, "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
};
type Run = Parameters<Parameters<typeof adminTx>[0]>[0];
class Undo extends Error {}
// Earlier test files leave offers, reviews and closures behind, and the ways back rightly stop at those.
const EMPTY = "truncate public.hone_sample_rows, public.hone_issue_actions, public.hone_invoice_tax_reviews, public.hone_tax_registration_reviews, public.hone_subscription_changes, public.hone_studio_closures, public.hone_studio_deletion_requests, public.hone_billing_pauses, public.hone_offer_prices, public.hone_studio_agreements cascade";
const undone = (work: (q: Run) => Promise<void>) => adminTx(async (q) => { await q(EMPTY); await work(q); throw new Undo(); }).catch((e) => { if (!(e instanceof Undo)) throw e; });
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
];

describe("0630 to 0635 on a database that differs", () => {
  it("each goes back and applies again, and refuses a second time", () => undone(async (q) => {
    for (const n of NUMBERS.toReversed()) await q(read("rollbacks", n, ".down.sql"));
    for (const n of NUMBERS) await q(read("migrations", n, ".sql"));
    for (const n of NUMBERS) expect(await refusal(q, read("migrations", n, ".sql")), n).not.toBe("applied");
  }));

  it.each(CHANGED)("%s refuses another text of %s, and a missing column", (n, name, rename) => undone(async (q) => {
    for (const later of NUMBERS.filter((x) => x >= n).toReversed()) await q(read("rollbacks", later, ".down.sql"));
    const up = read("migrations", n, ".sql");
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
