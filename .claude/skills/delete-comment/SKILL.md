---
name: delete-comment
description: Run one wave of Hone's comment ratchet. Inventory the comments under a path, classify each block as Tautology, Excuse, Stale or Decision Record, delete it, file an issue for each Excuse root cause, move each Decision Record into docs/decisions/, and tighten the baseline. Use when asked to delete, audit or burn down comments in part of the repo.
disable-model-invocation: true
---

# /delete-comment

Argument: one or more path prefixes, such as `components/` or `lib/payments/`. With none, pick the directory with the most unpinned blocks from `node scripts/comments/census.mjs --estimate` and say which you picked.

New code carries no comments. `npm run comments:check` fails when a file gains one. The baseline in `scripts/comments/baseline.json` only shrinks. This skill shrinks it.

## Rubric

Classify each comment **block** (consecutive whole-line comments are one block):

| Category | Test | Action |
|---|---|---|
| Tautology | Restates what the code, a name or a type already says. | Delete. |
| Stale | Names code, files, behaviour, tickets or plans the current tree no longer has. Check before you call it current. | Delete. |
| Excuse | Admits a workaround, hack, shortcut, TODO, known gap or "for now" shape that the code should not need. | Delete. File the fix as a GitHub issue. |
| Decision Record | Explains a non-obvious *why* that someone would otherwise undo: a clinical, security, privacy, payment, concurrency, browser or provider constraint, a rejected alternative, or a review finding that shaped the code. | Move into `docs/decisions/`, then delete. |

When a block mixes categories, the strongest wins: Decision Record over Excuse over Stale over Tautology. A section banner or a bare label is a Tautology. A reference to a PR, review finding or ticket only counts as a Decision Record when the reason it records still holds in the current code.

The policy in `scripts/comments/policy.mjs` decides what is never counted: tool directives (`eslint-disable`, `@ts-expect-error`, `@vitest-environment`, triple-slash references and similar), licence notices, fixtures, `openwiki/`. Applied migrations and rollbacks under `supabase/` are frozen. They are counted but never edited. SQL files are counted but never rewritten by the codemod: retire a SQL comment by hand, in a new migration where the file is applied.

## Steps

1. Inventory: `node scripts/comments/inventory.mjs inventory <scratch>/inv.json <prefix>...`. Each block carries `pinnedBy`, the tests whose string or regex literals quote it.
2. Skip pinned blocks in this wave. A pinned comment is a guard's target. Retiring one means moving that guard onto the behaviour it protects (extend the guard, never reword around it). That is a separate, reviewed change.
3. Classify the unpinned blocks. Fan out to subagents per the host's delegation policy, about 250 blocks each, files kept together. Each returns JSON lines `{id, category, reason, rootCause?, topic?, record?}`. `rootCause` groups Excuses. `topic` (kebab-case) and `record` (the decision, restated as plain prose that stands alone without the code) carry Decision Records. Read and spot-check every Decision Record and Excuse yourself before acting.
4. Decision Records: add or extend one `docs/decisions/<area>-<topic>.md` per topic. Each entry names the file and symbol it governs, the decision and the reason. Public text only: no tenant, studio or person names, ids, emails or private paths.
5. Excuses: run `gh issue list --label comment-excuse --state open` first and extend a matching issue instead of opening a duplicate. File one issue per root cause, label `comment-excuse`, listing every file and symbol it touches. Public text only.
6. Delete: write the chosen ids to `<scratch>/ids.txt`, then `node scripts/comments/inventory.mjs delete <scratch>/inv.json <scratch>/ids.txt`. The codemod refuses pinned or frozen blocks, SQL files and a stale inventory.
7. Tighten: `npm run comments:baseline`. It lowers counts and never raises one.
8. Prove: `npm run comments:check`, typecheck, lint, and the tests `npm run ci:plan -- --json` selects for the diff, plus every test that reads a touched file. A deleted comment can still break a source guard that measures distance or line numbers.
9. Report: blocks per category, lines shed, decision files written, issues filed, pinned blocks left for a guard change.
