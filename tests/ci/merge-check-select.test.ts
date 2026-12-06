import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script, no type declarations
import { selectTests } from "../../scripts/ci/merge-check-select.mjs";
// @ts-expect-error -- plain ESM script, no type declarations
import { buildPlan } from "../../scripts/ci-plan.mjs";

// A miniature repository: what the merge check selects is decided by the files
// on disk, so the fixture is a real tree, not a mocked graph.
const FILES: Record<string, string> = {
  "lib/a.ts": "export const a = 1;\n",
  "lib/b.ts": 'import { a } from "./a";\nexport const b = a + 1;\n',
  "lib/c.ts": "export const c = 3;\n",
  "app/page.tsx": "export default function Page() { return null; }\n",
  "tests/lib/b.test.ts": 'import { b } from "@/lib/b";\n',
  "tests/app/reads-a.test.ts": 'const src = readFileSync("lib/a.ts", "utf8");\n',
  "tests/app/unrelated.test.ts": 'import { c } from "@/lib/c";\n',
  "tests/lib/scans-tree.test.ts": 'for (const f of readdirSync("app")) {}\n',
  "tests/security/guard.test.ts": "// a repo-wide guard\n",
  "tests/ci/workflow-guard.test.ts": "// watches CI files only\n",
  "tests/ci/pr-release-receipt.test.ts": "// the release-record suite\n",
  ".github/workflows/x.yml": "name: x\n",
  "tests/docs/doc-guard.test.ts": "// a docs guard\n",
  "tests/db/a.db.test.ts": 'import { a } from "@/lib/a";\n',
  "docs/notes.md": "# notes\n",
};

let root: string;
beforeAll(() => {
  // selectTests classifies through ci:plan, whose first call scans the real
  // checkout (~2.7 s cold) and caches it. Paid here, once, not in a test.
  buildPlan(["lib/a.ts"]);
  root = mkdtempSync(path.join(tmpdir(), "merge-check-select-"));
  for (const [rel, body] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  }
}, 60_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const pick = (changed: string[]) => selectTests(changed, { root });

describe("merge check test selection", () => {
  it("a source change selects its importers (through other modules) and the tests that name it", () => {
    const r = pick(["lib/a.ts"]);
    expect(r.mode).toBe("code");
    expect(r.why["tests/lib/b.test.ts"]).toBe("imports");
    expect(r.why["tests/app/reads-a.test.ts"]).toBe("names");
  });

  it("always runs the repo-wide guards, the release-record suite and directory scanners, and nothing unrelated", () => {
    const r = pick(["lib/a.ts"]);
    expect(r.why["tests/security/guard.test.ts"]).toBe("guard");
    expect(r.why["tests/ci/pr-release-receipt.test.ts"]).toBe("guard");
    expect(r.why["tests/lib/scans-tree.test.ts"]).toBe("scanner");
    expect(r.tests).not.toContain("tests/app/unrelated.test.ts");
  });

  it("runs an area guard only when the diff touches its area", () => {
    expect(pick(["lib/a.ts"]).tests).not.toContain("tests/ci/workflow-guard.test.ts");
    expect(pick([".github/workflows/x.yml"]).why["tests/ci/workflow-guard.test.ts"]).toBe("guard");
  });

  it("never selects DB tests: they run in the release train, not the unit lane", () => {
    expect(pick(["lib/a.ts"]).tests).not.toContain("tests/db/a.db.test.ts");
  });

  it("a changed test file runs itself", () => {
    expect(pick(["tests/app/unrelated.test.ts"]).why["tests/app/unrelated.test.ts"]).toBe("changed");
  });

  it("a docs-only diff runs the docs guards, not the code checks", () => {
    const r = pick(["docs/notes.md"]);
    expect(r.mode).toBe("docs");
    expect(r.tests).toContain("tests/docs/doc-guard.test.ts");
    expect(r.tests).not.toContain("tests/lib/b.test.ts");
  });

  it.each(["package.json", "package-lock.json", "tsconfig.json", "vitest.config.ts"])(
    "%s changes what every test sees, so the whole unit suite runs",
    (f) => expect(pick(["lib/a.ts", f]).mode).toBe("full-unit"),
  );
});
