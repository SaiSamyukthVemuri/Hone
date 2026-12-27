# Monthly appointment benchmarks

Draft only. Leave HONE_BENCHMARKS_ENABLED unset. Review participation terms, the eligible population, privacy risks and the proposed thresholds before a pilot. No scheduled job, consent store or production permissions are introduced.

## Source and publication

1. Use an independently approved participation register for a single fixed network. Exclude test studios, duplicates and withdrawn participants. Verify authority to share the aggregate with all enabled owners, including owners outside the contributing group. Do not infer consent from app use. The query trusts the supplied register. Never accept it from a web request.
2. After the first 48 hours of a UTC month, run scripts/analytics/monthly-benchmarks.sql once with a restricted read-only analytics connection in an approved environment. Bind the JSON register as parameter $1 using a parameterized query. Do not log the register. Each row requires studio_id (UUID), opted_in (boolean), authorized_from and authorized_until (ISO dates, exclusive end). Authorization must cover the measured month and publication month. An omitted studio, a duplicate or an incomplete entry cannot qualify. A query failure blocks publication.
3. Check one monthly snapshot for the whole network. Zero rows means suppress the comparison. Require at least 20 distinct approved studios with 50 final outcomes and 20 distinct clients each. The SQL counts completed, cancelled and no_show appointments by local scheduled start. It computes the median of individual studio rates independently, then rounds to five percentage points. A contributing studio may be included in its own comparison. These limits reduce disclosure risk but cannot certify anonymity.
4. Publish only the reviewed five-field JSON object as server-only HONE_BENCHMARKS_SNAPSHOT via the normal release process. Keep an access-controlled release record. Never publish the roster, alternate slices or revised versions of the same month. For a withdrawal or data error, remove the snapshot and redeploy instead of publishing a second comparison. Repeat privacy review before expanding metrics.
5. With separate approval, set HONE_BENCHMARKS_ENABLED to true and verify /financials/analytics/benchmarks as an owner. Check denial for non-owners. Missing or outdated network data must leave only the local results. The owner reads use three independent exact counts under the current user’s permissions. Corrections during these reads may require a refresh. The monthly network snapshot stays fixed.

## Synthetic example

```json
{"version":1,"month":"2026-03","completed":80,"cancelled":15,"no_show":5}
```

## Rollback

Unset both variables and redeploy. Confirm the tab disappears and direct access returns 404. No migration, background worker or database rollback is required.
