# Hone Books: how each figure is calculated

All money is whole cents in the studio's currency, taken from the studio's payment settings (there is no
Books currency setting). A bare `$97.61` or `97.61` is the studio's currency; `CA$`, `C$`, `CAD`, `US$` and
`USD` (and €, £, A$, MX$) are kept as written. Nothing is ever converted at a rate: a foreign purchase is
recorded at the amount the bank charged in the studio's currency, with the receipt's amount and currency kept
beside it. If any live record, repeating expense or budget is stored in another currency (for example after
the studio's settings change), every report pauses and lists those records until their studio-currency amount
is entered; the export refuses the same way. Refunds are negative amounts with negative tax, so they lower the
category they belong to. Tax treatment comes from the studio's country and its tax registration (Canadian
studios with a GST/HST number can mark tax recoverable; US sales tax is part of the cost), never from the
currency. "Tax known" means Hone recorded sales tax on every payment and refund in the period (see
`lib/practice-finance/tax.ts`). Every figure below is labelled in the app as Actual, Estimate or What-if.

## Revenue and the bottom line (`profit-and-loss.ts`)

| Figure | Formula |
|---|---|
| Collected for treatments | Sum of Hone Statement payments for visits dated in the period (visit date, studio time), before refunds |
| Refunds | Full card refunds + partial refunds on those visits |
| Statement net | Collected − refunds |
| Income outside Hone | Sum of owner-entered or imported income in the period, never treatment income on or after the studio's Hone start date |
| Tax collected | Known: Statement tax + tax on income outside Hone. Unknown: not shown, nothing subtracted |
| Net revenue | Statement net + income outside Hone − tax collected (when known) |
| Operating expenses | Sum of each operating part: (part amount − recoverable tax) × business-use %, split parts rounded so they add back to the receipt |
| Processing fees | The "Payment processing fees" category, on its own line |
| Bottom line | Net revenue − operating expenses − processing fees. Called "Estimated operating profit" when tax is known, otherwise "Cash surplus, including any sales tax collected" |
| Margin | Bottom line ÷ net revenue |
| Equipment bought | Equipment-category parts. Not in operating expenses; your accountant decides depreciation |
| Refundable deposits | Deposit-category parts at business share. Not an expense |
| Tax paid on purchases | Recoverable tax × business-use %, summed |

A period that splits a month whose visits don't add up to its Statement, or that reaches a month that
couldn't be read, is refused, never shown as zero.

## Overview (`overview.ts`, `budgets.ts`)

- Change vs. previous period: (this − previous) ÷ |previous|, only when both periods use the same bottom-line basis.
- Year over year: the same dates one year earlier, on the same basis.
- Spending by category: operating parts plus processing fees, largest first.
- Budget status: spent ÷ (monthly limit × whole months). Under 80% On track (green), 80% to 100% Near limit
  (yellow), over 100% Over budget (red). Shown only for whole months. Merged categories roll into their target.
- Revenue target: net revenue ÷ (monthly target × whole months).

## Electrolysis profitability (`profitability.ts`)

| Metric | Basis | Formula |
|---|---|---|
| Revenue per treatment hour | Actual | Treatment net (Statement net, minus its tax when known, minus cancellation and no-show fees) × 60 ÷ treatment minutes recorded on paid visits. A visit is a paid visit when the studio kept money for its treatment, so a waived visit, a visit refunded in full and a completed visit with no payment yet are left out. Fee-only Statement entries are not visits and carry no minutes |
| Profit (or cash surplus) per billable hour | Actual | Bottom line × 60 ÷ treatment minutes. Equipment and deposits excluded |
| Consumables per appointment | Estimate | Operating parts in categories marked Consumable (default: probes, disposables, gloves, sterilization) ÷ paid visits. Purchases, not measured use |
| Revenue by modality | Actual | Each paid visit once, by its treatment entries: all Thermolysis (MultiPlex included, shown as a sub-amount), all Blend, all Galvanic, more than one mode, or not recorded. Rows add up to Statement net |
| Revenue by practitioner | Actual | Statement net by the visit's practitioner |
| Break-even appointments | Estimate | Fixed = operating − consumables. Per visit = ⌊(Statement net − consumables − processing fees) ÷ paid visits⌋. Break-even = ⌈fixed ÷ per visit⌉, per period and per month for whole months |
| Equipment investment | What-if | Actual purchases listed. The studio's bottom line since the first purchase is shown as the studio's result, not the machine's. Set-aside = chosen % × net revenue since the first purchase; it moves no money |
| Cost of cancellations and no-shows | Estimate | Counts no-shows and cancellations less than the chosen window (default 48 h) before the start. For each, per practitioner id: booked minutes are the slot minus minutes already counted for an overlapping cancelled booking; recovered minutes are the part covered by completed visits with the same practitioner id booked after the cancellation (after the start, for a no-show), each replacement minute counted once. A ten-minute visit inside a cancelled hour recovers ten minutes. Lost = unrecovered minutes × (treatment net − consumables − processing fees) ÷ treatment minutes − fees collected on those bookings, never below zero. Fees come from Statements (after refunds) and are compared with the fee charges; a difference is shown |

## Overview money in

Treatment income, cancellation and no-show fees (both from Statements) and income recorded outside Hone are
separate lines. Average per paid visit = treatment net ÷ paid visits, with fees left out of both.

## Overview comparisons

A finished period is compared with the period before it. A period still running is compared up to today only, with
the same number of days from the start of the period before (this quarter with last quarter, this year with last
year), for money in, spending and the result alike. The page names both sets of dates.

## Accountant export and Notion import

- Export: refused unless payments equal collected and refunds to the cent, every kept receipt downloads,
  no payment is still settling, and revenue is available. Split receipts are one row per part.
- Notion import: every source row gets exactly one outcome (will import, already there, in Hone Statements,
  skipped, needs fixing); the outcomes must add up to the file's total and row count before anything is saved.
  Duplicates: same date, amount and vendor (or receipt name) as a live expense, or an earlier row in the file.
  One import is one batch; undo voids every row in it and nothing else.
- Willow's Notion columns are recognised: Name, Date, Month (optional; when given it must be a real month, such as January 2026, Jan 2026 or 2026-01, and agree with Date, or the row is refused), Total Cost and Expense
  Categories (expenses), Total Amount and Income Categories (income), Invoice (kept as the receipt reference).
  A row in another currency waits for the bank amount ("Needs bank amount") and is listed separately, so
  totals never mix currencies. A retried import must carry the same rows (a fingerprint is stored with the
  batch), and nothing can be added to a batch after it is undone.
