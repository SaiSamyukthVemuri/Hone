# Delivery and retry regression seeds

Run all seeded cases with `npm run test:faults -- -t 'seed '`. Run one with
`npm run test:faults -- -t 'seed 3106'`. Run the surrounding tests with
`npm run test:faults`.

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
