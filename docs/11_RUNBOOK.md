# 11 Runbook

Operational recipes for after-deploy checks, incident response, and the SQL needed to investigate the state of the system. Audience: developer + operator (Sam).

## After every deploy

1. `gh pr view <N> --json mergeCommit,state`; confirm merge SHA.
2. Poll Vercel commit status to `success`:
   ```bash
   SHA=<merge-commit-sha>
   gh api "repos/SaiSamyukthVemuri/Hone/commits/${SHA}/status" --jq '.state'
   ```
3. Verify the production deployment is `READY` via Vercel MCP `get_deployment` (target=production, aliased to `hone.care`).
4. Run anonymous smoke ([docs/12 §10](./12_SMOKE_TESTS.md#10-security-route-smoke)).
5. Confirm the global browser security headers (PR #150) are present on production routes:
   ```bash
   curl -sI https://hone.care/book/willow-electrolysis \
     | grep -iE '^(content-security-policy|strict-transport-security|x-frame-options|x-content-type-options|referrer-policy|permissions-policy)'
   ```
   Expected: every header listed; `X-Frame-Options: DENY`; `Referrer-Policy: strict-origin-when-cross-origin`; CSP contains `frame-ancestors 'none'`. The token-route block additionally overrides `Referrer-Policy: no-referrer` on `/cancel/:token*`, `/reschedule/:token*`, `/manage/:token*`, `/intake/:token*`, `/portal/verify/:token*`, `/calendar-feed/:token*`.

## After every migration

1. `supabase migration list --linked`; confirm only the new file is missing remote.
2. `supabase db push --linked`; apply.
3. `supabase db query --linked "<verify the new column/table/RPC>"`; confirm.
4. Only then merge the code PR that references the new schema.

## Public route smoke

```bash
curl -sI -o /dev/null -w "%{http_code} -> %{redirect_url}\n" \
  "https://hone.care/book/willow-electrolysis"

curl -sI "https://hone.care/cancel/fake" \
  | grep -iE '^(x-robots-tag|referrer-policy)'
```

Expected:
- `/book/willow-electrolysis` returns `200`.
- If the service menu looks wrong, run `npm test -- tests/app/book/public-booking-services.test.ts` to check the public fields and both consultation pickers with synthetic data.
- `/cancel/fake` returns `200` with both `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`.

## Portal smoke

Manual (cannot be done from the harness).

1. Request a magic link at `/portal/login?studio=willow-electrolysis` with a test client's email.
2. Open the email; confirm the body says **"This link expires in 1 hour."** (PR #166 raised the TTL from 30 minutes to 60 minutes; a regression to the old copy is caught by `tests/lib/email/portal-magic-link.test.ts`). Click the link.
3. Confirm `/portal/verify/<token>` shows the Continue form (not the consumed-token surface); i.e. the GET is non-consuming.
4. Click Continue. Verify the `hone_portal_session` cookie is set (httpOnly, secure).
5. Land on `/portal`. Verify the two-zone layout (Needs you / Your info) and the top-right cluster (Email <studio> + Sign out side-by-side, PR #166).
6. Sign out (or wait for cookie expiry) and confirm `/portal/messages` redirects to `/login` (the global app login surface) when anonymous.

If a client reports a magic link that "stopped working":
- Open the original email. An active session for the same studio and client goes directly to the portal. Otherwise a valid proof offers Continue. For an old link, select **Email me a new link** and check the registered mailbox. Reopening the URL alone sends no mail.
- If mail does not arrive, check the studio portal policy, whether the client is active, the transactional email provider and rate-limit events. Keep the raw token and mailbox out of support logs.
- A NEW magic link request invalidates nothing: prior unconsumed rows remain valid until their `expires_at`. Issuing a fresh link is always safe.

## Client portal default and rollback

1. Verify the deployment’s server-side database connection resolves to an isolated project or the loopback test stack. Use synthetic studio owners and clients, a captured mail inbox, and test payment data. Run the [portal smoke](./12_SMOKE_TESTS.md#2-portal-smoke) against the proposed release.
2. Apply migration 0408 through the normal migration release process before deploying the app that relies on it. The redesigned portal is then the default for every studio; there is no deployment variable. A studio without saved settings shows the default wording. Existing rows without a published copy are marked classic, so their clients keep the portal they saw. Old sessions and emailed links keep their existing URLs.
3. Every studio owner can open Settings → Client portal, save a draft, inspect the client preview and publish. Published wording is kept.
4. To return one studio to the classic portal, its owner uses Switch to classic and reloads `/portal` in the same session. This works before anything is saved. The saved draft, signatures, bookings, messages and card references persist. Preview and Publish new portal switches back. If the portal cannot read a studio's saved preference (a read error or unusable stored copy), that studio's clients see the classic portal; a studio with nothing saved sees the new default. If the appointment query fails in either layout, verify Retry recovers before interpreting an empty calendar.

## Live payments ARE enabled for approved studios — and real money is moving

> **⚠️ OPERATOR-CRITICAL CORRECTION (verified 2026-07-27).** Earlier revisions of this section
> were headed *"Live payments are NOT enabled"* and stated *"No live money has ever moved
> through Hone."* **Both statements are false and dangerous to act on.** They are retained
> below only as the historical pre-live record.

**Current state, verified directly against production:**

- **Live money HAS moved.** `payment_charge_attempts` holds **8 rows with
  `stripe_livemode = true`**, all `succeeded`: **6 on Willow Electrolysis (most recent
  2026-07-26)** and 2 on the controlled test studio (most recent 2026-07-05).
- **Willow Electrolysis has a live Stripe Connect account** — `stripe_account_status='enabled'`,
  `charges_enabled=true`, `payouts_enabled=true`. Treat her studio as a **live payment
  environment** in any incident.
- **The three-guard model no longer holds.** In particular **Guard 3 does not exist for the
  canonical ledger**: migration 0101 dropped `payment_charge_attempts_livemode_false_check`.
  Verified via `pg_constraint` — the only remaining livemode CHECK is
  `manual_fee_charge_attempts_livemode_false_check` on the **legacy, read-only** manual-fee
  table. The database does **not** refuse live-mode writes to `payment_charge_attempts`.

**What IS still held, and is the guard that matters operationally:** live charging is
restricted to `session_payment` only, by `lib/billing/live-charge-reason-allowlist.ts`,
enforced at both prepare and execute. **Live manual no-show and late-cancellation fees are on
a server-side hard hold.** The 2 fee charges in production are test-mode.

**Also still off / not built:** public-booking card collection (off and unwired,
`require_card_on_file` false on every studio); deposits, packages and partial payments (not
built); broad self-serve live payments (a new studio starts in test mode). **No automatic,
background, batch or public-triggered charge path exists** — charging is one manual
practitioner click.

**Zero production refunds and zero disputes exist on this baseline** (`stripe_refunds` and
`stripe_disputes` are both 0 rows). If you are handling a first-ever refund or dispute,
proceed carefully — the path is deployed but has no production precedent here.

Canonical posture: [docs/16 header](./16_LIVE_PAYMENTS_READINESS.md) ·
[capability-register.md §7](./production/capability-register.md) ·
[known-limitations.md L4/L5](./production/known-limitations.md).

<details>
<summary><strong>Historical pre-live record (superseded — do not act on this)</strong></summary>

> Hone's Stripe charge backend is installed but dormant. **No live money has ever moved through Hone.** Three independent guards keep the live-charge path off, documented in [docs/16](./16_LIVE_PAYMENTS_READINESS.md):
>
> - Guard 1 (key gate): `lib/stripe/server.ts` rejects any `sk_live_` Stripe key unless `STRIPE_ALLOW_LIVE_MODE=true` is also set. The flag is unset in production.
> - Guard 2 (code gate): the canonical executor `lib/billing/session-payment-charge.ts:runSessionPaymentCharge` early-returns on any live-mode signal (`inferStripeLivemode` mismatch); the legacy `manual-fee-charge.ts` executor was deleted in PR #218. The claim RPC additionally refuses any row with `stripe_livemode <> false`.
> - Guard 3 (database gate): `CHECK (stripe_livemode = false)` on the canonical `payment_charge_attempts` ledger (0073-era) AND on the legacy, read-only `manual_fee_charge_attempts` table (0065). The database refuses any live-mode write.
>
> Before any live charge is permitted, the current authority is [docs/18 (live payments audit)](./18_LIVE_PAYMENTS_AUDIT.md) section 16: code-side blockers are resolved, the remaining blockers are human (legal/accounting review + the Willow live Stripe checklist), and the status remains **NOT READY FOR LIVE PAYMENTS**. docs/16 stays as the historical checklist source.

</details>

The "quick dormancy verification" queries below still run, but **expect them to show live
studios and live attempts** — that is now the correct result, not an alarm.

Payment-state verification *(this block was written as a "dormancy" check; post-enablement it is a **live-state** check — the expectations below are corrected)*:

```bash
# Check which studios are on live mode (post-enablement: some SHOULD be).
supabase db query --linked "
  select studio_id, stripe_livemode, stripe_charges_enabled, stripe_payouts_enabled
  from public.studio_payment_settings;
"
# Expect (post-live): BOTH a live-mode (stripe_livemode=true) and a test-mode row for
#   Willow Electrolysis AND for the controlled test studio — 4 rows, all
#   stripe_account_status='enabled'. The live rows have charges+payouts enabled.
#   Rows for any OTHER studio in live mode WOULD be the alarm.

# Count live-mode charge attempts (canonical ledger + legacy table).
supabase db query --linked "
  select (select count(*) from public.payment_charge_attempts where stripe_livemode = true)
       + (select count(*) from public.manual_fee_charge_attempts where stripe_livemode = true);
"
# Expect (post-live): 8 from payment_charge_attempts (6 Willow + 2 the controlled test
#   studio, all 'succeeded') and 0 from manual_fee_charge_attempts — the legacy table still
#   carries CHECK (stripe_livemode = false), so a live row there IS an alarm.
#   NOTE: payment_charge_attempts_livemode_false_check no longer exists (dropped by 0101).

# Confirm STRIPE_ALLOW_LIVE_MODE in production.
# Check the Vercel dashboard: Project -> Settings -> Environment Variables.
# Expect: STRIPE_ALLOW_LIVE_MODE = "true" in Production (live mode is enabled for approved
#   studios). Preview and Development MUST still be test-mode.

# Confirm the Stripe gate script still passes.
npm run check:stripe-gates
# Expect: PASS paymentIntents.create (1 occurrence in lib/billing/session-payment-charge.ts).
# Expect: PASS STRIPE_ALLOW_LIVE_MODE=true (1 occurrence in lib/stripe/server.ts).
```

If any of the above looks wrong, **stop, do not attempt a charge, and surface the issue.** Live charging without every checklist item closed is a P0 violation.

## Stripe card-on-file smoke (test mode)

1. From `/settings/payments`, confirm Stripe Connect is `enabled` with `chargesEnabled=true`.
2. On a test client's `/portal`, sign and submit a `card_authorization` form if not already.
3. Add a card via the portal Stripe Elements form with test card `4242 4242 4242 4242`.
4. Verify webhook delivery in Stripe Dashboard → Developers → Webhooks. Look for `setup_intent.succeeded`.
5. SQL:
   ```sql
   select id, brand, last4, exp_month, exp_year, status,
          stripe_account_id, stripe_livemode, stripe_customer_id,
          stripe_payment_method_id, card_authorization_signature_id,
          added_via, added_at
     from public.client_payment_methods
    where studio_id = '<studio uuid>'
      and client_id = '<client uuid>'
    order by added_at desc;
   ```
   Expected: one `status='active'` row with `stripe_livemode=false` and `card_authorization_signature_id is not null`.

## Manual fee test charge smoke (test mode)

1. On a cancelled or no-show test appointment, confirm full evidence stack:
   - Active card on file.
   - Signed card authorization.
   - Policy acknowledgement for this appointment.
   - Fee amount configured in `/settings/payments`.
2. Open `/calendar/<appointment-id>`. The "Cancellation/no-show fee" card should render.
3. Verify the test-mode banner is visible.
4. If the attempt is not yet prepared: pick a charge type, add an internal note, click "Prepare manual fee charge". Confirm the row appears with `status='ready'`.
5. Click "Run test charge". On success:
   - The card flips to the "Test charge succeeded" panel.
   - The PaymentIntent id is shown.
6. SQL:
   ```sql
   select id, charge_type, status, amount_cents, currency,
          stripe_livemode, stripe_account_id,
          stripe_payment_intent_id, stripe_charge_id,
          stripe_idempotency_key, charged_at,
          failed_at, failure_code, failure_message,
          cancelled_at, cancelled_reason
     from public.manual_fee_charge_attempts
    where appointment_id = '<appointment uuid>'
    order by created_at desc;
   ```
   Expected: `status='succeeded'`, `stripe_livemode=false`, `stripe_payment_intent_id` populated (`pi_…`), `stripe_charge_id` populated, `stripe_idempotency_key = 'hone:manual-fee:<attempt-id>:v1'`, `charged_at` set.
7. Refresh the appointment detail page and click "Run test charge" again. The action should short-circuit via `already_succeeded`; no second PaymentIntent is created. Verify in Stripe Dashboard → Payments under the connected account: exactly one PaymentIntent + Charge.

## Webhook delivery checks

Stripe Dashboard → Developers → Webhooks → `<connected-account endpoint>` → Recent deliveries.

Verify the signing secret matches `STRIPE_WEBHOOK_SECRET` in Vercel. Mismatch shows up as 400 responses on every event. Stripe will retry; fix the secret in Vercel env and re-deliver.

SQL ledger:

```sql
select stripe_event_id, event_type, stripe_account_id, stripe_livemode,
       studio_id, processed_at, processing_error,
       payload_summary, created_at
  from public.stripe_events
 order by created_at desc
 limit 20;
```

Look at `processed_at` (when it succeeded), `processing_error` (sanitized failure), and `payload_summary` (per-event metadata Hone chose to record).

## Failed email handling

The per-appointment counters tell you what happened:

```sql
select id, status, starts_at,
       confirmation_send_attempts, confirmation_sent_at,
       reminder_24h_send_attempts, reminder_24h_sent_at,
       reminder_2h_send_attempts, reminder_2h_sent_at,
       no_show_email_send_attempts, no_show_email_sent_at,
       postcare_email_send_attempts, postcare_email_sent_at
  from public.appointments
 where studio_id = '<studio uuid>'
   and starts_at > now() - interval '7 days'
 order by starts_at desc
 limit 20;
```

- `attempts > 0` and `sent_at IS NULL` → Resend rejected the message. Check Resend dashboard.
- `attempts >= 3` and `sent_at IS NULL` → 3-strike out; no more retries from the cron.
- The cron only ever picks rows where `attempts < 3` AND the matching `_sent_at IS NULL`.

## Failed SMS handling

When someone still receives email only after START, check for an independent STOP on the other sender or missing copy evidence. Confirm the sender mapping and the 0730 permission reader in the approved environment. Never change consent records or replay a send to diagnose this. See [the texting activation runbook](runbooks/sms-p0-activation.md). During the shared hold also check whether an incomplete linked account history or a changed account list prevented the send. Keep that recipient on email while evidence is incomplete.

```sql
select appointment_id, kind, claimed_at, sent_at, twilio_sid,
       failure_code, failure_message
  from public.sms_send_attempts
 order by claimed_at desc
 limit 30;
```

Look for `failure_code = 21610` (opt-out; the recipient previously sent STOP). The client's `sms_opted_out_at` should be set; if not, the STOP webhook may have missed delivery.

## Pending manual fee charge handling

```sql
select id, appointment_id, charge_type, status, amount_cents,
       stripe_payment_intent_id, stripe_idempotency_key,
       updated_at,
       extract(epoch from (now() - updated_at)) / 60 as minutes_since_claim
  from public.manual_fee_charge_attempts
 where status = 'pending_stripe'
 order by updated_at;
```

Per row:

- `stripe_payment_intent_id` set + `minutes_since_claim` any → next click runs `paymentIntents.retrieve` and finalizes.
- `stripe_payment_intent_id` null + `minutes_since_claim ≤ 60` → next click retries with same idempotency key; Stripe replays.
- `stripe_payment_intent_id` null + `minutes_since_claim > 60` → action returns `needs_manual_review`. Operator must reconcile by hand:
  1. Search Stripe Dashboard for a PaymentIntent on the connected account with `metadata.hone_manual_fee_charge_attempt_id = <id>`.
  2. If found: manually UPDATE the row with the PI id + result.
  3. If not found: manually UPDATE the row to `failed` or `cancelled` with a clear reason; the next prepare for the same `(appointment, charge_type)` will succeed.

## Payment manual-review queue (PR #290)

The canonical session-payment / fee ledger is **`payment_charge_attempts`** (the legacy `manual_fee_charge_attempts` above was retired in PR #218; only historical rows remain). For the canonical ledger operators no longer need raw SQL — the admin-only, **read-only** page **`/admin/payments/manual-review`** surfaces the two checks that matter:

- **Stuck attempts** — `payment_charge_attempts` in `status='pending_stripe'` older than 60 min (the reconcile window). A non-empty list means a charge may be unreconciled.
- **Unresolved critical payment alerts** — `ops_alerts` with `severity='critical'`, `resolved_at IS NULL`, and a payment event (`session_payment_*` / `payment_intent_*` / `payment_refund_*` / `payment_charge_*` / `charge_refunded_*` / `stripe_webhook_*`). Includes the PR #281 "Stripe succeeded but Hone could not persist" criticals (`session_payment_succeeded_write_failed` / `_zero_rows`). Warning-level alerts stay on `/admin/ops-alerts`.

It shows the PaymentIntent id, Hone status, amount, live/test-mode flag, and the redacted alert message — **no client names, no raw payloads, no secrets**. It is **read-only** (no resolve/retry/refund button). To reconcile a row: (1) search the Stripe Dashboard for the PaymentIntent (`pi_…`) on the connected account; (2) compare with the Hone attempt (the row stays `pending_stripe`; the `payment_intent.succeeded` webhook is the eventual-consistency backstop, PR #179); (3) **do NOT retry the charge or issue a refund blindly** — follow docs/16 §17; (4) after reconciling, **resolve the related alert on `/admin/ops-alerts`** (the only mutation; not on this queue). This is operations hardening, not enablement. *(Point-in-time: supervised live session payments are now live for approved studios — see [docs/production/current-state.md](./production/current-state.md).)*

## Webhook signature error handling

If every webhook is returning 400 with "signature mismatch":

1. Confirm Stripe Dashboard → Webhook → Signing secret matches `STRIPE_WEBHOOK_SECRET` in Vercel (Project → Settings → Environment Variables → Production).
2. Confirm the webhook is configured on the **connected-account** webhook surface, not the platform webhook. Earlier issue: the platform-webhook secret was set in `STRIPE_WEBHOOK_SECRET` while the connected-account events were being sent to a different endpoint, producing endless invalid-signature replies.
3. After fixing, redeliver from the Stripe Dashboard.

## Rollback

1. Identify the offending merge commit SHA.
2. Locally:
   ```bash
   git checkout claude/build-hone-saas-hOex7
   git pull
   git revert -m 1 <merge-commit-sha>
   git push
   ```
3. Vercel auto-deploys the revert as the new production.
4. If the offender was a migration, the revert restores the code; the schema change remains unless a follow-up migration drops the new objects (migrations are additive; a deliberate teardown migration is the only correct removal path).

## How to disable charging safely

If the test-mode manual fee charge action needs to be quickly disabled:

1. In Vercel env, set a feature flag (no such flag exists today; add one before live mode); OR:
2. SQL-disable by setting both fee amounts to NULL:
   ```sql
   update public.studios
      set late_cancel_fee_cents = null,
          no_show_fee_cents     = null
    where id = '<studio uuid>';
   ```
   The eligibility helper will block every new prepare with "fee amount is not configured." Existing `ready` rows can still be charged; cancel them first if needed:
   ```sql
   update public.manual_fee_charge_attempts
      set status                       = 'cancelled',
          cancelled_at                 = now(),
          cancelled_by_practitioner_id = '<your practitioner uuid>',
          cancelled_reason             = 'Disabled by operator'
    where studio_id = '<studio uuid>'
      and status    = 'ready';
   ```

## Closing a studio account

The Terms (sections 9 and 16) promise that only the studio's owner, or a representative with proper authority, can ask, that Hone confirms the
request, and that Hone cancels an active Hone subscription as part of closing. **Hone has no command for this today: nothing cancels
the subscription by itself.** Every step is by hand, and every write to production needs its own approval.

1. **Who asks.** The request must come from the address the owner signs in with. If it comes from anywhere else, write to the owner's sign-in address
   and wait for the answer. A representative (an estate, a buyer, a lawyer) shows a document that proves the authority. Keep the request and the proof.
2. **Before closing.** Remind the owner of the export in Settings, Your data, and agree the closing day in writing.
3. **Cancel the subscription in Stripe.** In Hone's own billing account (never a studio's connected account), find the customer by the owner's email, check that the
   subscription is this studio's, and cancel it **immediately**, without a refund unless the law requires one. Check for an unpaid invoice and
   void it if the owner does not owe it. A studio without a Hone subscription has no customer there: write that down and go on.
4. **Verify.** Stripe shows the subscription as Canceled with no next invoice. Hone receives `customer.subscription.deleted` and shows Canceled. A
   cancellation made in Stripe on request sends no Hone email, so the owner's confirmation in step 6 is by hand.
5. **End access.** There is no screen for this. Prepare one reviewed database change for that studio (memberships, open invitations, public
   booking, reminders still to be sent) and get it approved. Delete nothing.
6. **Confirm** to the owner by email: the closing day, that the subscription is cancelled, and that a copy of the records can be requested for 30 days.
7. **A request for records in those 30 days** passes the same check as step 1. What can be deleted later depends on the record-keeping duties; promise no deletion day.
8. **One month later**, look once more in Stripe: there must be no new invoice for that customer.

## Telling existing accounts about new Terms

New customers accept the published version at sign-up from the publish day. This email is a separate track for people who had an account before, and it holds no sign-up back. Until a person gets it, and until the day it names, the version of November 22, 2026 applies to that person.

Admin, **Terms notice** sends one email to each owner, practitioner and receptionist who had a Hone account before the publish day, about the version that is published (`POLICY_PUBLISHED_ON`). Migrations `0607` and `0668` must be applied.
The words, the recipients and the day each need the approval of Hone's owner first.

Moving the publish day: `node scripts/set-policy-publish-day.mjs YYYY-MM-DD` sets the pages, migration `0596` (only while it is not applied) and the schema snapshot, and prints the value for `HONE_SMS_SHARED_NUMBER_HOLD_UNTIL`. Commit, and build the `0596` package again. Texting has a later day of its own for the Privacy Policy and the SMS Terms: `node scripts/set-policy-publish-day.mjs --privacy YYYY-MM-DD` sets the pages, migration `0664`, its rollback and the snapshot. On the release day, `--privacy-check` fails when that day is earlier than the day in Toronto. A second full test run is not needed when `node scripts/set-policy-publish-day.mjs --same-as <tested commit>` answers `SAME`: then only the day differs from the commit that was tested with a real day.

1. On the publish day or any later day, after the new Terms and Privacy pages are live, open the links in the email. The email names the day 31 days after the day it is sent (Toronto time), so a later sending only moves the day.
2. Check both lists. Hone leaves out: a studio without an active owner (closed, or not joined yet), an agreement marked internal, an address on `ADMIN_EMAILS` or at hone.care, a test address, a blocked or never confirmed login. An owner who accepted on or after the publish day stands in a list of their own and gets nothing until you tick "Include". Hone knows the day, not which version they saw, so check each one. Include whoever had the older version or an older studio: somebody who joined that day before the new pages were live, a new owner of an older studio, an owner who came back. Addresses that differ only after a plus sign count as one person and only the first gets it; if they are two people, write to the other one by hand. **A studio from before agreements carries no mark that it is Hone's own.** One whose name says demo, test, sandbox, sample or internal starts as "Leave out"; tick every other one by hand. Each tick is saved at once, and stays after loading the page again and for a later publish day, until somebody clears it.
3. Do the dry run and compare the number with the approved one.
4. Set `HONE_TERMS_NOTICE_ENABLED=true` in Vercel and redeploy. This sends nothing.
5. Choose **Send**, type the words on the screen, send once. After a break, load the page again first. If the publish day has moved, whoever may already have the email for the earlier day is marked and skipped; tick "Also send" only when a second email is wanted.
6. Some minutes later press **Check delivery**. It needs a mail key that may read emails; with a key that may only send, look in Resend.
7. Take the setting away again and redeploy.

**Sent** means the provider accepted it. **Not sent yet** can be sent again, also after the owner changed the address or name. **Refused**, **Bounced** and **Unknown** are never sent again for this version: write to those people by hand, after looking in Resend for an unknown one, and name a day at least 30 full days later. The page lists them under **Not reached**; everybody else stands there with the day from which the new version applies to them. Nobody is moved to a paid plan, charged or made to accept by this email. Before the first sending, check in Resend that open and click tracking are off for the domain, because the provider would add them.

## Support access to client or clinical records

Every access follows these steps.
It covers every way in: a screen, a database query, a file in storage, an export, or a copy that a studio sends.

**Not covered: ordinary administration.** A studio's name, team, email addresses, setup, billing, payment status and error reports, with internal
reference numbers only. If that work needs a client's name or a record, stop and start at step 1.

1. **Try without the record first.** Ask the owner to describe the problem or to share their screen. Most requests end here.
2. **Ask for permission.** Write to the address the studio's owner signs in with. Say why, which records, who will look, and until when. Only the
   owner's written yes counts. A yes by phone, or from another team member, does not. Where the law requires access, keep the legal request
   instead and get legal advice first.
3. **Fill in the record below before opening anything.** The shortest time that is enough, never more than 24 hours. A longer look needs a new yes.
4. **Open only what is in the scope.** Read only. A change to a record needs its own approval. Take no copies and no pictures. Never paste record
   content into tickets, chats, commits or an AI tool.
5. **End it.** Close the access at the end time or as soon as the problem is solved. Nothing ends it by itself, so set an alarm. If the owner withdraws the
   permission, stop at once and write down the time.
6. **Finish the record** and tell the owner by email that the access has ended and what was looked at.
7. **If records were opened without permission,** write the record anyway and treat it as a possible privacy incident.

The filled-in records are kept outside this public repository, in Hone's private records, and are never deleted without a decision. Read them once a month and
check that every one has an end time.

```text
SUPPORT ACCESS RECORD
Number and date:
Studio (internal ID):
Permission: owner's written yes, date and time, where it is kept / or legal request, where it is kept
Reason:
Scope: which kind of record, which clients (internal IDs), read only yes/no
Person who gets access:
Allowed from / until:
Way in: screen, query, storage, export:
Opened at / closed at:
What was opened:
Withdrawn by the studio: no / yes, date and time:
Owner told that it ended, date and time:
Anything that went wrong:
```

## Ops alerts (PR #153)

**Operator surface: `/admin/ops-alerts` + critical-alert email + SQL/logs.** Durable `ops_alerts` rows are the source of truth, surfaced on the admin dashboard (PR #193) and via the SQL recipes below. The alerts helper avoids importing `lib/email/send-appointment.ts` to keep a clean separation from the email subsystem it observes. **Critical** alerts additionally email the recipients in **`OPS_ALERT_EMAILS`** via the standalone `lib/ops/alert-email.ts` (bare Resend client, after the durable row, never throws). Since #828 G-24 it carries **no record ids**: just the event slug, the redacted message with any UUID or Stripe id replaced, the time, the environment and the link. **Open `/admin/ops-alerts` for the studio, appointment, client and Stripe ids**. **`OPS_ALERT_EMAILS` is REQUIRED in production (PR #291):** the production env gate (`scripts/check-production-env-gates.mjs`, wired into `npm run build`) fails the production build if it does not list ≥1 recipient, so a deploy cannot silently ship with critical-alert email disabled. If it is unset/empty at runtime the email is a no-op (once-per-instance warning) and the row + dashboard still work. **Operator action: set `OPS_ALERT_EMAILS` in the Vercel Production environment.**

**Signup email (HON-84, 0413).** Exactly one internal email per new studio goes to **`SIGNUP_ALERT_RECIPIENTS`** (comma-separated, at most 5, fail-closed: one bad entry refuses the whole list; not required for a build). It is sent after an invited owner's acceptance or sign-in reconciliation activates the studio's owner, or (#1878) after a paid signup creates its studio, whichever claims the studio's `studio_signup_alerts` row first; repeat sign-ins, retried requests and Stripe replays claim nothing. It names no studio, owner or client and links only to `/admin/studios` (#828 G-24). Studios that had an active owner when 0413 applied are recorded `preexisting` and never announced. Unset: nothing is sent and the row stays `pending` until the next drain. A row stuck `sending` is re-claimed after 15 minutes under the same provider idempotency key; `unconfirmed` (may have been accepted) and `failed` are final. **Operator action: set `SIGNUP_ALERT_RECIPIENTS` in the Vercel Production environment.**

The `ops_alerts` table (migration 0067) is the durable record of silent-failure states. **Operator-only rows (HON-125):** `ops_alerts_member_read` lets any member of a studio read every column of a row whose `studio_id` is set, so an alert that carries money (amounts, a charge, attempt, refund or payment-intent id) or a client id is written with `studio_id` and `client_id` NULL (`lib/ops/operator-only.ts`, applied in `lib/ops/alerts.ts`); the studio and client ids are kept in `safe_details.studio_id` / `safe_details.client_id`. Filter or join on `safe_details->>'studio_id'` for those rows, not on the `studio_id` column. **Migration 0451 (HON-126), once applied, closes the table to every client role:** `ops_alerts_member_read` is dropped and `anon` and `authenticated` hold no table privilege, so only the service role (the admin pages, `recordOpsAlert`, the cron jobs and the SECURITY DEFINER functions) reads or writes it, including rows written before HON-125. Emergency rollback is `supabase/rollbacks/0451_ops_alerts_operator_only.down.sql`, which re-opens member read of every row including historic money and client ids. Recent alerts:

```sql
select id, created_at, severity, event, message,
       studio_id, appointment_id, client_id,
       manual_fee_attempt_id, stripe_event_id,
       stripe_payment_intent_id, route, safe_details,
       resolved_at
  from public.ops_alerts
 order by created_at desc
 limit 50;
```

Open alerts only:

```sql
select id, created_at, severity, event, message, safe_details
  from public.ops_alerts
 where resolved_at is null
 order by created_at desc;
```

Critical alerts that need same-day investigation:

| Event | Surface | Most likely cause | Investigate |
|---|---|---|---|
| `manual_fee_needs_manual_review` | LEGACY (producer `lib/billing/manual-fee-charge.ts` deleted in PR #218; historical rows only) | Pending `manual_fee_charge_attempts` row past 60-min reconciliation window; PI retrieve failed; unknown error after claim | Match `manual_fee_attempt_id` to the `manual_fee_charge_attempts` row; cross-check Stripe Dashboard PaymentIntent search by metadata `hone_manual_fee_charge_attempt_id` |
| `manual_fee_charge_failed` | Same module | StripeError caught (declined / authentication_required) or PI status post-create was `requires_action` / `canceled` / `requires_payment_method` | Read `failure_code` + `stripe_status` in `safe_details`; the attempt row already has sanitized `failure_code` / `failure_message` |
| `card_on_file_setup_failed` | `app/api/stripe/webhook` `setup_intent.succeeded` arm | Lineage mismatch / customer mismatch / signature mismatch / PaymentMethod retrieve failure / insert failure | Stripe Dashboard → SetupIntents on the connected account → match `stripe_event_id`; the client probably believes their card was saved but Hone has no `client_payment_methods` row |
| `stripe_webhook_processing_failed` | Same route, other event types | Generic webhook handler exception | Read `safe_details.event_type` + `safe_details.stripe_account_id`; `stripe_events.processing_error` carries the matching error string |
| `cron_route_failed` | `/api/cron/appointment-reminders` or `/api/cron/materialize-recurring-breaks` | Cron route threw at the top level | Vercel logs for the same `route` will carry the error stack; rerun the cron after the underlying issue is fixed |

Warning alerts (the operator dashboard surface, not paging):

| Event | Surface | Most likely cause |
|---|---|---|
| `email_send_gave_up` | `lib/email/send-appointment.ts:logEmailFailure` | 3 failed Resend attempts on the same appointment + email type |
| `sms_send_failed` | `lib/sms/send-appointment.ts:logSmsFailure` | Final-attempt SMS failure (non-retryable Twilio code or 3-strike). With `safe_details.reason` `claim_unavailable`, `suppression_check_failed`, `permission_read_failed` or `sender_read_failed`: the database gave no usable answer before a booking confirmation text, this run did not send it and nothing retries it; check the appointment and tell the client another way |
| `recurring_break_materialization_failures` | `/api/cron/materialize-recurring-breaks` | At least one recurring-break rule failed; usually 23P01 collisions with manually-scheduled appointments |

Resolving an alert (operator workflow):

```sql
update public.ops_alerts
   set resolved_at = now(),
       resolved_by_practitioner_id = '<your practitioner uuid>',
       resolution_note = 'Investigated; PaymentIntent ' ||
                         'pi_xxx succeeded in Stripe; manual_fee_charge_attempts row corrected.'
 where id = '<alert uuid>';
```

The DB CHECK enforces that `resolved_at` is set whenever `resolved_by_practitioner_id` or `resolution_note` are; partial updates fail.

## Vercel env checks

The Vercel MCP `get_project` does not expose env-var values. To check production env, use the Vercel dashboard:

- Project → Settings → Environment Variables → Production. Confirm `ADMIN_EMAILS`, `NEXT_PUBLIC_APP_ORIGIN=https://hone.care`, `PORTAL_FINGERPRINT_SALT`, `CRON_SECRET`, `STRIPE_SECRET_KEY` (**live** in Production — corrected 2026-07-27; Preview/Development MUST be `sk_test_*`), `STRIPE_WEBHOOK_SECRET`, `STRIPE_ALLOW_LIVE_MODE=true` in Production (the earlier "`=false` (or unset)" expectation is superseded — live session payments are enabled for approved studios), `RESEND_API_KEY`, Twilio vars if SMS is in use.
