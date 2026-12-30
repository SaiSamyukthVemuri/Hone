// Reproduce the published review database on a fresh Actions runner only.
// No connection strings, SQL or connection options are accepted from the caller.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";

const { env } = process;
assert.equal(process.argv.length, 2);
assert.equal(env.GITHUB_ACTIONS, "true");
assert.equal(env.RUNNER_ENVIRONMENT, "github-hosted");
assert.equal(env.GITHUB_REPOSITORY, "SaiSamyukthVemuri/Hone");
const review = "ops/kappa-verify-chart-1229";
if (env.GITHUB_EVENT_NAME === "pull_request") {
  const { pull_request: pr } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  assert.equal(pr.head.repo.full_name, env.GITHUB_REPOSITORY);
  assert.equal(pr.head.ref, review);
  assert.equal(pr.base.ref, "ops/kappa-integrated-2248");
  assert.equal(pr.base.sha, "b5cb360542d6670f1d9b4803faabaa28db2d3e35");
} else {
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_REF, "refs/heads/" + review);
}
for (const name of ["DATABASE_URL", "SUPABASE_DB_URL", "HONE_LOCAL_DB_URL", "PGHOST", "PGPORT", "PGDATABASE", "PGSERVICE", "PGOPTIONS", "VERCEL", "VERCEL_ENV", "PGHOSTADDR", "PGUSER", "PGPASSWORD", "PGSSLMODE"]) {
  assert.ok(!env[name], "No database overrides or deployment environment");
}
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
assert.equal(sha256(readFileSync("vercel.json")), "fe7e6eb3891f2b18e84479f66b1499949730d14132723a86f168c1ff9270f5f5");
const versions = readdirSync("supabase/migrations").map((file) => file.match(/^(\d+)_.*\.sql$/)[1]).sort();
assert.equal(versions.length, 437);
assert.equal(versions.at(-1), "0708");

// The repository's 0411 already contains the first Kappa repair. The
// labelled-area SQL also checks the installed body before replacing it.
assert.equal(sha256(readFileSync("supabase/migrations/0411_retire_multiplex_legacy_area.sql")), "e7a44b13436aa77e18be8983b23146a587e94051acd2dbdfaeb85ba06cf57fc3");
const steps = [
  ["0411_labelled_area.sql", "7280e2ddce705805f02589a54cc8bfa98393cb24ca26b124fae96b77c1f6fd89"],
  ["0427_0428_catch_up.sql", "b5382abe90cf2f6d68d6348d7f8064265bf47e41b88ee58874c4176522c0b6a5"],
].map(([file, hash]) => {
  const source = readFileSync("kappa-only/catch-up/" + file, "utf8");
  assert.equal(sha256(source), hash);
  return source;
});

const client = new pg.Client({
  host: "127.0.0.1", port: 54322, database: "postgres", user: "postgres", password: "postgres",
  ssl: false, connectionTimeoutMillis: 5000, statement_timeout: 30000,
});
await client.connect();
try {
  assert.equal(client.connection.stream.remoteAddress, "127.0.0.1");
  const history = async () => (await client.query("select version from supabase_migrations.schema_migrations order by version")).rows.map((r) => r.version);
  assert.deepEqual(await history(), versions);
  const catalog = JSON.parse(readFileSync("tests/fixtures/kappa-review-catalog.json", "utf8"));
  const file = readFileSync("supabase/schema-snapshot.json");
  assert.equal(sha256(file), catalog.migrationsSha256);
  const baseline = JSON.parse(file.toString()).public.functions;
  const functions = async () => (await client.query(`
    select distinct p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and not exists (
      select 1 from pg_depend d
      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
    )
  `)).rows.map((row) => row.proname).sort();
  const verifyCatalog = async (added) => {
    assert.deepEqual(await functions(), [...baseline, ...added].sort());
  };
  await verifyCatalog([]);
  for (const sql of steps) await client.query(sql);
  await verifyCatalog(catalog.added);
  const { rows } = await client.query(`
    select p.prosrc, p.prosecdef, p.pronargs, p.prorettype = 'integer'::regtype as returns_integer
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = $1
  `, [catalog.added[0]]);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(sha256(row.prosrc), catalog.bodySha256);
  assert.equal(row.prosecdef, true);
  assert.equal(row.pronargs, 0);
  assert.equal(row.returns_integer, true);
  assert.deepEqual(await history(), versions);
  await client.query("notify pgrst, 'reload schema'");
  console.log("Disposable Kappa stack prepared, history unchanged.");
} finally {
  await client.end();
}
