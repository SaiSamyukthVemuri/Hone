#!/usr/bin/env node
// Which unit tests the merge check runs for a diff.
//
// Shape: selectTests(changed, { root }) ->
//   { mode: "docs" | "code" | "full-unit", tests: string[], why: Record<test, reason> }
//
// The merge check is the light, per-merge half of D3. The release train runs
// the WHOLE unit suite before anything reaches production, so this selection
// only narrows merge feedback; it never decides what production is tested on.
//
// A test is selected when any of these holds:
//   changed  - the test file itself changed;
//   guard    - it lives in a repo-wide guard directory (these read other files);
//   scanner  - it walks a directory, so no path in the diff can rule it out;
//   imports  - it imports a changed file, directly or through other modules;
//   names    - its text names a changed file's repo path (source-contract tests
//              read files rather than import them, so the import graph misses them).
// "full-unit" runs everything: package.json, the lockfile, tsconfig and the
// vitest config change what every test sees, which no per-file rule can follow.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { buildPlan } from "../ci-plan.mjs";

// Repo-wide guard directories that run on every code diff.
export const GUARD_DIRS = [
  "tests/docs", "tests/source-guards", "tests/security", "tests/dependencies", "tests/audits",
];
// Guard directories that only watch one area: they run when the diff touches it.
// (Replayed over 28 days of real unit failures: outside these triggers they
// caught nothing the import graph, the names rule or the records suites missed.)
export const AREA_GUARDS = [
  { dir: "tests/ci", when: /^(\.github\/|scripts\/|e2e[^/]*\/|playwright[^/]*\.ts$|vitest[^/]*\.ts$|tests\/ci\/)/ },
  { dir: "tests/migrations", when: /^(supabase\/|tests\/migrations\/)/ },
  { dir: "tests/openwiki", when: /^(openwiki\/|AGENTS\.md$|\.openwikiignore$|tests\/openwiki\/)/ },
];
// The release-record suites: they caught the most real failures, on every kind of diff.
const RECORDS = ["tests/ci/pr-release-receipt.test.ts", "tests/ci/records-preflight.test.ts"];
const DOCS_ALWAYS = ["tests/docs", ...RECORDS];
const FULL_UNIT = /^(package\.json|package-lock\.json|tsconfig[^/]*\.json|vitest\.config\.ts)$/;
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const SKIP_ANYWHERE = new Set(["node_modules", ".next", ".git"]);
const SKIP_AT_ROOT = new Set(["openwiki", "public", "playwright-report", "test-results", "junit-results"]);
const SCANNER = /\breaddirSync\b|\bglobSync\b|\bfs\.glob\b|\bopendirSync\b/;
const SPEC = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]|vi\.(?:mock|doMock|importActual)\(\s*['"]([^'"]+)['"]/g;
const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", "/index.ts", "/index.tsx", "/index.js"];

export const isUnitTest = (f) => /^tests\/.+\.test\.ts$/.test(f) && !f.startsWith("tests/db/");

function walk(root, dir = "", out = []) {
  for (const name of readdirSync(path.join(root, dir))) {
    if (SKIP_ANYWHERE.has(name) || (dir === "" && SKIP_AT_ROOT.has(name))) continue;
    const rel = dir ? `${dir}/${name}` : name;
    const st = statSync(path.join(root, rel));
    if (st.isDirectory()) walk(root, rel, out);
    else if (CODE_EXT.test(name)) out.push(rel);
  }
  return out;
}

function resolveSpec(root, from, spec) {
  let base;
  if (spec.startsWith("@/")) base = spec.slice(2);
  else if (spec.startsWith(".")) base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  else return null; // a package, not a repo file
  for (const s of RESOLVE_SUFFIXES) {
    const cand = base + s;
    if (existsSync(path.join(root, cand)) && statSync(path.join(root, cand)).isFile()) return cand;
  }
  return null;
}

/** Reverse import graph: file -> the repo files that import it. */
export function importers(root, files) {
  const rev = new Map();
  for (const f of files) {
    const text = readFileSync(path.join(root, f), "utf8");
    for (const m of text.matchAll(SPEC)) {
      const dep = resolveSpec(root, f, m.slice(1).find(Boolean));
      if (!dep) continue;
      if (!rev.has(dep)) rev.set(dep, new Set());
      rev.get(dep).add(f);
    }
  }
  return rev;
}

export function selectTests(changed, { root = process.cwd() } = {}) {
  const plan = buildPlan(changed);
  if (changed.some((f) => FULL_UNIT.test(f))) return { mode: "full-unit", plan, tests: [], why: {} };
  const docs = changed.length === 0 || plan.classification.docs_only;

  const files = walk(root);
  const unit = files.filter(isUnitTest);
  const why = {};
  const add = (t, reason) => { if (!why[t]) why[t] = reason; };
  const texts = new Map(unit.map((t) => [t, readFileSync(path.join(root, t), "utf8")]));
  const needles = changed.flatMap((f) => [f, f.replace(/\.[^./]+$/, "")]).filter((n) => n.includes("/"));
  const names = () => { for (const [t, text] of texts) if (needles.some((n) => text.includes(n))) add(t, "names"); };

  for (const f of changed) if (isUnitTest(f) && unit.includes(f)) add(f, "changed");
  if (docs) {
    // What CI's docs path runs today: the docs guards, the records suites, the
    // docs reader tests ci:plan names, and any test that names a changed document.
    for (const t of unit) if (DOCS_ALWAYS.some((d) => t === d || t.startsWith(d + "/"))) add(t, "guard");
    for (const t of plan.classification.docs_reader_tests ?? []) if (texts.has(t)) add(t, "docs-reader");
    names();
    return { mode: "docs", plan, tests: Object.keys(why).sort(), why };
  }
  for (const t of unit) if (GUARD_DIRS.some((d) => t.startsWith(d + "/")) || RECORDS.includes(t)) add(t, "guard");
  for (const { dir, when } of AREA_GUARDS) {
    if (changed.some((f) => when.test(f))) for (const t of unit) if (t.startsWith(dir + "/")) add(t, "guard");
  }
  for (const [t, text] of texts) if (SCANNER.test(text) && !AREA_GUARDS.some(({ dir }) => t.startsWith(dir + "/"))) add(t, "scanner");

  // imports: walk the reverse graph from every changed file
  const rev = importers(root, files);
  const seen = new Set(changed);
  const queue = [...changed];
  while (queue.length) {
    const f = queue.shift();
    for (const imp of rev.get(f) ?? []) {
      if (seen.has(imp)) continue;
      seen.add(imp);
      if (isUnitTest(imp)) add(imp, "imports");
      queue.push(imp);
    }
  }

  // names: a test whose text names a changed file's path (with or without extension)
  names();

  return { mode: "code", plan, tests: Object.keys(why).sort(), why };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const changed = process.argv.slice(2);
  const r = selectTests(changed);
  const by = {};
  for (const reason of Object.values(r.why)) by[reason] = (by[reason] ?? 0) + 1;
  console.log(JSON.stringify({ mode: r.mode, tier: r.plan.classification.baselineRiskTier, count: r.tests.length, by }, null, 1));
}
