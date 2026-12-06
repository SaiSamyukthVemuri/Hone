#!/usr/bin/env node
// The merge check: one job, every small check, every failure listed.
//
//   node scripts/ci/merge-check.mjs [--base <rev>] [--dry-run]
//
// It checks the commit checked out (HEAD) against --base. On a pull_request run
// HEAD is GitHub's merge of the PR head into its base, and HEAD^1 is that base,
// which is the default.
//
// It is NOT the release gate. The release train runs the build, the whole unit
// suite and every DB and browser lane on the exact code that reaches `main`.
// This job narrows merge feedback only (scripts/ci/merge-check-select.mjs).
//
// Each check runs even when an earlier one failed, so one run reports every
// failure. The exit code is 1 when any check failed.
import { spawnSync, execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { selectTests } from "./merge-check-select.mjs";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const base = opt("--base") ?? "HEAD^1";
const dryRun = args.includes("--dry-run");
// Private-repo standard runners have 2 vCPUs; public ones have 4. Capping the
// workers keeps a measurement taken while Hone is public honest for later.
const workers = process.env.MERGE_CHECK_WORKERS ?? "2";

const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 }).trim();
const changed = git("diff", "--name-only", base, "HEAD").split("\n").filter(Boolean);
const t0 = Date.now();
const sel = selectTests(changed);
const selectSeconds = (Date.now() - t0) / 1000;

const identity = {
  checked_commit: git("rev-parse", "HEAD"),
  checked_tree: git("rev-parse", "HEAD^{tree}"),
  base_commit: git("rev-parse", base),
  pr_head: process.env.PR_HEAD_SHA ?? "",
  mode: sel.mode,
  tier: sel.plan.classification.baselineRiskTier,
  changed_files: changed.length,
  selected_tests: sel.mode === "full-unit" ? "all" : sel.tests.length,
};

const unitEnv = {
  CANONICAL_FRESHNESS: changed.some((f) => f.startsWith("docs/production/")) ? "enforce" : "measure",
};
const vitest = (files) => ["npx", ["vitest", "run", `--maxWorkers=${workers}`, ...files], unitEnv];

/** @type {{ name: string, cmd: [string, string[], Record<string,string>?] }[]} */
const checks = [{ name: "whitespace + conflict markers", cmd: ["git", ["diff", "--check", base, "HEAD"]] }];
if (sel.mode !== "docs") {
  checks.push(
    { name: "typecheck", cmd: ["npm", ["run", "typecheck"]] },
    { name: "lint", cmd: ["npm", ["run", "lint", "--", "--cache-strategy", "content"]] },
    { name: "stripe / payment safety gates", cmd: ["npm", ["run", "check:stripe-gates"]] },
    { name: "migration extension qualification", cmd: ["npm", ["run", "check:migration-extensions"]] },
  );
}
if (sel.mode === "full-unit") checks.push({ name: "unit tests (all)", cmd: vitest([]) });
else if (sel.tests.length) checks.push({ name: `unit tests (${sel.tests.length} selected)`, cmd: vitest(sel.tests) });

const results = [];
for (const c of checks) {
  const [bin, argv, env] = c.cmd;
  console.log(`\n::group::${c.name}\n$ ${bin} ${argv.join(" ").slice(0, 300)}`);
  const start = Date.now();
  const r = dryRun ? { status: 0 } : spawnSync(bin, argv, { stdio: "inherit", env: { ...process.env, ...env } });
  const seconds = Math.round((Date.now() - start) / 100) / 10;
  console.log("::endgroup::");
  results.push({ name: c.name, ok: r.status === 0, seconds });
}

const failed = results.filter((r) => !r.ok);
const lines = [
  `### merge check: ${failed.length ? `FAILED (${failed.length})` : "passed"}`,
  "",
  ...Object.entries(identity).map(([k, v]) => `- ${k}: \`${v}\``),
  `- selection: ${selectSeconds.toFixed(1)} s`,
  "",
  "| check | result | seconds |",
  "|---|---|---|",
  ...results.map((r) => `| ${r.name} | ${r.ok ? "pass" : "**FAIL**"} | ${r.seconds} |`),
];
console.log("\n" + lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
// Outside the checkout, so a local run never leaves a file to commit.
const outDir = path.join(process.env.RUNNER_TEMP ?? tmpdir(), "merge-check");
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, "result.json"), JSON.stringify({ ...identity, selectSeconds, results }, null, 1));
process.exit(failed.length ? 1 : 0);
