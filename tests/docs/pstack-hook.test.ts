import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// pstack is required for ALL work (docs/engineering/pstack.md, operator rule 3 Dec 2026). The Claude Code hook restates it on every
// prompt and after a compaction. These tests pin the wiring, the pinned version, and what the hook says with and without the install.

const ROOT = path.resolve(__dirname, "../..");
const HOOK = path.join(ROOT, ".claude/hooks/pstack-required.sh");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const docVersion = () => read("docs/engineering/pstack.md").match(/pstack \*\*(\d+\.\d+\.\d+)\*\*/)?.[1];
type HookOut = { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
function run(event: string, home: string): HookOut {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: undefined };
  return JSON.parse(execFileSync("bash", [HOOK, event], { env, encoding: "utf8" })) as HookOut;
}
function fakeInstall(version: string): string {
  const home = mkdtempSync(path.join(os.tmpdir(), "pstack-hook-"));
  const base = path.join(home, ".claude/plugins/cache/cursor-plugins/pstack", version);
  mkdirSync(path.join(base, "skills/poteto-mode"), { recursive: true });
  mkdirSync(path.join(base, "docs/harness"), { recursive: true });
  writeFileSync(path.join(base, "skills/poteto-mode/SKILL.md"), "# fake");
  writeFileSync(path.join(base, "docs/harness/claude-code.md"), "# fake");
  return home;
}

describe("pstack-required hook", () => {
  it("is registered for every prompt and for startup, resume, clear and compact, next to the unchanged plugin pin", () => {
    const s = JSON.parse(read(".claude/settings.json"));
    const cmd = (e: string) => `bash "$CLAUDE_PROJECT_DIR/.claude/hooks/pstack-required.sh" ${e}`;
    expect(s.hooks.UserPromptSubmit).toEqual([{ hooks: [{ type: "command", command: cmd("UserPromptSubmit"), timeout: 10 }] }]);
    expect(s.hooks.SessionStart).toEqual([{ matcher: "startup|resume|clear|compact", hooks: [{ type: "command", command: cmd("SessionStart"), timeout: 10 }] }]);
    expect(s.enabledPlugins).toEqual({ "pstack@cursor-plugins": true });
    expect(s.extraKnownMarketplaces["cursor-plugins"]).toEqual({ source: { source: "github", repo: "cursor/plugins", ref: "7a583913eb1b8d1a0ee76753d1a2cf072e7b54f9" }, autoUpdate: false });
  });

  it("uses exactly the version pinned in docs/engineering/pstack.md", () => {
    expect(docVersion()).toBe("0.15.46");
    expect(readFileSync(HOOK, "utf8")).toContain(`PSTACK_VERSION="${docVersion()}"`);
  });

  it.each(["UserPromptSubmit", "SessionStart"])("%s with the pinned install: valid hook JSON naming the entry point, adapter, playbooks and worker brief", (event) => {
    const home = fakeInstall(docVersion()!);
    try {
      const out = run(event, home);
      const base = path.join(home, ".claude/plugins/cache/cursor-plugins/pstack", docVersion()!);
      expect(out.hookSpecificOutput.hookEventName).toBe(event);
      const ctx = out.hookSpecificOutput.additionalContext;
      for (const p of ["skills/poteto-mode/SKILL.md", "docs/harness/claude-code.md", "skills/poteto-mode/playbooks/", "skills/poteto-mode/worker.md"]) expect(ctx).toContain(path.join(base, p));
      expect(ctx).toContain("for ALL work");
      expect(ctx).toContain("since the last compaction");
      expect(ctx).toContain("name that playbook");
      expect(ctx).toContain("docs/engineering/pstack.md");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("another installed version does not count: the hook reports the pinned one missing and points to setup", () => {
    const home = fakeInstall("9.9.9");
    try {
      const ctx = run("UserPromptSubmit", home).hookSpecificOutput.additionalContext;
      expect(ctx).toContain("is not installed");
      expect(ctx).toContain("Claude Code setup in docs/engineering/pstack.md");
      expect(ctx).not.toContain("Before acting");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("AGENTS.md keeps the pstack default and points every agent at the repository rules", () => {
    const a = read("AGENTS.md");
    expect(a).toContain("Use pstack for all Hone development work.");
    expect(a).toContain("[Hone's pstack workflow](docs/engineering/pstack.md)");
    expect(a).not.toContain("OpenWiki");
    expect(a).toContain("[CLAUDE.md](CLAUDE.md)");
  });
});
