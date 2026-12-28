#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { ghFetcher } from "./github-facts.mjs";

const { required, workflow } = JSON.parse(readFileSync(new URL("../../.github/required-checks.json", import.meta.url)));
const validate = "typecheck / lint / build / test / safety gates";
const always = new Set([validate, "changed-path detection", "browser e2e (local stack)", "records pre-flight (ledger + receipt)"]);
const stepsByName = new Map([["Typecheck", "typecheck"], ["Lint", "lint"], ["Unit tests", "unit"], ["Build", "build"]]);
const workload = /^(Typecheck|Lint|Build|Unit tests|Require every validation result|Collect changed files|Ledger and release|Fresh-managed extension|Browser E2E|Payment browser E2E|Mobile completion browser E2E|Synthetic Google browser E2E|Storage preflight|WebKit E2E|Fail closed on prerequisites|Canonical production|Prove heavy jobs)\b/;

function collect(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 150) throw Error("Use --github 1 through 150");
  const fetch = ghFetcher();
  function get(path) {
    const result = fetch("repos/{repo}/actions/" + path);
    if (!result.ok) throw Error("Cannot read Actions metadata for " + path);
    return result.data;
  }
  const runs = [];
  for (let page = 1; runs.length < limit; page++) {
    const batch = get("workflows/ci.yml/runs?status=completed&per_page=100&page=" + page).workflow_runs;
    runs.push(...batch.slice(0, limit - runs.length));
    if (batch.length < 100) break;
  }
  for (const run of runs) {
    run.jobs = [];
    for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
      const data = get(`runs/${run.id}/attempts/${attempt}/jobs?per_page=100`);
      if (data.jobs.length !== data.total_count) throw Error("Incomplete jobs for run " + run.id);
      run.jobs.push(...data.jobs);
    }
  }
  return runs;
}

function project(j) {
  return {
    name: j.name,
    result: j.conclusion ?? j.result,
    created: Date.parse(j.created_at ?? j.at),
    start: Date.parse(j.started_at ?? j.start),
    end: Date.parse(j.completed_at ?? j.end),
    steps: (j.steps ?? []).map(s => Array.isArray(s) ? s : [s.name, s.started_at, s.completed_at, s.conclusion]),
  };
}

function stats(seconds, limit, baseline) {
  seconds.sort((a, b) => a - b);
  const count = seconds.length;
  const p50 = seconds[Math.ceil(count * .5) - 1] ?? null;
  const p95 = seconds[Math.ceil(count * .95) - 1] ?? null;
  const delta = (current, prior) => current != null && Number.isFinite(prior) ? current - prior : null;
  return {
    count, p50, p95, p50Delta: delta(p50, baseline?.p50), p95Delta: delta(p95, baseline?.p95),
    ...(limit && { targetBelow: limit, misses: seconds.filter(v => v >= limit).length }),
  };
}

function recordJob(job, created, attempt, samples, lanes) {
  if (job.result === "skipped" || !job.steps.length) return;
  if (job.start < job.created && attempt > 1) return;
  if (!(created <= job.created && job.created <= job.start && job.start <= job.end)) throw Error("Invalid job timing");
  samples.jobQueue.push((job.start - job.created) / 1000);
  if (job.result !== "success") return;
  const name = job.name.replace(/^browser shard \d+ /, "browser ").replace(/^unit tests \d+\/\d+$/, "unit tests");
  if (!lanes.has(name)) lanes.set(name, { setup: [], work: [], total: [] });
  const lane = lanes.get(name);
  lane.total.push((job.end - job.start) / 1000);
  const steps = job.steps.filter(s => s[3] === "success");
  const first = steps.find(s => workload.test(s[0]));
  if (first) {
    const start = Date.parse(first[1]);
    if (!(job.start <= start && start <= job.end)) throw Error("Invalid setup timing");
    const setup = (start - job.start) / 1000;
    const work = (job.end - start) / 1000;
    lane.setup.push(setup);
    lane.work.push(work);
    if (first[0].startsWith("Browser E2E")) {
      samples.browserSetup.push(setup);
      samples.browserWork.push(work);
    }
  }
  for (const [step, from, to] of steps) {
    const key = stepsByName.get(step);
    if (!key) continue;
    const seconds = (Date.parse(to) - Date.parse(from)) / 1000;
    if (!(seconds >= 0 && Date.parse(from) >= job.start && Date.parse(to) <= job.end)) throw Error("Invalid step timing");
    samples[key].push(seconds);
  }
}

function browserWidth(jobs) {
  const numbers = jobs.flatMap(j => {
    const m = /^browser shard (\d+) \(extended\)$/.exec(j.name);
    return m ? [+m[1]] : [];
  }).sort((a, b) => a - b);
  return [3, 6].includes(numbers.length) && numbers.every((n, i) => n === i + 1) ? numbers.length : 0;
}

const optional = ["storage photos (not required)", "webkit time inputs (HON-62, not required)"];
const validationWorkers = ["typecheck, lint and safety gates", "production build", "unit tests 1/3", "unit tests 2/3", "unit tests 3/3"];
const paymentWorkers = ["payment browser shard 1 (fake stripe)", "payment browser shard 2 (fake stripe)"];

function fullShape(jobs, passed, width) {
  if (browserWidth(jobs) !== width || jobs.filter(j => j.result !== "skipped").length !== passed.length) return null;
  const names = new Set(jobs.map(j => j.name));
  if (names.size !== jobs.length) return null;
  const split = (workers, step) => workers.some(name => names.has(name)) || jobs.some(j => j.steps.some(s => s[0] === step));
  const validation = split(validationWorkers, "Require every validation result");
  const payments = split(paymentWorkers, "Require both payment shards");
  const producers = ["build browser E2E app", "build payment E2E app"];
  const bundled = producers.some(name => names.has(name));
  const plan = jobs.find(j => j.name === "changed-path detection")?.steps
    .map(step => /^Browser allocation ([0-9a-f]{64})$/.exec(step[0])?.[1]).find(Boolean);
  const expected = [
    ...(bundled ? producers : []),
    ...required, ...optional, ...Array.from({ length: width }, (_, i) => `browser shard ${i + 1} (extended)`),
    ...(validation ? validationWorkers : []), ...(payments ? paymentWorkers : []),
  ];
  if (passed.length !== expected.length || !expected.every(n => passed.some(j => j.name === n))) return null;
  return `browser=${width},validation=${validation ? "split" : "serial"},payments=${payments ? "split" : "serial"}${bundled ? ",bundles=2" : ""}${plan ? ",allocation=" + plan : ""}`;
}

function fullComparison(rows, excluded, before) {
  function summary(group, prior) {
    return Object.fromEntries(["wall", "runner", "queue", "maxQueue"].map(key => [
      key, stats(group.map(r => r.timing[key]), key === "wall" ? 600 : undefined, prior?.[key]),
    ]));
  }
  const groups = Object.groupBy(rows, row => row.shape);
  return {
    overall: summary(rows, before?.overall),
    byShape: Object.fromEntries(Object.entries(groups).map(([shape, group]) => [shape, {
      runs: group.map(r => r.timing),
      ...summary(group, before?.byShape?.[shape]),
      overFiveMinutes: group.flatMap(r => r.slow).sort((a, b) => b.runner - a.runner),
    }])),
    excluded,
  };
}

function report(runs, before) {
  if (!Array.isArray(runs) || !runs.length) throw Error("Expected a nonempty runs array");
  const ids = new Set();
  const samples = {
    requiredPR: [], fullMatrixPR: [], jobQueue: [], browserSetup: [], browserWork: [],
    typecheck: [], lint: [], unit: [], build: [],
  };
  const limits = { requiredPR: 600, fullMatrixPR: 600, jobQueue: 5, browserSetup: 15, typecheck: 5, lint: 1, unit: 30 };
  const lanes = new Map();
  const fullRuns = [];
  const unmatched = [];
  const skipped = {};
  function exclude(reason) {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  }
  for (const run of runs) {
    if (!Number.isSafeInteger(run.id) || ids.has(run.id)) throw Error("Missing or duplicate run ID");
    ids.add(run.id);
    if (run.path && run.path !== workflow) throw Error("Expected only " + workflow);
    const created = Date.parse(run.created_at);
    if (!Number.isFinite(created) || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) throw Error("Invalid run metadata");
    const jobs = run.jobs.map(project);
    for (const job of jobs) {
      recordJob(job, created, run.run_attempt, samples, lanes);
    }
    if (run.event !== "pull_request") { exclude("nonPR"); continue; }
    if (run.conclusion === "cancelled") { exclude("cancelled"); continue; }
    if (run.run_attempt !== 1) { exclude("retried"); continue; }
    if (jobs.some(j => j.steps.some(s => s[0] === "DRAFT-DEFERRED" && s[3] === "failure"))) {
      exclude("deferred");
      continue;
    }
    if (run.conclusion !== "success") { exclude("unsuccessful"); continue; }
    if (jobs.some(j => j.name === validate && j.result === "skipped")) { exclude("noValidation"); continue; }
    const checks = jobs.filter(j => required.includes(j.name));
    const ran = checks.filter(j => j.result === "success");
    if (checks.length !== required.length || new Set(checks.map(j => j.name)).size !== required.length ||
        checks.some(j => j.result !== "success" && (j.result !== "skipped" || always.has(j.name))) ||
        ran.some(j => !j.steps.length || !(j.start >= j.created))) {
      exclude("incomplete");
      continue;
    }
    samples.requiredPR.push((Math.max(...ran.map(j => j.end)) - created) / 1000);
    const passed = jobs.filter(j => j.result === "success" && j.steps.length);
    const width = browserWidth(passed);
    if (ran.length !== required.length || !width || !optional.every(name => passed.some(j => j.name === name))) continue;
    const wall = (Math.max(...passed.map(j => j.end)) - created) / 1000;
    samples.fullMatrixPR.push(wall);
    const shape = fullShape(jobs, passed, width);
    if (!shape) {
      unmatched.push(run.id);
      continue;
    }
    const times = passed.map(j => ({
      runId: run.id, name: j.name, runner: (j.end - j.start) / 1000, queue: (j.start - j.created) / 1000,
    }));
    fullRuns.push({
      shape,
      timing: {
        id: run.id, wall,
        runner: times.reduce((sum, t) => sum + t.runner, 0),
        queue: times.reduce((sum, t) => sum + t.queue, 0),
        maxQueue: Math.max(...times.map(t => t.queue)),
      },
      slow: times.filter(t => t.runner > 300),
    });
  }
  const metrics = Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, stats(v, limits[k], before?.metrics?.[k])]));
  const warnings = Object.keys(limits).filter(k => metrics[k].p95 >= limits[k] || !metrics[k].count);
  const slowerP95 = Object.keys(metrics).filter(k => metrics[k].p95Delta > 0);
  const byJob = Object.fromEntries([...lanes].map(([name, lane]) => [
    name, { setup: stats(lane.setup), work: stats(lane.work), total: stats(lane.total) },
  ]));
  return {
    unit: "seconds", runs: runs.length,
    firstInputRun: runs[0].id, lastInputRun: runs.at(-1).id,
    excludedFromRequiredPR: skipped, metrics, warnings, slowerP95, byJob,
    fullRuns: fullComparison(fullRuns, unmatched, before?.fullRuns),
  };
}

const { values } = parseArgs({ options: { github: { type: "string" }, baseline: { type: "string" } } });
const input = values.github === undefined ? JSON.parse(readFileSync(0, "utf8")) : { runs: collect(Number(values.github)) };
const runs = input.runs ?? (Array.isArray(input.jobs) ? [input] : undefined);
const baseline = values.baseline ? JSON.parse(readFileSync(values.baseline, "utf8")) : undefined;
if (baseline && (baseline.unit !== "seconds" || !baseline.metrics)) throw Error("Expected a previous CI budget report");
console.log(JSON.stringify(report(runs, baseline), null, 2));
