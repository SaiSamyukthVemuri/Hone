// Standalone synthetic benchmark for a manually dispatched test branch.
// No application tables, real identities, provider requests or migration files.
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect, it } from "vitest";
import { resolveLocalDbUrl } from "./helpers/harness";

function freshConnection() {
  const env = process.env;
  const ref = env.GITHUB_REF;
  if (env.GITHUB_ACTIONS !== "true" || env.RUNNER_ENVIRONMENT !== "github-hosted" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" || !ref?.startsWith("refs/heads/test/queue-plans-") ||
      env.GITHUB_WORKFLOW_REF !== env.GITHUB_REPOSITORY + "/.github/workflows/nightly.yml@" + ref) {
    throw new Error("Requires the isolated hosted test job");
  }
  const connectionString = resolveLocalDbUrl();
  const url = new URL(connectionString);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.hostname !== "127.0.0.1" ||
      url.port !== "54322" || url.pathname !== "/postgres" || url.search || url.hash) {
    throw new Error("Requires the fixed disposable loopback database");
  }
  return new Client({ connectionString, connectionTimeoutMillis: 4000, statement_timeout: 4500 });
}

const ns = () => "sample_" + randomUUID().replaceAll("-", "");
const start = "timestamptz '2024-01-01 00:00:00+00'";
const sample = "'00000000-0000-0000-0000-000000000000'";
const cursor = "'00000000-0000-0000-0000-000000000120'";
const tags = "array['red','blue']";

type Case = {
  key: string;
  definition: string;
  types: string;
  args: string;
  query: string;
  change: string;
};

const cases: Case[] = [
  {
    key: "team",
    definition: "(team, channel, born desc) where hidden is null and closed is null",
    types: "uuid,uuid", args: sample + "," + sample,
    query: "select k, born from items where team=$1 and channel=$2 and hidden is null and closed is null order by born desc limit 20",
    change: "closed=born",
  }, {
    key: "dates",
    definition: "(team, day_key) where closed is null and day_key is not null",
    types: "uuid", args: sample,
    query: "select k, day_key from items where team=$1 and closed is null and day_key is not null order by day_key limit 500",
    change: "closed=born",
  }, {
    key: "sparse",
    definition: "(k) where label is not null and marked is not null",
    types: "uuid", args: cursor,
    query: "select k from items where k>$1 and label is not null and marked is not null order by k limit 1000",
    change: "marked=null",
  }, {
    key: "range",
    definition: "(born)",
    types: "timestamptz", args: start + " + interval '500 seconds'",
    query: "select k from items where born<$1 limit 1000",
    change: "born=born+interval '1 second'",
  }, {
    key: "tally",
    definition: "(born) where shade in ('red','blue')",
    types: "text[],timestamptz,timestamptz", args: tags + "," + start + " + interval '5 hours'," + start,
    query: "select count(k) from items where shade=any($1) and born<$2 and born>=$3",
    change: "shade='green'",
  }, {
    key: "page",
    definition: "(born, k) where phase='open' and shade in ('red','blue')",
    types: "text,text[],timestamptz", args: "'open'," + tags + "," + start + " + interval '5 hours'",
    query: "select k, born from items where phase=$1 and shade=any($2) and (marked is null or marked<$3) and born<$3 order by born,k limit 200",
    change: "phase='done'",
  }, {
    key: "retry",
    definition: "(active, touched nulls first, born) where phase='open' and weight is not null and closed is null",
    types: "text,boolean,timestamptz", args: "'open',true," + start + " + interval '5 hours'",
    query: "select k from items where phase=$1 and active=$2 and weight is not null and closed is null and (touched is null or touched<$3) order by touched nulls first,born limit 100",
    change: "touched=born+interval '10 minutes'",
  }, {
    key: "document",
    definition: "((attrs->>'ref')) where phase='open' and attrs->>'shade' in ('red','blue')",
    types: "text,text[],text[]", args: "'open'," + tags + ",'{" + Array.from({ length: 80 }, (_, i) => i+1).join(",") + "}'",
    query: "select k from items where phase=$1 and (attrs->>'shade')=any($2) and (attrs->>'ref')=any($3) order by k limit 81",
    change: "attrs=attrs||'{\"ref\":\"more\"}'::jsonb",
  }, {
    key: "claim",
    definition: "(born, k) where shade in ('red','blue')",
    types: "uuid[],int", args: "null,50",
    query: "select k from items where (shade='red' or (shade='blue' and touched<born)) and ($1 is null or k=any($1)) order by born,k limit $2 for update skip locked",
    change: "shade='green'",
  }, {
    key: "due",
    definition: "(marked,k) where phase='open' and marked is not null",
    types: "uuid", args: "null",
    query: "select k from items where phase='open' and marked<=now() and ($1 is null or k=$1) order by marked,k limit 50 for update skip locked",
    change: "marked=null",
  },
];

type Plan = {
  "Index Name"?: string;
  "Node Type": string;
  "Actual Rows": number;
  "Shared Hit Blocks": number;
  "Shared Read Blocks": number;
  "WAL Bytes": number;
  Plans?: Plan[];
};

function indexes(plan: Plan): string[] {
  return [plan["Index Name"] ?? "", ...(plan.Plans ?? []).flatMap(indexes)].filter(Boolean);
}

async function explain(c: Client, sql: string) {
  const result = await c.query("explain (analyze, buffers, wal, timing off, format json) " + sql);
  const doc = result.rows[0]["QUERY PLAN"][0];
  const p: Plan = doc.Plan;
  return {
    indexes: indexes(p), reads: p["Shared Hit Blocks"] + p["Shared Read Blocks"],
    rows: p["Actual Rows"], wal: p["WAL Bytes"], ms: doc["Execution Time"],
  };
}

async function record(c: Client, job: Case, before: boolean) {
  const index = "idx_" + job.key;
  if (!before) await c.query("create index " + index + " on items " + job.definition);
  const size = before ? 0 : (await c.query("select pg_relation_size($1::regclass)::int as n", [index])).rows[0].n;
  await c.query("prepare getrows(" + job.types + ") as " + job.query);
  const statement = "execute getrows(" + job.args + ")";
  const reads = [];
  for (const mode of ["force_custom_plan", "force_generic_plan"]) {
    await c.query("set local plan_cache_mode = " + mode);
    const rows = (await c.query(statement)).rows;
    expect(rows.length).toBeGreaterThan(0);
    if (job.key === "tally") expect(Number(rows[0].count)).toBeGreaterThan(0);
    const results = rows.map(r => JSON.stringify(r)).sort();
    const plan = await explain(c, statement);
    const again = await explain(c, statement);
    expect(plan.rows).toBe(rows.length);
    expect(again.rows).toBe(rows.length);
    reads.push({ mode, results, hit: plan.indexes.includes(index), reads: plan.reads, times: [plan.ms, again.ms] });
  }
  await c.query("deallocate getrows");
  expect(reads[0].results).toEqual(reads[1].results);
  // Only the generated slice is mutated. Both the write and the index live inside a savepoint.
  const write = await explain(c, "update items set " + job.change + " where seq<=80 returning k");
  expect(write.rows).toBe(80);
  expect(Number(write.wal)).toBeGreaterThan(0);
  expect((await c.query("select count(*)::int as n from items where seq<=80")).rows[0].n).toBe(80);
  const metrics = reads.map(r => [r.mode, r.results.length, r.hit, r.reads, r.times]);
  return { results: reads[0].results, summary: { size, metrics, wal: write.wal } };
}

for (const spacing of [113, 5]) {
  it("compares typed custom and generic plans across a synthetic spacing of " + spacing, async () => {
    const c = freshConnection();
    const schema = ns();
    await c.connect();
    try {
      await c.query("begin");
      await c.query("create schema " + schema);
      await c.query("set local search_path = " + schema + ", pg_catalog");
      await c.query("set local lock_timeout = '500ms'");
      await c.query(`
        create table items with (fillfactor=75) as
        with f as (
          select i, i % $1::int = 0 as eligible,
            ('00000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid as k,
            ${start} + i * interval '1 second' as born
          from generate_series(1,24000) i
        )
        select k, born, case when eligible then i/$1 else i+24000 end as seq,
          case when i%7=0 then k else ${sample}::uuid end as team,
          case when i%11=0 then k else ${sample}::uuid end as channel,
          date '2000-01-01'+i as day_key,
          case when not eligible then born end as closed,
          case when i%17=0 then born end as hidden,
          case when eligible then born end as marked,
          case when i%2=0 then born-interval '1 second' end as touched,
          i%3<>0 as active, i%100 as weight, 'sample-'||i as label,
          case when eligible then 'open' else 'done' end as phase,
          case when eligible then (case when i%2=0 then 'blue' else 'red' end) else 'green' end as shade,
          jsonb_build_object('ref', (i/$1)::text, 'shade', case when eligible then 'red' else 'green' end) as attrs
        from f`, [spacing]);
      await c.query("alter table items add primary key (k)");
      await c.query("create index existing_team on items(team,born)");
      await c.query("analyze items");
      for (const job of cases) {
        const sampleRun = async (before: boolean) => {
          await c.query("savepoint sample_run");
          const result = await record(c, job, before);
          await c.query("rollback to sample_run");
          await c.query("release sample_run");
          return result;
        };
        const beforeFirst = spacing === 113;
        const first = await sampleRun(beforeFirst);
        const second = await sampleRun(!beforeFirst);
        const [before, after] = beforeFirst ? [first, second] : [second, first];
        expect(after.results, job.key).toEqual(before.results);
        expect(after.summary.size).toBeGreaterThan(0);
        console.log("QUEUE_PLAN " + JSON.stringify([spacing, job.key, before.summary, after.summary]));
      }
      const n = await c.query("select count(*)::int as n from pg_indexes where schemaname=$1", [schema]);
      expect(n.rows[0].n).toBe(2);
      await c.query("rollback");
      expect((await c.query("select to_regnamespace($1) as oid", [schema])).rows[0].oid).toBeNull();
    } finally {
      await c.end();
    }
  });
}

it("separates claims and checks blocked writes and atomic index rollback over two connections", async () => {
  const a = freshConnection();
  const b = freshConnection();
  const schema = ns();
  const q = schema + ".items";
  const other = schema + ".other";
  let created = false;
  await a.connect();
  try {
    await b.connect();
    await a.query("begin");
    await a.query("create schema " + schema);
    for (const table of [q, other]) {
      await a.query("create table " + table + " (k int primary key, weight int not null)");
      await a.query("insert into " + table + " select i,i from generate_series(1,12) i");
    }
    await a.query("commit");
    created = true;
    const begin = async (c: Client) => {
      await c.query("begin");
      await c.query("set local lock_timeout='250ms'");
    };
    const claim = "select k from " + q + " where weight>0 order by k limit 4 for update skip locked";
    await begin(a);
    await begin(b);
    const [r1, r2] = await Promise.all([a.query(claim), b.query(claim)]);
    expect(r1.rows).toHaveLength(4);
    expect(r2.rows).toHaveLength(4);
    expect([...r1.rows, ...r2.rows].map(row => row.k).sort((x,y) => x-y)).toEqual([1,2,3,4,5,6,7,8]);
    await a.query("rollback");
    await b.query("rollback");

    await begin(a);
    await a.query("create index first_probe on " + q + " (weight)");
    const locks = await a.query(
      "select mode from pg_locks where pid=pg_backend_pid() and relation=$1::regclass and granted",
      [q],
    );
    expect(locks.rows.map(r => r.mode)).toContain("ShareLock");
    await begin(b);
    expect((await b.query("select k from " + q + " where k=1")).rowCount).toBe(1);
    const write = "update " + q + " set weight=weight+1 where k=1";
    await expect(b.query(write)).rejects.toMatchObject({ code: "55P03" });
    await b.query("rollback");

    await begin(b);
    await b.query("update " + other + " set weight=0 where k=1");
    await expect(a.query("create index second_probe on " + other + " (weight)")).rejects.toMatchObject({ code: "55P03" });
    await a.query("rollback");
    await b.query("rollback");
    const remain = await b.query("select indexname from pg_indexes where schemaname=$1 order by indexname", [schema]);
    expect(remain.rows.map(r => r.indexname)).toEqual(["items_pkey", "other_pkey"]);
    await begin(b);
    expect((await b.query(write + " returning weight")).rows[0].weight).toBe(2);
    await b.query("rollback");
    expect((await a.query("select weight from " + q + " where k=1")).rows[0].weight).toBe(1);
  } finally {
    try {
      await b.end();
      if (created) {
        await a.query("rollback");
        await a.query("begin");
        await a.query("set local lock_timeout='500ms'");
        await a.query("drop table " + q + ", " + other + " restrict");
        await a.query("drop schema " + schema + " restrict");
        await a.query("commit");
      }
    } finally {
      await a.end();
    }
  }
});
