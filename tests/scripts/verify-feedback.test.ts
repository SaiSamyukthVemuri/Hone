import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitOutput } from "../../scripts/lib/git-output.mjs";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

const script = path.resolve("scripts/verify-feedback.mjs");
function fixture() {
  const cwd = makeTmpDir("hone-feedback-");
  const git = (...args: string[]) => gitOutput(args, cwd);
  const write = (file: string, content: string) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), content);
  };
  git("init", "-q");
  write(".gitignore", "node_modules/\n");
  write("lib/base.ts", "export const base = 1;");
  write("lib/reexport.ts", 'export { base } from "./base";');
  write("tests/lib/base.test.ts", 'import { base } from "@/lib/reexport";');
  write("tests/lib/unrelated.test.ts", "export {};");
  write("tests/db/base.test.ts", 'import { base } from "@/lib/base";');
  write("tsconfig.json", JSON.stringify({ compilerOptions: { types: [], skipLibCheck: true, incremental: true, noEmit: true } }));
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "initial");
  write("node_modules/vitest/vitest.mjs", 'console.log("selected", JSON.stringify(process.argv.slice(2))); process.exit(13);');
  const run = (base = "HEAD") => spawnSync(process.execPath, [script, "--base", base], { cwd, encoding: "utf8" });
  return { git, run, write };
}

describe("local agent feedback does not stand in for required checks", () => {
  it("matches transitive imports and new files, excludes DB jobs and forwards a test failure", () => {
    const { git, run, write } = fixture();
    write("lib/base.ts", "export const base = 2;");
    git("add", "lib/base.ts");
    write("tests/new dir/a test.test.ts", "export {};");
    const r = run();
    expect(r.status, r.stderr).toBe(13);
    expect(r.stdout).toMatch(/Preliminary diagnostics passed at [\d.]+s \(2 TS, 0 JS\)/);
    expect(r.stdout).toContain('"tests/new dir/a test.test.ts"');
    expect(r.stdout).toContain('"tests/lib/base.test.ts"');
    expect(r.stdout).not.toMatch(/unrelated|tests\/db/);
    expect(r.stdout).toContain("Full CI still required");
  });
  it("includes every changed test above the limit and reports deferred importers", () => {
    const { run, write } = fixture();
    write("lib/base.ts", "export const base = 2;");
    for (let i = 0; i < 41; i++) write(`tests/test${i}.test.ts`, "export {};");
    const r = run();
    expect(r.status, r.stderr).toBe(13);
    expect(r.stdout).toContain("Running 41 of 42 statically linked unit test files. 1 deferred");
    expect(r.stdout).not.toContain("tests/lib/base.test.ts");
    for (let i = 0; i < 41; i++) expect(r.stdout).toContain(`"tests/test${i}.test.ts"`);
  });
  it("reports a semantic error in a new source file with no matching test", () => {
    const { run, write } = fixture();
    write("lib/new.ts", 'const broken: number = "no";');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("TS2322");
    expect(r.stdout).toContain("Preliminary diagnostics failed");
    expect(r.stdout).toContain("No unit tests run yet");
  });
  it("stops before Vitest on a syntax error in a JS file", () => {
    const { run, write } = fixture();
    write("lib/new.mjs", "export }");
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("Preliminary diagnostics failed");
    expect(r.stdout).toContain("0 TS, 1 JS");
  });
  it("does not claim a pass when the base is missing or no runnable checks exist", () => {
    const { run, write } = fixture();
    expect(run("not-a-reference").status).not.toBe(0);
    write("notes.md", "# Notes");
    const r = run();
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("No focused checks");
  });
});
