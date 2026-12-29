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

1. **Publish day.** `node scripts/set-policy-publish-day.mjs YYYY-MM-DD` for the day of the release (Toronto time). It is the one place for the day: it sets the pages, 0596 and the schema snapshot together. The full test run is made with a real day, never with the draft. If the day changes afterwards, run the command again, commit, and check `node scripts/set-policy-publish-day.mjs --same-as <tested commit>`: `SAME` means that only the day differs, so the full run still counts. On the new commit the required CI, the unit tests of the days and one sandbox purchase run again, and the package says which run belongs to which commit. Any other difference needs a new full run. `CORRECTED_DAY` in `lib/legal/policy-dates.ts` is the day on which the corrected pages went live. It is set by hand, may be the same day, and `--same-as` allows it to change too. `HONE_SMS_SHARED_NUMBER_HOLD_UNTIL` stays empty: its day is a later decision of the owner.
2. **YES: database**, one at a time, in this order: 0597, 0598, 0599, 0600, 0601, 0602, 0603, 0604, 0605, 0606, 0607, 0652, 0656, 0666, 0668, 0669. 0654 may go at any time. A studio can accept the 0.5% fee only with 0666, the approved fee wording (`PLATFORM_FEE_WORDING_VERSION` without "draft-") and `HONE_PLATFORM_FEE` = `on` in Production; for US studios also `STRIPE_SECRET_KEY_US`, `STRIPE_WEBHOOK_SECRET_US` and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY_US`. All are one-time settings, none is for one studio.
   **STOP, the correction first.** Directly before the merge: `git fetch origin`, then `node scripts/set-policy-publish-day.mjs --before-merge`. It must answer `ok`. Then open hone.care/privacy and hone.care/terms and see the day of the correction there. The command reads `main`, not the live site.
   **STOP, before step 3.** Right before the deployment run `scripts/ops/platform-fee-refusal-stop.sql`. It reads only and prints counts. If it answers `STOP`, or does not answer, do not deploy: see "Studios that would be refused card payments".
3. **YES: the application.** This publishes the new Terms and Privacy Policy. Only after the stop above answered `GO`, and only when these sentences are true or taken out:
   * **Cookie consent goes live before this release, as a release of its own, never together with it.** Untrue without it: Privacy 7.1 (PostHog, Vercel and browser speed measurements "if you accept analytics", "It stays off until you accept it", server events that name no person or studio and no type of treatment, nothing from booking pages, "Changing your choice"), "Your cookie choice" in Privacy 3 and 7, and "if you accept analytics" beside Vercel and PostHog in Privacy 6 and Terms 7. Also "Analytics stays off until you accept it" in both letters of the Terms notice email. Only if consent is not live on the day, take the prepared commit "docs(privacy): the measuring words of today", and take it out again with the consent release.
   * **Texting: nothing to wait for.** Terms 2, Privacy 4 and 6 and the notice email say that texts are offered where they are available for the studio. That is true before and after new studios can text, and also for studios in Canada that share a number. They promise no number and no day.
   * **The 0.5% fee: nothing to wait for.** The Terms and the pricing and home pages say from when it applies: only after Hone asks the owner and the owner accepts. Until `HONE_PLATFORM_FEE` is `on` nobody is asked and nobody pays.
4. **YES: database 0596**, right after the pages are live. Until it is applied, no live purchase is possible.
5. **YES: the email about the new Terms**, on this day or any later one. It is a separate track and holds no sign-up back. Each existing account stays on the version of November 22, 2026, as corrected, until the day named in its own email, 31 days after that email is sent.
6. **YES: Stripe settings** of the next two sections, on the Hone platform account, not a sandbox and not a connected account.
7. **YES: the webhook** (below), left enabled.
8. **YES: two secrets in Vercel**, Production only: `HONE_BILLING_WEBHOOK_SECRET` (`whsec_`) and `HONE_BILLING_STRIPE_SECRET_KEY` (a restricted `rk_live_` key, or `sk_live_`). Check that `HONE_BILLING_ACCOUNT_ID`, `HONE_STRIPE_PRICE_SOLO`, `HONE_STRIPE_PRICE_STUDIO` and `HONE_BILLING_PORTAL_CONFIGURATION` are there, that `HONE_BILLING_TEST_RECIPIENT` is not, that both origins are exactly `https://hone.care`, that `HONE_SELF_SERVE_CHECKOUT_ENABLED` is `false` and the address list is empty.
9. **YES: runtime on**, redeploy. Then the checks "Before the first buyer".
10. **YES: the first buyer.** Put one address in the list, redeploy.
11. Checks "After the first payment". Then empty the list and redeploy. The runtime stays on for good.
12. **YES: public sale**, only when every condition marked "before public sign-up" in HON-70 is closed.

Do not change the two live prices. Their tax setting is "unspecified" and the account default puts tax on top for US dollars; Hone reads both before every purchase and refuses if tax would not go on top (`tests/lib/subscriptions/price-tax-default.test.ts`).

## Studios that would be refused card payments

The new application takes a live treatment payment of a US studio only when the studio has a recorded exemption, or an accepted fee that is on while `HONE_PLATFORM_FEE` is `on`. While the switch is off, only the exemption counts. A free, complimentary or grandfathered arrangement is not an exemption. A Canadian studio that already took a live card payment goes on as today.

1. The owner reads the names in the Supabase SQL editor with `scripts/ops/platform-fee-refusal-names.sql`. The answer stays on the screen: never save, export or paste it.
2. **YES, for each studio:** the owner decides. An agreed exemption is recorded with `select public.set_studio_platform_fee_exemption('<studio>', true, '<who>', '<which agreement>');`. It answers `ok`. Never record one only to get past the stop: it means that Hone agreed to take no fee.
3. A US studio that already took a live card payment and is not exempt cannot be switched on before 30 whole days after its owner was told. From the release until then its card payments for treatments are refused. So without an exemption the release waits, or the owner accepts that pause in writing.
4. A studio **without a recorded country** is refused every live card payment already, before the release: the database refuses to prepare one (`payment_jurisdiction_missing`) and the application refuses to send one. The release takes nothing from it. The stop counts it because nobody has said yet whether its account is Canadian. The smallest step is A. An exemption is the wrong tool here: it is a promise to take no fee, and the missing country would refuse the payments anyway.

   **A. YES, for each studio, on the owner's own screen (Supabase SQL editor).** Open the studio's connected account in the live Stripe Dashboard and read its country and default currency. Only when they are Canada and CAD, replace the words in angle brackets and run this. It saves what Stripe says about the account. It opens no payment.

   <!-- account-country -->
   ```sql
   select r.out_result
     from public.studio_payment_settings p
     cross join lateral public.record_stripe_account_jurisdiction(p.studio_id, p.stripe_account_id, true, 'CA', 'cad') r
    where p.studio_id = '<studio id>' and p.stripe_livemode and p.stripe_account_id is not null;
   ```
   <!-- account-country -->

   The answer must be `recorded` or `refreshed`. The studio is then off the stop and stays refused as today. Any other answer, or an account in another country: stop, an engineer looks at it. A US account belongs to points 2 and 3.

   **B. Only when the studio is to take cards again, not needed for the release.** This records the studio's own country and **opens its live card payments**. Other features that ask for the country, such as text messages, see it too. The last word `true` says that its prices are in Canadian dollars.

   <!-- studio-country -->
   ```sql
   select out_result
     from public.initialize_studio_payment_jurisdiction_from_history_v2('<studio id>', 'CA', 'cad', '<who>', '<why>', '<where the country was read, with the day>', true);
   ```
   <!-- studio-country -->

   The answer must be `initialized`. It changes no saved payment, and refuses when an old one is in another currency. After it, a studio that already took a live card payment goes on without the fee step. One that never did has to accept the fee first, once `HONE_PLATFORM_FEE` is `on`.
5. Run the stop again. Only `GO` opens step 3.

Proof: `tests/db/platform-fee-refusal-stop.db.test.ts` compares the count with the real claim command.

## One command that says what is missing

```
node scripts/launch-readiness.mjs --target production --database <host of the Supabase address> --ask
```

It only reads. Without `--target`, or when the settings belong to another site, it stops before it asks anybody. Without `--database` it leaves the database alone and says so. It prints PASS, FAIL or NOT CONFIGURED for each of thirteen points, then the switches, and never a value. Run it in a terminal with the environment of the site; `--ask` asks for each secret that is not there and hides it. Run it before step 9 and again before step 12. It cannot see what only a person sees: that the webhook secret belongs to this webhook, that a restricted key may write, and in Supabase the hook, the email text, the limits and Attack Protection.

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

* **A price change** needs a decision of the owner and these steps. No code changes a price by itself.
  1. Make the new price in Stripe. Do not change or archive the old one.
  2. At least 32 days before: `node scripts/billing/price-change-notice.mjs --database <host> --price <old price id> --new-amount <cents> --from YYYY-MM-DD`. It only counts. The same line with `--owe --expect <that number>` puts one email for each owner into the queue. It says both prices, the day and how to cancel. The Terms promise 30 days, so the command refuses less. The owner approves the words of the email first.
  3. For new buyers, change the amount in `lib/subscriptions/plans.ts` and `HONE_STRIPE_PRICE_SOLO` or `HONE_STRIPE_PRICE_STUDIO` in one release. In the same release add the old price to `HONE_STRIPE_EARLIER_PRICES` as `price_id:plan:cents`, entries apart with a comma, such as `price_123:solo:4900`. Without this line Hone refuses the renewals at the old price and alerts the operator.
  4. On the day, run the line of step 2 with `--told` at its end. It lists the subscriptions whose email was sent 30 days before; sent means that the mail provider accepted it, not that it arrived. A person moves **only these** to the new price in Stripe, from the next renewal and without proration. The others stay at the old price and get a later day: an owner whose studio Hone suspended, a studio that bought in the meantime, an email that could not be sent. Until its price is moved, Admin may show the new list price beside a studio that still pays the old one. A studio with a discount or an agreed price is not in the emails of step 2: write to it by hand.
  5. Keep the old price in `HONE_STRIPE_EARLIER_PRICES` until no subscription and no unpaid invoice has it.
* **Hone and Stripe compared.** `/api/cron/subscription-compare` reads all Hone subscriptions in Stripe once a day and makes one operator alert for each difference. It corrects nothing: a person decides.

## Closing sales and going back

1. Empty `HONE_BILLING_ACCEPTANCE_EMAILS`, set `HONE_SELF_SERVE_CHECKOUT_ENABLED` to `false`, redeploy. `/signup` must answer 404. Faster, without a deploy: archive both products in Stripe.
2. A payment page that was already open can be paid for up to 31 minutes. Look in Stripe after that.
3. **Before the first payment** the runtime may be set to `false` too. First cancel every planned tax start in Admin, Taxes. Then all is as before.
4. **After the first payment** leave the runtime, the webhook, its secret and the key alone, and never go back to a version without billing: Stripe would go on charging and Hone would not know. Correct forward.
5. Never by hand in Stripe for a Hone subscription: an invoice, a plan change, a credit, automatic tax off.
6. 0596 is not undone after somebody has agreed to the new Terms.
7. A payment on hold is settled in Admin, Subscriptions.
