#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { census, commentSource, deleteComments, firstDifference, listSourceFiles } from "./census.mjs";

const PIN_SOURCES = /^(tests|e2e[^/]*|scripts)\//;
const WINDOW = 16;

const normalize = (s) => s.replace(/\\(.)/g, "$1").replace(/\s+/g, " ");
const stripMarkers = (s) => s.replace(/^\s*(\/\/+|\/\*+|\*+|--)\s?/, "");

function literalsIn(code) {
  const out = [];
  const re = /"((?:[^"\\\n]|\\.){16,})"|'((?:[^'\\\n]|\\.){16,})'|`((?:[^`\\]|\\.){16,})`|\/((?:[^/\\\n]|\\.){16,})\/[dgimsuy]*/g;
  for (const m of code.matchAll(re)) out.push(normalize(m[1] ?? m[2] ?? m[3] ?? m[4]));
  return out;
}

export function pinIndex(root) {
  const index = new Map();
  for (const file of listSourceFiles(root).filter((f) => PIN_SOURCES.test(f))) {
    for (const literal of literalsIn(readFileSync(resolve(root, file), "utf8"))) {
      const fragments = literal.split(/\.\*\??|\[[^\]]*\]|[()|^$+?]/).map(stripMarkers).filter((f) => f.trim().length >= WINDOW);
      for (const fragment of fragments) {
        const key = fragment.slice(0, WINDOW);
        if (!index.has(key)) index.set(key, []);
        index.get(key).push({ file, fragment });
      }
    }
  }
  return index;
}

export function pinnedBy(index, block) {
  const text = normalize(block.text);
  const hits = new Set();
  for (let i = 0; i + WINDOW <= text.length; i++) {
    for (const { file, fragment } of index.get(text.slice(i, i + WINDOW)) ?? []) {
      if (file !== block.file && text.startsWith(fragment, i)) hits.add(file);
    }
  }
  return [...hits];
}

export function toBlocks(comments) {
  const blocks = [];
  let current = null;
  for (const c of comments) {
    if (c.exempt) continue;
    const joins = current && current.file === c.file && current.wholeLine && c.wholeLine && c.line === current.endLine + 1;
    if (joins) {
      current.endLine = c.endLine;
      current.text += `\n${c.text}`;
      current.parts.push(c);
    } else {
      current = { id: `${c.file}:${c.line}`, file: c.file, line: c.line, endLine: c.endLine, wholeLine: c.wholeLine, frozen: c.frozen, text: c.text, parts: [c] };
      blocks.push(current);
    }
  }
  return blocks;
}

export function applyDeletions(root, blocks) {
  const byFile = new Map();
  for (const b of blocks) {
    if (b.frozen) throw new Error(`refusing to edit frozen file ${b.file}`);
    if (b.file.endsWith(".sql")) throw new Error(`refusing to rewrite SQL (${b.file}): SQL comments are counted by the ratchet but retired by hand`);
    if (!byFile.has(b.file)) byFile.set(b.file, []);
    byFile.get(b.file).push(...b.parts);
  }
  const writes = [];
  for (const [file, parts] of byFile) {
    const path = resolve(root, file);
    const code = readFileSync(path, "utf8");
    for (const p of parts) {
      if (code.slice(p.start, p.end) !== commentSource(p)) throw new Error(`stale inventory for ${file}:${p.line}; rerun the inventory`);
    }
    const next = deleteComments(code, parts);
    const diff = firstDifference(file, code, next);
    if (diff) throw new Error(`deleting comments in ${file} would change code at token ${diff.index}: ${JSON.stringify(diff)}`);
    writes.push([path, next]);
  }
  for (const [path, next] of writes) writeFileSync(path, next);
  return writes.length;
}

async function main() {
  const root = process.cwd();
  const [command, ...rest] = process.argv.slice(2);
  if (command === "inventory") {
    const [out, ...prefixes] = rest;
    const files = listSourceFiles(root).filter((f) => prefixes.length === 0 || prefixes.some((p) => f.startsWith(p)));
    const { comments } = await census(root, files);
    const index = pinIndex(root);
    const blocks = toBlocks(comments).map((b) => ({ ...b, pinnedBy: pinnedBy(index, b) }));
    writeFileSync(out, JSON.stringify(blocks, null, 1));
    const pinned = blocks.filter((b) => b.pinnedBy.length).length;
    const frozen = blocks.filter((b) => b.frozen).length;
    console.log(`${blocks.length} blocks in ${new Set(blocks.map((b) => b.file)).size} files; ${pinned} pinned by tests; ${frozen} frozen -> ${out}`);
    return;
  }
  if (command === "delete") {
    const [inventoryPath, idsPath] = rest;
    const ids = new Set(readFileSync(idsPath, "utf8").split("\n").map((s) => s.trim()).filter(Boolean));
    const blocks = JSON.parse(readFileSync(inventoryPath, "utf8")).filter((b) => ids.has(b.id));
    const missing = [...ids].filter((id) => !blocks.some((b) => b.id === id));
    if (missing.length) throw new Error(`unknown block ids: ${missing.slice(0, 5).join(", ")}`);
    const pinned = blocks.filter((b) => b.pinnedBy.length);
    if (pinned.length) throw new Error(`blocks pinned by tests cannot be deleted without changing the guard: ${pinned.map((b) => b.id).slice(0, 5).join(", ")}`);
    console.log(`deleted ${blocks.length} blocks across ${applyDeletions(root, blocks)} files`);
    return;
  }
  console.error("usage: inventory.mjs inventory <out.json> [path-prefix...] | delete <inventory.json> <ids.txt>");
  process.exitCode = 2;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
