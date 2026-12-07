# Lint and strict-flag refresh on main

- **Measured at:** `origin/main` `ae9733e6c` (335 commits after the audit commit `7ca53e639`), 2026-12-07.
- **Worktree:** a throwaway detached worktree, removed afterwards. Read-only: no tracked file was edited and nothing was pushed.
- **Scope:** every count is for `app/`, `lib/` and `components/` (`*.ts`, `*.tsx`), the same scope as the audit, unless a section says otherwise. These are also the only directories `next lint` covers, through its default dirs.
- **Raw outputs:** `<host path>`
  - `main-full.json`: full typed and untyped run
  - `main-subset-unchecked.json`: typed subset run under `noUncheckedIndexedAccess`
  - `main-plain.json`: main's own lint config
  - `tsc.unchecked.out` and `tsc.exactopt.out`: tsc flag runs
  - `main-rules.tsv`: per-rule table

## Tool versions and installs

| Tool | Version |
|---|---|
| eslint | 9.39.4. Supports native suppressions (added in 9.24): `--suppress-all`, `--suppress-rule`, `--prune-suppressions` |
| @typescript-eslint/parser and eslint-plugin | 8.59.3. The `typescript-eslint` meta package is **not** installed. |
| typescript | 5.9.3 |
| eslint-config-next and @next/eslint-plugin-next | 15.5.29 |
| eslint-plugin-react | 7.37.5 |
| eslint-plugin-react-hooks | 5.2.0 |
| eslint-plugin-import | 2.32.0 |
| eslint-plugin-jsx-a11y | 6.10.2 |
| @eslint/js | 9.39.4 |

**`<host path>` cannot be used.**
- It contains only a nested `node_modules` symlink into a stale `.claude/worktrees/pay-currency-824` path.
- Inside it, `npx eslint` resolved a downloaded eslint **10.16.0** and `npx tsc` failed.
- I used a lane install whose `package-lock.json` hash matches main's (`d7cfdcb19401`), linked by symlink.
- That install is identical to the coordinator-designated `<host path>`: same `node_modules/.package-lock.json` hash (`3cc5539f9571`) and the same versions for every package in the table. So no count needs redoing.

**Dependabot #1971 (eslint 9 to 10.16.0)**
- It fails at `npm ci` with `ERESOLVE`, before any lint runs. `eslint-config-next@15.5.29` declares the peer `eslint ^7.23.0 || ^8.0.0 || ^9.0.0`.
- The failing checks are the validate lane and the records pre-flight, both at Install dependencies, plus the browser aggregator. There is no lint signal for v10 yet.
- What is known:
  - `npm run lint` is `next lint`, which Next marks deprecated and removes in Next 16.
  - `next lint` drives ESLint through `loadESLint` and passes eslintrc-era options (`useEslintrc`, `extensions`).
  - The repo's local rules already use `context.sourceCode ?? …` and `sourceCode.getScope`, so they do not depend on the context methods v10 removes.
- **Recommendation:** close or ignore #1971 until the lint runner moves off `next lint` and eslint-config-next allows v10.

## Run cost

The host load average was 15 to 66 during these runs, so treat the absolute times as upper bounds. The ratios between them are the useful part.

| Run | Wall time | Peak RSS |
|---|---|---|
| main's config as-is (`eslint app lib components`, equivalent to `next lint`) | **62 s** | n/a |
| main's config plus a typed subset of 11 rules (one TypeScript program, built from `tsconfig` with `noUncheckedIndexedAccess`) | **242 s** | 3.8 GB |
| main's config plus all of strict-type-checked plus structural rules | **735 s** | 3.9 GB |
| `tsc -p` with `noUncheckedIndexedAccess`, whole repo | 220 s | 3.8 GB |
| `tsc -p` with `exactOptionalPropertyTypes`, whole repo | 178 s | 3.7 GB |

**Typed rules have a cost.**
- Any type-aware rule makes lint build the full TypeScript program. On this host that was about 4 times the cost of today's lint for a small rule set, and 12 times for the full set.
- `next build` lints a second time, because `next.config` has no `eslint` key.
- **Therefore no typed rule belongs in the first PR.** Typed rules need their own job; see the baseline proposal.

## Rule table

Columns:
- **audit:** count at `7ca53e639` (`typedfull.json` or `untyped.json`).
- **main:** count at `ae9733e6c`.
- **fix:** ESLint autofix count, or `s` = suggestions only.
- **T:** the rule needs type information.

Counts barely moved between the two commits. The #2029 comment strip removed comments, not code.

**Removed from the comparison:** the audit's `react-hooks/exhaustive-deps` (23) and `@next/next/no-img-element` (5) are artifacts. Each is a "Definition for rule … was not found" message from an existing disable directive, because the audit configs did not load those plugins. On main, the 3 `exhaustive-deps` hits are real existing warnings.

| rule | audit | main | files | fix | T | class | notes |
|---|---|---|---|---|---|---|---|
| (unused `eslint-disable` directives, `reportUnusedDisableDirectives`) | n/a | **2** | 2 | autofix | | **IMMEDIATE** | Delete stale disables in `lib/booking/studio-wide-availability.ts` (`no-console`) and `lib/notifications/safe-href.ts` (`no-control-regex`). |
| @typescript-eslint/no-unused-vars | 47 | **47** | 33 | s | | **IMMEDIATE** | main already **warns** on all 47. Promote to error and delete the bindings: 39 "defined but never used", 8 "assigned but never used". tsc proves each deletion. |
| @typescript-eslint/consistent-type-assertions (`objectLiteralTypeAssertions: "never"`) | 28 | **28** | 19 | s | | **IMMEDIATE** | Replace `{…} as T` with `const x: T = {…}` or `satisfies T`. Runtime is unchanged and typing gets stricter. Any fallout surfaces as tsc errors. |
| @typescript-eslint/no-invalid-void-type | 9 | **9** | 7 | | | **IMMEDIATE** | `X \| void` becomes `X \| undefined`: 3 sites in the cron reminder route, 2 in client actions, plus `client-form`, `confirm-action-form`, `log-electrolysis-entry-form`, `client-form-submit`. Type-only. |
| @typescript-eslint/no-dynamic-delete | 12 | 12 | 8 | | | BASELINE | The fix is a restructure (rest-destructure or Map), not mechanical. Touches payment code (`visit-payments-core.ts`) and `sentry-scrub.ts`, which is T3. |
| max-depth (4) | 25 | 21 | 10 | | | BASELINE | Refactors; 8 of the sites are in `lib/machines`. |
| max-params (4) | 74 | 76 | 53 | | | BASELINE | Moving to an options object is a signature change across callers. |
| max-lines (400) | 102 | 105 | 105 | | | BASELINE | One hit per file by construction, so a per-file baseline is natural. |
| complexity (15) | 453 | 446 | 325 | | | BASELINE | Direct evidence for the simplification goal: it shrinks as branches collapse into unions or tables. |
| no-nested-ternary | 483 | 488 | 232 | | | BASELINE | Mostly JSX. Ratchet it; do not mass-rewrite. |
| max-lines-per-function (80) | 453 | 451 | 356 | | | SKIP | React components trip it by design, and it duplicates the max-lines and complexity signal. |
| @typescript-eslint/no-non-null-assertion | 138 | 138 | 75 | s | | BASELINE (gated) | Each `!` needs a real guard. Many follow an index access, so fix them **after** `noUncheckedIndexedAccess`. |
| @typescript-eslint/explicit-module-boundary-types | 675 | 682 | 547 | | | SKIP | Annotation noise. Inferred return types are fine and fit the simplicity goal. |
| **Typed: small and correctness-relevant** | | | | | | | |
| no-floating-promises | 3 | 2 | 2 | s | T | IMMEDIATE (fix only) | `app/actions/demo.ts:98`, `app/actions/waitlist.ts:56` |
| await-thenable | 1 | 1 | 1 | | T | IMMEDIATE (fix only) | `app/(app)/calendar/find-time-actions.ts:98`: a non-promise array passed to `Promise.all` |
| only-throw-error | 1 | 1 | 1 | | T | IMMEDIATE (fix only) | `lib/portal/queries.ts:151` |
| prefer-promise-reject-errors | 1 | 1 | 1 | | T | IMMEDIATE (fix only) | `lib/images/remint-controller.ts:61` |
| use-unknown-in-catch-callback-variable | 1 | 1 | 1 | s | T | IMMEDIATE (fix only) | `lib/billing/auto-payment-receipt.ts:133`: payment code, but the change is type-only |
| no-unsafe-return | 2 | 2 | 2 | | T | IMMEDIATE (fix only) | `session-photos.ts:42`, `settings/data/actions.ts:369`: an `any` leaks out |
| no-duplicate-type-constituents | 1 | 1 | 1 | autofix | T | IMMEDIATE (fix only) | `lib/billing/live-charge-reason-allowlist.ts:36` |
| no-useless-default-assignment | 8 | 8 | 6 | autofix | T | IMMEDIATE (fix only) | `= undefined` becomes `?`; mostly `lib/finance/*` reads |
| restrict-plus-operands | 8 | 8 | 7 | | T | IMMEDIATE (fix only) | 3 hide `any` (`treatment-plans-actions:570`, `consent/actions:132`, `services/actions:64`); 1 adds `string \| undefined` (`apilus-3g.ts:63`) |
| no-misused-spread | 11 | 11 | 8 | | T | IMMEDIATE (fix only; check intent) | `[...str]` splits by code point, so it breaks grapheme clusters: combining marks in decomposed names, ZWJ emoji, flags. Matters for initials and search (`profile-avatar.ts`, `name-search.ts`, `practitioner-identity.ts`). **Check intent** at `lib/sms/templates.ts:127` (`withinUnits`): GSM-7/UCS-2 segment budgets count characters or code units, not graphemes, so that spread may be correct there. |
| no-redundant-type-constituents | 15 | 15 | 7 | | T | IMMEDIATE (fix only) | `"a" \| "b" \| string` **silently erases a union**: `visit-payments-core.ts:16`, `link-transition-store.ts:22`, `block-areas.ts` ×3, `point-of-care-memory.ts:62`, `attention-identity.ts:5`, `profile-contract.ts:36`. `lib/types/database.ts:957` is generated, so leave it. Directly serves the discriminated-union goal. |
| unbound-method | 5 | 9 | 5 | | T | BASELINE | Signout flight, heartbeats, the charting provider. Needs a look at each site. |
| return-await | 0 | 4 | 1 | s | T | IMMEDIATE (fix only) | All in `clients/[id]/images/actions.ts`. New since the audit, possibly a rule-version difference. |
| no-unnecessary-type-parameters | 4 | 4 | 3 | s | T | IMMEDIATE (fix only) | |
| no-misused-promises | 25 | 26 | 18 | | T | BASELINE | 25 are async handlers on JSX attributes. Wrap each handler, or set `checksVoidReturn.attributes: false`. |
| switch-exhaustiveness-check (`considerDefaultExhaustiveForUnions: false`) | 45 | 45 | 36 | s | T | BASELINE | 27 report an unmatched `null` or `undefined`, so the discriminant is nullable. DU-relevant; fix per union. |
| no-unnecessary-boolean-literal-compare | 71 | 71 | 46 | autofix | T | BASELINE | Autofixable, but its verdicts change under `noUncheckedIndexedAccess`. Do it after the flag. |
| no-unnecessary-type-conversion | 37 | 39 | 23 | s | T | BASELINE | |
| require-await | 42 | 42 | 18 | s | T | BASELINE | Server actions must stay `async`, so many hits are by design. |
| no-deprecated | 46 | 48 | 42 | | T | BASELINE | 40 are `React.FormEvent`. 2 are Supabase `get/set/remove` cookie methods in `lib/supabase`, which is T3 and full-matrix. |
| no-base-to-string | 52 | 56 | 28 | | T | BASELINE | |
| no-unsafe-call | 35 | 35 | 12 | | T | BASELINE | 18 in `lib/billing` (T3) |
| **Typed: large** | | | | | | | |
| no-unsafe-type-assertion | 1304 | 1296 | 349 | | T | BASELINE | The "`as` hides unparsed DB/JSON" metric. Shrinks as parsers replace casts. |
| no-unsafe-assignment | 610 | 610 | 137 | | T | BASELINE | 90 in one file |
| no-unsafe-member-access | 260 | 260 | 30 | | T | BASELINE | |
| no-unsafe-argument | 158 | 159 | 53 | | T | BASELINE | |
| no-unnecessary-condition | 828 | 822 | 316 | s | T | **GATED: do not act before `noUncheckedIndexedAccess`** | **88 of the 822 disappear with the flag on.** Those guards protect index access today. See the appendix. |
| no-unnecessary-type-assertion | 244 | 257 | 131 | autofix | T | **GATED** | **29 of the 257 disappear with the flag on.** Autofixing now would delete needed narrowing. |
| prefer-nullish-coalescing | 165 | 155 | 88 | s | T | BASELINE (after the flag) | 5 **new** hits appear with the flag on |
| strict-boolean-expressions | 3042 | 3047 | 710 | s | T | SKIP | Too noisy against idiomatic `if (str)` and `cond && <X/>`. Shifts by 40 removed and 54 added under the flag. |
| no-confusing-void-expression | 852 | 856 | 220 | autofix | T | SKIP | Style churn in arrow handlers |
| restrict-template-expressions | 723 | 725 | 251 | | T | SKIP | Mostly numbers in templates. Reconsider only with `allowNumber: true`, which was not measured. |

## Compiler flags (tsc, whole repo, main `ae9733e6c`)

- **Base typecheck.** I did not run a no-flag tsc. The last completed main CI run, `bc9b480f1`, is green, but it is two commits behind the measured HEAD; the CI runs for `ee4415d98` and `ae9733e6c` were still queued. Indirect evidence that the base is clean: the two flag runs share **0** identical `file(line,col) TScode` errors, and an error in the base would appear in both.
- Both flag runs share one lock hold and one total timing. tsc checks app and tests together in a single program, so there is no separate time for each.

| Flag | `app`, `lib`, `components` | tests (`tests/`, `e2e*/`) | Time | Audit, src only |
|---|---|---|---|---|
| `noUncheckedIndexedAccess` | **409 errors in 133 files**. 54 files have 1 error, 107 have ≤3, 120 have ≤5. Top files: `lib/cron/reminder-scan-coordinator.ts` 42, `OnboardingWizard.tsx` 27, `MobileDayTimeline.tsx` 21, `DayColumn.tsx` 19, `whole-session-copy.ts` 12. | **5,394 errors in 754 files**: tests 4,568, e2e 734, e2e-payment 88, e2e-mobile 4 | 220 s | 404 |
| `exactOptionalPropertyTypes` | **231 errors in 116 files**. 66 files have 1 error, 103 have ≤3. Top: `calendar/page.tsx` 14, `records/record-forms.tsx` 11. | **108** (tests 97, e2e 11) | 178 s | 232 |

The `noUncheckedIndexedAccess` codes are TS2532 (2,959) and TS18048 (1,610), both "possibly undefined", plus TS2345/TS2322 at call sites.

**Effect on tests**
- `vitest.config.ts` has no `typecheck` setting, so vitest transpiles without type-checking. Test **runtime** is unaffected by either flag.
- Breakage is limited to `npm run typecheck`, which includes tests because the root tsconfig uses `**/*.ts`. **`next build`** also type-checks with the root `tsconfig.json`.
- **Do not set either flag in the root `tsconfig.json` until the source count reaches 0.** Doing so fails `npm run typecheck` with about 5,800 errors and fails the build.

**Per-file baseline: feasible, in this form**
1. Add `tsconfig.strict-index.json`. It extends the root config, sets `noUncheckedIndexedAccess: true` and `incremental: false`, and `include`s only `next-env.d.ts`, `types/**`, `app/**`, `lib/**` and `components/**`.
   - Tests import source; source never imports tests. So this program contains no test errors. Measured: the audit's run with this include set (`tsc-p-unchecked.out`) reported 0 errors under `tests/` or `e2e/`.
   - A tsconfig whose `include` lists only "clean files" would **not** work: tsc reports diagnostics for every transitively imported file.
2. Add `scripts/strict-flags/check.mjs`. It runs `tsc -p tsconfig.strict-index.json --pretty false`, groups the errors by file, and compares them with `scripts/strict-flags/no-unchecked-index.baseline.json` (file → count). It fails when:
   - a file is not in the baseline but has errors;
   - a file's count goes up;
   - a file's count goes down without the baseline being updated (stale, so the baseline only shrinks).

   This matches the shape of the shrink-only comments baseline #2029 used and later dropped, and the `recorded`/`stale` design of `no-dropped-read-error`.
3. Cost: one extra source-only tsc pass. The audit measured 134 s on this loaded host for the same include set. Run it in CI next to typecheck.
4. Do the 409 source errors first (133 files, 107 of them with ≤3 errors). Then do the tests, with a separate baseline or a mechanical `!`/`?.` sweep. Only then flip the root flag and delete the ratchet.
5. `exactOptionalPropertyTypes` can reuse the same script with a second baseline file. At 231 source errors and 108 test errors it is smaller, but it is lower value. Do it second.
6. **Constraint:** any root `tsconfig.*.json` matches `FULL_MATRIX` in `scripts/classify-changes.mjs`, so that PR runs the full CI matrix. Expect that.

## Tests that pin `eslint.config.mjs` or `tsconfig.json`

Found with `rg -l "eslint.config|tsconfig" tests`:

- **`tests/components/ui05-native-confirm-retirement.test.ts`**. Any new block must respect these pins:
  - The file may contain exactly **one** `ignores: [...]` line, and it must equal `["app/(app)/financials/**"]`. A new block with `ignores:`, or a global-ignores object, turns it red.
  - `...NATIVE_DIALOG_GLOBALS` and `...NATIVE_DIALOG_ERASED_SHADOWS` are each spread exactly twice.
  - `"hone-dialog": nativeDialogPlugin` and `"hone-dialog/no-native-dialog-receiver": "error"` each appear exactly twice.
  - Every product file must resolve `no-restricted-globals` to include `confirm`. A later block that sets `no-restricted-globals`, `no-restricted-properties` or `no-restricted-syntax` for overlapping files **replaces** those options, because flat config does not merge options.
  - So new rules go in a fresh object with only `files` and `rules`, and none of those keys.
- **`tests/app/finance/financials-truth.test.ts`**: reads `tsconfig.json` compiler options for module resolution only. The flags do not affect it.
- **`tests/lib/waitlist/b4-invitation-draft.test.ts`**: pins `baseUrl` undefined and `paths` equal to `["@/*"]` only. The flags do not affect it.
- **`tests/ci/classify-changes.test.ts`**: lists `tsconfig.json` as a full-matrix path.
- **`tests/lint/no-dropped-read-error.test.ts`**: pins the existing `recorded` baseline rule. It is not affected by new blocks.

## Recommended first lint PR (untyped only; no added CI time)

- **Title:** `chore(lint): fail on unused vars, stale disables, object-literal casts and void unions`
- **Config:** one new object appended to `eslint.config.mjs`, with no `ignores` and no `no-restricted-*` keys:

  ```js
  {
    files: ["{app,components,lib}/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-unused-vars": "error",
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "as", objectLiteralTypeAssertions: "never" }],
      "@typescript-eslint/no-invalid-void-type": "error",
    },
  },
  ```

  plus a top-level `{ linterOptions: { reportUnusedDisableDirectives: "error" } }`.
  - A `linterOptions`-only object is not an `ignores` line, so it does not trip the pin.
- **Expected diff:** 47 + 28 + 9 + 2 = **86 sites in 57 unique files**, plus `eslint.config.mjs`.
  - 11 of those files are server actions or routes. Two are payment action files: `appointment-settlement-actions.ts` and `sessions/[sessionId]/payment-actions.ts`. The classifier will probably select the payment lanes.
  - Every edit is a deleted binding or a type annotation. tsc is the proof, and there is no runtime change.
- **Verify:**
  - `npm run lint` must have 0 warnings for these rules; today's lint has 50 warnings.
  - `npm run typecheck`.
  - Run `ui05-native-confirm-retirement.test.ts` and `tests/lint/*`.
  - Use `ci:plan -- --json` for the lane set.
- **Fix-only follow-up PR, with no config change:** the typed correctness hits.
  - floating-promises 2, await-thenable 1, only-throw-error 1, reject-errors 1, unsafe-return 2, restrict-plus-operands 8, misused-spread 11, redundant-type-constituents 14 (skip the generated `database.ts`), useless-default-assignment 8, duplicate-type-constituents 1, return-await 4, unnecessary-type-parameters 4.
  - That is about 57 sites in about 40 files.
  - These fix real defects (grapheme splitting, unions erased by `string`, leaked `any`) without paying for typed lint on every run.
  - Enforcing them afterwards needs the typed lane below.

## Baseline mechanism proposal

**What exists already**
- `no-dropped-read-error`: a per-site `recorded` option in the rule itself, which reports `stale` entries so the record only shrinks. It works under `next lint`, but only for rules the repo writes itself.
- Test-level count ratchets (`tests/components/focus-styling-ratchet.test.ts` with a JSON fixture, and `section-label-adoption`).
- The per-file comment baseline from #2029, since dropped.
- `tests/source-guards/design-guard-scan.ts` does **not** exist on main.

**ESLint native suppressions do not work through today's runner.**
- In 9.39.4, suppressions are applied only in `lib/cli.js`; there is no handling in `lib/eslint/eslint.js`.
- `next lint`, and the lint inside `next build`, use the ESLint class API, so an `eslint-suppressions.json` would be **ignored** and every baselined error would fail CI and the build.
- Suppressions also cover only `error`-severity results.

**Proposal**
1. **Move the lint script to the ESLint CLI:**
   - `"lint": "eslint app components lib"`, which keeps the same dirs as `next lint`;
   - set `eslint: { ignoreDuringBuilds: true }` in `next.config`, because CI's Lint step already gates lint and this also removes a duplicate lint from `next build`.

   `next lint` is deprecated and removed in Next 16, and this is also the prerequisite for ESLint 10.
2. **Turn on BASELINE rules as `error`.** Run `eslint … --suppress-rule <rule>` once to write `eslint-suppressions.json`, which records per-file per-rule counts.
   - The baseline shrinks only, and partial fixes count. Checked in `suppressions-service.js`: when a file/rule count falls below its recorded number (5 to 3, not only 5 to 0), the difference is reported as unused. The CLI then **fails** ("suppressions left that do not occur anymore", exit 2) until the suppressions file is updated with `--prune-suppressions`. A file cannot quietly regress back to its old count.
   - Growth in a file reports every violation of that rule in that file.
   - Add a tiny test that asserts no key in `eslint-suppressions.json` exceeds the copy on the PR's merge base, mirroring #2029's "never raise the target's baseline" check.
3. **Typed rules in a separate job.** Put them in `eslint.typed.config.mjs`, run by its own `lint:typed` CI job in parallel with validate, with its own suppressions file (`--suppressions-location`).
   - It costs about 4 minutes on this host for an 11-rule set, so it must not sit inside validate (target ~10 min).
   - It starts with the IMMEDIATE typed rules at zero and the unsafe-* family baselined.
   - With `reportUnusedDisableDirectives: "error"` in the main config, an inline `eslint-disable` for a typed-only rule would show up as unused in the untyped run. Typed-rule exceptions must therefore go through the typed job's suppressions file, never inline directives.
   - `no-unnecessary-condition` and `no-unnecessary-type-assertion` are added **only after** `noUncheckedIndexedAccess` is on for source. With it off, they mark 117 needed guards as removable.
4. **`noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`** use the tsc per-file ratchet described above. ESLint suppressions cannot express compiler errors.

## Appendix: guards that look unnecessary today but are needed under `noUncheckedIndexedAccess`

**no-unnecessary-condition** (88 sites):
- `app/(app)/calendar/CalendarFindTime.tsx` 36
- `app/(app)/calendar/CalendarMobileDayView.tsx` 131
- `app/(app)/calendar/PractitionerWeek.tsx` 84
- `app/(app)/calendar/[id]/ManualFeeChargeCard.tsx` 163
- `app/(app)/clients/[id]/intake/page.tsx` 163, 194, 209
- `app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view.tsx` 427
- `app/(app)/clients/[id]/sessions/[sessionId]/session-photos.ts` 77
- `app/(app)/dashboard/onboarding/OnboardingWizard.tsx` 263, 351
- `app/(app)/dashboard/setup-state-notice.tsx` 21 ×2, 25 ×2
- `app/(app)/financials/statement/statement-view.tsx` 144 ×2, 153, 156, 160 ×2
- `app/(app)/financials/statements/client-finder.tsx` 40
- `app/(app)/global-search-actions.ts` 447
- `app/(app)/records/page.tsx` 154, 155, 624
- `app/(app)/settings/availability/ScopeField.tsx` 19, 39 ×2
- `app/(app)/settings/profile/GoogleCalendarCard.tsx` 146
- `app/(app)/settings/services/ServiceOrderList.tsx` 98
- `app/(app)/settings/waitlist/page.tsx` 371
- `app/_components/MarkdownLiteBlock.tsx` 109
- `app/_components/PublicPolicyReminderCard.tsx` 111
- `app/_components/marketing/ProductFilm.tsx` 110
- `app/api/google-calendar/oauth/callback/route.ts` 114
- `app/intake/[token]/IntakeConsentForms.tsx` 38, 64
- `components/charting-visit-draft.tsx` 66, 67
- `components/client-form.tsx` 103
- `components/machines/draft-registry.tsx` 22
- `components/machines/machine-first-setup-panel.tsx` 334
- `components/session-payment-prepare-card.tsx` 223
- `lib/analytics/client-boundary.ts` 212
- `lib/billing/cad-amount.ts` 28
- `lib/billing/manual-fee-eligibility.ts` 108
- `lib/billing/manual-fee-percent.ts` 90
- `lib/billing/manual-fee-rule.ts` 22
- `lib/billing/outstanding-balance.ts` 108
- `lib/billing/payment-webhook-reconciliation.ts` 333
- `lib/billing/tax/engine.ts` 213
- `lib/billing/visit-payments-core.ts` 10
- `lib/calendar/appointment-lanes.ts` 56
- `lib/calendar/block-purpose.ts` 24
- `lib/cron/reminder-scan-coordinator.ts` 51
- `lib/dashboard/before-today-previews.ts` 59
- `lib/dashboard/todo-model.ts` 206
- `lib/email/markdown-lite.ts` 55, 63
- `lib/export/decimal-text.ts` 8
- `lib/export/resource-registry.ts` 1998, 2072, 2183, 2279, 2298
- `lib/finance/statement-directory-read.ts` 137
- `lib/finance/statement-read.ts` 129
- `lib/finance/statement.ts` 143
- `lib/machines/legacy-area-shape.ts` 119, 154 ×2
- `lib/machines/machine-queries.ts` 280, 281
- `lib/machines/xcell-route.ts` 31
- `lib/observability/egress-proxy.ts` 40
- `lib/record-keeping/probe-lot-suggestion.ts` 43, 47
- `lib/record-keeping/queries.ts` 208
- `lib/sessions/before-today.ts` 124
- `lib/sessions/last-treatment-loader.ts` 94
- `lib/sessions/mode-bags.ts` 75 ×2, 76 ×2
- `lib/settings/nav.ts` 149, 153
- `lib/waitlist/invitation-offer.ts` 159

**no-unnecessary-type-assertion** (29 sites):
- `app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view.tsx` 429, 430
- `app/admin/ops-alerts/actions.ts` 82
- `components/machines/machine-prior-setup.tsx` 75, 146, 148
- `components/machines/machine-reading-entry.tsx` 287
- `components/use-dialog-keyboard.ts` 69, 70
- `lib/analytics/client-boundary.ts` 158, 160, 208
- `lib/analytics/server.ts` 55
- `lib/appointments/review-link.ts` 64
- `lib/booking/public-slot-range.ts` 180, 181
- `lib/logging/encoded-match.ts` 13, 17 ×2, 19, 31, 42, 43
- `lib/machines/capture-chronology.ts` 143, 144
- `lib/machines/setting-groups.ts` 188
- `lib/machines/validate-submitted-readings.ts` 41
- `lib/waitlist/decline-owner-email.ts` 76
- `lib/waitlist/decline-visibility-read.ts` 52

Eight of the 88 condition sites are in `lib/billing`, which is payment code (T3). Removing those guards could turn an `undefined` from an index into a silent wrong amount.
