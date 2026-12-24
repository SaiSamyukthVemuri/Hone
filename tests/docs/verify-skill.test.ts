import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { observe } from "../../scripts/verify-observer.mjs";
const ROOT = path.resolve(__dirname, "../..");
const SKILL = ".claude/skills/verify";
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const use = (name: string, input: unknown) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });

describe("the verification skill", () => {
  const skill = read(`${SKILL}/SKILL.md`);
  it("names every reference it has, and only files and commands that exist", () => {
    const named = new Set([...skill.matchAll(/references\/[a-z-]+\.md/g)].map((m) => m[0]));
    expect([...named].sort()).toEqual([...globSync("references/*.md", { cwd: path.join(ROOT, SKILL) })].sort());
    const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;
    for (const file of [skill, ...[...named].map((n) => read(`${SKILL}/${n}`))]) {
      for (const [, name] of file.matchAll(/npm run ([a-z0-9:-]+)/g)) expect(scripts, name).toHaveProperty([name!]);
      for (const [, p] of file.matchAll(/`((?:app|components|docs|e2e|e2e-payment|lib|scripts|tests)\/[^`\s]+)`/g)) expect(existsSync(path.join(ROOT, p!)), p).toBe(true);
    }
  });
  it.each(["CLAUDE.md", "AGENTS.md", "docs/engineering/pstack.md", ".claude/hooks/pstack-required.sh"])("%s points to it", (file) => {
    expect(read(file)).toContain(`${SKILL}/SKILL.md`);
  });
});

describe("the observer", () => {
  it("counts only the checks sent after the last code change", () => {
    const lines = [
      use("Read", { file_path: "/x/.claude/skills/verify/SKILL.md" }),
      use("Edit", { file_path: "/x/lib/a.ts" }),
      use("Bash", { command: "npx vitest run tests/a.test.ts" }),
      use("Edit", { file_path: "/x/lib/a.ts" }),
      "not json",
      use("Bash", { command: "npm run verify:prepush" }),
      use("Edit", { file_path: "/x/notes.md" }),
      use("REPL", { code: "await write(D+'/notes.md', 'see lib/a.ts')" }),
    ];
    expect(observe(lines)).toEqual({ skillRead: true, codeEdits: 2, checksEver: ["tests", "prepush"], checksAfterLastEdit: ["prepush"] });
  });
  it("sees a code change made from a script", () => {
    expect(observe([use("Bash", { command: "vitest" }), use("REPL", { code: "await edit(W+'/lib/a.ts', 'x', 'y')" })])).toMatchObject({ codeEdits: 1, checksAfterLastEdit: [] });
  });
  it("as a hook it prints nothing and exits 0, with a log, without one and with broken input", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "verify-observer-"));
    try {
      const transcript = path.join(dir, "t.jsonl");
      const log = path.join(dir, "log.jsonl");
      writeFileSync(transcript, use("Write", { file_path: "/x/a.ts" }));
      const run = (input: string, env: Record<string, string> = {}) =>
        execFileSync("node", [path.join(ROOT, "scripts/verify-observer.mjs")], { input, encoding: "utf8", env: { ...process.env, HONE_VERIFY_LOG: "", ...env } });
      const event = JSON.stringify({ hook_event_name: "SubagentStop", agent_transcript_path: transcript });
      expect(run(event)).toBe("");
      expect(run("broken", { HONE_VERIFY_LOG: log })).toBe("");
      expect(existsSync(log)).toBe(false);
      expect(run(event, { HONE_VERIFY_LOG: log })).toBe("");
      expect(JSON.parse(readFileSync(log, "utf8"))).toMatchObject({ skillRead: false, codeEdits: 1, checksAfterLastEdit: [] });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
