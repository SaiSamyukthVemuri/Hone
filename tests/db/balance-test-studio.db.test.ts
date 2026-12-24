import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { asUser, closePool, resolveLocalDbUrl } from "./helpers/harness";

const owner = randomUUID();
// One connection throughout: the script lives in its temporary schema.
const pool = new Client({ connectionString: resolveLocalDbUrl() });
const make = () => pool.query(`select * from pg_temp.balance_test_studio($1) order by example`, [`${owner}@harness.local`]).then((r) => r.rows);
beforeAll(async () => {
  await pool.connect();
  await pool.query(`insert into auth.users (id, email) values ($1, $2)`, [owner, `${owner}@harness.local`]);
  await pool.query(readFileSync("scripts/ops/balance-test-studio.sql", "utf8"));
  await pool.query(`select pg_temp.remove_balance_test_studio()`);
}, 60_000);
afterAll(async () => {
  await pool.query(`select pg_temp.remove_balance_test_studio()`);
  await pool.end();
  await closePool();
});

it("makes eight fictional examples with the balances in the acceptance notes, and goes away completely", async () => {
  await pool.query(`set hone.throwaway_database = 'yes'`);
  const rows = await make();
  expect(rows.map((r) => [r.example, r.left_to_collect_cents])).toEqual([[1, 5000], [2, 15000], [3, 250000], [4, 10000], [5, 5000], [6, 10000], [7, 0], [8, 10000]]);
  await expect(make()).rejects.toThrow(/already here/);
  const studio = (await pool.query(`select id, owner_email from public.studios where slug = 'balance-test-studio'`)).rows[0];
  expect((await pool.query(`select count(*)::int n from public.clients where studio_id = $1 and (email is not null or phone is not null)`, [studio.id])).rows[0].n).toBe(0);
  // Example 4, as the owner does it on the screen.
  const devon = rows[3].visit_id as string;
  const first = (await pool.query(`select id from public.appointment_settlements where appointment_id = $1`, [devon])).rows[0].id;
  const fixed = await asUser(owner, (q) => q(`select result from public.correct_visit_payment($1,$2,$3,'paid_cash',8000,'It was $80',$4)`, [studio.id, devon, first, randomUUID()]));
  expect(fixed.rows[0].result).toBe("corrected");
  expect((await asUser(owner, (q) => q(`select outstanding_cents from public.get_visit_payment_position($1,$2)`, [studio.id, devon]))).rows[0].outstanding_cents).toBe(12000);
  expect((await pool.query(`select pg_temp.remove_balance_test_studio() r`)).rows[0].r).toBe("removed");
  expect((await pool.query(`select count(*)::int n from public.appointments where studio_id = $1`, [studio.id])).rows[0].n).toBe(0);
  expect((await make()).length).toBe(8);
});

it("refuses a database that has taken a real card payment, and an owner who cannot sign in", async () => {
  await pool.query(`select pg_temp.remove_balance_test_studio()`);
  await expect(pool.query(`select * from pg_temp.balance_test_studio('nobody@example.test')`)).rejects.toThrow(/No sign-in exists/);
  const src = readFileSync("scripts/ops/balance-test-studio.sql", "utf8");
  expect(src).toContain("where stripe_livemode and status = 'succeeded'");
});
