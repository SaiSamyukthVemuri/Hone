# Turning Hone subscriptions on: the one runbook

Everything is off today. This page is the order, the checks, the emails, the resend and the way back. It approves nothing: every step marked **YES** needs the owner's own yes at that moment. Never put a key or a secret in chat, Linear, email or a log.

Related pages: [key permissions](STRIPE-KEY-PERMISSIONS.md), [conditions and their state](HON-70-ACTIVATION-CONDITIONS.md), [sandbox test](HON-87-SANDBOX.md), [rehearsal table](SUBSCRIPTION-REHEARSAL.md).

## The switches

| Setting (Vercel, Production) | Opens | Until then |
|---|---|---|
| `HONE_BILLING_RUNTIME_ENABLED` = `true` | webhook, the two jobs, owner billing pages. **No sale.** | webhook answers 404 |
| `HONE_BILLING_ACCEPTANCE_EMAILS` = one address | the first sale, for that address only. It also turns the runtime on. | `/signup` is 404 |
| `HONE_SELF_SERVE_CHECKOUT_ENABLED` = `true` | sale to everybody | |

The key, the webhook secret, the prices and the portal setting open nothing by themselves. One wrong entry in the address list voids the whole list. A Vercel preview never sells. Without the webhook secret nobody can pay. Before the publish day of the Terms, or while the database saves an older version, a live purchase is refused. Tests: `tests/lib/subscriptions/launch-switches.test.ts`, `terms-before-money.test.ts`. A changed setting works only after a redeploy.

## Order, so that no live event is lost

With no subscription there is nothing to miss. So the webhook is made first, the runtime is on and proven second, and the first buyer comes last.

1. **Publish day.** `node scripts/set-policy-publish-day.mjs YYYY-MM-DD` for the day of the release (Toronto time), before the last test run. It sets the pages and 0596 together. `HONE_SMS_SHARED_NUMBER_HOLD_UNTIL` stays empty: its day is a later decision of the owner.
2. **YES: database**, one at a time, in this order: 0597, 0598, 0599, 0600, 0601, 0602, 0603, 0604, 0605, 0606, 0607, 0652, 0666. 0654 may go at any time. The pricing and home pages say that a studio connects Stripe and accepts the 0.5% fee itself. That is true only with 0666, the approved fee wording (`PLATFORM_FEE_WORDING_VERSION` without "draft-") and `HONE_PLATFORM_FEE` = `on` in Production; for US studios also `STRIPE_SECRET_KEY_US`, `STRIPE_WEBHOOK_SECRET_US` and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY_US`. All are one-time settings, none is for one studio.
3. **YES: the application.** This publishes the new Terms and Privacy Policy.
4. **YES: database 0596**, right after the pages are live. Until it is applied, no live purchase is possible.
5. **YES: the email about the new Terms**, the same day. Existing accounts keep 30 days' notice.
6. **YES: Stripe settings** of the next two sections, on the Hone platform account, not a sandbox and not a connected account.
7. **YES: the webhook** (below), left enabled.
8. **YES: two secrets in Vercel**, Production only: `HONE_BILLING_WEBHOOK_SECRET` (`whsec_`) and `HONE_BILLING_STRIPE_SECRET_KEY` (a restricted `rk_live_` key, or `sk_live_`). Check that `HONE_BILLING_ACCOUNT_ID`, `HONE_STRIPE_PRICE_SOLO`, `HONE_STRIPE_PRICE_STUDIO` and `HONE_BILLING_PORTAL_CONFIGURATION` are there, that `HONE_BILLING_TEST_RECIPIENT` is not, that both origins are exactly `https://hone.care`, that `HONE_SELF_SERVE_CHECKOUT_ENABLED` is `false` and the address list is empty.
9. **YES: runtime on**, redeploy. Then the checks "Before the first buyer".
10. **YES: the first buyer.** Put one address in the list, redeploy.
11. Checks "After the first payment". Then empty the list and redeploy. The runtime stays on for good.
12. **YES: public sale**, only when every condition marked "before public sign-up" in HON-70 is closed.

Do not change the two live prices. Their tax setting is "unspecified" and the account default puts tax on top for US dollars; Hone reads both before every purchase and refuses if tax would not go on top (`tests/lib/subscriptions/price-tax-default.test.ts`).

## One command that says what is missing

```
node scripts/launch-readiness.mjs --target production --database <host of the Supabase address> --ask
```

It only reads. Without `--target`, or when the settings belong to another site, it stops before it asks anybody. Without `--database` it leaves the database alone and says so. It prints PASS, FAIL or NOT CONFIGURED for each of fourteen points, then the switches, and never a value. Run it in a terminal with the environment of the site; `--ask` asks for each secret that is not there and hides it. Run it before step 9 and again before step 12. It cannot see what only a person sees: that the webhook secret belongs to this webhook, that a restricted key may write, and in Supabase the hook, the email text, the limits and Attack Protection.

## The webhook

https://dashboard.stripe.com/webhooks, **Create an event destination**. Events from **Your account**. Payload **Snapshot**. API version **2026-04-22.dahlia** (the version pinned in `lib/subscriptions/billing-client.ts`; if it is not offered, stop). Address `https://hone.care/api/billing/webhook`. Exactly these fourteen events:

<!-- webhook-events -->
* `checkout.session.completed`
* `customer.subscription.created`
* `customer.subscription.updated`
* `customer.subscription.deleted`
* `customer.updated`
* `invoice.paid`
* `invoice.payment_failed`
* `invoice.finalization_failed`
* `invoice.upcoming`
* `refund.created`
* `refund.updated`
* `refund.failed`
* `charge.dispute.funds_withdrawn`
* `charge.dispute.funds_reinstated`
<!-- webhook-events -->

Leave every other webhook alone: they belong to client payments.

| Event | What Hone does | Twice, late or out of order |
|---|---|---|
| `invoice.paid` | opens the studio, or records the renewal; owes one receipt | the same event is counted once; a renewal that comes before the first payment is asked for again (503) |
| `invoice.payment_failed` | starts the seven days; owes one warning | the first failure sets the date; after a payment it changes nothing |
| `customer.subscription.updated` | saves a planned end; turns tax on again | reads the subscription from Stripe now, so an old event cannot bring back an old state |
| `customer.subscription.deleted` | ends access for new work | recorded once |
| `customer.updated` | looks at the tax address again | reads the current state; quiet when nothing is wrong |
| `invoice.upcoming` | owes the email before a new tax | one email per tax and renewal, kept by the database |
| `invoice.finalization_failed` | tells the operator; asks the owner for an address if that is the reason | one alert per invoice; quiet once the invoice is finished |
| the three `refund` and two `charge.dispute` events | the money figures of the new Admin pages. A release without those pages answers 200 and does nothing | the figures read the refund or dispute from Stripe again |
| `checkout.session.completed`, `customer.subscription.created` | nothing: 200. The payment is what counts, never the page | the same |

Proof: `tests/lib/subscriptions/nine-webhook-events.test.ts`, `lifecycle-rehearsal.test.ts` (16 stories, both plans; in order, repeated, late, newest first), `tax-watch.test.ts`; on the real database commands `tests/db/subscription-lifecycle-rehearsal.db.test.ts`, `subscription-tax-names-0604.db.test.ts`.

Known and harmless: an old invoice event sent again after a plan change or a restart can store an operator alert although nothing is wrong. The alert text says so.

## Checks before the first buyer

1. The webhook answers. This sends nothing secret:

   ```
   for h in 'x-check: 1' 'stripe-signature: t=1,v1=0'; do curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "$h" https://hone.care/api/billing/webhook; done
   ```

   404 404: runtime off. 400 400: runtime on, both values have the right form. 503 503: webhook secret missing. 400 503: key missing or of the wrong form, or a setting beside it.
2. **YES:** a real live event, with no charge. In Stripe create a customer named "Webhook check" without an email, then change its description. That sends `customer.updated`. In the webhook's list the delivery must show **200**. This proves the signing secret, the account and the key's right to read subscriptions. 400: wrong secret. 503: look at Admin, Ops alerts. Then delete that customer.
3. Vercel logs: `subscription-changes` (every minute) and `subscription-emails` (every five minutes) answer 2xx.
4. Supabase, all read by the owner; see "Owner configuration" in HON-70: the "before user created" hook is off, new accounts are allowed, both sign-in emails show the code, email limits.
5. `https://hone.care/signup` is still 404 before the address is in the list.

## Checks after the first payment

1. Stripe: one subscription, one paid invoice, $49 or $99 plus the tax shown, every webhook delivery 200.
2. Hone: one studio, one owner, the right plan. One receipt, one welcome email. Admin, Ops alerts: nothing, except perhaps one warning that no tax registration exists in that place.
3. In Stripe press **Resend** on the `invoice.paid` event: 200, and nothing new in Hone.
4. The owner cancels and undoes it in Settings, Subscription; Stripe shows the same.

## If an event failed

Stripe repeats a failed live event by itself for up to three days, and promises no order.

* Dashboard: the webhook, the event, **Resend**, up to 15 days after the event.
* Command line, up to 30 days: `stripe events resend <event_id> --webhook-endpoint=<endpoint_id>`.
* Find them: the webhook's page, filter **Failed**.
* Send the oldest first. Any order is safe, and so is sending one twice.
* Never disable the webhook after the first payment. If it is off when Stripe wants to repeat an event, Stripe stops repeating it. If that happened: enable it, then resend everything of that time by hand.
* Older than 30 days: Stripe no longer lists the event. An engineer compares the subscription in Stripe with Hone.

## Who sends which email

One sender for each. Hone's are in `lib/subscriptions/notice-email.ts` (tests `notice-email.test.ts`, `notice-route.test.ts`, `notice-recipients.test.ts`) and `lib/email/send-studio-welcome.ts` (tests `tests/lib/email/studio-welcome-email.test.ts`, `tests/db/welcome-email-claim.db.test.ts`).

| Email | Sender | When | Stripe switch |
|---|---|---|---|
| First payment confirmed | Hone, as the receipt | first `invoice.paid` | "Successful payments" OFF |
| Welcome | Hone | the studio is opened | none |
| Upcoming renewal | Hone | `invoice.upcoming`, seven days before | "Send emails about upcoming renewals" OFF |
| Expiring card | Hone, as a line in the renewal email | when the card ends before that renewal | "Send emails about expiring cards" OFF |
| Payment failed | Hone, then "paused" after seven days | `invoice.payment_failed` | "Send emails when card payments fail" OFF |
| Payment recovered | Hone, as the receipt | `invoice.paid` | none |
| Cancellation | Hone: planned end; ended after non-payment | the owner cancels; Stripe gives up | none |
| New tax | Hone | `invoice.upcoming`, or a new address close to the renewal | none |
| Price change | **by hand** | 30 days before | none |
| Receipt | Hone | every `invoice.paid` | "Send finalized invoices to customers" OFF |

Switches in Stripe:

* https://dashboard.stripe.com/settings/billing/automatic and https://dashboard.stripe.com/revenue_recovery/emails
  * OFF: expiring cards; card payments fail; upcoming renewals; finalized invoices; link to confirm a payment, and its reminders; unpaid invoice reminders; trial reminders.
  * **Upcoming renewal events: 7 days.** This is an event for Hone, not an email. Set by the owner on 25 December 2026; no command can read it.
  * After all retries of a failed payment: **cancel the subscription**. Hone's last email and its Restart button expect this.
* https://dashboard.stripe.com/settings/emails: **Successful payments** OFF. This is for the whole platform account, so first check that nothing else on it relies on the email.
* https://dashboard.stripe.com/settings/billing/portal: billing address ON and tax ID ON (set by the owner on 25 December 2026), invoice history ON, payment methods ON, cancel OFF, plan change OFF.

Open points:

* **Price change is not ready in code, only by hand.** Hone knows exactly one price for each plan. If `HONE_STRIPE_PRICE_SOLO` or `HONE_STRIPE_PRICE_STUDIO` is changed while subscriptions exist, renewals on the old price are refused with an operator alert. So: never change these two after the first subscription without an engineering change. The 30 days' email is written, approved by the owner, sent by hand to every subscriber and recorded. The Terms promise it.

## Closing sales and going back

1. Empty `HONE_BILLING_ACCEPTANCE_EMAILS`, set `HONE_SELF_SERVE_CHECKOUT_ENABLED` to `false`, redeploy. `/signup` must answer 404. Faster, without a deploy: archive both products in Stripe.
2. A payment page that was already open can be paid for up to 31 minutes. Look in Stripe after that.
3. **Before the first payment** the runtime may be set to `false` too. First cancel every planned tax start in Admin, Taxes. Then all is as before.
4. **After the first payment** leave the runtime, the webhook, its secret and the key alone, and never go back to a version without billing: Stripe would go on charging and Hone would not know. Correct forward.
5. Never by hand in Stripe for a Hone subscription: an invoice, a plan change, a credit, automatic tax off.
6. 0596 is not undone after somebody has agreed to the new Terms.
7. A payment on hold is settled in Admin, Subscriptions.
