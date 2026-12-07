import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { describe, expect, it } from "vitest";
import { noComments } from "../../scripts/eslint/no-comments.mjs";
import {
  BASELINE_PATH,
  census,
  countsByFile,
  deleteComments,
  fileComments,
  firstDifference,
  listSourceFiles,
  readBaseline,
  ratchetViolations,
} from "../../scripts/comments/census.mjs";
import { applyDeletions } from "../../scripts/comments/inventory.mjs";

const ROOT = path.resolve(__dirname, "../..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });
const strip = (file: string, code: string) => deleteComments(code, fileComments(file, code).filter((c) => !c.exempt));

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({
  languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
});

tester.run("no-comments", noComments, {
  valid: [
    { code: "const a = 1;", filename: path.join(process.cwd(), "lib/new.ts") },
    { code: "// eslint-disable-next-line no-console\nconsole.log(1);", filename: path.join(process.cwd(), "lib/new.ts") },
    { code: "// @ts-expect-error legacy\nconst a: number = '';", filename: path.join(process.cwd(), "lib/new.ts") },
    { code: "const url = 'https://x.test/a'; const re = /\\/\\//;", filename: path.join(process.cwd(), "lib/new.ts") },
    {
      code: "// one\nconst a = 1; // two",
      filename: path.join(process.cwd(), "lib/old.ts"),
      options: [{ allowed: { "lib/old.ts": 2 } }],
    },
  ],
  invalid: [
    { code: "// why\nconst a = 1;", filename: path.join(process.cwd(), "lib/new.ts"), errors: [{ messageId: "banned" }] },
    {
      code: "const a = 1; /* why */ const b = 2; // and why",
      filename: path.join(process.cwd(), "lib/new.ts"),
      errors: [{ messageId: "banned" }, { messageId: "banned" }],
    },
    {
      code: "// one\n// two\nconst a = 1;",
      filename: path.join(process.cwd(), "lib/old.ts"),
      options: [{ allowed: { "lib/old.ts": 1 } }],
      errors: [{ messageId: "banned" }],
    },
  ],
});

describe("comment census", () => {
  it("finds only real comments, never comment-shaped strings, regexes or JSX text", () => {
    const code = [
      "const u = 'http://a//b /* no */';",
      "const r = /\\/\\/ not/;",
      "const t = `// not ${1 /* yes */}`;",
      "const j = <p>// not text {/* yes */}</p>;",
      "// yes",
    ].join("\n");
    expect(fileComments("x.tsx", code).map((c) => c.text.trim())).toEqual(["yes", "yes", "yes"]);
  });

  it("treats dollar-quoted SQL literals as strings, and function bodies as code", () => {
    const literal = "select $message$first -- literal text\nlast$message$;\n";
    expect(fileComments("x.sql", literal)).toHaveLength(0);
    const body = "create function f() returns int as $$\nbegin\n  -- real comment\n  return $q$-- not$q$::int;\nend;\n$$ language plpgsql;\n-- after\n";
    expect(fileComments("x.sql", body).map((c) => c.text.trim())).toEqual(["real comment", "after"]);
    expect(fileComments("x.sql", "do $$ begin perform 1; -- yes\nend $$;\n")).toHaveLength(1);
  });

  it("consumes backslash escapes inside PostgreSQL E'' strings", () => {
    expect(fileComments("x.sql", "select E'it\\'s -- literal text\\nlast'; -- real\n").map((c) => c.text.trim())).toEqual(["real"]);
    expect(fileComments("x.sql", "select 'a\\'; -- real\n").map((c) => c.text.trim())).toEqual(["real"]);
  });

  it("never rewrites SQL: the ratchet counts it, people retire it", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "comment-sql-"));
    const code = "select 1; -- why\n";
    writeFileSync(path.join(dir, "a.sql"), code);
    expect(() => applyDeletions(dir, [{ file: "a.sql", frozen: false, parts: fileComments("a.sql", code) }])).toThrow(/refusing to rewrite SQL/);
    expect(readFileSync(path.join(dir, "a.sql"), "utf8")).toBe(code);
  });

  it("reads SQL line, nested block and quoted text correctly", () => {
    const code = "select '-- not' as a; -- yes\n/* yes /* nested */ still */ select 1;";
    expect(fileComments("x.sql", code)).toHaveLength(2);
  });

  it("marks tool directives and licence notices exempt", () => {
    const exempt = fileComments(
      "x.ts",
      "// @vitest-environment jsdom\n// eslint-disable-next-line\n/// <reference types=\"x\" />\n/* SPDX-License-Identifier: MIT */\n// plain\n",
    ).map((c) => c.exempt);
    expect(exempt).toEqual(["directive", "directive", "directive", "license", null]);
  });
});

describe("comment deletion codemod", () => {
  it("removes whole-line blocks without leaving a double blank line", () => {
    expect(strip("x.ts", "const a = 1;\n\n// one\n// two\n\nconst b = 2;\n")).toBe("const a = 1;\n\nconst b = 2;\n");
  });

  it("removes a trailing comment and the space before it", () => {
    expect(strip("x.ts", "const a = 1; // why\n")).toBe("const a = 1;\n");
  });

  it("removes an empty JSX comment container with its braces", () => {
    expect(strip("x.tsx", "const j = (\n  <div>\n    {/* why */}\n    <p />\n  </div>\n);\n")).toBe(
      "const j = (\n  <div>\n    <p />\n  </div>\n);\n",
    );
  });

  it("keeps the braces of a block whose only content was a comment", () => {
    expect(strip("x.ts", "try { f(); } catch { /* ignore */ }\n")).toBe("try { f(); } catch { }\n");
  });

  it("keeps directives in place", () => {
    const code = "// @ts-expect-error legacy\nconst a: number = '';\n";
    expect(strip("x.ts", code)).toBe(code);
  });

  it("keeps the line break of an inline block comment, so automatic semicolon insertion is unchanged", () => {
    const code = "function f() { return /*\n*/ 42; }\n";
    const out = strip("x.ts", code);
    expect(out).toBe("function f() { return\n 42; }\n");
    expect(firstDifference("x.ts", code, out)).toBeNull();
  });

  it("never edits template literal contents", () => {
    const code = "const m = `first\n\n\nlast`;\n\n// why\n\nconst n = 1;\n";
    expect(strip("x.ts", code)).toBe("const m = `first\n\n\nlast`;\n\nconst n = 1;\n");
  });

  it("keeps rendered JSX whitespace around an inline comment container", () => {
    expect(strip("x.tsx", "const j = <p>Hello {/* label */}world</p>;\n")).toBe("const j = <p>Hello world</p>;\n");
  });

  it("removes a JSX comment container split across lines, braces included", () => {
    expect(strip("x.tsx", "const j = (\n  <div>\n    {\n      /* why */}\n    <p />\n  </div>\n);\n")).toBe(
      "const j = (\n  <div>\n    <p />\n  </div>\n);\n",
    );
  });

  it("detects a deletion that would change code", () => {
    expect(firstDifference("x.ts", "function f() { return /*\n*/ 42; }", "function f() { return 42; }")).not.toBeNull();
    expect(firstDifference("x.ts", "const m = `a\n\n\nb`;", "const m = `a\n\nb`;")).not.toBeNull();
    expect(firstDifference("x.tsx", "const j = <p>Hello {/* l */}world</p>;", "const j = <p>Helloworld</p>;")).not.toBeNull();
  });

  it("compares JSX text the way React renders it, node by node", () => {
    const split = "const j = (\n  <p>\n    Hello\n    {/* why */}\n    world\n  </p>\n);\n";
    expect(firstDifference("x.tsx", split, "const j = (\n  <p>\n    Hello\n    world\n  </p>\n);\n")).not.toBeNull();
    expect(() => {
      const out = strip("x.tsx", split);
      if (firstDifference("x.tsx", split, out)) throw new Error("refused");
    }).toThrow("refused");
  });

  it("refuses a deletion that would join two JSX text nodes into an entity reference", () => {
    const code = "const j = <p>&amp{/* why */};</p>;\n";
    expect(firstDifference("x.tsx", code, strip("x.tsx", code))).not.toBeNull();
    expect(firstDifference("x.tsx", "const j = <p>a &amp; b {/* why */}c</p>;\n", "const j = <p>a &amp; b c</p>;\n")).toBeNull();
  });

  it("refuses a shifted inventory and a code-changing deletion, writing nothing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "comment-inventory-"));
    const file = "a.ts";
    const original = "const value = 42; /* a long rationale that is long enough to be found twice */\n";
    writeFileSync(path.join(dir, file), original);
    const parts = fileComments(file, original);
    writeFileSync(path.join(dir, file), `doIt(); ${original}`);
    expect(() => applyDeletions(dir, [{ file, frozen: false, parts }])).toThrow(/stale inventory/);
    expect(readFileSync(path.join(dir, file), "utf8")).toBe(`doIt(); ${original}`);
  });
});

describe("file listing", () => {
  it("lists a file with an unresolved merge conflict once, not once per conflict stage", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "comment-conflict-"));
    const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, stdio: "pipe" });
    run("init", "-q", "-b", "main");
    writeFileSync(path.join(dir, "a.ts"), "const a = 0;\n");
    run("add", "a.ts");
    run("commit", "-qm", "base");
    run("checkout", "-qb", "side");
    writeFileSync(path.join(dir, "a.ts"), "const a = 1;\n");
    run("commit", "-qam", "side");
    run("checkout", "-q", "main");
    writeFileSync(path.join(dir, "a.ts"), "const a = 2;\n");
    run("commit", "-qam", "main");
    expect(() => run("merge", "-q", "side")).toThrow();
    expect(listSourceFiles(dir)).toEqual(["a.ts"]);
  });
});

describe("exemptions", () => {
  it("treats JSDoc-form pragmas as directives", () => {
    expect(fileComments("x.tsx", "/** @jsxImportSource preact */\nconst a = 1;\n")[0].exempt).toBe("directive");
    expect(fileComments("x.tsx", "/**\n * @jsxImportSource preact\n */\nconst a = 1;\n")[0].exempt).toBe("directive");
  });

  it("treats type-bearing JSDoc as functional", () => {
    const code = "/** @param {number} x\n * @returns {number} */\nexport function f(x) { return x; }\n/** @type {string} */\nlet s;\n/** Just prose. */\nlet t;\n";
    expect(fileComments("x.mjs", code).map((c) => c.exempt)).toEqual(["type", "type", null]);
  });
});

describe("comment ratchet", () => {
  it(
    "no file has more comments than the baseline, and the baseline holds no slack",
    async () => {
      const { comments, failures } = await census(ROOT);
      expect(failures).toEqual([]);
      const { grown, stale } = ratchetViolations(countsByFile(comments), readBaseline(ROOT));
      expect(grown, "new code carries no comments: put the reason in a name, a type, a test, or docs/decisions/").toEqual([]);
      expect(stale, "comments were removed: run `npm run comments:baseline`").toEqual([]);
    },
    120_000,
  );

  it("the PR's baseline allows no file more comments than its target branch's baseline (pull_request runs only)", () => {
    const eventPath = process.env.GITHUB_EVENT_PATH;
    if (process.env.GITHUB_EVENT_NAME !== "pull_request" || !eventPath || !existsSync(eventPath)) return;
    const pr = (JSON.parse(readFileSync(eventPath, "utf8")) as { pull_request: { base: { sha: string }; head: { sha: string } } })
      .pull_request;
    if (git("ls-tree", "--name-only", pr.base.sha, "--", BASELINE_PATH).trim() === "") return;
    const target: Record<string, number> = JSON.parse(git("show", `${pr.base.sha}:${BASELINE_PATH}`));
    const proposed: Record<string, number> = JSON.parse(git("show", `${pr.head.sha}:${BASELINE_PATH}`));
    const raised = Object.entries(proposed).filter(([file, n]) => n > (target[file] ?? 0));
    expect(raised).toEqual([]);
  });
});
