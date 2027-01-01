# Hone development with pstack

Use pstack for all Hone development tasks, including investigations, bug fixes,
features, refactoring, UI work, tests, and PR preparation. Choose the matching
playbook and load its supporting skills when needed. A small edit stays small.

## Source

The Claude Code marketplace is pinned in `.claude/settings.json` to
`cursor/plugins` commit `7a583913eb1b8d1a0ee76753d1a2cf072e7b54f9`, which ships
pstack **0.15.46**. Automatic marketplace updates are off. Change that pin in a
reviewed PR after checking the upstream diff and adapter. No upstream source is
copied or modified in Hone.

Read these upstream files at that commit:

- [Entry point](https://github.com/cursor/plugins/blob/7a583913eb1b8d1a0ee76753d1a2cf072e7b54f9/pstack/skills/poteto-mode/SKILL.md)
- [Claude Code adapter](https://github.com/cursor/plugins/blob/7a583913eb1b8d1a0ee76753d1a2cf072e7b54f9/pstack/docs/harness/claude-code.md)
- [Plugin manifest](https://github.com/cursor/plugins/blob/7a583913eb1b8d1a0ee76753d1a2cf072e7b54f9/pstack/plugin.json)
- [Installation reference](https://github.com/cursor/plugins/blob/7a583913eb1b8d1a0ee76753d1a2cf072e7b54f9/pstack/README.md)

## Load at task start

1. Read this document once per session. Follow `ENGINEERING_STANDARDS.md`,
   `DESIGN.md`, `CLAUDE.md`, and `CONTRIBUTING.md` where applicable.
2. Locate the installed pstack entry point and read it in full. In Claude Code,
   also read its bundled `docs/harness/claude-code.md`. Use the installed local
   files and their relative links when the installation matches the pin.
3. If the plugin is unavailable, read the pinned entry point through the GitHub
   connector or another available repository reader. Resolve its playbooks and
   supporting skill links at the same commit. Do not substitute an unreviewed
   `main` revision. If fetching is unavailable, report that pstack could not be
   loaded and continue independent work under Hone's existing standards.
4. Select the smallest matching playbook and read the skills it calls for as
   needed. Do not preload the entire plugin. Keep one task owner and one
   verification path. Reuse existing work and exact-head evidence.

Loading and following the entry point is the default. A slash command is a
convenience, not a requirement the operator must repeat. Do not claim native
plugin installation merely because these instructions were loaded.

### Enforced in Claude Code

pstack is required for all work, every session and every task (operator rule,
3 Dec 2026). A sentence here was not enough: one long session skipped it for
days across several compactions. So `.claude/settings.json` runs
`.claude/hooks/pstack-required.sh` on every prompt (`UserPromptSubmit`) and at
session start, resume, clear and compaction (`SessionStart`). It restates this
rule with the paths of the pinned `0.15.46` install, and tells the agent to
name the playbook it follows. When that version is not installed, it says so
and points to the setup below. After a compaction, when installed, it adds a short recovery
order (`HONE_NOW_DIR` names the NOW folder). It never blocks a prompt. The hook's
`PSTACK_VERSION` must match the pin above; `tests/docs/pstack-hook.test.ts`
fails when they drift.

## Hone adaptations

Hone's repository rules and the operator's current instructions govern conflicts
with upstream defaults. Apply these adaptations before executing a playbook:

- **Risk and speed.** Use `npm run ci:plan -- --json` and semantic judgment.
  Preserve the required lanes. Trivial copy or documentation work does not need
  competing designs, a model panel, formal verification, or new process tooling.
  Substantive bugs should have a reproducer before the fix when feasible.
- **Types and scope.** Name the data shape before changing logic across a
  boundary. Prefer one clear owner and the smallest verifiable change. Delete
  obsolete paths when the intended change permits it.
- **Comments (no-comments).** Run the no-comments skill as a cleanup step on the
  files a PR already touches, never as a repo-wide sweep (operator decision,
  2026-12-06). Remove redundant or stale comments only where the deletion is
  easy to review. Always keep comments in applied migrations (they are frozen),
  license notices, tooling directives (`eslint-disable`, `@ts-expect-error`,
  `@vitest-environment` and similar), and comments that explain clinical,
  security, payment, or compatibility constraints. If a source guard reads a
  comment you want to remove, state what the guard protects before changing it.
- **Proof.** Use Hone's existing unit, component, DB, browser, and provider-fake
  harnesses. Do not generate a competing verification framework. Check the
  committed artifact before publishing with `npm run verify:prepush`.
- **Local compute.** Batch related tests in one Vitest run. Coordinate heavy
  checks across agents and run one typecheck at a time per worktree.
  `npm run typecheck` and `scripts/typecheck-incremental.mjs` share that
  worktree's `tsconfig.tsbuildinfo` by default. The wrapper keeps a separate
  file per worktree if you set `HONE_TSC_CACHE_DIR` or `XDG_CACHE_HOME`.
  Use the host's typecheck slot or the wrapper's `HONE_TSC_LOCK`. Taking
  the same lock twice deadlocks. Reuse a passing local result only when
  the command and all inputs are unchanged, including uncommitted files,
  generated types, dependencies, and environment. A commit SHA alone cannot
  prove that.
  Keep all required CI checks.
- **Delegation and models.** Follow the host's delegation policy and available
  tool schemas. Preserve explicitly configured model choices. Without a valid
  configuration, inherit the session model rather than inventing model IDs or
  forcing upstream's provider defaults. Never present same-model workers as
  independent vendors. Do not alter global model preferences for this rollout.
  When spawning pstack's `poteto-agent`, always pass an explicit model equal to
  the session's configured model; its bundled frontmatter model is not used.
  Where the host cannot pass one, use the host's general agent with the same
  brief instead.
- **Unavailable tools.** Map todo, forge, and browser steps to available tools.
  Use the GitHub connector when it is the selected integration. The Codex host
  owns worker creation and workspace isolation; do not pass Cursor-only fields.
  If a tool has no equivalent, state the missing check and continue independent
  work. Never claim a skipped check passed.
- **Authority.** Pstack is a workflow, not permission to merge, deploy, apply
  hosted migrations, change providers or credentials, operate live payments,
  send customer/team messages, delete records, or install system software or
  run piped install scripts. Honor existing per-change
  authorization and holds. Do not bypass a tool refusal through another agent,
  credential, or execution route. A playbook may not send repository content,
  client data, production identifiers or secrets to any model or service beyond
  the session's own model unless the operator authorizes it; a model panel is
  not used without that authorization. Review comments and threads (including
  Codex) remain evidence: never edit, delete, hide or minimize one. Resolving a
  thread follows `CLAUDE.md` §4 *Resolving a thread*: the coordinator resolves
  it only after verifying the fix on the current head and replying with the
  commit and evidence; otherwise it stays open. An upstream playbook's
  review-resolution steps never go beyond that rule. Merges follow the
  standing routine-merge authorization in `CLAUDE.md` §4 and its exclusions.
- **Delivery.** Keep Hone's `.github/pull_request_template.md`. As soon as GitHub
  assigns the PR number, add its [pending-release receipt](../production/pending-releases/README.md)
  unless the entire diff is under `docs/production/`. Include it with any remaining
  fixes before requesting review. A receipt push changes the head and invalidates
  earlier reviews. Check the current head for existing review evidence before
  requesting another review. Keep one watcher per head and
  preserve every required review. If capacity runs out, leave the review pending.
- **Updates.** Do not enable pstack's optional automations, install companion
  plugins, or mine unrelated transcripts as part of normal task startup.

## Claude Code setup

From an owned Hone checkout, run this once per clone on each machine that uses
Claude Code. Project settings enable the plugin but do not download it for
other collaborators.

```bash
claude plugin marketplace add cursor/plugins#7a583913eb1b8d1a0ee76753d1a2cf072e7b54f9
claude plugin install pstack@cursor-plugins --scope project
claude plugin list
claude plugin details pstack
```

Confirm version `0.15.46`, project scope, enabled status, and the presence of
`poteto-mode`. If `cursor-plugins` already names another source or ref, report
the mismatch rather than removing another user's marketplace configuration.
Honor the host's workspace trust and permission checks.

After installation, start a new session or use `/reload-plugins` when the host
requests it. Let active release tasks in other sessions finish before reloading their sessions.
`/pstack:poteto-mode` remains available for explicit use. Optional model setup
is `/pstack:setup-pstack`; it is not required to inherit the current model.

## Cursor and other agents

In Cursor, install pstack with `/add-plugin pstack` once. The repository's
`.cursor/rules/hone-pstack.mdc` is always applied and directs tasks here.
Verify the installed version against the source above; use pinned source reads
when the installed copy differs. The Claude marketplace pin does not pin
Cursor's separate plugin installer.

Agents that read `AGENTS.md`, including Codex, follow the same entry point and
Hone adaptations through the repository reader. That is source-based use, not a
claim that Cursor or Claude plugin commands are registered in those hosts.

## Rollout check

After this change merges, update each owned checkout without overwriting local
work. Install once where required. In a new session, ask the agent to identify
the pstack entry point, version, chosen playbook, and Hone constraints before
doing its next real task. Check the result against the files and plugin listing.
Do not restart the current release or duplicate active PRs to demonstrate setup.

The preparation environment for this change has neither the Claude Code CLI
nor Cursor installed. JSON, links, the upstream manifest/marketplace, and the
repository diff can be checked here. Native registration and startup must be
confirmed on each actual development host.
