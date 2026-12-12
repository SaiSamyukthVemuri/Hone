# Proposal: rulesets for the production-apply evidence check

Status: PROPOSAL for Sam. Nothing here is applied. Changing a ruleset or branch
protection is Sam's decision (`CLAUDE.md` §4).

The `production apply evidence` check (#2215) runs from the PR's base branch on
`pull_request_target` and accepts only a status signed by the key on Sam's Mac.
Running from the base stops a PR's own diff from changing the gate. It does not
stop someone acting with Sam's GitHub identity from replacing the gate's result:
retarget the PR to a branch carrying a weaker copy, let it pass, retarget back,
and re-run the passing run (a re-run keeps its original base). The same workflow
therefore also runs on every push to `main` and fails loudly when a merged PR's
head lacks a valid signed status. That detects the bypass after the merge; it
does not prevent it. A push run uses the merged commit's copy of the workflow,
so a PR that edits the workflow is checked by its own copy; Sam's sign-off is the
only guard there.

**The real boundary.** Every agent uses Sam's GitHub identity, and that identity
can edit rulesets, so no setting below is a hard wall against it. The boundary is
Sam's exact-head sign-off on any change to workflows, rulesets or this gate, plus
the detectors: the push-to-main re-verification and the ruleset change history.
The settings below raise the cost of a bypass and make it visible.

## 1. Require the workflow from `main`, not a check by name

A required status check is matched by name (and the GitHub Actions app), so any
job in any workflow called `production apply evidence` would satisfy it, and a
retargeted run of a weaker copy would too. Instead:

- In the `main` ruleset, add a **"Require workflows to pass before merging"**
  rule for `.github/workflows/production-apply-evidence.yml`, pinned to the
  `main` branch (or a reviewed commit of it) in this repository. GitHub then runs
  that file as pinned, whatever the PR's base copy says. Do this after #2215 has
  merged and the workflow has reported on at least one PR.
- Do not also list `production apply evidence` as a required status check by
  name; the workflow rule replaces it.
- `tests/ci/production-apply-evidence.test.ts` refuses any other workflow with a
  job named or keyed like `production apply evidence`, as a second line against a
  same-named check. That test runs in CI the PR controls, so it is a tripwire,
  not a control.
- The workflow reports on every PR (no path filter), so it blocks nothing that
  has no migration: those PRs pass in seconds. PRs opened before the merge have
  no run; a push or an edit of the PR description starts one.
- Check first that the "require workflows" rule is available for this
  repository's plan and visibility. If it is not, fall back to a required check
  by name and record that the name gap stays open.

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
