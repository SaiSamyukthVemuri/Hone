# Contributing to Hone

Hone is a production pilot SaaS. Every contribution touches a system that real clients and a real studio depend on. This guide is the floor for what every PR must do.

## Development workflow

Use [Hone's pstack workflow](docs/engineering/pstack.md) for development tasks.
It includes the one-time Claude Code installation and the adapters for Cursor
and agents that read `AGENTS.md`. Engineering standards and release authority
remain canonical.

## Local setup

```bash
git clone https://github.com/SaiSamyukthVemuri/Hone.git
cd Hone
npm ci
cp .env.local.example .env.local         # fill in real values
npm run dev                                # http://localhost:3000
```

Required environment variables are documented in [docs/10_DEPLOYMENT_AND_ENV.md](./docs/10_DEPLOYMENT_AND_ENV.md). Missing variables fail loudly in production but tolerate sensible defaults in dev.

## Branching

- Branch off the default branch `claude/build-hone-saas-hOex7`.
- Use a short, descriptive branch name: `claude/cancellation-reason-insight`, `claude/manual-fee-test-charge`, etc.
- One PR per feature. Resist mixing schema changes, security changes, and product changes in one PR.

## Required commands before opening a PR

`npm run ci` runs the local gate (typecheck, lint, build, unit tests, the Stripe and migration-extension gates).
`npm run ci:plan` shows which CI lanes the diff selects and `npm run verify:changed` runs their focused local checks.
All of them must pass, and the Vercel preview deploy on the PR must reach `READY`. `.github/workflows/ci.yml` is the
authority for what CI runs; a red required check blocks merge even if the local run passed.

Before every push, verify the committed tree, not the working tree: `git add -A`, commit, then
`git diff HEAD --exit-code` must be empty and `npm run verify:prepush` must pass. It names what it checks.

### Browser runners and shards

Each runner is **saturated before another shard is added**: `scripts/browser-groups.mjs` declares the runner size
(`BROWSER_RUNNER_VCPUS`, 4 on the public `ubuntu-24.04`) and derives `BROWSER_WORKERS` (one per 2 vCPUs, measured) and
`EXTENDED_SHARDS` (3) from it. One worker left each runner ~47% CPU-busy while four shards each paid 5-8.5 min of
setup. Workers share their runner's one Supabase stack safely because the specs scope what they seed and read to their
own run; a spec (or a single test) that changes or asserts stack-global state is tagged `@exclusive` and runs alone, on one worker, once per run
(shard 1). The shard job fails loudly when `nproc` is below the declared size: on a smaller runner (a private repo's
2-vCPU one) change `BROWSER_RUNNER_VCPUS`, never the workflow, and re-measure `EXTENDED_SHARDS` and the shard ceilings at the
new worker count: 3 shards is valid only at 2 workers (#2019 has the 2-vCPU evidence).

CI does NOT replace the manual smoke catalogue in [docs/12_SMOKE_TESTS.md](./docs/12_SMOKE_TESTS.md). Browser flows (Stripe Elements, portal sign-in, public booking), real Resend / Twilio sends, real Stripe test charges, and live webhook delivery cannot be exercised in CI; they live in manual smoke.

## Engineering standards

[ENGINEERING_STANDARDS.md](./ENGINEERING_STANDARDS.md) is the canonical engineering operating standard, including how
validation depth follows risk. It is not restated here.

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

- Migration number: take `next free` from `npm run migration:state`.
- Strictly additive. Idempotent. `drop constraint if exists` before `add constraint`.
- **Never apply a migration to production as part of a change or a merge.** A production apply needs the operator's explicit per-change authorization (CLAUDE.md *Delivery authority* and *Production*) and is recorded in `docs/production/migration-state.json`. Code that reads a new column or table must not deploy before its migration is applied, or it produces a 500, so state that ordering in the PR and let the operator sequence the apply.
- For mixed `UPDATE` + `ALTER CONSTRAINT` migrations, post the row count from the `UPDATE` before applying the constraint (so the operator can see what got backfilled).

## Security review expectations

- Server resolves `studio_id`, `client_id`, `appointment_id`, `practitioner_id` from the session or from token resolution. **Never trust those ids from the form.**
- RLS posture: studio-member SELECT only on every studio-scoped table unless explicitly justified.
- Service-role writes only from server actions or webhook routes. Never in a `"use client"` component.
- `SECURITY DEFINER` functions must explicitly set `search_path = pg_catalog, pg_temp`. Grants: revoke EXECUTE by name from every role that must not call the function, then grant the caller (`tests/security/clinical-rpc-grant-guard.test.ts` checks functions that require `auth.uid()`; `tests/security/service-role-rpc-grant-guard.test.ts` checks functions granted to `service_role` and not `authenticated`; other functions are not checked).
- Token routes are the prefixes in `lib/security/token-routes.ts`. Each gets noindex/no-referrer headers (`tests/lib/security/token-route-parity.test.ts`) and loads no analytics (`tests/lib/security/token-route-no-analytics.test.ts`).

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
- Register a new token route's prefix in `lib/security/token-routes.ts`; the headers and the analytics ban follow from it.
- Collapse error states: never tell the visitor "this token is expired" vs "this token is unknown". Both surface the same generic "this link can't be used right now" message.
