# Reuse register: Hone Financials (Books)

Upstream: wesbos/freshbos @ 80e65030bbfa26f36030f5687bbed747009303db (MIT). Hone base: main 4b00287.

## Reused verbatim from Freshbos (5 files, 696 lines)

- `components/practice-finance/vendor/decimal-input.tsx` (164 lines)
- `lib/vendor/freshbos/LICENSE` (21 lines)
- `lib/vendor/freshbos/csv.ts` (125 lines)
- `lib/vendor/freshbos/file-storage.ts` (96 lines)
- `lib/vendor/freshbos/money.ts` (290 lines)

## Reused from Freshbos (verbatim excerpt or path-only change) (7 files, 1090 lines)

- `lib/vendor/freshbos/business-minor.ts` (18 lines)
- `lib/vendor/freshbos/expense-duplicates.ts` (437 lines)
- `lib/vendor/freshbos/export-range.ts` (71 lines)
- `lib/vendor/freshbos/receipt-normalize.ts` (110 lines)
- `lib/vendor/freshbos/schedule.ts` (140 lines)
- `tests/lib/vendor/freshbos/expense-duplicates.test.ts` (161 lines)
- `tests/lib/vendor/freshbos/money.test.ts` (153 lines)

## Adapted from Freshbos (1 files, 53 lines)

- `components/practice-finance/vendor/camera-capture.tsx` (53 lines)

## New, written for Hone (49 files, 3926 lines)

- `app/(app)/financials/books/actions.ts` (120 lines)
- `app/(app)/financials/books/books-client.tsx` (45 lines)
- `app/(app)/financials/books/export.zip/route.ts` (88 lines)
- `app/(app)/financials/books/page.tsx` (31 lines)
- `components/practice-finance/api.ts` (22 lines)
- `components/practice-finance/bits.tsx` (87 lines)
- `components/practice-finance/expense-form.tsx` (219 lines)
- `components/practice-finance/expenses-panel.tsx` (239 lines)
- `components/practice-finance/export-panel.tsx` (55 lines)
- `components/practice-finance/overview-panel.tsx` (125 lines)
- `components/practice-finance/period-refused.tsx` (16 lines)
- `components/practice-finance/practice-finance-app.tsx` (87 lines)
- `components/practice-finance/profit-loss-panel.tsx` (85 lines)
- `docs/proposals/hone-financials/LICENCE-REVIEW.md` (13 lines)
- `docs/proposals/hone-financials/OPS-HANDOFF.md` (62 lines)
- `docs/proposals/hone-financials/REUSE-REGISTER.md` (0 lines)
- `lib/practice-finance/accountant-export.ts` (170 lines)
- `lib/practice-finance/categories.ts` (47 lines)
- `lib/practice-finance/data.ts` (21 lines)
- `lib/practice-finance/duplicates.ts` (47 lines)
- `lib/practice-finance/expense.ts` (133 lines)
- `lib/practice-finance/format.ts` (38 lines)
- `lib/practice-finance/overview.ts` (62 lines)
- `lib/practice-finance/period.ts` (74 lines)
- `lib/practice-finance/profit-and-loss.ts` (104 lines)
- `lib/practice-finance/receipt-capture.ts` (83 lines)
- `lib/practice-finance/recurring.ts` (66 lines)
- `lib/practice-finance/repository.ts` (209 lines)
- `lib/practice-finance/revenue.ts` (191 lines)
- `lib/practice-finance/tax.ts` (53 lines)
- `lib/vendor/freshbos/UPSTREAM.md` (27 lines)
- `preview/financials/.gitignore` (1 lines)
- `preview/financials/index.html` (12 lines)
- `preview/financials/inline.mjs` (16 lines)
- `preview/financials/main.tsx` (50 lines)
- `preview/financials/memory-api.ts` (87 lines)
- `preview/financials/preview.css` (5 lines)
- `preview/financials/synthetic.ts` (160 lines)
- `preview/financials/vite.config.mjs` (16 lines)
- `supabase/proposed/PROVISIONAL_practice_expenses.sql` (195 lines)
- `tests/components/practice-finance-app.test.ts` (155 lines)
- `tests/lib/practice-finance/expense.test.ts` (49 lines)
- `tests/lib/practice-finance/fixtures.ts` (13 lines)
- `tests/lib/practice-finance/recurring-receipts-export.test.ts` (150 lines)
- `tests/lib/practice-finance/revenue-and-pnl.test.ts` (184 lines)
- `tests/lib/practice-finance/tax.test.ts` (47 lines)
- `tests/practice-finance-db/practice-expenses-isolation.local.test.ts` (123 lines)
- `tests/practice-finance-db/stub-schema.sql` (31 lines)
- `vitest.practice-finance-db.config.ts` (13 lines)

## Existing Hone file, edited (6 files, 2592 lines)

- `lib/nav/business-menu.ts` (13 lines)
- `lib/search/navigation-registry.ts` (1067 lines)
- `tests/components/business-menu-mounted.test.ts` (137 lines)
- `tests/components/business-menu.test.ts` (60 lines)
- `tests/security/permission-coverage.registry.ts` (1188 lines)
- `tests/security/split-payments-free-text-stays-private.test.ts` (127 lines)

## Freshbos parts deliberately not reused

- `src/client/pages/expenses.tsx` (6,000 lines) and `reports.tsx`: tied to TanStack Router, Freshbos `apiSend`, its 97-table SQLite schema and its CSS. Their flows (receipt-first form, duplicate dialog, import preview, P&L compare) were rebuilt as small Hone components that call the reused logic.
- `src/server/repositories/reports.ts` (4,651 lines): in-memory JS over the whole SQLite database with a float `toMinor`. Hone revenue must come from its own Statement, so only the rules were carried over (cost = amount less recoverable tax, never count a row twice, monthly buckets, compare periods).
- Schema (`src/db/schema.ts`): decimal-text money and FreshBooks-shaped tax slots. Replaced by bigint cents, studio_id on every row and owner-only RLS.
- Provider layer for receipt scanning (TanStack AI, Workers AI), Plaid/SimpleFIN bank feeds, Stripe Checkout code, the PDF engine and the Noto Sans font (SIL OFL): not applicable or out of scope for this brief.
