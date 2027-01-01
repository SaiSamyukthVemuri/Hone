# Practice snapshot: history and definitions

Written 1 January 2027, when the snapshot with money came back.

## What the original showed

The first version (#208, 11 June 2026) stood on the dashboard, for the owner, with a switch for Today, This week and
This month. It had three cards:

| Card | What it showed | Where the number came from |
|---|---|---|
| Appointments | Counts by status | The studio's appointments |
| Service value | Booked (confirmed and finished visits) and Completed | The price on the service menu today. A missing price added nothing, silently |
| Payments | "Collected revenue: Not enabled yet", and counts of test payments | No amount was ever read |

Later changes kept money totals from everyone but the owner (`40596d5187`, `ca31a78365`), joined the cards into one
(`a943d8bdee`) and counted refunds of split card payments (`2ab228312b`). **The original never showed an amount for
collected revenue.** That figure is new here.

## When and why it went

On 22 December 2026, `3dead1562a` took all studio money off the dashboard. The reason recorded there is privacy:
clients can see the practitioner's screen. `c089daabac` made it a design law (`DESIGN.md`, LAW 17) with a test.
The booked and completed amounts moved to the Financials page.

Studio feedback that the dashboard was too busy is a separate reason with its own record. It became LAWS 18 to 20 later
the same day (`26f7b1a97b`), and the remaining tiles went behind "Show overview" on 24 December (`2f40a3f41f`), two days
after the money had gone. It is why the new header button is small and silent.

#2395 once moved the old card to a page under Business (`5bc6fb64ac`, 18 December). That commit moved the card with its
price-menu amounts and payment counts. It added no collected amount, and the same pull request later took the move out.
There was no calculation to reuse. Its choice of an owner-only place under Business is kept.

## The two figures now

Both come from `loadPracticeSnapshot` in `lib/finance/practice-snapshot.ts`, for the owner's own studio only. Nothing is
stored, and there is no second revenue calculation.

**Booked service value** is the price of every confirmed or finished visit that starts in the period.

- Cancelled visits and no-shows are left out. A moved visit counts once, on its new day.
- A confirmed visit uses the rule of Projected revenue (`aheadPrice`): the client's own price on the day of the visit,
  else the service price.
- A finished visit uses the price written down when it was settled or billed, the evidence Analytics uses. If none was
  written down, it uses the rule above and the screen says how many visits that is.
- A visit without one clear price is counted and named, never added as zero.
- A waived visit keeps the price written down for it.

**Collected revenue** is the money received for the visits that start in the period, less every refund.

- It is `netCollected`, the figure the Business overview already shows as "Collected for this week's visits". It comes
  from the Statement (`buildStatement`).
- It counts on the day of the visit, not the day of the payment. So a deposit paid in December for a January visit is
  January's, and it is counted once.
- It includes live cards, cash, e-transfer, other recorded payments, no-show and late cancellation fees, and sales tax.
- A payment in another currency, or one that cannot be classified, is left out and named.
- Hone records no separate tip, so a tip inside a payment is part of it.

## How they differ from figures already in Hone

| Figure | Difference |
|---|---|
| Projected revenue (Business overview) | Confirmed visits still ahead only. The snapshot also has finished visits and the earlier part of the period. For a week in which nothing has started, the two are equal |
| Completed so far (Business overview) and Booked (Financials) | They use today's service menu prices, not the price written down at the visit or the client's own price |
| Collected (Analytics) | It leaves part refunds in and lists them beside the figure. The snapshot takes them off |
| Service value (Analytics) | Finished visits with a written price only. The snapshot adds confirmed visits and uses the price list where nothing was written |

A bill's total includes sales tax when the studio collects tax, and a written settlement price does not. Booked value
therefore includes tax for billed visits in those studios.

## What cannot be read

An amount that was not read has no number and says "Could not be read". A payment currency that is not set says so. An
empty period is a true $0.00.
