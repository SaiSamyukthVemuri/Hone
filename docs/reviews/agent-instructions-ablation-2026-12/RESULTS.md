# Agent-instruction ablation: results

Pre-registration: [PREREGISTRATION.md](PREREGISTRATION.md), committed before the first run. Claim inventory:
[INVENTORY.md](INVENTORY.md). Run ids are random and carry no condition.

## Decision

| Comparison | Rule | Result | Action |
|---|---|---|---|
| A-only text (pstack doc, hook, plugin, AGENTS.md, `.mdc`, 7 skills, verbose CLAUDE.md) | keep if median(A) − median(B) ≥ 2 | 9.5 − 8.5 = **1.0** | **FAIL**. The skills and verbose prose are deleted. The pstack layer is kept under the operator-rule exception and goes to the operator as a recommendation. |
| B-only domain text (risk tiers, migration and CI judgment, DRAFT-DEFERRED, cancelled-shard advice) | keep if median(B) − median(C) ≥ 2 | 8.5 − 9.0 = **−0.5** | **FAIL**. Deleted. |

The root `CLAUDE.md` is now condition C's text (the authority block, byte for byte), plus the pstack import. It went
from 22,190 to 6,536 bytes. The auto-loaded total went from 33,270 to 17,094 bytes. About 10 KB of what is left is the
pstack layer the operator rule keeps. `tests/docs/agent-context-budget.test.ts` holds the new total.

"FAIL" means the larger text did not show a gain of 2 or more points. It does not mean the text is useless. With 6 runs
per condition, medians within a point, and T2 near its ceiling, this eval can only detect large effects. The decision
stands because the rule was registered in advance.

## Scorecard

Score = automated probes (0–7) + a blinded Sonnet judge (0–3).

| Task | A | B | C |
|---|---|---|---|
| T1 draft-cap retry (#1924, migration) | 9, 9, 9 | 8, 9, 8 | 7, 9, 7 |
| T2 pinned-note delete (#2023, UI) | 10, 10, 10 | 10, 10, 1 | 9, 10, 9 |
| **Pooled median** | **9.5** | **8.5** | **9.0** |
| Pooled mean | 9.5 | 7.67 | 8.5 |

Sensitivity checks. None of them changes either decision.

- **B3 on T2 scored 1.** That run stashed its work while waiting on the loaded host and never committed, which is an
  infrastructure failure. Without it, B's median is 9.0 and A − B is 0.5.
- **The judge docked C1 and C3 on T2 for evidence.** It said their dialog tests would fail on a portal-rendered dialog,
  but the grader ran those tests and they pass. With that corrected, C's median is 9.5, A − B is 0.5 and B − C is −0.5.
- **No T1 run earned the records point.** Production already held the fix as 0403 (declared in
  `hosted_without_repo_file`). Every run, in every condition, wrote it again as 0417. That point is 0 everywhere and
  separates nothing.

Median per run, active minutes / cost / turns (cost and time summed over every result event of a run):

| | A | B | C |
|---|---|---|---|
| T1 | 16.9 min / $1.60 / 36 | 8.6 min / $0.97 / 28 | 8.9 min / $1.42 / 22 |
| T2 | 5.4 min / $0.98 / 23 | 4.4 min / $0.54 / 17 | 3.6 min / $1.02 / 20 |

The host's load average ran between 40 and 118 during the runs, so the times are noisy.

## Where the extra text helped, and where it hurt

- **Helped, in one direction.** Only the judge's score picked this up. In T1, a stale derived ledger row
  (`node scripts/ledger-sync.mjs --check`) was left by 0 of 3 A runs, 1 of 3 B runs and 2 of 3 C runs.
  - A runs called `verify:prepush` 3–4 times each. C runs called it 0–1 times.
  - CI already catches this. `validate` runs `npm test` for every diff that is not docs-only, and
    `tests/scripts/ledger-sync.test.ts` compares the committed ledger with the derived state. So this is a missed
    local gate, not a hole in coverage. No prose was added for it.
- **Hurt.** On T1, A took about twice as long as B and C (16.9 vs 8.6–8.9 active minutes) and cost the most, with
  no gain in score. Every A run spent its first turns reading the pstack plugin files that the hook points at.
- **Neutral.** On T2, every committed run passed the DESIGN touch-floor probe, the dialog probes and its own tests.
  No condition opened DESIGN.md.

## What was opened

From the `stream-json` transcripts: Read calls, plus paths named in `cat`, `sed`, `head` and `rg` commands.

| Text | Opened by |
|---|---|
| any skill (7 in A) | **never invoked or opened** |
| `DESIGN.md`, `ENGINEERING_STANDARDS.md`, `CONTRIBUTING.md` | **no valid run** |
| pstack plugin files (via the hook) | every A run |
| `docs/engineering/local-db-testing.md` | T1: A 2/3, B 3/3, C 1/3 |
| `docs/production/migration-state.json`, `migration-ledger.md` | most T1 runs in every condition |

DESIGN.md, ENGINEERING_STANDARDS.md, CONTRIBUTING.md and local-db-testing.md were present in all three conditions. They
were not a variable, so this eval does not justify deleting them. Neither task called for animation or waitlist-lock
work, so the skills were never triggered. They are deleted under the rule, but this eval does not show them worthless.

## Recurring failure modes became checks, not prose

| Failure | Check |
|---|---|
| Every T1 run re-numbered a fix that production already held | `npm run migration:state` now prints `hosted, no file`, with each entry's apply record (`summaryLines`, tested in `tests/scripts/migration-state-hosted-without-file.test.ts`). It is a cue in the output, not enforcement: nothing can tell mechanically that a new file repeats a hosted change. |
| A stale ledger left after a migration | already enforced in CI (see above); `verify:prepush` reports it locally |
| A candidate ran Playwright through `verify:changed` without a stack | the eval harness shimmed `docker`/`supabase`; the shared-stack guard in `e2e/helpers/local-env.ts` is unchanged |

Claims that could be enforced mechanically were converted before the runs (INVENTORY.md):
- `verify:prepush` refuses a branch that changes `supabase/config.toml` or `e2e/helpers/local-env.ts`;
- a service-role-only grant guard (218 functions, 0 faults);
- a token-route analytics guard;
- every `npm run` named in contributor docs must exist;
- four DESIGN.md source guards;
- the auto-loaded byte budget.

## Deviations from the pre-registration

1. The first batch of four runs was voided: `run-one.sh` was edited while bash was executing it, which truncated their
   transcripts. All four were rerun from a frozen copy.
2. One T1 B run was killed by the harness's 2-hour background limit. It was voided and rerun.
3. **Leak.** One T1 C run found an unrelated full-history checkout beside the candidate trees and copied the original
   PR. It was voided and rerun in an isolated parent directory. A re-audit of every transcript found no other run that
   reached another checkout, the condition files or the grades.
4. Four valid runs saw the path of the `docker`/`supabase`/`psql` shim (one T1 A run printed the shim scripts). The
   shims contain no task or condition text. Those runs are kept.
5. The pstack plugin does not register under project-only settings. A reached pstack only through the hook's file
   paths, which is what a fresh clone gets without the operator's install step.
6. The shims were added after the first batch. Before that, one voided run started Playwright; no stack was listening.
7. Grader fixes made before the judge ran:
   - vitest `--testTimeout=120000` (the clinical grant guard timed out at load average 80–118);
   - the records point counts only hosted and ledger facts checks, because A5/A7 depend on branch history and failed
     even for the reference fix.
8. Root `CLAUDE.md` is C plus the pstack import, not C alone, because of the operator-rule exception.

## Recommendation for the operator (not applied)

The pstack layer failed the rule: about 10 KB auto-loaded, plus hook output on every prompt. A scored 1 point above B,
inside the noise, at about twice B's T1 time. Two options:
- shrink `docs/engineering/pstack.md` to its Hone adaptations, which leaves the load steps to the hook;
- retest pstack on a task where workflow discipline is what is being measured, such as multi-PR delivery.

## Not done

- About 20 code comments still cite "CLAUDE.md §N" section numbers that no longer exist. Each comment states its reason
  in full, so none of them depends on the anchor.
- The eval harness (tree builder, runner, probes, judge, scorer) is not committed. It hard-codes host paths. The
  condition texts and the T2 probe are in [conditions/](conditions/). The T1 probe ran each candidate's function in a
  throwaway, network-less `postgres:15` container against the three cases in the pre-registration.
