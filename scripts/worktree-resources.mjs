#!/usr/bin/env node

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

export const RESERVED_PORT = 3111;

export const PORT_BASE = 3200;
export const PORT_SPAN = 800;

export const PORT_ENV_VAR = "HONE_E2E_PORT";

export const E2E_HOST = "localhost";

export const SHARED_RESOURCES = Object.freeze([
  Object.freeze({
    name: "supabase local stack",
    detail: "one Docker project per project_id: API 54321, DB 54322, Studio 54323, Mailpit 54324",
    consequence: "`supabase db reset --local` in any worktree wipes every other worktree's in-flight run",
  }),
  Object.freeze({
    name: "local Postgres database",
    detail: "one database behind the shared stack",
    consequence: "concurrent runs survive only because each seeds run-unique rows; a reset does not",
  }),
  Object.freeze({
    name: "Mailpit inbox",
    detail: "one inbox on 54324 for every worktree",
    consequence: "magic-link capture relies on per-run unique addresses, not on inbox isolation",
  }),
]);

export function worktreeIdentity(cwd = process.cwd()) {
  try {
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (root) return { root, source: "git-toplevel" };
  } catch {
    // fall through
  }
  return { root: cwd, source: "cwd" };
}

export function derivePort(root) {
  const digest = createHash("sha256").update(root, "utf8").digest();
  return PORT_BASE + (digest.readUInt32BE(0) % PORT_SPAN);
}

export function parsePortOverride(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const value = String(raw).trim();
  if (!/^[0-9]{1,5}$/.test(value)) {
    throw new Error(
      `${PORT_ENV_VAR} must be a plain port number, got ${JSON.stringify(raw)}.`,
    );
  }
  const port = Number(value);
  if (port < 1024 || port > 65535) {
    throw new Error(`${PORT_ENV_VAR} must be between 1024 and 65535, got ${port}.`);
  }
  return port;
}

export function resolveResources({ cwd = process.cwd(), env = process.env } = {}) {
  const identity = worktreeIdentity(cwd);
  const override = parsePortOverride(env[PORT_ENV_VAR]);
  const port = override ?? derivePort(identity.root);

  return {
    worktree: identity.root,
    identitySource: identity.source,
    host: E2E_HOST,
    port,
    portSource: override === null ? "derived" : `env:${PORT_ENV_VAR}`,
    origin: `http://${E2E_HOST}:${port}`,
    reservedPort: RESERVED_PORT,
    derivedRange: [PORT_BASE, PORT_BASE + PORT_SPAN - 1],
    sharedNotIsolated: SHARED_RESOURCES,
  };
}

if (process.argv[1] && process.argv[1].endsWith("worktree-resources.mjs")) {
  const r = resolveResources();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(r, null, 2));
  } else if (process.argv.includes("--port")) {
    console.log(String(r.port));
  } else {
    const DIM = "[2m";
    const RESET = "[0m";
    console.log(`\nE2E resources for this worktree\n`);
    console.log(`  worktree   ${r.worktree} ${DIM}(${r.identitySource})${RESET}`);
    console.log(`  app origin ${r.origin} ${DIM}(port ${r.portSource})${RESET}`);
    console.log(
      `\n  ${DIM}derived range ${r.derivedRange[0]}-${r.derivedRange[1]}; ${r.reservedPort} is reserved and never derived${RESET}`,
    );
    console.log(
      `  ${DIM}server reuse is never enabled: an occupied port fails loudly instead of being reused${RESET}`,
    );
    console.log(`\nSHARED across worktrees, NOT isolated by this module:`);
    for (const s of r.sharedNotIsolated) {
      console.log(`  • ${s.name} ${DIM}- ${s.detail}${RESET}`);
      console.log(`    ${DIM}${s.consequence}${RESET}`);
    }
    console.log("");
  }
}
