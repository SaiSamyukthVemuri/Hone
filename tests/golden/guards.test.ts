// ADR golden-0004: the guards cannot be switched off quietly. ADR golden-0002: one owner per concept.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import { goldenPlugin } from "../../scripts/eslint/golden-one-owner.mjs";
import { BYPASS, MARKERS, guardProblems } from "../../scripts/golden-guards.mjs";
import { CONCEPT_OWNERS } from "../../scripts/golden-paths.mjs";
import tsParser from "@typescript-eslint/parser";

const ROOT = path.resolve(__dirname, "../..");

describe("guard integrity", () => {
  it("no new suppression, skip, focus or bypass flag, and no protected guard file changed", () => {
    const problems = guardProblems();
    expect(problems, problems.join("\n")).toEqual([]);
  }, 30_000);

  it("the scanner sees each way to switch a guard off (non-vacuity)", () => {
    const hits = (re: RegExp, s: string) => (s.match(new RegExp(re.source, re.flags)) ?? []).length;
    for (const s of ["// eslint-disable-next-line x", "/* eslint-disable */", "// @ts-ignore", "// @ts-expect-error", "// @ts-nocheck"]) expect(hits(MARKERS.suppression, s), s).toBe(1);
    for (const s of ["it.skip(", "test.skip(", "describe.skip(", "it.todo(", "it.fails(", "test.fixme(", "test.describe.skip(", "xit(", "xdescribe("]) expect(hits(MARKERS.skip, s), s).toBe(1);
    for (const s of ["it.only(", "test.only(", "describe.only(", "test.describe.only(", "it.only.each([1])(", "it.only.each`x`"]) expect(hits(MARKERS.focus, s), s).toBe(1);
    expect(hits(MARKERS.focus, "RuleTester.itOnly = it.only;")).toBe(0);
    for (const s of ["continue-on-error: true", "npm test || true", "vitest run --passWithNoTests", "git commit --no-verify", "eslint --max-warnings 50"]) expect(hits(BYPASS, s), s).toBe(1);
    for (const s of ["continue-on-error: false", "eslint --max-warnings 0", "it(\"x\")", "skipped"]) expect(hits(BYPASS, s) + hits(MARKERS.skip, s) + hits(MARKERS.focus, s), s).toBe(0);
  });

  it("CI still runs lint and the unit suite that holds these guards, with no way to skip either", () => {
    const ci = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toMatch(/run: npm run lint\n/);
    expect(ci).toMatch(/run: npm test\n/);
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
    expect(pkg.scripts.test).toBe("vitest run");
    expect(pkg.scripts.lint).toBe("next lint");
    const vitest = readFileSync(path.join(ROOT, "vitest.config.ts"), "utf8");
    expect(vitest).toMatch(/include: \["tests\/\*\*\/\*\.test\.ts"\]/);
    expect(vitest).not.toMatch(/golden/);
  });
});

describe("one owner per concept", () => {
  const linter = new Linter({ configType: "flat" });
  const lint = (filename: string, code: string) =>
    linter.verify(code, [{ files: ["**/*.ts"], languageOptions: { parser: tsParser }, plugins: { "hone-golden": goldenPlugin }, rules: { "hone-golden/one-owner": "error" } }], path.join(ROOT, filename));

  it("every owner file exists and declares its concept", () => {
    for (const c of CONCEPT_OWNERS) {
      const abs = path.join(ROOT, c.owner);
      expect(existsSync(abs), c.owner).toBe(true);
      expect(readFileSync(abs, "utf8"), `${c.owner} must declare ${c.name}`).toMatch(new RegExp(`(function|const|type|interface|class)\\s+${c.name}\\b`));
    }
  });

  it("recorded copies still exist: the list only shrinks", () => {
    for (const c of CONCEPT_OWNERS) {
      for (const f of c.recorded ?? []) {
        expect(readFileSync(path.join(ROOT, f), "utf8"), `${f} no longer declares ${c.name}. FIX: remove it from recorded in scripts/golden-paths.mjs`).toMatch(new RegExp(`\\b${c.name}\\b`));
      }
    }
  });

  it("a second declaration anywhere else fails lint with the fix", () => {
    const msgs = lint("app/somewhere/new.ts", "export function hashAppointmentToken(t: string) { return t; }");
    expect(msgs).toHaveLength(1);
    expect(msgs[0].message).toMatch(/has one owner: lib\/booking\/appointment-token\.ts\. FIX: import it/);
    expect(lint("lib/x.ts", "const clientIpFromHeaders = () => 1;")).toHaveLength(1);
    expect(lint("lib/x.ts", "type IntakeLifecycleStatus = string;")[0].message).toMatch(/retired\. FIX: import \{ IntakeStatus \}/);
  });

  it("the owner and the recorded copies pass, and unrelated names pass", () => {
    expect(lint("lib/booking/appointment-token.ts", "export function hashAppointmentToken(t: string) { return t; }")).toEqual([]);
    expect(lint("app/portal/login/actions.ts", "function clientIpFromHeaders() { return 1; }")).toEqual([]);
    expect(lint("app/x.ts", "import { hashAppointmentToken } from '@/lib/booking/appointment-token'; const y = hashAppointmentToken('a');")).toEqual([]);
  });
});
