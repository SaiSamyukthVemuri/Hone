#!/usr/bin/env node
// HON-93 / 0423 -- the ONE-TIME operator backfill of the keyed phone hash onto sms_keyword_events rows written before the hash existed, and
// the verification pass that gates the (separate, later) contract migration that drops the plaintext column.
//
//   node scripts/sms-keyword-hash-backfill.mjs --self-check
//   node scripts/sms-keyword-hash-backfill.mjs --ran-by <name>            # dry run: counts only
//   node scripts/sms-keyword-hash-backfill.mjs --ran-by <name> --apply    # fills hashes, KEEPS the plaintext
//   node scripts/sms-keyword-hash-backfill.mjs --ran-by <name> --verify   # recompute every hash; prints the contract gate
//
// The database URL is a credential: it comes ONLY from the environment variable HONE_BACKFILL_DB_URL, never an argument (an argument lands in
// shell history and the process list). Set it for the one command (read -rs), then unset it; the script refuses a --db-url.
// RUN ONLY with Sam's per-change authorization for the target database. The key comes from SMS_PHONE_HASH_KEYS / SMS_PHONE_HASH_ACTIVE_KEY in
// the environment (never an argument, never printed). The plaintext numbers are read over the operator's own database connection: no database
// function returns them. Output is COUNTS ONLY: never a number, a hash or a key. It hashes through lib/sms/phone-hash-core.ts, the module the
// send path and the inbound route use. Idempotent and resumable: it only ever fills rows that have no hash.
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// The lib files import each other without an extension (the TypeScript convention). Node's type stripping needs the real file name.
registerHooks({
  resolve(specifier, context, nextResolve) {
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

// Before anything else, and without echoing the value: a credential on the command line is refused.
if (argv.some((a) => a === "--db-url" || a.startsWith("--db-url="))) {
  fail("refused: the database URL is never taken from the command line. Set HONE_BACKFILL_DB_URL in the environment for this one command (read -rs), then unset it.");
}

if (flag("--self-check")) {
  // Prints the hash of a fixed synthetic number so a test can compare it with the module the app imports.
  const r = core.ledgerPhoneArgs("+16475551234", process.env);
  if (!r.ok) fail(`keyring refused: ${r.reason}`);
  console.log(JSON.stringify({ prefix: core.PHONE_HASH_DOMAIN, hashes: r.args.p_phone_hashes, active: r.args.p_active_key_id }));
  process.exit(0);
}

const dbUrl = process.env.HONE_BACKFILL_DB_URL;
const ranBy = value("--ran-by");
if (!dbUrl) fail("HONE_BACKFILL_DB_URL is required");
if (!ranBy || ranBy.length > 80) fail("--ran-by <name> is required (1 to 80 characters): it is recorded with the run");
// An operator's shell never sets VERCEL_ENV, so the published-test-key refusal would never fire here. Every mode except --self-check runs against a
// real database, so the keyring is evaluated AS production: a published synthetic key is refused (and --verify can never "pass" under one).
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
           from public.sms_keyword_events where phone_e164 is not null order by id`,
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
    if (!flag("--apply")) break; // dry run: one batch is enough to prove the plan works; counts below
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
