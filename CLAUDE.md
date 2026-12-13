# Contributor instructions — Hone

Working agreements for anyone (human or agent) changing this repository.

## Default development workflow

@docs/engineering/pstack.md

---

## Engineering standards — read this first

[ENGINEERING_STANDARDS.md](./ENGINEERING_STANDARDS.md) is canonical and is **not
restated here**. Follow it.

**Validation depth follows risk, not habit.** Determine the baseline risk tier
(T0–T3) before choosing how much to prove.

- `npm run ci:plan -- --json` emits the **baseline** `baselineRiskTier` and
  `riskReasons`. (Plain `npm run ci:plan` answers lane selection; it prints only
  the boolean classification values, so the tier is in the JSON.) That is
  deterministic path evidence, **not semantic proof** — it cannot see what a
  file actually does.
- **Escalate** when the behaviour you are writing crosses a higher-risk
  boundary, even when every path looks ordinary.
- **Automated classification may never justify de-escalating** a change whose
  actual behaviour crosses a higher-risk boundary.
- Safety **and** speed are both requirements. Do not spend T3 ceremony — DB
  resets, negative-control campaigns, skew matrices, concurrency review — on
  T0/T1 work without naming the higher-risk failure class it catches.

---

## Design — the product contract

[DESIGN.md](./DESIGN.md) is canonical for design decisions and is **not restated
here**. Follow it. It is subordinate to ENGINEERING_STANDARDS.md; where they
disagree, the standards win.

It distinguishes **LAW** (durable design outcomes, always binding) from
**CONTRACT** (the current mechanism satisfying a law, replaceable), **PILOT**
(bounded experiments with a stated question) and **PRODUCT AUTHORITY REQUIRED**
(undecided — propose, never implement). The supporting measurements live in
`docs/reviews/product-wide-design-audit-2026-09.md`, which is **evidence and
proposal, never authority**.

---

## 1. The delivery sequence — verify the COMMITTED tree, not the working tree

**"Typecheck passed" is a claim about your working tree, not about what you pushed.**

This has bitten us twice, both times the same way — the tested tree and the
committed tree diverged:

- a `git stash push -- <paths>` cycle reset the index for those paths, so a
  subsequent commit captured only the *new* files and CI failed on a missing
  export while local `tsc` was still clean;
- a `git add app docs tests` missed `README.md` at the repository root, so a
  locally-green commit would have failed the docs guard.

Follow this sequence before every push:

```bash
git add -A                     # 1. stage everything, including new files
git diff --cached --check      # 2. whitespace / conflict markers
git status --porcelain         # 3. confirm no untracked file was omitted
git commit -m "..."            # 4. commit
git status --porcelain         # 5. must be empty
git diff HEAD --exit-code      # 6. must be empty — commit == tree
npm run verify:prepush         # 7. all of the above, mechanically
git push                       # 8. push
```

`npm run verify:prepush` performs steps 2, 3, 5, 6, 7 and fails on:

- tracked modifications remaining after the commit;
- untracked files that look like they belong in the commit;
- unresolved conflict markers;
- whitespace errors;
- a migration state that does not derive cleanly.

It installs no Git hook and mutates nothing. Run it explicitly.

**`supabase/config.toml` is tracked** (on production since `b2f20466`, 2026-08-02)
and is not a local-only file. Preserve the tracked production config; never edit
it, or `e2e/helpers/local-env.ts` ports, for a test run. Local test-stack
overrides belong in an owned separate workdir, with the run-scoped pair
`E2E_SUPABASE_URL` + `HONE_LOCAL_DB_URL` (#879, #885; see §5 *Local test-stack
isolation*).

---

## 2. Migration state is DERIVED — never hard-code it

`scripts/migration-state.mjs` is the single source of truth.

```bash
npm run migration:state          # human summary
npm run migration:state -- --json
```

It derives from `supabase/migrations/*.sql`:

- repository migration max
- next free migration number (skipping permanently-skipped slots)
- total migrations, duplicate detection, malformed-prefix rejection

**After adding or editing a migration, regenerate the schema snapshot:**
`npm run schema:snapshot -- --write`, and commit `supabase/schema-snapshot.json`
with the migration. `verify:prepush` and the unit lane fail while it is stale.
On a merge conflict in that file, re-run the command; never hand-merge it.

**Do not add a `toBe(0166)` or a `/^01(6[7-9]|[7-9]\d)_/` "trip on the next one"
regex to a test.** Those pins previously lived in **18 files** across
`tests/migrations/`, `tests/docs/` and `tests/scripts/`, so every migration meant
a mechanical sweep — and a local run scoped to the "obviously relevant"
directory missed the rest. That is precisely how 0163, 0164 and 0165 each went
red after push. Import from `tests/migrations/helpers/migration-state.ts`
instead:

```ts
import { isRepoMax, versionsAbove } from "./helpers/migration-state";
```

Only the **current maximum** migration's own test may assert `isRepoMax`.
Older per-migration tests must not — their "nothing above me" tripwire is now
served centrally.

### Hosted state is declared, not derived

A file on disk says nothing about what production has applied. Hosted state
lives in exactly one place:

**`docs/production/migration-state.json`** — `hosted_migration_max` and when it
was applied. Update it in the same change that records a production apply. The
full narrative apply record stays in `docs/production/migration-ledger.md`.

Everything else — `docs/09_DATABASE_AND_RLS.md`, `README.md`, the roadmap,
`current-state.md` — should reference the canonical record rather than repeating
a number that changes. Historical apply records are **not** rewritten.

### Deploy before apply

A PR that adds or changes a migration sets `deploy_before_apply` in its
pending-release receipt: `"safe"` (the deployed app works before the apply) or
`"requires_apply_first"`, plus a one-sentence `deploy_before_apply_reason`. A
migration that must be in production before any app change that needs it says so
in its leading comment block, spelled exactly
`-- ORDER: apply this BEFORE the application change ships`. Such a header always
means `"requires_apply_first"`, even in a migration-only PR: `records pre-flight`
refuses `"safe"` beside it, and refuses `"requires_apply_first"` without one.
Every NEW migration, and every migration above version 0454 (the repository max
when this rule landed, pinned as `ORDER_RULE_CUTOFF` in the workflow and
`scripts/deploy-before-apply.mjs`) that a PR edits, must state its order in that
block: the
apply-first line above, or
`-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)`.
App-independent means only the database itself uses what the migration changes:
a backfill, an index, a grant, a trigger or function the app never calls. Any
schema that app code reads or writes, now or in a later PR (an additive column
included), is apply-first. A migration with neither header fails `records
pre-flight` and the evidence check. Migrations already on main at or below 0454
are exempt when edited, even if not yet applied.
Only an app-independent migration may be `"safe"` and merge before its apply.

**Deploy-first-compatible** (Sam, 2026-12-12) is the third class: app code uses
what the migration changes, yet the old and the new application both work
whether or not it is applied. A NEW migration states it in its leading comment
block as one line, spelled exactly (any other spelling is no ORDER header)
`-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)`,
and its receipt says `"deploy_first_compatible"` with
`deploy_first_compatible_proofs`: test files a runner collects
(`tests/**/*.test.ts` outside `tests/db/`, `tests/db/**/*.db.test.ts`, or
`*.spec.ts` under `e2e/`, `e2e-mobile/`, `e2e-payment/` or `e2e-google/`), keyed by
`old_app_new_schema`, `new_app_old_schema`, `partial_rollout` and
`app_rollback_after_apply`, plus `consent` and `stop_suppression` whenever any
migration in the PR touches SMS or consent objects. Each file must exist at the
PR head, and each kind must name a file whose content (not its path) mentions
every deploy-first migration's version. `records pre-flight` and the evidence check both refuse the
header beside `"safe"`, the value without the header, and missing proofs. Such a
PR is not held for an apply. An apply-first header in the same PR still makes
it `"requires_apply_first"` and holds it. A migration version that already exists
at the merge base (under any file name) may only tighten its ORDER class: an
apply-first header is never swapped away, a deploy-first-compatible one becomes
only apply-first, and only a new version can take this header. These checks
confirm each named proof exists, is collected and mentions the version; they do
not run it, and review judges what it proves. The SMS/consent trigger is a
substring match on the SQL text, so review is also its backstop.
The label is self-declared, so a wrong one passes every mechanical check; for a
wrong app-independent label, review is the only backstop (the post-merge
detector does not see it).

An apply-first PR merges in this order, so main never holds an unapplied
apply-first migration. A later app-only PR is safe whenever it merges only if
every migration it depends on was labelled honestly:

1. Every lane runs green on the PR head. Nothing waits on the apply.
2. Sam approves the apply and applies the migration.
3. OPS runs `scripts/ops/post-production-apply-status.mjs --pr N --sha HEAD
   --project-ref REF` (operator side, never in CI). It reads `schema_migrations`
   read-only and prints the payload `<head sha>|<versions>|<read time>`. It proves
   the versions are in production, not which bytes were applied.
4. Sam signs that payload on his Mac, with the ed25519 key that exists only there
   (`docs/engineering/production-apply-signing.md`). No agent host, CI job or
   repository file holds the private key.
5. OPS posts it with `--payload` and `--signature`. The script refuses a signature
   that does not verify against the public key on the base branch, then posts a
   `hone/production-apply` status on the head SHA: description
   `applied: <versions> read: <ISO time>`, target_url ending `#sig=<signature>`.
6. Start a fresh `production apply evidence` run by editing the PR description
   (a re-run keeps the original base commit, so it reuses that commit's gate and
   key, including an empty one). The check
   (`.github/workflows/production-apply-evidence.yml`) runs on
   `pull_request_target`, so its definition is the base branch's and the PR's own
   diff does not change the gate; it checks out nothing and runs no PR code.
   Someone acting with Sam's identity can still retarget the PR to a branch with
   a weaker copy and re-run that passing run, so the same job also runs on every
   push to main, re-verifies each merged PR's signed status, and fails loudly.
   A push run uses the merged commit's copy of the workflow, so a PR that edits
   the workflow is checked by its own copy; Sam's sign-off is the only guard
   there. It
   holds the PR when the receipt says `"requires_apply_first"` or a changed
   migration's header orders apply-first, and then fails unless the head's newest
   `hone/production-apply` status is a success from the trusted creator, lists
   exactly the migrations the PR adds or changes, and carries a signature over
   that head, those versions and that read time that verifies against the pinned
   public key. A new push needs a new signed status. The PR's own ledger and
   migration-state.json are never read as evidence.
7. Merge.

Until Sam's public key is pinned in that workflow, the check holds every
apply-first PR. It is a required check only once Sam adds it to the ruleset
(proposal: `docs/engineering/proposals/production-apply-evidence-rulesets.md`).

A PR whose last event predates #2215's merge has no `production apply evidence`
run; trigger one (a push, or an edit of the PR description) before merging. Operator rule after #2206 (2026-12-11).

---

## 3. CI is risk-based — expect only the lanes your diff can affect

PR CI classifies the diff against the **merge base** and runs only the relevant
lanes. Logic: `scripts/classify-changes.mjs`, proved by
`tests/ci/classify-changes.test.ts`.

| Change | Lanes |
|---|---|
| Docs / ledger / apply record only | docs + consistency checks only |
| Application (UI, routes, actions) | typecheck, lint, build, unit, core browser |
| Database / migration / RLS / security | migration checks, fresh DB chain, DB+RLS, security guards |
| Payment | core + payment safety gates + payment E2E |
| Google Calendar | core + Google unit/integration + fake-Google E2E |
| Mobile / responsive | core + mobile completion E2E |
| Shared infra (`package.json`, `tsconfig`, `lib/supabase/**`, test harnesses) | **full matrix** |
| CI workflows themselves | **full matrix** |

A lane that does not apply is reported **skipped**, which satisfies branch
protection — it does not silently disappear.

**The heavy lanes wait for the cheap ones** (CI-COST-02, CI-COST-03). Database,
browser shards, payment, mobile, Google, storage-photos and webkit start only
after `records pre-flight` and `validate` have passed on a pull request. A red
typecheck, lint, build or unit lane therefore shows the heavy lanes as
**skipped**: fix `validate` first, they have not judged the diff. On a
production push they wait for `validate` and then run whatever it concluded.

**The two non-required lanes are narrower on a pull request** (CI-COST-04).
`storage photos` and `webkit time inputs` no longer run on a PR merely because
the browser shards run extended. On a PR they run for their named specs, a
database change (storage), a payment change (webkit) and the full matrix. Every
extended production push still runs both.

**The full matrix still runs**, nightly at 07:00 UTC and on demand via
`workflow_dispatch` (`.github/workflows/nightly.yml`). Coverage was *moved*, not
weakened. Run it manually before a deliberate release candidate, or whenever you
doubt a risk classification.

### Know the scope before you test

```bash
npm run ci:plan              # what CI will run for this diff, and why
npm run verify:changed       # run the focused local checks that diff warrants
npm run verify:changed -- --plan   # dry run, execute nothing
```

**Use `ci:plan` output rather than inventing test scope by hand.** The CI
classifier and the local verifier share one path map (`scripts/classify-changes.mjs`
+ `scripts/browser-groups.mjs`); there is deliberately no second competing map,
so local expectations cannot drift from CI behaviour.

### Browser coverage is selected, not blanket

A PR runs only the browser **groups** its diff can affect (plus `smoke`); broad runs are sharded across separate jobs,
each with its own Supabase stack. The map is `scripts/browser-groups.mjs` with `scripts/classify-changes.mjs`: shared
paths and unattributable application code fail safe to **extended**, never to a narrow group. The required check is the
stable `browser e2e (local stack)` **aggregator**; branch protection never points at a dynamic shard name.

Each runner is **saturated before another shard is added**: `scripts/browser-groups.mjs` declares the runner size
(`BROWSER_RUNNER_VCPUS`, 4 on the public `ubuntu-24.04`) and derives `BROWSER_WORKERS` (one per 2 vCPUs, measured) and
`EXTENDED_SHARDS` (3) from it. One worker left each runner ~47% CPU-busy while four shards each paid 5-8.5 min of
setup. Workers share their runner's one Supabase stack safely because the specs scope what they seed and read to their
own run; a spec (or a single test) that changes or asserts stack-global state is tagged `@exclusive` and runs alone, on one worker, once per run
(shard 1). The shard job fails loudly when `nproc` is below the declared size: on a smaller runner (a private repo's
2-vCPU one) change `BROWSER_RUNNER_VCPUS`, never the workflow, and re-measure `EXTENDED_SHARDS` and the shard ceilings at the
new worker count: 3 shards is valid only at 2 workers (#2019 has the 2-vCPU evidence).

### Local testing by migration risk class

How much to run locally for each migration risk class, the pinned CLI for a DB reset, and how to tell a grants
problem from an application bug: [docs/engineering/local-db-testing.md](docs/engineering/local-db-testing.md).
Read it before any DB reset or DB test run, and only ever against your own isolated stack (§5).

---

## 4. CI watchers and delivery ceremony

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

### CI time budgets

**A hard timeout must always EXCEED its performance target.** Run
`30767725631` set both to 10 minutes, so two extended shards were *cancelled*
at exactly their target — shard 2 had completed 72/90 tests with **zero
failures**. A budget problem was reported as a test failure. Targets and hard
timeouts are now separate numbers.

This has now recurred **three times**, always the same way: a lane sitting just
under its ceiling, a small workload increase, then a cancellation with zero test
failures that reads like a broken diff. Run `30814919019` took the targeted lane
(10 → 15). Run `31852791688` took extended shard 3 (12 → 18) — it ran 60 of 81
assigned tests, **all 60 passed**, and was cut at 12m15s after the suite gained
a spec and Playwright handed that shard +35% work.

F-PAY-002 took the **payment** lane (10 → 18) *before* it could recur a fourth
time, which is the cheaper way to learn this: the lane measured **9.6-10.4
min** locally across repeated runs of 57 serial specs while its single number
10 was serving as both target and ceiling. The observed run time and the ceiling were the same number,
with nothing left for a slow runner's setup.

**A ceiling must clear SETUP plus tests, and setup is not a fixed cost.** The
same 81 tests spent **508s** before the first test executed on one runner and
**266s** on another, while per-test speed barely moved (3.8s vs 3.6s) — so the
shard passed in 9m18s or was cancelled at 12m depending purely on which runner
it drew. Everything before the first test varies: the Supabase stack, the full
migration chain from scratch, Playwright, and the `next build` inside
Playwright's webServer. **When a shard is cancelled, check what it completed
before assuming the diff broke something.**

Each job's budget is not restated here, because a copy drifts (by Dec 2026 five rows of
the old table here were wrong). The hard ceiling is the job's `timeout-minutes` in
`.github/workflows/ci.yml` / `nightly.yml`, and each lane's target is in the comment above
it; `tests/ci/ci-config.test.ts` keeps ceilings above targets.

**Setup includes an apt download you do not control.** On 2026-10-23 all six
ceiling cancellations were the Playwright system-package install crawling at
~45 kB/s from the runner's Ubuntu mirror (up to 11.3 min) while the tests
passed. Every Playwright job now restores those `.deb`s from a cache keyed on
runner image + Playwright version, and `scripts/ci/playwright-system-deps.sh`
cuts a stalled install off at 90 s and retries once on `archive.ubuntu.com`
(150 s), with the time limit inside `sudo` so the apt tree really dies. Its
worst case (325 s) sits under the install step's 6 min ceiling, and every
Playwright job's hard timeout clears its measured time plus that ceiling
(targeted 15 -> 19 for this reason); `tests/ci/ci-config.test.ts` derives both
from the script's constants.

**Test time has its own budget, separate from the timeouts.** Each timed lane's
`Lane time budget (<lane>)` step (`scripts/ci/lane-time-budget.mjs`) compares the
lane's test execution, read from the JUnit the job already wrote, with
`scripts/ci/lane-time-baseline.json` for the same Vitest files or Playwright tests.
The unit lane's step runs in its own `lane time budget (unit)` job, because every
heavy lane needs `validate` to succeed and a timing red there skipped them all.
Setup is never timed. Its limits are `POLICY` and `LANES` in that script, not restated
here. **The unit budget is advisory:** `lane time budget (unit)` is not a required
check, so its red does not block a merge until the operator adds that context to the
ruleset. The other budgets are steps inside their lane's job and block wherever that
job is required (storage-photos and webkit are not). Runner speed alone put unchanged
lanes at 0.59x to 1.76x their baseline (median per-unit ratio; upper quartile up to
1.96x; Dec 2026 main and PR runs), so it is read from the per-unit time ratios and
divided out, within a band. A runner whose median reading is above the band is too
slow to judge: the step passes with a notice, never a red. A lane with too few timed
units to read the runner is judged as if on the band's slowest runner, and one slower
than that is not judged, so such a lane (mobile, a smoke-only shard) gives a notice,
never a red. One below the band is judged at the band's floor, which is lenient. The
median judges the lane total. The upper quartile judges each Vitest file, and a
failing lane total must exceed it too; it is floored at the band but never capped,
since a cap only makes a red easier. Two hard gates hold whatever those readings say:
a lane at or under its baseline in raw seconds is never over budget, and a lane with
a small baseline needs more excess than any one Playwright test moved in green runs
when a retried test counts only its passing attempt, so google and mobile fail only
when slowed by most of their own length. Known limits:
a PR that speeds up most of a lane's files while the lane stays slower in raw seconds
can still make unchanged files read slow; on a runner faster than the baseline's, a
slowdown smaller than the runner's saving passes; a slowdown spread over more than a
quarter of a lane's units reads as runner speed, and one that lifts the median above
the band is not judged at all. Playwright tests are judged only
as a lane total, and a test that passed on retry counts only its passing attempt
(`includeRetries` on each Playwright config's JUnit reporter). Tests new since the
baseline are listed, not budgeted, but new cases in an existing Vitest file count. For
an intended slowdown, set that unit's entry in the baseline to the "set to" seconds
the step printed, in the same PR; a renamed key is a hand edit too, since the
generator reads only main runs. **Refresh the whole baseline deliberately** after a
merge that changes lane speed (a speed-up, a worker or shard change):
`node scripts/ci/lane-time-budget-baseline.mjs --since <merge>`, after fetching main.
It judges each lane on its own, so a run whose other jobs failed still counts for a
lane whose job finished with no failed test; it replays every reading it used against
the others, shard by shard as CI does, and warns if any would fail.

---

## 5. Production safety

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

- No production write or migration without explicit, per-change authorization.
- Read-only production SQL is `supabase db query --linked`. Never `db execute`.
- Confirm `supabase/.temp/project-ref` is the intended project before every
  Supabase command.
- An applied migration is **frozen** — never edit it. Write a new one.
- A migration must open its own `begin;` / `commit;` and `set local
  lock_timeout` inside it. `supabase db push` does not wrap a file in a
  transaction, so a bare `SET LOCAL` emits `25P01` and never arms.
- A new function gets EXECUTE for `public` (PostgreSQL) and for `anon`,
  `authenticated` **and** `service_role` (Supabase's `ALTER DEFAULT PRIVILEGES`).
  Revoke by name from **every role that must not call it**, then grant the caller:
  an authenticated-only command revokes from `public`, `anon` and `service_role`;
  a service-role-only one from `public`, `anon` and `authenticated`. Missed once in
  0129 (`anon`) and again in 0164 (`service_role`); the authenticated-only case is
  pinned by `tests/security/clinical-rpc-grant-guard.test.ts`.

### CI supply chain

- Every action in `.github/workflows/**` is pinned to a **commit SHA** with a
  trailing `# vX.Y.Z` comment. A tag is mutable, and `supabase/setup-cli@v1` was
  a **branch** (`refs/heads/v1`), so every DB-touching job ran whatever that
  branch pointed at. Closes the pinning half of HNE-CI-001; the register row is
  referenced, never rewritten.
- `supabase/setup-cli` stays on the **v1** line. v3 is a composite action that
  installs the CLI from npm via Bun, and `version: 2.102.0` above is a
  grants-parity invariant — a major bump is its own ticket with its own grants
  re-verification and a fresh `db reset` proof.
- Both workflows declare `permissions: contents: read` at the top level and every
  checkout sets `persist-credentials: false`. No workflow holds write
  credentials. A new workflow that genuinely needs one declares **job-level**
  `permissions:` rather than widening the top-level block.
- **One sanctioned credential (D7b, Sam, 2026-10-22).** Anonymous image pulls
  were throttled on both `ghcr.io` and `public.ecr.aws`, so each
  Supabase-starting job logs in to `ghcr.io` with its own token through the
  SHA-pinned `docker/login-action`, and only those jobs declare job-level
  `permissions: { contents: read, packages: read }`. That exact shape is the
  only credential use `tests/ci/ci-config.test.ts` exempts; any other token,
  scope, registry or secret is still refused. The login is held across ONE
  step only: a direct pinned-CLI `supabase start` (no checked-out script), then
  an `if: always()` `docker logout ghcr.io`. A failed start falls through to a
  single credential-free retry step, where `supabase-start-bind-retry.sh
  --after-failed-start` retries once only on the port-bind signature in the
  first start's log. No step that runs a package manager, node or a
  repository script (`npm ci` included) may precede the login in its job, so no
  PR-controlled process exists while the credential does (Codex P2 4353990804,
  4354172124, 4354428027).
- **Second sanctioned credential: post-merge proof (HON-73, Sam, 2026-12-05).**
  On a push to production, the `postmerge-proof` job reads, GET-only, whether
  the merged PR head already passed each heavy job on the same tree. It holds
  the workflow's own token at job level with exactly `contents`, `actions` and
  `pull-requests: read`, runs only on push, checks out nothing, runs no
  repository code, and passes the token to one step through one env entry
  (`PROOF_READ_TOKEN`). It is **shadow-only**: it logs what would be skipped,
  and every job still runs. `github.token` anywhere else is refused by
  `tests/ci/ci-config.test.ts`; its shape is pinned there and in
  `tests/ci/postmerge-proof.test.ts`.
- **Third sanctioned credential: production-apply evidence (#2215, Sam,
  2026-12-11).** The `production apply evidence` job of
  `.github/workflows/production-apply-evidence.yml` runs on `pull_request_target`
  and on push to main (the post-merge detector), and holds that workflow's own read-only token at job level with exactly
  `contents`, `pull-requests` and `statuses: read`. It passes the token to its one
  step only, through one env entry (`APPLY_READ_TOKEN`). That step reads, GET-only,
  compares, git trees, blobs by SHA, the PRs merged by a push, and each head's
  `hone/production-apply` statuses. It
  trusts only the pinned creator and an ed25519 signature that verifies against the
  pinned public key. It uses no secret and no action, checks out nothing, and runs
  no repository or PR code. Its shape is pinned in `tests/ci/ci-config.test.ts`;
  its behaviour in `tests/ci/production-apply-evidence.test.ts`.
- Codex exact-head review (`npm run eng -- status <pr>`) is **operator-side**. Do
  not wire it into a workflow: it needs a GitHub API credential, which is exactly
  what the posture above removes.

## Agent instructions

@AGENTS.md
