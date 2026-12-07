#!/usr/bin/env node
// Measures the instruction text an agent session starts with in this repository.
//
//   node scripts/agent-context.mjs        # table of auto-loaded and on-demand agent text, with bytes
//   node scripts/agent-context.mjs --json
//
// AUTO-LOADED means a host puts it in context before the first prompt: CLAUDE.md and every file it pulls in with an
// `@path` line (recursively), AGENTS.md, always-applied Cursor rules, and the text of the project's SessionStart and
// UserPromptSubmit hooks. ON-DEMAND means an agent reads it only when something points it there: skills and the docs
// CLAUDE.md links to. tests/docs/agent-context-budget.test.ts caps the auto-loaded total.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const bytes = (root, file) => statSync(join(root, file)).size;

/** CLAUDE.md plus every `@path` import it reaches, depth first, each file once. */
export function claudeImports(root, file = "CLAUDE.md", seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  const out = [file];
  for (const line of readFileSync(join(root, file), "utf8").split("\n")) {
    const m = /^@(\S+)\s*$/.exec(line);
    if (!m) continue;
    const target = relative(root, join(root, dirname(file), m[1]));
    if (!existsSync(join(root, target))) throw new Error(`${file} imports ${m[1]}, which does not exist`);
    out.push(...claudeImports(root, target, seen));
  }
  return out;
}

function alwaysAppliedCursorRules(root) {
  const dir = join(root, ".cursor/rules");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".mdc") && /^alwaysApply:\s*true\s*$/m.test(readFileSync(join(dir, f), "utf8")))
    .map((f) => `.cursor/rules/${f}`);
}

/** Commands the project's settings run on SessionStart / UserPromptSubmit; their output is injected as context. */
function contextHooks(root) {
  const file = join(root, ".claude/settings.json");
  if (!existsSync(file)) return [];
  const hooks = JSON.parse(readFileSync(file, "utf8")).hooks ?? {};
  return ["SessionStart", "UserPromptSubmit"].flatMap((event) =>
    (hooks[event] ?? []).flatMap((h) => h.hooks ?? []).map((h) => ({ event, command: h.command })),
  );
}

function filesUnder(root, dir) {
  const abs = join(root, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs, { recursive: true })
    .map((f) => join(dir, String(f)))
    .filter((f) => statSync(join(root, f)).isFile() && f.endsWith(".md"));
}

export function agentContext(root = process.cwd()) {
  const imports = claudeImports(root);
  const auto = [...new Set([...imports, ...(existsSync(join(root, "AGENTS.md")) ? ["AGENTS.md"] : []), ...alwaysAppliedCursorRules(root)])];
  const linked = [...readFileSync(join(root, "CLAUDE.md"), "utf8").matchAll(/\]\((?:\.\/)?([^)#\s]+\.md)\)/g)]
    .map((m) => m[1])
    .filter((f) => existsSync(join(root, f)) && !auto.includes(f));
  // .claude/skills/<name> is often a symlink into .agents/skills; count each real file once.
  const real = new Set();
  const skills = [...filesUnder(root, ".agents/skills"), ...filesUnder(root, ".claude/skills")].filter((f) => {
    const r = realpathSync(join(root, f));
    return real.has(r) ? false : (real.add(r), true);
  });
  const row = (file, kind) => ({ file, kind, bytes: bytes(root, file) });
  const rows = [...auto.map((f) => row(f, "auto")), ...[...new Set(linked)].map((f) => row(f, "linked")), ...skills.map((f) => row(f, "skill"))];
  const hooks = contextHooks(root);
  const autoBytes = rows.filter((r) => r.kind === "auto").reduce((n, r) => n + r.bytes, 0);
  return { rows, hooks, autoBytes };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ctx = agentContext();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(ctx, null, 2));
  } else {
    for (const r of ctx.rows) console.log(`${String(r.bytes).padStart(8)}  ${r.kind.padEnd(6)}  ${r.file}`);
    for (const h of ctx.hooks) console.log(`    hook  ${h.event.padEnd(16)}  ${h.command}`);
    console.log(`${String(ctx.autoBytes).padStart(8)}  auto-loaded total (hooks excluded)`);
  }
}
