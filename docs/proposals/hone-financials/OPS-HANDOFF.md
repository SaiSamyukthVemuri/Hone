# Hone Financials (Books): integration handoff for Codex OPS

Branch: `local/hone-financials-freshbos`, based on main `4b00287`. Local only: never pushed.
Patches: `patches/*.patch` in the package (`git am` onto main `4b00287`).

## What is in the branch

| Area | Status | Where |
|---|---|---|
| Books page (Overview, Profitability, Expenses, Profit and loss, Budgets, Export for accountant), owner-only, V6 design in Hone components | Working code, typecheck + lint clean. V7.2: run on a local Supabase stack (CLI 2.102.0, all migrations plus the two proposed files) in desktop Chrome and Firefox, iPad and iPhone WebKit, with axe WCAG 2.1 AA and contrast clean. Not run on hosted Supabase or physical devices. | `app/(app)/financials/books/*`, `components/practice-finance/*` |
| V7 additions | Working code: per-studio categories (create, rename, reorder, archive, restore, merge, inline create), split receipts, refundable deposits, receipt inbox and discard, missing-receipt filter, bulk categorize, income outside Hone, monthly budgets and revenue target, eight profitability metrics, drill-down, Notion CSV import with reversible batches, audit log | `lib/practice-finance/{categories,expense,income,budgets,profitability,drill,notion-import}.ts`, `components/practice-finance/*` |
| Appointment facts for profitability | Working code: reads appointments (times, status, practitioner only; never notes or cancellation reasons), treatment entry modes, and no-show/late-cancel fee charges | `repository.ts#readActivity` |
| Expenses: add, edit, remove (void), search, filter, categories, business-use %, recoverable tax, CSV import with duplicate check, CSV download | Working code | `lib/practice-finance/expense.ts`, `expenses-panel.tsx`, `expense-form.tsx` |
| Recurring expenses (rent, insurance, software) with back-fill | Working code; runs when the owner opens Books. A daily cron is a follow-up. | `lib/practice-finance/recurring.ts`, `repository.ts#materializeRecurring` |
| Receipt capture: photo/PDF stored privately with SHA-256, duplicate check, review-before-save | Working code. Automatic reading is OFF (`disabledReceiptReader`). | `lib/practice-finance/receipt-capture.ts`, `actions.ts#uploadReceiptAction` |
| Profit and loss (monthly columns, partial months labelled with their dates, last-year column) | Working code. Revenue comes only from the existing Statement, per visit date in studio time, so any period uses the same dates for revenue and expenses. A month whose visits don't add up to its Statement can only be reported whole; a period that splits it, or reaches a month that couldn't be read, is refused | `lib/practice-finance/revenue.ts`, `profit-and-loss.ts`, `period.ts` |
| Tax | Working code. Tax collected is taken only from Hone's recorded tax columns (`payment_charge_attempts`, `appointment_settlements`, `payment_refunds.reversed_tax_cents`), and only when they cover every collected and refunded cent of a visit. Otherwise the bottom line is labelled "Cash surplus, including any sales tax collected", never "operating profit". Nothing is estimated | `lib/practice-finance/tax.ts`, `repository.ts#readTaxEvidence` |
| Export for accountant (ZIP: export-checks, summary, P&L, expenses, receipts, payments, tax summary) | Working code. Refused, with the reasons shown to the owner, when payments don't match revenue to the cent, a receipt can't be downloaded, revenue or expenses can't be read, a payment is still settling, or the range is over a year. `export-checks.csv` lists every part and what was left out | `lib/practice-finance/accountant-export.ts`, `books/export.zip/route.ts` |
| Database | PROPOSAL, unnumbered, two files in order, each with a rollback | `supabase/proposed/PROVISIONAL_practice_expenses.sql`, `PROVISIONAL_practice_books_v2.sql`, `ROLLBACK_*.sql` |

## Steps for OPS

1. Assign migration numbers to `supabase/proposed/PROVISIONAL_practice_expenses.sql` and then
   `PROVISIONAL_practice_books_v2.sql` (in that order), move them into `supabase/migrations/`, and regenerate
   types (`npm run check:db-types`). They need `studios (created_at, timezone)`, `practitioners (id, studio_id)`
   unique and `is_studio_owner(uuid)`; each file has a preflight block. Rollback: `ROLLBACK_practice_books_v2.sql`
   then `ROLLBACK_practice_expenses.sql`; both refuse while data exists unless
   `hone.books_rollback_confirmed = 'yes'` is set after an export. Receipt files in the bucket are emptied with
   the storage API, not SQL.
2. Port `tests/practice-finance-db/*.local.test.ts` into `tests/db/` on the real harness (they run on a stub of
   the Supabase auth pieces). 21 cases: cross-studio read/write on every table, staff and anon denied,
   idempotent request ids, recurring once per date, void-not-delete, frozen voided rows, append-only audits,
   whole cents, receipt path prefix, categories never deleted and keep their kind, merges permanent, treatment
   income that Hone records refused at the database, split lines must sum, import batches studio-bound and
   reversible, audit actor must be the signed-in practitioner, rollback refuses with data, refunds and foreign
   originals (V7.1), currency changes only with the original kept, and no rows join an undone import.
3. Receipt storage policies are now tested on the pinned Supabase CLI (2.102.0) by
   `tests/practice-finance-db/books-supabase.local.test.ts` (step 17). V7.2 changed them: the owner check casts
   the first folder to uuid only when it is uuid-shaped, so a stray key is a policy denial, not a 400 error.
4. Rebase over #2399 (Outstanding). Expected conflicts: `lib/nav/business-menu.ts`,
   `tests/components/business-menu.test.ts`, `tests/components/business-menu-mounted.test.ts`
   (both add a menu item; keep both). Then set `outstandingHref: "/financials/outstanding"` in
   `repository.ts#loadPracticeFinance` and feed `outstanding` rows (visit date, balance, age only) into
   the export route (today `export-checks.csv` says "Not included" with the reason).
5. Tax (F27-01): Books reads recorded tax itself (`readTaxEvidence`) rather than waiting for Statements.
   Please check its row selection against `readMoneyForAppointments` on a real stack: a mismatch can only
   make tax "not recorded" (the per-visit total must equal the Statement), never wrong. When F27-01 lands in
   Statements, switch Books to that source and drop `readTaxEvidence`. Known limits: no-show and late
   cancellation fees never carry tax columns (0446), and external cash/e-transfer payments have none, so a
   visit with either is reported tax-inclusive. F27-04 (excess on a plain checkout taxed) flows through as
   recorded. `readTaxEvidence` is a new reader of `payment_refunds` and `visit_external_payments`; it is added
   to the reviewed list in `tests/security/split-payments-free-text-stays-private.test.ts` with a test that it
   selects no owner-written text. Treat that as needing your review sign-off.
6. Processing fees: Stripe's fee is not on Hone's payment rows, so fees are entered as an expense
   category (one monthly line from the payout report). If Stripe balance-transaction fees are later
   stored, add them to `processingFeesCents` and drop the manual category, never both.
7. Receipt reading: keep `disabledReceiptReader` until a provider is approved for receipts. The prompt,
   output schema and normalizer are Freshbos's (`lib/vendor/freshbos/receipt-normalize.ts`); a reader
   only has to return the model's raw JSON. Do not send real receipts to an external model without that
   approval.
8. Add a daily cron that calls `materializeRecurring` per studio (the unique key makes reruns safe). Add a
   weekly job that deletes receipt files whose row is `discarded_at` but whose storage object still exists
   (a discard hides the row first, then deletes the file; a failed delete leaves this to retry).
11. `loadPracticeFinance` now reads 24 months of Statements (for year-over-year) in groups of four. Measure it on
   a large studio; if it is slow, cache closed months.
12. Profitability reads appointments since the first loaded month and refuses above 10,000 appointments
   ("too many to analyse"). The refill rule needs `appointments.created_at`; it is in 0010.
9. Revenue is dated by the visit, like Statements and the QuickBooks export (PD-P17-02). If that changes to
   the payment date, change `revenueMonthFromStatement` in the same PR.
10. Run the full unit suite on a non-shallow clone. In this sandbox the only failures were git-history
   tests that need full history (see the package's `evidence/full-suite.txt`).

13. V7.1 schema changes are in the same two proposed files (neither is applied anywhere): expenses and external
   income allow negative refunds with matching tax sign and gain `original_currency` / `original_amount_cents`;
   a trigger keeps the original when a currency changes; import batches gain a required `fingerprint`; a
   trigger refuses rows for an undone batch; `practice_finance_settings.budget_currency` records the budgets'
   currency.
14. Books now reads `studio_tax_settings.registration_number` (latest version, owner client) to decide whether
   tax can be marked recoverable. It reads no other tax column. If the studio-taxes rollout should gate this,
   wire `studioTaxesEnabled` in `readTaxRegistration`; unreadable settings leave the owner's choice in place.
15. Removed `importExpensesAction` (unused by the screens; it inserted with random request ids, so a retry
   duplicated rows). The Notion import (`importBatchAction`) is the only import path. Added
   `reconcileCurrencyAction` (owner, inline check, audited), listed in the permission registry.
16. Profitability now needs `appointments.practitioner_id` for matching (already selected) and treats Statement
   visits whose lines are only `collected_card_fee` / `refunded_card_fee` as fees, not visits.

17. V7.2 local acceptance (loopback only, synthetic data, nothing hosted). From a worktree with the two proposed
   files copied into `supabase/migrations/` under throwaway numbers (we used 9990 and 9991; never commit them):
   `supabase start -x studio,imgproxy,realtime,edge-runtime,logflare,vector,supavisor,postgres-meta` with CLI
   2.102.0 (set `SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io` if ECR is unreachable). Then
   `PF_SUPABASE=1 npx vitest run --config vitest.practice-finance-db.config.ts` (9 cases: schema, owner-only
   RLS on every Books table, audit spoofing, currency guard, receipt read, write, type, size and delete) and
   `npx playwright test -c playwright.books.config.ts` (in `mcr.microsoft.com/playwright:v1.60.0-noble` with
   `--network host` where browsers can't be downloaded). The spec seeds two synthetic studios, CAD (Ontario,
   registered) and USD (California, not registered), and skips itself if the Books tables are absent. It is
   `e2e/books-acceptance.local.ts`, so `browser-e2e` never collects it; once the migrations are numbered, rename
   it to `.spec.ts`, map it to a group in the browser selection and bump the spec count in `docs/00`.
18. V7.2 fix found by that run: `readInbox` selected `practice_expense_receipts.created_at`, which doesn't exist,
   so the real Books page failed to load. It now uses `uploaded_at`. `readTaxRegistration` returns `null` with
   no tax settings rows, so a studio without settings is "not known", never "not registered".
19. V7.2 Notion rule: a supplied Month that isn't a real month (2026-13) is refused with its own message, a Month
   that disagrees with the Date is refused, and an empty Month is allowed.

## Decisions left to Sam

- Whether Books stays a separate Business menu item or merges into `/financials`.
- Default late-cancellation window for the cancellation estimate (48 hours; the owner can switch to 24 or 72).
- Whether Chloe's "Supplies & Equipment" stays an operating category (current) with machines and beds in the
  separate equipment categories, as V7 does to keep equipment out of operating costs.
