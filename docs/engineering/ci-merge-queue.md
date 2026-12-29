# Verify a queued merge

The workflow listens for `merge_group.checks_requested`. GitHub must also
require the queue on `main` for this to protect merges. The workflow alone
cannot prevent a direct merge.

## Activation

Keep activation blocked until the full matrix runs every tracked test file
with zero skips. The [#2700 candidate](https://github.com/SaiSamyukthVemuri/Hone/pull/2700)
reported all 3,055 files, but 19 ran no cases and 14 skipped some cases.
Resolve those 239 skips before requiring the queue.

1. Confirm [GitHub merge queue eligibility](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue).
   The public repository must belong to an organization. Review owner-bound
   workflows and integrations before any transfer.
2. Keep the existing required contexts. Require the merge queue and the
   GitHub Actions context `merge queue full suite` together. Update
   `.github/required-checks.json` with the live rules in the same rollout.
3. Queue a candidate and inspect the run on the merge group SHA. Verify
   the complete matrix, including storage and WebKit. Confirm that a failed
   check prevents the candidate from merging before narrowing PR coverage.

## What runs

A queue candidate bypasses diff selection. Both selectors receive an empty
file list, which requests the full matrix and all extended browser shards.
The queue gate checks the plan and every required job result. It then
compares the candidate Git tree with this run's JUnit reports, including
the exclusive pass, native 3G, storage and both WebKit runs. Missing or
invalid reports, failed cases, skipped cases and files without a passing
case block the merge. The reports cannot prove that a case filtered out
before discovery ran.

Record checks run with freshness enforced. The docs-only record job
duplicates checks in the full run. The post-merge proof runs only on production pushes.

On PRs, an empty diff, a workflow or selector change, and an unresolved
database helper dependency request the full matrix. So do the package
manifest and lock, Next.js, TypeScript, Playwright and Vitest configs,
middleware, and files under `lib/supabase/`, `lib/env/` or `e2e/helpers/`.
See `FULL_MATRIX` and `RULES` in `scripts/classify-changes.mjs` for the
exact paths. Unmapped application files also expand browser coverage.
Use `npm run ci:plan -- --json` to see the lanes for a specific change.

Run `npx vitest run tests/ci/push-changed-files.test.ts` to exercise a
temporary merge that touches an application route and a document. The
negative control hides the route from the classifier and requires the
actual queue gate to fail even when all job results say success.
