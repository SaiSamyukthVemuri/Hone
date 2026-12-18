#!/usr/bin/env node
import pg from "pg";

const DEFAULT_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const url = process.env.HONE_LOCAL_DB_URL || DEFAULT_URL;

const host = (() => {
  try {
    return new URL(url.replace(/^postgres(ql)?:\/\//, "http://")).hostname;
  } catch {
    return "";
  }
})();
if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
  console.error(`REFUSING: fresh-managed probe is local-only, got host=${host || "(unparseable)"}`);
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
const fail = (msg) => {
  console.error(`FRESH-MANAGED EXTENSION PROOF FAILED: ${msg}`);
  process.exitCode = 1;
};

try {
  await client.connect();

  const { rows: ext } = await client.query(
    `select e.extname, n.nspname as schema
       from pg_extension e join pg_namespace n on n.oid = e.extnamespace
      where e.extname in ('pgcrypto','uuid-ossp')`,
  );
  const pgcrypto = ext.find((r) => r.extname === "pgcrypto");
  if (!pgcrypto) fail("pgcrypto extension is not installed");
  else if (pgcrypto.schema !== "extensions")
    fail(`pgcrypto is in schema '${pgcrypto.schema}', expected 'extensions' (managed layout)`);
  const uuidOssp = ext.find((r) => r.extname === "uuid-ossp");
  if (uuidOssp && uuidOssp.schema !== "extensions")
    fail(`uuid-ossp is in schema '${uuidOssp.schema}', expected 'extensions'`);

  await client.query("set search_path = pg_catalog, public");

  let bareFailed = false;
  try {
    await client.query("select gen_random_bytes(1)");
  } catch (e) {
    bareFailed = e.code === "42883";
    if (!bareFailed) fail(`bare gen_random_bytes failed with ${e.code}, expected 42883`);
  }
  if (!bareFailed) fail("bare gen_random_bytes() resolved with extensions off search_path, managed layout NOT reproduced");

  await client
    .query("select extensions.gen_random_bytes(1) as b")
    .catch((e) => fail(`extensions.gen_random_bytes failed (${e.code}): ${e.message}`));

  await client
    .query("select gen_random_uuid() as u")
    .catch((e) => fail(`gen_random_uuid() built-in failed (${e.code}): ${e.message}`));

  if (process.exitCode === 1) {
    await client.end();
    process.exit(1);
  }
  console.log(
    "OK: fresh-managed layout verified: pgcrypto in `extensions`; bare pgcrypto fails (42883) " +
      "and extensions.<fn> succeeds with extensions off search_path; gen_random_uuid() built-in unaffected.",
  );
} catch (e) {
  fail(`unexpected error: ${e.message}`);
} finally {
  await client.end().catch(() => undefined);
}
