# HON-70 self-serve signup: conditions before the flag is turned on anywhere real

Status: PROPOSED list from the Insurance and Privacy reviews of PR #1380. It approves nothing.
`HONE_SELF_SERVE_CHECKOUT_ENABLED` stays OFF (exactly the string `true` enables it) until every
item below is closed or explicitly accepted by Sam. Merging the draft with the flag off is a
separate decision from activation.

Where the flag is defined: `isSelfServeCheckoutEnabled` in `lib/subscriptions/plans.ts`.

## State of every condition, 25 December 2026

This table is the current answer; the sections below keep the original wording. "Database test" means a test in `tests/db`.
The order of activation is in [ACTIVATION-RUNBOOK.md](ACTIVATION-RUNBOOK.md).

**Blocks the first invited buyer**

| Condition | State | Proof, or what is left |
|---|---|---|
| Restricted key | completed in code, sandbox proof open | `tests/lib/subscriptions/billing-mode.test.ts`, `key-refusal.test.ts`; run the key check with an `rk_test_` key, or use an `sk_live_` key |
| U-7, R-3, S-2 Terms and privacy | completed in code, publication open | `terms-before-money.test.ts`, `tests/app/policies`; the owner approves and publishes |
| Invite-only hook (0433) | owner configuration | if the Auth hook is on, a buyer without an invitation gets no account. Read it: it must be off. The operator now gets the alert `signup_new_account_refused` (`tests/app/signup-sign-in-limits.test.ts`) |
| RL-3, U-1 hosted email limits | owner configuration | see "Owner configuration" |
| Sign-in emails show the code | owner configuration | see "Owner configuration" |
| W-1 one event, one effect; one open purchase; user checked in the database | completed | `tests/db/paid-studio-signup.db.test.ts`, `paid-signup-lifecycle.db.test.ts`, `subscription-lifecycle-rehearsal.db.test.ts` |
| Studio opened after payment, once | completed | the same three, `paid-signup-one-studio-rules.db.test.ts`, `nine-webhook-events.test.ts` |
| Payment recovery | completed | `lifecycle-rehearsal.test.ts`, `tests/app/settings/subscription-payment-recovery.test.ts`, `tests/db/subscription-pause-keeps-records.db.test.ts` |
| U-2 a user without a studio | completed | `tests/db/no-studio-user-surface.db.test.ts`; the hosted reading of the same surface is owner configuration |
| N-3 such a user lands on `/no-access` | completed | `tests/app/auth-callback-redirect.test.ts`, `invite-only-auth.test.ts` |
| S-3 bound to the user id, never the email | completed | `webhook.test.ts`, `accept-billing-invoice.test.ts` |
| G-1 test key only until approved | completed | mode by key prefix, each mode refuses the other: `billing-mode.test.ts`, `billing-webhook-wrong-key.test.ts` |
| G-2 signature first | completed | `billing-route.test.ts` |
| W-2, Privacy W-1, R-2 nothing private logged or stored | completed | `key-refusal.test.ts`, `tests/db/hone-billing-privacy-retention.db.test.ts`, `deadlock-retry.test.ts` |
| R-2 double payment | completed | one session per purchase; what is not recognized goes on hold with an alert: `held-purchase-alert.test.ts` |
| `second_open_subscription` | completed, decided differently | an owner may buy a second studio on purpose; anything else is held for the operator |

**Before public sign-up, not for one invited buyer** (while only the list is on, an address that is not on it gets no code)

| Condition | State | Proof, or what is left |
|---|---|---|
| RL-1 limiter by address and IP | completed | `tests/app/signup-sign-in-limits.test.ts`, `billing-acceptance-signup.test.ts` |
| RL-2 limiter down | completed: during real public sales closed for new addresses, open for existing accounts | `tests/app/signup-sign-in-limits.test.ts`, `tests/lib/rate-limit` |
| RL-4, U-1 bot protection | completed in code, configuration open | Cloudflare Turnstile is in every form that sends a code (`tests/lib/auth`, `tests/app/auth`). With a live key public sale stays closed until `HONE_TURNSTILE_SITE_KEY` is a real key. The owner makes the widget and enters its secret in Supabase, Attack Protection. Order: the site key and a redeploy first, then Supabase, then the public switch |
| Invite-only hook, public part | owner decision | keep the hook off, or open `self_serve_open`, a production database change that lets anyone create an account |
| G-4, K-2 the flag-on browser run | run it once more on the release version | `e2e/paid-signup-purchase.spec.ts` |

**Owner configuration**

| What | Where | What to read or set |
|---|---|---|
| Email limit | Supabase, Authentication, Rate Limits | **read by the owner, 25 December 2026:** 100 emails an hour, shared by sign-in, invitations and sign-up. Enough for invited buyers. Before public sign-up the owner decides about a higher number, because a rush there would also stop sign-in codes of existing studios |
| Other limits | the same page | **read:** 30 sign-up or link requests and 30 code checks for each IP in 5 minutes |
| SMTP | Supabase, Authentication, Emails, SMTP settings | **done:** custom SMTP on, 60 seconds between two emails to one address |
| Hook | Supabase, Authentication, Hooks, "before user created" | off |
| New accounts | Supabase, Authentication, Sign In / Providers | "Allow new users to sign up" on, also for email |
| Email text | Supabase, Authentication, Emails, "Confirm signup" and "Magic Link" | both contain `{{ .Token }}` |
| N-1 | Supabase, Authentication, Users | whether an address that never typed its code leaves a user |

Alerts when an email limit is reached exist: `auth_email_send_cap_reached`, `auth_provider_request_rate_limited` (`tests/app/auth/login-rate-limit.test.ts`).

**Later improvements**

| Condition | State |
|---|---|
| RL-5 counts | refusals and provider limits are logged without address or IP; a count of all attempts is not kept |
| N-1 a rule for users who never confirmed | an unfinished purchase is deleted after 30 days; the sign-in user is not |
| N-2, U-6 | done: only the plan name is in the address, the plan is chosen again after the code |
| U-4, U-5, C-2 | known limits of source tests; the real boundary is the database test and `stripe-separation.test.ts` |
| G-3 | accepted: a GET answers 405 |
| G-5 | done: one bounded log line |
| Google sign-up refused by the hook | only with public sign-up; no alert yet |

## Controlled live acceptance: three switches

These let named buyers buy while public signup stays off, and keep billing running for studios that
have already paid. All three are defined in `lib/subscriptions/plans.ts`.

| Variable | Values | What it controls |
|---|---|---|
| `HONE_SELF_SERVE_CHECKOUT_ENABLED` | only `true` turns it on | Public signup: `/pricing`, the home page, the site header, the login layout and Google sign-in. Anyone may buy. |
| `HONE_BILLING_ACCEPTANCE_EMAILS` | comma-separated emails | Who may buy while public signup is off. While it is non-empty, `/signup` renders and billing runs. |
| `HONE_BILLING_RUNTIME_ENABLED` | only `true` turns it on | Billing for studios that have already paid: the billing webhook, both subscription crons, owner billing settings, the billing notice and team seat limits. It opens no checkout. |

* **List format.** Entries are trimmed and lowercased. Empty segments are skipped and duplicates count
  once. Matching is exact: no wildcards and no plus-tag stripping.
* **The list fails closed.** One malformed entry voids the whole list. A Vercel deployment other than
  Production ignores the list and the public flag.
* **A Preview never sells.** The public flag, the list and the restart are ignored there. The runtime flag alone
  works in every environment. It opens no sale: it only answers events and runs jobs for subscriptions Hone
  already created. Keep it unset on Previews, because they use the production database.
* **The three functions.**
  * `checkoutAllowedFor(email)` is the public flag, or the email is on the list. It is checked on the
    typed email before any sign-in code is sent, at `/no-access`, and on the verified session email
    before the signup claim and Stripe checkout.
  * `signupPageOpen` is the public flag, or a non-empty list. It decides whether `/signup` renders.
  * `billingRuntimeEnabled` is `signupPageOpen`, or the runtime flag.
* **What an unlisted buyer sees.**
  * An email typed at `/signup` while the list is set gets the existing invite-only copy, and no
    code is sent.
  * A signed-in unlisted user gets a 404 at `/signup` and the unchanged invite-only page at
    `/no-access`.
  * A signed-out visitor sees the email form while the list is set.
* **Launch.** Set `HONE_BILLING_RUNTIME_ENABLED=true` first and prove the webhook, then set the list.
* **Kill switch for new sales.** Unset or empty the list and redeploy. Every new checkout is then
  refused and `/signup` is a 404. Studios that have paid keep their renewals, payment failures,
  cancellations, notices and billing settings, because the runtime flag stays on.
* **Full stop.** Also unset the runtime flag and redeploy. Every route returns to today's off state.
  For studios that have already paid, a full stop breaks the following:
  * the billing webhook answers 404. Stripe retries and then gives up, so renewals, payment failures
    and cancellations are not recorded in Hone, and Hone's access state drifts from Stripe's.
  * the plan-change cron and the subscription-notice cron stop, so scheduled tier changes and
    billing emails stop.
  * owners lose Settings, Subscription (card update, invoices, cancel or restart) and the billing
    notice, and team seat limits are no longer read.
  * Stripe keeps charging. Cancel and refund in Stripe as well.

**Paid signup stays OFF until migration 0413 is applied** (HON-84, #1955). A paid studio's announcement is the
one internal signup email per new studio, and 0413's `studio_signup_alerts` record is what keeps it to one
across the paid path and the owner-activation path. Without 0413 the paid path's call finds no record: it sends
nothing and keeps the studio owed (`signup_alert_due_at`), so the email would arrive only once 0413 is applied.
The recipients come from `SIGNUP_ALERT_RECIPIENTS`.

## What turning the flag on does today
* `/signup` becomes a real page (otherwise a 404) and sends a verification email to ANY
  well-formed address, with `shouldCreateUser: true`. **This deliberately reverses the PR #189
  rule** that the login action creates an Auth user only for an invited address.
* `/pricing` shows plan links to `/signup?plan=<solo|studio>` and replaces the "no self-service
  checkout" sentence.
* Nothing grants studio access. There is no checkout action and no persistence yet.

## Signup abuse and email (Privacy RL-1..RL-5, Insurance U-1)
* RL-1: a signup limiter keyed by hashed IP AND hashed lower-cased address (SHA-256 before the key),
  generic message identical to `RATE_LIMIT_MESSAGE`. `lib/rate-limit/public.ts` belongs to its owner.
* RL-2: an explicit fail-open or fail-closed choice for this surface (the module defaults to
  fail-open). Recommended: fail-closed in production while the flag is on, with a health check that
  refuses to enable the flag without the limiter env. Sam's call; state it and test it.
* RL-3: Sam reads the Supabase Auth email quota and per-address cooldown. Signup shares the quota
  with existing customers' sign-in links, so a flood must not block a practitioner's login email.
* RL-4: decide on bot protection (Turnstile or hCaptcha).
* RL-5: counts-only monitoring (attempts, refusals by reason, sends); no address, IP or user id in
  any log or Sentry event.
* U-1: captcha OR a per-IP limiter, a hosted rate-limit and custom-SMTP read, and an alert on send
  failures.

## Auth rows and the invite-only boundary
* N-1: a retention rule for never-confirmed Auth rows (whether Supabase creates the row at request
  time is UNVERIFIED; a hosted check, Sam's). Say it in the privacy notice.
* N-2: `/signup` carries only the plan KEY in its query, never an email or user id.
* N-3: a test, in the auth owner's lane, that a brand-new user with no membership lands on
  `/no-access` after `/auth/callback`; the gate's invite-only copy needs its own wording pass.
* U-2: `enable_signup = true` is in the tracked config. If hosted matches, anyone can create an Auth
  user today. The no-studio-user surface census (`tests/db/no-studio-user-surface.db.test.ts` on its
  own branch) and a hosted catalog read (including storage) must be reviewed first.
* U-4 (known limit): the invite-only guard tests pin spellings. The real boundary is the database
  test; extend that, not the regex, when a studio-creating function is added.

## Environments
* U-7 and Privacy R-3: Terms section 8 ("no automated Hone subscription billing") is true only while
  the flag is off in EVERY deployed environment, previews included. Keep it unset on previews.
  Activation carries a Terms and privacy-notice update as a named item (Sam owns the wording).
* U-6: the chosen plan is re-chosen after verification (not carried in the link). `/pricing` is
  statically prerendered (deploy-time env) while `/signup` is dynamic; flipping the flag needs a redeploy.

## Webhook and payment (carried from the Insurance and Privacy reads)
* W-2 (Privacy): when the route is wired, log decision kind, refusal reason and event type only;
  never the signature, body, metadata or customer id.
* S-2: the privacy notice must cover sending the account email and internal user id to the Hone Care
  Inc (US) Stripe account before any real signup; use the verified email.
* S-3: entitlement binds on the Hone user id, never an email fallback.
* The exact-path public entry for `/api/billing/webhook` is in place (Codex P2 4500263864).
* G-1 (Privacy): test-mode key only until a separate live approval; the allow-list does not encode test mode.
* K-2 (Insurance): the owned-stack flag-on run is recorded as evidence before activation.

## Persistence milestone (migration, T3, its own reviews)
* Unique Stripe event id plus ONE atomic command (insert-or-skip, apply only when inserted); the stale
  compare inside that command (Insurance W-1).
* Atomic one-live-checkout-session claim per user, inserted before the Stripe call; define the owner
  of the double-paid case as a manual refund runbook (R-2). `hasOpenSubscription` counts every
  non-terminal status (R-3).
* `hone_user_id` validated against the real user table inside the command (R-4); the existing-state
  read is keyed by the authenticated user id only, and the stored Checkout url is service-role-only
  and ignored once expired (Privacy R-1).
* Store only `EntitlementWrite` fields; never the raw event, metadata or body (Privacy W-1).
* Retry-wrapper call sites map a still-deadlocked result through `userMessageForDeadlock` and return
  no raw error text (Privacy R-2).

## Other known limits
* U-5: the importer tripwire in the truthfulness test is file-level; it does not pin what each
  permitted file imports.
* C-2: the `new Stripe(` gate pin can be evaded by an aliased import (recorded in docs/13).
* Whether a checkout with a paid-but-refused second subscription needs an ops alert and refund path
  is undecided (`second_open_subscription`).

## Insurance conditions, verbatim (PEER-1380-1E5BC9A4)

* **U-1:** /signup is an unauthenticated, bulk email-sending path with no app-level limiter and no captcha, relying on Supabase's built-in OTP limits. Three consequences when the flag is ever on: (a) the project-wide email_sent limit is SHARED with every other auth email (login links for existing customers and invites), so an attacker iterating distinct addresses can exhaust it and block Sabrina's staff from signing in: an availability attack on production through a public form; (b) Hone-branded mail to arbitrary third-party addresses harms sender reputation; (c) auth.users rows accrue unbounded. The tracked config shows email_sent = 1000 and sign_in_sign_ups = 30 per rate-limit window locally; the HOSTED values are not in the repository and I did not read them (Sam-run). Before activation: a captcha (Supabase supports Turnstile/hCaptcha) or a per-IP limiter on this action, the hosted rate limits and custom SMTP verified, and an alert on send failures. Keep the flag off until then.

* **U-2:** The tracked supabase/config.toml has enable_signup = true, so GoTrue accepts new-user requests with the public anon key regardless of this PR if hosted matches. The invite-only guarantee therefore rests on the database (a no-op handle_new_user, no studio INSERT policy, RLS membership checks) and the no-studio middleware gate, not on closing signups. That is the right place for it, and this PR does not create the capability, but it makes it discoverable and email-emitting. The activation precondition is therefore a census of what any authenticated user with NO studio can reach: RPCs executable by authenticated that do not check membership, storage policies, and tables with non-membership policies. The existing DB test covers studios, practitioners and invitations inserts and cross-studio reads, not the function and storage surface. I suggest this be added to Machines' hosted catalog read (C-6) as an explicit 'no-studio user' probe, and to the DB test once create_self_serve_studio exists.

* **U-5:** The importer tripwire is file-level. It does not pin WHAT the permitted files import, so wiring checkout or webhook handling into app/api/billing/webhook/route.ts or the pricing page would not fail it. The new importers are clean today (plans and plan-selection only), and the 'no Stripe or billing code' test covers only the three signup files, not pricing. Pin the import list per importer, as I suggested for the route.

* **U-7:** Terms section 8 stays true only while the flag is off in EVERY deployed environment (Privacy R-3, already a condition). Preview deployments with the flag on would make /signup and the OTP path live there against the shared Supabase project; keep the flag unset on previews.

## Added by the 1B2D2D06 read
* G-2 (store PR): once a store exists, `/api/billing/webhook` (publicly reachable by exact path) must
  verify the signature with `HONE_BILLING_WEBHOOK_SECRET` BEFORE reading or acting on anything. A named
  condition of the persistence PR, not a comment.
* G-4 (activation): the flag-ON path is the one that creates Auth rows for any address and CI never
  runs it (its Playwright case self-skips). Run the flag-on Playwright case ONCE on an owned local
  stack, with the paired-target guard, before activation; and close the abuse limits above (RL-1..5,
  U-1) first.
* G-3 (low): the webhook route exports only POST, so an anonymous GET gets Next's 405 where other
  unauthenticated API paths are redirected; the route's existence is fingerprintable (same pattern as
  the Stripe webhook).
* G-5: a missing app-origin env now logs one bounded server line (a fixed code, no address).

## Sandbox implementation update

The milestone-one descriptions above record the original review. HON-87 adds a checkout action for verified users, durable purchase attempts, signed invoice processing, and database-side studio creation. See [Test a paid Hone signup](HON-87-SANDBOX.md) for environment setup, exact sandbox prices, and acceptance. The separate production approval conditions still apply.
