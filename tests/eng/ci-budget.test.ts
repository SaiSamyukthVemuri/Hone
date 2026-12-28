import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { required } from "../../.github/required-checks.json";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

const at = (seconds: number) => new Date(seconds * 1000).toISOString();
const job = (name: string, end: number, step = "Typecheck") => ({
  name, created_at: at(10), started_at: at(13), completed_at: at(end), conclusion: "success",
  steps: [{ name: step, started_at: at(18), completed_at: at(20), conclusion: "success" }],
});
const run = (id: number, end: number) => ({
  id, created_at: at(0), event: "pull_request", run_attempt: 1, conclusion: "success",
  jobs: required.map(name => job(name, end)),
});
function cli(runs: unknown[] | ReturnType<typeof run>, args: string[] = [], env = process.env) {
  return spawnSync(process.execPath, ["scripts/eng/ci-budget.mjs", ...args], {
    input: JSON.stringify(Array.isArray(runs) ? { runs } : runs), encoding: "utf8", env,
  });
}

it("distinguishes time to required checks, full matrix finish, setup and work", () => {
  const full = run(1, 600);
  full.jobs.push(job("browser shard 1 (extended)", 590, "Browser E2E (extended shard)"),
    job("browser shard 2 (extended)", 590), job("browser shard 3 (extended)", 590),
    job("storage photos (not required)", 604), job("webkit time inputs (HON-62, not required)", 700));
  const targeted = run(2, 30);
  targeted.jobs.find(j => j.name.startsWith("payment browser"))!.conclusion = "skipped";
  const result = cli([full, targeted]);
  expect(result.status).toBe(0);
  const { metrics, warnings } = JSON.parse(result.stdout);
  expect(metrics.requiredPR).toMatchObject({ count: 2, p50: 30, p95: 600, misses: 1 });
  expect(metrics.fullMatrixPR).toMatchObject({ count: 1, p95: 700 });
  expect(metrics.browserSetup.p50).toBe(5);
  expect(metrics.browserWork.p50).toBe(572);
  expect(metrics.jobQueue.p50).toBe(3);
  expect(warnings).toContain("requiredPR");
});

it("never counts a partial or duplicate extended browser inventory as a full run", () => {
  const examples = [[1], [1, 2, 2], [1, 2, 3, 5, 6], [1, 2, 3, 4, 5, 6]].map((ids, i) => {
    const candidate = run(i + 1, 100);
    candidate.jobs.push(...ids.map(n => job(`browser shard ${n} (extended)`, 70)),
      job("storage photos (not required)", 101), job("webkit time inputs (HON-62, not required)", 110));
    return candidate;
  });
  expect(JSON.parse(cli(examples).stdout).metrics.fullMatrixPR).toMatchObject({ count: 1, p50: 110 });
});

function matrix(id: number, end: number, width = 3) {
  const candidate = run(id, end);
  candidate.jobs.push(...Array.from({ length: width }, (_, i) => job(`browser shard ${i + 1} (extended)`, end)),
    job("storage photos (not required)", end), job("webkit time inputs (HON-62, not required)", end));
  return candidate;
}

it("sums concurrent runner and queue time per pass and compares only matching shapes within each group", () => {
  const file = join(makeTmpDir("ci-budget-"), "before.json");
  const baseline = matrix(1, 313);
  writeFileSync(file, cli(baseline).stdout);
  const comparable = matrix(2, 313);
  comparable.jobs[0].completed_at = at(314);
  comparable.jobs[0].created_at = at(8);
  const validation = matrix(3, 100);
  validation.jobs.push(...["typecheck, lint and safety gates", "production build", "unit tests 1/3",
    "unit tests 2/3", "unit tests 3/3"].map(name => job(name, 100)));
  const payments = matrix(4, 100);
  payments.jobs.push(job("payment browser shard 1 (fake stripe)", 100), job("payment browser shard 2 (fake stripe)", 100));
  const integrated = matrix(5, 100, 6);
  integrated.jobs.push(...validation.jobs.slice(-5), ...payments.jobs.slice(-2));
  const result = cli([comparable, validation, payments, integrated], ["--baseline", file]);
  expect(result.status).toBe(0);
  const { overall, byShape } = JSON.parse(result.stdout).fullRuns;
  expect(overall.wall).toMatchObject({ count: 4, p50: 100, p95: 314 });
  expect(byShape["browser=3,validation=serial,payments=serial"]).toMatchObject({
    runs: [{ id: 2, wall: 314, runner: 300 * comparable.jobs.length + 1, queue: 3 * comparable.jobs.length + 2, maxQueue: 5 }],
    wall: { p50: 314, p95Delta: 1 },
    runner: { p50: 300 * comparable.jobs.length + 1, p95Delta: 1 },
    queue: { p50: 3 * comparable.jobs.length + 2, p50Delta: 2 },
    maxQueue: { p50: 5 },
    overFiveMinutes: [{ runId: 2, name: comparable.jobs[0].name, runner: 301, queue: 5 }],
  });
  expect(byShape["browser=3,validation=split,payments=serial"].runs).toMatchObject([{ id: 3 }]);
  expect(byShape["browser=3,validation=serial,payments=split"].runs).toMatchObject([{ id: 4 }]);
  expect(byShape["browser=6,validation=split,payments=split"]).toMatchObject({
    runs: [{ id: 5 }], wall: { p95Delta: null }, runner: { p50Delta: null },
  });
});

it("keeps incomplete split inventories out of the cost comparison without changing the historical metric", () => {
  const missing = matrix(1, 100);
  missing.jobs.push(job("unit tests 1/3", 100));
  const duplicate = matrix(2, 100);
  duplicate.jobs.push(job("payment browser shard 1 (fake stripe)", 100), job("payment browser shard 1 (fake stripe)", 100));
  const aggregator = matrix(3, 100);
  aggregator.jobs.find(j => j.name.startsWith("payment browser"))!.steps[0].name = "Require both payment shards";
  const skipped = matrix(4, 100);
  skipped.jobs.push({ ...job("browser shard 4 (extended)", 100), conclusion: "skipped" });
  const report = JSON.parse(cli([missing, duplicate, aggregator, skipped]).stdout);
  expect(report.metrics.fullMatrixPR.count).toBe(4);
  expect(report.fullRuns).toMatchObject({ excluded: [1, 2, 3, 4], overall: { wall: { count: 0 } } });
});

it("excludes deferred, cancelled, incomplete and retried passes without charging copied results", () => {
  const clean = run(1, 90);
  const rerun = run(2, 120);
  rerun.run_attempt = 2;
  rerun.jobs = [{ ...job("earlier success", 30), created_at: at(100) }];
  const draft = run(3, 120);
  draft.conclusion = "failure";
  draft.jobs = [job("browser e2e (local stack)", 32, "DRAFT-DEFERRED")];
  draft.jobs[0].steps[0].conclusion = "failure";
  const invalid = run(4, 40);
  invalid.jobs[0] = invalid.jobs[1];
  const { metrics, excludedFromRequiredPR } = JSON.parse(cli([
    clean, rerun, draft, invalid, { ...run(5, 45), conclusion: "cancelled", jobs: [] },
  ]).stdout);
  expect(metrics.requiredPR).toMatchObject({ count: 1, p95: 90 });
  expect(excludedFromRequiredPR).toEqual({ retried: 1, deferred: 1, incomplete: 1, cancelled: 1 });
  expect(metrics.jobQueue.count).toBe(2 * required.length + 1);
  expect(metrics.fullMatrixPR.p95).toBeNull();
});

it("refuses duplicate run pages and impossible timing", () => {
  const r = run(1, 44);
  expect(cli([r, r]).status).not.toBe(0);
  expect(cli([run(1, 8)]).status).not.toBe(0);
});

it("compares snapshots by the nearest-rank p95 without treating a warning as a failed gate", () => {
  const file = join(makeTmpDir("ci-budget-"), "before.json");
  writeFileSync(file, cli([run(1, 50)]).stdout);
  const runs = Array.from({ length: 20 }, (_, i) => run(i, 51 + i));
  const result = cli(runs, ["--baseline", file]);
  expect(result.status).toBe(0);
  const report = JSON.parse(result.stdout);
  expect(report.metrics.requiredPR).toMatchObject({ p50: 60, p95: 69, p50Delta: 10, p95Delta: 19 });
  expect(report.slowerP95).toContain("requiredPR");
});

it("collects only completed CI runs and read-only, complete attempt metadata", () => {
  const bin = makeTmpDir("ci-gh-");
  const { jobs, ...meta } = run(1, 110);
  const gh = join(bin, "gh");
  const env = { ...process.env, PATH: bin };
  function stub(count: number) {
    writeFileSync(gh, `#!/bin/sh
case "$*" in
  "api repos/SaiSamyukthVemuri/Hone/actions/workflows/ci.yml/runs?status=completed&per_page=100&page=1")
    echo '${JSON.stringify({ workflow_runs: [meta] })}' ;;
  "api repos/SaiSamyukthVemuri/Hone/actions/runs/1/attempts/1/jobs?per_page=100")
    echo '${JSON.stringify({ jobs, total_count: count })}' ;;
  *) exit 9 ;;
esac
`, { mode: 0o700 });
  }
  stub(jobs.length);
  expect(JSON.parse(cli([], ["--github", "1"], env).stdout).metrics.requiredPR.p95).toBe(110);
  stub(jobs.length + 1);
  expect(cli([], ["--github", "1"], env).status).not.toBe(0);
});

it("charges both build producers and rejects a missing producer", () => {
  const complete = matrix(42, 100, 6);
  const partial = matrix(43, 100, 6);
  complete.jobs.push(job("build browser E2E app", 110), job("build payment E2E app", 120));
  partial.jobs.push(job("build browser E2E app", 110));
  const { fullRuns } = JSON.parse(cli([complete, partial]).stdout);
  expect(fullRuns.excluded).toEqual([43]);
  const sample = fullRuns.byShape["browser=6,validation=serial,payments=serial,bundles=2"];
  expect(sample.runs).toMatchObject([{ id: 42, wall: 120, runner: 87 * (complete.jobs.length - 2) + 97 + 107 }]);
});

it("does not pool a timed partition with default partitions or a different plan", () => {
  const runs = ["native", "a".repeat(64), "b".repeat(64)].map((digest, i) => {
    const r = matrix(i + 1, 100, 6);
    r.jobs.find(j => j.name === "changed-path detection")!.steps[0].name = "Browser allocation " + digest;
    return r;
  });
  const report = JSON.parse(cli(runs).stdout);
  expect(Object.keys(report.fullRuns.byShape)).toHaveLength(3);
  expect(report.fullRuns.overall.wall.count).toBe(3);
});
