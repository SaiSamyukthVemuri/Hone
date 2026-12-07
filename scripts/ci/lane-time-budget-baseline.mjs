#!/usr/bin/env node
// Constraint: operator-side only (calls gh); refresh with --since <merge>, see CLAUDE.md CI time budgets.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BASELINE_PATH, LANES, compareLane, laneForArtifact, median, readLaneReports } from "./lane-time-budget.mjs";

const round = (s) => Math.round(s * 1000) / 1000;

/**
 * @param {Array<{ id: string, lanes: Record<string, Map<string, number>> }>} runs newest first
 * @returns {Record<string, { runs: string[], units: Record<string, number> }>}
 */
export function buildBaseline(runs, maxRuns) {
  const lanes = {};
  for (const lane of Object.keys(LANES)) {
    const carrying = runs.filter((r) => r.lanes[lane]).slice(0, maxRuns);
    if (carrying.length === 0) continue;
    const samples = new Map();
    for (const r of carrying) for (const [k, s] of r.lanes[lane]) samples.set(k, [...(samples.get(k) ?? []), s]);
    const units = Object.fromEntries([...samples.keys()].sort().map((k) => [k, round(median(samples.get(k)))]));
    lanes[lane] = { runs: carrying.map((r) => r.id), units };
  }
  return lanes;
}

export function replay(runs, maxRuns) {
  const rows = [];
  for (const lane of Object.keys(LANES)) {
    const carrying = runs.filter((r) => r.lanes[lane]).slice(0, maxRuns);
    if (carrying.length < 2) continue;
    for (const run of carrying) {
      const others = buildBaseline(carrying.filter((r) => r !== run), maxRuns)[lane];
      const result = compareLane(others.units, run.lanes[lane], LANES[lane]);
      rows.push({ lane, run: run.id, ...result });
    }
  }
  return rows;
}

export function readRunDir(runDir, id) {
  const lanes = {};
  for (const artifact of readdirSync(runDir).sort()) {
    const lane = laneForArtifact(artifact);
    const dir = path.join(runDir, artifact);
    if (!lane || !statSync(dir).isDirectory()) continue;
    const merged = (lanes[lane] ??= new Map());
    for (const [k, s] of readLaneReports(dir).units) merged.set(k, (merged.get(k) ?? 0) + s);
  }
  return { id, lanes };
}

const gh = (args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function isAncestor(since, sha) {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", since, sha], { stdio: "ignore" });
    return true;
  } catch (e) {
    if (e.status === 1) return false;
    throw new Error(`git cannot compare ${since} with ${sha}; run \`git fetch origin main\` first`);
  }
}

// Constraint: a main run that failed only on lane time budgets ran every test green, so it counts.
// Constraint: the JUnit upload runs always(), so a run with any other failed step is refused.
export const BUDGET_STEP = /^Lane time budget \(/;
// Constraint: the aggregator fails with its shards, so it counts only beside a budget-only shard.
export const BROWSER_AGGREGATOR = "browser e2e (local stack)";
export const BROWSER_SHARD = /^browser shard /;

/** @param {Array<{ name: string, conclusion: string | null, steps?: Array<{ name: string, conclusion: string | null }> }>} jobs */
export function failedOnlyOnBudget(jobs) {
  const ok = (c) => c === "success" || c === "skipped" || c === "neutral";
  const failedJobs = jobs.filter((j) => !ok(j.conclusion));
  const own = failedJobs.filter((j) => j.name !== BROWSER_AGGREGATOR);
  const budgetOnly = (j) => {
    const failed = (j.steps ?? []).filter((s) => !ok(s.conclusion));
    return j.conclusion === "failure" && failed.length > 0 && failed.every((s) => s.conclusion === "failure" && BUDGET_STEP.test(s.name));
  };
  if (own.length === 0 || !own.every(budgetOnly)) return false;
  return own.length === failedJobs.length || own.some((j) => BROWSER_SHARD.test(j.name));
}

function fetchRuns({ since, maxRuns, scan }) {
  const listed = JSON.parse(
    gh(["api", `repos/{owner}/{repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=completed&per_page=${scan}`]),
  ).workflow_runs;
  const work = mkdtempSync(path.join(tmpdir(), "lane-time-baseline-"));
  const runs = [];
  const counts = Object.fromEntries(Object.keys(LANES).map((l) => [l, 0]));
  try {
    for (const run of listed) {
      if (Object.values(counts).every((n) => n >= maxRuns)) break;
      if (since && !isAncestor(since, run.head_sha)) continue;
      let note = "";
      if (run.conclusion !== "success") {
        if (run.conclusion !== "failure") continue;
        const jobs = JSON.parse(gh(["api", `repos/{owner}/{repo}/actions/runs/${run.id}/jobs?per_page=100`])).jobs;
        if (!failedOnlyOnBudget(jobs)) continue;
        note = " (failed only on a lane time budget; every test step passed)";
      }
      const dir = path.join(work, String(run.id));
      try {
        gh(["run", "download", String(run.id), "--repo", repoSlug(), "--pattern", "junit-*", "--dir", dir]);
      } catch {
        continue;
      }
      const parsed = readRunDir(dir, String(run.id));
      for (const lane of Object.keys(parsed.lanes)) counts[lane]++;
      runs.push(parsed);
      console.error(`run ${run.id} (${run.head_sha.slice(0, 9)}): ${Object.keys(parsed.lanes).join(", ") || "no timing artifacts"}${note}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return runs;
}

let slug;
function repoSlug() {
  slug ??= gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]).trim();
  return slug;
}

function main(argv) {
  const opt = (flag) => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv[i + 1];
  };
  const since = opt("--since");
  const maxRuns = Number(opt("--runs") ?? 10);
  const out = opt("--out") ?? BASELINE_PATH;
  const from = opt("--from");
  const sinceSha = since ? execFileSync("git", ["rev-parse", "--verify", `${since}^{commit}`], { encoding: "utf8" }).trim() : null;
  const runs = from
    ? readdirSync(from)
        .filter((d) => /^\d+$/.test(d))
        .sort((a, b) => Number(b) - Number(a))
        .map((id) => readRunDir(path.join(from, id), id))
    : fetchRuns({ since: sinceSha, maxRuns, scan: Number(opt("--scan") ?? 60) });
  const lanes = buildBaseline(runs, maxRuns);
  const missing = Object.keys(LANES).filter((l) => !lanes[l]);
  if (missing.length) throw new Error(`no green run on main carried: ${missing.join(", ")}; widen --scan or --since`);
  const doc = { generatedAt: new Date().toISOString(), since: sinceSha, runsPerLane: maxRuns, lanes };
  writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`wrote ${path.relative(process.cwd(), out)}`);
  for (const [lane, b] of Object.entries(lanes)) console.log(`  ${lane}: ${b.runs.length} runs, ${Object.keys(b.units).length} units`);
  const rows = replay(runs, maxRuns);
  console.log("\nleave-one-out replay (each run against a baseline built from the others):");
  for (const r of rows) {
    const pct = r.ratio === null ? "n/a" : `${((r.ratio - 1) * 100).toFixed(1)}%`.padStart(6);
    const factors = r.measuredFactor === null ? "runner n/a  upper n/a" : `runner ${r.measuredFactor.toFixed(3)}  upper ${r.upperMeasuredFactor.toFixed(3)}`;
    console.log(`  ${r.lane.padEnd(15)} ${r.run}  ${factors}  ${pct}  excess ${r.excessSeconds.toFixed(1)}s  files over ${r.overUnits.length}  ${r.verdict}`);
  }
  const reds = rows.filter((r) => r.verdict !== "within-budget" && r.verdict !== "no-comparable-time");
  if (reds.length) console.log(`\nWARNING: ${reds.length} unchanged main runs would fail against their peers. Check runner noise before committing.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
