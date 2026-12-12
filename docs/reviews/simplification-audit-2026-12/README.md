# Simplification audit, December 2026

This is the evidence record for HON-158. [summary.md](summary.md) is the short version: line counts at both commits,
the findings that still hold mapped to their cleanup issues, and what the audit judged worth keeping. The rest of this
folder is the supporting evidence. It holds the audit as written, the raw lint findings it measured, and a
recheck of every finding against current main. **Evidence and proposal, never authority:** each cleanup PR re-verifies
its own scope against main before it changes code.

## What was audited

| | |
|---|---|
| Audited commit | `7ca53e639` (2026-12-07). Dead-code claims were rechecked at `a661ef9fd`. |
| Refreshed against | `ee4415d98` (origin/main, 2026-12-07). |
| Scope | Application code in `app/`, `lib/` and `components/`, plus tests and tooling. There were five read-only slices: tests/tooling, booking/waitlist, calendar/platform, payments, and clients/settings. |
| Method | Each slice mapped its modules and callers with `rg`. For each big abstraction it asked whether a discriminated union, a table or a deletion would replace it, and measured lines with `wc -l`. The per-slice brief is [raw/slice-brief.md](raw/slice-brief.md). |
| Lint | ESLint was run with typed `strict-type-checked` plus extra rules, and separately untyped with complexity and size rules. `tsc` was run with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. Configs are in [raw/lint-config/](raw/lint-config/). |

## Assumptions and limits

- The audit was read-only. It ran no build, no tests and no database.
- The audit checkout had almost no `node_modules`, so the slice auditors could not run ESLint or the tests. The lint
  runs used a separate install.
- "Dead" meant no importer outside tests, found with `rg`. That is not enough evidence to delete code prepared for a
  launch feature. The refresh traced intended entry points through open PRs, and the operator rule for Twilio and
  waitlist features stands: see *Preserved launch features* below.
- The line estimates and reduction ratios are the auditors' own estimates, not measurements of finished changes.
- No `knip` or `ts-prune` is installed. Unused exports were found by searching for each name, then `rg -w`.

## Original measurements

- Reduction: the audit estimated about **1.2x overall** (498k → about 420k lines). It estimated 2-4x only in
  `tests/eng`, the prose guards and single-file source pins.
- Per-slice reductions: booking/waitlist 1.16-1.3x on 45.5k lines; calendar/platform 1.3-1.4x on 76.9k; payments 1.13x
  for the slice and 1.3x for its core on 25.2k; clients/settings 1.1-1.25x on about 47k.
- Lines, branches, `any` and casts per directory: [raw/metrics.txt](raw/metrics.txt).
- Findings: [raw/audit-summary.md](raw/audit-summary.md) and [raw/findings-tests.md](raw/findings-tests.md).
- Raw ESLint findings, one row per message (file, rule, line, column, severity):
  - [typed, full](raw/eslint-typed-full.tsv): 9,537 messages over 1,384 files;
  - [untyped](raw/eslint-untyped.tsv): 1,784 messages;
  - [typed sample](raw/eslint-typed-sample.tsv): 935 messages over 101 files.

  The largest typed counts are:
  - `strict-boolean-expressions` 3,042
  - `no-unsafe-type-assertion` 1,304
  - `no-confusing-void-expression` 852
  - `no-unnecessary-condition` 828
  - `restrict-template-expressions` 723
  - `explicit-module-boundary-types` 675
  - `no-unsafe-assignment` 610
  - `no-non-null-assertion` 138

  Untyped:
  - `no-nested-ternary` 483
  - `complexity` 453
  - `max-lines-per-function` 453
  - `max-lines` 102
  - `max-params` 74

  The `react-hooks/exhaustive-deps` and `@next/next/no-img-element` rows are artifacts: those configs did not load the
  plugins that existing disable comments name.
- Raw `tsc` output was not kept, because its file paths name a private host. What it showed is recorded in
  [refresh/lint.md](refresh/lint.md).

## What changed on main since the audit

- **#2029 and #2005 stripped comments** from app code and from tests. That alone meets several of the audit's line
  targets (booking F2 and F7, calendar F6 and F10). What remains in those findings is logic, not size.
- **#2021** reduced `tests/eng` from 25.6k to 3.9k lines and fixed the stale cap-01 references.
- **#2033** closed calendar F12 and partly closed F7 (Redis clients went from 8 to 4).
- **Unused exports went up, from 307 to 369.** With the comments gone, exports whose only outside mention was a comment
  now show as unused.

Lint was re-run on `ae9733e6c` with the installed toolchain: eslint 9.39.4, typescript-eslint 8.59.3, TypeScript 5.9.3.
Per-rule counts are in [refresh/lint-rule-counts-main.tsv](refresh/lint-rule-counts-main.tsv), and the analysis is in
[refresh/lint.md](refresh/lint.md). The rule counts barely moved. Turning on `noUncheckedIndexedAccess` gives 409
source errors in 133 files and 5,394 in tests. With the flag on, 88 of the 822 `no-unnecessary-condition` hits become
real guards, so no condition is removed until the flag is enabled or baselined.

The per-finding recheck is in [refresh/booking-calendar.md](refresh/booking-calendar.md) and
[refresh/payments-clients-tests.md](refresh/payments-clients-tests.md). Each row has a status (still applies, partly,
already done, obsolete), the refreshed line count, the real non-test importers, and a preserve flag.

## Preserved launch features

These are not deletion candidates. The audit's two largest "dead" clusters are wired up by open HON-93 work:

- **Waitlist phone verification (Twilio Verify), booking F1a.** #2015 calls it from the waitlist-texts confirmation
  actions, and #2012 uses it for the test-phone verification.
- **The `lib/sms` sender and number provisioning, calendar F1.** #2012's text-messaging settings actions and sender
  picker use it, and #1997 uses the studio sender. `sender-status.ts` is live.
- **Never touched without separate coverage:**
  - 86 unused exports on waitlist, SMS, phone, consent and verification paths;
  - payment refusal checks, owner checks, grant checks and ops-alert names;
  - clinical save/resume (clients F10).

## Cleanup batches

Tracked in Linear under HON-158, in this order:
1. one full-refund rule (HON-159);
2. confirmed unused code (HON-160);
3. lint rules plus a shrink-only baseline and `noUncheckedIndexedAccess` (HON-161);
4. generated database types (HON-162);
5. duplicate helpers, with payment, auth and clinical each in its own PR (HON-163).
