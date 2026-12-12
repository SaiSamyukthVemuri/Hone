# Agent-facing text: inventory and claim classification

Measured at `origin/main` `d7911ba44` with `node scripts/agent-context.mjs` (sizes in bytes).

## What an agent session starts with

| File | Bytes | How it loads |
|---|---:|---|
| `CLAUDE.md` | 22,190 | auto (Claude Code) |
| `docs/engineering/pstack.md` | 9,526 | auto (`@` import from CLAUDE.md) |
| `AGENTS.md` | 1,162 | auto (`@` import; Codex reads it directly) |
| `.cursor/rules/hone-pstack.mdc` | 392 | auto (Cursor only) |
| `pstack-required.sh` hook output | ~620 per event | SessionStart and every UserPromptSubmit |
| **auto-loaded total** | **33,270** | about 8.3k tokens before the first prompt |
| `ENGINEERING_STANDARDS.md` | 9,088 | linked from CLAUDE.md |
| `DESIGN.md` | 21,441 | linked from CLAUDE.md |
| `docs/engineering/local-db-testing.md` | 1,541 | linked from CLAUDE.md |
| `CONTRIBUTING.md` | 9,624 | humans; linked from README |
| 6 vendored skills in `.agents/skills` (symlinked into `.claude/skills`) + `HONE_PATCHES.md` | 103,809 | on demand; names and descriptions auto-load |
| `.claude/skills/verify-waitlist-lock-order` | 5,666 | on demand |

Outside the scope of this audit: `docs/**` holds 97 Markdown files (5.6 MB). Its largest files are records:
`current-state.md` 980 KB, `13_BACKLOG_AND_DECISIONS.md` 603 KB, `migration-ledger.md` 540 KB, `release-changelog.md`
480 KB and `CANONICAL_ROADMAP.md` 479 KB. They hold history, not instructions, and historical apply records are never
rewritten. The ablation transcripts show whether agents open them.

## CLAUDE.md, claim by claim

The classes are:
- **R**: restates code or an existing check, so it is deleted.
- **E**: mechanically enforceable, so it is converted to a check and its prose deleted.
- **J**: judgment or authority, so it is kept if concise.
- **H**: history or narrative, so it is deleted.

| § | Claim | Class | Evidence / new check |
|---|---|---|---|
| top | pstack is the default workflow (`@docs/engineering/pstack.md`) | J | failed the A-vs-B rule; kept by operator-rule exception, recommendation in RESULTS.md |
| top | ENGINEERING_STANDARDS / DESIGN are canonical; LAW/CONTRACT/PILOT/AUTHORITY tags | J | B-only; failed B-vs-C, deleted (AGENTS.md keeps the precedence line) |
| top | Risk tier from `ci:plan --json`; escalate; never de-escalate; no T3 ceremony on T0/T1 | J | B-only; failed B-vs-C, deleted |
| 1 | Two incidents where the tested tree ≠ the committed tree | H | in `scripts/verify-prepush.mjs` header |
| 1 | The 8-step git sequence and what `verify:prepush` checks | R | `scripts/verify-prepush.mjs`; `tests/ci/ci-config.test.ts` |
| 1 | `supabase/config.toml` / `local-env.ts` ports never edited for a test run | **E** | **new**: `verify:prepush` "stack config is unchanged" check + `tests/scripts/verify-prepush-stack-config.test.ts` |
| 2 | Migration number, max and duplicates are derived by `migration:state` | R | `scripts/migration-state.mjs` |
| 2 | Regenerate the schema snapshot after a migration; never hand-merge it | R | `tests/scripts/schema-snapshot-cli.test.ts`, `registry-app-references.test.ts` (message names the command) |
| 2 | No `toBe(0166)` / version-regex pins; only the max's test asserts `isRepoMax` | R | `tests/migrations/max-pin-tripwire.test.ts` |
| 2 | Hosted state is declared only in `migration-state.json`; other docs reference it | J (partly R) | `tests/docs/canonical-production-facts.test.ts` checks the long-lived docs; B-only prose deleted |
| 3 | CI lane table | R | `scripts/classify-changes.mjs`; `npm run ci:plan` prints it |
| 3 | Heavy lanes wait for cheap ones; narrower non-required lanes | R | `.github/workflows/ci.yml`; `tests/ci/ci-config.test.ts` |
| 3 | Use `ci:plan` / `verify:changed`, not hand-picked scope | J | B-only; failed B-vs-C, deleted (CONTRIBUTING.md names both commands) |
| 3 | Browser groups, shards, aggregator name | R | `scripts/browser-groups.mjs`; `tests/ci/browser-selection.test.ts` |
| 4 | One watcher per head; no parallel polling; cancel superseded runs | J | authority block, kept verbatim |
| 4 | Merge authorization: exact head, standing routine-merge conditions and exclusions | J | authority block, kept verbatim |
| 4 | Codex threads are evidence; resolving a thread | J | authority block, kept verbatim |
| 4 | CI time-budget incidents (three run ids, F-PAY-002, apt mirror) | H | ceilings > targets enforced by `tests/ci/ci-config.test.ts`; install bounds derived from the script |
| 4 | A cancelled shard: check what completed before blaming the diff | J | B-only; failed B-vs-C, deleted |
| 5 | Local test-stack isolation | J | authority block, kept verbatim; the paired guard is `e2e/helpers/local-env.ts` |
| 5 | No production write; read-only SQL via `db query --linked`; check `project-ref`; applied migrations frozen | J (frozen part R) | authority block; frozen bytes are `tests/migrations/applied-migration-bytes.test.ts` |
| 5 | Migration opens `begin;`/`commit;` with `set local lock_timeout` inside | R | `tests/migrations/migration-transaction-guard.test.ts` |
| 5 | Revoke EXECUTE from public/anon/service_role (authenticated-only) | R | `tests/security/clinical-rpc-grant-guard.test.ts` |
| 5 | Revoke EXECUTE from public/anon/authenticated (service-role-only) | **E** | **new**: `tests/security/service-role-rpc-grant-guard.test.ts` (218 functions checked, 0 faults) |
| 5 | Actions SHA-pinned, `contents: read`, `persist-credentials: false`, the two sanctioned credentials | R | `tests/ci/ci-config.test.ts`, `tests/ci/postmerge-proof.test.ts`, `tests/ci/repo-hardening.test.ts` |
| 5 | `supabase/setup-cli` stays on v1 | R | `tests/ci/repo-hardening.test.ts` |
| 5 | Codex review is operator-side; never wired into a workflow | R | `tests/ci/ci-config.test.ts` refuses any other credential |
| end | DRAFT-DEFERRED meaning (from AGENTS.md) | J | B-only; failed B-vs-C, deleted from CLAUDE.md and AGENTS.md |

Out of 29 claims: 13 are R, 2 are E (both converted), 4 are H, and 10 are J. After the ablation
([RESULTS.md](RESULTS.md)) only the authority block (kept byte-for-byte) and the pstack import (operator rule) remain
in the root.

## The other files

For each claim, the classification of DESIGN.md, ENGINEERING_STANDARDS.md, CONTRIBUTING.md, local-db-testing.md and
the skills names the enforcing file or the proposed check. Summary:

| File | R | E | J | H | Drift found |
|---|---:|---:|---:|---:|---|
| DESIGN.md | 13 | 22 (9 partly covered) | 21 | 6 | the Fraunces ban is already broken in `OnboardingWizard.tsx` |
| ENGINEERING_STANDARDS.md | 3 | 1 | 22 | 0 | it says it is "not restated" in CONTRIBUTING, but CONTRIBUTING restated it |
| CONTRIBUTING.md | 12 | 13 | 13 | 0 | `npm run ci` contents were wrong; the token-route list had 6 entries and the registry has 7 |
| local-db-testing.md | 2 | 0 | 3 | 1 | none |
| verify-waitlist-lock-order skill | 10 | 1 | 5 | 2 | none; most of the body describes its own test |
| HONE_PATCHES.md | 6 | 0 | 2 | 4 | `skills-lock.json` is read by nothing |
| vendored animation/UI skills | — | — | all | — | `pick-ui-library` contradicts DESIGN LAW 15/16; the spring/gesture sections need a motion library DESIGN forbids |
