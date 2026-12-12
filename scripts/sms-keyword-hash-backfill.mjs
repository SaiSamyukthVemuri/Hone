#!/usr/bin/env node
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".json")) {
      const resolved = nextResolve(specifier, context);
      return { ...resolved, importAttributes: { ...context.importAttributes, type: "json" } };
    }
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});

const core = await import(pathToFileURL(join(ROOT, "lib/sms/phone-hash-core.ts")).href);
const backfill = await import(pathToFileURL(join(ROOT, "lib/sms/phone-hash-backfill.ts")).href);

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const BATCH = 500;

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (argv.some((a) => a === "--db-url" || a.startsWith("--db-url="))) {
  fail("refused: the database URL is never taken from the command line. Set HONE_BACKFILL_DB_URL in the environment for this one command (read -rs), then unset it.");
}

if (flag("--self-check")) {
  const r = core.ledgerPhoneArgs("+16475551234", process.env);
  if (!r.ok) fail(`keyring refused: ${r.reason}`);
  console.log(JSON.stringify({ prefix: core.PHONE_HASH_DOMAIN, hashes: r.args.p_phone_hashes, active: r.args.p_active_key_id }));
  process.exit(0);
}

const dbUrl = process.env.HONE_BACKFILL_DB_URL;
const ranBy = value("--ran-by");
if (!dbUrl) fail("HONE_BACKFILL_DB_URL is required");
if (!ranBy || ranBy.length > 80) fail("--ran-by <name> is required (1 to 80 characters): it is recorded with the run");
const prodEnv = { ...process.env, VERCEL_ENV: "production" };
const keyring = core.loadPhoneHashKeyring(prodEnv);
if (!keyring.ok) fail(`no usable key: ${keyring.reason}`);

const { default: pg } = await import("pg");
const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
try {
  if (flag("--verify")) {
    const counts = (await client.query("select public.sms_keyword_backfill_counts() as c")).rows[0].c;
    const rows = (
      await client.query(
        `select id::text as id, phone_e164, hash_key_id, encode(phone_hash, 'hex') as phone_hash_hex
           from public.sms_keyword_events order by id`,
      )
    ).rows;
    const v = backfill.verifyBackfill(rows, prodEnv);
    if (!v.ok) fail(`verification could not run: ${v.reason}`);
    const gate = backfill.contractGate(counts, v.counts);
    console.log(JSON.stringify({ database: counts, verification: v.counts, contract_allowed: gate.allowed, blockers: gate.blockers }));
    process.exit(gate.allowed ? 0 : 2);
  }

  let filled = 0;
  let seen = 0;
  for (;;) {
    const rows = (
      await client.query(
        `select id::text as id, phone_e164 from public.sms_keyword_events
          where phone_hash is null and hash_key_id is null and phone_e164 is not null order by id limit $1`,
        [BATCH],
      )
    ).rows;
    if (rows.length === 0) break;
    seen += rows.length;
    const plan = backfill.planBackfill(rows, prodEnv);
    if (!plan.ok) fail(`could not plan: ${plan.reason}`);
    if (!flag("--apply")) break;
    if (plan.fills.length === 0) fail("a batch produced no hashes; stopping");
    const n = (await client.query("select public.sms_keyword_backfill_hashes($1::jsonb, $2, $3) as n", [JSON.stringify(plan.fills), plan.keyId, ranBy])).rows[0].n;
    if (n === 0) fail("a batch filled no rows; stopping");
    filled += n;
  }
  const counts = (await client.query("select public.sms_keyword_backfill_counts() as c")).rows[0].c;
  console.log(JSON.stringify({ mode: flag("--apply") ? "apply" : "dry-run", batch_rows_seen: seen, rows_filled: filled, database: counts }));
} finally {
  await client.end();
}
