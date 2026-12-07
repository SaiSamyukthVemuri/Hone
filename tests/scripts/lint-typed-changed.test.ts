import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
// @ts-expect-error - .mjs utility ships without type declarations
import * as untyped from "../../scripts/lint-typed-changed.mjs";

const ROOT = path.resolve(__dirname, "../..");
const yaml = createRequire(path.join(ROOT, "package.json"))("js-yaml") as { load(src: string): unknown };
const { parseArgs, typedLintTargets } = untyped as {
  parseArgs(argv: string[]): { base: string | undefined; head: string; files: string[] };
  typedLintTargets(paths: string[]): string[];
};

type Step = { name?: string; run?: string; if?: string; env?: Record<string, string> };

function validateSteps(): Step[] {
  const wf = yaml.load(readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { name?: string; steps: Step[] }>;
  };
  return wf.jobs.validate.steps;
}

function activeRules(typedLint: string | undefined): Record<string, unknown> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.HONE_TYPED_LINT;
  if (typedLint !== undefined) env.HONE_TYPED_LINT = typedLint;
  const out = execFileSync(path.join(ROOT, "node_modules/.bin/eslint"), ["--print-config", "lib/clipboard/copy-text.ts"], {
    cwd: ROOT,
    env,
    encoding: "utf8",
  });
  return (JSON.parse(out) as { rules: Record<string, unknown> }).rules;
}

describe("lint:typed target selection", () => {
  it("keeps only app/lib/components TypeScript sources, deduplicated", () => {
    expect(
      typedLintTargets([
        "app/(app)/page.tsx",
        "lib/a.ts",
        "lib/a.ts",
        "lib/types.d.ts",
        "components/b.tsx",
        "scripts/c.ts",
        "tests/d.test.ts",
        "app/e.js",
        "docs/f.md",
      ]),
    ).toEqual(["app/(app)/page.tsx", "components/b.tsx", "lib/a.ts"]);
  });

  it("an empty --base means no selection, even when npm drops the empty argument", () => {
    expect(parseArgs(["--base", "", "--head", "abc"])).toEqual({ base: "", head: "abc", files: [] });
    expect(parseArgs(["--base", "--head", "abc"])).toEqual({ base: "", head: "abc", files: [] });
    expect(parseArgs(["lib/a.ts"])).toEqual({ base: undefined, head: "HEAD", files: ["lib/a.ts"] });
  });
});

describe("typed lint split", () => {
  it("HONE_TYPED_LINT=off removes the typed rules but keeps max-depth; unset keeps them", { timeout: 60_000 }, () => {
    const off = activeRules("off");
    expect(off["@typescript-eslint/no-floating-promises"]).toBeUndefined();
    expect(off["@typescript-eslint/switch-exhaustiveness-check"]).toBeUndefined();
    expect(off["max-depth"]).toBeDefined();
    const on = activeRules(undefined);
    expect(on["@typescript-eslint/no-floating-promises"]).toBeDefined();
    expect(on["@typescript-eslint/switch-exhaustiveness-check"]).toBeDefined();
    expect(on["max-depth"]).toBeDefined();
  });

  it("CI turns typed rules off only for pull requests and then lints the PR's changed files", () => {
    const steps = validateSteps();
    const lint = steps.find((s) => s.name === "Lint");
    expect(lint?.run).toBe("npm run lint");
    expect(lint?.env?.HONE_TYPED_LINT).toBe("${{ github.event_name == 'pull_request' && 'off' || 'on' }}");
    const typedIdx = steps.findIndex((s) => /\bnpm run lint:typed\b/.test(s.run ?? ""));
    expect(typedIdx).toBe(steps.indexOf(lint!) + 1);
    const typed = steps[typedIdx];
    expect(typed.run).toContain('--base "$LINT_BASE_SHA"');
    expect(typed.env?.LINT_BASE_SHA).toContain("github.event.pull_request.base.sha");
    expect(typed.if).toBe("${{ !cancelled() && steps.deps.outcome == 'success' }}");
  });

  it("the nightly keeps the full typed set", () => {
    const nightly = readFileSync(path.join(ROOT, ".github/workflows/nightly.yml"), "utf8");
    expect(nightly).toMatch(/npm run lint &&/);
    expect(nightly).not.toMatch(/HONE_TYPED_LINT/);
  });
});
