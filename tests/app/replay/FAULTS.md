# Delivery and retry regression seeds

Run `npm run test:faults` and `npm run test:replay`. Select a case with
`npm run test:faults -- -t 'seed 3106'`. The SQL cases below use the native
database suite on an isolated test stack.

Each seed selects a fixed fault schedule and supplies fixture data such as a key,
identity, or clock value. The numbers stay with the scenarios when the tests move.
The tests use synthetic records and intercept provider calls. The worker test
terminates a real Node worker. The database, leases, and provider state are simulated.

## Failures reproduced before the fixes

| Seed | Trigger and observed failure | Result after the fix |
| --- | --- | --- |
| 1101 | An hour-late Stripe enable event reopened a restricted account. | The handler reads the current account and keeps it restricted. |
| 1103 | An older restriction reversed activation. | The account stays enabled with the original activation time and one connection event. |
| 2101 | Google accepted a create, lost the response, and received a redundant patch. | The worker checks the owned event and binds the existing version. One create. |
| 2102 | Google accepted an update, lost the response, and received a second patch. | The worker confirms the matching version and saves its ETag. One patch. |
| 3101 | The first email request remained open after the retry recovered its receipt. | The deadline aborts the request. The original key recovers one receipt and the queue drains. |
| 3103 | A different payload under an accepted email key allowed a fresh send without confirmation. | The job records the conflict and requires delivery review before requeue. |
| 3104 | A refusal after an accepted but timed-out email hid the earlier possible delivery. | The job retains the refusal and requires delivery review. |
| 3105 | A recipient refusal masked a second recipient's key conflict. | The key conflict takes precedence and requires delivery review. |

[Stripe webhook tests](../stripe/webhook-delivery.faults.test.ts) ·
[Calendar tests](../../lib/google-calendar/sync/operations.test.ts) ·
[Email tests](../../lib/platform-leads/alert-delivery.faults.test.ts)

### Changed form payloads

Each of these [creation tests](create-actions.test.ts) reproduced a second row.
The old record ID depended on the payload. The new ID depends on the studio,
actor, operation, and submission key. The server compares the normalized values
with the saved row. A conflicting request fails, leaves the first row and email
count unchanged, and allows an exact retry.

| Seed | Form | Changed field |
| --- | --- | --- |
| 4101 | Portal message | Body |
| 4102 | Portal reply | Body |
| 4103 | Pinned note | Text |
| 4104 | Client price | Price |
| 4105 | Client tag | Label |
| 4106 | New client | Name |
| 4107 | Calendar client | Phone |
| 4108 | Consent draft | Body |
| 4109 | Treatment plan | Suggested visit count |
| 4110 | Treatment stage | Visit length |
| 4111 | Service | Default duration |
| 4112 | Sterile item | Description |
| 4113 | Disinfectant | Concentration |
| 4114 | Exposure incident | Action taken |

The check requires a submission key and a retained row. If someone later edits
the row, an old retry can return a conflict. For these 14 actions, an older form without a key
asks the user to refresh and check for a saved record before trying again.
No write or email occurs on that path. Seeds 4201 through 4214 use the same
form order as 4101 through 4114 with only the framework action ID present.
Before the fix, both requests could insert records.

## Recovery controls

| Seed | Required end state |
| --- | --- |
| 1102 | A canceled refund stays canceled when the older creation event arrives. Both events finish, and replays add no transitions. |
| 1104 | A failed Stripe read releases the claim. Redelivery after an hour completes once. |
| 2103 | A stale create after cancellation leaves the link deleted and makes no Google write. |
| 2104 | The next calendar worker waits for the abandoned lease to expire, then syncs once. |
| 3102 | A lost database response after saving an email leaves the frozen content available to the next worker. |
| [3106](../../lib/platform-leads/worker-exit.faults.test.ts) | The worker dies after the database saves the message and before the send. Recovery delivers once after lease expiry, settles once, and drains the queue. |
| 4115 | Two concurrent portal messages with different bodies share a key. Only the winner publishes and sends email. |
| [5101](../../lib/billing/stripe-error-outcome-charge.test.ts) | A timed-out card charge recovers at the one-hour retry boundary. One provider charge and one successful ledger update remain. |

Seeds 3103, 3104, and 3105 end with a failed job, a released lease, and a
possible-delivery flag. A person must check delivery before authorizing a fresh
send. The tests do not establish that every recipient received the message.

## Operator review and settings

- Seed 3107 exposed a preselected retry for a possibly delivered lead alert.
  A reviewer must now explicitly confirm receipt or verify non-delivery.
  Acceptance stays terminal. Seed 3108 checks that verified non-delivery
  advances the generation once. Both decisions write one audit event.
- Seed 6101 exposed an extra version increment on consent-template replay.
  Editors submit the version they loaded. Matching replays converge, while a
  conflicting stale edit leaves the winner unchanged.

## Additional reproductions and controls

| Seed | Observed failure or control | End state to verify |
| --- | --- | --- |
| clinical-01 through clinical-04 | Duplicate laser passes, electrolysis passes, standalone blocks and notes without drafts | One retained record per submission. Different contents under a used key cannot replace it. |
| clinical-05 | A late receipt closed the next note editor | The next draft survives and history contains one entry. |
| books-04, books-06, books-13 | Repeated import and categorization audits, duplicate receipt upload | One effect per intent. |
| books-17 through books-19 | Expense, income and recurring submissions accepted changed content | The original survives and the caller sees a conflict. |
| books-01, books-20, books-21 | Controls for a new purchase, missing metadata and changed receipt bytes | A new key permits another purchase. An hour-late retry repairs metadata without replacing the file. |
| 6201 | A second wizard start duplicated analytics and could reopen completed work | One start, no regression. |
| 6221, 6222 | Replaying a waitlist proof issued another challenge | Reuse the challenge and respect supersession. |
| 6233 | Claiming two waitlist entries consumed four | A retry consumes no further entries. |
| 6234, 6235 | Recurring break creation, including the inactive case | Exactly one rule for either value. |
| 6236, 6237 | Double feed rotation and duplicate studio tax IDs | Rotate once without saving a plaintext token. Create one tax. |
| 6301 through 6303 | Repeated charge analytics for ordinary and split charges, duplicate fee alerts | Record a single effect for the winning transition. |
| 6322, 6324, 6325 | A lost Connect create response, a subsequent database outage or a retry after 25 hours could create another account | Preserve the first claim. Reuse its key inside 20 hours. Require review after that. |
| 6401 | A late portal replay could invalidate a newer hold | Return the original hold or refuse stale input. |
| 6402, 6403 | Duplicate signup links and messages, plus a spent-token control | One issuance. Never revive a spent token. |
| 6501 | Duplicate intake messages, changing expiry and false success after lost settlement | Keep the URL and provider key stable. Settle once, reject recipient changes and flag old ambiguous sends for review. |
| admin-01 through admin-04 | Duplicate demo and resolution audits, repeat test alerts and sends after a failed claim | One audit per transition and one message per persisted test intent. |

## Visit payments and refunds

[Native regression seeds 6331, 6332 and 6333](../../db/visit-payment-commands.db.test.ts)
cover changed payment notes, refund types and refund reasons. Each returned a
success receipt for different input in the previous SQL. An isolated PGlite
run on seeded records confirmed all three failures, all three conflicts after
0718, and all three failures again after rollback. Identical retries kept the
first IDs. The new checks compare the normalized fields and original actor
inside the existing transaction. No new query or lock is required.

[Seeds 6341 through 6349](../visit-payment-actions.test.ts) exercise paired
split payment commands and refund checks with scripted database results.
Both pending refund calls can reach the provider adapter. They must carry
the same refund ID, and a settled recheck cannot dispatch again.

Seeds 6351–6352 race first, additional and existing studio checkouts against a
simulated generation lease. One caller binds the checkout and one gets the
pending notice. Seed 6353 verifies that both restart calls derive the same
provider key from the restart ID and expiry. Seed 6354 permits independent
billing portal sessions and checks that opening a hosted invoice only reads
it. This invoice redirect is classified as a read. Seed 6355 checks that
concurrent period-end cancellations process one change.

## Card setup

- Seed 6361 lost the response after Stripe accepted a SetupIntent. The
  minute-based key changed on retry and the provider simulator created two
  intents. The mounted portal form now retains a random submission ID across
  transport errors. The browser check repeats the click an hour later.
- Seed 6362 started two deliberate card changes in one minute. They got the
  same intent before the fix. New forms now get separate provider keys scoped
  to the studio and client.
- Seed 6363 rejects a missing or malformed ID before provisioning. Seed 6364
  checks that the booking flow continues to use the hold and signature, and
  resumes a bound setup without creating another one.

These tests cover retries of the same form within the provider key lifetime.
A fresh form represents a new card setup. No card numbers are used.

## Public leads and independent browser sessions

Seed 6601 produced two leads and two alerts from the same demo request in the
original 0213 command. With 0719 the keyed overload retained one of each,
rejected changed details, and permitted a new submission for the same email.
The PGlite rollback preserved both intentional leads and their alerts.
The native lead action test checks concurrent clients. Seed 6602 checks the
existing early-access duplicate result. Seed 3109 races operator decisions
against the same generation.

Run `node --test tests/browser/replay.mjs` with the project Playwright browsers
installed. These offline tests bundle the real forms and intercept the actions.
Seed 6603 checks two Chromium tabs and a separate mobile WebKit context at a
fixed instant. A shared, server-issued service intent retains one key across
sessions. A deliberate second save in each page gets its own fresh key.
Seed 6604 loses the first demo response and checks that the next request
keeps the original key. The test uses no app server or remote backend.

Other controls cover onboarding completion (6202), dismissal and restoration
(6203), SMS opt-out after a preference change (6204), manual and imported
waitlist entries (6223–6224), availability and consent (6225–6227), quick
calendar blocking (6238), and repeated rollout commands (6605). The command
fixtures supply the database responses for a winner and a replay.

## Staff intake requests

Seeds 6502 and 6503 both inserted two forms before the fix. A new request now
binds the actor, studio, client and intended recipient in the same transaction
that issues the form. A retry reopens that receipt. A different request can
still intentionally issue a fresh form. The first email shares the existing
resend settlement path. Seed 6504 loses the initial provider response or the
database settlement, then recovers one hour later with one form, one email
and one settled receipt. When two assisted sessions both see no form, the
database rechecks after locking the client and shares the open intake.

Seed 6505 resumed an open intake without binding the request. A retry after
submission created a replacement. Both new and resumed assisted requests now
use the same database command and refuse retries against terminal forms.

The 0724 PGlite exercise checked recipient conflicts, duplicate settlement,
intentional repeats, assisted reuse, refusal after submission and rollback
without loss of the original forms. The multi-connection cases live in the
[native owner command suite](../../db/owner-command-receipts.db.test.ts).

## Additional paired commands

Seeds 6701–6705 check booking confirmations, invitation conversion, postcare
and manual fee preparation. Seeds 6706–6707 check one clinical replacement
and retirement. Seeds 6708–6715 check invitation and notice delivery,
preferences and one-time sign-in. Seeds 6716–6719 cover settlement,
completion, waiver and fee receipts. Seeds 6720–6731 exercise concurrent
access changes, agreements, purchase reconciliation and fee notices. The
database and provider substitutes model the outcomes of a winning claim,
a refused claim or an identical assignment. Assertions cover the action
responses, retained state or messages sent for those outcomes.

## Google Calendar provisioning

Seeds 6801–6803 exposed two calendar creates for concurrent owners of the
same attempt, a second create after a lost response and delayed listing,
and an unnecessary claim after a failed preflight. Only a fresh claim can
create. An existing claim can adopt a uniquely matching calendar. Check
again after a delayed response. If the calendar stays missing, support must
verify the provider outcome before any reset. A crash after claiming but
before the provider saw the request has the same ambiguity.

Seeds 6804–6809 cover definite rejection, destination assignment races,
stale release, a match on a later page and a repeated page token.
Seeds 6810–6813 cover sign-in challenges, disconnect and owner selections.
Independent authorization starts deliberately issue independent challenges.
All Google requests in these tests are simulated.

## Quick import

Seed 6901 created two batches from one submission. Seeds 6902–6905 cover
one or two rejected history writes and failed or zero-row completion.
Previously a retry could skip clients already inserted and lose their
history. Migration 0725 commits the batch, clients, history and receipt
together. Seed 6906 checks the first receipt after a lost response, even
when a fresh preview would now skip every client. A changed paste under
that key is refused. Reuse the same preview for a retry.

## Concurrent forms and storage

Seeds 7001–7031 exercise action pairs for tax, login, scheduling, photos,
intake, invitations, consent, machines, payments, exports and settings.
These include deliberate repeat downloads and provider or database outcomes
such as one successful claim and one stale request. They check the caller
contract. The tests do not independently establish a provider's or command's
implementation of those outcomes.

- 7018 previously appended two portal signatures. Consent now reuses a scoped
  signature ID. Booking uses the hold, client and template snapshot. 7118 checks
  a changed name, an old form and a deliberate new signature. 7218 protects
  a newer card authorization from an earlier receipt.
- 7110 previously wrote two photos for a legacy form without an upload ID.
  It now asks for a refresh. 7010 covers a real overlap at the storage call.
  7210 rejects different stored bytes and a different uploader. The comparison
  adds a download only on recovery. In 7310 a missing object previously
  allowed different bytes to replace the original. Migration 0727 binds the
  sanitized file digest and clinical context before storage. Only the matching
  file can repair the missing object. Under 7410 an old row without a digest
  and no object to compare requires operator review.
- 7101 exercises both retries of a tax notice. 7117 exercises a machine pick.

Seed 7217 replayed the original single-group command twice. PostgreSQL
allocated two groups. Migration 0726 reserves the scoped key after verifying
the route and actor. The group and receipt commit together. Changing the
readings under the same key is refused. No mounted UI still calls this older
action, which now requires an explicit retry key for valid submissions.

## Scope of the evidence

At main b9a2cb4a5c the [census](action-census.test.ts) exercises 399 exports
twice at frozen time with dependencies unavailable. The [fixture index](action-fixtures.ts)
maps all 351 writes to paired positive fixtures. There are also
47 reads and one disabled export. The earlier 305 included 260 retained writes (260 paired),
39 reads, one disabled export and five removed exports. New exports account for
the difference. An index entry establishes where to look for a success test.
It cannot prove database isolation or exactly-once delivery.

Seed 3106 terminates a Node worker thread with simulated storage and transport.
[Seed 6506](../../replay-sql/README.md) kills a child process after a committed
reservation and reopens file-backed PostgreSQL twice to verify settlement. Provider tests use controlled substitutes. Separate disposable PGlite
0.6.4 checks executed 0711–0719 and 0724–0727 and their rollbacks with synthetic dependencies.
They reproduced the pre-fix portal and tax duplicates and exercised replay,
conflict and recovery. These checks use a single PostgreSQL session. Before
release, run the native database tests including concurrent connections and
role checks, browser tests with independent sessions, and provider sandbox
recovery checks on the assembled candidate. Keep ambiguous deliveries under
review until the provider outcome is known.

## Integration notes for OPS

A dry merge against main b9a2cb4a5c included #2690 and its contention tests.
Keep the Stripe, Twilio, security and HON-109 work ahead of these drafts.
The following open changes overlapped at review time. Recheck after they land.

- #2668 changes split card preparation. Keep the displayed-balance check for
  fresh intent as well as currency, appointment and amount validation when
  re-reading the winning attempt after a lost insert race.
- #2421 changes inbound SMS. Keep the check for a lifted stop before iterating
  matched clients and the update result check before emitting effects.
  Reconcile the 0710, waitlist, booking review and subscription checkout
  tests, permission registry and derived migration files. Move the regression
  from new-studio-texts if SMS retires that file. Intake uses 0724 to leave 0720–0723 for SMS.
  Drop each reservation marker when integrating its corresponding migration.
- #2664 and #2670 touch VisitBooking, portal card setup and their tests.
  Verify the page owner on both actions before using the scoped key. Retain
  the key across transport retries and keep the new booking validation.
- The dry merge was clean for #2685 and #2686. The four paths changed by
  #2682 relative to its own insurance-claims base have no overlap here.

A warmed local measurement of the actual submissionId helper over seven
20,000-call batches took 7.47 microseconds per call at the median. This excludes
network and database latency. Measure those separately on the release candidate,
especially the current-account lookup for Stripe account events, the conditional
onboarding update and the intake reservation before email dispatch.

For a local CPU check, the visit and command fixtures ran in disposable
PGlite databases. Each batch warmed up for 30 calls before timing 100
calls with Node 24 thread CPU usage. Over eight batches alternating the old
and new commands, median CPU per identical payment retry was 0.67 and 0.69 ms.
Refund retries took 0.73 and 0.72 ms. Over seven batches, a fresh tax save
went from 0.71 to 1.01 ms. Reserving a photo took 0.88 ms in place of a
0.61 ms metadata lookup. SHA-256 on a synthetic 1 MiB buffer took 3.58 ms
per call across seven batches of 50. These are local measurements with
small tables, synthetic dependencies and no contention. They do not predict
native database, provider or end-to-end response times.
