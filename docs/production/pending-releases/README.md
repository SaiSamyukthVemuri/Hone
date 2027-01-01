# Pending-release receipts

A production merge that is not record-only (it changes anything outside
`docs/production/**`) used to make the canonical record stale at once: rule
**A5** in `tests/docs/canonical-production-facts.test.ts` failed on the merge's
own push run until a dedicated record PR landed. A receipt in this directory
lets such a merge be **batched** into a later record refresh instead. The rule
it relaxes is not weakened: every claim a receipt makes is recomputed from git.

Authority: Sam's standing ruling, HON-18 comment 39ad5aaf, row "Production
records" (batch narrative record updates, keep exact release receipts
immediate, never weaken the oracle).

## The release step

Every release PR whose merge will not be record-only adds **one** file,
`docs/production/pending-releases/<PR>.json`, in the PR itself:

```json
{
  "pr": 1234,
  "runtime": true,
  "migrations": [],
  "release_receipt": "01-ops/1234-release-receipt.json"
}
```

- `pr`: the PR number. It must equal the number in the merge's subject, in
  whichever of the two covered forms the merge takes (see *Covered merge
  forms* below: `Merge pull request #1234 from ...` or a squash subject ending
  `(#1234)`), and the file name.
- `runtime`: `true` when the merge changes any runtime-bearing path, judged by
  the same rule A3 uses (`scripts/classify-changes.mjs` plus the non-shipping
  roots in the guard). CI-, test- and docs-only changes are `false`. If in
  doubt, run the guard: a wrong value fails it.
- `migrations`: every `supabase/migrations/**` path the merge changes, or `[]`.
- `release_receipt`: the operator's release receipt (READY deployment, alias,
  smoke), written at release time exactly as before. CI cannot check Vercel, so
  the guard only checks that this pointer has the conventional shape.
- `deploy_before_apply` and `deploy_before_apply_reason`: required when
  `migrations` is not empty, absent otherwise. `"safe"` means the application the
  merge deploys works before the migration is applied; `"requires_apply_first"`
  means it does not. The reason is one sentence. `records pre-flight`
  (`tests/ci/pr-release-receipt.test.ts`) refuses `"safe"` when a migration's
  leading comment block orders its apply before the application, even in a
  migration-only PR, and refuses `"requires_apply_first"` when no header says so.
  The canonical header is `-- ORDER: apply this BEFORE the application change ships`.
  Every new migration, and every migration above 0454 that a PR edits, must carry it or
  `-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)`;
  one with neither is refused. Any schema app code uses, now or later, is
  apply-first. Migrations already on main at or below 0454 are exempt when edited,
  even if not yet applied. A file for a version that `docs/production/migration-state.json`
  declares already applied (at or below `hosted_migration_max` at both the head and the
  merge base, not in any `unhosted_below`, not in `hosted_without_repo_file`) is exempt too:
  its bytes are frozen, so it cannot gain a header (operator-approved, 12 Dec 2026).
  A third value, `"deploy_first_compatible"`, goes with the header
  `-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)`
  on a NEW migration, and needs `deploy_first_compatible_proofs`:
  `{"old_app_new_schema": [...], "new_app_old_schema": [...], "partial_rollout": [...], "app_rollback_after_apply": [...], "consent": [...], "stop_suppression": [...]}`,
  each a list of test files a runner collects (`tests/**/*.test.ts` outside
  `tests/db/`, `tests/db/**/*.db.test.ts`, or `*.spec.ts` under `e2e/`,
  `e2e-mobile/`, `e2e-payment/` or `e2e-google/`) that exist at the PR head;
  each kind names a file whose content mentions the migration's version. The
  header must be that one line exactly. `consent` and
  `stop_suppression` are required whenever a migration in the PR touches SMS or
  consent objects. A migration version already on main may only tighten its
  ORDER class (to apply-first); it never loosens, and never becomes
  deploy-first-compatible.
  An apply-first PR then needs a signed `hone/production-apply` status on its head
  SHA before the `production apply evidence` check passes (see `CLAUDE.md` §2,
  *Deploy before apply*). Receipts merged before this field (2026-12-11) may
  lack it.

A merge that has **already landed** without a receipt is covered by a *late*
receipt, which must also name the exact merge commit in `merge` (40 characters).
`1048.json` is the first one: #1048 merged as `a1164b9b` before this mechanism
existed.

## What the guard confirms (and refuses)

A non-record merge after the recorded **Current Git branch HEAD** is covered
only when:

1. it is one of the two covered forms (see *Covered merge forms* below);
2. its receipt was added **by that merge** (the file is absent from the merge's
   first parent), or the receipt names the merge's exact SHA;
3. the receipt's `runtime` equals the recomputed decision for the merge's own
   first-parent diff;
4. its `migrations` equal the migration paths that diff changes.

### Covered merge forms

Two forms are covered, and the guard (`tests/docs/canonical-production-facts.test.ts`,
condition (a) of the pending-release rule and `receiptCoverage`) states them as
follows. The wording below is quoted from it, not paraphrased.

- **Two-parent merge.** "a two-parent merge whose subject is GitHub's
  "Merge pull request #N from ..."". The subject is matched by
  `/^Merge pull request #(\d+) from /`. A merge commit GitHub made under a custom
  title is covered too, when the title ends "(#N)" and is not a revert.
- **Receipt-backed squash** (covered since #1482). "a one-parent squash merge made by
  GitHub (committer `GitHub <noreply@github.com>`) whose subject ends "(#N)"
  and is not a revert (the receipt is then bound the same way, and runtime and
  migrations are recomputed against its parent)". The committer must be exactly
  `GitHub <noreply@github.com>`: "a web or API squash carries this committer,
  while a direct push carries its author's own address, so a local commit is
  refused". The subject is matched by `/^(?!Revert\b).*\(#(\d+)\)\s*$/`: it must
  end with `(#N)` and must not begin with `Revert`, because a revert's subject is
  `Revert "<title> (#N)"` and would otherwise name the reverted PR.

For a squash, "the receipt must be ADDED by the commit, name the same PR, and
match its diff against its parent for runtime and migrations": the squash commit
adds `docs/production/pending-releases/N.json`, the file's `pr` is N, and its
`runtime` and `migrations` equal what the commit's diff against its single
parent recomputes. Any other one-parent commit, a commit whose committer is not
GitHub's, or a subject that does not end `(#N)` is refused, never skipped.

A malformed receipt (unknown key, wrong type, wrong pointer) fails the guard
and is never skipped. A receipt is read from the tree it was merged in (or, for
a late receipt, from the checkout and production; the same receipt found in
both counts once, while two different receipts naming one merge fail).

**A3** additionally requires every runtime-bearing merge since the runtime pin
to be covered with `runtime: true` **and to lie after the recorded Current Git
branch HEAD**. A runtime-bearing merge at or before the recorded HEAD fails A3
whatever receipt it has: once a refresh records past a runtime merge, the pin
must have moved with it.

**A7** bounds the batch:

- **8 covered merges** after the recorded HEAD is the hard limit; a ninth fails.
- The oldest covered merge may trail the production tip by at most **72 hours,
  measured in git committer time against the production tip's own committer
  time**, not against the wall clock. The rule is reproducible for any
  checkout, but it does not age on a branch that receives no further merges.
  The merge count is the bound that always holds.

## The batched record refresh

When the batch is due (or A7 says so), one record PR updates the narrative, the
**Current Git branch HEAD** and, if runtime shipped, the runtime-bearing pin in
`current-state.md`, and deletes the receipts it absorbs.

**If the batch contains any runtime-bearing merge, the refresh MUST move the
runtime-bearing pin to the newest of them.** Deleting a receipt does not
uncover its merge (in-PR receipts are read from the merge's own tree), so it is
not the deletion that keeps the record honest. It is A3: after the refresh,
every runtime-bearing merge at or before the new recorded HEAD must be at or
before the pin, or A3 fails. A5 and A7 then count only merges after the new
recorded HEAD.

## Automated refresh

`.github/workflows/production-record-refresh.yml` writes this refresh so that
nobody has to watch A7. It is due at **6** receipt-covered merges after the
recorded HEAD, or once the oldest has waited **48h** of wall-clock time, so the
PR is open well before A7's hard bound of 8 merges or 72h. Record-only merges,
the refresh's own included, are never counted.

- `scripts/production-record/refresh.mjs` reads the batch from git alone and
  writes the refresh in this file's conventions: the reconciliation row, the
  Current Git branch HEAD, the runtime-bearing pin and its `At` bullet (only if
  runtime shipped), the evidence row from GitHub's Vercel commit status, one
  changelog row per new PR, and the deletion of the batch's receipts. A receipt
  for a merge outside the batch is kept. It claims nothing about migration apply
  state, which stays in the migration ledger.
- Nothing is published unless the canonical guard and the receipt guard pass,
  in enforce mode, on the exact tree the PR will carry.
- There is only ever one refresh PR, from `automation/production-record-refresh`.
  An open one is left alone while it is still valid; it is regenerated only if it
  no longer merges cleanly, or if main would still be due after it merged, and
  closed if a refresh merged without it. Pushes are leased, so a concurrent writer
  makes the run fail rather than be overwritten, and the next run redoes it.
- It never merges. The PR goes through review, required checks and branch
  protection like any record PR, and it adds no review requirement: it has the
  hand-made refresh title (`docs(production): batched record refresh #A through
  #B`), touches only `docs/production/`, and merges under the routine policy once
  the required checks are green and a Codex review of its exact head is clean.
  Codex reviews it when it opens; a regeneration moves the head, so whoever
  merges comments `@codex review` for the new head, as for a hand-made refresh.
  The PR's author is the App, not a person.
- It stops and fails visibly, for a person to refresh by hand, when the batch
  holds a two-parent merge, a merge without a receipt, a commit GitHub did not
  merge, or a pin bullet in a shape it does not rewrite.
- Before it absorbs a receipt it checks it against its merge, as A5 does: the
  `runtime` flag against the merge's own diff (using the guard's deployed
  decision in `scripts/production-record/deployed.mjs`, the one map both read),
  the declared migrations against the files the merge adds, the PR number, and
  any `merge` SHA. A mismatch blocks the refresh. This matters because once the
  record moves past a merge, the guard's A5 range no longer reaches it, so a
  wrong `runtime: true` would otherwise pin a test-only commit and delete the
  receipt that showed the error.

Until the GitHub App is configured (repository variable `RECORD_REFRESH_APP_ID`,
secret `RECORD_REFRESH_APP_KEY`), the workflow plans, renders and verifies, and
publishes nothing. A hand-made refresh still works exactly as above; the
workflow then closes or rebuilds its own PR on the next run.
