#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const USAGE = [
  "Rehearse the texting release for the studio that already texts (docs/runbooks/sms-p0-activation.md section 9). Local stack only.",
  "",
  "  E2E_SUPABASE_URL=... HONE_LOCAL_DB_URL=... node scripts/rehearse-texting-continuity.mjs --today <dir> --out <dir> [--previous <dir>]",
  "",
  "--today is a checkout of the application that is live now; the new application is this checkout. --out is a new evidence folder.",
  "--previous is a checkout of the release just before this one, with the same migrations: the run ends by going back to it.",
  "The database starts with the migrations production has. The run applies the rest itself, in the order of the runbook: today's application",
  "before them, after the first eleven, after the next twenty and after the last four, then the new one, back, forward again with the runbook's recovery, then the failure drills and the US account present, on and failing. It stops at the first failure.",
].join("\n");

const NEW = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Constraint: the first release (#2776) applies these eleven and is live before the rest; the runbook and its receipt say the same.
export const FIRST_STEP = ["0409", "0410", "0423", "0426", "0427", "0428", "0449", "0458", "0650", "0730", "0731"];
// Constraint: applied last, in this order, with the reminder workers paused; the runbook and the receipt say the same.
export const WORKERS_PAUSED = ["0507", "0737", "0738", "0740"];

const STAGES = [
  ["1-today", "today"],
  ["1a-today-first-step", "today"],
  ["1b-today-workers-running", "today"],
  ["2-today-after-migrations", "today"],
  ["3-new", "new"],
  ["4-rolled-back", "today"],
  ["5-forward-again", "new"],
  ["6-failures", "new"],
  ["7-us-account-present", "new"],
  ["8-us-account-on", "new"],
  ["9-us-account-failing", "new"],
  ["10-back-to-previous", "previous"],
];

export function parseRehearsalArgs(argv, env) {
  if (argv.includes("--help")) return { help: true };
  const value = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const [today, out, previous] = [value("--today"), value("--out"), value("--previous")];
  if (!today || !path.isAbsolute(today)) return { error: "--today <absolute dir> is required" };
  if (!out || !path.isAbsolute(out)) return { error: "--out <absolute dir> is required" };
  if (argv.includes("--previous") && !path.isAbsolute(previous ?? "")) return { error: "--previous needs an <absolute dir>" };
  for (const name of ["E2E_SUPABASE_URL", "HONE_LOCAL_DB_URL"]) {
    if (!URL.canParse(env[name] ?? "")) return { error: `${name} is required: the isolated local stack` };
    if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(env[name]).hostname)) return { error: `${name} is not this machine: refused` };
  }
  return { today, out, ...(previous ? { previous } : {}) };
}

export function releaseMigrations(today, next) {
  const has = new Set(today.filter((name) => part(name) !== 0));
  const last = (name) => WORKERS_PAUSED.indexOf(name.slice(0, 4));
  return next.filter((name) => name.endsWith(".sql") && !has.has(name)).sort((a, b) => part(a) - part(b) || last(a) - last(b) || (a < b ? -1 : 1));
}

const part = (name) => (FIRST_STEP.includes(name.slice(0, 4)) ? 0 : WORKERS_PAUSED.includes(name.slice(0, 4)) ? 2 : 1);

// The one statement of 0410 that the runbook repeats right before the second step (section 1d).
export function stopCopy(sql) {
  const start = sql.indexOf("insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, message_sid, occurred_at)\nselect null");
  if (start < 0) throw new Error("0410 no longer holds the STOP copy");
  return sql.slice(start, sql.indexOf(";", start) + 1);
}

async function main() {
  const ask = parseRehearsalArgs(process.argv.slice(2), process.env);
  if (ask.help || ask.error) {
    (ask.error ? console.error : console.log)(ask.error ? `${ask.error}\n\n${USAGE}` : USAGE);
    return ask.error ? 1 : 0;
  }
  mkdirSync(ask.out, { recursive: false });
  const { default: pg } = await import("pg");
  const db = new pg.Client({ connectionString: process.env.HONE_LOCAL_DB_URL });
  await db.connect();
  const folder = (root) => readdirSync(path.join(root, "supabase/migrations"));
  const pending = releaseMigrations(folder(ask.today), folder(NEW));
  const applied = new Set((await db.query("select version from supabase_migrations.schema_migrations")).rows.map((r) => r.version));
  const early = pending.filter((name) => applied.has(name.split("_")[0]));
  if (pending.length === 0 || early.length > 0) {
    await db.end();
    throw new Error(`the database is not as production has it: ${early.length} of ${pending.length} release migrations are already applied`);
  }

  const summary = { migrations: [], stages: [] };
  const keep = () => writeFileSync(path.join(ask.out, "summary.json"), `${JSON.stringify(summary, null, 1)}\n`);
  const stage = ([name, release]) => {
    const started = Date.now();
    const r = spawnSync(path.join(NEW, "node_modules/.bin/vitest"), ["run", "--config", "vitest.rehearsal.config.ts"], {
      cwd: NEW,
      encoding: "utf8",
      maxBuffer: 1 << 26,
      env: { ...process.env, REHEARSAL_APP: { new: NEW, today: ask.today, previous: ask.previous }[release], REHEARSAL_STAGE: name, REHEARSAL_OUT: ask.out },
    });
    writeFileSync(path.join(ask.out, `${name}.log`), `${r.stdout}${r.stderr}`);
    summary.stages.push({ name, release, passed: r.status === 0, seconds: Math.round((Date.now() - started) / 1000) });
    keep();
    console.log(`${r.status === 0 ? "PASS" : "FAIL"} ${name}`);
    if (r.status !== 0) throw new Error(`stage ${name} failed; see ${path.join(ask.out, `${name}.log`)}`);
  };
  const migrate = async (names) => {
    for (const name of names) {
      const started = Date.now();
      await db.query(readFileSync(path.join(NEW, "supabase/migrations", name), "utf8"));
      const [, version, title] = /^(\d+)_(.*)\.sql$/.exec(name);
      await db.query("insert into supabase_migrations.schema_migrations (version, name) values ($1, $2)", [version, title]);
      summary.migrations.push({ name, ms: Date.now() - started });
      keep();
    }
    await db.query("notify pgrst, 'reload schema'");
    await new Promise((done) => setTimeout(done, 5000));
    console.log(`PASS ${names.length} migrations applied in order`);
  };

  try {
    stage(STAGES[0]);
    await migrate(pending.filter((name) => part(name) === 0));
    stage(STAGES[1]);
    const copy = stopCopy(readFileSync(path.join(NEW, "supabase/migrations/0410_sms_stop_start_ledger.sql"), "utf8"));
    summary.stop_copy = [(await db.query(copy)).rowCount, (await db.query(copy)).rowCount];
    if (summary.stop_copy.join() !== "1,0") throw new Error(`the repeated STOP copy added ${summary.stop_copy.join(" and then ")} rows, not 1 and then 0`);
    await migrate(pending.filter((name) => part(name) === 1));
    stage(STAGES[2]);
    await migrate(pending.filter((name) => part(name) === 2));
    for (const next of STAGES.slice(3)) if (next[1] !== "previous" || ask.previous) stage(next);
    console.log("PASS texting continuity rehearsal");
    return 0;
  } finally {
    await db.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main().catch((error) => {
    console.error(error.message);
    return 1;
  });
}
