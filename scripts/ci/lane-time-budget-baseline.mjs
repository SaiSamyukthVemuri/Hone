#!/usr/bin/env node
// Constraint: operator-side only (calls gh); refresh with --since <merge>, see CLAUDE.md CI time budgets.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BASELINE_PATH, LANES, PASSING_VERDICTS, compareLane, laneForArtifact, median, readLaneReports } from "./lane-time-budget.mjs";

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

// Constraint: CI judges each browser shard on its own JUnit, so the replay does too.
export function replay(runs, maxRuns) {
  const rows = [];
  for (const lane of Object.keys(LANES)) {
    const carrying = runs.filter((r) => r.lanes[lane]).slice(0, maxRuns);
    if (carrying.length < 2) continue;
    for (const run of carrying) {
      const others = buildBaseline(carrying.filter((r) => r !== run), maxRuns)[lane];
      const readings = Object.entries(run.artifacts ?? { [lane]: { lane, units: run.lanes[lane] } }).filter(([, a]) => a.lane === lane);
      for (const [artifact, a] of readings) rows.push({ lane, artifact, run: run.id, ...compareLane(others.units, a.units, LANES[lane]) });
    }
  }
  return rows;
}

// Constraint: the job that ran each lane's tests, as ci.yml names it; unit tests run in validate.
export const ARTIFACT_JOBS = Object.freeze([
  [/^junit-vitest-unit$/, () => /^typecheck \/ lint \/ build \/ test \/ safety gates$/],
  [/^junit-vitest-db$/, () => /^db integration \(/],
  [/^junit-playwright-shard-(\d+)$/, (m) => new RegExp(`^browser shard ${m[1]} \\(`)],
  [/^junit-playwright-payment$/, () => /^payment browser e2e \(/],
  [/^junit-playwright-mobile$/, () => /^mobile completion e2e \(/],
  [/^junit-playwright-google$/, () => /^google browser e2e \(/],
  [/^junit-playwright-storage-photos$/, () => /^storage photos \(/],
  [/^junit-playwright-webkit$/, () => /^webkit time inputs \(/],
]);

/** @param {Array<{ name: string, conclusion: string | null }>} jobs */
export function jobForArtifact(artifact, jobs) {
  for (const [pattern, job] of ARTIFACT_JOBS) {
    const m = artifact.match(pattern);
    if (m) return jobs.find((j) => job(m).test(j.name)) ?? null;
  }
  return null;
}

// Constraint: a lane counts whatever other jobs did, once its job ended and its JUnit has no failure.
/**
 * @param {{ conclusion: string | null } | null | undefined} job undefined when the run's jobs are not known
 * @param {{ failures: number }} report
 * @returns {string | null} why the reading is refused, or null when it counts
 */
export function refuseReading(job, report) {
  if (job === null) return "no job in the run produced it";
  if (job !== undefined && job.conclusion !== "success" && job.conclusion !== "failure") return `its job ended ${job.conclusion}`;
  if (report.failures > 0) return `its JUnit records ${report.failures} failed tests`;
  return null;
}

export function readRunDir(runDir, id) {
  const jobsFile = path.join(runDir, "jobs.json");
  const jobs = existsSync(jobsFile) ? JSON.parse(readFileSync(jobsFile, "utf8")).jobs : undefined;
  const lanes = {};
  const artifacts = {};
  const refused = [];
  for (const artifact of readdirSync(runDir).sort()) {
    const lane = laneForArtifact(artifact);
    const dir = path.join(runDir, artifact);
    if (!lane || !statSync(dir).isDirectory()) continue;
    let report;
    try {
      report = readLaneReports(dir);
    } catch (e) {
      refused.push({ artifact, why: e.message });
      continue;
    }
    const why = refuseReading(jobs && jobForArtifact(artifact, jobs), report);
    if (why) {
      refused.push({ artifact, why });
      continue;
    }
    artifacts[artifact] = { lane, units: report.units };
    const merged = (lanes[lane] ??= new Map());
    for (const [k, s] of report.units) merged.set(k, (merged.get(k) ?? 0) + s);
  }
  return { id, lanes, artifacts, refused };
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
      const dir = path.join(work, String(run.id));
      try {
        gh(["run", "download", String(run.id), "--repo", repoSlug(), "--pattern", "junit-*", "--dir", dir]);
      } catch {
        continue;
      }
      writeFileSync(path.join(dir, "jobs.json"), gh(["api", `repos/{owner}/{repo}/actions/runs/${run.id}/jobs?per_page=100&filter=latest`]));
      const parsed = readRunDir(dir, String(run.id));
      for (const lane of Object.keys(parsed.lanes)) counts[lane]++;
      runs.push(parsed);
      const refused = parsed.refused.map((r) => `; refused ${r.artifact}: ${r.why}`).join("");
      console.error(`run ${run.id} (${run.head_sha.slice(0, 9)}, ${run.conclusion}): ${Object.keys(parsed.artifacts).join(", ") || "no timing artifacts"}${refused}`);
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
  if (missing.length) throw new Error(`no main run carried a passing reading of: ${missing.join(", ")}; widen --scan or --since`);
  const doc = { generatedAt: new Date().toISOString(), since: sinceSha, runsPerLane: maxRuns, lanes };
  writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`wrote ${path.relative(process.cwd(), out)}`);
  for (const [lane, b] of Object.entries(lanes)) console.log(`  ${lane}: ${b.runs.length} runs, ${Object.keys(b.units).length} units`);
  const rows = replay(runs, maxRuns);
  console.log("\nleave-one-out replay (each run against a baseline built from the others):");
  for (const r of rows) {
    const pct = r.ratio === null ? "n/a" : `${((r.ratio - 1) * 100).toFixed(1)}%`.padStart(6);
    const factors = r.measuredFactor === null ? "runner n/a  upper n/a" : `runner ${r.measuredFactor.toFixed(3)}  upper ${r.upperMeasuredFactor.toFixed(3)}`;
    console.log(`  ${r.artifact.replace(/^junit-/, "").padEnd(26)} ${r.run}  ${factors}  ${pct}  excess ${r.excessSeconds.toFixed(1)}s  files over ${r.overUnits.length}  ${r.verdict}`);
  }
  const reds = rows.filter((r) => !PASSING_VERDICTS.has(r.verdict));
  if (reds.length) console.log(`\nWARNING: ${reds.length} unchanged main runs would fail against their peers. Check runner noise before committing.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
