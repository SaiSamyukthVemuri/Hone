import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Contributor and agent instructions may only name npm scripts that exist. A renamed or deleted script otherwise leaves
// an instruction that fails, or silently does something else, the first time an agent follows it.
const DOCS = [
  "CLAUDE.md",
  "AGENTS.md",
  "CONTRIBUTING.md",
  "README.md",
  "ENGINEERING_STANDARDS.md",
  ...readdirSync("docs/engineering").map((f) => `docs/engineering/${f}`),
].filter((f) => existsSync(f) && f.endsWith(".md"));

function missingScripts(docs: ReadonlyArray<readonly [string, string]>, scripts: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const [file, text] of docs) {
    for (const m of text.matchAll(/\bnpm run (?:-s |--silent )?([\w:.-]+)/g)) {
      if (!scripts.has(m[1])) out.push(`${file}: npm run ${m[1]} is not a script in package.json`);
    }
  }
  return [...new Set(out)];
}

describe("instructions name only real npm scripts", () => {
  it("every `npm run <script>` in the contributor and agent docs exists in package.json", () => {
    const scripts = new Set(Object.keys(JSON.parse(readFileSync("package.json", "utf8")).scripts));
    const docs = DOCS.map((f) => [f, readFileSync(f, "utf8")] as const);
    expect(docs.length).toBeGreaterThanOrEqual(4);
    expect(missingScripts(docs, scripts)).toEqual([]);
  });

  it("reports a script that does not exist", () => {
    expect(missingScripts([["X.md", "run `npm run ci:plan` then `npm run nope`"]], new Set(["ci:plan"]))).toEqual([
      "X.md: npm run nope is not a script in package.json",
    ]);
  });
});
