# Simplification audit, December 2026

Tracking: HON-158 (cleanup batches HON-159 to HON-163).

This is evidence and proposal, never authority. ENGINEERING_STANDARDS.md and
DESIGN.md decide; every finding is rechecked against current main before a
cleanup PR acts on it.

## Question

Can Hone's branches and lines of code be cut by 2-4x through simpler
abstractions, strict types and discriminated unions, without losing a
protection?

Answer: no, not as a repo-wide ratio. The measured ceiling is about 1.2-1.4x
for application code and about 1.2x for tests. A 2x cut exists only in a few
clusters, listed below. Most of the remaining volume is fail-closed payment
checks, clinical save and resume flows, security guards and UI.

## Scope and method

- Audited commit `7ca53e639` (2026-12-07). Unused-code claims rechecked at
  `a661ef9fd`; this archive refreshed at `ae9733e6c`.
- Read-only. Five slices (payments, booking and waitlist, clients and
  settings, calendar and platform, tests and tooling), each mapped by callers
  with `rg`, measured with `wc -l`, and ranked by lines saved times confidence
  over risk tier. A sixth pass measured lint and compiler rules for
  AI-written code.
- Not run: database, browser or build checks. Line counts are measured;
  "after" counts are estimates and say how they were estimated.

## Measurements

| Area | At `7ca53e639` | At `ae9733e6c` | Change |
|---|---|---|---|
| `app/` | 115,872 | 97,942 | -15% |
| `lib/` | 128,773 | 92,901 | -28% |
| `components/` | 28,828 | 24,471 | -15% |
| `tests/` | 497,681 | 460,360 | -7% |

Most of the change since the audit is #2029 (prose comments stripped from app
code) and #2005 (comments stripped from tests), not this audit.

## Findings that survive the refresh

Status is as of `ae9733e6c`. "Kept" means the launch or safety rules in
HON-158 exclude it.

### Correctness

- Full-refund rule. `deriveAppointmentPaymentState` follows the 0187 SQL law
  (refunded >= charged); `refundDisplayState` also waits for the provider's
  refund to settle unless a cumulative full refund is verified. A 240-case
  sweep shows they agree once the provider has settled and differ only while
  a refund is in flight, which is deliberate. Committed as a regression test
  in #2079 (HON-159, merged as `288a0801e`, after the `ae9733e6c` snapshot):
  `tests/lib/billing/refund-state-row-agreement.test.ts` sweeps the 240
  combinations against `deriveAppointmentPaymentState` and `refundDisplayState`.
  The older `refund-money-agreement.test.ts` compares the panel with the
  owner balance instead.

### Unused code (HON-160)

- An unused-export scan at `ee4415d98` found 370 exports whose name appears
  in no file but their own; 45 of them have no test reference either. #2080
  removes 35 of the 45; the other 10 sit in files that open PRs touch.
- Kept: per-studio SMS sender setup (`lib/sms/provisioning*`,
  `lib/sms/provider/*`, about 3.5k lines) and waitlist phone verification
  (`lib/waitlist/mobile-verification*`, profile completion), launch features
  kept under the HON-158 rules whatever their current callers.
- Next, with their tests: superseded session-block actions in
  `block-actions.ts`, `fee-amounts-actions.ts`, the two manual-fee setters,
  the unused Google Calendar selection actions, the unused practitioner
  status model in `b4-invitation-draft.ts`.

### Duplicates worth one owner (HON-163)

| Cluster | Measured | Target shape |
|---|---|---|
| Email `escapeHtml` copies | 17 copies, 13 byte-identical | one escaper, one layout |
| Cancel, reschedule and manage token checks | 3-4 copies, ~530 lines | one `TokenGate` union (T3) |
| Webhook handlers | one ~150-line check sequence repeated 4x | one shared sequence, `BoundCheck` union (T3) |
| Payment cards | session card and fee card duplicate panels, ~1,330 lines | one attempt-state union, exhaustive switch (T3) |
| Dashboard attention | three kind lists, one spelled differently | one `Attention` union and priority table |
| Server-action boilerplate | 56 local result types, 8 owner helpers | `ActionResult<T>`, `requireOwner` that throws |
| Email and SMS send ledger | claim, record and alert written twice | one ledger table |
| Redis heartbeats | 3 modules, 8 client constructions | one heartbeat helper |
| Next-available slot scan | 3 copies | `findNextAvailableDate` |

### Types (HON-162)

`lib/types/database.ts` is hand-written (1,218 lines at `ae9733e6c`), no
Supabase client is typed with it, and the drift check covers 22 of 55 row
types. Generating the types and typing the clients removes most unsafe casts.

### Lint and compiler rules (HON-161)

Counts over `app`, `lib` and `components` at `ae9733e6c`. Raw per-rule,
per-file counts are in [refresh/lint-rule-counts-main.tsv](refresh/lint-rule-counts-main.tsv) and [raw/](raw/).

| Rule | Violations (files) | Plan |
|---|---|---|
| `switch-exhaustiveness-check` (default is not exhaustive) | 45 (36) | error now, fix |
| `no-floating-promises`, `no-misused-promises`, `await-thenable`, `no-unsafe-return`, `only-throw-error` | 2, 26, 1, 2, 1 | error now, fix |
| `no-unnecessary-type-assertion` | 257 (131) | error now, autofix |
| `consistent-type-assertions` (no object-literal casts) | 28 (19) | error now, fix |
| `max-depth: 4` | 21 (10) | error now, fix |
| `no-unsafe-assignment`, `-member-access`, `-argument`, `-call` | 610, 260, 159, 35 | shrink-only baseline |
| `no-non-null-assertion` | 138 (75) | shrink-only baseline |
| `no-unnecessary-condition` | 822 (316) | only after `noUncheckedIndexedAccess` |
| `strict-boolean-expressions` | 3,047 (710) | baseline, `allowNullableString` |
| `complexity: 15`, `max-lines-per-function: 80`, `max-lines: 400` | 446, 451, 105 | shrink-only baseline |
| `no-confusing-void-expression`, `explicit-module-boundary-types`, `no-nested-ternary` | 856, 682, 488 | skip: style noise |

Compiler flags (product code, measured at `7ca53e639`): `noUncheckedIndexedAccess`
404 errors in 94 files; `exactOptionalPropertyTypes` about 225;
`noImplicitOverride`, `noFallthroughCasesInSwitch` and `noImplicitReturns` 0.

Notes: typed linting cost about 6 minutes of CPU over 1,384 files, which lands
on the validate lane. `next lint` is deprecated in Next 15.5, and ESLint bulk
suppressions are a CLI feature, so the baseline step moves the lint script to
the `eslint` CLI. Dependabot #1971 (ESLint 10) must be checked against the
same config.

Order matters: turn on `noUncheckedIndexedAccess` (or baseline it) before
removing conditions that only look unnecessary under today's types.

## What the audit judged worth keeping

- `refundDisplayState`, the `Outstanding` and `Fact` unions, the database
  decision points for charges and webhooks.
- `InvitationViewState` and `ProofStage`, the one public slot engine
  `loadPublicSlotsByDate`.
- `EXPORT_RESOURCE_REGISTRY`, `NAV_ENTRIES`, `MACHINE_CATALOGUE`, the Google
  Calendar sync core and the fake providers.
- Repo-wide security walk guards (direct DML, service-role allowlist, RPC
  grant guard) and `tests/migrations/helpers/migration-state.ts`.
