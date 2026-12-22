#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const USAGE = [
  "Rehearse the texting release for the studio that already texts (docs/runbooks/sms-p0-activation.md section 9). Local stack only.",
  "",
  "  E2E_SUPABASE_URL=... HONE_LOCAL_DB_URL=... node scripts/rehearse-texting-continuity.mjs --today <dir> --out <dir>",
  "",
  "--today is a checkout of the application that is live now; the new application is this checkout. --out is a new evidence folder.",
  "The database starts with the migrations production has. The run applies the rest itself: today's application before and after the",
  "migrations, the new one, back, forward again with the runbook's recovery, then the failure drills. It stops at the first failure.",
].join("\n");

const NEW = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STAGES = [
  ["1-today", "today"],
  ["2-today-after-migrations", "today"],
  ["3-new", "new"],
  ["4-rolled-back", "today"],
  ["5-forward-again", "new"],
  ["6-failures", "new"],
];

export function parseRehearsalArgs(argv, env) {
  if (argv.includes("--help")) return { help: true };
  const value = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const [today, out] = [value("--today"), value("--out")];
  if (!today || !path.isAbsolute(today)) return { error: "--today <absolute dir> is required" };
  if (!out || !path.isAbsolute(out)) return { error: "--out <absolute dir> is required" };
  for (const name of ["E2E_SUPABASE_URL", "HONE_LOCAL_DB_URL"]) {
    if (!URL.canParse(env[name] ?? "")) return { error: `${name} is required: the isolated local stack` };
    if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(env[name]).hostname)) return { error: `${name} is not this machine: refused` };
  }
  return { today, out };
}

export function releaseMigrations(today, next) {
  const has = new Set(today);
  return next.filter((name) => name.endsWith(".sql") && !has.has(name)).sort();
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
      env: { ...process.env, REHEARSAL_APP: release === "new" ? NEW : ask.today, REHEARSAL_STAGE: name, REHEARSAL_OUT: ask.out },
    });
    writeFileSync(path.join(ask.out, `${name}.log`), `${r.stdout}${r.stderr}`);
    summary.stages.push({ name, release, passed: r.status === 0, seconds: Math.round((Date.now() - started) / 1000) });
    keep();
    console.log(`${r.status === 0 ? "PASS" : "FAIL"} ${name}`);
    if (r.status !== 0) throw new Error(`stage ${name} failed; see ${path.join(ask.out, `${name}.log`)}`);
  };
  const migrate = async () => {
    for (const name of pending) {
      const started = Date.now();
      await db.query(readFileSync(path.join(NEW, "supabase/migrations", name), "utf8"));
      const [, version, title] = /^(\d+)_(.*)\.sql$/.exec(name);
      await db.query("insert into supabase_migrations.schema_migrations (version, name) values ($1, $2)", [version, title]);
      summary.migrations.push({ name, ms: Date.now() - started });
      keep();
    }
    await db.query("notify pgrst, 'reload schema'");
    await new Promise((done) => setTimeout(done, 5000));
    console.log(`PASS ${pending.length} migrations applied in order`);
  };

  try {
    stage(STAGES[0]);
    await migrate();
    for (const next of STAGES.slice(1)) stage(next);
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
