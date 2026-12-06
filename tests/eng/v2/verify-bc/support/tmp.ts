import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE_TMP = os.tmpdir();
let root: string | null = null;
let scope: string | null = null;
let savedTmpdir: string | undefined;
let redirected = false;
const restrictive = new Set<string>();

function ensureRoot(): string {
  if (root === null || !fs.existsSync(root)) root = fs.mkdtempSync(path.join(BASE_TMP, "vbc-run-"));
  return root;
}

export function tmp(prefix: string): string {
  const base = scope !== null && fs.existsSync(scope) ? scope : ensureRoot();
  return fs.mkdtempSync(path.join(base, prefix));
}

export function tmpAtRoot(prefix: string): string {
  return fs.mkdtempSync(path.join(ensureRoot(), prefix));
}

export function markRestrictive(p: string): void {
  restrictive.add(p);
}

function removeTree(p: string): void {
  for (const r of [...restrictive]) {
    if (r !== p && !r.startsWith(p + path.sep)) continue;
    try {
      const st = fs.lstatSync(r);
      if (!st.isSymbolicLink()) fs.chmodSync(r, st.isDirectory() ? 0o700 : 0o600);
    } catch {
      /* already gone */
    }
    restrictive.delete(r);
  }
  fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}

export async function inScope<T>(name: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = scope;
  const mine = fs.mkdtempSync(path.join(ensureRoot(), `${name.replace(/[^A-Za-z0-9-]/g, "-").slice(0, 40)}-`));
  scope = mine;
  try {
    return await fn();
  } finally {
    scope = prev;
    removeTree(mine);
  }
}

export function redirectTmpdir(): void {
  if (!redirected) {
    savedTmpdir = process.env.TMPDIR;
    redirected = true;
  }
  process.env.TMPDIR = ensureRoot();
}

export function cleanupTmp(): void {
  if (redirected) {
    if (savedTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = savedTmpdir;
    redirected = false;
  }
  if (root === null) return;
  const r = root;
  root = null;
  scope = null;
  removeTree(r);
}

export const HOOK_TIMEOUT = 120_000;
