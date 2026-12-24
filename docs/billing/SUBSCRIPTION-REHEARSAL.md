# Subscription lifecycle rehearsal

One made-up owner walks through each story below on Solo and on Studio, using Hone's own signup and settings actions, billing webhook and email job. Stripe and the mail provider are fakes inside the test. Any connection that would leave the machine is refused, so no Stripe account, key or network is needed.

## Run it

| Command | What it uses | Time |
| --- | --- | --- |
| `npx vitest run tests/lib/subscriptions/lifecycle-rehearsal.test.ts` | A model of the subscription tables in memory | A few seconds |
| `npm run test:db -- tests/db/subscription-lifecycle-rehearsal.db.test.ts` | The real migrations on your own local database (see [local-db-testing.md](../engineering/local-db-testing.md)) | Runs in CI's database lane |

The in-memory run is quick feedback. The database run is the proof: it uses the shipped commands and locks, and fails if the model and the database disagree.

Only the database run proves that new bookings are open or closed, by trying a real booking in the studio. The in-memory run has no booking lock and does not check that column.

## What every story must end with

- One studio, however many times the owner pressed Pay or Stripe sent the news.
- The listed charges and no other. A repeated Stripe request with the same key is answered from the first one, as Stripe does.
- The plan's price and the tax on it in every charge, receipt and unpaid notice. Every story runs once with 13% tax and once in a place without sales tax.
- One receipt for each charge, also when a credit paid all of it, matched by invoice number, one welcome email, and one signup email to the operator.
- The listed owner emails and no other, the right plan and status, and new bookings open or closed as listed.
- No operator alert.

"First plan" is the plan bought. "Other plan" is the one changed to: Studio for a Solo buyer, Solo for a Studio buyer.

| Scenario | What happens | Charges | Owner emails, besides one welcome and one receipt per charge | Ends as | New bookings |
| --- | --- | --- | --- | --- | --- |
| First purchase | signs up and pays | 1: first plan | none | active | yes |
| Pay pressed twice | presses Pay twice, returns, and pays | 1: first plan | none | active | yes |
| Renewal | signs up and pays, renews | 2: first plan, first plan | none | active | yes |
| Renewals paid from credit | signs up and pays, gets a month of credit, renews, gets $10 of credit, renews | 3: first plan, first plan (all from credit), first plan ($10 from credit) | none | active | yes |
| Failed renewal | signs up and pays, renewal is declined, is declined again | 1: first plan | payment failed | past_due | yes |
| Failed renewal, unpaid for a week | signs up and pays, renewal is declined, seven days pass, is declined again | 1: first plan | payment failed, bookings paused | paused | no |
| Recovery in the first week | signs up and pays, renewal is declined, card is fixed | 2: first plan, first plan | payment failed | active | yes |
| Recovery after the pause | signs up and pays, renewal is declined, seven days pass, card is fixed | 2: first plan, first plan | payment failed, bookings paused | active | yes |
| Plan change | signs up and pays, changes plan, renews | 2: first plan, other plan | none | active | yes |
| Cancellation scheduled | signs up and pays, cancels | 1: first plan | cancellation scheduled | canceling | yes |
| Cancellation undone | signs up and pays, cancels, undoes the cancellation, renews | 2: first plan, first plan | cancellation scheduled | active | yes |
| Cancellation completed | signs up and pays, cancels, paid period ends | 1: first plan | cancellation scheduled | canceled | no |
| Stripe gives up | signs up and pays, renewal is declined, is declined again, Stripe gives up | 1: first plan | payment failed, subscription canceled | canceled | no |
| Coming back after a cancellation | signs up and pays, cancels, paid period ends, comes back and pays, renews | 3: first plan, first plan, first plan | cancellation scheduled | active | yes |
| Coming back after non-payment | signs up and pays, renewal is declined, Stripe gives up, comes back and pays | 2: first plan, first plan | payment failed, subscription canceled | active | yes |
| A whole subscription life | signs up and pays, renews, renewal is declined, seven days pass, card is fixed, changes plan, renews, cancels, undoes the cancellation, cancels, paid period ends, comes back and pays, renews | 6: first plan, first plan, first plan, other plan, other plan, other plan | payment failed, bookings paused, cancellation scheduled, cancellation scheduled | active | yes |

## How Stripe's events arrive

- **in order**: Each event arrives once, as it happens.
- **repeated**: Each event arrives twice at the same moment, the owner presses each button twice, and every job runs twice.
- **delayed**: Events, the first purchase's included, wait until the owner next acts in Hone, a week passes or the story ends, then arrive oldest first.
- **out of order**: Events, the first purchase's included, wait until the owner next acts in Hone, a week passes or the story ends, then arrive newest first.

An owner needs a studio to act in Hone, so before a plan change or a cancellation the purchase has always arrived. Where a renewal follows the purchase directly, out of order brings the renewal's news before the first payment. Hone must refuse a renewal's news until the studio exists and lose none of it.

A refused event is sent again, as Stripe does. In the two late deliveries a "payment failed" email is not sent when the card was fixed, or the subscription ended, before the news arrived. The database run uses "repeated" without tax and "out of order" with tax.

Each story is then followed by every old event being sent once more. Nothing may change, and no operator alert may be stored except the known false ones below. Both runs check the exact list.

One more story has its own test in both runs: a first payment that Hone refused because its own price setting was wrong. The setting is corrected, Stripe sends the same event again, and the owner ends with one studio, one charge, one receipt and one welcome email.

## Known defect: false operator alarms

After "Plan change", "Coming back after a cancellation", "Coming back after non-payment", "A whole subscription life", sending an old, already handled invoice event again stores a critical operator alert that a paid invoice was refused or not applied. The owner is not affected, and the alert is false. The refused-invoice alert suggests cancelling and refunding, so check that the invoice really is missing in Hone before acting on one. The rehearsal holds this as tests that are expected to fail (`FALSE_ALARM_ON_OLD_EVENTS` in `tests/lib/subscriptions/rehearsal/scenarios.ts`). When the defect is fixed those tests turn red, and the names come off the list. The in-memory run shows the defect; the database run expects the same alerts, so it confirms the defect on the real commands or fails.

## Not covered here

Real Stripe behaviour, including its own retry timing (`tests/db/billing-test-clock.db.test.ts` does that, on request, with a Stripe test key), held purchases, a second studio for the same owner, voided invoices, and email that the provider refuses. Those have their own tests in `tests/db` and `tests/lib/subscriptions`.
