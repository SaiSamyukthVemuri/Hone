# Hone

Electrolysis and laser-hair-removal practice software. Booking, intake, treatment plans, session charting, postcare, client portal, consent + e-sign, and card-on-file. Production domain: **https://hone.care**.

Built by [Saltkiln](https://saltkiln.com). Pilot studio: **Willow Electrolysis** (operator: Chloe).

## Status

Use the [production record](./docs/production/current-state.md#reconciliation-header)
for the last recorded runtime commit and deployment evidence. To identify the build
serving `hone.care` now, [verify the deployment and its alias](./docs/11_RUNBOOK.md#after-every-deploy).
A merge to `main` alone does not establish which build is serving traffic.

Run `npm run migration:state` for the repository maximum and next free migration.
The [hosted migration record](./docs/production/migration-state.json) tracks the
last verified production state. Check the [migration ledger](./docs/production/migration-ledger.md)
for the order of application and any gaps.

### Read these in order

| # | Document | What it gives you |
|---|---|---|
| 1 | **[docs/production/current-state.md](./docs/production/current-state.md)** | Dated snapshot of the application and deployment evidence |
| 2 | [docs/production/capability-register.md](./docs/production/capability-register.md) | Per-capability status matrix with direct evidence |
| 3 | [docs/production/known-limitations.md](./docs/production/known-limitations.md) | Verified residual limitations, with owner and next gate |
| 4 | [docs/production/migration-ledger.md](./docs/production/migration-ledger.md) | Migration history and apply order |
| 5 | Domain + runbook docs | Deeper architecture and operating detail (map below) |
| 6 | [docs/14_AI_HANDOFF.md](./docs/14_AI_HANDOFF.md) | **Historical** dated chronology — read only when you need the order events happened |

Also: [release changelog](./docs/production/release-changelog.md) ·
[migration-first runbook](./docs/runbooks/migration-first-process.md).

### Historical rollout summary (July 2026)

The July rollout used application revision `96b28d62` from PR #478.
The counts, release holds and acceptance notes in this section describe that rollout.
Check the [capability register](./docs/production/capability-register.md) for later changes.

- **Deployed, enabled, human acceptance PENDING:** the Phase A charting correction (unified
  *Treatment observations & skin response* box, galvanic-intensity retirement, exact
  `0.733 seconds` display, *Thermolysis pulse count* relabel) and whole-session copy.
- **Deployed but never production-exercised:** whole-session copy — the provenance ledger holds
  **0 rows**; no real copy has ever been performed.
- **Dormant:** all Google Calendar sync (Willow is **not** connected; every sync flag off).
- **RETIRED by product decision (2026-07-29):** signed / finalized clinical records. Hone does
  **not** offer practitioner-signed snapshots, immutable finalized records, cryptographic
  clinical-record hashes as a product feature, or a signed-snapshot correction/amendment
  workflow. Treatment sessions are **ordinary editable operational records**; ordinary audit
  trails, actor attribution, timestamps and whole-session-copy provenance are all **retained**.
  Enforced by migration **0159**. See
  [docs/decisions/clinical-finalization-retired.md](./docs/decisions/clinical-finalization-retired.md).
- **Held:** live manual no-show/late-cancel fees · public-booking card collection · public
  practitioner selection and assignment.
- **Deferred by product decision (2026-07-27):** the direct new-client consultation booking route.

| Surface | State |
|---|---|
| Public booking, new/existing client, next-available | **Production** |
| Authenticated practitioner app, calendar, charting, postcare | **Production** |
| Clinical memory: structured tolerance/reaction/caution per treatment block, next-session notes, last-session context at the point of care | **Production** (PR #190) |
| Clinical record: signed finalization boundary (Phase 1, 0119/#399) + signed corrections/amendments backend (Phase 2, 0120/#400) + amendment-path reliability/observability (#402) | **RETIRED by product decision (2026-07-29, migration 0159)** — not a Hone capability and not coming back. Both flags are now pinned `false` by CHECK constraint, `EXECUTE` on the finalize/correct/amend RPCs is revoked from every runtime role, and no session can enter the `finalized`/`void` lifecycle. Treatment sessions stay **ordinary editable records**. 0119/0120 are kept unreverted so history stays replayable and the one legacy finalized artifact (a controlled non-Willow test studio, 2026-07-11) stays readable and immutable. Reintroduction would need a **new product decision**, not a flag flip |
| Practitioner signup | **Invite-only during the pilot** (PR #189). Magic-link login creates an account only for emails with a pending team invitation |
| Client portal (magic-link + session cookie, two-zone UX) | **Production** |
| Portal messages + replies | **Production** |
| Consent + e-sign (treatment, photo, card authorization, policy ack) | **Production**, draft template wording, **lawyer review required before live use** |
| Card-on-file (Stripe SetupIntent on connected account) | **Production** — live for approved studios + test mode; live/test card isolation is live |
| Owner-run **session payment** charge (PaymentIntent off-session; canonical `session-payment-charge.ts` executor / `payment_charge_attempts` ledger, PR #196) | **Production — supervised live for approved studios** (Willow + Sam's controlled studio; live charges + webhooks proven). A new studio starts test-mode and is enabled per-studio after supervised onboarding; **broad self-serve live payments are not ready** |
| Manual cancellation / no-show fee charge | **Test mode works; live is HARD-HELD server-side** (`lib/billing/live-charge-reason-allowlist.ts`) — only `session_payment` charges live; enabling live manual fees needs a dedicated PR + approval |
| Receipts (session-payment receipt email) | **Production** — live + test (PR #175) |
| Refunds (full-amount, `payment_charge_attempts`) | **Deployed; NOT production-exercised on this baseline** — `stripe_refunds` = **0 rows**. The path was proven in earlier controlled testing (PR #178); there is no current-baseline production refund |
| Dispute handling | **Alert-only**: `charge.dispute.created` fires a critical ops_alert (PR #179); no automated response |
| Automatic charging, batch charging, public charge flow | **Not built and not planned for this phase** |
| SMS (Twilio) | **Implemented, pilot scale**, disabled by default per studio toggle + per-client consent. Broad-SaaS SMS (A2P/10DLC, sender strategy, rate-limiting) not built |
| Treatment observation chips (structured charting toggles) | **Production** (PR #357, migration 0108) |
| Studio 12h/24h time-format preference | **Production** (PR #359, migration 0109; default 12h) |
| Postcare automation (auto-send on completion) | **Production, default OFF / manual** (PR #360, migration 0110; opt-in per studio, fail-soft, skipped if Resend key / postcare text missing) |
| Calendar/booking usability (drawer override + exact clicked-time, internal scroll + mobile sticky rail, owner-only blocked-time editing, calendar 12h) | **Production** (PRs #361–#365) |
| Client portal: practitioner send / copy login URL + resend rate limits | **Production** (PR #366; reuses hashed/single-use/60-min issuance) |
| Portal CTA in confirmation + reminder emails; login-copy fix | **Production** (PR #367; token-free `/portal/login?studio=slug`) |
| Multiple photo upload (per-file validate + EXIF strip + per-file status) | **Production** (PR #368; UI-only) |
| Compact marketing-consent UI on public booking | **Production** (PR #369; default unchecked, never prechecked, consent-send logic unchanged) |
| Client portal access events + practitioner status card | **Production** (PR #370, migration 0111; append-only, no token/PII) |
| Public booking previous/next availability navigation | **Production** (PR #371; client-side) |
| Public booking horizon 1–12 months | **Production** (PR #372, migration 0112; default 3, existing studios unchanged) |
| Google Calendar sync | **Deployed, production-exercised ONCE, currently DORMANT — no sync active.** Phases A/B1/B2.3-a/B2.4/B2.3-b/c1/c2/c3 are all merged and deployed. **Exactly one real Google event has ever been created** (2026-07-18, on the controlled test studio); the outbox and event-link tables each hold that one row. **Every outbound / inbound-busy / two-way flag is OFF on every studio; no worker is draining the queue; Willow is not connected.** Inbound busy and two-way edits are designed, not built |
| Charting: unified *Treatment observations & skin response*, galvanic-intensity retirement, exact `0.733 s` thermolysis display, *Thermolysis pulse count* (PR #479) | **Deployed + enabled — Chloe's human acceptance PENDING.** Code-only, no migration. Galvanic-intensity **history is preserved**; only new writes and ordinary display drop it (`galvanic_ma` / `galvanic_duration_seconds` remain active) |
| Whole-session copy — "Copy areas & settings from last session" (PR #478, migration 0157) | **DB applied + deployed + enabled — but NOT production-exercised** (`session_copy_operations` = 0 rows) and **Chloe's human acceptance PENDING**. Editable ephemeral preview, zero writes before an explicit commit, one atomic commit, source locking, idempotency + provenance ledger. Minutes and outcomes are never copied; galvanic intensity is forced to a literal NULL |
| Practitioner capacity / multi-practitioner | **Deployed; enabled on the controlled test studio ONLY.** `practitioner_capacity_enabled` is **false at Willow**, and `practitioner_capacity_booking_enabled` (public assignment) is **false on every studio**. Schema and code existing is not launch readiness |
| Signed clinical-record finalization + signed corrections | **RETIRED — see [docs/decisions/clinical-finalization-retired.md](./docs/decisions/clinical-finalization-retired.md).** Hone will not offer signed or cryptographically finalized clinical records; practitioners correct a mis-charted session by editing it. Phase 1 was exercised **once** on the controlled test studio (Willow: 0 finalized records); Phase 2 was **never** exercised. Migration 0159 makes the capability unreachable — flags pinned `false`, RPC `EXECUTE` revoked, transition into `finalized`/`void` refused, `INSERT` blocked on the three signed ledgers. Ordinary audit trails, actor attribution, timestamps and whole-session-copy provenance are **retained** |
| Direct new-client consultation booking route | **Deferred by product decision (2026-07-27)** — not built, not a launch blocker, not the next task |
| Intake builder, admin/support dashboard | **Backlog** |

## Who Hone is for

Independent electrologists and small permanent-hair-removal studios. The current pilot is Willow Electrolysis. The product framing: **a calendar is the surface; the moat is treatment memory**; what was done last time, what worked, what the client tolerated, what needs caution, and what the practitioner should remember before the next visit.

## Quick start for developers

Use Node.js 24.22.1 to match [CI](./.github/workflows/ci.yml) and start from `main`. Use development credentials in
`.env.local`. See [local setup](./CONTRIBUTING.md#local-setup) for configuration.

```bash
git clone https://github.com/SaiSamyukthVemuri/Hone.git
cd Hone
npm ci
cp .env.local.example .env.local  # set development values before starting
npm run dev                       # http://localhost:3000
```

### Check a change

Run `npm run ci:plan -- --json` for your diff. To compare two examples without editing files, use the following commands.

```bash
npm run ci:plan -- --files README.md
npm run ci:plan -- --files lib/clients/directory-query.ts
```

The first plan selects documentation checks. The second selects application checks
and extended browser coverage. The [workflow](./.github/workflows/ci.yml) decides
what runs on GitHub. A failed `DRAFT-DEFERRED` step means required coverage is
waiting for the [ready-for-review event](./CONTRIBUTING.md#ci-and-draft-prs).

Run `npm run ci` or run its [six commands](./package.json) individually.

```bash
npm run typecheck
npm run lint
npm run build
npm test
npm run check:stripe-gates
npm run check:migration-extensions
```

Run `git diff --check` separately. Follow the [pre-push and review steps](./CONTRIBUTING.md#required-commands-before-opening-a-pr).

### Choose a test suite

[Vitest](./vitest.config.ts) discovers `tests/**/*.test.ts` outside `tests/db/`.
For one file, run `npm test -- tests/lib/clients/directory-query.test.ts`.

Before any database reset, follow [local DB testing](./docs/engineering/local-db-testing.md)
to identify the pinned CLI and verify that you own the isolated stack.
The `db-integration` job runs `npm run test:db` for `tests/db/**/*.db.test.ts`
under [the database configuration](./vitest.db.config.ts) and
`npm run check:db-types` for schema drift.

| Browser suite | Local command |
|---|---|
| [Chromium](./e2e/) | `npm run test:e2e` |
| [Payment with fake Stripe](./e2e-payment/) | `npm run test:e2e:payment` |
| [Mobile completion](./e2e-mobile/) | `npm run test:e2e:mobile` |
| [Google Calendar with a fake provider](./e2e-google/) | `npm run test:e2e:google` |

The stable `browser e2e (local stack)` result aggregates change detection,
browser shards and the canonical production record check. Storage photos and WebKit
time inputs report separately.

Before concurrent runs, use `npm run e2e:resources` to see the worktree port and
shared resources. [Playwright](./playwright.config.ts) checks the local schema
before and after the run. A schema change can invalidate passing browser tests.
Confirm which stack ran before retrying. For failures, inspect the screenshot
and `trace.zip` under `test-results/`. Open the trace with `npx playwright show-trace`.

## Required services

| Service | Used for |
|---|---|
| Vercel | Hosting (Next.js 15 App Router, Node 24 runtime) |
| Supabase | Postgres + Auth (magic link) + Storage |
| Stripe | Connect Express onboarding, card-on-file (SetupIntent), **live owner-run session-payment charging for approved studios**, test-mode manual fee charging |
| Resend | Transactional email |
| Twilio | SMS confirmations and reminders (off by default; consent-gated) |
| Upstash Redis | Rate-limit token bucket for public surfaces (optional; fails open) |
| External cron | `https://cron-job.org/` or Vercel cron hits `/api/cron/*` with `CRON_SECRET` |

Environment variables: see [`.env.local.example`](./.env.local.example) for the full list and [`docs/10_DEPLOYMENT_AND_ENV.md`](./docs/10_DEPLOYMENT_AND_ENV.md) for production setup.

## Documentation map

Start with the [production records](#status). For edits, use the
[documentation maintenance map](./docs/15_DOCS_MAINTENANCE.md) and run
`npm test -- tests/docs`. The [documentation checks](./tests/docs/docs-drift-pr226.test.ts)
verify the `db-integration` job and both commands, `npm run test:db` and `npm run check:db-types`.

| File | Audience | Topic |
|---|---|---|
| [docs/production/current-state.md](./docs/production/current-state.md) | **Everyone — read first** | Dated production snapshot and deployment evidence |
| [docs/production/capability-register.md](./docs/production/capability-register.md) | Engineers, auditors, operators, investors | Per-capability status matrix with evidence |
| [docs/production/known-limitations.md](./docs/production/known-limitations.md) | Reviewers, operators | Verified residual limitations, owners, next gates |
| [docs/production/migration-ledger.md](./docs/production/migration-ledger.md) | Developers, auditors | Migration facts and applied status |
| [docs/00_PRODUCT_OVERVIEW.md](./docs/00_PRODUCT_OVERVIEW.md) | Anyone | What Hone is and is not |
| [docs/01_ARCHITECTURE.md](./docs/01_ARCHITECTURE.md) | Developers | Next.js + Supabase + Stripe shape |
| [docs/02_DOMAIN_MODEL.md](./docs/02_DOMAIN_MODEL.md) | Developers | Studios, clients, appointments, the rest |
| [docs/03_SECURITY_AND_PRIVACY.md](./docs/03_SECURITY_AND_PRIVACY.md) | Reviewers | Tenant isolation, RLS, token routes, portal session |
| [docs/04_BOOKING_AND_PORTAL_FLOWS.md](./docs/04_BOOKING_AND_PORTAL_FLOWS.md) | Developers + product | Public booking, portal, cancel/reschedule |
| [docs/05_CONSENT_AND_FORMS.md](./docs/05_CONSENT_AND_FORMS.md) | Developers + legal reviewer | Consent templates, signatures, photo consent |
| [docs/06_PAYMENTS_AND_STRIPE.md](./docs/06_PAYMENTS_AND_STRIPE.md) | Developers + payment reviewer | Stripe Connect, card-on-file, manual fee charging |
| [docs/07_CALENDAR_AND_AVAILABILITY.md](./docs/07_CALENDAR_AND_AVAILABILITY.md) | Developers | Availability, drag-to-book, blockouts |
| [docs/08_EMAIL_SMS_AND_CRON.md](./docs/08_EMAIL_SMS_AND_CRON.md) | Developers | Resend, Twilio, cron routes |
| [docs/09_DATABASE_AND_RLS.md](./docs/09_DATABASE_AND_RLS.md) | Developers | Migrations, RLS principles, RPC review |
| [docs/10_DEPLOYMENT_AND_ENV.md](./docs/10_DEPLOYMENT_AND_ENV.md) | Operators | Vercel, Supabase, Stripe, Twilio, env vars |
| [docs/11_RUNBOOK.md](./docs/11_RUNBOOK.md) | Operators | Post-deploy checks, SQL recipes, incident handling |
| [docs/12_SMOKE_TESTS.md](./docs/12_SMOKE_TESTS.md) | Operators + reviewers | The smoke-test catalogue |
| [docs/13_BACKLOG_AND_DECISIONS.md](./docs/13_BACKLOG_AND_DECISIONS.md) | Anyone | Decision log + ranked backlog |
| [docs/14_AI_HANDOFF.md](./docs/14_AI_HANDOFF.md) | Future AI agents | **Historical** dated chronology. Read the canonical production set first (see Status); come here only when you need the order events happened |
| [docs/16_LIVE_PAYMENTS_READINESS.md](./docs/16_LIVE_PAYMENTS_READINESS.md) | Payment reviewers, operators | Verified payment posture + the controlled live-enablement runbook that was executed |
| [docs/18_LIVE_PAYMENTS_AUDIT.md](./docs/18_LIVE_PAYMENTS_AUDIT.md) | Payment reviewers | **Historical** pre-live audit (2026-06-10) |
| [docs/20_NEW_STUDIO_SETUP_RUNBOOK.md](./docs/20_NEW_STUDIO_SETUP_RUNBOOK.md) | Operators | Internal checklist for provisioning a new studio |
| [docs/22_AGENTIC_READINESS_AND_SAFETY.md](./docs/22_AGENTIC_READINESS_AND_SAFETY.md) | Anyone building AI/agentic features | **Read before any agentic work** — hard prohibitions, excluded surfaces, human-confirmation rules |
| [docs/24_ONBOARDING_V2.md](./docs/24_ONBOARDING_V2.md) | Developers + operators | Guided first-run studio onboarding (flag-gated) |
| [docs/integrations/google-calendar-sync.md](./docs/integrations/google-calendar-sync.md) | Developers | Google Calendar architecture + verified runtime status |
| [docs/runbooks/](./docs/runbooks/) | Operators | Per-rollout procedures **and their dated closeouts** — `migration-first-process.md`, `0155-…`, `0156-…`, `0157-whole-session-copy-rollout.md`, `chloe-charting-unification-rollout.md` |
| [docs/15_DOCS_MAINTENANCE.md](./docs/15_DOCS_MAINTENANCE.md) | Maintainers | When to update which doc |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Contributors | Branching, PR discipline, review expectations |
| [.github/pull_request_template.md](./.github/pull_request_template.md) | Every PR | Required checklist (PR #147) |

## Warnings

- **Live payments are enabled ONLY for approved studios, supervised.** Supervised live owner-run **session payments** are live for approved studios (Willow + Sam's controlled studio) — live Connect onboarding, charges and webhooks proven (**live refunds have never been exercised in production — `stripe_refunds` = 0 rows**); live/test isolation live. **Do not enable live payments for a new/unapproved studio** outside the supervised onboarding + approval process. Still off/held product-wide: **public booking card collection** (off), **deposits / packages / partial payments** (not built), **live manual no-show / late-cancel fees** (hard-held server-side — only `session_payment` charges live). **Broad self-serve live-payment rollout is not complete.** See [docs/production/current-state.md](./docs/production/current-state.md) for the canonical posture.
- **Do not enable auto-charge.** No automatic, background, batch, or public-triggered charge path exists. Charging is one manual practitioner click on a `ready` attempt. Anything different is a new design that needs review.
- **Do not bypass RLS or security review.** Every public route, token route, RPC grant, and `SECURITY DEFINER` function in this repo was chosen carefully. See [docs/03](./docs/03_SECURITY_AND_PRIVACY.md) before changing.
- **Do not expose tokenized routes to analytics.** PR #142 removed Vercel Analytics from `/portal/verify/[token]`, `/cancel/[token]`, `/reschedule/[token]`, `/manage/[token]`, `/intake/[token]`, `/calendar-feed/[token]` structurally. Adding analytics to those subtrees re-leaks the token to a third party.
- **Do not claim signatures are legally binding.** Consent + e-sign produces an evidence-friendly record. Enforceability under Ontario law depends on lawyer-reviewed wording.
- **Do not store raw card data, CVC, or Stripe `client_secret`.** Stripe holds the card; Hone stores brand, last4, expiry, and Stripe ids.

## Documentation maintenance rule

Every PR that changes product behavior, data model, security posture, payment behavior, env config, routes, cron, email/SMS, legal copy, or operational behavior **must update the relevant docs in the same PR**. The `.github/pull_request_template.md` checklist enforces this at review time. See [docs/15_DOCS_MAINTENANCE.md](./docs/15_DOCS_MAINTENANCE.md) for the map of "which doc to update for which change."

A PR is not complete if it changes behavior but leaves docs stale.

### Client portal

Every studio's clients see the redesigned portal by default. Owners can edit and publish its wording, or switch their studio to the classic portal, in Settings → Client portal. See the [verification and rollback steps](docs/11_RUNBOOK.md#client-portal-default-and-rollback).
