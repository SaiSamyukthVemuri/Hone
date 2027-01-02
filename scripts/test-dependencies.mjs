#!/usr/bin/env node

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDocsPath } from "./docs-paths.mjs";

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|\.[cm]?[jt]sx?$/;
const UNIT_TEST = /\.(test|spec)\.[cm]?[jt]sx?$/;
const IMPORT_EXT = ["", ".ts", ".tsx", ".mts", ".mjs", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js"];
const SOURCE_TARGET = /^(app|lib|components|hooks|types|scripts|supabase|middleware\.[cm]?[jt]s$)/;
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "test-results", "playwright-report"]);
const NOT_A_READER = new Set(["tests/ci/classify-changes.test.ts"]);
const ENUMERATES = /\b(readdirSync|readdir|opendirSync|opendir|globSync|glob)\s*\(|\bls-files\b/;
const TOUCHES_DOCS = /\.md\b|["'`]docs["'`/]|\bdocs\//;

const toPosix = (p) => p.split(path.sep).join("/");

function walk(root, rel, out = { files: [], dirs: [] }) {
  let entries;
  try {
    entries = readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.dirs.push(child);
      walk(root, child, out);
    } else if (entry.isFile()) out.files.push(child);
  }
  return out;
}

function indexOf(root) {
  const { files, dirs } = walk(root, "");
  const top = new Set(dirs.filter((d) => !d.includes("/")));
  return { files: new Set(files), fileList: files.sort(), dirs: new Set(dirs), top };
}

function normalise(fromDir, candidate) {
  const cleaned = candidate.replace(/^\$\{[^}]*\}\/?/, "");
  if (!cleaned || /\$\{/.test(cleaned)) return null;
  const base = /^\.\.?\//.test(cleaned) ? fromDir : "";
  const rel = toPosix(path.posix.normalize(path.posix.join(base, cleaned)));
  if (rel === "." || rel.startsWith("../") || path.isAbsolute(rel)) return null;
  return rel;
}

function resolveImport(idx, fromDir, spec) {
  let base;
  if (spec.startsWith("@/")) base = spec.slice(2);
  else if (spec.startsWith("./") || spec.startsWith("../")) base = normalise(fromDir, spec);
  else return null;
  if (!base) return null;
  for (const ext of IMPORT_EXT) {
    if (idx.files.has(base + ext)) return base + ext;
  }
  return null;
}

const STRING = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
const IMPORT_SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'])([^"'\n]+)\1/g;
const JOIN_CALL = /\b(?:join|resolve)\s*\(([^()]*)\)/g;

const COMMENT_LINES = /^[ \t]*(\/\/|\/\*|\*).*$/gm;
const withoutCommentLines = (text) => text.replace(COMMENT_LINES, "");

function attributable(idx, rel, isDoc) {
  if (idx.files.has(rel)) return true;
  if (!/^[A-Za-z0-9_.@()[\]+-]+(\/[A-Za-z0-9_.@()[\]+-]+)*$/.test(rel)) return false;
  const segments = rel.split("/");
  if (segments.length === 1) return /^[A-Z][A-Z0-9_]*\.md$/.test(rel) && isDoc(rel);
  return idx.top.has(segments[0]);
}

const PATHLIKE = /^[^\s"'`<>|*?]{1,300}$/;

function namedPaths(idx, file, text, isDoc) {
  const fromDir = path.posix.dirname(file);
  const files = new Set();
  const dirs = new Set();
  const consider = (candidate) => {
    if (!PATHLIKE.test(candidate)) return;
    if (!candidate.includes("/") && !candidate.includes(".") && !idx.top.has(candidate)) return;
    const rel = normalise(fromDir, candidate);
    if (!rel) return;
    if (idx.dirs.has(rel)) dirs.add(rel);
    else if (/\.[A-Za-z0-9]+$/.test(candidate) && attributable(idx, rel, isDoc)) files.add(rel);
  };
  const joinedSpans = [];
  for (const m of text.matchAll(JOIN_CALL)) {
    const parts = [...m[1].matchAll(STRING)].map((s) => s[2]);
    if (parts.length > 1) {
      consider(parts.join("/"));
      joinedSpans.push([m.index, m.index + m[0].length]);
    }
  }
  let span = 0;
  for (const m of text.matchAll(STRING)) {
    while (span < joinedSpans.length && joinedSpans[span][1] <= m.index) span++;
    const inside = span < joinedSpans.length && m.index >= joinedSpans[span][0];
    if (!inside) consider(m[2]);
  }
  return { files, dirs };
}

const DECL = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g;
const LITERAL = /^(["'])((?:\\.|(?!\1)[^\\\n])*)\1$|^`([^`$]*)`$/;
const CALL = /^(?:path\s*\.\s*)?(?:join|resolve)\s*\(/;

function parenSpan(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return [text.slice(open + 1, i), i + 1];
    else if (ch === '"' || ch === "'" || ch === "`") {
      for (i++; i < text.length && text[i] !== ch; i++) if (text[i] === "\\") i++;
    }
  }
  return null;
}

function splitArgs(inner) {
  const args = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      for (; j < inner.length && inner[j] !== ch; j++) if (inner[j] === "\\") j++;
      cur += inner.slice(i, j + 1);
      i = j;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (ch === "," && depth === 0) {
      args.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim() !== "") args.push(cur.trim());
  return args;
}

const literalValue = (arg) => {
  const m = LITERAL.exec(arg);
  return m ? (m[2] ?? m[3]) : null;
};

function directoryConstantReads(idx, file, code) {
  const fromDir = path.posix.dirname(file);
  const files = new Set();
  const dirs = new Set();
  if (!code.includes("join") && !code.includes("resolve") && !code.includes("${")) return { files, dirs };
  const constants = new Map();
  const decls = [];
  for (const m of code.matchAll(DECL)) {
    const start = m.index + m[0].length;
    const rest = code.slice(start);
    let dir = null;
    const lit = /^(["'`])/.test(rest) ? literalValue((/^(["'])(?:\\.|(?!\1)[^\\\n])*\1|^`[^`$]*`/.exec(rest) ?? [""])[0]) : null;
    if (lit !== null) dir = normalise(fromDir, lit);
    else if (CALL.test(rest)) {
      const span = parenSpan(rest, rest.indexOf("("));
      if (span) {
        const args = splitArgs(span[0]);
        let base = "";
        const parts = [];
        let ok = args.length > 0;
        args.forEach((arg, i) => {
          const v = literalValue(arg);
          if (v !== null) parts.push(v);
          else if (i === 0 && /^(?:__dirname|import\.meta\.dirname)$/.test(arg)) base = fromDir;
          else if (i === 0 && constants.has(arg)) base = constants.get(arg);
          else if (i !== 0) ok = false;
        });
        if (ok && parts.length) dir = toPosix(path.posix.normalize(path.posix.join(base, ...parts)));
      }
    }
    if (dir && dir !== "." && !dir.startsWith("../") && idx.dirs.has(dir)) {
      constants.set(m[1], dir);
      decls.push({ name: m[1], at: m.index, end: start });
    }
  }
  for (const { name, end } of decls) {
    const dir = constants.get(name);
    for (const use of code.slice(end).matchAll(new RegExp(`(?<![\\w$.])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`, "g"))) {
      const at = end + use.index;
      const before = code.slice(Math.max(0, at - 40), at);
      const after = code.slice(at + name.length);
      let path_ = null;
      if (/(?:\bjoin|\bresolve)\s*\(\s*$/.test(before)) {
        const open = code.lastIndexOf("(", at);
        const span = parenSpan(code, open);
        const tail = span ? splitArgs(span[0]).slice(1) : null;
        const lits = tail ? tail.map(literalValue) : [null];
        if (tail && lits.every((v) => v !== null)) path_ = [dir, ...lits].join("/");
      } else if (/\$\{\s*$/.test(before)) {
        const m = /^\s*\}([^`$]*)`/.exec(after);
        if (m) path_ = `${dir}${m[1].startsWith("/") ? "" : "/"}${m[1]}`;
      }
      if (path_ === null) {
        dirs.add(dir);
        continue;
      }
      const rel = toPosix(path.posix.normalize(path_));
      if (idx.dirs.has(rel)) dirs.add(rel);
      else if (/\.[A-Za-z0-9]+$/.test(rel)) files.add(rel);
      else dirs.add(dir);
    }
  }
  return { files, dirs };
}

function importedPaths(idx, file, text) {
  const fromDir = path.posix.dirname(file);
  const found = new Set();
  for (const m of text.matchAll(IMPORT_SPEC)) {
    const rel = resolveImport(idx, fromDir, m[2]);
    if (rel) found.add(rel);
  }
  return found;
}

const sortObject = (map) =>
  Object.fromEntries([...map.keys()].sort().map((k) => [k, [...map.get(k)].sort()]));

const addEdge = (map, target, test) => {
  if (!map.has(target)) map.set(target, new Set());
  map.get(target).add(test);
};

export function scanTestDependencies(root, isDoc, scope = "all") {
  if (typeof isDoc !== "function") throw new TypeError("scanTestDependencies(root, isDoc): isDoc is required");
  const idx = indexOf(root);
  const db = new Map();
  const dbDirs = new Map();
  const dbRootWalkers = new Map();
  const docReaders = new Map();
  const docReaderDirs = new Map();
  const docWildcard = new Set();

  for (const file of idx.fileList.filter((f) => f.startsWith("tests/") && TEST_FILE.test(f) && !NOT_A_READER.has(f))) {
    const isDb = file.startsWith("tests/db/");
    const isUnit = !isDb && UNIT_TEST.test(file);
    if (scope === "db" && !isDb) continue;
    if (scope === "docs" && !isUnit) continue;
    const text = readFileSync(path.join(root, file), "utf8");
    const code = withoutCommentLines(text);
    const { files: literalFiles, dirs } = namedPaths(idx, file, code, isDoc);
    const viaConstant = directoryConstantReads(idx, file, code);
    const named = new Set([...literalFiles, ...viaConstant.files]);
    const enumerates = (code.includes("readdir") || code.includes("opendir") || code.includes("glob") || code.includes("ls-files")) && ENUMERATES.test(code);
    const notTests = (d) => d !== "tests" && !d.startsWith("tests/");
    const listedDirs = [...new Set([...(enumerates ? [...dirs] : []), ...viaConstant.dirs])].filter(notTests);

    if (isDb) {
      for (const target of [...importedPaths(idx, file, text), ...named]) {
        if (SOURCE_TARGET.test(target) && !target.endsWith(".md")) addEdge(db, target, file);
      }
      for (const dir of listedDirs) {
        if (!SOURCE_TARGET.test(dir)) continue;
        addEdge(dir.includes("/") ? dbDirs : dbRootWalkers, dir, file);
      }
    } else if (isUnit) {
      for (const target of named) {
        if (isDoc(target) && !target.startsWith("tests/")) addEdge(docReaders, target, file);
      }
      for (const dir of listedDirs) if (isDoc(`${dir}/x`)) addEdge(docReaderDirs, dir, file);
      if (enumerates && TOUCHES_DOCS.test(code)) docWildcard.add(file);
    }
  }

  return {
    db: sortObject(db),
    dbDirs: sortObject(dbDirs),
    dbRootWalkers: sortObject(dbRootWalkers),
    docReaders: sortObject(docReaders),
    docReaderDirs: sortObject(docReaderDirs),
    docWildcard: [...docWildcard].sort(),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.stdout.write(`${JSON.stringify(scanTestDependencies(process.cwd(), isDocsPath), null, 2)}\n`);
}
