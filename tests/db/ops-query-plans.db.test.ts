import { afterAll, describe, expect, it } from "vitest";
import { checkReadPlan } from "../eng/ops-query-plan";
import { adminTx, closePool, type UserQuery } from "./helpers/harness";

afterAll(closePool);

const scale = process.env.HONE_OPS_PLAN_SCALE === "large";
const studios = scale ? 1_000 : 100;
const studio = "00000000-0000-0000-0000-000000000001";
const firstKey = "00000000-0000-0000-0000-000000000002";

type Workload = {
  table: "clients" | "appointments" | "sessions" | "visit_external_payments";
  perStudio: number;
  columns: string;
  sample: string;
  read: string;
  params: string[];
  expected: number;
  budget: number;
};

const workloads: Workload[] = [
  {
    table: "clients",
    perStudio: scale ? 10 : 40,
    columns: "name, archived_at, awaiting_first_booking",
    sample: `'Synthetic ' || n, case when n % 5 = 0 then now() end, n % 5 = 4`,
    read: `select id, studio_id, name from pg_temp.clients
           where studio_id = $1 and archived_at is null and awaiting_first_booking = false
           order by id limit 1000`,
    params: [studio],
    expected: scale ? 6 : 24, budget: 64,
  },
  {
    table: "appointments",
    perStudio: 100,
    columns: "starts_at, updated_at",
    sample: `timestamptz '2026-01-01 00:00Z' + n * interval '1 day', now()`,
    read: `select id, studio_id, updated_at from pg_temp.appointments
           where studio_id = $1 and starts_at >= timestamptz '2026-01-02 00:00Z'
             and starts_at < timestamptz '2026-01-09 00:00Z'
           order by id limit 1000`,
    params: [studio],
    expected: 7, budget: 32,
  },
  {
    table: "sessions",
    perStudio: scale ? 500 : 100,
    columns: "client_id, started_at, deleted_at",
    sample: `lpad((2 + (n - 1) / 50)::text, 32, '0')::uuid,
             timestamptz '2025-01-01 00:00Z' + n * interval '1 day',
             case when n % 8 = 0 then now() end`,
    read: `select id, studio_id, started_at from pg_temp.sessions
           where studio_id = $1 and client_id = $2 and deleted_at is null
           order by started_at desc limit 25`,
    params: [studio, firstKey],
    expected: 25, budget: 64,
  },
  {
    table: "visit_external_payments",
    perStudio: 100,
    columns: "appointment_id, amount_cents, recorded_at",
    sample: `lpad((2 + (n - 1) / 2)::text, 32, '0')::uuid, 1000,
             timestamptz '2025-01-01 00:00Z' + n * interval '1 hour'`,
    read: `select id, studio_id, amount_cents, recorded_at from pg_temp.visit_external_payments
           where studio_id = $1 and appointment_id = $2 order by recorded_at`,
    params: [studio, firstKey],
    expected: 2, budget: 16,
  },
];

async function seed(query: UserQuery, item: Workload) {
  const table = `pg_temp.${item.table}`;
  await query(`create temp table ${item.table} (like public.${item.table} including indexes) on commit drop`);
  // Constraint: Only the temporary clone can accept sparse fixtures. Keep its indexes and primary key.
  const constraints = await query(`
    select string_agg(format('alter column %I drop not null', attname), ', ') as edits
    from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped
      and attnotnull and attname not in ('id', 'studio_id')`, [table]);
  const edits = constraints.rows[0].edits;
  if (edits) await query(`alter table ${table} ${edits}`);
  await query(`
    insert into ${table} (id, studio_id, ${item.columns})
    select gen_random_uuid(), lpad(s::text, 32, '0')::uuid, ${item.sample}
      from generate_series(1, $1::int) n cross join generate_series(1, $2::int) s`,
    [item.perStudio, studios],
  );
  await query(`analyze ${table}`);
}

describe("studio-scoped read plans with migrated indexes", () => {
  it.each(workloads)("$table bounds rows examined across studios", async (item) => {
    await adminTx(async (query) => {
      await query("set local time zone 'UTC'");
      await seed(query, item);
      const rows = (await query(item.read, item.params)).rows;
      expect(rows).toHaveLength(item.expected);
      expect(new Set(rows.map((row) => row.studio_id))).toEqual(new Set([studio]));

      const explain = async () => {
        const result = await query(`explain (analyze, buffers, timing off, format json) ${item.read}`, item.params);
        return result.rows[0]["QUERY PLAN"];
      };
      const measured = await explain();
      const counts = checkReadPlan(measured, item.table, item.expected, item.budget);
      if (scale) console.info(item.table, {
        studios, total: studios * item.perStudio, ...counts,
        executionMs: measured[0]["Execution Time"],
        localHits: measured[0].Plan["Local Hit Blocks"],
        localReads: measured[0].Plan["Local Read Blocks"],
      });

      await query("set local enable_indexscan = off");
      await query("set local enable_indexonlyscan = off");
      await query("set local enable_bitmapscan = off");
      const broad = await explain();
      expect(() => checkReadPlan(broad, item.table, item.expected, item.budget)).toThrow(/Seq Scan/);
    });
  }, scale ? 180_000 : 30_000);
});
