# ADR golden-0004: the linter is unbypassable

| Field | Value |
|---|---|
| **Status** | ACCEPTED, 2026-12-07 |
| **Decided by** | Operator directive (golden-path lock) |
| **Enforced by** | `scripts/golden-guards.mjs`, `tests/golden/guard-baseline.json`, `tests/golden/guards.test.ts`, `eslint.config.mjs` (`reportUnusedDisableDirectives: "error"`), `.github/CODEOWNERS` |

## Law

No person or agent switches a guard off to get green. Each of these fails CI:

| Bypass | Rule |
|---|---|
| `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck` | Ratcheted per file. Counts may go down, never up. |
| `.skip`, `.todo`, `.fails`, `.fixme`, `xit`, `xdescribe` in tests | Ratcheted per file. |
| `.only` | Never allowed. |
| `continue-on-error: true`, `\|\| true`, `--passWithNoTests`, `--no-verify`, a non-zero `--max-warnings` in workflows or `package.json` | Ratcheted per file. |
| Any marker in a golden proof file (model, fuzz suite, e2e spec, DB-write test) | Never allowed. |
| An edit to a protected guard file (lint config, guard scripts, golden infrastructure, drift lock, vitest config) | Fails until the baseline is re-recorded. The baseline is owned in `.github/CODEOWNERS`. |
| A stale `eslint-disable` | Lint error. |

`node scripts/golden-guards.mjs record` refuses to raise any count. The fix for a new marker is
to fix the code, never to raise the baseline.

## Limits

These checks run in CI. Two repository settings make them binding, and only the owner can set
them: branch protection must require the `validate` check, and the ruleset must require
code-owner review for the guard files.
