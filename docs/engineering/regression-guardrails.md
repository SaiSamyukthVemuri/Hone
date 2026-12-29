# Historical regression checks

At `b9a2cb4a5cb14dcff7367b2ebf907eb4fbfee8ad`, 94 candidate fixes had application patches that could be reversed cleanly. The existing unit tests produced a paired assertion failure for 70. Nine more reversals failed new unit assertions, four triggered new ESLint diagnostics and two produced TypeScript errors. That gives **85 of 94 (90.4%)** on this sample.

This measures detection when old code returns to today's tree. The checks were tuned on these cases. Historical prevention across all incidents and performance on unseen regressions remain unknown. The existing-test column measures unit assertions only. A build or another existing gate could already catch some of the other changes.

| Candidate fixes | Reversible | Existing unit assertion | With added checks |
| --- | ---: | ---: | ---: |
| Had a surviving unit test edited in the fix | 65 | 57 | 62 |
| Other fixes | 29 | 13 | 23 |

## Scope and replay

1. Walk the 5,616 non-merge commits reachable from the pinned revision. The case-insensitive subject expression `\b(fix(es|ed|ing)?|regress(ion)?s?|hotfix|bug(s|fix)?|broken|breakage|revert)\b` matched 1,947 commits. Of those, 1,691 touched `app/`, `lib/`, `components/`, `hooks/`, `middleware.*`, `instrumentation.*` or `supabase/migrations/`. This counts commits. A single issue can span several commits, and subjects can omit or misstate the defect.
2. Keep the production paths above only when all end in `.ts` or `.tsx`. In an isolated copy of the pinned tree, generate the patch with `git --literal-pathspecs diff --no-renames "$fix^" "$fix" -- "${paths[@]}"`. Require a nonempty patch that passes `git apply -R --check`. Keep tests fixed. This excludes most older changes, SQL and other non-TypeScript changes. Configuration and other files outside those roots stay fixed.
3. Run the fixed control first. Start with surviving co-edited tests under `tests/` excluding `tests/db/`. Otherwise look for tests referencing the affected paths, focusing large runs on related suites. Reverse one production patch at a time in a disposable tree and rerun. Use `git apply -R --index` for tests that enumerate tracked files. For a unit detection require the same test to pass on the control and fail with an assertion on the reversal. A crash, import failure or missing test earns no credit. For static checks require a diagnostic for the reversed code and none for the fixed code. Count each patch once. Use the table below to replay a specific signal.
4. Keep this experiment outside CI. CI runs the normal typecheck, lint and Vitest jobs without requiring old commits or executing historical versions of the app.

## Remaining gaps

Nine reversals lacked qualifying evidence. They include header alignment, retained chart state, a loading boundary, two documentation or comment changes, an import failure and fixes superseded by later behavior. Layout and navigation need real browser evidence. The sample includes reversals that no longer produce the original bug.

Separately, planning CI from production paths alone missed at least one surviving co-edited browser or database test on 28 candidate commits. Adding route groups and following appointment UI imports brought that to 15. Co-editing is a routing hint. A database test may exercise SQL independently of a changed UI. Scheduling earns no detection credit. Session changes now add the single mobile UX spec, bringing the calendar, sessions and smoke selection from 89 to 90 unique specs. Hosted runtime cost is unmeasured.

Other checks cover dropped query errors, studio time transitions and unhandled waitlist refusals. Older examples used to develop those rules sit outside the reversible sample. The lint rules cover direct syntax and static class names. They cannot establish database behavior or measure a rendered layout.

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
| `37d77a956d` | Unverified | Billing notice alignment with the wider header |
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
| `06c0695bad` | Unverified | Portal button alignment in the client header |
| `8ecc476ac9` | Existing assertion | `lib/billing/prepared-charge-expiry-prepare-order.test.ts` |
| `fb45d3e68a` | New assertion | `app/reschedule/reschedule-back-cancel.test.ts` |
| `afc7e81f6c` | Existing assertion | `app/book/public-booking-read-failure.test.ts` |
| `4aa62a3360` | Unverified | Clearing retained edit state when reselecting a probe |
| `f3e5e124c0` | Unverified | Appointment edit attribution already falls back to the same label |
| `25a15d7df3` | Existing assertion | `app/visit-payment-actions.test.ts` |
| `66501f6f1f` | Existing assertion | `components/calendar-one-completion-path.test.ts` |
| `0c2bbd4e5f` | Unverified | Legacy PostHog storage cleanup module failed to import |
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
| `2579c1c599` | Unverified | Comment wording for the refund preview |
| `60d1263a21` | Existing assertion | `lib/waitlist/slot-match.test.ts` |
| `a1aeef39d5` | Unverified | A later payment retry guard still keeps the attempt pending |
| `d55f0d61e1` | Existing assertion | `lib/auth/pending-invitation-lookup.test.ts` |
| `19a6e4ced3` | Existing assertion | `lib/billing/fee-runner-one-fee.test.ts` |
| `17ccff529a` | Existing assertion | `lib/security/output-encoding-hardening.test.ts` |
| `84ca88f3e9` | Existing assertion | `components/studio-details-form-rendered-studio.test.ts` |
| `4390f853c6` | Existing assertion | `app/settings/team-invite-cross-studio-refusal.test.ts` |
| `58686be525` | Existing assertion | `lib/billing/eligibility-read-fail-closed.test.ts` |
| `31f19b36b9` | Existing assertion | `source-guards/client-birthday-write-authority.test.ts` |
| `6773723637` | Unverified | Directory loading state appearing on nested client routes |
| `536f9430bc` | Unverified | Registry explanation referenced an obsolete RPC |
| `245487d68f` | Existing assertion | `app/settings/mode-scoped-payment-settings.test.ts` |
| `6cd208666e` | New assertion | `lib/export/registry-invariants.test.ts` |
| `989ff62f54` | Existing assertion | `app/clients/client-lookup-log-privacy.test.ts` |
| `1388028d7e` | ESLint | inline marketing links |
