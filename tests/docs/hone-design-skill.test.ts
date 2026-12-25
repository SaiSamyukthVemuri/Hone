import { describe, expect, it } from "vitest";
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../..");
const SKILL = ".claude/skills/hone-design";
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

describe("the Hone design skill", () => {
  const skill = read(`${SKILL}/SKILL.md`);
  it("has a name and a description that says when to use it and when not", () => {
    const head = skill.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
    expect(head).toMatch(/^name: hone-design$/m);
    expect(head).toMatch(/^description: .*Use before planning, building, delegating or reviewing.*Not for backend-only work\.$/m);
  });
  it("names every reference file it has, and only files that exist", () => {
    const named = new Set([...skill.matchAll(/references\/[a-z-]+\.md/g)].map((m) => m[0]));
    const real = globSync("references/*.md", { cwd: path.join(ROOT, SKILL) });
    expect([...named].sort()).toEqual([...real].sort());
  });
  it.each(["CLAUDE.md", "AGENTS.md", "DESIGN.md", "docs/engineering/pstack.md", ".claude/rules/hone-ui.md"])("%s points to it", (file) => {
    expect(read(file)).toContain(`${SKILL}/SKILL.md`);
  });
  it("the path rule covers folders that exist", () => {
    const globs = [...read(".claude/rules/hone-ui.md").matchAll(/^ {2}- "([^"*]+)\//gm)].map((m) => m[1]!);
    expect(globs.length).toBeGreaterThan(3);
    for (const dir of globs) expect(existsSync(path.join(ROOT, dir)), dir).toBe(true);
  });
});
