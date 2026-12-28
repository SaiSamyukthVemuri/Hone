#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { releaseCandidate, verificationScope } from "./classify-changes.mjs";
import { resolveProductionBranch } from "./lib/production-branch.mjs";
import { selectBrowserGroups, specsForGroups, browserShardTotal, BROWSER_WORKERS } from "./browser-groups.mjs";

function remoteBranchExists(name) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${name}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const baseBranch = () => resolveProductionBranch({ override: process.env.HONE_BASE_BRANCH, remoteBranchExists });

export function changedFiles() {
  const explicit = process.argv.indexOf("--files");
  if (explicit !== -1) return process.argv[explicit + 1].split(",");
  try {
    const base = execFileSync("git", ["merge-base", "HEAD", `origin/${baseBranch()}`], {
      encoding: "utf8",
    }).trim();
    const committed = execFileSync("git", ["diff", "--name-only", "--no-renames", base, "HEAD"], { encoding: "utf8" });
    const working = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .map((l) => l.slice(3).trim());
    return [...new Set([...committed.split("\n"), ...working])].filter(Boolean);
  } catch {
    return [];
  }
}

export function localRelease() {
  if (process.argv.includes("--release") || process.env.HONE_RELEASE_CANDIDATE === "true") return true;
  const ref = process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME;
  if (ref) return releaseCandidate(ref);
  if (process.argv.includes("--files")) return false;
  const branch = spawnSync("git", ["branch", "--show-current"], { encoding: "utf8" });
  return branch.status !== 0 || !branch.stdout.trim() || releaseCandidate(branch.stdout.trim());
}

export function buildPlan(files, release = false) {
  const c = verificationScope(files, release);
  const b = selectBrowserGroups(files, { full: c.full_matrix_required });

  const lanes = [];

  const specs = specsForGroups(b.groups);
  const runsBrowser = b.groups.length > 0 || c.full_matrix_required;
  const fullSuite = runsBrowser && (specs?.length ?? 0) === 0;
  const extended = b.extended || fullSuite;
  const shards = browserShardTotal({ extended, specCount: specs?.length ?? 0 });
  const add = (lane, run, why) => lanes.push({ lane, run, why });

  add("changed-path detection", true, "always: classifies the diff");
  add(
    "typecheck / lint / build / test / safety gates",
    !c.docs_only,
    c.docs_only ? "skipped: docs-only diff" : "code or config changed",
  );
  add(
    "db integration (local supabase)",
    c.database || c.security || c.full_matrix_required,
    c.database ? "database/migration paths changed" : c.security ? "security paths changed" : c.full_matrix_required ? "full matrix required" : "skipped: no database or security paths",
  );
  add(
    "browser e2e (local stack)",
    runsBrowser,
    b.reason,
  );
  add(
    "payment browser e2e (fake stripe)",
    c.payment || c.full_matrix_required,
    c.payment ? "payment paths changed" : c.full_matrix_required ? "full matrix required" : "skipped: no payment paths",
  );
  add(
    "google browser e2e (fake google)",
    c.google_calendar || c.full_matrix_required,
    c.google_calendar ? "Google Calendar paths changed" : c.full_matrix_required ? "full matrix required" : "skipped: no Google paths",
  );
  add(
    "mobile completion e2e (chromium iphone-profile)",
    c.mobile || c.full_matrix_required,
    c.mobile ? "mobile/responsive paths changed" : c.full_matrix_required ? "full matrix required" : "skipped: no mobile paths",
  );

  return {
    changed_file_count: files.length,
    classification: c,
    browser: {
      extended,
      groups: b.groups,
      reason: b.reason,
      spec_count: extended ? "all" : (specs?.length ?? 0),
      specs: extended ? null : specs,
      shards,
      workers: BROWSER_WORKERS,
      sharded: true,
    },
    full_matrix_required: c.full_matrix_required,
    lanes,
  };
}

if (process.argv[1] && process.argv[1].endsWith("ci-plan.mjs")) {
  const files = changedFiles();
  const plan = buildPlan(files, localRelease());
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(plan, null, 2));
  } else {
    console.log(`\nCI PLAN, ${plan.changed_file_count} changed file(s)\n`);
    console.log("Risk classification:");
    for (const [k, v] of Object.entries(plan.classification)) {
      if (typeof v === "boolean" && v) console.log(`  • ${k}`);
    }
    if (plan.full_matrix_required) console.log("  ⚠ FULL MATRIX REQUIRED");
    console.log("\nLanes:");
    for (const l of plan.lanes) {
      console.log(`  ${l.run ? "RUN " : "skip"}  ${l.lane.padEnd(48)} ${l.why}`);
    }
    console.log("\nBrowser coverage:");
    if (plan.browser.extended) {
      console.log(`  EXTENDED (all specs, ${plan.browser.shards} shards x ${plan.browser.workers} workers), ${plan.browser.reason}`);
    } else if (plan.browser.groups.length === 0) {
      console.log(`  none, ${plan.browser.reason}`);
    } else {
      console.log(`  groups: ${plan.browser.groups.join(", ")}`);
      console.log(`  specs:  ${plan.browser.spec_count} across ${plan.browser.shards} shards x ${plan.browser.workers} workers`);
      console.log(`  reason: ${plan.browser.reason}`);
    }
    console.log("");
  }
}
