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
| Profit and loss (cash basis, monthly, last-year column) | Working code; revenue comes only from the existing Statement | `lib/practice-finance/profit-and-loss.ts`, `revenue.ts` |
| Export for accountant (ZIP: summary, P&L, expenses, receipts, payments, tax summary) | Working code | `lib/practice-finance/accountant-export.ts`, `books/export.zip/route.ts` |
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
   the export route.
5. Tax: `MonthRevenue.taxCollectedCents` is `null` until Statements report tax (QA finding F27-01).
   While null, every screen and the export say revenue includes tax. When F27-01 lands, fill it from the
   same rows the Statement reads; nothing else changes.
6. Processing fees: Stripe's fee is not on Hone's payment rows, so fees are entered as an expense
   category (one monthly line from the payout report). If Stripe balance-transaction fees are later
   stored, add them to `processingFeesCents` and drop the manual category, never both.
7. Receipt reading: keep `disabledReceiptReader` until a provider is approved for receipts. The prompt,
   output schema and normalizer are Freshbos's (`lib/vendor/freshbos/receipt-normalize.ts`); a reader
   only has to return the model's raw JSON. Do not send real receipts to an external model without that
   approval.
8. Add a daily cron that calls `materializeRecurring` per studio (the unique key makes reruns safe).
9. Run the full unit suite on a non-shallow clone. In this sandbox the only failures were git-history
   tests that need full history (see the package's `evidence/full-suite.txt`).

## Decisions left to Sam

- Whether Books stays a separate Business menu item or merges into `/financials`.
- Whether expense categories are fixed (current) or editable per studio.
- Whether partial business use and recoverable-tax flags are shown by default or kept under More options (current).
