import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";

const SCAN_ROOTS = ["app", "components", "lib", "hooks"];
const ROOT_FILES = ["middleware.ts", "instrumentation.ts"];
const SOURCE = /\.(ts|tsx)$/;

export const ENTRY_NAME = /(^|\/)(page|route|layout|template|error|global-error|loading|not-found|default|opengraph-image|twitter-image|icon|apple-icon|sitemap|robots|manifest)\.(ts|tsx)$/;
export const isEntry = (f) => ROOT_FILES.includes(f) || (f.startsWith("app/") && ENTRY_NAME.test(f));

const OUTSIDE = (f) => /^(e2e[\w-]*|scripts|playwright[\w.-]*|next\.config[\w.]*|vitest[\w.-]*)(\/|\.|$)/.test(f);

function walk(root, dir, out) {
  const abs = path.join(root, dir);
  if (!existsSync(abs)) return;
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next") continue;
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) walk(root, rel, out);
    else if (SOURCE.test(e.name)) out.push(rel);
  }
}

function walkAny(root, dir, out) {
  const abs = path.join(root, dir);
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next") continue;
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) walkAny(root, rel, out);
    else if (/\.(ts|tsx|mjs|js|cjs)$/.test(e.name)) out.push(rel);
  }
}

function resolve(root, from, spec) {
  const base = spec.startsWith("@/") ? path.join(root, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(path.join(root, from)), spec) : null;
  if (!base) return null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (existsSync(c) && statSync(c).isFile()) return path.relative(root, c).split(path.sep).join("/");
  }
  return null;
}

const EDGE = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']([^"']+)["']/g;

export function buildImportGraph(root) {
  const files = [];
  for (const d of SCAN_ROOTS) walk(root, d, files);
  for (const f of ROOT_FILES) if (existsSync(path.join(root, f))) files.push(f);
  const importedBy = new Map();
  for (const f of files) {
    const src = readFileSync(path.join(root, f), "utf8");
    for (const m of src.matchAll(EDGE)) {
      const target = resolve(root, f, m[1]);
      if (!target) continue;
      if (!importedBy.has(target)) importedBy.set(target, new Set());
      importedBy.get(target).add(f);
    }
  }
  const outsideImporters = new Map();
  const outsideFiles = [];
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (d.isDirectory() && /^(e2e[\w-]*|scripts)$/.test(d.name)) walkAny(root, d.name, outsideFiles);
  }
  for (const f of readdirSync(root)) if (/\.(ts|tsx|mjs|js|cjs)$/.test(f) && !ROOT_FILES.includes(f)) outsideFiles.push(f);
  for (const f of outsideFiles) {
    let src;
    try { src = readFileSync(path.join(root, f), "utf8"); } catch { continue; }
    for (const m of src.matchAll(EDGE)) {
      const target = resolve(root, f, m[1]);
      if (!target) continue;
      if (!outsideImporters.has(target)) outsideImporters.set(target, new Set());
      outsideImporters.get(target).add(f);
    }
  }
  return { root, files: new Set(files), importedBy, outsideImporters };
}

export function reachingEntries(graph, file) {
  const seen = new Set([file]);
  const stack = [file];
  const entries = new Set();
  const outside = new Set();
  if (isEntry(file)) entries.add(file);
  while (stack.length) {
    const x = stack.pop();
    for (const o of graph.outsideImporters.get(x) ?? []) outside.add(o);
    for (const y of graph.importedBy.get(x) ?? []) {
      if (seen.has(y)) continue;
      seen.add(y);
      stack.push(y);
      if (isEntry(y)) entries.add(y);
    }
  }
  return { entries: [...entries].sort(), outside: [...outside].sort(), reached: seen.size - 1 };
}

export { OUTSIDE };

const ALL_SOURCE = /\.(ts|tsx|mjs|js|cjs)$/;
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", ".claude", "junit-results", "playwright-report", "test-results", "coverage"]);
function walkRepo(root, dir, out) {
  for (const e of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const rel = dir ? path.posix.join(dir, e.name) : e.name;
    if (e.isDirectory()) walkRepo(root, rel, out);
    else if (ALL_SOURCE.test(e.name)) out.push(rel);
  }
}

function* repoTargets(root, file) {
  let src;
  try { src = readFileSync(path.join(root, file), "utf8"); } catch { return; }
  for (const m of src.matchAll(EDGE)) {
    const target = resolve(root, file, m[1]);
    if (target) yield target;
  }
}

const repoGraphs = new Map();
function repoImporters(root) {
  if (repoGraphs.has(root)) return repoGraphs.get(root);
  const files = [];
  walkRepo(root, "", files);
  const importedBy = new Map();
  for (const f of files) {
    for (const t of repoTargets(root, f)) {
      if (!importedBy.has(t)) importedBy.set(t, new Set());
      importedBy.get(t).add(f);
    }
  }
  const g = { importedBy, files: new Set(files) };
  repoGraphs.set(root, g);
  return g;
}

export function dbHelperReach(root, file) {
  const g = repoImporters(root);
  if (!g.files.has(file)) return { provable: false, lanes: [], other: [file] };
  const seen = new Set([file]);
  const stack = [file];
  const lanes = new Set();
  const other = [];
  while (stack.length) {
    const x = stack.pop();
    for (const y of g.importedBy.get(x) ?? []) {
      if (seen.has(y)) continue;
      seen.add(y);
      if (y.startsWith("tests/db/helpers/")) stack.push(y);
      else if (y.startsWith("tests/db/") || y.startsWith("tests/dependencies/")) continue;
      else if (y.startsWith("e2e-payment/")) { lanes.add("payment"); stack.push(y); }
      else if (y.startsWith("e2e-mobile/")) { lanes.add("mobile"); stack.push(y); }
      else if (y.startsWith("e2e-google/")) { lanes.add("google_calendar"); stack.push(y); }
      else other.push(y);
    }
  }
  return { provable: other.length === 0, lanes: [...lanes].sort(), other: other.sort() };
}

export function forwardClosure(root, seeds) {
  const dirs = new Map();
  function isRepoSource(file) {
    if (typeof file !== "string" || !ALL_SOURCE.test(file)) return false;
    const parts = file.split("/");
    let dir = path.join(root, "");
    for (const [i, name] of parts.entries()) {
      if (SKIP_DIRS.has(name)) return false;
      if (!dirs.has(dir)) {
        const entries = readdirSync(dir, { withFileTypes: true });
        dirs.set(dir, new Map(entries.map((e) => [e.name, e])));
      }
      const entry = dirs.get(dir).get(name);
      const needsDirectory = i < parts.length - 1;
      if (!entry || entry.isDirectory() !== needsDirectory) return false;
      dir = path.join(dir, name);
    }
    return true;
  }

  const seen = new Set(seeds.filter(isRepoSource));
  const stack = [...seen];
  while (stack.length) {
    for (const target of repoTargets(root, stack.pop())) {
      if (seen.has(target)) continue;
      seen.add(target);
      if (isRepoSource(target)) stack.push(target);
    }
  }
  return seen;
}

export function reverseClosure(root, seeds) {
  const g = buildImportGraph(root);
  const seen = new Set(seeds);
  const stack = [...seeds];
  while (stack.length) {
    const x = stack.pop();
    for (const y of g.importedBy.get(x) ?? []) {
      if (seen.has(y)) continue;
      seen.add(y);
      stack.push(y);
    }
    for (const o of g.outsideImporters.get(x) ?? []) seen.add(o);
  }
  return seen;
}
