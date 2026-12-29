# Check studio read plans

Run the offline checker with `npm test -- tests/eng/ops-query-plan.test.ts`. These tests supply synthetic plan trees. They do not connect to PostgreSQL.

From a migrated local Supabase stack, run either command.

```sh
npm run test:db -- tests/db/ops-query-plans.db.test.ts
HONE_OPS_PLAN_SCALE=large npm run test:db -- tests/db/ops-query-plans.db.test.ts
```

The default covers 100 synthetic studios. The large run covers 1,000. Both use the local-only DB harness, one temporary table per transaction and the indexes from the local migrated schema. No public table receives rows. Synthetic studios share dates and lookup keys by design. Each read must return only the selected studio.

| Read | Source | Default rows | Large rows | Max rows examined |
|---|---|---:|---:|---:|
| Active clients, first page | `lib/clients/directory-read.ts` | 4,000 | 10,000 | 64 |
| Calendar week | `lib/calendar/change-probe-read.ts` | 10,000 | 100,000 | 32 |
| Last 25 sessions | `lib/sessions/last-treatment-loader.ts` | 10,000 | 500,000 | 64 |
| External payments for one visit | `lib/billing/visit-payments.ts` | 10,000 | 100,000 | 16 |

The suite runs `EXPLAIN ANALYZE` with JSON output after collecting statistics. Each budget covers scan output, filtered rows and failed index rechecks, multiplied by loops. It allows index, index-only and bitmap heap scans. The negative control disables index paths inside that transaction and checks that the same read now fails the plan check.

For failures, inspect the migrated indexes, query shape, fixture distribution and PostgreSQL version before revising any budget. The large run prints execution time and local buffer counts for diagnosis. One warmed read cannot establish a latency target.

The fixtures mirror read predicates, ordering and limits with reduced projections. Keep them aligned when the source queries change. Sparse clones omit default values, relax unrelated required fields and exclude RLS, triggers, foreign keys and network costs. These checks measure server work for a fixed distribution. Continue running the authenticated and end-to-end suites separately.
