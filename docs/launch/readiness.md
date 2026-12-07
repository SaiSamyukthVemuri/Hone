# Launch readiness

Launch is DONE when all three production holds are lifted: **signup**, **live
billing** and **SMS**. The operator lifts a hold, and only after every item
under it shows closing evidence here. Until then, only work on this checklist
sets priority.

The Linear parent issue mirrors this file, with one child issue per item.
Update the row here and in Linear in the same change.

**Status values:** `open` · `in progress` · `in review` · `blocked` · `done`.
**Evidence** must be checkable by someone else: a CI run, a named test, a
Vercel or Supabase reading with its date, or a merged PR at a named SHA.

**Review rule until Codex returns on 10 Dec**

- Interim reviews come only from a fresh reviewer session that did not build or
  update the branch.
- A review carries over after a main-only update only when a posted
  `git range-diff` shows that the PR's own commits are unchanged.
- High-risk PRs (payments, auth, signup, SMS, migrations, CI selection) also
  need operator sign-off.
- On 10 Dec, Codex reviews everything merged under the interim gate.

## Billing hold

| # | Item | Owner lane | PR / issue | Status | Closing evidence |
|---|---|---|---|---|---|
| B1 | Combined #1878 + #2078 staging build, deployed SHA recorded. Cancellation reruns: the two scenarios that needed the separate fix, normal cancel, undo cancel, cancel during setup, delayed and replayed webhooks | stripe-combined | #1878, #2078 | done (staging) | Combined commit 78bf2c1ad (#1878 head + #2078 + main bb0d57e72 + one test-mock fix). Staging deploy READY 7 Dec 15:25Z; all 4502 deployed files match the commit. Both hold-cancel scenarios, normal cancel and undo, immediate cancel, cancel during setup, access until the paid-through date, Stripe matching Hone for 6 subscriptions, and 18/18 replayed or delayed webhooks all PASS. Follow-up: `billing_cancel_schedule_unmatched` logs a false error on correct cancels (millisecond vs whole-second timestamps) |
| B2 | First-studio creation and setup recovery each pass 3 times in a row | stripe-combined | #1878 | done (staging) | 7 Dec on 78bf2c1ad: first studio 4/4 fresh runs, setup recovery 3/3 fresh runs. The earlier repeat failures were `net::ERR_NETWORK_CHANGED` from another lane's local Supabase stack starting containers on the same host, not Hone; those rows passed on rerun |
| B3 | Double-charge investigation in `session-payment-charge.ts`: reproduce with a failing test, then fix | unassigned (next heavy slot after B1) | — | open | Failing test at the base, passing at the fix SHA |
| B4 | Conditional live late-cancellation fee: studio opt-in, client accepted the policy before the visit, inside the window in studio time, one fee per appointment, amount from the studio setting | unassigned | — | open | Unit and DB tests for each condition; staging run |
| B5 | Database guards: charge-status transitions; consent signatures can't change once written; invitations are final once revoked, accepted or declined; `declined_at` is write-once | unassigned (heavy slot after B1) | — | open | DB tests that fail without each guard; migration sealed and approved |
| B6 | #2087 (split-payments pilot admin control) fixed, re-reviewed and merged | checkout-receptionist | #2087 | in progress | Fresh interim review CLEAN at the merged head; operator sign-off; merge SHA |
| B7 | #2089 (receptionist desk checkout, 0434) fixed, re-reviewed and merged | checkout-desk | #2089 | in progress | Fresh interim review CLEAN at the merged head; operator sign-off; merge SHA |
| B8 | Test-mode guard: self-serve cannot run in production on test billing | selfserve-hardening (after #2076 merges) | — | open | Unit test that fails without the guard; merge SHA |

## Signup hold

| # | Item | Owner lane | PR / issue | Status | Closing evidence |
|---|---|---|---|---|---|
| S1 | #2076: sign-in cookie uses its own signing secret (`SIGNIN_BROWSER_COOKIE_SECRET`), plus the code comment and ops alert fixes | signin-limits | #2076 | in progress | Secret set in Vercel Production and Preview on 7 Dec (separate values); test that fails if the secret equals `APPOINTMENT_SIGNING_SECRET`; fresh interim re-review; merge SHA |
| S2 | #2074 synced with main; migration 0433 through the seal-and-approve process | OPS; migration packaging | #2074 | in progress | Range-diff carry-over posted on the PR; CI green at the synced head; 0433 seal named in the operator's approval; hosted apply recorded in `docs/production/migration-state.json` |
| S3 | `/signup` rate limiter, with identical responses for known and unknown addresses | selfserve-hardening (after #2076 merges) | — | open | Tests for the limit and for identical responses |
| S4 | Studio-name and booking-link impersonation migration (reserved words, DB constraint) | unassigned | HON-157 | open | DB test where a direct API write of a reserved slug is refused; seal approved |
| S5 | Per-studio invite cap of 50 a day; a pending invitation never blocks a purchase (it is auto-cancelled) | selfserve-hardening | — | in progress | Unit and DB tests for both rules |
| S6 | `noindex` on new self-serve booking pages until reviewed | selfserve-hardening | — | in progress | Test asserting the robots meta on a new page |
| S7 | Small fixes: one `clientIpFromHeaders` that ignores client-settable headers; a redirect normalizer that refuses `//host`; `timingSafeHashEqual` / `readCapability` return false on non-ASCII | #2075 covers the `//host` redirect; others unassigned | #2075 | in progress | Tests for each fix; merge SHAs |
| S8 | Auth email delivery confirmed. Practitioner sign-in codes and links use Supabase's built-in mailer (2/hour project-wide), so custom SMTP is required | operator (dashboard) + OPS (verify) | HON-157 | open | Supabase SMTP reading dated; staging sign-in check with the delivered email |
| S9 | Second admin account added back to both admin lists | OPS | HON-157 | in progress | Both lists updated in Vercel on 7 Dec; admin access confirmed for both accounts after the next production deploy |

## SMS hold

| # | Item | Owner lane | PR / issue | Status | Closing evidence |
|---|---|---|---|---|---|
| M1 | #2077: texting limited to Canada and US numbers, and STOP checked before Verify codes | sms-2077 | #2077 | in review | Fresh interim review CLEAN at 94689403df; operator sign-off; merge SHA |
| M2 | #2015 STOP flow: text START to get texts, or join with texts off and get email only; never reveal a STOP | sms-2077 | #2015 | in progress | Tests for both paths and for the non-disclosure |
| M3 | #1997, #1998 and #2012 wiring | sms lanes | #1997, #1998, #2012 | blocked (SMS hold) | Merge SHAs after the operator's per-PR release |
| M4 | Hone's Verify service created, Fraud Guard on, service SID recorded in HON-157 | operator | HON-157 | open | Twilio reading dated; SID recorded in HON-157 |
| M5 | Hone Synthetic Twin subaccount: Verify locked to Canada and US | operator | HON-157 | open | Twilio geo reading dated |

## Cross-cutting

| # | Item | Owner lane | PR / issue | Status | Closing evidence |
|---|---|---|---|---|---|
| X1 | Golden paths #2085 merged, with control B proven | golden-paths | #2085 | in progress | Control B negative run; merge SHA |
| X2 | Performance: middleware under 20 ms, `/dashboard` under 300 ms, other main pages under 200 ms p75 in Vercel, and every click visibly responds within 100 ms. #2071 merged (stale signed-in dashboard cache fixed first) | perf; main-e2e-regress (#2071) | #2071 | in progress | Vercel p75 readings dated; #2071 merge SHA |
| X3 | #1935 merged after the pilot iPad retest and the 0411 apply | chloe-lane | #1935 | blocked (iPad retest; 0411 apply) | Retest note; 0411 recorded in the ledger; fresh interim review CLEAN; merge SHA |

## Heavy-slot order

1. B1 Stripe combined run.
2. B5 database guards and the B3 double-charge test.
3. Generated DB types.
4. Everything else.
