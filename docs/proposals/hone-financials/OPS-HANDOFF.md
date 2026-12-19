# Hone Financials (Books): integration handoff for Codex OPS

Branch: `local/hone-financials-freshbos`, based on main `4b00287`. Local only: never pushed.
Patches: `patches/*.patch` in the package (`git am` onto main `4b00287`).

## What is in the branch

| Area | Status | Where |
|---|---|---|
| Books page (Overview, Expenses, Profit and loss, Export for accountant), owner-only | Working code, typecheck + lint clean, mounted in jsdom tests. Not run against a real Supabase stack. | `app/(app)/financials/books/*`, `components/practice-finance/*` |
| Expenses: add, edit, remove (void), search, filter, categories, business-use %, recoverable tax, CSV import with duplicate check, CSV download | Working code | `lib/practice-finance/expense.ts`, `expenses-panel.tsx`, `expense-form.tsx` |
| Recurring expenses (rent, insurance, software) with back-fill | Working code; runs when the owner opens Books. A daily cron is a follow-up. | `lib/practice-finance/recurring.ts`, `repository.ts#materializeRecurring` |
| Receipt capture: photo/PDF stored privately with SHA-256, duplicate check, review-before-save | Working code. Automatic reading is OFF (`disabledReceiptReader`). | `lib/practice-finance/receipt-capture.ts`, `actions.ts#uploadReceiptAction` |
| Profit and loss (monthly columns, partial months labelled with their dates, last-year column) | Working code. Revenue comes only from the existing Statement, per visit date in studio time, so any period uses the same dates for revenue and expenses. A month whose visits don't add up to its Statement can only be reported whole; a period that splits it, or reaches a month that couldn't be read, is refused | `lib/practice-finance/revenue.ts`, `profit-and-loss.ts`, `period.ts` |
| Tax | Working code. Tax collected is taken only from Hone's recorded tax columns (`payment_charge_attempts`, `appointment_settlements`, `payment_refunds.reversed_tax_cents`), and only when they cover every collected and refunded cent of a visit. Otherwise the bottom line is labelled "Cash surplus, including any sales tax collected", never "operating profit". Nothing is estimated | `lib/practice-finance/tax.ts`, `repository.ts#readTaxEvidence` |
| Export for accountant (ZIP: export-checks, summary, P&L, expenses, receipts, payments, tax summary) | Working code. Refused, with the reasons shown to the owner, when payments don't match revenue to the cent, a receipt can't be downloaded, revenue or expenses can't be read, a payment is still settling, or the range is over a year. `export-checks.csv` lists every part and what was left out | `lib/practice-finance/accountant-export.ts`, `books/export.zip/route.ts` |
| Database | PROPOSAL, unnumbered | `supabase/proposed/PROVISIONAL_practice_expenses.sql` |

## Steps for OPS

1. Assign a migration number to `supabase/proposed/PROVISIONAL_practice_expenses.sql`, move it into
   `supabase/migrations/`, and regenerate types (`npm run check:db-types`). It needs `studios`,
   `practitioners (id, studio_id)` unique and `is_studio_owner(uuid)`; the preflight block checks them.
2. Port `tests/practice-finance-db/practice-expenses-isolation.local.test.ts` into `tests/db/` on the real
   harness (it currently runs on a stub of the Supabase auth pieces). 10 cases: cross-studio read/write,
   staff and anon denied, cross-studio practitioner FK, idempotent request id, recurring once per date,
   void-not-delete, frozen voided rows, append-only audit, whole-cent money, receipt path prefix.
   Mutation check done: removing the owner select policy or the recurring unique key fails 3 cases.
3. Confirm `storage.foldername` policy text against the pinned Supabase CLI (the bucket block is
   skipped on the stub harness, so it is untested).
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
8. Add a daily cron that calls `materializeRecurring` per studio (the unique key makes reruns safe).
9. Revenue is dated by the visit, like Statements and the QuickBooks export (PD-P17-02). If that changes to
   the payment date, change `revenueMonthFromStatement` in the same PR.
10. Run the full unit suite on a non-shallow clone. In this sandbox the only failures were git-history
   tests that need full history (see the package's `evidence/full-suite.txt`).

## Decisions left to Sam

- Whether Books stays a separate Business menu item or merges into `/financials`.
- Whether expense categories are fixed (current) or editable per studio.
- Whether partial business use and recoverable-tax flags are shown by default or kept under More options (current).
