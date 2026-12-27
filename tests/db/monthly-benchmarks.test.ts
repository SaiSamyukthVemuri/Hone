import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { adminTx } from "./helpers/harness";

const query = readFileSync("scripts/analytics/monthly-benchmarks.sql", "utf8")
  .replaceAll("public.studios", "pg_temp.bench_studios")
  .replaceAll("public.appointments", "pg_temp.bench_visits")
  .replaceAll("now()", "timestamptz '2026-04-07 00:00:00+00'");

describe("fixed monthly comparison", () => {
  it("publishes only rounded medians and suppresses insufficient participation", async () => {
    await adminTx(async run => {
      await run("create temporary table bench_studios(id uuid primary key, timezone text) on commit drop");
      await run("create temporary table bench_visits(studio_id uuid, client_id int, starts_at timestamptz, status text) on commit drop");
      await run(`insert into bench_studios select md5(i::text)::uuid, 'America/Toronto' from generate_series(1,21) i`);
      await run(`insert into bench_visits
        select md5(i::text)::uuid, j, '2026-03-01 05:00:00+00'::timestamptz,
          case when j <= 39 then 'completed' when j <= 45 then 'cancelled' else 'no_show' end
        from generate_series(1,21) i, generate_series(1,50) j`);
      await run(`insert into bench_visits select id, 51, '2026-04-01 04:00:00+00', 'completed' from bench_studios`);
      await run(`insert into bench_visits select id, 52, '2026-03-05 05:00:00+00', 'booked' from bench_studios`);
      const roster = (await run(`select id as studio_id, true as opted_in,
        '2026-03-01' as authorized_from, '2026-05-01' as authorized_until from bench_studios order by id`)).rows;
      const report = async (rows: unknown[]) => (await run(query, [JSON.stringify(rows)])).rows;
      const group = roster.slice(0, 20);
      const result = [{ snapshot: { version: 1, month: "2026-03", completed: 80, cancelled: 10, no_show: 10 } }];
      expect(await report(group)).toEqual(result);
      await run(`insert into bench_visits select $1, j, '2026-03-12 10:00:00+00', 'no_show'
        from generate_series(101, 5100) j`, [group[2].studio_id]);
      expect(await report(group)).toEqual(result);
      expect(await report(group.slice(1))).toEqual([]);
      expect(await report([...group, group[0]])).toEqual([]);
      for (const change of [{ opted_in: false }, { authorized_from: null }, { authorized_until: "2026-03-30" }]) {
        expect(await report([{ ...group[0], ...change }, ...group.slice(1)])).toEqual([]);
      }
      await run("update bench_visits set client_id = 1 where studio_id = $1", [group[0].studio_id]);
      expect(await report(group)).toEqual([]);
      expect(await report(roster)).toEqual(result);
      await run("delete from bench_visits where studio_id = $1 and client_id = 49", [group[1].studio_id]);
      expect(await report(roster)).toEqual([]);
    });
  });
});
