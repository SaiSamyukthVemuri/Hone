# Contributor instructions — Hone

Working agreements for anyone (human or agent) changing this repository. Most rules are enforced by tests, lints and
scripts; this file holds only what they cannot catch. A failing check names its own fix: read it before changing code.

## Proof follows risk

- `npm run ci:plan -- --json` gives the diff's baseline risk tier (T0-T3) and the CI lanes it selects. It is path
  evidence, not semantic proof: **escalate** when the behaviour crosses a higher-risk boundary (data access, grants,
  payments, clinical records, auth), and never de-escalate below what the behaviour needs.
- `npm run verify:changed` runs the focused local checks the diff warrants. Use it instead of choosing test scope by hand.
- Do not spend T3 ceremony (DB resets, negative-control campaigns, concurrency review) on T0/T1 work without naming the
  failure class it catches.
- `npm run verify:prepush` on the exact commit before every push: it proves the committed tree is the tested tree.

## Standards and design

- [ENGINEERING_STANDARDS.md](./ENGINEERING_STANDARDS.md) is canonical for engineering judgment.
- [DESIGN.md](./DESIGN.md) is canonical for product and UI decisions and is subordinate to the standards. Its **LAW**
  items always bind, **CONTRACT** items are the current mechanism, **PILOT** items are bounded experiments, and
  **PRODUCT AUTHORITY REQUIRED** items are proposed, never implemented.
- Before any DB reset or DB test run: [docs/engineering/local-db-testing.md](docs/engineering/local-db-testing.md).

## Migrations

- Take the number from `npm run migration:state` (repo max, next free, pending). Never hard-code a version in a test;
  import from `tests/migrations/helpers/migration-state.ts`.
- Hosted state is declared only in `docs/production/migration-state.json`, updated in the change that records a
  production apply. Other docs reference it instead of repeating a number. Historical apply records are never rewritten.

## CI

- A draft PR defers the heavy lanes; `DRAFT-DEFERRED` on `browser e2e (local stack)` means coverage has not run, not
  that the diff is broken. Mark the PR ready to run it; never weaken a test or push to a draft to make it green.
- A cancelled shard is a budget signal until proven otherwise: check what it completed before blaming the diff.

## Delivery authority

- **Exactly one active watcher per PR head.** Starting a new one requires
  stopping any stale watcher first.
- **Never poll in parallel** with a watcher, and never re-check a running job
  repeatedly. Report only when a run **settles**, or on a genuine
  timeout/failure.
- **A superseded head's watcher must terminate.** When you push a new head,
  cancel the superseded GitHub Actions run rather than letting it burn minutes.
- **Conditional exact-head merge authorization is honoured as given.** If the
  user authorizes a merge at an exact head, merge at that head once CI settles
  green — do not re-ask. A **changed head invalidates the authorization**.
- **No post-merge full CI rerun.** After merging, verify only: branch
  containment, deployment success where applicable, and a clean tree.
- **Green CI is not merge authorization** on its own. It becomes one only
  under the standing routine-merge authorization below.
- **Standing routine-merge authorization** (operator, 2026-11-23). The OPS
  coordinator merges a routine PR for approved work without asking again
  when every one of these holds on the PR's **current head commit**:
  the PR is ready for review (not a draft), and every required lane has
  passed at that head, including the stable `browser e2e (local stack)`
  aggregator (a deferred, cancelled or wrongly skipped lane is not a pass),
  the reviews these delivery rules require for
  that change have passed (the exact-head Codex review and the assigned
  privacy and quality reviews), every review finding is fixed or does not
  apply (threads handled as in *Resolving a thread* below), the release
  records are current, and there is no outstanding hold. "Approved work"
  means work the operator assigned or approved, directly or through a
  recorded plan or task. The merge is pinned to the verified commit: merge
  only if the PR head still equals it. If the head changes, including by a
  base refresh, recheck the new commit and proceed only when it qualifies
  again. Only the OPS coordinator holds this authorization; reviewer and
  lane sessions never merge. After merging, verify the
  deployment where one applies, and report the result to the operator
  with anything they should test.
  This authorization does **not** cover, and these still go to the
  operator for explicit approval:
  - a change that adds or edits a migration file, and any production
    database migration apply;
  - a change to authentication, accounts, access control (row-level
    security, grants, roles), consent, or client-data handling;
  - feature or flag activation, payment or provider changes, live sends,
    customer or team messages, hosted data writes or deletes, and
    infrastructure changes;
  - force-pushes and direct pushes to the production branch;
  - release exceptions, security exceptions, and any finding that needs a
    product decision or an exception to a release requirement;
  - a change to the rules that bound the merger: these delivery rules,
    this authorization, `ENGINEERING_STANDARDS.md`, `DESIGN.md`, the
    pstack adaptation in `docs/engineering/pstack.md`, the CI workflows,
    branch protection, permission settings or credentials.

### Review threads

`npm run eng -- status <pr>` reads CI and Codex review state for one PR at its
exact head. It reports facts only and never merges.

**Codex review comments and threads are evidence, not workspace** (operator
policy, 2026-10-08). Agents never edit, delete, conceal, minimize or otherwise
manipulate a Codex comment or review thread. A deleted comment takes its
finding out of every later read of the PR, including `npm run eng -- status`,
and nothing can tell an agent using the operator's credential from the operator.

**Resolving a thread** (operator standing authorization, 2026-11-19, superseding
the per-thread rule of 2026-10-08). The coordinator may resolve a review thread
only after verifying, on the PR's current head commit, that the finding is fixed
or no longer applies. Before resolving, it posts a reply in that thread naming
the commit verified and the test or code evidence (file and line, or the test
that pins it). That reply is public text: it carries no internal ids, private
paths, tenant or person names, or review labels. When the evidence is
incomplete the thread stays open. A
resolution that needs a product decision or an exception to a release
requirement goes to the operator first. Resolving is the only permitted change
to a thread: its comments are never edited, deleted, hidden or minimized.

### Local test-stack isolation

### Local test-stack isolation

Before mutating DB/browser tests, verify one run-scoped target: source SHA,
Supabase project/container, API and SQL endpoints, and the existing app/mail
and outbound guards. Read back the CLI/container mapping; adjacent port numbers
alone do not establish that two services belong to the same stack.

Use the current paired-target guard in `e2e/helpers/local-env.ts` (#879).
`vitest.db.config.ts` imports it before test collection, including for SQL-only
suites. Set `E2E_SUPABASE_URL` and `HONE_LOCAL_DB_URL` together for an owned
isolated stack. Do not rewrite tracked helper ports, skip the guard, or use a
stale branch that lacks it. Raw GoTrue admin `fetch` calls are writes too.

The config guard checks startup endpoints; it does not sandbox arbitrary test
code or prove physical container identity. For a containment repair, prove
API-only/SQL-only/cross-stack refusal and a valid owned pair, then compare the
frozen shared stack before/after the affected run and require zero delta.
One named owner controls resets. Shared-stack cleanup uses a verified exact-ID
manifest, preserved evidence, rollback dry run and measured execution receipt;
never a blanket reset or email-domain deletion.

### Production

- No production write or migration without explicit, per-change authorization.
- Read-only production SQL is `supabase db query --linked`. Never `db execute`.
- Confirm `supabase/.temp/project-ref` is the intended project before every
  Supabase command.
- An applied migration is **frozen** — never edit it. Write a new one.
