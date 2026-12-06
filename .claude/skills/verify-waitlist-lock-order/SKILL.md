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

Measured on the dev host (2026-12-06): the interleaving search over all 35 scenarios takes 0.50-0.58 s and explores 4,146 states (the largest scenario, redeem + release + admit, has 239). The whole file, including the SQL fidelity reads and the mutants, takes 2.8-3.0 s. It runs in CI's unit lane on every non-docs change, migrations included.

The model does not replace the real-session DB tests. `tests/db/waitlist-replace-lock-order.db.test.ts`, `waitlist-booking-command-locks.db.test.ts`, `waitlist-redeemed-unbooked-exit.db.test.ts`, `waitlist-round-rotation.db.test.ts` and `waitlist-invitation-wall-clock.db.test.ts` run Postgres itself; keep them. The model covers interleavings those tests do not reach, and they cover Postgres behaviour the model assumes.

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

## What it covers, exactly

**State.** One studio `S`, one open admission round `X`. Entry `E` is invited and holds live invitation `I` in round `X`. Entry `E2` is claimed and waiting to be admitted.

**Interactions.** Six programs: `redeem(I)`, `replace(E, I)` twice (two owners), `decline(I)`, `release(E)`, `admit(E2)`. The checker runs every pair (15) and every triple (20) of them, with every interleaving at step granularity. Separately, `replace0363` runs against `redeem(I)` as the #1681 replay. Each run reports one of three violations: a wait-for cycle, a second live invitation for one entry, or a replacement of a redeemed invitation. Reachability tests show the success paths are taken: replace succeeds, either side of redeem vs replace can win, and exactly one of two replaces wins.

**Lock assumptions.**
- A lock step is a row lock that excludes every other transaction. `FOR UPDATE`, `FOR NO KEY UPDATE` and the row lock an `UPDATE` takes are treated alike. A transaction re-locking a row it holds does not block.
- Locks are held to commit or rollback. A refusal rolls back the transaction's writes.
- READ COMMITTED: an unlocked read (the "find which row to lock" reads) sees committed rows plus the transaction's own writes. A read after a lock sees the latest commit.
- A deadlock is a reachable wait-for cycle. Postgres would abort one side with 40P01, and the model counts reaching the cycle as the failure.
- An insert is a new row and takes no lock another transaction can hold.
- The order in which each program first locks `studios`, `studio_waitlist_admission_rounds`, `new_client_waitlist_entries` and `new_client_waitlist_invitations` equals the SQL's, checked against the migrations on every run.

## What it does not cover

Four or more programs at once, a second studio or round, and these are not modelled: foreign-key KEY SHARE locks, the services row `for share` lock, the batch-item and follow-up tables, round rotation into a second round, wall-clock expiry and the proof capability check are not modelled. Postgres's re-check of a row after a lock wait (the requeue race fixed in 8ebd935c4) is not modelled either: an action reads the latest committed row.
