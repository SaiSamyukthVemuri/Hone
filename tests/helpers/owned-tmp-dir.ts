import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Both Vitest and node:test supply a cleanup hook. Register before callers
// can create a database, start a worker or throw.
export function makeTmpDir(prefix: string, register: (cleanup: () => void) => void): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  register(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
