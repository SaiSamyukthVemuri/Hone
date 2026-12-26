# Unit test review, 26 December 2026

The review removed 43 cases and trimmed 17. All 2,239 unit test files remain. The largest time cost in CI was browser execution.

## Local measurements

The baseline was `fdeab5ae99263dbce86306ab1ed06bf57c137180`. Both versions used the same checkout, lockfile, Node 24.22.1, and eight Vitest workers on a shared 16-core host. The runs were sequential. Each invoked `CI=true npm test -- --maxWorkers=8` with the validation job's dummy environment. Time includes npm startup and JUnit output. CPU seconds sum user and system time.

| Unit suite | Before | After |
| --- | ---: | ---: |
| Cases collected | 36,531 | 36,488 |
| Runs | 10 | 5 |
| Total wall seconds | 6,027.85 | 1,849.88 |
| Median wall seconds | 439.84 | 344.79 |
| Range in seconds | 349.83 to 1,260.11 | 341.75 to 457.53 |
| Median seconds for passing runs | 385.21 | 344.52 |
| Median CPU seconds | 3,040.19 | 2,908.24 |
| Runs with failures | 5 | 1 |
| Failed case observations | 124 | 2 |
| Median seconds in `verify-changed-payment.test.ts` | 25.86 | 1.92 |
| Median seconds in `browser-shard-coverage.test.ts` | 80.54 | 62.39 |

These are wall seconds in run order. An asterisk marks a failed run.

- Before `1260.11*, 1156.43*, 721.08*, 413.36*, 418.25*, 461.43, 385.21, 349.83, 351.47, 510.68`
- After `457.53*, 361.56, 344.25, 341.75, 344.79`

Load varied. The first three baseline runs started with one-minute load averages above 34. Compare passing runs and CPU time before attributing a change to the patch. The runs include all tests selected by the unit configuration. Database and browser execution require separate CI jobs.

Baseline failures affected 95 distinct case names in 39 files. Vitest or a subprocess reported a timeout in 118 of 124 failures. The other six failures did not repeat consistently on the same code. A passing repeat alone cannot establish the cause. The last five baseline runs passed.

Two cases timed out in the first candidate run. Both also timed out in the baseline. The next four runs passed without edits.

| Candidate file | Failures across runs |
| --- | ---: |
| `tests/scripts/production-record-refresh.test.ts` | 2 |

## Hosted CI

The search covered 26 November 2026 at 03:15 UTC through 26 December at 03:15 UTC. GitHub returned PR workflow runs starting on 19 December at 03:31 UTC. Earlier PR descriptions and local logs provide examples only. They cannot supply the missing run history. The rates below apply to the retained window. An API rate limit interrupted the search of older PR discussions after 117 reads. None of those reads returned check details.

The `ci` workflow had 617 PR runs. Of those, 220 passed, 183 failed, 213 were cancelled, and one was in progress. Of the 183 failures, 72 had only the draft deferral. Another 21 had a deferral and a separate failure. The separate production evidence workflow runs no unit tests.

Nine of the 331 completed runs with a substantive result failed first and passed on retry with the same tested merge tree. This gives a **2.7% observed retry recovery rate**. It misses failures that nobody retried and includes infrastructure failures. Four involved validation or record checks, two were stack port conflicts, and three were browser failures. One payment job log was unavailable.

For each successful first attempt, subtract the workflow creation time from its update time. The median for all 206 runs was 37 minutes 12 seconds. For a like-for-like comparison, select the 81 runs that passed all three browser shards and all six other heavy jobs.

| Full matrix on three shards | Median seconds |
| --- | ---: |
| Workflow including queue time | 2,228 |
| Validation | 590 |
| Unit step in validation | 306 |
| Last heavy job | 1,321 |
| Browser step when a browser shard finished last | 1,002 |

A browser shard finished last in 77 of 81 runs. The fourth shard adds a runner setup on extended runs and targeted selections above 150 specs. Two workers still share each browser runner. The same 24 native cases now split six per shard. Nightly runs use the same four core shards. The exclusive pass runs once. Compare the hosted run linked in the PR with this full-matrix baseline.

### Check the split

Playwright listed the same 1,292 Chromium cases with both shard counts. The new parallel passes listed 323, 321, 324, and 319 cases. The exclusive pass listed five. The sorted identities match the unsharded list, without duplicates.

For a timing estimate, use the eight most recent successful first-attempt full runs in the sample. Their JUnit artifacts cover 207 to 213 of the 213 current spec files. Assign each file's duration to its current Playwright shard. Divide parallel work by two and charge the full duration of files with exclusive cases to shard 1. The median of the largest shard estimates fell from 829.55 to 612.40 seconds. This model excludes queues, setup, the native pass, and time lost to worker imbalance. Only the PR run measures the new hosted wall time.

## Keep, trim, or delete

Three small agents split the file inventory into application, library, and other tests. The inventory combined JUnit names, source checks, and failure evidence. The agents made file-level recommendations. Case-level decisions account for individual cuts and replacements. Uncertain cases defaulted to keep. Each deletion received a separate source review. No quota applied.

- Keep 36,471 cases. This includes the good tests below and cases without enough evidence for removal.
- Trim 17 cases. For example, the sync worker test now checks the expected outcome for each code. The weekly hours test still checks the fields shared with special hours.
- Delete 43 cases. These included an empty payment test, TypeScript declarations, a private CSS compiler exercise, exact duplicate assertions, and names of deleted forms and files. The build still compiles the stylesheet. The mounted editor tests exercise the save controls.

The payment verification test now runs the same CLI against a small refund fixture. All seven exit and command checks remain. Two page tests load the modules before the timed interaction. No timeout or retry limit changed.

## Good tests

Each linked suite contains a confirmed catch or a recorded reproduction. The evidence column gives the failing test commit or workflow run, followed by the fix when available. The list identifies suites to protect. It does not imply that every assertion in a suite caught the same bug.

The local search covered test output from Hone agent sessions and saved test logs during the 30 days. It included 1,261 Claude files, 29 Codex files, 5,510 T3 command records, and 26,938 candidate logs. One log could not be read. These sources overlap. The review excluded expected failures from deliberate mutations, stale text matches, and timeouts as evidence of a product defect.

| Suite under `tests/` | What it caught | Evidence |
| --- | --- | --- |
| [`app/book/client-device-in-another-zone`](../../tests/app/book/client-device-in-another-zone.test.ts) | Clients with outdated clock rules could see the wrong appointment hour. | `27397b9c29`, `3df15f2c37` |
| [`app/calendar/quick-book-focus`](../../tests/app/calendar/quick-book-focus.test.ts) | Quick Book failed to restore keyboard focus. | `f6274ee714`, `f00d49610f` |
| [`app/calendar/same-hour-on-server-and-browser`](../../tests/app/calendar/same-hour-on-server-and-browser.test.ts) | An outdated browser and the server could disagree on a visit's hour. | `27397b9c29`, `3df15f2c37` |
| [`app/calendar/saved-times-from-old-browser`](../../tests/app/calendar/saved-times-from-old-browser.test.ts) | Old browser time zone data could shift a saved time. | `27397b9c29`, `6a1bc06a6a` |
| [`app/calendar/visit-time-from-old-browser`](../../tests/app/calendar/visit-time-from-old-browser.test.ts) | Booking or moving a visit could store a different hour than the one chosen. | `27397b9c29`, `9db939fa22` |
| [`app/machines/start-machine-by-studio`](../../tests/app/machines/start-machine-by-studio.test.ts) | A studio default displaced the machine already chosen during the visit. | `b97b299e32`, `f2b9f34d49` |
| [`app/sessions/charting-view-page-wiring`](../../tests/app/sessions/charting-view-page-wiring.test.ts) | The machine rollout hid the chart view switch. | `c6f20c63e9`, `a462b8c69c` |
| [`ci/pr-release-receipt`](../../tests/ci/pr-release-receipt.test.ts) | PR 2476 failed the live release receipt contract. | [run 51689678938](https://github.com/SaiSamyukthVemuri/Hone/actions/runs/51689678938) |
| [`components/block-save-open-readings-mounted`](../../tests/components/block-save-open-readings-mounted.test.ts) | Save block discarded typed machine readings. | `7dc766b068`, `4c5492360e` |
| [`components/chart-round2-visit-states`](../../tests/components/chart-round2-visit-states.test.ts) | The chart used appointment status for completion and showed an amount due without tax. | `13e8264efc`, `051bba1d3f` |
| [`components/charting-focus-layout`](../../tests/components/charting-focus-layout.test.ts) | Chart settings hid prior treatment cautions. | `59471d636a`, `ee0d3ae0dd` |
| [`components/charting-v11-batch-a`](../../tests/components/charting-v11-batch-a.test.ts) | Refunds needing review appeared as pending. | `3a5f78794c`, `37ea36f8bb` |
| [`components/checkout-press-guard`](../../tests/components/checkout-press-guard.test.ts) | A late response let a press on Complete appointment record a payment. | `3f6f702f17`, `3b8c27dee5` |
| [`components/intake-choice-reveal`](../../tests/components/intake-choice-reveal.test.ts) | Validation could leave an unanswered choice out of view. | `36dcdc9ee4`, `89ecd3c59d` |
| [`components/invite-form-truthful-copy`](../../tests/components/invite-form-truthful-copy.test.ts) | An invitation claimed delivery and hard-coded the sign-in host. | `516263af84`, `438dc711bc` |
| [`components/p0-touch-floor-and-focus`](../../tests/components/p0-touch-floor-and-focus.test.ts) | Calendar controls fell below the touch target size. | `f6274ee714`, `f00d49610f` |
| [`components/portal-consent-sign-pending`](../../tests/components/portal-consent-sign-pending.test.ts) | The signing action waited for a page refresh. | `e9b75882d3`, `5a3801faf1` |
| [`components/primary-nav-touch-floor`](../../tests/components/primary-nav-touch-floor.test.ts) | The Business menu button was too small for touch input. | `92b6a88ec2`, `bbef49bd51` |
| [`lib/billing/hon255-appointment-card-guard`](../../tests/lib/billing/hon255-appointment-card-guard.test.ts) | An expired payment preparation blocked chart deletion. | `c2910b0d5d`, `ab55351896` |
| [`lib/clients/directory-next-keyset`](../../tests/lib/clients/directory-next-keyset.test.ts) | Cancelling a booking between offset pages could hide the next appointment. | `76d0812c54`, `debceb1631` |
| [`lib/conversion/dispatch`](../../tests/lib/conversion/dispatch.test.ts) | The conversion path accepted client phone data. | `b3a8831ebe`, `451c9ac9b6` |
| [`lib/conversion/meta-adapter`](../../tests/lib/conversion/meta-adapter.test.ts) | The ad adapter sent a hash of the client phone. | `b3a8831ebe`, `451c9ac9b6` |
| [`lib/email/admin-welcome-owe-failure`](../../tests/lib/email/admin-welcome-owe-failure.test.ts) | An unconfirmed welcome email could go out without an idempotency key. | `25a97369b7`, `92be8974ca` |
| [`lib/email/sign-in-link-origin`](../../tests/lib/email/sign-in-link-origin.test.ts) | Team emails could link to the wrong sign-in host. | `46c74b7603`, `23c94f86d9` |
| [`lib/observability/sentry-pii-categories`](../../tests/lib/observability/sentry-pii-categories.test.ts) | Database key details and query strings survived error scrubbing. | `35f3022d90`, `74b8a675d6` |
| [`lib/security/posthog-browser-storage`](../../tests/lib/security/posthog-browser-storage.test.ts) | Browser storage left by an earlier release survived initialization. | `85315a38e9`, `0c2bbd4e5f` |
| [`lib/sessions/client-last-machine-read`](../../tests/lib/sessions/client-last-machine-read.test.ts) | The previous area's machine did not carry to the next area of the same visit. | `b97b299e32`, `f2b9f34d49` |
| [`lib/subscriptions/accept-billing-invoice`](../../tests/lib/subscriptions/accept-billing-invoice.test.ts) | A cancellation scheduled before provisioning was lost. | `d6e32ae8b6`, `44f27774e6` |
| [`qa/reuse-machine-identity`](../../tests/qa/reuse-machine-identity.test.ts) | Reusing a treatment area dropped its machine. | `6efbfb4986`, `c6716d27dc` |
| [`security/split-payments-free-text-stays-private`](../../tests/security/split-payments-free-text-stays-private.test.ts) | PR 2425 added an unreviewed payment ledger reader. Review confirmed the count used only identifiers. | [run 51059340378](https://github.com/SaiSamyukthVemuri/Hone/actions/runs/51059340378), `f4ba00bf7f` |
| [`source-guards/tmp-dir-cleanup`](../../tests/source-guards/tmp-dir-cleanup.test.ts) | PR 2464 created temporary directories outside the cleanup helper. | [run 51483543988](https://github.com/SaiSamyukthVemuri/Hone/actions/runs/51483543988), `abf818d73c` |
