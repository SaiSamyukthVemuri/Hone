# Contributing to Hone

Hone is a production pilot SaaS. Every contribution touches a system that real clients and a real studio depend on. This guide is the floor for what every PR must do.

## Development workflow

Use [Hone's pstack workflow](docs/engineering/pstack.md) for development tasks.
It includes the one-time Claude Code installation and the adapters for Cursor
and agents that read `AGENTS.md`. Engineering standards and release authority
remain canonical.

## Local setup

Use Node.js 24.22.1, as in [CI](./.github/workflows/ci.yml).

```bash
git clone https://github.com/SaiSamyukthVemuri/Hone.git
cd Hone
npm ci
cp .env.local.example .env.local  # set development values before starting
npm run dev                       # http://localhost:3000
```

Required environment variables are documented in [docs/10_DEPLOYMENT_AND_ENV.md](./docs/10_DEPLOYMENT_AND_ENV.md). Use local services and test credentials. Keep `.env.local` out of Git.

## Branching

- Start from the latest `origin/main`. Run `git fetch origin` and then `git switch -c fix/calendar-hours origin/main`, substituting a short name for your change.
- Target the default branch, `main`, when opening the PR.
- One PR per feature. Resist mixing schema changes, security changes, and product changes in one PR.

## Required commands before opening a PR

```bash
npm run ci:plan -- --json
npm run ci
git diff --check
```

The [ci script](./package.json) runs `npm run typecheck`, `npm run lint`,
`npm run build`, `npm test`, `npm run check:stripe-gates` and
`npm run check:migration-extensions`. Check staged changes with
`git diff --cached --check`. After committing, follow the [delivery sequence](./CLAUDE.md#1-the-delivery-sequence--verify-the-committed-tree-not-the-working-tree)
and run `npm run verify:prepush` on the clean checkout. Run the separate integration checks selected for your change.

All applicable checks must pass. A preview is unnecessary only for a verified documentation-only change meeting every condition below.

- Check the complete diff against the current target, including both sides of renames, and the expected merge result. The trusted base classifier must report `docs_only` and T0. Allow only ordinary, non-executable Markdown under `docs/` or the root `README.md`, plus numbered `docs/production/pending-releases/<PR>.json` receipts validated by the canonical records checks. A refresh may remove only receipts proven absorbed by the record. A new receipt must describe this PR, with `runtime: false` and no migrations.
- Exclude any runtime, build, published content, configuration, policy, workflow, security, permission, migration or activation effect, regardless of path or author. Unknown impact, incomplete evidence, mode changes, symlinks or mixed changes require the ordinary preview path. A cancelled or ignored preview alone proves nothing.
- Record the head, base, expected tree, changed files, classification and passing evidence on the PR. Require all applicable CI, record and reader tests, independent Codex review, assigned reviews, resolved threads and branch protections. Recheck before merging with the expected head. Verify the resulting tree and any automatic rebuild and production health. No other gate or authorization changes.

For all other changes, satisfy the preview requirement with either a `READY` Vercel preview on the PR or a verified integrated Kappa preview meeting all conditions below.

- Link a durable verification record from each covered PR. One batch record may cover multiple PRs. Pin the authorized, isolated synthetic Kappa project, immutable `READY` deployment ID, deployed commit and Git tree, configuration and schema fingerprints, and evidence of isolation from customer data and live providers. A moving alias or shared ancestry alone is insufficient.
- For each PR record the exact head, base, merge order, reviewed conflict resolutions and expected result tree. Verify the ordered integration reproduces the deployed tree and includes each intended change. Each independently releasable intermediate state needs its own qualifying evidence. Hold on any unverified difference.
- Link passing browser, database, authorization, tenant isolation, migration and recovery evidence for the covered changes, including ordered migration checksums. Reuse passing results only for proven unchanged inputs and dependencies. Requalify affected coverage on drift.
- Before each merge recheck the pinned head, base and result tree. Require successful CI on each current head, clean independent Codex review, all other required reviews and resolved conversations. Pin the expected head when merging. Record and compare the actual merge commit and tree before advancing. Stop on mismatch.
- This alternative satisfies only the preview requirement. All required hosted checks, branch protections, manual smoke, security, privacy, cost, migration and production approval gates remain binding. It grants no deployment or activation authority.

### CI and draft PRs

[GitHub Actions](./.github/workflows/ci.yml) runs on PR creation, updates,
reopening and marking a PR ready. The workflow also handles pushes to `main`.
The changed paths and check results determine which jobs run.

If the `DRAFT-DEFERRED` step fails in `browser e2e (local stack)`, required
checks are waiting for the PR to leave draft. Mark it ready when you want that
coverage. The `ready_for_review` event starts the checks on that commit.
Repeating the draft run will defer the same work. Investigate other
failures separately. All required checks must pass before merging.

[Playwright checks public booking](./e2e/public-booking-slot-read-failure.spec.ts)
when slots load, when the read fails and when a client retries. Follow the
[manual smoke catalogue](./docs/12_SMOKE_TESTS.md) for live provider checks,
including Stripe Elements, email, SMS and webhook delivery.

## Engineering standards

[ENGINEERING_STANDARDS.md](./ENGINEERING_STANDARDS.md) is the canonical engineering operating standard. Read it once; it takes a few minutes. It is not restated here or in `CLAUDE.md`.

The rule it exists to enforce: **validation depth follows risk, not habit.** Determine the baseline risk tier (T0–T3) before choosing how much to prove, then apply semantic judgment on top of it.

- `npm run ci:plan -- --json` emits a **baseline** `baselineRiskTier` and `riskReasons` from `scripts/classify-changes.mjs` (plain `ci:plan` answers lane selection). It is deterministic path evidence, not semantic proof — it cannot see what a file *does*.
- **Escalate** when the actual behaviour crosses a higher-risk boundary, even if the paths look ordinary.
- **Never de-escalate** on the strength of an automated classification.
- Do not apply T3 ceremony to T0/T1 work without naming the higher-risk failure class it catches. Safety and speed are both requirements.

## PR template

`.github/pull_request_template.md` is the required body for every new PR. Fill it honestly; a T1 PR should take about a minute. The template captures the risk tier and any semantic escalation, high-risk considerations where applicable, the proof that was run, production access and migration state, and — optionally — engineering friction worth recording as evidence for future tooling.

Security, payment and Stripe grep-gate expectations are owned by this file (below) and enforced mechanically by `scripts/check-stripe-gates.mjs`; the template deliberately does not restate them.

## Documentation discipline

**A PR is not complete if it changes behavior but leaves docs stale.**

The mapping between behavior change and required doc update lives in [docs/15_DOCS_MAINTENANCE.md](./docs/15_DOCS_MAINTENANCE.md). Quick reference:

| Change | Update at minimum |
|---|---|
| Payment/Stripe | `docs/06`, `docs/12`, `docs/14` |
| Database/RLS migration | `docs/09`, `docs/14` |
| Public route or token route | `docs/03`, `docs/11`, `docs/12` |
| Env or config | `docs/10`, `README.md`, `.env.local.example` |
| Email/SMS/cron | `docs/08`, `docs/11`, `docs/12` |
| Product workflow | `docs/00` plus the feature doc, `docs/12` |
| Legal copy or forms | `docs/05`, `docs/13` |

Reviewers should block a behavior-changing PR that leaves docs stale.

## Migration discipline

- Migration number: take `next free` from `npm run migration:state` (four digits, `NNNN_*.sql`); never hard-code it.
- Strictly additive. Idempotent. `drop constraint if exists` before `add constraint`.
- **Never apply a migration to production as part of a change or a merge.** A production apply needs the operator's explicit per-change authorization (CLAUDE.md §4 and §5) and is recorded in `docs/production/migration-state.json`. Code that reads a new column or table must not deploy before its migration is applied, or it produces a 500, so state that ordering in the PR and let the operator sequence the apply.
- For mixed `UPDATE` + `ALTER CONSTRAINT` migrations, post the row count from the `UPDATE` before applying the constraint (so the operator can see what got backfilled).

## Security review expectations

- Server resolves `studio_id`, `client_id`, `appointment_id`, `practitioner_id` from the session or from token resolution. **Never trust those ids from the form.**
- RLS posture: studio-member SELECT only on every studio-scoped table unless explicitly justified.
- Service-role writes only from server actions or webhook routes. Never in a `"use client"` component.
- `SECURITY DEFINER` functions must explicitly set `search_path = pg_catalog, pg_temp`. Grants: revoke EXECUTE by name from every role that must not call the function, then grant the caller (CLAUDE.md §5 — for a service-role-only function, `revoke from public, anon, authenticated; grant to service_role`).
- Public token routes get noindex/no-referrer headers via `next.config.ts`. No analytics in `app/portal/verify/[token]`, `app/cancel/[token]`, `app/reschedule/[token]`, `app/manage/[token]`, `app/intake/[token]`, `app/calendar-feed/[token]`.

## Payment review expectations

- Stripe grep gates: `scripts/check-stripe-gates.mjs` (run by `npm run ci` and CI) holds every gated call, its exact count and its allowlist with the reason for each entry; counts are not restated here because a copy drifts. A new call site of a gated Stripe call is a deliberate review event that needs a docs/13 decision; never loosen an allowlist or count to make the gate pass. `STRIPE_ALLOW_LIVE_MODE=true` must never appear as a code path that flips the flag.
- No raw card / CVC / `client_secret` in any new code.
- No automatic, batch, background, or public-triggered charge.

## How to write a safe server action

- File header: `"use server"`.
- First line of the action body: resolve practitioner / studio / portal-session from the cookie. **Never read identity ids from `formData`.**
- Validate any ids and free-form text. Cap lengths. Reject unknown enum values up front.
- For payment paths, claim the row atomically via the matching RPC before any Stripe call.
- Surface generic errors to the user; log specifics server-side with the `logInternal(event, detail)` shape used elsewhere in the codebase (no PII, no secrets in the log line).
- `revalidatePath` the routes that need to re-render. Return a typed result the UI can branch on.

## How to use service role correctly

`createAdminClient()` from `@/lib/supabase/admin-server` is for:

- Webhook routes (Stripe, Twilio) where the caller is not an authenticated user.
- Server actions that need to read across RLS to enforce eligibility (e.g. the manual-fee eligibility helper reading `client_payment_methods`, `client_consent_signatures`, `appointment_policy_acknowledgements` in one pass after the page-level studio-membership check).
- RPC invocations where the function is `SECURITY DEFINER` with a service-role-only grant.

## How NOT to use service role

- Never in a `"use client"` component.
- Never in a route that any unauthenticated caller can reach without a token check.
- Never to bypass RLS as a convenience. If you find yourself reaching for the admin client because RLS is "in the way", revisit the RLS policy or the action's identity model.

## How to treat public / token routes

- The token is the credential. Anyone with the URL has the access it confers.
- Use the `claim_stripe_event` / `claim_manual_fee_charge_attempt` / `public_cancel_appointment_with_token` pattern: single-use claim with `FOR UPDATE` + conditional UPDATE inside an RPC.
- No analytics in the subtree. Add the new prefix to `next.config.ts headers()` for `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`.
- Collapse error states: never tell the visitor "this token is expired" vs "this token is unknown". Both surface the same generic "this link can't be used right now" message.

## What must be in every PR report

The PR body should answer:

1. Existing-state audit of the surface being changed.
2. Files changed and the reason for each.
3. New schema / RPC / grants (if any).
4. Migration applied to prod before merge (if any).
5. Server-action behavior summary.
6. Practitioner / client UI summary.
7. What was intentionally not changed.
8. Validation results table.
9. Stripe grep gate results.
10. Manual smoke that could not be run by the harness (so the reviewer knows what to run by hand).
11. The PR link.

Everything else is conversation. Land the substance in the PR body so a future reader does not need to re-derive it.
