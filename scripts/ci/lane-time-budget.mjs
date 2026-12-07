#!/usr/bin/env node
// Constraint: CI runs this on the JUnit its job already wrote, so it reads local files only and never times setup.
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BASELINE_PATH = fileURLToPath(new URL("./lane-time-baseline.json", import.meta.url));

// Constraint: runners put lanes at 0.59-1.76x baseline (median, Dec 2026); per-unit ratios divide it out.
// Constraint: a median above the band is not judged; capped, an unchanged 1.76x shard neared a red.
// Constraint: the upper quartile is never capped (a cap only lowers the bar) nor a reason to skip.
// Constraint: a reading below the band is judged at its floor, which can only raise the expected time.
// Constraint: the lane total uses the median ratio; the upper quartile alone hid +30-100% slowdowns.
// Constraint: files use the upper quartile, since sped-up files drag the median down (PR #2107 review).
// Constraint: a lane total also fails only above the upper quartile, for the same speed-up reason.
// Constraint: a lane at or under its baseline in raw seconds is never over budget (PR #2107 review).
// Constraint: an unmeasured runner leaves a lane above the band unjudged, as it reads as a slow runner.
// Constraint: one Playwright test moved up to 38 s in green Dec 2026 runs; a small lane needs 40 s.
export const POLICY = Object.freeze({
  threshold: 0.2,
  floorSeconds: 1,
  minFactorKeys: 10,
  runnerQuantile: 0.5,
  upperQuantile: 0.75,
  factorBand: Object.freeze([0.9, 1.5]),
  smallLaneSeconds: 120,
  smallLaneMinDeltaSeconds: 40,
});

// Constraint: Playwright tests are judged as a lane total only; one test moved 61 s between green runs.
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
/** @returns {{ units: Map<string, number>, testcases: number, skipped: number, failures: number }} failures counts <failure> and <error>, not a retried test's <flakyFailure> */
export function parseJUnit(xml, source = "report") {
  const root = xml.match(new RegExp(`<testsuites\\b${ATTRS}/?>`));
  if (!root) throw new Error(`${source}: no <testsuites> root; not a JUnit report`);
  const vitest = attributes(root[1]).name === "vitest tests";
  const units = new Map();
  const add = (key, s) => units.set(key, (units.get(key) ?? 0) + s);
  let testcases = 0;
  let skipped = 0;
  const failures = (xml.match(/<(?:failure|error)\b/g) ?? []).length;
  if (vitest) {
    for (const m of xml.matchAll(new RegExp(`<testsuite\\b${ATTRS}/?>`, "g"))) {
      const a = attributes(m[1]);
      add(a.name, seconds(a.time, `${source}: testsuite "${a.name}"`));
    }
    testcases = [...xml.matchAll(/<testcase\b/g)].length;
    return { units, testcases, skipped, failures };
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
  return { units, testcases, skipped, failures };
}

export function readLaneReports(dir) {
  if (!existsSync(dir)) throw new Error(`no JUnit report directory at ${dir}`);
  const files = readdirSync(dir).filter((f) => f.endsWith(".xml")).sort();
  if (files.length === 0) throw new Error(`no JUnit report (*.xml) in ${dir}`);
  const units = new Map();
  let testcases = 0;
  let skipped = 0;
  let failures = 0;
  for (const f of files) {
    const r = parseJUnit(readFileSync(path.join(dir, f), "utf8"), f);
    for (const [k, s] of r.units) units.set(k, (units.get(k) ?? 0) + s);
    testcases += r.testcases;
    skipped += r.skipped;
    failures += r.failures;
  }
  if (testcases === 0 || units.size === 0) throw new Error(`the JUnit reports in ${dir} hold no timed tests (${files.join(", ")})`);
  return { files, units, testcases, skipped, failures };
}

/**
 * @param {number[]} values
 * @param {number} q linear interpolation between the nearest ranks (numpy's default), so 0.5 is the median
 * @returns {number}
 */
export const quantile = (values, q) => {
  const s = [...values].sort((a, b) => a - b);
  const at = (s.length - 1) * q;
  const lo = Math.floor(at);
  return lo + 1 < s.length ? s[lo] + (s[lo + 1] - s[lo]) * (at - lo) : s[lo];
};
export const median = (values) => quantile(values, 0.5);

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
  const measure = (q) => (ratios.length >= policy.minFactorKeys ? quantile(ratios, q) : null);
  const [lo, hi] = policy.factorBand;
  const clamp = (f) => (f === null ? hi : Math.min(hi, Math.max(lo, f)));
  const measuredFactor = measure(policy.runnerQuantile);
  const factor = clamp(measuredFactor);
  const upperMeasuredFactor = measure(policy.upperQuantile);
  const upperFactor = upperMeasuredFactor === null ? hi : Math.max(lo, upperMeasuredFactor);
  const minDeltaSeconds = baseSeconds < policy.smallLaneSeconds ? Math.max(lane.minDeltaSeconds, policy.smallLaneMinDeltaSeconds) : lane.minDeltaSeconds;
  const netFaster = baseSeconds > 0 && currentSeconds <= baseSeconds;
  const rawRatio = baseSeconds > 0 ? currentSeconds / baseSeconds : null;
  const expectedSeconds = baseSeconds * factor;
  const upperExpectedSeconds = baseSeconds * upperFactor;
  const excessSeconds = currentSeconds - expectedSeconds;
  const ratio = baseSeconds > 0 ? currentSeconds / expectedSeconds : null;
  const against = (f) => matched.map((m) => ({ ...m, excess: m.cur - m.base * f, normalised: m.cur / f })).sort((a, b) => b.excess - a.excess);
  const byExcess = against(factor);
  const overUnits =
    lane.unitMinDeltaSeconds === null || netFaster
      ? []
      : against(upperFactor).filter((m) => m.cur > m.base * upperFactor * (1 + policy.threshold) && m.excess >= lane.unitMinDeltaSeconds);
  const laneOver =
    !netFaster && ratio !== null && ratio > 1 + policy.threshold && excessSeconds >= minDeltaSeconds && currentSeconds > upperExpectedSeconds;
  const runnerOutOfBand = measuredFactor !== null && measuredFactor > hi;
  const runnerUnreadable = measuredFactor === null && rawRatio !== null && rawRatio > hi;
  const facts = {
    matched: matched.length,
    minDeltaSeconds,
    unitMinDeltaSeconds: lane.unitMinDeltaSeconds,
    unbaselined,
    baseSeconds,
    currentSeconds,
    factorKeys: ratios.length,
    measuredFactor,
    factor,
    upperMeasuredFactor,
    upperFactor,
    expectedSeconds,
    upperExpectedSeconds,
    excessSeconds,
    ratio,
    rawRatio,
    netFaster,
    laneOver,
    overUnits,
    worst: byExcess.slice(0, 10),
  };
  if (![baseSeconds, currentSeconds, factor, upperFactor, excessSeconds].every(Number.isFinite) || (ratio !== null && !Number.isFinite(ratio))) {
    return { verdict: "invalid", ...facts };
  }
  if (ratio === null) return { verdict: lane.selectsPerPr ? "no-comparable-time" : "unmatched", ...facts };
  if (runnerOutOfBand) return { verdict: "runner-too-slow", ...facts };
  if (runnerUnreadable) return { verdict: "not-judged", ...facts };
  return { verdict: laneOver || overUnits.length > 0 ? "over-budget" : "within-budget", ...facts };
}

const fmt = (s) => `${s.toFixed(1)}s`;

export function describe(laneName, result, policy = POLICY) {
  const lines = [];
  const pct = result.ratio === null ? "n/a" : `${((result.ratio - 1) * 100).toFixed(1)}%`;
  const limit = `+${policy.threshold * 100}%`;
  lines.push(`lane time budget [${laneName}]: ${result.verdict.toUpperCase()}`);
  if (result.verdict === "runner-too-slow") {
    lines.push(
      `  runner too slow to judge: factor ${result.measuredFactor.toFixed(3)} (median ratio), upper quartile ${result.upperMeasuredFactor.toFixed(3)}, over ${result.factorKeys} units >= ${policy.floorSeconds}s.` +
        ` Above ${policy.factorBand[1]} an unchanged lane cannot be told from a slowed one, so this run is not judged and the step passes.`,
    );
    lines.push(`  lane: ${fmt(result.currentSeconds)} now over ${result.matched} baselined units vs ${fmt(result.baseSeconds)} baseline.`);
    return lines.join("\n");
  }
  if (result.verdict === "not-judged") {
    lines.push(
      `  runner not measured: only ${result.factorKeys} baselined units take >= ${policy.floorSeconds}s, fewer than the ${policy.minFactorKeys} needed, and the lane reads ${result.rawRatio.toFixed(3)}x its baseline.` +
        ` Above ${policy.factorBand[1]}x a slow runner cannot be told from a slowed lane, so this run is not judged and the step passes.`,
    );
    lines.push(`  lane: ${fmt(result.currentSeconds)} now over ${result.matched} baselined units vs ${fmt(result.baseSeconds)} baseline.`);
    return lines.join("\n");
  }
  lines.push(
    result.measuredFactor === null
      ? `  runner factor ${result.factor.toFixed(3)}, assumed: only ${result.factorKeys} baselined units take >= ${policy.floorSeconds}s, fewer than the ${policy.minFactorKeys} needed to measure it, so the slowest runner in the band ${policy.factorBand.join("-")} is assumed; the lane total can then fail only above ${policy.factorBand[1]}x its baseline, which is not judged, so this reading is a notice`
      : `  runner factor ${result.factor.toFixed(3)} (median ratio ${result.measuredFactor.toFixed(3)}) and upper-quartile factor ${result.upperFactor.toFixed(3)} (${result.upperMeasuredFactor.toFixed(3)}), over ${result.factorKeys} units >= ${policy.floorSeconds}s; the runner factor is kept within ${policy.factorBand.join("-")}, the upper quartile only floored at ${policy.factorBand[0]}`,
  );
  lines.push(
    `  lane: ${fmt(result.currentSeconds)} now over ${result.matched} baselined units vs ${fmt(result.baseSeconds)} baseline x ${result.factor.toFixed(3)} = ${fmt(result.expectedSeconds)}: ${pct}, excess ${fmt(result.excessSeconds)}.` +
      ` Fails above ${limit} and +${result.minDeltaSeconds}s while also above ${fmt(result.baseSeconds)} x ${result.upperFactor.toFixed(3)} = ${fmt(result.upperExpectedSeconds)}${result.laneOver ? ": OVER" : ""}`,
  );
  if (result.netFaster) {
    lines.push(`  the lane is at or under its baseline in raw seconds (${fmt(result.currentSeconds)} <= ${fmt(result.baseSeconds)}), so nothing in it is over budget, whatever the factors read`);
  }
  if (result.measuredFactor !== null && result.measuredFactor < policy.factorBand[0]) {
    lines.push(`  runner faster than the band: judged at its floor ${policy.factorBand[0]}, which is lenient, never stricter`);
  }
  if (result.unitMinDeltaSeconds !== null) {
    lines.push(`  each file fails above ${limit} and +${result.unitMinDeltaSeconds}s over its baseline x ${result.upperFactor.toFixed(3)}: ${result.overUnits.length} over`);
    for (const u of result.overUnits) lines.push(`    ${fmt(u.excess).padStart(8)}  ${fmt(u.cur)} vs ${fmt(u.base)} x ${result.upperFactor.toFixed(3)}  set to ${fmt(u.normalised)}  ${u.key}`);
    if (result.overUnits.length) lines.push(`    "set to" is the seconds now / ${result.upperFactor.toFixed(3)}, the factor the file rule applied`);
  }
  if (result.worst.length) {
    lines.push(`  largest excess over baseline x ${result.factor.toFixed(3)}; "set to" is the seconds now / ${result.factor.toFixed(3)}, the factor the lane rule applied:`);
    for (const w of result.worst.slice(0, 10)) lines.push(`    ${fmt(w.excess).padStart(8)}  ${fmt(w.cur)} vs ${fmt(w.base)}  set to ${fmt(w.normalised)}  ${w.key}`);
  }
  if (result.unbaselined.length) {
    const total = result.unbaselined.reduce((a, u) => a + u.cur, 0);
    lines.push(`  ${result.unbaselined.length} units have no baseline (${fmt(total)}), so they are outside the comparison:`);
    for (const u of [...result.unbaselined].sort((a, b) => b.cur - a.cur).slice(0, 10)) lines.push(`    ${fmt(u.cur).padStart(8)}  ${u.key}`);
  }
  if (result.verdict === "no-comparable-time") lines.push("  nothing that ran has a baseline yet; refresh the baseline once these tests are on main.");
  if (result.verdict === "unmatched") {
    lines.push(
      "  This lane runs a fixed set, yet no unit matches the baseline: the JUnit key format or the baseline keys are wrong." +
        " Before merge the fix is a hand edit: rename this lane's keys in scripts/ci/lane-time-baseline.json to the units above, in this PR." +
        " The generator reads green main runs only, so it can refresh the lane only after merge.",
    );
  }
  if (result.verdict === "over-budget") {
    lines.push(
      `  ${result.laneOver ? "The lane total is over budget. " : ""}${result.overUnits.length ? `${result.overUnits.length} files are over budget on their own. ` : ""}` +
        "Make them faster. When the slowdown is intended, set each slowed unit's entry in scripts/ci/lane-time-baseline.json" +
        " to its \"set to\" seconds above, in this PR.",
    );
  }
  return lines.join("\n");
}

export const PASSING_VERDICTS = new Set(["within-budget", "no-comparable-time", "runner-too-slow", "not-judged"]);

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
    code = PASSING_VERDICTS.has(result.verdict) ? 0 : 1;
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
