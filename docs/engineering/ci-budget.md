# Measure time to a CI result

Run this command from a trusted checkout. It reads completed `ci.yml` runs and
their job metadata through the signed-in GitHub CLI. It needs Actions read
access and makes one request per attempt plus one per page of runs. Keep
credentials on the operator machine. The command never reads logs, writes to
GitHub or changes a required check.

```bash
node scripts/eng/ci-budget.mjs --github 150
```

For a repeatable comparison, keep snapshots outside the checkout. Use the
same mix of changes, runner sizes and concurrent workloads before and after.
Record the revisions and test counts alongside the two reports.

```bash
node scripts/eng/ci-budget.mjs < before-runs.json > before-report.json
node scripts/eng/ci-budget.mjs --baseline before-report.json < after-runs.json
```

Offline input is a JSON object with a `runs` array. Each entry is a GitHub
workflow run with a `jobs` array containing the jobs from every attempt.
The compact audit format also works. Map job `created_at`, `started_at`,
`completed_at` and `conclusion` to `at`, `start`, `end` and `result`, and
represent steps as `[name, started_at, completed_at, conclusion]`.

## Read the report

- All times are seconds. The median and p95 use nearest ranks. A positive
  `p95Delta` means the tail grew. Check sample counts before calling a
  difference a regression. The tool cannot detect a change in workload mix.
- `requiredPR` measures workflow creation to the last required success on
  first-attempt application PR passes. Git push transit, optional checks,
  deployment and reviews are outside this measure. The reference is the
  checkout's `.github/required-checks.json`. Every required name must appear
  exactly once. Only conditional checks may skip. Check the exclusions for
  deferred drafts, retries, missing evidence and unsuccessful runs.
- `fullMatrixPR` counts the subset with all required checks executed,
  extended browser coverage, storage and WebKit. It ends at the last job
  success, including optional jobs. The browser aggregator verifies shards.
- `jobQueue` covers all executed jobs, including jobs that started before
  cancellation. It excludes skipped jobs, jobs without steps and successes
  copied from an earlier attempt whose start predates the retry job record.
  Queue starts when GitHub creates the job. It excludes upstream waits.
- `byJob` uses successful jobs across all outcomes. Setup ends when the first
  recognized workload step starts. Work includes finalization. If no such
  step is recorded, the job counts only toward total duration.
- `warnings` lists budgets where p95 reached the limit or no sample was
  available. `misses` counts individual observations at or above the limit.
  These warnings never decide merge readiness. The unit budget applies per
  unit step, so a whole-suite job and a shard have different workloads.
