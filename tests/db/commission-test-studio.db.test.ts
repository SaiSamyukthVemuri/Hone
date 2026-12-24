import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { draftStatement, openBook, totals, type Source } from "@/lib/commissions/book";
import { byPerson, nextPeriod } from "@/lib/commissions/report";
import { asUser, closePool, resolveLocalDbUrl } from "./helpers/harness";

let studio: string, source: Source, names: Map<string, string>;
const owner = randomUUID(), member = randomUUID(), second = randomUUID(), desk = randomUUID();
const make = `select pg_temp.commission_test_studio($1, $2, p_second_email => $3, p_desk_email => $4) as id`;
const people = [owner, member, second, desk].map((id) => `${id}@harness.local`);
const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 1 });
beforeAll(async () => {
  for (const id of [owner, member, second, desk]) await pool.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${id}@harness.local`]);
  await pool.query(`set hone.throwaway_database = 'yes'`);
  await pool.query(readFileSync("scripts/ops/commission-test-studio.sql", "utf8"));
  studio = (await pool.query(make, people)).rows[0].id;
  source = (await asUser(owner, (q) => q(`select public.commission_source($1, false) as s`, [studio]))).rows[0].s;
  names = new Map((await pool.query(`select id, display_name from public.practitioners where studio_id = $1`, [studio])).rows.map((r) => [r.display_name, r.id]));
}, 60_000);
afterAll(async () => {
  await pool.query(`select pg_temp.remove_commission_test_studio()`);
  await pool.end();
  await closePool();
});

describe("the made-up commission studio (scripts/ops/commission-test-studio.sql)", () => {
  it("gives the amounts in the acceptance notes", () => {
    const book = openBook(source);
    const month = source.today.slice(0, 7);
    const day = (d: string) => (d.slice(0, 7) === month ? "this" : "before");
    const sum = (who: string, when: string) => book.entries.filter((e) => e.practitioner === names.get(who) && !e.pending && day(e.on) === when).reduce((n, e) => n + e.amount, 0);
    // Ava: 150 + 120 + 90 + 250 + 0 + 150 at 40%, less 40% of the $50 refund of last month's visit, plus a $50 bonus.
    expect([sum("Ava Test", "before"), sum("Ava Test", "this")]).toEqual([6000 + 6000 + 3600 + 6000 + 12000 + 6000, 6000 + 4800 + 3600 + 10000 + 6000 - 2000 + 5000]);
    // Ben: 35% last month and two thirds of a 40% pool on $300; this month 45% of $150, 35% of $90 and $300.
    expect([sum("Ben Test", "before"), sum("Ben Test", "this")]).toEqual([5250 + 8000, 6750 + 3150 + 10500]);
    // Cleo: $6,000 last month passes the $5,000 step, plus her third of the pool; this month $1,200 at 35%.
    expect([sum("Cleo Test", "before"), sum("Cleo Test", "this")]).toEqual([220000 + 4000, 42000]);
  });
  it("shows pending money, three visits to answer, one paid statement and one to pay", () => {
    const book = openBook(source);
    const ava = names.get("Ava Test")!;
    expect(totals(source, book, "cad", null, ava).pending).toBe(12000);
    expect(book.reviews.map((r) => r.reason).sort()).toEqual(["confirm_people", "confirm_people", "no_chart"]);
    expect(source.statements.map((s) => [s.practitioner_id === ava, s.due_cents, s.payment?.amount_cents ?? null])).toEqual([[true, 15600, 15600], [true, 24000, null]]);
    expect(book.entries.filter((e) => e.kind === "correction")).toEqual([]);
    expect(totals(source, book, "cad", null, ava).outstanding).toBe(24000 + 33400);
    expect(byPerson(source, book, "cad", book.entries, { start: "2000-01-01", end: "2100-01-01" })).toHaveLength(3);
  });
  it("signs in two practitioners and the front desk, waives one visit, and holds no address a message could go to", async () => {
    const one = async (q: string) => (await pool.query(q, [studio])).rows[0].n;
    expect((await pool.query(`select user_id from public.practitioners where studio_id = $1 and role = 'practitioner' and user_id is not null order by display_name`, [studio])).rows.map((r) => r.user_id)).toEqual([member, second]);
    expect((await pool.query(`select user_id, active from public.studio_receptionists where studio_id = $1`, [studio])).rows).toEqual([{ user_id: desk, active: true }]);
    expect(await one(`select count(*)::int as n from public.appointment_settlements where studio_id = $1 and method = 'waived'`)).toBe(1);
    expect(await one(`select count(*)::int as n from public.clients where studio_id = $1 and (email is not null or phone is not null)`)).toBe(0);
    for (const who of [member, second, desk]) expect((await asUser(who, (q) => q(`select public.commission_source($1, false) as s`, [studio]))).rows[0].s).toBeNull();
  });
  it("lets the owner close Ben's last month next", () => {
    const book = openBook(source);
    const ben = names.get("Ben Test")!;
    const p = nextPeriod(source, book, ben, "cad");
    expect(p.end < source.today).toBe(true);
    expect(draftStatement(source, book, ben, "cad", p).due).toBe(13250);
  });
  it("goes away completely with its own command, touches no other studio, and can be made again", async () => {
    const tables = (await pool.query(`select c.table_name as t from information_schema.columns c join information_schema.tables b using (table_schema, table_name) where c.table_schema = 'public' and c.column_name = 'studio_id' and c.udt_name = 'uuid' and b.table_type = 'BASE TABLE'`)).rows.map((r) => r.t as string);
    const count = async (where: string) => (await pool.query(tables.map((t) => `select '${t}' as t, count(*)::int as n from public."${t}" where studio_id ${where} $1`).join(" union all "), [studio])).rows as { t: string; n: number }[];
    const others = await count("<>");
    // A chart edit belongs to the studio only through its session, and the new studio told nobody it exists.
    const session = (await pool.query(`select id from public.sessions where studio_id = $1 limit 1`, [studio])).rows[0].id;
    await pool.query(`insert into public.session_audit (session_id, field) values ($1, 'made up')`, [session]);
    expect((await pool.query(`select count(*)::int as n from public.studio_signup_alerts where studio_id = $1`, [studio])).rows[0].n).toBe(0);
    expect((await count("=")).filter((r) => r.n > 0).map((r) => r.t)).toEqual(expect.arrayContaining(["appointments", "commission_statements", "payment_refunds"]));
    expect((await pool.query(`select pg_temp.remove_commission_test_studio() as r`)).rows[0].r).toBe("removed");
    expect((await count("=")).filter((r) => r.n > 0)).toEqual([]);
    expect(await count("<>")).toEqual(others);
    expect((await pool.query(`select count(*)::int as n from public.session_audit where session_id = $1`, [session])).rows[0].n).toBe(0);
    expect((await pool.query(`select current_setting('session_replication_role') as r`)).rows[0].r).toBe("origin");
    expect((await pool.query(`select pg_temp.remove_commission_test_studio() as r`)).rows[0].r).toBe("nothing to remove");
    studio = (await pool.query(make, people)).rows[0].id;
    expect(studio).toBeTruthy();
  });
  it("refuses a database with real card payments, and only those: a live-looking row without a Stripe payment id is demo history", async () => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local hone.throwaway_database = 'no'");
      await c.query("set local session_replication_role = replica");
      await c.query(`insert into public.payment_charge_attempts (studio_id, charge_reason, client_id, session_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, stripe_account_id)
        select $1, 'session_payment', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 100, 'cad', 'succeeded', true, 'acct_synthetic'`, [randomUUID()]);
      await c.query(`update public.payment_charge_attempts set stripe_payment_intent_id = null where stripe_livemode`);
      await c.query("select pg_temp.remove_commission_test_studio()");
      expect((await c.query(make, people)).rows[0].id).toBeTruthy();
      await c.query("select pg_temp.remove_commission_test_studio()");
      await c.query("set local session_replication_role = replica");
      await c.query(`update public.payment_charge_attempts set stripe_payment_intent_id = 'pi_synthetic_' || id where stripe_livemode and status = 'succeeded'`);
      await expect(c.query(`select pg_temp.commission_test_studio($1)`, [`${owner}@harness.local`])).rejects.toThrow(/real card payments/);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});
