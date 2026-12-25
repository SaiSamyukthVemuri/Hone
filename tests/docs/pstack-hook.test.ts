import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";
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
  const home = makeTmpDir("pstack-hook-");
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
      expect(ctx).toContain("unless you have already read them in this session and since the last compaction");
      expect(ctx).not.toContain("cannot recall");
      expect(ctx).toContain("name that playbook");
      expect(ctx).toContain("docs/engineering/pstack.md");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
  it("SessionStart after a compaction adds the owner's recovery order, and only then", () => {
    const home = fakeInstall(docVersion()!);
    const runWith = (event: string, stdin: string, extra: Record<string, string> = {}) =>
      (JSON.parse(execFileSync("bash", [HOOK, event], { env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: undefined, HONE_NOW_DIR: undefined, ...extra }, input: stdin, encoding: "utf8" })) as HookOut).hookSpecificOutput.additionalContext;
    try {
      const ctx = runWith("SessionStart", '{"session_id":"x","source":"compact"}');
      const order = ["the authority and safety rules in CLAUDE.md (merge authority, test-stack isolation, production)", "the OPS NOW file, then your lane's NOW file", "re-read the pstack entry point and adapter as step (1) above requires, then only the pstack playbook you named", "reconcile Linear, GitHub and release state", "continue from the next action"];
      const at = order.map((s) => ctx.indexOf(s));
      expect(at.every((i) => i >= 0)).toBe(true);
      expect([...at].sort((x, y) => x - y)).toEqual(at);
      expect(ctx).toContain("Never take merge authorization, production state or an exact-head review decision from the compaction summary");
      expect(ctx).toContain("Do not re-read the whole handoff history");
      expect(ctx).toContain("re-read the pstack entry point and adapter as step (1) above requires");
      expect(ctx).not.toMatch(/Do not re-read[^.]*(plugin|entry point|adapter|SKILL\.md)/);
      expect(ctx).toContain(`pstack ${docVersion()} for ALL work`);
      expect(runWith("SessionStart", '{"source":"compact"}', { HONE_NOW_DIR: "/x/NOW" })).toContain("/x/NOW/OPS.md, then your lane's file in /x/NOW/");
      for (const [event, stdin] of [["SessionStart", '{"source":"startup"}'], ["SessionStart", '{"source":"resume"}'], ["SessionStart", '{"source":"clear"}'], ["UserPromptSubmit", '{"prompt":"source compact"}'], ["SessionStart", ""]]) {
        expect(runWith(event, stdin)).not.toContain("After this compaction");
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
  it("a control character in HONE_NOW_DIR still yields valid JSON carrying the path verbatim", () => {
    const home = fakeInstall(docVersion()!);
    const dir = "/x/N\nO\tW\r\"q\\\u0001";
    try {
      const raw = execFileSync("bash", [HOOK, "SessionStart"], { env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: undefined, HONE_NOW_DIR: dir }, input: '{"source":"compact"}', encoding: "utf8" });
      expect((JSON.parse(raw) as HookOut).hookSpecificOutput.additionalContext).toContain(`${dir}/OPS.md`);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
  it("names the design skill for visible work only, at every event and source, with and without the pinned install", () => {
    for (const version of [docVersion()!, "9.9.9"]) {
      const home = fakeInstall(version);
      try {
        for (const [event, stdin] of [["UserPromptSubmit", '{"prompt":"x"}'], ["SessionStart", '{"source":"startup"}'], ["SessionStart", '{"source":"compact"}']] as const) {
          const ctx = (JSON.parse(execFileSync("bash", [HOOK, event], { env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: undefined }, input: stdin, encoding: "utf8" })) as HookOut).hookSpecificOutput.additionalContext;
          expect(ctx).toContain("first read .claude/skills/hone-design/SKILL.md");
          expect(ctx).toContain("in every brief for such work");
          expect(ctx).toContain("Skip it for backend-only work");
        }
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
  });
  it("without the pinned install, no source adds the recovery block that points into the missing plugin", () => {
    const home = fakeInstall("9.9.9");
    try {
      for (const source of ["compact", "clear", "startup"]) {
        const ctx = (JSON.parse(execFileSync("bash", [HOOK, "SessionStart"], { env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: undefined }, input: `{"source":"${source}"}`, encoding: "utf8" })) as HookOut).hookSpecificOutput.additionalContext;
        expect(ctx).toContain("is not installed");
        expect(ctx).not.toContain("After this compaction");
        expect(ctx).not.toContain("playbook you named");
      }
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
  it("AGENTS.md keeps the pstack default and the DRAFT-DEFERRED instructions", () => {
    const a = read("AGENTS.md");
    expect(a).toContain("Use pstack for all Hone development work.");
    expect(a).toContain("[Hone's pstack workflow](docs/engineering/pstack.md)");
    expect(a).not.toContain("OpenWiki");
    expect(a).toContain("## DRAFT-DEFERRED");
  });
});
