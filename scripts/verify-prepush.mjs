#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const RED = "[31m";
const GREEN = "[32m";
const DIM = "[2m";
const RESET = "[0m";

const failures = [];
const notes = [];

function git(args, { allowFail = false } = {}) {
  try {
    return execFileSync("git", args, { encoding: "utf8" });
  } catch (err) {
    if (allowFail) return err.stdout ?? "";
    throw err;
  }
}

function check(name, fn) {
  try {
    const problem = fn();
    if (problem) {
      failures.push({ name, problem });
      console.log(`${RED}✗${RESET} ${name}`);
      for (const line of String(problem).split("\n").filter(Boolean)) {
        console.log(`    ${line}`);
      }
    } else {
      console.log(`${GREEN}✓${RESET} ${name}`);
    }
  } catch (err) {
    failures.push({ name, problem: err.message });
    console.log(`${RED}✗${RESET} ${name}\n    ${err.message}`);
  }
}

console.log("pre-push verification: the committed tree must be what you tested\n");

check("working tree is clean (no tracked modifications after the commit)", () => {
  const porcelain = git(["status", "--porcelain"]).trimEnd();
  if (!porcelain) return null;
  const lines = porcelain.split("\n");
  const tracked = lines.filter((l) => !l.startsWith("??"));
  const untracked = lines.filter((l) => l.startsWith("??"));
  const parts = [];
  if (tracked.length) {
    parts.push("tracked files not committed:");
    parts.push(...tracked.map((l) => `  ${l}`));
    parts.push("  -> git add -A && git commit --amend --no-edit");
  }
  if (untracked.length) {
    const ALLOWED_UNTRACKED = [/^\?\? node_modules/];
    const unexpected = untracked.filter((l) => !ALLOWED_UNTRACKED.some((re) => re.test(l)));
    if (unexpected.length) {
      parts.push("untracked files that may have been omitted from the commit:");
      parts.push(...unexpected.map((l) => `  ${l}`));
      parts.push("  -> add them, or add them to .gitignore deliberately");
    } else {
      notes.push("untracked files present but all on the documented local-only allowlist");
    }
  }
  return parts.length ? parts.join("\n") : null;
});

// supabase/config.toml is the tracked production config and e2e/helpers/local-env.ts holds the guarded local ports.
// Neither is edited for a test run: an isolated stack uses its own workdir plus E2E_SUPABASE_URL + HONE_LOCAL_DB_URL.
// A reviewed change to either sets HONE_STACK_CONFIG_CHANGE=reviewed for this run.
check("stack config is unchanged (supabase/config.toml, e2e/helpers/local-env.ts)", () => {
  if (process.env.HONE_STACK_CONFIG_CHANGE === "reviewed") return null;
  const base = git(["merge-base", "HEAD", "origin/main"], { allowFail: true }).trim();
  if (!base) {
    notes.push("stack-config check skipped: no origin/main to diff against");
    return null;
  }
  const touched = git(["diff", "--name-only", base, "HEAD", "--", "supabase/config.toml", "e2e/helpers/local-env.ts"]).trim();
  return touched
    ? `this branch changes ${touched.split("\n").join(", ")}.\n  -> for a test run, revert it and use an owned workdir with E2E_SUPABASE_URL + HONE_LOCAL_DB_URL\n  -> for a reviewed config change, rerun with HONE_STACK_CONFIG_CHANGE=reviewed`
    : null;
});

check("git diff HEAD is empty (commit matches the tree you tested)", () => {
  const diff = git(["diff", "HEAD", "--stat"]).trim();
  return diff ? `HEAD differs from the working tree:\n${diff}` : null;
});

check("git diff --check (whitespace / conflict markers)", () => {
  const out = git(["diff", "--check"], { allowFail: true }).trim();
  const staged = git(["diff", "--cached", "--check"], { allowFail: true }).trim();
  const both = [out, staged].filter(Boolean).join("\n");
  return both || null;
});

check("no unresolved conflict markers in tracked files", () => {
  const files = git(["ls-files"]).split("\n").filter(Boolean);
  const bad = [];
  for (const f of files) {
    if (!existsSync(f)) continue;
    if (/\.(png|jpe?g|webp|gif|ico|pdf|zip|woff2?|ttf)$/i.test(f)) continue;
    let content;
    try {
      content = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    if (/^<{7} |^={7}$|^>{7} /m.test(content)) bad.push(f);
  }
  return bad.length ? `conflict markers in:\n${bad.map((f) => `  ${f}`).join("\n")}` : null;
});

check("recently edited source files are present in the committed tree", () => {
  const tracked = new Set(git(["ls-tree", "-r", "--name-only", "HEAD"]).split("\n").filter(Boolean));
  const porcelain = git(["status", "--porcelain"]).split("\n").filter(Boolean);
  const missing = porcelain
    .filter((l) => l.startsWith("??"))
    .map((l) => l.slice(3).trim())
    .filter((f) => /\.(ts|tsx|mjs|js|sql|ya?ml|json|md)$/.test(f))
    .filter((f) => !/^supabase\/config\.toml$/.test(f))
    .filter((f) => !tracked.has(f));
  return missing.length
    ? `these files exist locally but are NOT in the commit:\n${missing.map((f) => `  ${f}`).join("\n")}`
    : null;
});

check("migration state is derivable and consistent", () => {
  try {
    execFileSync("node", ["scripts/migration-state.mjs"], { encoding: "utf8", stdio: "pipe" });
    return null;
  } catch (err) {
    return `scripts/migration-state.mjs failed:\n${(err.stderr || err.message).toString().trim()}`;
  }
});

check("schema snapshot matches supabase/migrations", () => {
  try {
    execFileSync("node", ["scripts/schema-snapshot.mjs"], { encoding: "utf8", stdio: "pipe" });
    return null;
  } catch (err) {
    return `${(err.stderr || err.message).toString().trim()}\n(on a merge conflict in supabase/schema-snapshot.json, re-run the command; never hand-merge it)`;
  }
});

check("ledger derived rows are current", () => {
  try {
    execFileSync("node", ["scripts/ledger-sync.mjs", "--check"], { encoding: "utf8", stdio: "pipe" });
    return null;
  } catch (err) {
    return `${(err.stderr || err.stdout || err.message).toString().trim()}\n(run \`npm run ledger:sync\`; on a merge conflict in the derived rows, re-run it, never hand-merge)`;
  }
});

console.log("");
for (const n of notes) console.log(`${DIM}note: ${n}${RESET}`);

if (failures.length) {
  console.log(`\n${RED}pre-push verification FAILED${RESET}, ${failures.length} problem(s). Do not push.`);
  console.log(`${DIM}The required sequence is documented in CLAUDE.md.${RESET}`);
  process.exit(1);
}
console.log(`\n${GREEN}pre-push verification passed${RESET}, the committed tree matches what you tested.`);
