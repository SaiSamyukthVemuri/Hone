# Historical regression checks

Of the 94 patches reversed against `b9a2cb4a5cb14dcff7367b2ebf907eb4fbfee8ad`, **90 triggered a test assertion or a functional static check**. One more changed geometry in isolated Chromium and one changed only a comment rejected by existing lint. That gives **92/94 (97.9%) with any signal**, including the nonfunctional lint result. The two remaining patches reproduced only in their historical context. The hosted portal journey still needs verification.

Existing tests detected 70 reversals. The first pass added nine assertions, four lint findings and two TypeScript errors (85/94). The second pass added two assertions, one existing type diagnostic and a geometry measurement (89/94). The third pass distinguished two more behaviors and found the comment lint diagnostic. Count each change once. We used this sample to develop the checks, so the result cannot predict future incidents.

## Scope and replay

1. Walk the 5,616 non-merge commits reachable from the pinned revision. The case-insensitive subject expression `\b(fix(es|ed|ing)?|regress(ion)?s?|hotfix|bug(s|fix)?|broken|breakage|revert)\b` matched 1,947 commits. Of those, 1,691 touched `app/`, `lib/`, `components/`, `hooks/`, `middleware.*`, `instrumentation.*` or `supabase/migrations/`. This counts commits. A single issue can span several commits, and subjects can omit or misstate the defect.
2. Keep the production paths above only when all end in `.ts` or `.tsx`. In an isolated copy of the pinned tree, generate the patch with `git --literal-pathspecs diff --no-renames "$fix^" "$fix" -- "${paths[@]}"`. Require a nonempty patch that passes `git apply -R --check`. Keep tests fixed. This excludes most older changes, SQL and other non-TypeScript changes. Configuration and other files outside those roots stay fixed.
3. Run the fixed control first. Start with surviving co-edited tests under `tests/` excluding `tests/db/`. Otherwise look for tests referencing the affected paths, focusing large runs on related suites. Reverse one production patch at a time in a disposable tree and rerun. Use `git apply -R --index` for tests that enumerate tracked files. For a unit detection require the same test to pass on the control and fail with an assertion on the reversal. A crash, import failure or missing test earns no credit. For static checks require a diagnostic for the reversed code and none for the fixed code. Count each patch once. Use the table below to replay a specific signal.
4. Keep this experiment outside CI. CI runs the normal typecheck, lint and Vitest jobs without requiring old commits or executing historical versions of the app.

## Second pass

- `37d77a956d` put the owner's paused-billing notice in a narrower frame. Compare the rendered notice's responsive width, margin and padding utilities to the signed-in header. A future header width change can keep both in sync.
- `6773723637` added a directory loading boundary inherited by nested profiles and charts. The route test checks for the special Next file above the dynamic segment.
- `f3e5e124c0` made booking attribution required again on reversal. TypeScript reported TS2741 and TS2769 in the two profile fixtures. Rendering the fallback label alone missed this contract.
- `06c0695bad` left space under the idle portal action. Render the real idle component, compile its utility classes from the app stylesheet and measure the wrapper minus button height in Chromium. At widths 1440, 810 and 390 the reversal added 4 px in each case and the control added 0. The existing profile journey now checks the same difference with a subpixel tolerance.

## Third pass

| Fix | Reversal on the pinned tree | Control |
| --- | --- | --- |
| `a1aeef39d5` | A synthetic 400 response on retry carried a PaymentIntent object with neither ID nor status. The reversal incorrectly reported a terminal failure. | The charge stays pending for manual review. A subsequent retry recovers the original intent with the same key. The fake records one charge. Ordinary 401 and 403 cases pass on both versions because another guard handles missing intents. |
| `4aa62a3360` | Deny tab storage while undoing a note, restore storage, then reselect the probe. The reversal offers the undone note again after reload. | The editor retains dirty notes until undo. Reselecting a probe after undo clears the old draft without saving it. |
| `2579c1c599` | The existing `hone-comments/no-comments` rule reports two errors in `lib/billing/tax/refund-breakdown.ts`. | The one-line constraint passes. No calculation changed. |

Run the two Vitest files below together on the control, then reverse the respective production diff with `git diff "$fix^" "$fix" -- app lib | git apply -R --index` in a disposable worktree. For the comment run `node_modules/.bin/eslint lib/billing/tax/refund-breakdown.ts` on both sides.

### Two historical witnesses outside the reversal score

- `0c2bbd4e5f` omitted the client entry point from the original path filter. Deleting the shared helper now breaks imports. In the historical trees, `tests/lib/security/posthog-browser-storage.test.ts` failed on the parent with two legacy cookies and passed all four cases at the fix. On the current code, removing just the cleanup import and call in `instrumentation-client.ts` reproduced the cookie failure with five other tests passing. Neither is the original patch boundary.
- `536f9430bc` corrected a registry citation. Today `lib/machines/machine-queries.ts` calls the cited RPC, so all 25 registry checks also pass on reversal. On the historical parent and fix, derive the snapshot from each tree's migrations using `buildSchemaSnapshot()` in the historical registry test. The targeted `every claim holds` assertion fails on the parent because no source calls `record_treatment_setup_group` and passes at the fix. This isolates the citation from the stale snapshots in both trees. The current suite separately requires byte-for-byte freshness.

The separate [parent replay](regression-parent-replay.md) covers additional fixes, control failures and limitations.

## Routine verification cost

No historical code runs in CI. The normal jobs exercise the type rules, lint rules, unit tests and selected journeys. Direct lint syntax checks cannot prove database behavior or measure a rendered layout.

- Using production paths alone for all 1,691 candidates, plans missing at least one surviving co-edited browser or database test fell from 28 to 15. Co-editing is a routing hint and earns no detection credit. No previous browser spec was lost. 150 plans added a total of 643 browser spec selections, including 126 selections of `mobile-ux.spec.ts`. The calendar, sessions and smoke union now has 90 unique specs. Full browser runs already include them.
- In the same comparison 56 plans newly selected payment and 110 selected mobile completion. A single [reference run on #2676](https://github.com/SaiSamyukthVemuri/Hone/actions/runs/52213780975) took 6.6 and 7.1 minutes for the two payment shards and 36.8 seconds for mobile completion. The ten mobile UX cases summed to 57.1 seconds. These are test durations on another head. Setup, concurrency, changed sharding and queueing affect elapsed time.
- Warm median planning CPU across all 1,691 changes was 693 ms before and 718 ms after (three runs per tree). In a two-worker base, branch, branch, base comparison of touched Vitest suites, all four runs passed. The 14 original files averaged 64.7 CPU seconds and 45.2 wall seconds. The 18 branch files at the second pass added 60 tests and averaged 74.7 CPU seconds and 43.1 wall seconds. That comparison predates the additional payment case and chart reload. The shared host makes small wall-time differences inconclusive.

## Replay index

The test path names one failing witness per detected change. Paths for unit tests are relative to `tests/`. Use the fix id with `git show` to see the original change.

| Fix | Signal | Witness or unresolved change |
| --- | --- | --- |
| `84bc7ecc2a` | Existing assertion | `components/nav-ack-01-shell-handoff.test.ts` |
| `36a509f772` | Existing assertion | `lib/billing/receipt-collection-pdf.test.ts` |
| `e5cbe9e77f` | Existing assertion | `app/refresh-probe-timeouts.test.ts` |
| `0c3ff70f3d` | Existing assertion | `lib/practice-finance/stripe-records.test.ts` |
| `766ce411e0` | Existing assertion | `lib/analytics/posthog-withdrawal.test.ts` |
| `3a5b64107d` | Existing assertion | `components/privacy-notice-mounted.test.ts` |
| `fce3b6aaa9` | New assertion | `app/calendar-feed/feed-privacy.test.ts` |
| `ac779eb56d` | New assertion | `lib/conversion/dispatch.test.ts` |
| `f9f3e2d5a9` | TypeScript | `lib/postcare/visit-aftercare.ts` |
| `e36d17095e` | Existing assertion | `app/calendar/aftercare-screens.test.ts` |
| `777aa0b499` | Existing assertion | `lib/analytics/no-private-address.test.ts` |
| `30a3480d8f` | Existing assertion | `components/privacy-notice-mounted.test.ts` |
| `6030dc3cb3` | Existing assertion | `lib/notifications/resolve-destination.test.ts` |
| `8da8f98a6a` | Existing assertion | `components/onboarding-setup-card-return.test.ts` |
| `8b842a1c5f` | Existing assertion | `app/notifications/bell-panel.test.ts` |
| `c83c7bf2ff` | Existing assertion | `app/notifications/bell-panel.test.ts` |
| `afd0f584e8` | ESLint | dashboard mobile margins |
| `cf65bd1a1d` | ESLint | dashboard mobile margins |
| `7ca00f025e` | Existing assertion | `app/chloe-pilot-feedback.test.ts` |
| `415133d6d2` | Existing assertion | `app/financials/practice-figures.test.ts` |
| `39a9effbbf` | Existing assertion | `security/ops-alert-operator-only-guard.test.ts` |
| `2284495c8b` | Existing assertion | `components/settlement-form-tax.test.ts` |
| `6a828cfd40` | Existing assertion | `components/sounds-provider.test.ts` |
| `661b430e8e` | Existing assertion | `lib/intake/inline-view-not-sent.test.ts` |
| `3de295cb48` | New assertion | `components/only-once-started.test.ts` |
| `15cfceb40c` | Existing assertion | `app/clients/directory-states.test.ts` |
| `4ce1a2888d` | Existing assertion | `app/calendar/calendar-status-and-focus-mounted.test.ts` |
| `37d77a956d` | New assertion | `app/pages-carry-the-studio-clock.test.ts` |
| `cd76ffe99a` | Existing assertion | `app/clients/book-appointment-date-change.test.ts` |
| `64b20d2c51` | Existing assertion | `app/clients/sessions/start-visit-allergies.test.ts` |
| `6a1bc06a6a` | Existing assertion | `app/calendar/saved-times-from-old-browser.test.ts` |
| `ecd14a41cf` | Existing assertion | `app/calendar/calendar-block-editing.test.ts` |
| `d7541d5740` | Existing assertion | `security/split-payments-free-text-stays-private.test.ts` |
| `9121faa252` | Existing assertion | `app/clients/photos-tab-signing.test.ts` |
| `51a5f38c3f` | Existing assertion | `app/finance/statements-clients-restyle.test.ts` |
| `87805b5356` | Existing assertion | `app/onboarding/getting-started.test.ts` |
| `2eb0441514` | Existing assertion | `components/practice-finance-app.test.ts` |
| `e14ce0dfac` | Existing assertion | `app/finance/quickbooks-export-route.test.ts` |
| `1e1623f11b` | Existing assertion | `lib/finance/statement.test.ts` |
| `30c482d600` | Existing assertion | `app/appointment-settlement-jurisdiction-missing.test.ts` |
| `b8c387058b` | Existing assertion | `components/formatted-date-time-studio-zone.test.ts` |
| `4f7abb41b8` | Existing assertion | `lib/clients/directory-next-keyset.test.ts` |
| `0a7c1dc468` | Existing assertion | `components/profile-portal-link-button.test.ts` |
| `8b1f5c30a7` | Existing assertion | `lib/practice-finance/books-v71.test.ts` |
| `46042e5ce2` | Existing assertion | `components/portal-refresh-after-action.test.ts` |
| `a6bd2fea48` | Existing assertion | `lib/appointments/booking-attribution.test.ts` |
| `89ecd3c59d` | Existing assertion | `components/intake-choice-reveal.test.ts` |
| `ab55351896` | Existing assertion | `lib/billing/hon255-appointment-card-guard.test.ts` |
| `cdd901805c` | Existing assertion | `lib/billing/prepared-charge-expiry-prepare-order.test.ts` |
| `6b039f1fa7` | Existing assertion | `components/primary-nav-touch-floor.test.ts` |
| `dea6f4ed65` | Existing assertion | `lib/observability/sentry-server-request-headers.test.ts` |
| `dbac710ff2` | Existing assertion | `components/profile-portal-link-button.test.ts` |
| `06c0695bad` | Isolated Chromium | `e2e/client-profile-tabs.spec.ts` (repository root) |
| `8ecc476ac9` | Existing assertion | `lib/billing/prepared-charge-expiry-prepare-order.test.ts` |
| `fb45d3e68a` | New assertion | `app/reschedule/reschedule-back-cancel.test.ts` |
| `afc7e81f6c` | Existing assertion | `app/book/public-booking-read-failure.test.ts` |
| `4aa62a3360` | New assertion | `components/block-draft-meets-reuse.test.ts` |
| `f3e5e124c0` | Existing TypeScript | `app/clients/profile-sessions-tab.test.ts` |
| `25a15d7df3` | Existing assertion | `app/visit-payment-actions.test.ts` |
| `66501f6f1f` | Existing assertion | `components/calendar-one-completion-path.test.ts` |
| `0c2bbd4e5f` | Historical only | `lib/security/posthog-browser-storage.test.ts` |
| `c2a79a64a5` | New assertion | `lib/billing/session-payment-replay-refusal-double-charge.test.ts` |
| `4371fd3261` | New assertion | `components/checkout-method-selection.test.ts` |
| `884df2c7ea` | Existing assertion | `app/reschedule/reschedule-back-cancel.test.ts` |
| `6e548fdd08` | Existing assertion | `lib/note-drafts/draft-saver.lost-response.test.ts` |
| `adb57bb7e7` | Existing assertion | `source-guards/move-appointment-guards.test.ts` |
| `8b766bb8e8` | Existing assertion | `lib/import/quick-import-dates.test.ts` |
| `288d49c98d` | TypeScript | `lib/clients/first-visit-match.ts` |
| `3f6399b69a` | Existing assertion | `app/portal/rebook-action.test.ts` |
| `7c5adcd54f` | Existing assertion | `app/book/waitlist-command-no-write-before-proof.test.ts` |
| `3802624c5c` | Existing assertion | `components/resp-client-intake-01-nav-ack.test.ts` |
| `0037511e86` | New assertion | `lib/portal/profile.test.ts` |
| `95aa74ae6d` | Existing assertion | `components/copy-draft-card-modalities.test.ts` |
| `594587c219` | Existing assertion | `lib/subscriptions/accept-billing-invoice.test.ts` |
| `17c1b5717f` | Existing assertion | `lib/subscriptions/accept-billing-invoice.test.ts` |
| `df248c09e2` | New assertion | `lib/export/registry-app-references.test.ts` |
| `e4ea079452` | Existing assertion | `app/api/cron/reminder-sms-quiet-hours.test.ts` |
| `26466d06a5` | ESLint | page props |
| `2579c1c599` | Existing ESLint (comment) | `lib/billing/tax/refund-breakdown.ts` (repository root) |
| `60d1263a21` | Existing assertion | `lib/waitlist/slot-match.test.ts` |
| `a1aeef39d5` | New assertion | `lib/billing/session-payment-replay-refusal-double-charge.test.ts` |
| `d55f0d61e1` | Existing assertion | `lib/auth/pending-invitation-lookup.test.ts` |
| `19a6e4ced3` | Existing assertion | `lib/billing/fee-runner-one-fee.test.ts` |
| `17ccff529a` | Existing assertion | `lib/security/output-encoding-hardening.test.ts` |
| `84ca88f3e9` | Existing assertion | `components/studio-details-form-rendered-studio.test.ts` |
| `4390f853c6` | Existing assertion | `app/settings/team-invite-cross-studio-refusal.test.ts` |
| `58686be525` | Existing assertion | `lib/billing/eligibility-read-fail-closed.test.ts` |
| `31f19b36b9` | Existing assertion | `source-guards/client-birthday-write-authority.test.ts` |
| `6773723637` | New assertion | `components/ui01h-section-switch-ack.test.ts` |
| `536f9430bc` | Historical only | `lib/export/registry-app-references.test.ts` |
| `245487d68f` | Existing assertion | `app/settings/mode-scoped-payment-settings.test.ts` |
| `6cd208666e` | New assertion | `lib/export/registry-invariants.test.ts` |
| `989ff62f54` | Existing assertion | `app/clients/client-lookup-log-privacy.test.ts` |
| `1388028d7e` | ESLint | inline marketing links |
