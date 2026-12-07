#!/usr/bin/env node
// Constraint: CI runs this on the JUnit its job already wrote, so it reads local files only and never times setup.
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BASELINE_PATH = fileURLToPath(new URL("./lane-time-baseline.json", import.meta.url));

// Constraint: runners moved unchanged lanes 0.84-1.50x (Dec 2026); the median per-unit ratio is divided out.
export const POLICY = Object.freeze({
  threshold: 0.2,
  floorSeconds: 1,
  minFactorKeys: 10,
  factorBand: Object.freeze([0.9, 1.5]),
});

// Constraint: a retried Playwright test's JUnit time sums both attempts, so only Vitest files are judged alone.
// Constraint: only the browser lane's specs vary by PR; elsewhere a run matching no baselined unit is a broken key.
export const LANES = Object.freeze({
  unit: { artifact: /^junit-vitest-unit$/, minDeltaSeconds: 30, unitMinDeltaSeconds: 5, selectsPerPr: false },
  db: { artifact: /^junit-vitest-db$/, minDeltaSeconds: 30, unitMinDeltaSeconds: 5, selectsPerPr: false },
  browser: { artifact: /^junit-playwright-shard-\d+$/, minDeltaSeconds: 30, unitMinDeltaSeconds: null, selectsPerPr: true },
  payment: { artifact: /^junit-playwright-payment$/, minDeltaSeconds: 30, unitMinDeltaSeconds: null, selectsPerPr: false },
  mobile: { artifact: /^junit-playwright-mobile$/, minDeltaSeconds: 15, unitMinDeltaSeconds: null, selectsPerPr: false },
  google: { artifact: /^junit-playwright-google$/, minDeltaSeconds: 15, unitMinDeltaSeconds: null, selectsPerPr: false },
  "storage-photos": { artifact: /^junit-playwright-storage-photos$/, minDeltaSeconds: 15, unitMinDeltaSeconds: null, selectsPerPr: false },
  webkit: { artifact: /^junit-playwright-webkit$/, minDeltaSeconds: 15, unitMinDeltaSeconds: null, selectsPerPr: false },
});

export function laneForArtifact(name) {
  return Object.keys(LANES).find((lane) => LANES[lane].artifact.test(name)) ?? null;
}

const ENTITIES = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|quot|apos|amp);/gi, (_, e) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e],
  );
const attributes = (s) => Object.fromEntries([...s.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], decode(m[2])]));
const ATTRS = String.raw`((?:\s+[\w:-]+="[^"]*")*)\s*`;

function seconds(raw, where) {
  const n = Number(raw);
  if (raw === undefined || raw.trim() === "" || !Number.isFinite(n) || n < 0) {
    throw new Error(`${where}: time="${raw}" is not a finite, non-negative number`);
  }
  return n;
}

// Constraint: Playwright splits files across shards and passes, so its unit is the test; Vitest's is the file.
/** @returns {{ units: Map<string, number>, testcases: number, skipped: number }} */
export function parseJUnit(xml, source = "report") {
  const root = xml.match(new RegExp(`<testsuites\\b${ATTRS}/?>`));
  if (!root) throw new Error(`${source}: no <testsuites> root; not a JUnit report`);
  const vitest = attributes(root[1]).name === "vitest tests";
  const units = new Map();
  const add = (key, s) => units.set(key, (units.get(key) ?? 0) + s);
  let testcases = 0;
  let skipped = 0;
  if (vitest) {
    for (const m of xml.matchAll(new RegExp(`<testsuite\\b${ATTRS}/?>`, "g"))) {
      const a = attributes(m[1]);
      add(a.name, seconds(a.time, `${source}: testsuite "${a.name}"`));
    }
    testcases = [...xml.matchAll(/<testcase\b/g)].length;
    return { units, testcases, skipped };
  }
  for (const m of xml.matchAll(new RegExp(`<testcase\\b${ATTRS}(?:/>|>([\\s\\S]*?)</testcase>)`, "g"))) {
    const a = attributes(m[1]);
    testcases++;
    if (a.time === undefined) {
      if (!/<skipped\b/.test(m[2] ?? "")) throw new Error(`${source}: testcase "${a.name}" has no time and is not skipped`);
      skipped++;
      continue;
    }
    add(`${a.classname} › ${a.name}`, seconds(a.time, `${source}: testcase "${a.name}"`));
  }
  return { units, testcases, skipped };
}

export function readLaneReports(dir) {
  if (!existsSync(dir)) throw new Error(`no JUnit report directory at ${dir}`);
  const files = readdirSync(dir).filter((f) => f.endsWith(".xml")).sort();
  if (files.length === 0) throw new Error(`no JUnit report (*.xml) in ${dir}`);
  const units = new Map();
  let testcases = 0;
  let skipped = 0;
  for (const f of files) {
    const r = parseJUnit(readFileSync(path.join(dir, f), "utf8"), f);
    for (const [k, s] of r.units) units.set(k, (units.get(k) ?? 0) + s);
    testcases += r.testcases;
    skipped += r.skipped;
  }
  if (testcases === 0 || units.size === 0) throw new Error(`the JUnit reports in ${dir} hold no timed tests (${files.join(", ")})`);
  return { files, units, testcases, skipped };
}

export const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * @param {Record<string, number>} baseline seconds per unit
 * @param {Map<string, number>} current seconds per unit
 * @param {{ minDeltaSeconds: number, unitMinDeltaSeconds: number | null, selectsPerPr: boolean }} lane
 */
export function compareLane(baseline, current, lane, policy = POLICY) {
  const matched = [];
  const unbaselined = [];
  let baseSeconds = 0;
  let currentSeconds = 0;
  for (const [key, cur] of current) {
    const base = baseline[key];
    if (base === undefined) {
      unbaselined.push({ key, cur });
      continue;
    }
    matched.push({ key, base, cur });
    baseSeconds += base;
    currentSeconds += cur;
  }
  const ratios = matched.filter((m) => m.base >= policy.floorSeconds).map((m) => m.cur / m.base);
  const measuredFactor = ratios.length >= policy.minFactorKeys ? median(ratios) : null;
  const [lo, hi] = policy.factorBand;
  const factor = measuredFactor === null ? hi : Math.min(hi, Math.max(lo, measuredFactor));
  const expectedSeconds = baseSeconds * factor;
  const excessSeconds = currentSeconds - expectedSeconds;
  const ratio = baseSeconds > 0 ? currentSeconds / expectedSeconds : null;
  const byExcess = matched.map((m) => ({ ...m, excess: m.cur - m.base * factor })).sort((a, b) => b.excess - a.excess);
  const overUnits =
    lane.unitMinDeltaSeconds === null
      ? []
      : byExcess.filter((m) => m.cur > m.base * factor * (1 + policy.threshold) && m.excess >= lane.unitMinDeltaSeconds);
  const facts = {
    matched: matched.length,
    minDeltaSeconds: lane.minDeltaSeconds,
    unitMinDeltaSeconds: lane.unitMinDeltaSeconds,
    unbaselined,
    baseSeconds,
    currentSeconds,
    factorKeys: ratios.length,
    measuredFactor,
    factor,
    expectedSeconds,
    excessSeconds,
    ratio,
    overUnits,
    worst: byExcess.slice(0, 10),
  };
  if (![baseSeconds, currentSeconds, factor, excessSeconds].every(Number.isFinite) || (ratio !== null && !Number.isFinite(ratio))) {
    return { verdict: "invalid", ...facts };
  }
  if (ratio === null) return { verdict: lane.selectsPerPr ? "no-comparable-time" : "unmatched", ...facts };
  const laneOver = ratio > 1 + policy.threshold && excessSeconds >= lane.minDeltaSeconds;
  return { verdict: laneOver || overUnits.length > 0 ? "over-budget" : "within-budget", ...facts };
}

const fmt = (s) => `${s.toFixed(1)}s`;

export function describe(laneName, result, policy = POLICY) {
  const lines = [];
  const pct = result.ratio === null ? "n/a" : `${((result.ratio - 1) * 100).toFixed(1)}%`;
  lines.push(`lane time budget [${laneName}]: ${result.verdict.toUpperCase()}`);
  lines.push(
    `  ${result.matched} baselined units: ${fmt(result.currentSeconds)} now vs ${fmt(result.baseSeconds)} baseline` +
      ` x runner factor ${result.factor.toFixed(3)} (${result.measuredFactor === null ? "not measurable" : `measured ${result.measuredFactor.toFixed(3)}`} over ${result.factorKeys} units >= ${policy.floorSeconds}s, band ${policy.factorBand.join("-")})` +
      ` = ${fmt(result.expectedSeconds)} expected; ${pct} (limit +${policy.threshold * 100}% and +${result.minDeltaSeconds}s), excess ${fmt(result.excessSeconds)}`,
  );
  if (result.overUnits.length) {
    lines.push(`  ${result.overUnits.length} files over +${policy.threshold * 100}% and +${result.unitMinDeltaSeconds}s on their own:`);
    for (const u of result.overUnits) lines.push(`    ${fmt(u.excess).padStart(8)}  ${fmt(u.cur)} vs ${fmt(u.base)} x ${result.factor.toFixed(3)}  ${u.key}`);
  }
  if (result.worst.length) {
    lines.push("  largest excess over the runner-adjusted baseline:");
    for (const w of result.worst.slice(0, 10)) lines.push(`    ${fmt(w.excess).padStart(8)}  ${fmt(w.cur)} vs ${fmt(w.base)}  ${w.key}`);
  }
  if (result.unbaselined.length) {
    const total = result.unbaselined.reduce((a, u) => a + u.cur, 0);
    lines.push(`  ${result.unbaselined.length} units have no baseline (${fmt(total)}), so they are outside the comparison:`);
    for (const u of [...result.unbaselined].sort((a, b) => b.cur - a.cur).slice(0, 10)) lines.push(`    ${fmt(u.cur).padStart(8)}  ${u.key}`);
  }
  if (result.verdict === "no-comparable-time") lines.push("  nothing that ran has a baseline yet; refresh the baseline once these tests are on main.");
  if (result.verdict === "unmatched") {
    lines.push("  This lane runs a fixed set, yet no unit matches the baseline: the JUnit key format or the baseline is wrong. Regenerate it.");
  }
  if (result.verdict === "over-budget") {
    lines.push(
      "  This lane's tests take more than the budget allows. Make them faster. When the slowdown is intended, set each" +
        " unit's entry in scripts/ci/lane-time-baseline.json to its seconds now, shown above, in this PR.",
    );
  }
  return lines.join("\n");
}

export function loadBaseline(file = BASELINE_PATH) {
  const doc = JSON.parse(readFileSync(file, "utf8"));
  if (!doc || typeof doc.lanes !== "object") throw new Error(`${file}: no "lanes" object`);
  return doc;
}

export function main(argv, { log = console.log, error = console.error, summaryFile = process.env.GITHUB_STEP_SUMMARY } = {}) {
  const args = [...argv];
  const take = (flag) => {
    const i = args.indexOf(flag);
    if (i === -1) return undefined;
    const [, v] = args.splice(i, 2);
    return v;
  };
  const laneName = take("--lane");
  const baselineFile = take("--baseline") ?? BASELINE_PATH;
  const [dir] = args;
  if (!laneName || !dir || args.length !== 1) {
    error("usage: lane-time-budget.mjs --lane <lane> [--baseline <file>] <junit-dir>");
    return 2;
  }
  const lane = LANES[laneName];
  if (!lane) {
    error(`unknown lane "${laneName}"; known: ${Object.keys(LANES).join(", ")}`);
    return 2;
  }
  let message;
  let code;
  try {
    const baseline = loadBaseline(baselineFile).lanes[laneName];
    if (!baseline?.units) throw new Error(`${baselineFile} has no baseline for lane "${laneName}"`);
    const report = readLaneReports(dir);
    const result = compareLane(baseline.units, report.units, lane);
    message = `${describe(laneName, result)}\n  read ${report.files.join(", ")}: ${report.testcases} testcases, ${report.skipped} skipped`;
    code = result.verdict === "within-budget" || result.verdict === "no-comparable-time" ? 0 : 1;
  } catch (e) {
    message = `lane time budget [${laneName}]: FAILED to measure: ${e.message}`;
    code = 1;
  }
  (code === 0 ? log : error)(message);
  if (summaryFile) appendFileSync(summaryFile, `\n\`\`\`\n${message}\n\`\`\`\n`);
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
