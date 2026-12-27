# Monthly appointment benchmarks

Draft for OPS review. The application flag and the database switch both default to off. The migration must be applied before shipping the application. This change grants no deployment or production authority.

## What owners see

Analytics → Benchmarks shows the last full local month. One authenticated query checks active ownership, reads the latest participation decision and counts that studio’s completed appointments, cancellations and no-shows. Scheduled start determines the month. The denominator excludes unfinished appointments. Each studio weights equally in the network median. These are scheduling outcomes, never treatment quality measures.

Owners must check the authorization box and submit a decision. Hone records studio, deciding user, timestamp, decision, notice version and revision. A stale page cannot overwrite a newer decision. Joining or rejoining starts eligibility with the next full local month. Owners may see a comparison after that month even if their own studio is too small to contribute.

The proposed publication minimums are 20 studios, 50 eligible appointments per contributing studio and 20 distinct clients per contributing studio. Each median rounds to the nearest five percentage points. Privacy review must assess these thresholds and the participation notice before enabling the feature. Do not assume rounding alone guarantees anonymity.

## Review before enabling

- Coordinate migration 0673 against the current allocation ledger. Empty markers below it cover earlier work outside this branch. Reconcile them with landed migrations and regenerate the schema snapshot on rebase. Keep the Stripe queue ahead of this change.
- Run the migration chain against a disposable local Supabase stack. Check function grants, database roles, the owner controls and the scheduled route. Run the following from the repository root after the local stack and mail service are ready.

```sh
npm run test:db -- tests/db/monthly-benchmarks.db.test.ts tests/db/permission-rpc-privileges.db.test.ts
npx playwright test -c playwright.benchmarks.config.ts
npx vitest run tests/monthly-benchmarks.test.ts
```

- Verify non-owner refusal, an inactive membership, a changed studio, two competing owner sessions and the audit trail. Check representative studio sizes with the studio/start index. Inspect publication time and query plans on synthetic volume before rollout. The scheduled job holds the benchmark switch row while publishing. Owner changes serialize on this row. It does not lock appointment writers.
- Obtain approval for eligible participants, readiness of the active studio population, notice wording, jurisdiction, decision retention and withdrawal. The rollout switch is global. All active owners can enroll when enabled. Do not enable on a mixed test and live population.
- After separate migration and release approval, set the server-only HONE_BENCHMARKS_ENABLED flag to true. Verify the paused state before enabling the single row in hone_benchmarks.rollout through an authorized database change. Use the existing server-only cron secret. No new external account, manual roster or snapshot environment variable is required.

## Publication and recovery

Vercel calls /api/cron/monthly-benchmarks at 07:17 UTC on days 3 through 7. The database chooses the previous month after 48 hours of grace. A successful run seals either a published or suppressed result. Later calls return sealed. A failed transaction rolls back, allowing the next attempt. A 503 or a missing monthly row by day 7 requires investigation. For a missed run, use the same authenticated job within the same UTC month after resolving the failure. There is no historical backfill or caller-controlled date.

Only the service role may execute the publishing function. The application never receives the contributor list. Withdrawing clears the network result for everyone if the studio contributed. A sealed row prevents a second release of the same month. A later month’s run clears older snapshot values and contributor lists. Decisions persist until studio deletion. Previously viewed data cannot be recalled.

## Pause and rollback

Disable the database switch first. This pauses joins, comparisons and publication while still permitting owners to withdraw through the enabled page. A pause preserves decisions and any sealed result. Review those before reactivation. For an application rollback, unset the server flag after arranging an alternative withdrawal channel. Retain the private records and resolve any incident through a reviewed forward migration. Do not delete a release row to recalculate a month.
