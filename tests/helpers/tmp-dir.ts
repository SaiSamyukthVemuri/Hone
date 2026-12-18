import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

// The only place a test makes a temp directory (tests/source-guards/tmp-dir-cleanup.test.ts enforces it).
// Importing this module registers one afterAll on the importing test file, so every directory made here is
// removed when that file finishes, wherever it was made: module scope, a hook, a helper or a test body.
// The path is the same one a bare mkdtempSync(path.join(tmpdir(), prefix)) gives.
const made: string[] = [];

afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export function makeTmpDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}
