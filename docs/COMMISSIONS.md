# Commission tracking

What each practitioner has earned, worked out from the payments Hone already records. Hone never pays anyone.

**Off by default.** A studio sees it only when all three are true: the `commissions` rollout includes it, it isn't on
the Solo plan, and its owner set a first commission in Settings > Team > Commissions, which turns it on. It is part of the Studio plan. There is no separate price.

The rollout has no admin page. An operator changes it with the audited commands `set_platform_rollout_mode` and `add_platform_rollout_studio`,
which only the service role may call.

## Where things are

| What | Where |
| --- | --- |
| The one calculator | `lib/commissions/engine.ts` (lines), `rules.ts` (rates), `money.ts` (rounding), `book.ts` (closed statements and corrections) |
| Tables, history guard, access | `supabase/migrations/0620_commission_tracking.sql` |
| The one reader and the owner's commands | `supabase/migrations/0621_commission_commands.sql` |
| Screens | `app/(app)/settings/team/commissions`, `app/(app)/financials/commissions`, `app/(app)/earnings` |
| Made-up test studio | `scripts/ops/commission-test-studio.sql` |

## The screens

- **Set commission:** one form with the practitioner, a percentage, the services and a start date. Set amounts, steps, special rates, an end date and
  the preview are under More conditions, which opens by itself when a rate already uses them. The first commission saved turns tracking on from its start
  date, with monthly periods and earnings kept private from practitioners.
- **Business > Commissions:** one table with what was collected, earned and is still to pay. Dates, filters, services, statements and the download are below it.
- **Mark as paid** on an open period first makes its statement final, then records the payment. If the second step fails, trying again pays the same statement.
- The owner is asked before a new rate changes an amount already earned. A first rate changes none, so it asks nothing.

## Rules

- **No second ledger.** Payments and refunds are read from the tables that already hold them. Only agreements, who did a visit, adjustments,
  final statements and "paid" marks are stored. A line is always the commission after an event less the commission before it.
- **What counts:** money collected for treatments, after discounts and refunds. Not tax, not cancellation or no-show fees, not failed or
  unconfirmed payments. Hone doesn't record tips, so a tip that is part of a recorded amount counts. Stripe and Hone fees aren't deducted.
- **Which rate:** the visit's day decides. A person's own agreement beats the studio's. A new
  version replaces every older one that starts that day or later, and when it ends the rate before it returns. A person can also be put back on
  the studio's rate. Within one agreement a service beats a treatment type, which beats everything else. Two rates for one treatment are refused.
- **The owner** starts with a version that says no commission, made when tracking is turned on. It is an ordinary version, so nobody's pay
  depends on their role.
- **Steps** count one calendar month of money, by the month of the payment. A refund goes back into its payment's month. An agreement with
  steps starts on the 1st and ends on the last day of a month.
  A finalized visit that goes back to review keeps its place in the month until the owner answers. Money still waiting is
  estimated on top of all the money that has arrived.
- **Set amounts** are earned when a visit is finished, or when it is paid. Paid ones never pass the money that came in.
- **Who did the visit:** the owner's answer, or the chart when it names only the person booked. Anything else waits for the owner, because
  practitioners can edit charts. The booking alone is never proof.
- **Final statements never change.** A later refund or change becomes a line in the next open statement. A record that turns unclear never takes
  finalized pay back; it waits for the owner. A balance below zero is carried forward once.
- **Two currencies are never added,** and one person's balance below zero never reduces what the studio still owes someone else.
- **Disputes** change nothing by themselves. The owner adds an adjustment.

## Who sees what

Owners see everything. A practitioner sees only their own lines, and only while the owner allows it. The database gives practitioners no
direct access to any commission table, because the records behind a shared visit can show a colleague's pay. The server works out the whole
studio, so that a person's amounts always equal the owner's, and `own-source.ts` lets only that person's part out. Front desk staff see nothing. Statements and downloads carry no client names.

## What the database checks when a statement is made final

The app sends the lines; `commission_lines_ok` checks each one against the records. It must name a payment, refund, finished visit or
adjustment of that person, once; across one person's statements a payment never earns more than itself (the app's calculator shares a payment between people, the database caps each person); and nothing may have changed since the owner
looked (`source_fingerprint`). A set amount must be the one in the agreement it names. It does not repeat the percentage arithmetic, so a wrong rate inside those limits is the app's tests to catch.

## Known limits

- A card payment for a session that has no visit on the calendar isn't counted. The Commissions page says how many there are and how much.
- The whole studio's visits since the start date are read at once: 1.6 seconds for 20,000 visits. A window is worth adding before a studio gets there.
- Hone doesn't keep the price a visit had on the day, so a percentage of the list price isn't offered.

- An appointment, client or practitioner named in a commission record can't be deleted from the database. Hone archives them and never deletes them, so nothing in the app changes.

## Taking it back

Set the rollout to Off: every screen and link goes, records stay. `supabase/rollbacks/0621` then `0620` remove the tables and refuse while any
commission record exists.
