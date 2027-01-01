# Historical parent replay

This experiment tests whether assertions distinguish a fix from its actual first parent. Keep it outside routine PR verification. The [94 reversals](regression-guardrails.md) answer a different question and have no commits in common with these 60.

| Cohort | Green control and red assertion | Paired assertion even if other tests fail |
| --- | ---: | ---: |
| Exploratory | 19/20 (95%) | 20/20 |
| Reserved | 36/40 (90%) | 37/40 |
| Same reserved commits, using test files from `33b08e4cb9` | 6/40 (15%) | 28/40 (70%) |

The 90% result describes tests shipped with historical fixes. It does not estimate prevention by new checks. Applying today's tests to both historical trees left 32/40 fixed controls without a clean run. Later tests can require APIs and fixtures neither version had. The last column isolates matching assertions but cannot rule out unrelated failures. No failed control was replaced or dropped.

### Controls and false positives

- On both sides of `2dd324e54b` and `f67dc4fe7e`, the invitation suite expected slots on 7 October 2026. Both fixed controls failed on the December host. The unmodified suites therefore had 2/60 red controls. The other three strict misses were a missing intake component (`5f92ad98a9`), a missing date predicate (`82339bb427`) and a portal refresh change whose six tests passed on both versions (`2f2983741d`).
- Compare ESLint before and after the branch on historical changed files in `app`, `components` and `lib`. Across 398 distinct path and source pairs the changed read, syntax, property and import rules added zero errors on the 60 fixes and zero on their parents. This gives no observed new lint false positives in the sample and no incremental detections there. It cannot establish a zero population error rate.
- The holdout was reserved by commit before tuning the second pass. Its file paths had been included in the original routing census. Restricting the pool to TypeScript changes with co-edited tests favors tested fixes. A commit can also be related to another through the same feature or incident.

### Reproduction

1. Start with the pinned 1,691 candidates in the original report. Exclude its 94 reversals and the other examples used in development (`0398df2168`, `683b4247a5`, `01646fa5bb`, `d93c98144c`, `6a1bc06a6a`, `1e29dfc9f5`, `bbee64ffb1`, `3df15f2c37`, `a817ec830a`, `df248c09e2`, `f325d28efa`, `9c25e0fb3e`, `07f12ad12f`). Require all production paths to end in `.ts` or `.tsx` and a co-edited unit test outside `tests/db`, `tests/ci` and `tests/scripts`.
2. Sort the 1,143 candidates by ascending SHA-256 of `Hone-PR2727-parent-v1/` followed by the full lowercase commit ID. Reserve the first 40. Their newline-joined full IDs without a trailing newline hash to `13a1ff95ccb07c9a569f57e389d2af97564e8459f7f638a346aee5315c1127ad`. Use the next 20 for exploration.
3. In a disposable detached worktree check out each fix. Run its changed, present `tests/**/*.test.ts` files with the exclusions above. Use Node 24.22.1, the branch dependencies, `CANONICAL_FRESHNESS=measure` and `vitest run --maxWorkers=1 --reporter=json`. Check out its first parent and copy only those tests from the fix. Keep the historical application, helpers and configuration. Repeat on the same reserved pairs using the surviving test paths from `33b08e4cb9` for both sides. Use a clean test tree between cases.
4. Match the relative file and full test name. Require a pass at the fix and an `AssertionError` on the parent. Never credit missing imports, a timeout or a crash. The strict metric also requires the whole selected suite to pass at the fix.

### Paired assertion counts

Each cell gives the fixed control status and count of qualifying assertions. A failed control earns no strict credit. The witness is one fix-era test path relative to `tests/`.

| Reserved fix | Fix-era control / count | Current control / count | Witness |
| --- | --- | --- | --- |
| `6b72fa22ae` | passed / 5 | failed / 5 | `app/sessions/probe-lot-selector.test.ts` |
| `aa4f19b16c` | passed / 4 | failed / 3 | `components/settings-shell-helpers.test.ts` |
| `5f92ad98a9` | passed / 0 | passed / 0 | — |
| `82339bb427` | passed / 0 | failed / 0 | — |
| `78aef0b568` | passed / 2 | failed / 0 | `components/settings-shell-helpers.test.ts` |
| `358ef51006` | passed / 57 | failed / 60 | `lib/machines/client-last-machine.test.ts` |
| `85b5cd1496` | passed / 11 | passed / 11 | `lib/google-calendar/sync/handler.test.ts` |
| `866a4188df` | passed / 1 | passed / 1 | `components/session-start-01-modality-ack.test.ts` |
| `7807abe1f6` | passed / 2 | failed / 2 | `app/onboarding/getting-started-owner-gate.test.ts` |
| `594f1a2580` | passed / 4 | failed / 4 | `components/settings-shell-helpers.test.ts` |
| `13f646c489` | passed / 1 | failed / 0 | `app/calendar/week-starts-sunday.test.ts` |
| `8751c89bfc` | passed / 6 | failed / 3 | `lib/billing/payment-receipt-outcome-persistence.test.ts` |
| `b769fba1d3` | passed / 4 | passed / 4 | `app/calendar/b8-postcare-completed-only.test.ts` |
| `c52da018e2` | passed / 7 | failed / 1 | `components/waitlist/admission-row.test.ts` |
| `f67dc4fe7e` | failed / 14 | failed / 1 | `app/invitation/recipient-actions.test.ts` |
| `3b4bd2b2d9` | passed / 54 | failed / 50 | `app/authenticated-pages-identity-sweep.test.ts` |
| `1c8c2807fe` | passed / 5 | passed / 5 | `lib/analytics/posthog-attribution-values.test.ts` |
| `76a907a0c5` | passed / 4 | failed / 2 | `app/settings/waitlist-queue.test.ts` |
| `21c16a0b93` | passed / 15 | failed / 14 | `components/waitlist-decline-follow-up-section.test.ts` |
| `d5a252a1f2` | passed / 10 | failed / 11 | `lib/sessions/latest-history-authority.test.ts` |
| `f5394717a2` | passed / 5 | failed / 0 | `app/book/in-band-management-recovery.test.ts` |
| `00c95136f4` | passed / 3 | failed / 0 | `app/calendar/team-calendar-practitioner-identity.test.ts` |
| `2e197be331` | passed / 31 | failed / 0 | `app/cron/reminder-heartbeat-wiring.test.ts` |
| `cd6697f88d` | passed / 3 | failed / 0 | `app/privacy/waitlist-prospect-disclosure.test.ts` |
| `2686af76d2` | passed / 10 | failed / 14 | `lib/email/studio-identity.test.ts` |
| `e3e31a2c88` | passed / 1 | passed / 1 | `lib/billing/payment-receipt-outcome-persistence.test.ts` |
| `9e37ca7d24` | passed / 4 | failed / 2 | `app/finance/financials-truth.test.ts` |
| `adb2ff5352` | passed / 3 | failed / 1 | `app/settings/waitlist-queue.test.ts` |
| `79dd9e2a87` | passed / 2 | failed / 3 | `lib/observability/sentry-record-ids.test.ts` |
| `48ccf3cdfe` | passed / 8 | failed / 0 | `app/hon-44-owner-only-surfaces.test.ts` |
| `d8020b3f1b` | passed / 3 | failed / 0 | `app/clients/sessions/new-action-appointment-link.test.ts` |
| `e56e7bc93e` | passed / 7 | failed / 4 | `app/calendar/booking-post-commit-safety.test.ts` |
| `7fb4bb579d` | passed / 9 | failed / 3 | `app/settings/waitlist-queue.test.ts` |
| `9df729812d` | passed / 7 | failed / 0 | `app/mobile-ux.test.ts` |
| `9c4c2db76b` | passed / 11 | failed / 6 | `lib/billing/stripe-error-outcome-charge.test.ts` |
| `29911dd9e8` | passed / 7 | failed / 6 | `app/settings/waitlist-queue.test.ts` |
| `2f2983741d` | passed / 0 | passed / 0 | — |
| `f86ed8e53f` | passed / 2 | failed / 2 | `security/public-booking-command-guard.test.ts` |
| `f8bd416ccd` | passed / 6 | failed / 4 | `lib/machines/contract-publication.test.ts` |
| `2593bcaf6e` | passed / 6 | passed / 6 | `lib/machines/capture-chronology.test.ts` |

| Exploratory fix | Fix-era control / count | Witness |
| --- | --- | --- |
| `f0e1ec5887` | passed / 2 | `lib/waitlist/admission-model.test.ts` |
| `44f3c6cd54` | passed / 9 | `lib/waitlist-invitation-authority.test.ts` |
| `a5c9f51cd5` | passed / 4 | `lib/waitlist/join-contract-conformance.test.ts` |
| `4a11f7eef2` | passed / 3 | `lib/sessions/visit-attribution.test.ts` |
| `c80c76365a` | passed / 2 | `lib/auth/post-sign-in.test.ts` |
| `a0f05f9f1c` | passed / 4 | `lib/waitlist/delivery-send.test.ts` |
| `9b1ae128fe` | passed / 1 | `lib/clinical-records/insurer-field-gaps.test.ts` |
| `ec6c6d1c98` | passed / 2 | `app/clients/last-treatment-cleanup.test.ts` |
| `30d628f6b9` | passed / 4 | `app/calendar/owner-only-service-prices.test.ts` |
| `2dd324e54b` | failed / 1 | `app/invitation/recipient-actions.test.ts` |
| `ede22b18dd` | passed / 4 | `components/copy-controls.test.ts` |
| `bc44ee0a7a` | passed / 2 | `components/manual-fee-card-render.test.ts` |
| `e928c11f84` | passed / 20 | `components/machine-first-setup-panel.test.ts` |
| `8f3a5c696e` | passed / 3 | `lib/billing/stripe-error-outcome-charge.test.ts` |
| `d4ba8db56b` | passed / 1 | `app/dashboard/attention-rank-signal.test.ts` |
| `d0a8e9c269` | passed / 2 | `app/clients/sessions/session-photos.test.ts` |
| `7056d87210` | passed / 21 | `app/cron-config.test.ts` |
| `02614b9042` | passed / 1 | `components/signout-02-acknowledgement.test.ts` |
| `9e816477d3` | passed / 7 | `lib/waitlist/candidate.test.ts` |
| `f978bd81fb` | passed / 2 | `lib/waitlist/delivery-send.test.ts` |
