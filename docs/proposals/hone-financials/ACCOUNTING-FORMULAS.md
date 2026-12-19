# Hone Books: how each figure is calculated

All money is whole cents in the studio's currency (CAD or USD). Rows in another currency are left out and
never converted. "Tax known" means Hone recorded sales tax on every payment and refund in the period (see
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
| Revenue per treatment hour | Actual | Statement net (minus its tax when known) × 60 ÷ treatment minutes recorded on paid visits |
| Profit (or cash surplus) per billable hour | Actual | Bottom line × 60 ÷ treatment minutes. Equipment and deposits excluded |
| Consumables per appointment | Estimate | Operating parts in categories marked Consumable (default: probes, disposables, gloves, sterilization) ÷ paid visits. Purchases, not measured use |
| Revenue by modality | Actual | Each paid visit once, by its treatment entries: all Thermolysis (MultiPlex included, shown as a sub-amount), all Blend, all Galvanic, more than one mode, or not recorded. Rows add up to Statement net |
| Revenue by practitioner | Actual | Statement net by the visit's practitioner |
| Break-even appointments | Estimate | Fixed = operating − consumables. Per visit = ⌊(Statement net − consumables − processing fees) ÷ paid visits⌋. Break-even = ⌈fixed ÷ per visit⌉, per period and per month for whole months |
| Equipment investment | What-if | Actual purchases listed. The studio's bottom line since the first purchase is shown as the studio's result, not the machine's. Set-aside = chosen % × net revenue since the first purchase; it moves no money |
| Cost of cancellations and no-shows | Estimate | Counts no-shows and cancellations less than the chosen window (default 48 h) before the start. A slot is refilled when a completed visit with the same practitioner, booked after the cancellation, overlaps it. Lost = Σ unfilled slot minutes × (net ÷ treatment minutes) − unfilled slots × average consumables and fees per visit − fees collected, never below zero |

## Accountant export and Notion import

- Export: refused unless payments equal collected and refunds to the cent, every kept receipt downloads,
  no payment is still settling, and revenue is available. Split receipts are one row per part.
- Notion import: every source row gets exactly one outcome (will import, already there, in Hone Statements,
  skipped, needs fixing); the outcomes must add up to the file's total and row count before anything is saved.
  Duplicates: same date, amount and vendor (or receipt name) as a live expense, or an earlier row in the file.
  One import is one batch; undo voids every row in it and nothing else.
