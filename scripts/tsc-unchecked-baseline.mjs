import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const BASELINE_REL = "scripts/tsc-unchecked-baseline.json";
export const TSCONFIG_REL = "tsconfig.unchecked.json";

const ERROR_LINE = /^(.+?)\(\d+,\d+\): error (TS\d+):/;
const GENERATED = /^\.next\//;

const sortedObject = (entries) => Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

export function parseTscOutput(text) {
  const counts = new Map();
  const unparsed = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!/\berror TS\d+:/.test(raw) || /^\s/.test(raw)) continue;
    const match = ERROR_LINE.exec(raw);
    if (!match) {
      unparsed.push(raw);
      continue;
    }
    const file = match[1].replace(/\\/g, "/");
    if (GENERATED.test(file)) continue;
    const byCode = counts.get(file) ?? new Map();
    byCode.set(match[2], (byCode.get(match[2]) ?? 0) + 1);
    counts.set(file, byCode);
  }
  const record = sortedObject([...counts].map(([file, byCode]) => [file, sortedObject(byCode)]));
  return { record, unparsed };
}

export function compareBaseline(recorded, current) {
  const grew = [];
  const shrank = [];
  const files = new Set([...Object.keys(recorded), ...Object.keys(current)]);
  for (const file of [...files].sort()) {
    const codes = new Set([...Object.keys(recorded[file] ?? {}), ...Object.keys(current[file] ?? {})]);
    for (const code of [...codes].sort()) {
      const was = recorded[file]?.[code] ?? 0;
      const now = current[file]?.[code] ?? 0;
      if (now > was) grew.push({ file, code, recorded: was, now });
      if (now < was) shrank.push({ file, code, recorded: was, now });
    }
  }
  return { grew, shrank, ok: grew.length === 0 };
}

export function totals(record) {
  let errors = 0;
  let keys = 0;
  for (const byCode of Object.values(record)) {
    for (const n of Object.values(byCode)) {
      errors += n;
      keys += 1;
    }
  }
  return { errors, files: Object.keys(record).length, keys };
}

export const serializeBaseline = (record) => `${JSON.stringify(record, null, 2)}\n`;

function runTsc(buildInfo) {
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  const incremental = buildInfo ? ["--tsBuildInfoFile", buildInfo] : [];
  const args = [tsc, "--noEmit", "-p", TSCONFIG_REL, "--pretty", "false", ...incremental];
  const result = spawnSync(process.execPath, args, { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 256 << 20 });
  if (result.error) throw result.error;
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function main(argv) {
  const write = argv.includes("--write");
  const at = argv.indexOf("--buildinfo");
  const buildInfo = at >= 0 ? path.resolve(argv[at + 1]) : process.env.TSC_UNCHECKED_BUILDINFO || null;
  const { status, output } = runTsc(buildInfo);
  const { record, unparsed } = parseTscOutput(output);
  if (unparsed.length > 0 || (status !== 0 && Object.keys(record).length === 0)) {
    process.stderr.write(`tsc-unchecked-baseline: tsc output could not be attributed to a file:\n${unparsed.join("\n") || output}\n`);
    return 1;
  }
  const now = totals(record);
  const baselinePath = path.join(REPO_ROOT, BASELINE_REL);
  if (write) {
    writeFileSync(baselinePath, serializeBaseline(record));
    process.stdout.write(`tsc-unchecked-baseline: wrote ${BASELINE_REL} (${now.errors} errors, ${now.files} files, ${now.keys} file+code keys)\n`);
    return 0;
  }
  const { grew, shrank, ok } = compareBaseline(JSON.parse(readFileSync(baselinePath, "utf8")), record);
  for (const g of grew) {
    process.stderr.write(`  ${g.file} ${g.code}: ${g.recorded} recorded, ${g.now} now\n`);
  }
  if (!ok) {
    process.stderr.write(
      `tsc-unchecked-baseline: ${grew.length} file+code key(s) gained errors under noUncheckedIndexedAccess (listed above). ` +
        `Handle the possibly-undefined index result in the new code; do not add it to ${BASELINE_REL}.\n`,
    );
    return 1;
  }
  for (const s of shrank) {
    process.stdout.write(`  ${s.file} ${s.code}: ${s.recorded} recorded, ${s.now} now\n`);
  }
  if (shrank.length > 0) {
    process.stdout.write(
      `tsc-unchecked-baseline: ${shrank.length} key(s) shrank (listed above). Run \`npm run typecheck:unchecked -- --write\` and commit ${BASELINE_REL} to ratchet the record down.\n`,
    );
  }
  process.stdout.write(`tsc-unchecked-baseline: ok (${now.errors} errors, ${now.files} files, ${now.keys} file+code keys; none above the record)\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
