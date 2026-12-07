#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { availableParallelism } from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import ts from "typescript";
import { exemptionReason, isExcludedPath, isFrozenPath, isSourcePath } from "./policy.mjs";

export const BASELINE_PATH = "scripts/comments/baseline.json";

export function listSourceFiles(root) {
  return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\0")
    .filter((p) => p && isSourcePath(p) && !isExcludedPath(p));
}

function scriptComments(path, code) {
  const kind = /\.[jt]sx$/.test(path) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, false, kind);
  const seen = new Map();
  const emptyJsx = [];
  const add = (ranges) => {
    for (const r of ranges ?? []) if (!seen.has(r.pos)) seen.set(r.pos, r);
  };
  const jsxText = [];
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.JsxText) {
      jsxText.push([node.pos, node.end]);
      return;
    }
    add(ts.getLeadingCommentRanges(code, node.pos));
    if (node.kind < ts.SyntaxKind.FirstNode || node.kind === ts.SyntaxKind.EndOfFileToken) {
      add(ts.getTrailingCommentRanges(code, node.end));
      return;
    }
    if (node.kind === ts.SyntaxKind.JsxExpression && !node.expression) emptyJsx.push([node.getStart(sf), node.end]);
    for (const child of node.getChildren(sf)) visit(child);
  };
  visit(sf);
  const inEmptyJsx = (r) => emptyJsx.some(([from, to]) => from < r.pos && r.end < to);
  return [...seen.values()]
    .filter((r) => !jsxText.some(([from, to]) => from <= r.pos && r.pos < to))
    .sort((a, b) => a.pos - b.pos)
    .map((r) => {
      const line = r.kind === ts.SyntaxKind.SingleLineCommentTrivia;
      return { kind: line ? "line" : "block", start: r.pos, end: r.end, jsx: inEmptyJsx(r), value: code.slice(r.pos + 2, line ? r.end : r.end - 2) };
    });
}

function sqlComments(code) {
  const out = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === "'" || ch === '"') {
      i++;
      while (i < code.length) {
        if (code[i] === ch && code[i + 1] === ch) i += 2;
        else if (code[i] === ch) break;
        else i++;
      }
      i++;
    } else if (ch === "-" && next === "-") {
      const start = i;
      while (i < code.length && code[i] !== "\n") i++;
      out.push({ kind: "line", start, end: i, value: code.slice(start + 2, i) });
    } else if (ch === "/" && next === "*") {
      const start = i;
      let depth = 0;
      while (i < code.length) {
        if (code[i] === "/" && code[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (code[i] === "*" && code[i + 1] === "/") {
          depth--;
          i += 2;
          if (depth === 0) break;
        } else i++;
      }
      out.push({ kind: "block", start, end: i, value: code.slice(start + 2, i - 2) });
    } else i++;
  }
  return out;
}

function lineStarts(code) {
  const starts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === "\n") starts.push(i + 1);
  return starts;
}

function lineOf(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function fileComments(path, code) {
  const raw = path.endsWith(".sql") ? sqlComments(code) : scriptComments(path, code);
  const starts = lineStarts(code);
  return raw.map((c) => {
    const line = lineOf(starts, c.start);
    const endLine = lineOf(starts, Math.max(c.start, c.end - 1));
    const lineEnd = endLine + 1 < starts.length ? starts[endLine + 1] - 1 : code.length;
    const before = code.slice(starts[line], c.start);
    const after = code.slice(c.end, lineEnd);
    const jsxWrapped = Boolean(c.jsx);
    const bare = (s) => s.replace(/[{}]/g, "").trim() === "";
    const wholeLine = jsxWrapped ? bare(before) && bare(after) : before.trim() === "" && after.trim() === "";
    return {
      file: path,
      line: line + 1,
      endLine: endLine + 1,
      kind: c.kind,
      start: c.start,
      end: c.end,
      wholeLine,
      jsxWrapped,
      exempt: exemptionReason(c.value),
      frozen: isFrozenPath(path),
      text: c.value,
    };
  });
}

function scan(root, files) {
  const comments = [];
  const failures = [];
  for (const file of files) {
    try {
      comments.push(...fileComments(file, readFileSync(resolve(root, file), "utf8")));
    } catch (error) {
      failures.push({ file, error: String(error.message ?? error).split("\n")[0] });
    }
  }
  return { comments, failures };
}

export async function census(root, files = listSourceFiles(root)) {
  const workers = Math.max(1, Math.min(8, availableParallelism() - 1));
  const chunks = Array.from({ length: workers }, (_, i) => files.filter((_, j) => j % workers === i));
  const results = await Promise.all(
    chunks.map(
      (chunk) =>
        new Promise((done, fail) => {
          const worker = new Worker(new URL(import.meta.url), { workerData: { root, files: chunk } });
          worker.once("message", done);
          worker.once("error", fail);
        }),
    ),
  );
  return {
    files,
    comments: results.flatMap((r) => r.comments).sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start),
    failures: results.flatMap((r) => r.failures),
  };
}

export function countsByFile(comments) {
  const counts = {};
  for (const c of comments) {
    if (c.exempt) continue;
    counts[c.file] = (counts[c.file] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

export function readBaseline(root) {
  try {
    return JSON.parse(readFileSync(resolve(root, BASELINE_PATH), "utf8"));
  } catch {
    return {};
  }
}

export function ratchetViolations(counts, baseline) {
  const grown = [];
  const stale = [];
  for (const [file, count] of Object.entries(counts)) {
    const allowed = baseline[file] ?? 0;
    if (count > allowed) grown.push({ file, count, allowed });
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    const count = counts[file] ?? 0;
    if (count < allowed) stale.push({ file, count, allowed });
  }
  return { grown, stale };
}

export function removalRanges(code, comments) {
  const starts = lineStarts(code);
  return comments.map((c) => {
    const line = c.line - 1;
    const endLine = c.endLine - 1;
    if (c.wholeLine) {
      const from = starts[line];
      const to = endLine + 1 < starts.length ? starts[endLine + 1] : code.length;
      return [from, to];
    }
    let from = c.start;
    let to = c.end;
    if (c.jsxWrapped) {
      from = code.lastIndexOf("{", from);
      to = code.indexOf("}", to) + 1;
    }
    while (from > starts[line] && /[ \t]/.test(code[from - 1])) from--;
    return [from, to];
  });
}

export function deleteComments(code, comments) {
  const merged = [];
  for (const [from, to] of removalRanges(code, comments).sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  const ranges = merged.reverse();
  let out = code;
  for (const [from, to] of ranges) out = out.slice(0, from) + out.slice(to);
  return out.replace(/\n[ \t]*\n([ \t]*\n)+/g, "\n\n").replace(/(\{|\(|\[)\n[ \t]*\n/g, "$1\n").replace(/\n[ \t]*\n([ \t]*[}\])])/g, "\n$1");
}

function blankAround(lines, first, last) {
  const prev = first > 0 ? lines[first - 1].trim() === "" : true;
  const next = last + 1 < lines.length ? lines[last + 1].trim() === "" : true;
  return prev && next ? 1 : 0;
}

export function estimate(root, comments) {
  const byDir = {};
  const bucket = (file) => {
    const top = file.split("/")[0];
    return file.includes("/") ? top : "(root)";
  };
  const linesCache = new Map();
  const totals = { files: 0, lines: 0 };
  for (const c of comments) {
    const dir = isFrozenPath(c.file) ? "supabase (frozen)" : bucket(c.file);
    byDir[dir] ??= { comments: 0, exempt: 0, wholeLineComments: 0, trailingComments: 0, commentLines: 0, orphanBlankLines: 0 };
    const d = byDir[dir];
    if (c.exempt) {
      d.exempt++;
      continue;
    }
    d.comments++;
    if (c.wholeLine) {
      d.wholeLineComments++;
      d.commentLines += c.endLine - c.line + 1;
    } else d.trailingComments++;
  }
  const byFile = new Map();
  for (const c of comments) {
    if (c.exempt || !c.wholeLine) continue;
    if (!byFile.has(c.file)) byFile.set(c.file, []);
    byFile.get(c.file).push(c);
  }
  for (const [file, list] of byFile) {
    if (!linesCache.has(file)) linesCache.set(file, readFileSync(resolve(root, file), "utf8").split("\n"));
    const lines = linesCache.get(file);
    list.sort((a, b) => a.line - b.line);
    let runStart = list[0].line;
    let runEnd = list[0].endLine;
    const runs = [];
    for (const c of list.slice(1)) {
      if (c.line <= runEnd + 1) runEnd = Math.max(runEnd, c.endLine);
      else {
        runs.push([runStart, runEnd]);
        runStart = c.line;
        runEnd = c.endLine;
      }
    }
    runs.push([runStart, runEnd]);
    const dir = isFrozenPath(file) ? "supabase (frozen)" : bucket(file);
    for (const [a, b] of runs) byDir[dir].orphanBlankLines += blankAround(lines, a - 1, b - 1);
  }
  for (const file of new Set(comments.map((c) => c.file))) {
    if (!linesCache.has(file)) linesCache.set(file, readFileSync(resolve(root, file), "utf8").split("\n"));
    totals.files++;
    totals.lines += linesCache.get(file).length;
  }
  return { byDir, totals };
}

async function main() {
  const root = process.cwd();
  const args = process.argv.slice(2);
  const { files, comments, failures } = await census(root);
  if (failures.length) console.error(`parse failures: ${failures.length}`, failures.slice(0, 5));
  if (args.includes("--json")) {
    const out = args[args.indexOf("--json") + 1];
    writeFileSync(out, JSON.stringify(comments));
    console.log(`${comments.length} comments in ${files.length} files -> ${out}`);
    return;
  }
  if (args.includes("--estimate")) {
    console.log(JSON.stringify(estimate(root, comments), null, 2));
    return;
  }
  const counts = countsByFile(comments);
  if (args.includes("--update-baseline")) {
    const baseline = readBaseline(root);
    const tightened = {};
    for (const [file, count] of Object.entries(counts)) {
      const allowed = baseline[file];
      if (allowed === undefined && !args.includes("--init")) continue;
      tightened[file] = allowed === undefined ? count : Math.min(count, allowed);
    }
    writeFileSync(resolve(root, BASELINE_PATH), JSON.stringify(tightened, null, 2) + "\n");
    const total = Object.values(tightened).reduce((a, b) => a + b, 0);
    console.log(`baseline: ${total} comments allowed across ${Object.keys(tightened).length} files`);
    const { grown } = ratchetViolations(counts, tightened);
    if (grown.length) {
      console.error(`${grown.length} file(s) still exceed the baseline; the baseline never grows:`);
      for (const g of grown.slice(0, 20)) console.error(`  ${g.file}: ${g.count} > ${g.allowed}`);
      process.exitCode = 1;
    }
    return;
  }
  const { grown, stale } = ratchetViolations(counts, readBaseline(root));
  for (const g of grown) console.error(`comment added: ${g.file} has ${g.count}, baseline allows ${g.allowed}`);
  for (const s of stale) console.error(`baseline stale: ${s.file} has ${s.count}, baseline says ${s.allowed}`);
  if (stale.length) console.error("Comments were removed. Run `npm run comments:baseline` to lock in the lower count.");
  if (grown.length) console.error("New code carries no comments. Put the reason in a name, a type, a test, or docs/decisions/.");
  if (grown.length || stale.length) process.exitCode = 1;
  else console.log(`comment ratchet ok: ${Object.values(counts).reduce((a, b) => a + b, 0)} comments, none added`);
}

if (!isMainThread) parentPort.postMessage(scan(workerData.root, workerData.files));
else if (import.meta.url === `file://${process.argv[1]}`) await main();
