# 10 Deployment and environment

> **⚠️ Point-in-time notes below are superseded. Reconciled 2026-07-27.**
>
> - **Every** "migration 00xx NOT yet applied to production" / "pending production migration" note
>   below is **historical**. Current migration state: `npm run migration:state` and
>   [docs/production/migration-state.json](./production/migration-state.json).
> - **Do not trust any hardcoded migration number in this document.** Derive it from
>   `supabase/migrations/` and `supabase migration list --linked`.
> - **Live owner-run session payments are ENABLED and in use** for two approved studios —
>   Willow Electrolysis has **6 succeeded live-mode charges**, most recent 2026-07-26. Any
>   "live payments remain disabled" or "live mode is structurally blocked" aside below is
>   **false**. Still off/held: public-booking card collection (off and unwired),
>   deposits/packages/partial payments (not built), live manual no-show / late-cancel fees
>   (server-side hard hold). Broad self-serve live payments are **not ready**.
> - **Runtime-bearing application HEAD:** `96b28d62a5f3b9acd67d00b24c80caebd6a66e5d`;
>   Vercel production deployment `dpl_nZ6UBkGhK8vTAs8butVWwqNFXqmb` serving `hone.care`.
>
> Canonical current state: [docs/production/current-state.md](./production/current-state.md) ·
> [capability-register.md](./production/capability-register.md) ·
> [known-limitations.md](./production/known-limitations.md).

## Hosts and domains

The redesigned client portal is the default for every studio and needs no environment variable. Each studio owner can switch their own studio back to the classic portal in Settings → Client portal. See [default and rollback](./11_RUNBOOK.md#client-portal-default-and-rollback).

- **Hosting:** Vercel.
- **Production domain:** `https://hone.care` (also `https://www.hone.care`).
- **Production branch:** `claude/build-hone-saas-hOex7` (the default branch on GitHub). Every push to this branch triggers a production deploy.
- **Preview deploys:** every PR gets a per-deploy URL like `hone-z2uf-<hash>-samyukthssv-4841s-projects.vercel.app`.

## Supabase

- Project hosts `auth` (magic-link practitioner login), `postgres` (the application database), and `storage` if used.
- The CLI is linked to the project via `supabase link`. Use:
  - `supabase migration list --linked`; diff local vs remote migrations.
  - `supabase db push --linked`; apply locally-staged migrations to prod.
  - `supabase db query --linked "<sql>"`; read-only verification queries. **Do NOT use `db execute`; use `db query`.** See the [Supabase CLI prod-migration path](../README.md) memory.
- Supabase Auth redirect URLs must include:
  - `http://localhost:3000/auth/callback` (dev).
  - `https://hone.care/auth/callback` (prod).

## [HISTORICAL] Pending production migration: 0095 (PR #279, charting numbing + probe-lot confirm)

> **⚠️ COMPLETED LONG AGO — retained as an example of the migration-first ordering rationale.**
> **0095 is applied in production.** Read
> this section for the *ordering reasoning*, not for its status.

- Migration **0095** (`session_blocks.numbing_status` + `probe_lot_confirmed`) was in-tree and CI-verified but **not yet applied to production** *at the time this was written*.
- **Ordering matters (different from 0094):** the PR #279 app **writes** these two columns on every charting save, so the columns must exist in prod **before** the new app serves traffic. 0095 is **additive and backward-compatible** — the *current* (pre-#279) app never references the new columns, so 0095 is safe to apply to prod **ahead of merging #279**. **Recommended sequence: apply 0095 to prod first (approved), then merge PR #279.** Merging #279 before 0095 is applied would make charting saves fail in prod (writing to a non-existent column).
- Apply path (when approved): run the read-only preflight in the migration header (both counts 0 before apply) → `supabase db push --linked` for 0095 only → read-only verify both columns + the `session_blocks_numbing_status_check` exist. Legacy rows read as Not recorded / not confirmed.

## Storage / treatment images (PR #271, migration 0092)

- One **private** Supabase Storage bucket: **`treatment-images`** (`public = false`). There are no public buckets and no public URLs.
- Migration 0092 creates the bucket (`insert into storage.buckets (... public=false)`) + the `treatment_images` metadata table + RLS + studio-scoped `storage.objects` policies. The storage statements are wrapped so a platform-permission edge cannot fail the table migration.
  - **Production setup:** apply 0092 with `supabase db push --linked` (migration-first, explicit approval). **Manual fallback** — if the apply emits a notice that the `storage.buckets`/`storage.objects` statements were permission-skipped, create a **private** bucket named `treatment-images` (public OFF) in the Supabase dashboard; the metadata table + RLS apply unconditionally.
- Access is server-side only: uploads + short-TTL signed URLs are minted via the service-role client (`SUPABASE_SERVICE_ROLE_KEY`) inside server actions that first verify the caller's studio owns the row. No new env var is required (signed-URL TTL is a code constant). MIME allowlist: jpeg/png/webp; 15 MB cap; SVG/PDF rejected; server-generated `<studio_id>/<client_id>/<uuid>.<ext>` paths.
- **Hardening (PR #276, migration 0093 — NOT yet applied to production).** Objects are **service-role only**: 0093 drops the authenticated `storage.objects` select/insert policies for `treatment-images`, so members never access objects directly (no env change). 0093 also binds the metadata `storage_bucket`/`storage_path` to the row's own `<studio_id>/<client_id>/<file>.<ext>` shape (CHECK), enforces client/session/block same-studio + freezes identity columns (trigger), and the signer + page pre-signer reject any path they can't bind to the caller's studio+client before signing. **Apply 0093 with `supabase db push --linked` only after explicit approval** (same migration-first discipline as 0092; the same private-bucket manual fallback applies if the wrapped storage statements are permission-skipped). No public URLs; live payments remain disabled.
- **Content validation + EXIF stripping (PR #277, NO migration, NO env change).** Uploads are decoded + re-encoded server-side with **`sharp`** (`lib/images/treatment-image-sanitize.ts`, Node runtime): non-image / fake-MIME / SVG / HEIC / PDF / HTML / corrupt / oversized-pixel files are rejected, and EXIF/GPS/metadata is stripped before the sanitized bytes are stored. **Dependency note:** `sharp@^0.34.5` is now a **direct** dependency (it was already a transitive dep of `next`'s image optimizer and is built on Vercel, so no new native-build/optional-dependency risk; `package-lock.json` change is just the promotion, version unchanged). No new env var; the upload action runs in the Node runtime (no Edge).
- **Tenant consistency constraints (PR #278, migration 0094 — NOT yet applied to production, NO env change).** Adds composite same-studio FKs to clinical/import child tables (`sessions`, `session_blocks`, `client_intake_forms`, `imported_treatment_memories`, `treatment_plans`, `electrolysis_entries`) + parent unique keys. **Apply with `supabase db push --linked` only after explicit approval, and run the read-only preflight first** (the 8 mismatch-count queries embedded in the migration header — every count must be 0; a non-zero count means a real cross-tenant row → STOP). Composite FKs (no triggers); mirrors existing single-FK ON DELETE; non-destructive. No RLS/payment change.

## Stripe

- Connect Express. Pilot studio onboards via the in-app flow from `/settings/payments`.
- Connected-account webhook endpoint: `https://hone.care/api/stripe/webhook`. **Use the connected-account webhook, not the platform webhook.** Earlier confusion between the two caused signature-mismatch failures; the consolidated connected-account webhook is the only correct configuration today.
- Events to enable on the webhook: `account.updated`, `capability.updated`, `setup_intent.succeeded`, `setup_intent.setup_failed`. Other events are received and recorded with `ignoredInPhase1: true` summary.
- API version pinned to `2026-04-22.dahlia` in `lib/stripe/server.ts:STRIPE_API_VERSION`.
- **Live mode is ENABLED in production** for approved studios (`STRIPE_ALLOW_LIVE_MODE=true`). Willow Electrolysis has **6 succeeded live-mode charges**, most recent 2026-07-26. The earlier "structurally blocked" statement is superseded. **Vercel Preview / Development MUST still use `sk_test_*`.** The full readiness review and go/no-go checklist live in [docs/16](./16_LIVE_PAYMENTS_READINESS.md) (PR #168); the **ordered enablement sequence — env flip LAST, after the DB CHECK / claim RPC / runtime guards / webhook are each relaxed** — is [docs/16 §17.12](./16_LIVE_PAYMENTS_READINESS.md#1712-controlled-enablement-sequence--the-ordered-checklist-pr-297-prep-only) (PR #297). **The env flip was the LAST step of that sequence and it has been executed** — as proven by 6 succeeded live-mode charges on Willow through 2026-07-26. *(Historical, pre-enablement: "flipping `STRIPE_ALLOW_LIVE_MODE=true` alone is NOT enough … until every box is checked, do not flip it" was correct before the sequence completed.)* **Do not roll the flag back, rotate production keys, or onboard an ADDITIONAL studio to live mode without owner approval** — per-studio live enablement remains a supervised decision, and Preview / Development must stay `sk_test_*`. See also [docs/06 §3](./06_PAYMENTS_AND_STRIPE.md#3-live-mode-guards).
  - **Payment manual-review queue (PR #290):** the read-only admin page `/admin/payments/manual-review` is **operator-only** (the existing `ADMIN_EMAILS` / `isAdmin` gate — no new env var, no migration) and read-only (no Stripe call, no payment mutation). It surfaces stuck `pending_stripe` attempts + unresolved critical payment alerts for review; it does **not** enable live payments. Reconciliation steps live in docs/16 §17 / docs/11.
  - **Controlled-enablement + reconciliation runbook (PR #282):** the authoritative pre/during/post first-live-payment checklist, the read-only reconciliation SQL queries, and the **rollback plan** live in [docs/16 §17](./16_LIVE_PAYMENTS_READINESS.md#17-payment-reconciliation--controlled-live-payment-readiness-runbook-pr-282). **Rollback if anything looks wrong: set `STRIPE_ALLOW_LIVE_MODE` back to unset/`false`, revert any `sk_live_*` key to `sk_test_*`, pause the charging path, then inspect the admin Ops alerts page + the Stripe dashboard and document the outcome.** PR #282 is readiness/reconciliation only — it does **not** enable live payments or change any Stripe key/env.

## Resend

- Transactional email provider. Required env var: `RESEND_API_KEY`. **One verified sender domain and one address, `hello@hone.care`; a studio never supplies a From address and no per-studio DNS is required.**
  - **Client-facing mail** sends as `<Studio name> via Hone <hello@hone.care>`, with `Reply-To` set to the studio's contact address when one is usable. The studio name is **display text only**, sanitised so it cannot inject a mail header; an absent or unusable name falls back to exactly `Hone <hello@hone.care>`.
  - **Reply-To is derived server-side** from `studios.postcare_contact_email`, else `studios.owner_email` (`studioClientContactEmail`). If neither is usable the header is **omitted** — never fabricated, and never the client's own address.
  - **Hone-facing mail** (ops alerts, team invitations) deliberately keeps `Hone <hello@hone.care>` with no `Reply-To`: Hone is speaking as Hone.
  - **Hone learns only that Resend ACCEPTED a message.** There is no delivery webhook, no bounce or complaint tracking and no suppression list (COMMS-01D).

## Twilio

- Off by default per `studios.send_*_sms`. Per-client gated by `sms_consent_at` / `sms_opted_out_at`. STOP webhook at `/api/twilio/inbound-sms` signature-verifies via Twilio's standard validator.
- Either `TWILIO_MESSAGING_SERVICE_SID` (preferred) or `TWILIO_FROM_NUMBER` (E.164) must be set. `TWILIO_WEBHOOK_BASE_URL` should be the public origin Twilio POSTs to (`https://hone.care` in production).

## Upstash Redis

- **Required in production.** Provides the rate-limit token bucket for public surfaces (booking slot fetch + booking submit + magic-link request + token-route fetches + marketing waitlist/demo).
- **Missing config in production = the deploy fails (PR #262, PR #291).** `scripts/check-production-env-gates.mjs` (wired into `npm run build`) fails the Vercel production build when required production env vars are missing, so a misconfigured deploy cannot silently ship. It runs two gates: **(1, PR #262)** `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (public rate limiting must not be silently disabled); **(2, PR #291)** `OPS_ALERT_EMAILS` (critical ops-alert email delivery must not be silently disabled — the gate fails if it does not parse to ≥1 recipient). Each gate prints its own PASS/FAIL line (variable **NAMES only — never values/addresses**); the build aborts if any fails. Both enforce only when `VERCEL_ENV === "production"`; local/CI/preview builds are a no-op SKIP, so dev needs neither. There is **no emergency bypass**.
- **Transient outage still fails open** (deliberate): once configured, a runtime Upstash outage lets requests through with a throttled `ratelimit_backend_unavailable` alarm — a limiter outage must never block a real booking. The deploy gate is a presence check, so an outage does not trip it.
- Identifiers are hashed before use; no raw IPs or emails are stored, and neither the gate nor the limiter logs env values.

## Cron

**Cron (PR #258).** Every cron route validates `Authorization: Bearer $CRON_SECRET`. The production Vercel plan caps cron cadence at once-per-day, so:

- `/api/cron/materialize-recurring-breaks` — **Vercel Cron** (`vercel.json`, `0 8 * * *`, daily).
- `/api/cron/calendar-reconcile` — **Vercel Cron** (`vercel.json`, `0 9 * * *`, daily, B2.3-c3, **dormant** — zero intent-eligible studios while outbound flags OFF).
- `/api/cron/calendar-sync` — **Vercel Cron** (`vercel.json`, `30 9 * * *`, daily, B2.3-c3, **dormant** — `worker_enabled=false` → claim returns zero rows → no-work; the first scheduled run is the accepted B2.3-c2 no-work validation). Daily because the plan caps cron at once/day.
- `/api/cron/appointment-reminders` — **external scheduler** (`cron-job.org`), `GET` **every 15 minutes** with `Authorization: Bearer $CRON_SECRET`. A 2h-before reminder needs sub-daily checks and `*/15` exceeds the plan's cron cap, so it is not in `vercel.json`. The 30-min 2h window is covered by the 15-min cadence (see docs/08 for the schedule/window invariant). If the project moves to Vercel Pro, move this into `vercel.json` as `*/15 * * * *` and retire the external job.
- `/api/cron/no-show-check` — intentionally **not** scheduled (disabled stub).

**Reminder scheduler health (PR #265).** Because the every-15-min `/api/cron/appointment-reminders` job runs on the EXTERNAL scheduler (cron-job.org), Vercel's Cron tab gives no visibility into it. Each authorized successful run writes a non-sensitive "last successful run" heartbeat to Upstash (`reminder_cron:last_success`; ISO timestamp + aggregate counts; 24h TTL; best-effort/fail-open). The operator-only **/admin** console shows a **"Reminder scheduler"** card: **healthy** when the last success is within ~45 minutes (3 missed `*/15` cycles), **stale** when older, **missing** when none. If stale/missing: confirm the external scheduler is enabled and calling the route every 15 min with `Authorization: Bearer $CRON_SECRET` (the secret value is never displayed or logged), then check `/admin/ops-alerts` for `cron_route_failed` / `reminder_send_exhausted`.

**Reminder scheduler alerting (PR #283, hardened by PR OPS-01).** The PR #265 card was passive (only seen if an operator opened `/admin`). A best-effort `recordReminderSchedulerHealthAlert()` now runs from **three** existing daily Vercel crons — `materialize-recurring-breaks` (08:00 UTC), `calendar-reconcile` (09:00) and `calendar-sync` (09:30) — recording a **deduped** ops alert when the heartbeat is **degraded** (`reminder_scheduler_degraded`, warning), **stale** (`reminder_scheduler_stale`, **critical** → emails `OPS_ALERT_EMAILS`) or **missing** (`reminder_scheduler_missing`, critical → emails). No new scheduler/cron/migration; the check never sends reminders and never calls the reminder route.

Three things changed in OPS-01: `stale` escalated from warning to **critical** (only critical severity is emailed, so the old warning meant a dead scheduler stayed silent until the 24h heartbeat TTL expired it into `missing` — up to ~48h); a **degraded** band (31–45 min) was added so a silent cadence regression is no longer reported as `healthy`; and the check moved into a `finally` / gained two more callers so an unrelated failure in one host cron can no longer skip that day's monitoring. Worst-case detection is now **≈22.5h**, down from ~25–48h. The admin card stays the real-time view; operators resolve alerts manually. Full runbook: **docs/08 §"Reminder scheduler alerting + runbook"**.

**Production evidence (2026-08-12, SHA `773dbc7008b5`).** The external scheduler was observed firing at `hone.care` at **23:00:19Z / 23:15:10Z / 23:30:14Z**, all **HTTP 200**, ~15 minutes apart; an unauthenticated probe returned `401`. That is a **proven runtime fact**. Scheduler *ownership* (cron-job.org account owner, backup owner, single-job confirmation, alert recipient) remains an **unverified human fact** — see the checklist in docs/08.

## Environment variables

Authoritative source: [`.env.local.example`](../.env.local.example). The summary below mirrors that file.

| Variable | Required? | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Required | Supabase project URL. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Required | Supabase anon key. |
| `SUPABASE_SERVICE_ROLE_KEY` | Required (server) | Service-role key. Never exposed to the client. |
| `NEXT_PUBLIC_APP_ORIGIN` | **Required in production** | Used to build cancel/reschedule/manage/intake/portal URLs in outgoing email + SMS. No silent fallback. See [docs/03 §7](./03_SECURITY_AND_PRIVACY.md#7-production-config-fail-closed-pr-143). |
| `RESEND_API_KEY` | Required for email features | |
| `CRON_SECRET` | Required for `/api/cron/*` | Generate via `openssl rand -hex 32`. |
| `APPOINTMENT_SIGNING_SECRET` | Required | HMAC for legacy cancel/reschedule tokens (column-based tokens are the primary path; HMAC remains the fallback). |
| `INTAKE_SIGNING_SECRET` | Required | HMAC for `/intake/<token>`. |
| `ADMIN_EMAILS` | **Required in production** | Comma-separated allowlist for `/admin`. Production with no/empty value makes `isAdmin()` return false for everyone (PR #143 fail-closed). |
| `PORTAL_FINGERPRINT_SALT` | **Required in production for diagnostics** | Salts SHA-256 of IP / UA / email hashes on `client_portal_magic_links` and `client_consent_signatures`. Missing in production → `hashFingerprint()` returns null; portal login still works (diagnostic-only). |
| `OPS_ALERT_EMAILS` | **REQUIRED in production** (comma-separated recipient list) | Read by `lib/ops/alert-email.ts` (since PR #193): every **critical** ops alert (payment / storage / cron / webhook failure) emails these recipients via a bare Resend client, AFTER the durable `ops_alerts` row, never throwing. When unset/empty the email is a silent no-op (once-per-instance warning) and the alert exists only as a DB row + `/admin/ops-alerts`. **PR #291: the production env gate (`scripts/check-production-env-gates.mjs`) fails the production build if `OPS_ALERT_EMAILS` does not list ≥1 recipient** (whitespace-only / comma-only counts as none), so a production deploy cannot silently ship with critical-alert email disabled. **Outside production (local / CI / preview) it is optional** — the gate SKIPs (it keys on `VERCEL_ENV === "production"`). The gate prints variable NAMES only — never the configured addresses. |
| `STRIPE_SECRET_KEY` | Required for any Stripe surface | `sk_test_*` everywhere; `sk_live_*` only when `STRIPE_ALLOW_LIVE_MODE=true` AND not Preview/Development. |
| `STRIPE_ALLOW_LIVE_MODE` | Default `false` | Live-mode gate. Leave unset / `false` until a deliberate live-mode PR. |
| `STRIPE_WEBHOOK_SECRET` | Required | Signing secret from the connected-account webhook in the Stripe dashboard. |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Required for portal Add-card surface | `pk_test_*` mirrors the secret-key gate; portal renders calm unavailable surface if missing. |
| `STRIPE_CONNECT_COUNTRY` | Default `CA` | Hardcoded for Canadian rollout. |
| `UPSTASH_REDIS_REST_URL` | **Required in production** | Public rate limit. Missing in prod → the production build fails (PR #262 gate). Runtime still fails open on a transient outage. |
| `UPSTASH_REDIS_REST_TOKEN` | **Required in production** | Same. |
| `TWILIO_ACCOUNT_SID` | Optional | SMS subsystem gated on this. |
| `TWILIO_AUTH_TOKEN` | Optional | Same. |
| `TWILIO_FROM_NUMBER` | Optional | E.164 number. Either this or `TWILIO_MESSAGING_SERVICE_SID` must be set if SMS is in use. |
| `TWILIO_MESSAGING_SERVICE_SID` | Optional | Preferred over `TWILIO_FROM_NUMBER` when both are set. |
| `SMS_PHONE_HASH_KEYS` | **Required for any SMS (0423)**; sensitive | JSON map `{"<key id>": "<32 random bytes, base64>"}` of EVERY key still in use. The STOP/START ledger stores a phone number only as an HMAC under these keys (`lib/sms/phone-hash-core.ts`). **A different key per environment**: Production, Preview and local never share one. Missing or malformed: no text is sent and an inbound STOP answers 500 (the provider retries). Keys are only ever added; losing one loses the opt-outs hashed under it, so SMS stays off until the owner decides. Never in git, a log or a chat. |
| `SMS_PHONE_HASH_ACTIVE_KEY` | **Required with the above** | The key id new ledger rows are written with. Must be a key in `SMS_PHONE_HASH_KEYS`. |
| `HONE_PAYMENT_WEBHOOK_MAINTENANCE` | Optional, **OFF by default (unset)** | The #1035 S1→S3 cutover switch (`lib/billing/payment-webhook-maintenance.ts`). Only the exact literal `"1"` turns it ON; unset, empty and every other value (`true`, `on`, ` 1`) are OFF, and OFF is today's webhook behaviour unchanged. Read on every request, server-side only. When ON, the Stripe webhook defers `payment_intent.payment_failed` and `charge.refunded` (B-OLD's direct money writers, which 0239/0240 do not revoke): it answers **500** and releases the claim (`release_stripe_event_claim_with_error`, `payment_webhook_maintenance_deferred:<type>`) before any read or write, so Stripe redelivers them to the next build. One structural `stripe_webhook_maintenance_deferred` stderr line per delivery, no ops alert. `payment_intent.succeeded`, `setup_intent.succeeded` and `charge.dispute.created` are never affected. **Setting it in production is an operator action under Sam's authority, for the cutover window only**; leaving it on stalls failed-payment and refund reconciliation until Stripe's retries (up to ~3 days live) run out. **Unset `HONE_PAYMENT_WEBHOOK_MAINTENANCE` BEFORE the S3 (#1035) deployment is created. The gate survives the merge into B-1035's bound arms.** Changing it requires a redeploy of the current build (Vercel fixes environment variables per deployment, so "read per request" means per deployment in production); it is an operator action under Sam's authority. |
| `HONE_PERF_TIMING` | Optional, **off by default** | Set to the literal `"1"` to enable the coarse authenticated-route timing spans in `lib/observability/perf-timing.ts` (app shell, Clients, Client profile, Calendar, Records). Any other value, including unset, is a true passthrough that records nothing. Emits ONE structured `perf_route_timing` JSON line per request to stderr (Vercel logs) plus a Sentry span per phase on sampled traces — **no new observability vendor**. The payload carries durations and a closed set of span names only; there is no free-text field, the request path is never read (an authenticated path such as `/clients/<uuid>` is itself a client identifier), and a span name outside the allowlist is dropped without being logged. **Intended for a measurement window, not as a permanent production default** — every line is written at error level, so leaving it on will colour error-rate dashboards. No production env gate: this var guards a feature's *absence*, not its presence.
| `TWILIO_WEBHOOK_BASE_URL` | Recommended | Public origin Twilio POSTs to. Falls back to `request.url`. Also the base of the `StatusCallback` (`/api/twilio/message-status?m=<ledger row>`, SMS-00) for every **ledgered** outbound SMS. Appointment confirmations and reminders are ledgered from SMS-02 on, and waitlist invitation texts from SMS-01 (this change). When this is **unset, no delivery-status reports are requested** and ledgered attempts are settled from the provider's synchronous answer alone. |
| `HONE_SMS_NON_PRODUCTION_SENDS` | Optional, **unset by default** | SMS-00 fence override. Every Vercel environment other than `production` is refused before any Twilio credential is read, because previews carry the live credentials and run against the production database. Only the exact value `allow` opens a non-production deployment; never set it on a preview that points at production data. |
| `NEW_CLIENT_WAITLIST_STUDIO_SLUGS` | Optional | **Server-only** comma-separated allowlist of studio **slugs**, matched exactly after trim + lowercase. Unset or empty disables the feature. ⚠️ **NOT TRUE FOR A CUT-OVER STUDIO:** `resolveAdmission` returns a stamped `new_client_admission_mode` **before** it consults this list, so clearing it leaves a cut-over studio on whatever mode its owner chose — WAITLIST included. Clearing it disables the feature only for a studio **still on the legacy bridge**. **Willow Electrolysis is in the cut-over class**: its mode was persisted as `waitlist` on 2026-10-01, so clearing this list does **not** disable its new-client admission. Never prefix `NEXT_PUBLIC_`. Read by `lib/booking/new-client-waitlist.ts`; behaviour is defined by PR #601. |
| `NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS` | Optional | ⚠️ **DATED EVIDENCE, NOT A CURRENT READING.** `willow-electrolysis` **WAS** named here — proven for the instants at which durable rows were written, the earliest **2026-08-25T22:27Z** and the latest **2026-09-15**. That is the whole of what the evidence supports. **IT IS NOT A CLAIM ABOUT THE VALUE NOW.** The rows are durable and survive the flag; `lib/booking/new-client-waitlist.ts` re-reads `process.env` on every call, so for a studio **still on the legacy bridge** an operator clearing this variable returns new submissions to the WAIT-01 path **immediately**, while every row already written stays exactly where it is. ⚠️ **IT IS NOT A KILL SWITCH FOR A CUT-OVER STUDIO.** Once a studio's `new_client_admission_mode` is persisted, `newClientWaitlistCommitIsDurable` returns at its cut-over check **before** this list is read, and the admission reader answers the stamped row before the env bridge — so clearing this variable changes neither that studio's admission nor its commit point. **`set_new_client_admission_mode` changes a cut-over studio's ADMISSION MODE, and that is not the same thing as a commit-point rollback.** **THE CONTRACT, IN FULL, BECAUSE A PARTIAL VERSION IS WHAT WENT WRONG HERE:** (1) for **NEW-CLIENT ADMISSION AND COMMIT-POINT ROUTING**, clearing or emptying either env list affects **only a studio still on the legacy bridge** — ⚠️ **but that is scoped to new-client routing and is NOT a statement that env edits are inert at a stamped studio.** `NEW_CLIENT_WAITLIST_STUDIO_SLUGS` is read **independently** by EMERG-01's free-consult reschedule restriction (`isFreeConsultWaitlistOnlyReschedule` → `isNewClientWaitlistEnabled`), which never consults `new_client_admission_mode`. Editing that list at a **cut-over** studio therefore still changes whether an **already-confirmed free consultation** can be self-service moved. Deliberately so: an owner changing new-client admission must not move the rights of a confirmed appointment; (2) `set_new_client_admission_mode` is the supported way to change a cut-over studio's **ADMISSION MODE**; (3) ⚠️ **RESTORING A CUT-OVER STUDIO TO WAIT-01 EMAIL-ONLY COMMIT SEMANTICS IS NOT SUPPORTED BY ANY EXISTING MECHANISM** (a consequence of the three-mode set and the bridge's own law, derivable from source rather than measured) — `waitlist` keeps it durable *by law*, and `open` / `closed` remove the waitlist rather than making it email-only; (4) **a mode transition is therefore NOT a commit-point rollback**, and must never be described as one. Restoring email-only would need a **new, explicitly designed and supported mechanism**, not an operator workaround. A persisted row can therefore never prove present configuration. **The value is Sensitive and was NOT read** — not then and not since. To learn the current state, confirm it in the product, not from this table or from row counts. **This entry previously asserted the present tense in both directions**: first that production named no studio, then that it names one. Both over-read their evidence. Setting it is a release decision, never a configuration tweak. **Server-only** comma-separated allowlist of studio **slugs**, matched exactly after trim + lowercase, same semantics as the gate above and read by the same module. Decides whether a waitlisted studio's submissions are COMMITTED TO THE DATABASE (WAIT-02, migration 0185) or delivered as an email (WAIT-01). **Subordinate to the gate**: it is consulted only for a studio the gate has already waitlisted. **Naming a studio in `NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS` activates nothing unless that studio is also named in `NEW_CLIENT_WAITLIST_STUDIO_SLUGS`.** Unset or empty means every studio **that is still on the legacy bridge** stays on the WAIT-01 commit point; a cut-over studio is unaffected, because its persisted mode is answered first. Clearing it is the whole kill switch **for a legacy-bridge studio only — it is not a kill switch for a cut-over studio**. Also gates the Settings → Waitlist tab **for a legacy-bridge studio whose queue read returns no active entries — or whose queue read FAILS.** ⚠️ **TWO INDEPENDENT REASONS THIS VARIABLE MAY NOT GATE THAT TAB AT ALL** (`app/(app)/settings/layout.tsx`): the visibility rule is `isOwner && (newClientWaitlistCommitIsDurable(...) || hasActiveWaitlistEntries(...))`, so (a) for a **cut-over** studio the bridge returns true at its cut-over check **before** reading this list, and (b) a studio whose queue read **succeeds and finds** active entries keeps the tab through the second disjunct. ⚠️ **(b) IS FAIL-CLOSED, SO IT IS NOT UNCONDITIONAL:** `hasActiveWaitlistEntries` (`lib/waitlist/operator-queue-presence.ts`) logs and returns `false` on **any** database or RLS error, which leaves `newClientWaitlistCommitIsDurable` as the only live disjunct — so during a transient queue-read failure this variable **does** gate the tab for a legacy-bridge studio that really does have entries. **Clearing this variable still does not hide the tab for Willow**, but that is because of (a) — it is cut over — and (a) does not depend on any query succeeding. Never prefix `NEXT_PUBLIC_`. **Stage A** additionally forbade production from naming ANY studio, enforced at deploy time, because the public privacy notice did not cover a waitlist prospect. **WAIT-02B Stage B1 shipped that disclosure** (`app/privacy/page.tsx` §§2, 3, 4, 6, 8, 9, plus the collection notice on the public waitlist form), so the blanket prohibition is gone. What remains at deploy time is **report-only**. **Gate 4 is report-only.** **It does not fail the build solely because of `NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS`.** **Runtime exact-membership is the activation control.** ⚠️ **THAT PINNED SENTENCE IS ABOUT A STUDIO STILL ON THE LEGACY BRIDGE; IT IS NOT THE CONTROL FOR A CUT-OVER STUDIO**, whose persisted `new_client_admission_mode` is answered first. ⚠️ **AND THE REPORT THIS ROW ENDORSES HAS NOT CAUGHT UP.** `scripts/check-production-env-gates.mjs` still prints that an empty list leaves the durable waitlist dark with every studio on the WAIT-01 commit point, and that every studio not named stays dark — both **false for a cut-over studio**, because `newClientWaitlistCommitIsDurable` returns at its cut-over check before reading the list. **So clearing the list and deploying can produce a PASS that reads like a successful commit-point rollback when nothing rolled back.** Do not read that PASS as evidence about a cut-over studio. Scoping the script, its pinned contract sentence and its test is **tracked follow-up CODE work, deliberately NOT done in this documentation change** — the pinned sentences in this row are reproduced verbatim across `docs/03`, this file and the script, so changing them is a cross-file contract edit rather than a wording fix. **The production-only configuration report is skipped outside production, while runtime membership still applies.** **A green check is not proof of activation.** That script has no database access and does not read `NEW_CLIENT_WAITLIST_STUDIO_SLUGS`, so it can prove neither that an entry identifies an existing `studios.slug` row nor that the named studio's intake is waitlisted at all; it reports CONFIGURED NORMALISED ENTRIES, an upper bound on what could activate. Confirm activation in the product.

    An earlier Stage-B1 draft *aborted* the build on any entry outside the 1–64 lowercase-alnum-hyphen shape. That shape is what current application writers enforce, **not the domain of `studios.slug`** — migration 0010 adds `slug text` with a UNIQUE constraint and no shape or length check, and its name-based backfill appends a 7-character id suffix without truncating, so a legacy, backfilled or directly-created row can hold a slug outside it that `slugIsListed()` matches exactly. The gate was therefore stricter than the runtime it guards and would have blocked a legitimate activation. The convention check survives only as a **non-blocking WARNING** that asserts nothing about whether a studio exists. Membership stays exact Set equality: no value is ever read as a pattern, and there is no global-enable mode. **Before naming a studio here, confirm the §13 notice process** — material changes are emailed to account holders at least 30 days before taking effect, and `EFFECTIVE_DATE` in `app/privacy/page.tsx` is the one place that records the outcome of that decision. |

## Environment behavior matrix

| `NODE_ENV` / `VERCEL_ENV` | Origin resolution | Stripe key allowed |
|---|---|---|
| production / production | `NEXT_PUBLIC_APP_ORIGIN` required (throws if missing) | `sk_test_*` always; `sk_live_*` only with `STRIPE_ALLOW_LIVE_MODE=true` |
| production / preview | `NEXT_PUBLIC_APP_ORIGIN` → `VERCEL_URL` → throw | `sk_test_*` only (live blocked regardless of flag) |
| development | `NEXT_PUBLIC_APP_ORIGIN` → `http://localhost:3000` | `sk_test_*` only |

## Production fail-closed summary

| Variable | Missing in prod → |
|---|---|
| `NEXT_PUBLIC_APP_ORIGIN` | `getRequiredAppOrigin()` throws; any link-generation action 500s. **Visible failure**, not silent wrong-domain. |
| `ADMIN_EMAILS` | `isAdmin()` returns `false` for every caller; `/admin` redirects to `/dashboard`. One-shot sanitized log fires. |
| `PORTAL_FINGERPRINT_SALT` | `hashFingerprint()` returns null; diagnostic columns store null; portal login still works. One-shot sanitized log fires. |
| `CRON_SECRET` | All `/api/cron/*` routes return 401. Cron is effectively disabled. |
| `STRIPE_SECRET_KEY` | `getStripe()` throws when any Stripe surface is hit. |
| `STRIPE_WEBHOOK_SECRET` | Webhook signature verification fails; webhook returns 400. |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Production **build fails** (PR #262 gate `scripts/check-production-env-gates.mjs`, wired into `npm run build`); a misconfigured deploy cannot ship with public rate limiting silently disabled. Runtime still **fails open** on a transient outage (throttled `ratelimit_backend_unavailable` alarm); the gate is a presence check with no bypass. |

## Browser security headers (PR #150)

`next.config.ts` ships a global enforced CSP plus HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, and Permissions-Policy on every route. Token-bearing routes additionally override Referrer-Policy back to `no-referrer` and carry `X-Robots-Tag: noindex, nofollow` (PR #142, preserved).

What the headers depend on for correctness:

- `NEXT_PUBLIC_SUPABASE_URL` must be set at build time. The CSP `connect-src` is scoped to that specific Supabase host BOTH as `https://<host>` AND as `wss://<host>` (the realtime websocket origin). A missing value falls back to `https://*.supabase.co` + `wss://*.supabase.co` (wider than ideal); set the env in every environment.
- If you add a third-party browser integration (Sentry, an analytics provider, a CDN), you must extend the CSP in the same PR. See `lib/security/headers.ts` and [docs/03 § Global browser security headers](./03_SECURITY_AND_PRIVACY.md).
- Local dev over HTTP ignores HSTS. The same enforced CSP applies in dev with one extra source: `'unsafe-eval'` in `script-src` for Next HMR. Production builds do not need it.

## Stripe warnings

- **Test vs live keys.** Vercel Preview and Development environments **MUST** use `sk_test_*` regardless of `STRIPE_ALLOW_LIVE_MODE`. The key-gate enforces this and throws if a live key is presented in those environments.
- **Webhook secret.** The signing secret in `STRIPE_WEBHOOK_SECRET` must match the connected-account webhook (not the platform webhook). A mismatch causes every webhook to return 400 and Stripe will retry until the operator fixes it.
- **Live-mode opt-in.** `STRIPE_ALLOW_LIVE_MODE=true` is the only way `sk_live_*` is accepted. **Production sets it** — the earlier "the current production deployment leaves this unset" statement is superseded, as proven by 6 succeeded live-mode charges on Willow Electrolysis. It was flipped through the controlled enablement sequence in [docs/16 §17](./16_LIVE_PAYMENTS_READINESS.md) — **the env flip was the LAST step of that sequence and it has been executed.** *(Historical, pre-enablement: flipping the flag alone was never sufficient; the DB CHECK, claim RPC and webhook work had to land first. That ordering is now complete.)* Enabling live payments for an **additional** studio is still a per-studio supervised-onboarding decision, not an env change. **Vercel Preview and Development MUST still use `sk_test_*` regardless of the flag** — the key gate enforces this.
- **Stripe-write source gate.** `scripts/check-stripe-gates.mjs` (run in CI + by `scripts/verify-production.mjs`) is a **source-gate/read-only** inventory of every Stripe mutating call: money movement stays **1/1/0/0**, the six non-money writes (`customers.create`, `setupIntents.create`, `accounts.create`, `accountLinks.create`, `accounts.createLoginLink`, browser `confirmSetup`) are exactly-count pinned to their one file each, and any **unknown/unclassified** Stripe write hard-fails. It changes no runtime behavior. Full inventory: [docs/06 §3b](./06_PAYMENTS_AND_STRIPE.md#3b-complete-stripe-write-source-inventory-pr-309).

## Deployment verification (per-PR)

After every merge to the default branch:

1. Poll the Vercel commit status until `state=success`.
2. Confirm the deployment `target=production` and `state=READY` via the Vercel MCP `get_deployment`.
3. Confirm the deployment is aliased to `hone.care` and `www.hone.care`.
4. Run the anonymous smoke checks in [docs/12 §10](./12_SMOKE_TESTS.md#10-security-route-smoke).

If anything looks off, the rollback path is to push the previous commit's SHA forward (revert merge commit + force-deploy). The [docs/11 Runbook](./11_RUNBOOK.md) has the steps.

## Read-only production verification (before live payments)

Before enabling live payments or broadening sensitive-data use, run the **operator-only, read-only** production verification from the production-linked Mac:

```
node --env-file=.env.local scripts/verify-production.mjs
```

It proves remote production matches the repo's required state — migration max **derived from `supabase/migrations/` at run time, never hardcoded** + the 0093/0097/0098/0099 effects, private treatment-image bucket, RLS on the critical tables, zero unresolved critical payment ops alerts, the Stripe gates, and a fresh reminder heartbeat — printing only PASS/FAIL/INCOMPLETE (no secrets/PII) and exiting non-zero if anything is unverified. It performs **no writes, no migration, no cron, no email, no Stripe writes**, and is **not** a CI gate or a live-payment enablement step. Full runbook + the remaining manual dashboard checks: [docs/16 §17.13](./16_LIVE_PAYMENTS_READINESS.md#1713-read-only-production-verification-pr-308).
