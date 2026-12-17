# STUDIO-TAX-01: configured studio taxes, and how the tax is calculated

| Field | Value |
|---|---|
| **Decision** | Studios charge sales tax on their own client revenue using taxes they configure in Hone (named taxes with a rate, a registration number and an effective date), with a snapshot of the tax stored on each sale. Hone calculates the total, and Stripe charges that total. Stripe Tax is not used. |
| **Date** | 2026-12-07 |
| **Decided by** | Sam (operator), relayed by OPS on 2026-12-07. |
| **Status** | PROPOSED in the pull request that adds this record; ACCEPTED when it merges. |
| **Scope of this record** | The calculation rules. The data shape and the order of slices are in the delivery plan held by OPS. |

## Why configured rates and not Stripe Tax

- Cash and e-transfer payments never pass through Stripe, so Hone needs its own tax record either way.
- Studio connected accounts are Express accounts. With Stripe Tax, Hone would have to build the tax settings and registration screens itself.
- For Canada, Stripe Tax needs each client's postal code or province, which Hone does not reliably hold.
- If the Stripe Tax API were down, no taxed charge could be prepared.

## Units

- A rate is stored as an integer number of thousandths of a percent: 13% is `13000`, and QST 9.975% is `9975`. Valid rates are 1 to 30000.
- Money is in integer cents.
- No calculation uses floating point.

## Rules (`lib/billing/tax/engine.ts`, pinned by `tests/lib/billing/tax/engine.test.ts`)

1. **Tax added on top (exclusive).**
   - `subtotal = price − discount`. A discount is applied before tax.
   - Each tax line is `round_half_up(subtotal × rate / 100000)`, rounded separately for each line.
   - `total = subtotal + the sum of the lines`.
2. **Tax included in the price (inclusive).**
   - `subtotal = round_half_up(total × 100000 / (100000 + the sum of the rates))`.
   - The tax that remains (`total − subtotal`) is split across the lines in proportion to their rates. Leftover cents go to the largest remainders, with ties going to the earlier line.
   - The parts therefore always add back to the total exactly.
3. **The pricing mode is applied once**, when a price first becomes a sale. Every later figure is worked out from that sale's own snapshot and never from the current settings. This covers refunds, a part of a split payment, and a reduced bill.
4. **A proportional share** (a refund, or one payment of a split visit) is calculated on running totals.
   - The tax covered so far is `round_half_up(amount refunded so far × sale tax / sale total)`.
   - This step's share is that figure minus what earlier steps already took, spread across the lines in proportion to the tax each line still has, using the same largest-remainder rule.
   - When the refunds reach the sale total, all the tax has been reversed. The tax reversed can never exceed what the sale carried, and the subtotal of a share is never negative.
   - A price reduction of a taxed bill follows this rule from `0461` (HON-236; see 12 December 2026 below). Before `0461`, `0446` refuses one (`tax_reduction_unsupported`).
5. **Which taxes apply.** A tax applies when its period covers the sale's tax date, with both the from and to dates counted, and the item is assigned to it. A date that cannot be read means no tax applies. Choosing which date counts as the tax date is up to the caller.
6. **With no tax lines** the total is exactly the price minus the discount, which is today's behaviour.

## Retries

- The snapshot is written when the charge is prepared, before anything is sent to Stripe.
- The amount Stripe is asked to charge is the attempt's `amount_cents`, which cannot change once prepared.
- The existing idempotency key `hone:<reason>:<attemptId>:v1` is reused on every retry.
- A retry therefore never recalculates the tax and cannot apply it twice.

## 7 December 2026: the fixed HST 13% default is superseded (HON-137)

Sam decided on 7 December 2026 (HON-137) that Hone never picks a tax or a rate for a studio. The Ontario release's fixed default is superseded: migration `0432` stored every studio's tax as `HST` at `13000` and set one pricing mode for the whole studio. The record above is kept as written.

What replaces it (migration `0442`):

- Each studio enters its own named taxes in `studio_taxes`: a label, a rate in thousandths of a percent (1 to 30000) and an effective-from date. Hone seeds none.
- The owner must confirm a rate before it is stored. `create_studio_tax` refuses with `not_confirmed` unless the confirmation is given, and every tax records who confirmed its rate and when (`rate_confirmed_by_practitioner_id`, `rate_confirmed_at`). Hone never applies an unconfirmed rate (Sam, 7 December 2026).
- A tax is never edited in place. Ending it sets its effective-to date once. A rate change or a rename is a new tax.
- A tax whose start date is today or later in the studio's timezone can be withdrawn by the owner (`withdraw_studio_tax`), which deletes it. A tax that started before today, or that a service is pointed at, cannot be withdrawn. Nothing writes the sale tax columns yet, so no sale can reference a withdrawn tax.
- Each service has one choice: no tax configured (no row), exempt, or one named tax added on top of the price (`exclusive`). Tax is always added on top (Sam, 7 December 2026): `0442` refuses an included (`inclusive`) mode in the table and in `set_studio_tax_service_choice`. The engine's inclusive arithmetic below is not reachable from a service choice. Taxes on one service never compound or stack.
- `studio_tax_settings` keeps the registration number, the accountant-confirmed rules and collection on or off. It no longer holds a tax name, a rate or a pricing mode.
- The registration number depends on the studio's payment country (Sam, 7 December 2026). A Canadian studio gives its GST/HST business number (nine digits, `RT`, four digits). A US studio may give a free-text state sales-tax permit of 1 to 50 characters, or nothing. A studio with no payment country cannot save tax settings. A Canadian studio needs its number before collection can be turned on; a US studio does not. If a studio's payment country changes from US to CA after it saved a US permit, turning collection off and recording rules still work and carry the old permit forward with collection off; turning collection on is refused (`settings_missing`) until the owner saves a valid business number.
- Turning collection on stays an operator step for the pilot. There is no owner screen for it.
- Collection can be turned on only when at least one service has a named tax.
- Everything stays behind the `studio_taxes` per-studio rollout, which is off by default.

## 12 December 2026: tax on the single card payment and the settlement form (HON-137, PR 4b)

Sam's decisions of 11 December 2026 (HON-137): checkout shows the breakdown, for example "$80.00 + $8.00 HST = $88.00"; the single card payment is taxed; card and cash collect the same total. Tax activation stays held.

What `0460` and the application change:

- **One computation, written once.** The single card payment is prepared by `create_taxed_session_charge_attempt`, a service-role command. It computes the tax with `studio_sale_tax` (the same function as bills and settlements), then writes the attempt and its `sale_tax_lines` row in one transaction. `amount_cents` is the taxed total, `subtotal_cents` is the owner's final price before tax, and `tax_cents` is the tax, so `0432`'s `subtotal + tax = amount` holds. The refusals match `0446`: `tax_timezone_missing` and `tax_unavailable`.
- **Stripe moves the stored total.** Run charge already sends the attempt's `amount_cents` to Stripe and checks Stripe's amount against it, so an $80 visit at 10% is charged $88.00. A retry reuses the stored amount and never recomputes the tax.
- **Apply first.** Verify 0442 and 0446, then apply and verify 0460 before deploying the checkout change. The prepare action asks `studio_tax_active` (from `0432`, already in production) first. While tax is off, it writes the attempt exactly as before, with no tax columns and no line. While tax is on, it uses the command, and if the command is missing it refuses the charge rather than charging without tax.
- **What the screen shows.** `appointment_sale_tax_rate` (service role) returns the rate and label `studio_sale_tax` would use for the visit. The checkout and the settlement form show the price, the tax and the total. They work out the tax with the same half-up rule (`lib/billing/tax/engine.ts`), and a database test pins that both give the same cents. The figure that is recorded always comes from the database.
- **Settlement form.** A received amount is the money collected, tax included, as `0446` expects. The amount offered by default is the taxed total. The upper limit is the taxed total of the final price. "Still owes" with an adjusted fee records the taxed total of that fee.
- **Change amount.** Cancelling a prepared taxed charge to change its amount gives back the price before tax, so preparing it again does not tax the tax.
- **Refunds.** A single card payment is refunded in full only, and the refund is recorded on the attempt itself, not in `payment_refunds`. A fully refunded attempt therefore reverses exactly its recorded tax by definition, and no reversal row is written. Partial refunds and reductions of a taxed bill are HON-236's.
- **Taxed once, on the server.** The command refuses a visit with a live bill (`visit_billed`): the bill already records the tax, and its card payment is a split payment against the bill. It also refuses a price before tax above a live "still owes" record's own price before tax (`exceeds_owed_balance`), so a request carrying the tax-inclusive balance cannot be taxed a second time. The card form starts from that recorded price before tax.
- **Unchanged.** Split payments carry no tax of their own: their bill carries it. Cancellation and no-show fees stay untaxed.

## 12 December 2026: reversing tax when a taxed bill is reduced (HON-236, migration 0461)

Sam's decisions of 11 December 2026, as built.

- **The owner enters the total refunded, tax included** (option A). For an $80 visit at 10%, billed at $88, a reduction of $11 leaves a bill of $70 + $7 = $77 and records $1 of tax reversed.
- **The breakdown is shown before confirming.** The refund form shows the pre-tax amount, the tax reversed and the total for a price reduction, and the bill it leaves. It is worked out with the engine (`computeRefundReversal`) from the recorded figures, and a database test proves the command records the same cents.
- **The sale is the bill chain's first version**, the one `ensure_visit_bill` taxed. Its recorded total and tax, and so its recorded rate, decide every reversal; the studio's current rate is never read.
- **Rule 4's running totals apply to the reductions of one visit.**
  - A reduction's tax is `round_half_up(total reduced so far × sale tax / sale total)`, less the tax already reversed by earlier reductions that have not failed, kept between 0 and the tax still on the bill.
  - The reduced bill version carries the split: its tax is the sale's tax less the tax reversed, and its pre-tax amount is the rest. It copies the sale's tax settings and tax date, and gets no tax line of its own. The sale's tax line is never edited.
  - The refund records its share in `reversed_tax_cents`. 0432's guard keeps the reversals of one sale within the sale's tax; 0461 makes that guard count every version of the bill as the one sale.
  - A full reduction reverses exactly the recorded tax. The pre-tax amounts reduced never add up to more than the recorded pre-tax amount.
- **A failed card refund restores the bill and its split exactly**: the failed refund's reversal no longer counts, so the restored version's tax is what it was before.
- **A payment reversal does not reverse tax.** The price is unchanged, the bill keeps its tax and its tax line, and `reversed_tax_cents` stays empty. Whether a reversal reopens a balance is `0394`'s rule and is not changed here.
- **Tax is added on top for this release.** A database test proves tax-included pricing cannot be set up.
- **Records first.** Receipts, statements, analytics and the QuickBooks export will read this recorded breakdown later; none of them computes its own.
- `0446`'s `tax_reduction_unsupported` refusal and `visit_bill_supersede`'s taxed-bill refusal are removed. The app keeps its message for `tax_reduction_unsupported` until `0461` is applied.
- Nothing is activated. Tax stays off for every studio, Willow included.
