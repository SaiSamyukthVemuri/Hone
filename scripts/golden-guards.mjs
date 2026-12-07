#!/usr/bin/env node
// ---------------------------------------------------------------------------
// GUARD INTEGRITY (ADR golden-0004: the linter is unbypassable).
//
// The guards only work if nobody can quietly switch them off. This scans the
// repository for every way to do that and ratchets the count per file:
//
//   suppressions   eslint-disable, @ts-ignore, @ts-expect-error, @ts-nocheck
//   skips          it/test/describe .skip / .todo / .fails / .fixme, xit, xdescribe
//   focus          .only (zero tolerated: a focused test silently skips the rest)
//   bypass flags   continue-on-error, `|| true`, --passWithNoTests, --no-verify,
//                  --max-warnings with a non-zero budget, in workflows and package.json
//
// Existing sites are frozen in tests/golden/guard-baseline.json. A file may go
// DOWN, never up, and a new file starts at zero. Golden-path proof files
// (models, fuzz suites, e2e specs) tolerate nothing at all.
//
// The guard files themselves are hash-locked in the same baseline, and
// .github/CODEOWNERS routes every change to them to the repository owner.
//
//   node scripts/golden-guards.mjs check    exit 1 on any violation (each message names the fix)
//   node scripts/golden-guards.mjs record   re-record; refuses any count that went UP
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GOLDEN_PATHS } from "./golden-paths.mjs";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const BASELINE_PATH = "tests/golden/guard-baseline.json";

const SCAN_DIRS = ["app", "components", "lib", "hooks", "scripts", "tests", "e2e", "e2e-payment", "e2e-mobile", "e2e-google", "supabase/functions"];
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "fixtures", "__snapshots__"]);
const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
/** Skip and focus markers only mean something in test code; `fit()` is an ordinary function elsewhere. */
const TEST_CODE = /^(tests|e2e[^/]*)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

/** Markers counted in source. The scanner's own definitions are excluded by file below. */
export const MARKERS = {
  suppression: /eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck/g,
  skip: /\b(?:it|test|describe|suite|bench)(?:\.\w+)*\.(?:skip|todo|fails|fixme)\b|\b(?:xit|xdescribe|xtest)\s*\(/g,
  focus: /\b(?:it|test|describe|suite)(?:\.\w+)*\.only\b|\bfit\s*\(|\bfdescribe\s*\(/g,
};
/** Flags that turn a failing step green. Counted in workflows and package.json. */
export const BYPASS = /continue-on-error:\s*true|\|\|\s*true\b|--passWithNoTests|--no-verify|--max-warnings[ =](?!0\b)\d+/g;

/** The scanner and its own test spell every marker out as data; they are hash-locked instead. */
const SELF = new Set(["scripts/golden-guards.mjs", "tests/golden/guards.test.ts"]);

/** Files whose edits could switch a guard off. Hash-locked; see .github/CODEOWNERS. */
export const PROTECTED = [
  "eslint.config.mjs",
  "scripts/eslint/golden-one-owner.mjs",
  "scripts/eslint/no-dropped-read-error.mjs",
  "scripts/golden-paths.mjs",
  "scripts/golden-guards.mjs",
  "tests/golden/machine.ts",
  "tests/golden/registry.test.ts",
  "tests/golden/guards.test.ts",
  "tests/golden/drift-lock.json",
  "vitest.config.ts",
];

/** Files that must carry no suppression, skip or focus at all. */
export function zeroToleranceFiles() {
  const proofs = GOLDEN_PATHS.flatMap((p) => [p.e2e, p.model, p.fuzz, p.dbWrites]).filter(Boolean);
  return [...new Set([...proofs, ...PROTECTED.filter((f) => CODE.test(f) && !SELF.has(f))])].sort();
}

function walk(root, dir, out) {
  const abs = path.join(root, dir);
  if (!existsSync(abs)) return out;
  for (const name of readdirSync(abs)) {
    if (SKIP_DIRS.has(name)) continue;
    const rel = `${dir}/${name}`;
    if (statSync(path.join(root, rel)).isDirectory()) walk(root, rel, out);
    else if (CODE.test(name)) out.push(rel);
  }
  return out;
}

const count = (text, re) => (text.match(re) ?? []).length;
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** Current per-file counts for every marker kind, plus bypass flags and protected-file hashes. */
export function scan(root = REPO_ROOT) {
  const out = { suppression: {}, skip: {}, focus: {}, bypass: {}, protected: {} };
  const files = SCAN_DIRS.flatMap((d) => walk(root, d, [])).filter((f) => !SELF.has(f));
  for (const f of files) {
    const text = readFileSync(path.join(root, f), "utf8");
    for (const [kind, re] of Object.entries(MARKERS)) {
      if (kind !== "suppression" && !TEST_CODE.test(f)) continue;
      const n = count(text, re);
      if (n > 0) out[kind][f] = n;
    }
  }
  const workflows = existsSync(path.join(root, ".github/workflows"))
    ? readdirSync(path.join(root, ".github/workflows")).filter((f) => /\.ya?ml$/.test(f)).map((f) => `.github/workflows/${f}`)
    : [];
  for (const f of [...workflows, "package.json"]) {
    const n = count(readFileSync(path.join(root, f), "utf8"), BYPASS);
    if (n > 0) out.bypass[f] = n;
  }
  for (const f of PROTECTED) {
    out.protected[f] = existsSync(path.join(root, f)) ? sha(readFileSync(path.join(root, f), "utf8")) : null;
  }
  return out;
}

export function readBaseline(root = REPO_ROOT) {
  const abs = path.join(root, BASELINE_PATH);
  return existsSync(abs) ? JSON.parse(readFileSync(abs, "utf8")) : null;
}

const FIX = {
  suppression: "remove the suppression and fix the underlying lint or type error",
  skip: "make the test pass, or delete it if the behaviour it tested is gone; never skip it",
  focus: "remove `.only`: a focused test makes every other test in the run silently skip",
  bypass: "remove the flag so a failing step fails the job",
};

/** Every violation, each naming its fix. Empty means the guards are intact. */
export function guardProblems(root = REPO_ROOT) {
  const base = readBaseline(root);
  if (!base) return [`${BASELINE_PATH} is missing. FIX: run node scripts/golden-guards.mjs record and commit it`];
  const now = scan(root);
  const problems = [];
  for (const kind of ["suppression", "skip", "focus", "bypass"]) {
    for (const [f, n] of Object.entries(now[kind])) {
      const allowed = kind === "focus" ? 0 : (base[kind]?.[f] ?? 0);
      if (n > allowed) problems.push(`${f}: ${n} ${kind} marker(s), ${allowed} allowed (ADR golden-0004). FIX: ${FIX[kind]}`);
    }
  }
  for (const f of zeroToleranceFiles()) {
    if (!existsSync(path.join(root, f))) continue;
    const text = readFileSync(path.join(root, f), "utf8");
    for (const [kind, re] of Object.entries(MARKERS)) {
      if (kind !== "suppression" && !TEST_CODE.test(f)) continue;
      if (count(text, re) > 0) problems.push(`${f} is a golden-path proof or guard file and may not carry any ${kind} marker. FIX: ${FIX[kind]}`);
    }
  }
  for (const f of PROTECTED) {
    if (now.protected[f] !== base.protected?.[f]) {
      problems.push(
        `${f} is a protected guard file and changed (ADR golden-0004). FIX: if the change is intended and does not weaken a guard, run node scripts/golden-guards.mjs record; the baseline change is routed to the code owner for review`,
      );
    }
  }
  return problems;
}

/** Re-record. Never raises a count: a higher count is a violation to fix, not to baseline. */
export function record(root = REPO_ROOT) {
  const base = readBaseline(root) ?? { suppression: {}, skip: {}, bypass: {} };
  const now = scan(root);
  const refused = [];
  const next = { $comment: "Generated by `node scripts/golden-guards.mjs record`. Counts may only go down: ADR golden-0004.", protected: now.protected };
  const first = !readBaseline(root);
  for (const kind of ["suppression", "skip", "bypass"]) {
    next[kind] = {};
    for (const [f, n] of Object.entries(now[kind])) {
      const was = base[kind]?.[f] ?? 0;
      if (!first && n > was) {
        refused.push(`${f}: ${kind} ${was} -> ${n}`);
        if (was > 0) next[kind][f] = was;
      } else next[kind][f] = n;
    }
  }
  if (Object.keys(now.focus).length) refused.push(...Object.keys(now.focus).map((f) => `${f}: .only is never baselined`));
  writeFileSync(path.join(root, BASELINE_PATH), `${JSON.stringify(next, null, 2)}\n`);
  return refused;
}

if (process.argv[1] && process.argv[1].endsWith("golden-guards.mjs")) {
  const cmd = process.argv[2] ?? "check";
  if (cmd === "record") {
    const refused = record();
    for (const r of refused) console.error(`refused (counts may only go down): ${r}`);
    process.exit(refused.length ? 1 : 0);
  }
  const problems = guardProblems();
  for (const p of problems) console.error(p);
  if (!problems.length) console.log("guards intact");
  process.exit(problems.length ? 1 : 0);
}
