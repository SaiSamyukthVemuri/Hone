## Default development workflow

Use pstack for all Hone development work. Before starting a task, read
[Hone's pstack workflow](docs/engineering/pstack.md), then load the upstream
entry point and the relevant playbook as directed there. Apply it to the current
task; do not require the operator to repeat a slash command.

`ENGINEERING_STANDARDS.md`, `DESIGN.md`, repository delivery rules, and the
operator's current authorization take precedence over upstream defaults.

## What done looks like

A change is done when its committed tree passes `npm run verify:prepush` and CI
is green for every lane `npm run ci:plan` selects. A change that touches a golden
path is done only when that path's proofs pass. Rules a machine can check live in
code, not here. When a check fails, its message names the fix.

## Golden paths

These flows must always work. The registry is
[`scripts/golden-paths.mjs`](scripts/golden-paths.mjs). It names each path's owner
files, formal model, end-to-end spec, DB-write test and fuzz suite. CI reads it, so
a change to an owner file runs that path's proofs automatically.

| Path | What must work |
|---|---|
| `auth` | A team member is invited, signs in, accepts, and lands in their studio |
| `public-booking` | A client books online and gets a confirmed appointment |
| `intake` | A client fills in the intake form and the practitioner reviews it |
| `treatment-memory` | The practitioner charts the visit and sees the last treatment next time |
| `self-manage` | A client cancels or reschedules from the emailed link |
| `portal` | A client signs in to the portal by magic link and signs consent |
| `billing` | A visit is charged once, and the payment reconciles |
| `waitlist` | A waitlisted client is invited, redeems the invitation and books |

`npm run golden:paths -- <files>` lists the paths a diff touches.

## Commands

```bash
npm run ci:plan -- --json        # lanes and risk tier for this diff
npm run verify:changed           # the focused local checks this diff warrants
npx vitest run tests/golden      # golden models, conformance, fuzz, registry, guards
npm run golden:check             # drift lock and guard ratchet
npm run golden:lock              # re-record the drift lock after updating a model
npm run verify:prepush           # the committed tree, before every push
```

## Laws

The base laws are ADRs in [`docs/decisions/`](docs/decisions/):

- [golden-0001](docs/decisions/adr-golden-0001-one-canonical-path.md): one canonical path per user flow.
- [golden-0002](docs/decisions/adr-golden-0002-one-owner-per-concept.md): one owner per concept.
- [golden-0003](docs/decisions/adr-golden-0003-golden-paths-change-with-proofs.md): a golden path changes only with its proofs passing.
- [golden-0004](docs/decisions/adr-golden-0004-linter-is-unbypassable.md): the linter is unbypassable.

## DRAFT-DEFERRED

A draft PR does not run the heavy lanes (database, browser shards, payment,
mobile, Google, storage-photos, webkit). When the diff needs any of them, the
stable `browser e2e (local stack)` check **fails** with
`DRAFT-DEFERRED: draft PR: required coverage for this diff was deferred.`

- It means required coverage has **not run**. It is not evidence of an
  application defect.
- Do not weaken tests, and do not rerun or push to the draft to make it green.
- Mark the PR ready for review when you want full verification; the
  `ready_for_review` run executes the required coverage on the same head.
- The PR is **not mergeable** until all required coverage has passed.
