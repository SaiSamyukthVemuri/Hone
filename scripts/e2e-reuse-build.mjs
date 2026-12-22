#!/usr/bin/env node

import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./typecheck-incremental.mjs";
import { worktreeIdentity } from "./worktree-resources.mjs";

export const STAMP_FILE = "hone-e2e-build-key.json";

const NON_APP_PREFIXES = [
  "tests/",
  "e2e/",
  "e2e-payment/",
  "e2e-google/",
  "docs/",
  "scripts/",
  "supabase/",
  ".github/",
  ".claude/",
  ".agents/",
  "01-ops/",
];

const NON_APP_ROOT_FILE = /^(?:[^/]+\.md|vitest[^/]*\.config\.ts|playwright[^/]*\.config\.ts)$/;

export const SERVER_ENV_SOURCES = ["playwright.config.ts", "scripts/worktree-resources.mjs"];
const BUILD_INPUT_PREFIXES = ["e2e/helpers/", "scripts/eslint/"];
export const UNTRACKED_BUILD_INPUTS = ["node_modules/.package-lock.json"];

const OUTER_ENV = /^(?:NEXT_|NODE_|SENTRY|VERCEL|CI$|GITHUB_ACTIONS$|HONE_|E2E_|STRIPE_|TMPDIR$)/;

const RUN_SCOPED_ENV = new Set([
  "HONE_E2E_PORTAL_RECOVERY_MAILBOX",
  "HONE_E2E_PORTAL_SIGNUP_MAILBOX",
  "HONE_E2E_REUSE_BUILD",
  "HONE_TSC_LOCK",
  "HONE_TSC_CACHE_DIR",
]);

export function isServerEnvSource(path) {
  return SERVER_ENV_SOURCES.includes(path) || BUILD_INPUT_PREFIXES.some((p) => path.startsWith(p));
}

export function isAppInput(path) {
  if (isServerEnvSource(path)) return true;
  if (NON_APP_PREFIXES.some((p) => path.startsWith(p))) return false;
  return !NON_APP_ROOT_FILE.test(path);
}

export function buildEnvFingerprint(outerEnv) {
  return Object.keys(outerEnv)
    .filter((k) => OUTER_ENV.test(k) && !RUN_SCOPED_ENV.has(k))
    .sort()
    .map((k) => [k, String(outerEnv[k] ?? "")]);
}

export function usesDefaultConfig(command) {
  const direct =
    (command[0] === "npx" && command[1] === "playwright" && command[2] === "test") ||
    (/(?:^|\/)playwright$/.test(command[0] ?? "") && command[1] === "test");
  if (!direct) return false;
  for (let i = 0; i < command.length; i += 1) {
    const arg = command[i];
    if (arg === "-c" || arg === "--config") return /^(?:\.\/)?playwright\.config\.ts$/.test(command[i + 1] ?? "");
    if (arg.startsWith("--config=")) return /^(?:\.\/)?playwright\.config\.ts$/.test(arg.slice("--config=".length));
  }
  return true;
}

export function appInputKey({ files, readFile, envFingerprint, nodeVersion, nextVersion }) {
  const hash = createHash("sha256");
  hash.update(`node ${nodeVersion}\nnext ${nextVersion}\n`);
  hash.update(JSON.stringify(envFingerprint));
  for (const path of [...new Set(files)].filter(isAppInput).sort()) {
    hash.update(`\0${path}\0`);
    const body = readFile(path);
    hash.update(body === null ? "<missing>" : createHash("sha256").update(body).digest("hex"));
  }
  return hash.digest("hex");
}

export function decide({ stamp, key, buildId }) {
  if (!buildId) return { reuse: false, why: "no .next build present" };
  if (!stamp) return { reuse: false, why: "no stamp: .next was not built through this wrapper" };
  if (stamp.buildId !== buildId) return { reuse: false, why: ".next was rebuilt outside this wrapper" };
  if (stamp.key !== key) return { reuse: false, why: "app inputs or server env changed since the build" };
  return { reuse: true, why: "app inputs and server env match the existing build" };
}

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

export function isEnvFile(name) {
  return /^\.env(?:\..+)?$/.test(name) && !name.endsWith(".example");
}

function listFiles(root) {
  const tracked = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter(Boolean);
  const envFiles = readdirSync(root).filter(isEnvFile);
  return [...tracked, ...envFiles, ...UNTRACKED_BUILD_INPUTS];
}

function readOrNull(root, path) {
  try {
    return readFileSync(join(root, path));
  } catch {
    return null;
  }
}

function currentKey(root) {
  const nextVersion = JSON.parse(readFileSync(join(root, "node_modules/next/package.json"), "utf8")).version;
  return appInputKey({
    files: listFiles(root),
    readFile: (p) => readOrNull(root, p),
    envFingerprint: [["worktree", root], ...buildEnvFingerprint(process.env)],
    nodeVersion: process.version,
    nextVersion,
  });
}

function readBuildId(root) {
  const body = readOrNull(root, ".next/BUILD_ID");
  return body === null ? null : body.toString("utf8").trim();
}

function readStamp(root) {
  const body = readOrNull(root, join(".next", STAMP_FILE));
  if (body === null) return null;
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
}

function main(argv) {
  const sep = argv.indexOf("--");
  const flags = sep === -1 ? argv : argv.slice(0, sep);
  const command = sep === -1 ? [] : argv.slice(sep + 1);
  const { root } = worktreeIdentity();
  const key = currentKey(root);
  const buildId = readBuildId(root);
  const verdict = decide({ stamp: readStamp(root), key, buildId });

  if (command.length > 0 && !usesDefaultConfig(command)) {
    console.log("e2e-reuse-build: only `npx playwright test` with the default config can reuse a build; running the command unchanged");
    const env = { ...process.env };
    delete env.HONE_E2E_REUSE_BUILD;
    return spawnSync(command[0], command.slice(1), { cwd: root, stdio: "inherit", env }).status ?? 1;
  }

  if (flags.includes("--status") || command.length === 0) {
    console.log(`e2e-reuse-build: ${verdict.reuse ? "REUSE" : "BUILD"} (${verdict.why})`);
    return 0;
  }

  if (verdict.reuse) {
    console.log(`e2e-reuse-build: reusing .next (${verdict.why}); typechecking first, as next build would`);
    const tc = spawnSync(process.execPath, [fileURLToPath(new URL("./typecheck-incremental.mjs", import.meta.url))], { cwd: root, stdio: "inherit" });
    if (tc.status !== 0) {
      console.error("e2e-reuse-build: typecheck failed; not starting the browser run");
      return tc.status ?? 1;
    }
    const run = spawnSync(command[0], command.slice(1), {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, HONE_E2E_REUSE_BUILD: "1" },
    });
    return run.status ?? 1;
  }

  console.log(`e2e-reuse-build: building in-run (${verdict.why})`);
  rmSync(join(root, ".next", STAMP_FILE), { force: true });
  const env = { ...process.env };
  delete env.HONE_E2E_REUSE_BUILD;
  const run = spawnSync(command[0], command.slice(1), { cwd: root, stdio: "inherit", env });
  if (run.status !== 0) {
    // Constraint: Next writes BUILD_ID before the build finishes, so only a run that exited 0 may be stamped.
    rmSync(join(root, ".next", STAMP_FILE), { force: true });
    return run.status ?? 1;
  }
  const builtId = readBuildId(root);
  if (builtId && builtId !== buildId && currentKey(root) === key) {
    writeFileSync(join(root, ".next", STAMP_FILE), JSON.stringify({ key, buildId: builtId }) + "\n");
    console.log("e2e-reuse-build: stamped the new build; the next run of an unchanged app tree reuses it");
  }
  return run.status ?? 1;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  process.exit(main(process.argv.slice(2)));
}
