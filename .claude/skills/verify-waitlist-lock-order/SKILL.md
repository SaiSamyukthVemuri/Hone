---
name: verify-waitlist-lock-order
description: Model-check the waitlist invitation commands for deadlocks and double invitations. Use when a change touches replace, redeem, decline, release, admit or issue for new-client waitlist invitations, or any SQL lock in those functions.
---

# Verify the waitlist invitation lock order

**Property.** No interleaving of the invitation commands deadlocks, an entry never has two live invitations, and a redeemed invitation is never replaced.

**Harm.** A deadlock aborts an owner's replace or a client's redemption with an uncaught 40P01 (this shipped in 0363 and was fixed by 0364, #1681). A double invitation lets two people book one seat. A replaced redemption takes a booking away from someone who already claimed it.

## Run it

```bash
npx vitest run tests/formal/waitlist-invitation-locks.test.ts
```

It runs in about a second, and in CI's unit lane on every non-docs change, migrations included.

## When a change touches this

The model covers these SQL functions, at their latest definition in `supabase/migrations/`:

| Program in `tests/formal/waitlist-invitation-locks.model.ts` | SQL function |
| --- | --- |
| `redeem` | `redeem_new_client_waitlist_invitation_verified` |
| `replace` | `replace_waitlist_invitation` (and its calls to release, requeue, claim, issue_scoped) |
| `replace0363` | the same function as of `0363_waitlist_batch_and_replace.sql`, kept as the deadlock replay |
| `decline` | `decline_new_client_waitlist_invitation` |
| `release` | `release_new_client_waitlist_entry` |
| `admit` | `admit_new_client_waitlist_entry` |

Last confirmed that the model describes the SQL at commit `06c27c6d832e6e1a9e5db69c1ac2e767c995f0bc`. Move this forward only after you have read the changed functions and confirmed the model still describes them.

## Reading a failure

- **`the model takes locks in the order the SQL does` fails.** A migration changed which table a command locks first. The test reads the SQL directly, expanding nested `public.` calls. Update the program in the model to the new order, then rerun. If the interleaving tests then fail, the SQL change is the bug: do not reorder the model back to make it pass.
- **An interleaving test fails.** The message is the shortest trace to the bad state, one step per line, in the words of the SQL (`lock entry E`, `release: stamp released`). `no deadlock (wait-for cycle A -> B)` means A waits on a row B holds and B waits on A. Postgres aborts one of them with 40P01. Replay the trace against the SQL before blaming the model. A step the model treats as one action must be one statement under the same locks in the SQL.
- **A test under `the model catches the bugs it exists for` fails.** The checker or an invariant has lost the ability to fail. Fix the checker, never the mutant.

## What it does not cover

One studio, one admission round, two entries, and every pair and triple of the six programs. Locks are row-exclusive. Foreign-key KEY SHARE locks, the services row `for share` lock, the batch-item and follow-up tables, round rotation into a second round, wall-clock expiry and the proof capability check are not modelled. Postgres's re-check of a row after a lock wait (the requeue race fixed in 8ebd935c4) is not modelled either: an action reads the latest committed row.
