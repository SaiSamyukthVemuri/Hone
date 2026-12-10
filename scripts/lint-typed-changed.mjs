#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TYPED_TARGET = /^(app|lib|components)\/.+\.tsx?$/;

export function typedLintTargets(paths) {
  const out = new Set();
  for (const raw of paths) {
    const p = raw.trim().replace(/\\/g, "/");
    if (TYPED_TARGET.test(p) && !p.endsWith(".d.ts")) out.add(p);
  }
  return [...out].sort();
}

export function parseArgs(argv) {
  const opts = { base: undefined, head: "HEAD", files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base" || a === "--head") {
      const next = argv[i + 1];
      const value = next === undefined || next.startsWith("--") ? "" : next;
      if (next !== undefined && !next.startsWith("--")) i++;
      if (a === "--base") opts.base = value;
      else opts.head = value || "HEAD";
    } else opts.files.push(a);
  }
  return opts;
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function changedFiles(base, head, cwd) {
  let mb = base;
  try {
    mb = git(["merge-base", base, head], cwd);
  } catch {
    mb = base;
  }
  return git(["diff", "--name-only", "--no-renames", "--diff-filter=ACMR", mb, head], cwd).split("\n").filter(Boolean);
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const opts = parseArgs(process.argv.slice(2));
  let candidates;
  if (opts.files.length > 0) {
    candidates = opts.files;
  } else if (opts.base === "") {
    console.log("lint:typed: no base commit, so nothing to select. The full typed set runs in `npm run lint`.");
    return 0;
  } else {
    candidates = changedFiles(opts.base ?? "origin/main", opts.head, root);
  }
  const targets = typedLintTargets(candidates).filter((f) => existsSync(path.join(root, f)));
  if (targets.length === 0) {
    console.log("lint:typed: no changed app/lib/components TypeScript files.");
    return 0;
  }
  console.log(`lint:typed: ${targets.length} file(s) with the full typed rule set.`);
  const bin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "eslint.cmd" : "eslint");
  const res = spawnSync(bin, ["--no-warn-ignored", ...targets], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, HONE_TYPED_LINT: "on" },
  });
  return res.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
