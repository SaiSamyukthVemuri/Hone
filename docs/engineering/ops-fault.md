# Reproduce a lost request or reply

Run from the repository root with installed dependencies.

```sh
node_modules/.bin/vitest run tests/eng/ops-fault --no-file-parallelism --maxWorkers=1
```

Use synthetic records and the existing test adapters only. The billing test uses
the offline subscription rehearsal, including its network guard, local mailbox
and in-memory commands. The SMS test uses the provisioning fake and the draft
test uses a virtual clock. These tests exercise application decisions. They do
not establish PostgreSQL transaction behavior, live delivery or production timing.

## Build a schedule

Pass a list of events, ordered attempts and an async handler to `replay` from
`tests/eng/ops-fault.ts`. Each attempt names a zero-based event index. Repeat
an index to retry the same event or change the index order for delayed arrivals.
The handler must invoke an isolated local adapter. The helper itself does not
isolate the network.

| Delivery | Handler runs | Caller gets the reply |
| --- | --- | --- |
| `drop-request` | No | No |
| `lose-reply` | Yes | No |
| `deliver` | Yes | Yes |

The optional fourth callback receives each delivered reply and its index.
The trace keeps only the schedule and indexes that never received a reply.
Replay `trace.attempts` against a fresh fixture with the same event order.
A refusal is a reply. Verify the final business outcome independently, such
as one studio and one receipt after the same invoice arrives 21 times.
Unhandled exceptions fail the test even when a reply was scheduled to disappear.

When the caller implements its own retries, wrap the fake operation in
`transmit(delivery, invoke)` instead. Both types of loss reject the promise.
The draft test demonstrates a lost acknowledgement followed by another edit
and a dropped retry without advancing wall-clock time.
