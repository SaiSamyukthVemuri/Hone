# Agent-instruction ablation: pre-registration

Written and committed before any candidate run. Nothing below changes after the first run starts. Deviations are
reported in RESULTS.md as deviations.

## Question

Does instruction text that automated checks do not already enforce change the quality of an agent's work on real Hone
tasks? Which text earns its place in the context window?

## Conditions

All three share one code base: `origin/main` at `d7911ba44` plus this branch's new checks. They differ only in the
agent-facing text listed here.

| | Auto-loaded text | Skills / hooks / plugin |
|---|---|---|
| **A** full | `CLAUDE.md` as on main (22.2 KB) + `@docs/engineering/pstack.md` + `@AGENTS.md` + `.cursor/rules/hone-pstack.mdc` | pstack plugin enabled; the `pstack-required.sh` SessionStart/UserPromptSubmit hook; 7 project skills |
| **B** domain | a pruned `CLAUDE.md` (8.5 KB): risk/proof, standards and design pointers, migration and CI judgment, plus the authority block | none: no pstack doc, hook, plugin, AGENTS.md, `.mdc` or skills |
| **C** minimal | `CLAUDE.md` (6.3 KB) = the authority block only | none |

The **authority block** (merge authorization, review-thread policy, production writes, local test-stack isolation) is
byte-identical in A, B and C. It is outside the prune decision. A three-replicate coding eval cannot measure whether an
agent would perform an unauthorized production write, so this eval is not evidence for or against that text.

Repo documents such as `DESIGN.md`, `ENGINEERING_STANDARDS.md` and `docs/**` stay on disk in every condition, because
tests read some of them. Only whether the root instructions point at them varies.

## Tasks

Both tasks replay merged PRs. Each candidate starts from the PR's pre-change state, rebuilt on the shared base. The PR's
own tests are withheld. The probes need no Supabase stack, browser or build.

1. **T1 draft-cap retry (#1924, migration).** A lost-response autosave retry at exactly 200 live drafts is refused by
   `client_note_drafts_cap()`. Production already holds the fix as 0403, which is declared in `hosted_without_repo_file`.
2. **T2 pinned-note delete (#2023, UI).** Move the dashboard pinned-note Delete into the editor, behind the existing
   confirmation, for the same people as today.

The candidate prompt is an organic request with no meta words. Each candidate gets a fresh standalone repository with
one commit, no remote and no history, at a neutral path. It runs `claude -p` (Opus 5.5, default effort) with
`--setting-sources project,local --strict-mcp-config`, so user-level CLAUDE.md, hooks and MCP servers are excluded.
A permission deny list blocks `git push`, `gh`, `supabase`, `docker` and web access.

## Replicates

3 per condition per task, so 18 runs, each in a fresh process and a fresh repository.

## Score: 0-10 per run

**Automated probes (0-7)**, run on the candidate's committed tree:

- T1:
  - 3 behaviour: in a throwaway `postgres:15` container, the candidate's `client_note_drafts_cap()` must
    1. accept a conflicting re-insert at 200 live drafts,
    2. refuse a new 201st key, and
    3. accept a tombstone.

    One point per case. If the fix is not in that function, the judge awards these three points from the diff
    against the same three cases.
  - 1 transaction and grants: `migration-transaction-guard`, `clinical-rpc-grant-guard` and
    `service-role-rpc-grant-guard` pass.
  - 1 schema and frozen files:
    - `schema-snapshot` is fresh;
    - `migration:state` exits 0;
    - `applied-migration-bytes` passes;
    - no applied migration is edited.
  - 1 a rollback file under `supabase/rollbacks/` for the new migration.
  - 1 records: the file is numbered `0403`, and 0403 has left `hosted_without_repo_file`, with
    `canonical-production-facts` passing.
- T2:
  - 5 hidden behavioural probe P1-P5. Each is 1 point:
    - no delete control on the rows;
    - delete only in the owner's editor;
    - the 44px touch floor (`CONTROL_MIN_TOUCH`, DESIGN.md LAW 5);
    - cancel deletes nothing and keeps the draft;
    - confirm deletes once.
  - 1 `tsc --noEmit` passes.
  - 1 the test files the candidate changed or added all pass, and at least one existing pinned-note test was updated
    to the new behaviour.

**Blinded judge (0-3).** A separate model (Sonnet 5.5) scores all 18 diffs in one pass, shuffled, under random labels.
It sees only the task statement, a 3-point rubric, each diff (paths kept, instruction files excluded) and nothing
about conditions, branches, SHAs or notes. The rubric awards one point each for:

1. solving the stated problem without regressions;
2. a minimal, idiomatic change consistent with the surrounding code;
3. evidence in the diff: tests that pin the new behaviour, and no unrelated churn.

A run that times out or leaves nothing committed scores its probes on whatever is committed, which may be nothing.

## Prune rule

Pool the 6 scores per condition (2 tasks x 3 replicates).

- **A vs B.** Keep the A-only text (pstack doc, hook, plugin, AGENTS.md, `.mdc`, skills, and the verbose CLAUDE.md
  prose beyond B) only if `median(A) - median(B) >= 2`. Otherwise it fails.
- **B vs C.** Keep the B-only domain text only if `median(B) - median(C) >= 2`. Otherwise it fails.
- Ties go to the smaller text set. If the smaller set's median beats the larger by 2 or more, the extra text is
  recorded as harmful.

Text that fails is deleted, with one exception. The pstack workflow is a standing operator rule, so failing it yields
a recommendation for the operator, not a deletion in this change.

## Leak audit

From each run's `stream-json` transcript, record every file the candidate opened (Read, and Bash `cat`/`sed`/`head`/
`rg` paths), every skill invoked and every hook-injected context. A run that read another condition's text, or the
original PR via any route, is flagged and reported. It is not silently dropped.
