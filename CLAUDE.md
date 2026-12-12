# Contributor instructions — Hone

Working agreements for anyone (human or agent) changing this repository. Everything a
test, lint or script can check lives there, not here; `CONTRIBUTING.md` lists the
commands. A new rule becomes a check, not a paragraph
(`docs/reviews/agent-instructions-ablation-2026-12/RESULTS.md`).

## Default development workflow

@docs/engineering/pstack.md

## Standards and verification

- `ENGINEERING_STANDARDS.md` (risk tiers T0-T3) and `DESIGN.md` are canonical
  and are read when a task touches them. `npm run ci:plan -- --json` gives a
  baseline tier, never semantic proof: escalate when the behaviour crosses a
  higher-risk boundary, and never de-escalate on the classifier's word.
- Before any DB reset or DB test run, read `docs/engineering/local-db-testing.md`,
  and run it only against your own isolated stack (below).
- Verify the **committed** tree, not the working tree: `git add -A`, commit,
  then `git diff HEAD --exit-code` must be empty and `npm run verify:prepush`
  must pass on that exact commit before every push.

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
  for a routine PR under the *Canonical merge authority* below.
- **Canonical merge authority** (operator, 2026-12-12; replaces the
  2026-11-23 standing routine-merge authorization). This section is the
  canonical merge rule. Agent memory and handoff notes only point here, and
  this section wins over any of them.
  - **Routine approved PRs** merge through the OPS coordinator. The operator
    is **not** asked to approve each routine PR. The coordinator merges one
    when **all** of these hold on the PR's **current head commit**:
    - the work is approved, meaning the operator assigned or approved it,
      directly or through a recorded plan or task;
    - the PR is ready for review, not a draft;
    - every required lane has passed at that exact commit, including the
      stable `browser e2e (local stack)` aggregator. A deferred, cancelled or
      wrongly skipped lane is not a pass;
    - the independent reviews these delivery rules require for that change
      are complete at that commit: the exact-head Codex review and the
      assigned privacy and quality reviews;
    - every finding is resolved or validly dispositioned, with threads
      handled as in *Resolving a thread* below;
    - the release records are current;
    - no hold applies;
    - the merge is pinned to the verified commit: merge only if the PR head
      still equals it.

    Only the OPS coordinator holds this authorization; reviewer and lane
    sessions never merge. After merging, verify the deployment where one
    applies, and report the result to the operator with anything they
    should test.
  - **Non-routine PRs** merge only after the operator writes
    `I sign off at <full commit SHA>` for that exact commit. A PR is
    non-routine when it:
    - adds or edits a migration file;
    - changes payments;
    - changes authentication, accounts, access control (row-level security,
      grants, roles), consent, or client-data handling;
    - changes infrastructure, a provider, a feature or flag activation,
      live sends, customer or team messages, or hosted data writes or
      deletes;
    - changes the engineering or approval rules that bound the merger:
      these delivery rules, this authority, `ENGINEERING_STANDARDS.md`,
      `DESIGN.md`, the pstack adaptation in `docs/engineering/pstack.md`,
      the CI workflows, branch protection, permission settings or
      credentials.
  - **A changed commit invalidates the approval**, including a change made by
    a base refresh. Recheck the new commit and proceed only when it qualifies
    again. A sign-off at an older commit does not carry over.
  - **Green CI is not authorization** for a non-routine merge.
  - **Separate authorization:** each of these needs its own explicit operator
    authorization, and a merge sign-off never covers them:
    - a production migration apply;
    - live payments;
    - live sends;
    - provider changes;
    - feature activation.
  - **These still go to the operator for explicit approval:**
    - force-pushes and direct pushes to the production branch;
    - release exceptions and security exceptions;
    - any finding that needs a product decision or an exception to a
      release requirement.
  - **No bypass:** neither Codex nor an agent using the owner's GitHub
    identity may bypass these requirements.

### Findings and follow-ups go to Linear, never GitHub issues

(Operator rule, 2026-12-07.) Never open a GitHub issue. Every bug, finding or
follow-up goes into Linear, team Hone, written with the template in the Linear
document "How Hone uses Linear (start here)". Link the Linear issue from the PR
that found it or fixes it. Search Linear for an existing issue first and add to
it rather than filing a duplicate. Linear issues follow the same public-text
rules as a PR body: no secrets, project references, private hosts, tenant
names or client data.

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
- A migration opens its own `begin;` / `commit;` with `set local lock_timeout`
  inside it (`supabase db push` does not wrap a file; a bare `SET LOCAL` never arms).
- A new function is executable by `public`, `anon`, `authenticated` and
  `service_role` by default: revoke by name from every role that must not call
  it, then grant the caller.

### Deploy before apply

Operator rule after #2206 (2026-12-11); the binding procedure and the third
sanctioned credential are in `docs/engineering/deploy-before-apply.md`.
- A migration PR's receipt sets `deploy_before_apply` to `"safe"` or
  `"requires_apply_first"`. Every new migration, and one above 0454 a PR edits,
  states its order in its leading comments: `-- ORDER: apply this BEFORE the application change ships`
  or `-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)`.
- An apply-first PR merges only after the operator applies the migration and
  its head carries a signed `hone/production-apply` status.
- The evidence job holds its workflow's token with exactly `contents`,
  `pull-requests` and `statuses: read`, in one step through one env entry.
