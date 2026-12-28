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
function cli(runs: unknown[], args: string[] = [], env = process.env) {
  return spawnSync(process.execPath, ["scripts/eng/ci-budget.mjs", ...args], {
    input: JSON.stringify({ runs }), encoding: "utf8", env,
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
