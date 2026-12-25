# The Stripe key for Hone subscriptions: exact permissions

Hone needs one key of the Hone platform account, only for subscriptions. A restricted key (`rk_live_`, or `rk_test_` in a sandbox) is enough, and Stripe recommends it over a full secret key. Client payments use another key; do not change that one.

Create it at https://dashboard.stripe.com/apikeys, **Create secret key**, custom permissions, starting from none. In the search box type the name in the first column. Everything not listed stays **None**. Leave every Connect permission at None.

Source of the names: https://docs.stripe.com/keys/permissions-reference (read 25 December 2026). "Write" includes "Read".

| Permission | Level | Calls in Hone's code | Why |
|---|---|---|---|
| `checkout_session` | Write | `checkout.sessions.create`, `checkout.sessions.retrieve`, `checkout.sessions.list`, `checkout.sessions.expire` | open the payment page, find it again, close it when an owner accepts another price |
| `subscription` | Write | `subscriptions.retrieve`, `subscriptions.list`, `subscriptions.search`, `subscriptions.update` | plan change, cancel, undo, turn tax on |
| `customer_portal` | Write | `billingPortal.sessions.create`, `billingPortal.configurations.retrieve` | owners change their card |
| `tax_settings` | Write | `tax.settings.retrieve`, `tax.registrations.list`, `tax.registrations.create`, `tax.registrations.update` | price check before every purchase; Admin page "Taxes". Read is enough if nobody uses its buttons |
| `invoice` | Read | `invoices.retrieve`, `invoices.list`, `invoices.createPreview`, `invoicePayments.list` | check what was paid, receipts, renewal emails |
| `customer` | Read | `customers.retrieve` | billing page, tax address and tax ID |
| `plan` | Read | `prices.retrieve` | check the price before a purchase |
| `coupon` | Read | `coupons.retrieve` | check the coupon of an agreed $1 price before its Checkout opens |
| `product` | Read | expanded in `prices.retrieve` | check the product's tax code |
| `tax_rate` | Read | expanded in `invoices.retrieve`, `invoices.list`, `invoices.createPreview` | name the tax in the email |
| `payment_method` | Read | expanded in `customers.retrieve`, `subscriptions.retrieve` | show the last four digits of the card |
| `payment_intent` | Read | `paymentIntents.retrieve` | release a held purchase after its refund |
| `charge` | Read | `refunds.list`, `refunds.retrieve` | release a held purchase after its refund; refunds in Admin's figures |
| `credit_note` | Read | `creditNotes.list` | the tax inside a refund, for Admin's figures |
| `dispute` | Read | `disputes.list`, `disputes.retrieve` | lost and won disputes in Admin's figures |
| `balance` | Read | expanded in `paymentIntents.retrieve` | Stripe's own fee on a payment, for Admin's figures |

Checking the signature of a webhook needs no permission. Hone never creates a refund, a price or a webhook with this key, and with a live key no customer either.

Only in a sandbox, for the one test inbox (`HONE_BILLING_TEST_RECIPIENT`): a purchase on a Stripe test clock, so that a renewal can be shown the same day. Without these rights the purchase works and has no clock, and the log says `billing_test_clock_unavailable`. A live key never needs them.

| Permission | Level | Calls in Hone's code | Why |
|---|---|---|---|
| `customer`, and the one that Stripe shows for test clocks | Write, sandbox only | `customers.create`, `testHelpers.testClocks.create` | the marked test customer and its clock |

Not proven yet: Stripe's page does not say whether an expanded part needs its own permission, and it does not list `GET /v1/payment_intents/{id}`. The table takes the safe reading. The proof is one run with a real `rk_test_` key in the sandbox.

## When a permission is missing

Stripe answers 403 and does nothing. Hone then:
- writes the log line `billing_stripe_key_refused` with the request, without any id;
- records one critical operator alert a day for the webhook, the plan-change job and the email job;
- answers the webhook with 503, so Stripe sends the event again for up to three days;
- opens no Checkout, and tells the buyer that payment is not available.

Add the permission to the same key in Stripe. No redeploy is needed. Then open the webhook in Stripe and resend its failed events.
