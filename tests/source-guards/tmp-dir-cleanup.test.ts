import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

// SPELLING-BASED TRIPWIRE, NOT PROOF. A test makes a temp directory only through makeTmpDir
// (tests/helpers/tmp-dir.ts), which removes it when the test file finishes. A bare mkdtemp left about
// 43k directories (7.5 GB) in the dev host's /tmp. tests/db/ is the DB lane's, not this unit lane's, and is not read.

const ROOT = path.resolve(__dirname, "../..");
const ALLOWED = new Set(["tests/helpers/owned-tmp-dir.ts", "tests/source-guards/tmp-dir-cleanup.test.ts"]);
const BARE = /\bmkdtemp(?:Sync)?\b/;

export function bareTempDirFiles(files: { rel: string; src: string }[]): string[] {
  return files.filter((f) => !ALLOWED.has(f.rel) && !f.rel.startsWith("tests/db/") && BARE.test(f.src)).map((f) => f.rel);
}

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "tests"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.(ts|tsx|js|mjs|cjs)$/.test(f));

describe("tests make temp directories only through makeTmpDir (spelling-based tripwire, not proof)", () => {
  it("no test file outside the helper spells mkdtemp or mkdtempSync", () => {
    const offenders = bareTempDirFiles(files.map((rel) => ({ rel, src: readFileSync(path.join(ROOT, rel), "utf8") })));
    expect(offenders, "use makeTmpDir from tests/helpers/tmp-dir.ts").toEqual([]);
  });

  it("the tripwire is live: a planted bare mkdtemp is caught and makeTmpDir is not", () => {
    expect(
      bareTempDirFiles([
        { rel: "tests/x/a.test.ts", src: 'const d = mkdtempSync(path.join(tmpdir(), "a-"));' },
        { rel: "tests/x/b.test.ts", src: 'import { mkdtemp } from "node:fs/promises";' },
        { rel: "tests/x/c.test.ts", src: 'const d = makeTmpDir("c-");' },
      ]),
    ).toEqual(["tests/x/a.test.ts", "tests/x/b.test.ts"]);
  });
});
