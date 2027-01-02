# Money: what to try

Choose what the change can touch. Synthetic data and provider sandboxes only.

**Amounts**
- An invoice total is not the plan price: tax, a discount and customer credit all change it. Check price, currency, subtotal, discount, tax, total and money received separately, with one amount that has tax and one paid wholly by credit.
- Missing is not zero. Remove the figure and look at the screen, the export and the email.
- Every sum on a page can be redone by hand from what the page shows. A refund or fee appears once.
- Same money, same name and amount in checkout, receipt, statement, Books and export.

**Events from Stripe**
- Send the same event twice, a late one first, and one your check refuses. After a refusal, correct the cause and send it again: exactly one studio, payment or refund results.
- Follow a payment through to its email. A job that can never succeed must not retry for ever.
- Subscriptions, client card payments in Canada and client card payments in the US use different Stripe set-ups. Name which one you tested.

**Refunds and disputes**
- Part refund, then the rest; a refund that fails later; a dispute won, lost and still open; a refund and a dispute on one payment.
- Returned fees never exceed the fee taken.

**Consent and access**
- Nothing is charged before the exact words and amount were accepted and stored. The server refuses a missing or changed acceptance.
- Pressing pay twice charges once. A failed payment keeps the access rules it should.
- A studio with a complimentary or agreed arrangement is unchanged after the job runs.
- With the feature switched off, requests and figures are the same as before the change.

**Where the harnesses are**
- `tests/lib/subscriptions`, `tests/db`, `npm run test:e2e:payment`, `npm run check:stripe-gates`.
- A sandbox run proves what Stripe answered that day. A fake proves only Hone's side.
