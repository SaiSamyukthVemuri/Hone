# ADR golden-0003: a golden path changes only with its proofs passing

| Field | Value |
|---|---|
| **Status** | ACCEPTED, 2026-12-07 |
| **Decided by** | Operator directive (golden-path lock) |
| **Enforced by** | `tests/golden/*.golden.test.ts`, `tests/golden/machine.ts`, `tests/golden/drift-lock.json`, `tests/golden/registry.test.ts`, `tests/golden/fuzz/`, the browser and payment lanes |

## Law

A change to a golden path's code passes all of its proofs in CI:

1. **Formal model.** `tests/golden/models/<path>.model.ts` states the path's state machine and
   invariants. `tests/golden/machine.ts` explores every reachable state, TLC-style, in the unit
   lane with no JVM. Each model ships must-fail mutants. A mutant that passes means the checker
   went blind, and the suite fails.
2. **Conformance.** Each model's test reads the real migration SQL and TypeScript. It asserts
   that the status domain equals the CHECK constraint, that the model's edges equal the SQL
   transition table, and that the guards the model assumes are present.
3. **Drift lock.** `tests/golden/drift-lock.json` records a hash of every modeled surface: the
   comment-stripped SQL function body, the CHECK values and the TypeScript declaration. A change
   to that code with no change to its model fails CI. `npm run golden:lock` refuses to re-record
   a surface whose model is unchanged.
4. **DB writes.** Where the path writes to the database, a DB test records the real rows a run
   writes and checks each one against the model's invariants.
5. **End to end.** One browser (or fake-Stripe payment) spec per path, on a seeded database.
   Owner files select it automatically.
6. **Fuzz.** Each input boundary gets a seeded injection corpus (SQL, PostgREST filter syntax,
   LIKE wildcards, unicode, path traversal, open redirect, prompt injection). Each suite also
   proves that valid input still passes.

## Fix path when the lock fails

Update the model to describe the new behaviour. Keep its mutants failing and its conformance
green, then run `npm run golden:lock` and commit the lock. Every failure message names this.
