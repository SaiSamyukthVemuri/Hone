#!/usr/bin/env node

import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { worktreeIdentity } from "./worktree-resources.mjs";

export function buildInfoPath(root, env = process.env) {
  if (!env.HONE_TSC_CACHE_DIR && !env.XDG_CACHE_HOME) return join(root, "tsconfig.tsbuildinfo");
  const dir = env.HONE_TSC_CACHE_DIR || join(env.XDG_CACHE_HOME, "hone-tsc");
  const key = createHash("sha256").update(root).digest("hex").slice(0, 16);
  return resolve(root, dir, `${key}.tsbuildinfo`);
}

function canReplaceBuildInfo(file, worktree) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return true;
  if (!info.isFile() || info.nlink !== 1) return false;
  const dir = dirname(file);
  const { source } = dir === worktree.root ? worktree : worktreeIdentity(dir);
  return source !== "git-toplevel" || execFileSync("git", ["ls-files", "--", basename(file)], { cwd: dir }).length === 0;
}

export function tscArgs(buildInfoFile, extra = []) {
  return ["tsc", "--noEmit", "-p", ".", "--incremental", "--tsBuildInfoFile", buildInfoFile, ...extra];
}

export function commandFor(buildInfoFile, env = process.env, extra = []) {
  const args = tscArgs(buildInfoFile, extra);
  const lock = env.HONE_TSC_LOCK;
  if (lock) return { cmd: "flock", args: [lock, "npx", ...args] };
  return { cmd: "npx", args };
}

function main(argv) {
  const cold = argv.includes("--cold");
  const printOnly = argv.includes("--print");
  const extra = argv.filter((a) => a !== "--cold" && a !== "--print");
  const worktree = worktreeIdentity();
  const file = buildInfoPath(worktree.root);
  const { cmd, args } = commandFor(file, process.env, extra);
  if (printOnly) {
    console.log([cmd, ...args].join(" "));
    return 0;
  }
  if (cold && process.env.HONE_TSC_LOCK) {
    return spawnSync("flock", [process.env.HONE_TSC_LOCK, ...process.argv], {
      env: { ...process.env, HONE_TSC_LOCK: "" },
      stdio: "inherit",
    }).status ?? 1;
  }
  if (!canReplaceBuildInfo(file, worktree)) {
    console.error(`typecheck-incremental: refusing to replace tracked or linked build info: ${file}`);
    return 1;
  }
  mkdirSync(dirname(file), { recursive: true });
  if (cold) rmSync(file, { force: true });
  const result = spawnSync(cmd, args, { cwd: worktree.root, stdio: "inherit" });
  if (result.error) {
    console.error(`typecheck-incremental: could not run ${cmd}: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

export function isMainModule(moduleUrl, argv1) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

if (isMainModule(import.meta.url, process.argv[1])) {
  process.exit(main(process.argv.slice(2)));
}
