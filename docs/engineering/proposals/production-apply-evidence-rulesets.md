# Proposal: rulesets for the production-apply evidence check

Status: PROPOSAL for Sam. Nothing here is applied. Changing a ruleset or branch
protection is Sam's decision (`CLAUDE.md` §4).

The `production apply evidence` check (#2215) runs from the base branch on
`pull_request_target`, so a PR cannot edit the gate that judges it, and it
accepts only a status signed by the key on Sam's Mac. Three gaps remain that
only repository settings can close.

## 1. Make `production apply evidence` a required check

Until it is required, a red result does not block a merge.

- Add the status check `production apply evidence` (source: GitHub Actions) to
  the `main` ruleset's required checks, after #2215 has merged and after the
  check has reported on at least one PR. It does not run on #2215 itself,
  because the workflow is not yet on the base branch.
- The check reports on every PR (no path filter), so requiring it blocks
  nothing that has no migration: those PRs pass in seconds.
- PRs opened before the merge have no run; a push or an edit of the PR
  description starts one.

## 2. Code-owner review for the gate, once a second identity exists

Today every merge is made with Sam's identity, which agents also use, so a PR
that changes the gate or its pinned key could be approved and merged by an
agent. Once a second GitHub identity exists that agents never hold:

- add a `CODEOWNERS` entry naming Sam's own identity for `.github/`,
  `scripts/ops/post-production-apply-status.mjs`,
  `docs/engineering/production-apply-signing.md` and
  `docs/production/pending-releases/README.md`;
- turn on "Require review from Code Owners" in the `main` ruleset, with the
  agent identity unable to bypass it.

Until then, the guard is review discipline: any PR that touches
`.github/workflows/production-apply-evidence.yml` changes a CI workflow and is
excluded from the standing routine-merge authorization (`CLAUDE.md` §4).

## 3. Merge queue

`pull_request_target` does not fire for `merge_group`. If a merge queue is turned
on, a required `production apply evidence` check would never report in the
queue and every PR would wait. Before enabling a queue, add a `merge_group`
trigger whose job reports the check as passed for the queue entry. That is sound
only because a PR must already pass the check to enter the queue; confirm that
on a test PR before relying on it.

No merge queue is enabled today, so nothing is needed now.
