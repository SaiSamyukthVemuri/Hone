# Simplification audit refresh: PAYMENTS, CLIENTS/SETTINGS, TESTS/TOOLING

- Audit refreshed: `SIMPLIFICATION-AUDIT.md` (audited 7ca53e639, dead code rechecked at a661ef9fd)
- Checked against: origin/main **ee4415d98**, in a detached worktree. Read-only. No build, DB, browser, test or prettier runs.
- Commits since the audit that matter here: #2029 45a072a1d (ordinary comments removed from app code), #2005 fccd48942 (comments removed from tests/e2e), #2021 f82a9f84c (ENG-LOOP V2 shepherd retired), #1827 231708d45 (split bill), #1926 8728d95e5 (MultiPlex convert), #1887 (import graph), test deletions #1553 #1554 #1563 #1568 #1572 #2039 #2059-#2065, #2033 (gcal). Open: #2073 (+157/-689, 47 test files: source-guards, migrations, security, comments only), #1564 (+9/-359, 9 test files). Neither PR touches a production file named below.
- Tooling: `the main checkout's node_modules` has no `.bin`, so knip and ts-prune are not installed and were not run. Dead-code checks used a token scanner plus `rg -w`, described under "Method".

## How the counts were made

- **"Lines"** means `wc -l` of non-test `.ts/.tsx` files (`git show <sha>:<f>`). Most of the drop from audit to now is comment removal (#2029). Comment-like lines (`//`, `/*`, `*`): payment slice 5,612 → 51; clients+settings 8,728 → 7.
- **Payment slice** (my scope, narrower than the audit's 25.2k): lib/billing, lib/stripe, lib/payment-methods, app/api/stripe, components/session-payment-prepare-card. Non-test lines went from 17,077 to 13,462.
- **Clients+settings slice**: app/(app)/clients + app/(app)/settings. Non-test lines went from 49,056 to 41,571.
- **Unused-export scan** (`exports.mjs`):
  - It looks at every named `export` in non-test app/, lib/, components/ and middleware.ts.
  - It searches for the identifier as a token in every tracked .ts/.tsx/.mjs/.js/.json/.yml/.toml file. That covers scripts/, e2e/, vercel.json, package.json, .github, dynamic `import()` property access, and names passed to forms or props as strings.
  - Hits in SQL migrations and `*.baseline.json` are not counted as importers. Next.js reserved exports and default exports are skipped.
  - "Unused" means no non-test file references the name and its own file does not use it either.
  - **Results:** 307 unused exports at a661ef9fd; **369 at ee4415d98** (341 values, 28 types). Of the values, 273 are referenced only by tests and 68 by nothing at all.
  - **Why the count went up:** removing comments in #2029 exposed exports whose only outside mention was a comment. For example, at a661 `createSessionBlockAction` was mentioned only in a block-setup-form.tsx comment, and `PilotFeedbackPrompt` only in secondary-stack.tsx.
  - The audit's "~470" was counted another way and cannot be compared directly.

## PAYMENTS

| finding | status | refreshed lines (audit → now) | non-test importers | preserve flag | evidence |
|---|---|---|---|---|---|
| F1 webhook handlers repeat ignore/resolve/identity/metadata/money/rpc ×4 | STILL APPLIES | payment-webhook-reconciliation.ts 1585 → 1331; webhook/route.ts 876 → 589 | route.ts imports the 5 handlers | **PRESERVE every refusal check.** This is a collapse only: keep identity, metadata and money checks and the failed-handler order. T3 | Handlers at lib/billing/payment-webhook-reconciliation.ts:492, 709, 962, 1236, 1271. resolveAttemptByMetadataOrId, verifyPaymentEventIdentity, verifyMetadataAgainstRow, verifyProviderMoneyAgainstRow and reconcileBoundEvent each appear 5-6 times (definition plus 4-5 calls). Changed by 3bda09942 and 231708d45; the rest of the shrink is comments |
| F2 statement-read reimplements money/name reads | PARTLY | lib/finance/statement-read.ts 265 → 153 | n/a | none (T1 read) | The money read now uses `readMoneyForAppointments` (statement-read.ts:9, #1827 231708d45). The service and practitioner name read is still hand-rolled at statement-read.ts:98-109 instead of `readVisitNames` from statement-money-read.ts. About 12 lines left to save |
| F3 recordOpsAlert calls → PAYMENT_ALERTS table | STILL APPLIES | 67 calls / 909 spanned lines → 68 / 902 (my span count; the audit said 63/878) | n/a | **PRESERVE** alert names byte-identical; these are ops/security signals | `git grep PAYMENT_ALERTS` returns 0 hits, so no table exists yet |
| F4 prepare-card vs ManualFeeChargeCard duplicate panels | STILL APPLIES | session-payment-prepare-card.tsx 1845 → 1485; calendar/[id]/ManualFeeChargeCard.tsx 862 → 794 (the audit's 1330 was the duplicated subset) | both rendered | Keep the payment refusal UI states | Shrink came from comments plus acd147adc, d8e3117c8 and 231708d45; no merge has happened |
| F5 logInternal ×13, sanitizeFailureCode ×3, 2 dead exports | STILL APPLIES (dead set grew) | logInternal is defined in 16 → 17 files (12 of them payment); sanitizeFailureCode still ×3 | see the dead list | Payment settings and actions: **NEEDS-DECISION** by the payment owner, not top-5 material | sanitizeFailureCode at lib/billing/payment-refund.ts:38, payment-webhook-reconciliation.ts:45, session-payment-charge.ts:59. Dead payment values found now (no non-test importer), listed after this table |
| F6 payment-actions vs manual-fee-actions duplicate charge/refund; currency recheck drifted | STILL APPLIES | payment-actions.ts 916 → 624; manual-fee-actions.ts 691 → 529 | both used | **PRESERVE the refusal.** Unify by *adding* the expected-currency recheck to manual-fee-actions, never by dropping it from payment-actions | payment-actions.ts:140, 336, 583 compare `expected_currency`; manual-fee-actions.ts has no such comparison. Since the audit, manual-fee-actions changed only in #2029 |
| F7 AttemptRow ×5, status:string ×61, three "fully refunded" definitions (possible drift bug) | STILL APPLIES | AttemptRow type copies 5 → 6; `status?: string` in payment files 54 → 61 | n/a | Treat as a **possible bug to verify**, not a deletion | AttemptRow is defined at appointment-payment-state.ts:60, payment-receipt-view.ts:18, payment-receipt.ts:199, payment-refund.ts:81, payment-webhook-reconciliation.ts:22, stuck-fee-sweep.ts:12. The three definitions disagree: `isFullyRefunded` (appointment-payment-state.ts:67) ignores `cumulativeFullRefundVerified`, which refund-display-state.ts:52-58 requires; visit-money.ts:66 uses collected ≥ refunded |
| F8 two decline-cleanup files share check+cancel | STILL APPLIES | cancel-declined-session-intent.ts 204 → 176 plus close-declined-fee-attempt.ts 150 → 135 (354 → 311) | both used | Keep the cancel-after-decline guard | Shrink is comments only |
| F9 two booleans ORed → settledBy union | OBSOLETE (could not be located at either commit) | n/a | n/a | n/a | The audit gave no file. Greps for ORed settled/paid booleans in lib/billing, lib/finance, app and components found nothing. The closest match, `settlementIsOutranked(method, hasHoneVerifiedMoney)` at lib/billing/appointment-settlement.ts:64, is now **test-only** |

**Dead payment exports now.** None of these has a non-test importer. All are T3 or **NEEDS-DECISION**.

- **Settings and actions**
  - `updateStudioFeeAmountsAction`: app/(app)/settings/payments/fee-amounts-actions.ts. The whole 100-line file is dead; FeeAmountsCard.tsx uses fee-settings-actions instead. The remaining mentions are tests/security/permission-coverage.registry.ts:318, the eslint baseline at :55 and an SQL comment in 0351.
  - `setManualFeeModeAction` and `setManualFeePercentAction`: fee-settings-actions.ts:143, 172.
  - `updateSessionPriceAction`: clients/[id]/sessions/[sessionId]/actions.ts:467. **New** since the audit.
- **Helpers in lib/billing and lib/payments**
  - `isStripePublishableKeyAvailable`: lib/stripe/publishable-key.ts:35. Zero references, not even in tests.
  - `settlementIsOutranked`, `describeAutoReceipt`, `outstandingFromLoad`, `isExternallyCollected` and `proportionalFeeReturn`.
  - `deriveManualFeeCapability`, `manualFeeCopy` and `deriveReceiptLine` in lib/payments.
- **Modules not wired in**
  - lib/billing/tax/engine.ts (226 lines). Nothing in app, lib or components imports it; it is tested only. Check docs/decisions/studio-taxes-configured-rates.md first: it may be planned work.
  - `buildPaymentReceiptEmail`: referenced by 10 test files and no runtime path.
- **Keep:** the lib/stripe e2e-fake-* helpers. They are test-harness and fake-provider code that the audit already marked KEEP.

## CLIENTS/SETTINGS

| finding | status | refreshed lines (audit → now) | non-test importers | preserve flag | evidence |
|---|---|---|---|---|---|
| F1 block-actions dead create/update/softDelete/copyPrevious | PARTLY | block-actions.ts 2042 → 1428. Dead declarations now total about 312 lines (audit said about 464): `CreateBlockInput` :270-287, `createSessionBlockAction` :304-385, `UpdateBlockInput` + `updateSessionBlockAction` :387-577, `CopyPreviousAreasResult` + `copyPreviousSessionAreasAction` :579-599 | `createSessionBlockAction` (:304): **none**. `updateSessionBlockAction` (:414): **none**. Both are mentioned only in SQL comments in 0166. `copyPreviousSessionAreasAction` (:583): **none**; it is a stub that always refuses. **`softDeleteSessionBlockAction` (:610) is now LIVE**, called from convert-multiplex-actions.ts:20,178 (#1926 8728d95e5) | Clinical write path, T3. Not save/resume. **Do NOT delete a contiguous 270-600 range.** `rememberMachineFrequencyDefault` (:289-302) sits inside it but is live, called at :1210 and :1421 by the create/update area actions. `BlockResult` (:260) is also live (:885, :1179, :1251). Delete only the listed declarations | CopyPreviousAreasButton.tsx (15 lines) is also dead (0 non-test importers). Tests that reference these: create 3, update 3, copyPrevious 6 |
| F2 ~470 dead exports | PARTLY | 307 (a661) → **369** (now), my method; the rise is from comments being removed | see the Method section | 86 dead values sit in waitlist, sms, phone, consent or verification paths: **PRESERVE**, excluded | fee-amounts-actions.ts: still dead (above). google-calendar-actions.ts `selectWriteCalendarAction` and `designateSelfAsCalendarOwnerAction`: still dead, test-only. `listWritableCalendarsAction` (:433) is used only by them (:455), so the cluster is 3 functions. "probe-lot getters": the probe-lot-* exports now all have importers; only `getActiveProbeLots` in lib/supabase/queries.ts has zero references. Newly exposed dead code: `addClientTagAction`/`removeClientTagAction` (clients/[id]/actions.ts), `recordReadingsAction` (machine-setup-actions.ts, clinical), `PilotFeedbackPrompt` |
| F3 local Result types, assertOwner/inline owner checks, JSON log blocks | STILL APPLIES | action files 45 → 49; `type *Result` 69 → 73; assertOwner refs 19 → 13; inline `role === "owner"` checks 53 → 56; `JSON.stringify({` in action files 50 → 52 | n/a | **PRESERVE every owner check.** `requireOwner` must throw. Security T3 | Counted with grep over clients/settings `*actions.ts` |
| F4 records logbook 3 kinds ×6 → RECORD table | STILL APPLIES | app/(app)/records 3213 → 2921 | live | Historical records: keep every row and kind. T3 | Shrink is comments only |
| F5 two electrolysis entry writers | STILL APPLIES (pairing not re-verified) | sessions/[sessionId]/actions.ts 861 → 685; `addElectrolysisEntryAction` spans :169-344 | simplified-entry-form.tsx | Clinical write path, T3 | The second writer is `createTreatmentAreaWithEntryAction` at block-actions.ts:880 |
| F6 create/update area → SaveAreaInput DU | STILL APPLIES | block-actions.ts:880-1248 and :1249-1428, about 548 lines (audit 932 counted comments) | block-setup-form.tsx, convert-multiplex-actions.ts | Clinical, T3 | n/a |
| F7 availability scoped/unscoped duplicate actions | STILL APPLIES | availability/actions.ts 1385 → 1189 | All 6 pairs are live: unscoped from AvailabilityClient.tsx, scoped from PractitionerWeekEditor.tsx | none (T2 booking) | upsertDayDefault :182 vs upsertScopedDayDefault :367; upsertOverride :270 vs upsertScopedOverride :509 |
| F8 startTransition save blocks → useSaveAction | STILL APPLIES (grew) | `startTransition(` calls in clients, settings and components 87 → 98 | n/a | Where a block guards a clinical save, keep its resume and unsaved-guard behaviour | grep count |
| F9 MODE_FIELDS table; SessionMode redeclared | STILL APPLIES | SessionMode is still declared twice: lib/sessions/treatment-setup-snapshot.ts:1 and lib/types/database.ts:774 | n/a | n/a | MODE_FIELDS does not exist yet; it is the proposal |
| F10 BlockSetupForm 7 save flags → AreaSave DU; saveStateReducer 0 callers | STILL APPLIES | block-setup-form.tsx 2786 → 1921 | `saveStateReducer` and `INITIAL_SAVE_STATE` (lib/sessions/save-state.ts): **none** (test only). `SaveState` type and `isUnfinished` are live | **PRESERVE.** This is clinical save/resume recovery. Refactor to a DU only with behavioural parity, and never drop the resume or unresolved-save path | Flags at block-setup-form.tsx:542 saveUnresolved, :565 identityWritePending, :671 saveConfirmed, :680 resumedReconstructed. The file changed in 9 commits since the audit |

## TESTS/TOOLING

Lines below are all .ts/.tsx/.mjs/.js/.cjs/.sh/.json lines: tests 502,207 → 464,257; e2e 54,430 → 57,674; scripts 14,997 → 7,301.

| finding | status | refreshed (audit → now) | preserve flag | evidence |
|---|---|---|---|---|
| Overall ~1.2x (498k → ~420k) | PARTLY | tests+e2e+scripts 571.6k → 529.2k (−7.4%) | n/a | Mostly #2005 (comment strip), #2021, and the test deletions listed at the top |
| tests/eng 25.8k → 4k | **ALREADY DONE** | 25,585 → 3,900 | n/a | f82a9f84c #2021 retired ENG-LOOP V2; scripts/eng now holds cli, evidence, github-facts and review-provenance |
| tests/docs + tests/ci prose guards 11k → 3k | STILL APPLIES | tests/docs 8,007 → 7,861; tests/ci 7,943 → **9,738** | Keep the CI-config and supply-chain pins that CLAUDE.md §4-5 names | f8cced93b #1572 trimmed some; tests/ci grew |
| single-file source pins 44k → 22k / "4,723 source-regex it-blocks (~54k lines)" | PARTLY | My heuristic: it-blocks in files that read source and use toMatch, toContain, match or regex.test went 6,944 (~90.0k lines) → 5,981 (~75.4k), −14%. Applying that to the audit's narrower 4,723 gives about 4,060 | Keep the security and grant tripwires | #1553 #1554 #1563 #1568 #2039 #2059-#2065; open #1564 and #2073 cut further |
| 325 copied read() helpers | STILL APPLIES (grew) | test files with a local `read*` helper plus readFileSync: 348 → 366 (my count; the audit's 325 was narrower) | n/a | Test files overall went 1,713 → 2,019 (+376 added, −149 deleted) |
| DB seed helpers 3.8k → 1.2k | STILL APPLIES | tests/db/helpers 1,943 → 1,827 (the audit's 3.8k includes per-file seeds; not re-measured) | n/a | n/a |
| grant checks 2.3k → 400, table-driven | STILL APPLIES (not precisely re-measured) | files using has_*_privilege or routine_privileges 77 → 100 | **PRESERVE.** Table-drive only; keep the revoke-from-anon/authenticated/service_role assertions | n/a |
| eslint native-dialog plugin 1150 → 150 | STILL APPLIES | eslint.config.mjs 370 → 392 lines, with the dialog block at :15-173; dialog-guard tests 779 → 461 | n/a | The plugin is unchanged; the test shrink came from unrelated #2005 and test deletions |
| classifiers merge 1118 → 500 | PARTLY | classify-changes.mjs + browser-groups.mjs 1,118 → 799, plus the new scripts/import-graph.mjs at 181 (#1887) = 980 | Keep the single shared path map (CLAUDE.md §3) | 9fa5df419 #1986, 1bc8e7a57 #1887 |
| node_modules nearly empty | STILL APPLIES (environment) | the main checkout's node_modules has no .bin | n/a | knip and ts-prune unavailable; eslint and tests cannot run here |
| Stale refs in docs/decisions/cap-01 to shepherd-v2.mjs and v2/cli.mjs | **ALREADY DONE** | file deleted | n/a | f82a9f84c #2021 deleted cap-01 and 3 sibling decision docs. No `shepherd-v2` or `eng/v2` refs remain in docs/decisions, CLAUDE.md, AGENTS.md or package.json at ee4415d98. The CLAUDE.md loaded from the <host path> checkout is older and still describes the V2 shepherd |
| (cross-cut) history comments | **ALREADY DONE** for app code; PARTLY for tests | comment-like lines: payment 5,612 → 51; clients+settings 8,728 → 7; tests 65,632 → 39,808 | Constraint comments were the exception class #2029 kept | 45a072a1d #2029, fccd48942 #2005 |

## The 5 safest unused-code deletions

None of these touches a payment refusal, auth, clinical, Twilio/SMS or waitlist path. Every one has **zero references anywhere outside its own declaration**: no tests, no e2e, no scripts, no config. The check was `rg -lw --hidden -g '!.git' <name> .` at ee4415d98. Their string values were also grepped in app, lib, components, tests, e2e and scripts so that no source guard pins the text. All are T1 UI or copy. Source-reading tests were checked by file path (`rg -l <path> tests e2e`):

- ServiceFormControls.tsx: settings-shell-helpers.test.ts:391 and service-order.test.ts:273 assert on other lines.
- The focus ratchet entry for that file: the deleted lines contain no focus or outline classes.
- tests/security/service-role-allowlist.ts:875 scopeGuard `.eq("studio_id"`: lib/booking/queries.ts keeps 10 such guards outside :141-153.
- marketing/content, business-analytics/copy and control-base tests import other symbols or assert on other text. No test or e2e file contains `active:bg-surface-sunken`, `SURFACE_`, the capability labels or the deleted copy strings.
- No test references MarketingAtoms, marketing/ProductFrame or marketing/tokens.

1. **Unused marketing pieces** (app/_components, lib/marketing)
   - app/_components/MarketingAtoms.tsx: `MutedCaption`, lines 14-23. `MARKETING_PALETTE` stays used at :29.
   - app/_components/marketing/ProductFrame.tsx: `ProductAnnotation`, lines 54-63. The only other mention is docs/marketing/design-plan.md, so update that doc line too.
   - app/_components/marketing/tokens.ts: `MK` (lines 1-13) and `MK_FONT_TEXT` (lines 17-18). `MK_FONT_DISPLAY` is live in 4 files and must stay.
   - lib/marketing/content.ts: `CAPABILITY_GROUPS`, lines 112-119. app/electrolysis-software/page.tsx has its own literal copy of this text.
   - `rg -w` for each name returns only its own file.
2. **lib/business-analytics/copy.ts unused copy**
   - `NOT_ENOUGH_HISTORY` (:4), `NO_INTERVAL_REASON` (:5), `RECONCILIATION_FAILED` (:16), `TREATMENT_CONTEXT_NOTE` (:17). `rg -w` returns copy.ts only.
   - Two of them duplicate live literals: "Needs at least two visit dates." appears in lib/business-analytics/visit-metrics.ts, and "These figures do not match the Statements" in figure.ts and reconcile.ts. Deleting is safe; importing the constant there instead is the alternative.
3. **app/(app)/settings/services/ServiceFormControls.tsx `ServiceSubmitButton`**, lines 211-226. `rg -w` returns its own file only. The `useFormStatus` and `Button` imports stay, because `ToggleActiveSubmitButton` at :228-234 still uses them.
4. **lib/booking/queries.ts `getRecurringBreakRules`**, lines 141-153 (read-only query).
   - `rg -w` finds only this file and docs/13_BACKLOG_AND_DECISIONS.md.
   - Also drop the `StudioRecurringBreakRule,` import at :15. Its only other uses are inside this function (:143, :152), so leaving it would fail no-unused-vars.
5. **components/ui/control-base.ts `SURFACE_PRESS`**, line 45. `rg -w` returns its own file only. `cx` and `PRESS_TRANSITION` stay live.

**Next tier, also zero references but left out on purpose:**

- `STAFF_PORTAL_DISABLED_MESSAGE` and `STAFF_PORTAL_MESSAGE_DISABLED_MESSAGE` (lib/booking/client-self-service-policy.ts:94-98): copy for portal-access gating.
- `seatsNoticeMessage` (lib/team-seats/errors.ts:16): copy for team-seat permissions.
- `getActiveProbeLots`, `getTodayRosterForStudio` and `resolveTreatmentParams` (lib/supabase/queries.ts): `lib/supabase/**` triggers the full CI matrix, and probe and treatment code is clinical.
- `timingSafeHashEqual` (lib/portal/tokens.ts) and `sanitizeUrl` (lib/analytics/client-boundary.ts): security and privacy helpers.

**Deliberately not proposed:** the unused subset font objects in app/_fonts/app-fonts.ts (`interCyrillic` and others). Their loader calls still run at module scope, and a subset with the same family name can serve a unicode-range at runtime even though nothing imports the JS export. Removing them could change how glyphs render.
