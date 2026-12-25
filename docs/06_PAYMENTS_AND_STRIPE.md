# 06 Payments and Stripe

> **Status note (reconciled — supersedes stale detail below).** The **single** canonical charge executor is `lib/billing/session-payment-charge.ts` (`runSessionPaymentCharge`), which handles session payments **and** the late-cancellation / no-show **fee** charges on the canonical `payment_charge_attempts` ledger. The legacy `lib/billing/manual-fee-charge.ts` executor was **deleted in PR #218**; fee unification onto `payment_charge_attempts` is **complete (PR #196, migration 0083)**. `scripts/check-stripe-gates.mjs` pins **exactly one** `paymentIntents.create` (`session-payment-charge.ts`) and **one** `refunds.create` (`lib/billing/payment-refund.ts`); `charges.create` / `checkout.sessions` are **0**. Payment-outcome zero-row detection was added in PR #263. **Supervised live owner-run session payments are LIVE for approved studios** (Willow + Sam's controlled studio; live Connect + charges + webhooks proven; refunds deployed but with **zero production rows on this baseline** (`stripe_refunds` = 0); disputes alert-only and never exercised; live/test isolation live; Stripe gates 15 PASS). Still **off / held:** public booking card collection, deposits / packages / partial payments, and live manual no-show / late-cancel fees (hard-held); broad self-serve live payments are not ready. Sections below that still describe a separate `manual_fee_charge_attempts` runtime as the active charge path, or that say "live payments remain disabled / enablement has not started," are **retained as historical / point-in-time design detail (superseded 2026-07-08)**; where they conflict with this note, **this note is authoritative** (canonical: [docs/production/current-state.md](./production/current-state.md)).

## 1. Current payment status

| Capability | State |
|---|---|
| Stripe Connect Express onboarding | **Production — live + test**, mode-scoped (0103). Willow Electrolysis and the controlled test studio both hold enabled **live** accounts (charges + payouts) |
| Card-on-file via SetupIntent on connected account | **Production — live + test**, with live/test isolation (8 stored payment methods) |
| Test-mode cancellation/no-show fee charge | **Production**, test mode — **unified onto `payment_charge_attempts`** (PR #196, migration 0083); the legacy `manual_fee_charge_attempts` runtime was removed in PR #218 (historical rows readable only) |
| Test-mode session payment charge end-to-end (prepare, run, status UX, completion-to-billing handoff) | **Production**, test mode on `payment_charge_attempts` (PRs #171-#174, #180, #181) |
| Receipts (session-payment receipt email) | **Production — live + test** (PR #175); live receipts have been issued for approved studios. Manual-fee charge notice still not built |
| Receipts for cash, e-transfer, other and waived visits (#2313, migration 0501) | **Built, not released.** Owners view and download them. Clients see or get one (portal, email) only while the operator switch `HONE_CLIENT_RECORDED_RECEIPTS_ENABLED` is on; it is off by default ([docs/10](./10_DEPLOYMENT_AND_ENV.md)). Sam approved the wording on 21 Dec 2026. A waiver is a "Fee waiver confirmation" and never counts as money paid |
| Refunds (full-amount, reason-agnostic, `payment_charge_attempts`) | **Production**, test mode (PR #178) |
| Webhook reconciliation for `payment_charge_attempts` | **Production — live + test** (PR #179). *(Corrected 2026-07-27: "live events hard-ignored at handler entry" is superseded — `shouldIgnoreLiveModeEvent` is now a MODE-MISMATCH guard, ignoring events whose mode differs from the runtime, not all live events. Live webhooks are processed for approved studios.)* |
| Dispute handling | **Alert-only** (PR #179: `charge.dispute.created` fires a critical ops_alert); no automated response. A lost one returns Hone's own 0.5% fee in proportion, if the payment carried it (docs/16 §12.7) |
| Automatic charging | **Not built** |
| Batch charging | **Not built** |
| Public booking card-required flow | **Schema present (migration 0032), code dormant** |
| Live mode | **ENABLED for approved studios and in active use** — see §3. **Willow Electrolysis has 6 succeeded live-mode charges, most recent 2026-07-26.** The pre-live "blocked by three guards" posture below is **historical** |

## 2. Stripe Connect model

Studios onboard via **Stripe Connect Express**. Each studio gets a connected account on Stripe's side; `studio_payment_settings` stores the connected-account id and status. Cards are saved on the connected account (not on the platform); charges are direct charges on the connected account.

**Why direct charge instead of platform charges:**

- The pilot is one studio in one country; platform fees / tax handling are out of scope. (Since HON-90 a card treatment payment can carry a 0.5% application fee, switched off: docs/16 §12.7.)
- The PCI burden stays on Stripe.
- The Hone side never sees a `customer` or `payment_method` on the platform; every Stripe call carries `{ stripeAccount }` to scope the request to the connected account.

**Why SetupIntent on the connected account:**

- Card-on-file is for future-use charging by the studio. The PaymentMethod must live on the connected account so the later PaymentIntent has access.
- Customers (`client_stripe_customers`) are per-`(client, studio, account, livemode)`.

## 3. Live-mode guards

**CURRENT STATE — verified 2026-07-27.**

> **⚠️ The three-guard "live mode is blocked" model described below is HISTORICAL.** It was
> the pre-live posture. **Live payments are enabled and in use.** The guards were deliberately
> altered through the controlled enablement sequence in
> [docs/16 §17.12](./16_LIVE_PAYMENTS_READINESS.md#1712-controlled-enablement-sequence--the-ordered-checklist-pr-297-prep-only),
> which is the record of how it was done.

**What is actually true now:**

1. **Key gate — still present, now satisfied.** `lib/stripe/server.ts:assertStripeKeyAllowed`
   still refuses `sk_live_*` unless `STRIPE_ALLOW_LIVE_MODE=true`. Production sets it.
   **Vercel Preview / Development MUST still use `sk_test_*` regardless of the flag.**
2. **Code gate — no longer a block.** `inferStripeLivemode()` now drives *mode-aware*
   behaviour rather than a `live_mode_blocked` short-circuit for session payments. (The legacy
   `lib/billing/manual-fee-charge.ts` was deleted in PR #218.)
3. **DB CHECK — the constraint on the canonical ledger NO LONGER EXISTS.** Migration **0101**
   dropped `payment_charge_attempts_livemode_false_check`. Verified in production 2026-07-27
   via `pg_constraint`: the **only** remaining livemode CHECK is
   `manual_fee_charge_attempts_livemode_false_check` — `CHECK ((stripe_livemode = false))` —
   on the **legacy, read-only** manual-fee table. The canonical `payment_charge_attempts`
   ledger holds **8 rows with `stripe_livemode = true`** (6 Willow, 2 the controlled test
   studio), which is only possible because the constraint is gone.

   **Do not state that a DB CHECK prevents live rows on `payment_charge_attempts`.** It does
   not, and has not since 0101.

**The guard that IS still load-bearing today** is the **live charge-reason allow-list**:
`lib/billing/live-charge-reason-allowlist.ts` blocks every non-`session_payment` reason in
live mode, enforced at **both** prepare and execute. That is why live manual no-show and
late-cancellation fees remain **held** while live session payments flow.

Canonical posture: [docs/16 header](./16_LIVE_PAYMENTS_READINESS.md) ·
[capability-register.md §7](./production/capability-register.md).

## 3b. Complete Stripe-write source inventory (PR #309)

`scripts/check-stripe-gates.mjs` is a **source-gate / read-only** grep over runtime code (`app/`, `lib/`, `middleware.ts`, `next.config.ts`) — it changes **no runtime payment behavior** and makes **no Stripe API calls**. PR #309 expanded it from a money-movement-only gate into a **complete inventory of every Stripe mutating call**, in three classes:

- **Money movement (unchanged — remains 1/1/0/0):** `paymentIntents.create` **=1** (`lib/billing/session-payment-charge.ts`), `refunds.create` **=1** (`lib/billing/payment-refund.ts`), `charges.create` **=0**, `checkout.sessions` **=0**. The output lines are byte-compatible with the pre-#309 gate (relied on by `scripts/verify-production.mjs`).
- **Non-money Stripe writes (now explicitly inventoried, exactly-count pinned):** these create Stripe objects/accounts but move **no money** and are **test-mode gated** at runtime (the shared `getStripe()`/`assertStripeKeyAllowed()` key gate + `inferStripeLivemode()`):
  - `customers.create` **=1** → `lib/stripe/setup-intent.ts` (card-on-file customer)
  - `setupIntents.create` **=1** → `lib/stripe/setup-intent.ts` (card-on-file SetupIntent)
  - `accounts.create` **=1** → `lib/stripe/account.ts` (Connect Express account)
  - `accountLinks.create` **=1** → `lib/stripe/account.ts` (Connect onboarding link)
  - `accounts.createLoginLink` **=1** → `lib/stripe/account.ts` (Connect dashboard login link)
  - `confirmSetup` (browser Stripe.js) **=1** → `app/portal/PortalPaymentMethodForm.tsx` (portal card save)

  A second occurrence or a new site is a **deliberate review event** (update the allowlist/count + add a docs/13 decision) — exactly like the money-movement discipline.
- **Unknown / unclassified Stripe writes (hard-FAIL):** a catch-all matches any Stripe write **shape** — a `stripe.<…>.<write-verb>` chain (`create`/`update`/`delete`/`cancel`/`confirm`/`capture`/`finalize`/`void`/`expire`/`reject`/`attach`/`detach`/…) or a browser `confirmSetup`/`confirmPayment`/`confirmCardPayment` — and subtracts every occurrence already accounted for by a classified rule. Any residual (a new verb, a new namespace, or a write in a new file) **fails the gate and names the offending file/method**. Comments are stripped first so a prose mention never trips it; read-only `.retrieve`/`.list` are excluded by construction.

**Read-only Stripe calls** (not writes, not gated): `payouts.list` + `payouts.retrieve` + `balanceTransactions.list` (`lib/billing/deposit-read.ts`, section 4e), `paymentIntents.retrieve` (`session-payment-charge.ts`), `paymentMethods.retrieve` + `accounts.retrieve` (`app/api/stripe/webhook/route.ts`), `accounts.retrieve` (`lib/stripe/account.ts`).

This is a **source gate only** — no runtime payment behavior changed, no live-mode guard touched, **live payments remain disabled**.

## 4. Card-on-file flow (portal SetupIntent)

Gating order (PR #158 clarifies what the client sees in each state; PR #170 adds the current-version branch):

1. Studio has no active `card_authorization` template → portal shows `"Card setup is not available yet. This studio has not enabled online card setup. Please contact the studio if you have a question about payment."` No Add card surface.
2. Template exists; client has NOT signed → portal shows the unsigned template in "Review and sign forms" AND a calm placeholder in the card section: `"Card authorization needed before adding a card."` with a `Review card authorization` deep-link to the signing form. No Add card surface.
3. **(PR #170)** Template exists; client signed an older version → portal shows the live template in "Review and sign forms" (the unsigned-templates filter special-cases card_authorization re-signs) AND a dedicated `"Card authorization was updated"` block in Needs you with explicit re-sign copy and a `Review updated authorization` deep-link. SetupIntent action refuses with `"The card-on-file authorization was updated. Please review and sign the new version before adding a card."` until re-signed.
4. Template signed at current version; no active card → portal shows `"You have signed card authorization. You can now add a card on file. No charge will be made when you add a card."` plus the Add card form.
5. Active card → portal shows the read-only card summary plus Replace card. If authorization is out of date (PR #170), an inline `"Authorization needs re-signing"` warning sits next to the card; Replace card and any future live charge are gated until the client re-signs.

The practitioner-side `PaymentMethodCard` on the client profile mirrors the same five states with practitioner-actionable copy so Chloe can read out exactly what to ask the client to do next. The new branches added by PR #170 are `AuthorizationOutOfDateBlock` (no active card) and `AuthorizationOutOfDateWarning` (alongside an active card).

**Stripe Customer identity is opaque ids only (HIPAA-READY-01 G-09, #828).**
- The card-on-file Customer created on the studio's connected account
  carries `description: "Hone studio <id> / client <id>"` and the metadata
  `hone_studio_id`, `hone_client_id` and `hone_source`.
- It carries **no** client name, email or phone. The former
  `hone_client_name` key had no reader anywhere: no reconciliation, receipt
  or webhook path, checked across production and every PAY-CCY branch. The
  portal action no longer selects the name.
- Customers created earlier keep their old metadata. A backfill would be a
  live Stripe write and needs explicit authorization.
- The Stripe idempotency key is the attempt's key plus a payload version
  (`CUSTOMER_CREATE_PAYLOAD_VERSION`). A stale attempt that reached Stripe
  before this change is replayed with its original key. Without the version,
  the new parameters would hit Stripe's same-key/different-parameters error
  and block that client's card setup. With it, such an attempt may leave one
  unmapped Customer on the connected account instead. Bump the version
  whenever the `customers.create` parameters change.
- Pinned by `tests/lib/stripe/setup-intent-no-client-identity.test.ts`.

The shared helper `lib/consent/current-card-authorization.ts:getCardAuthorizationStatus` is the single source of truth for "is the signature current?". It compares `client_consent_signatures.template_version` (snapshot from migration 0057) to the live template's current `version`. The same helper is used by `createCardSetupIntentAction`; the `lib/billing/manual-fee-eligibility.ts` helper performs the same comparison inline; the PR #172 session payment eligibility helper `lib/billing/session-payment-eligibility.ts:getSessionPaymentEligibility` calls the same helper directly. See [docs/05 §Current-version signature gate (PR #170)](./05_CONSENT_AND_FORMS.md#current-version-signature-gate-pr-170).

## 4b. Session payment prepare flow (PR #172, test mode only)

Practitioner-only. Writes one `public.payment_charge_attempts` row with `charge_reason='session_payment'`, `status='ready'`, `stripe_livemode=false`. NO Stripe call. NO PaymentIntent. NO charge. NO refund. NO webhook. NO SMS / email. Execution (the `runManualFeeCharge` counterpart that calls `paymentIntents.create`) is deferred to a separate PR.

```
practitioner opens /clients/[id]/sessions/[sessionId]
  -> SessionPaymentPrepareCard renders one of three states:
       blocked            -> show practitioner-facing blocking reasons
       existing_attempt   -> show existing payment_charge_attempts row
       ready              -> show form: booked-service REFERENCE (read-only)
                             + editable Final charge + adjustment reason
                             (only when the total differs) + internal note
                             + Prepare button
  -> Prepare button:
       prepareSessionPaymentChargeAction (server action)
         getCurrentPractitionerWithStudio()
           -> studio_id, practitioner_id, AND the owner role (F-PAY-002)
         internal_note optional, <= 1000 chars
         getSessionPaymentEligibility({ studioId, sessionId })
           gates (each blocks with a practitioner-facing message):
             1. session exists in this studio
             2. sessions.appointment_id IS NOT NULL
                AND appointments.status='completed'
                AND sessions.started_at IS NOT NULL
             3. active client_payment_methods row for (studio, client, livemode)
             4. getCardAuthorizationStatus = signed_current (PR #170)
             5. studio_payment_settings: account_status='enabled', livemode=false
             6. no existing active payment_charge_attempts row for
                (studio, session, charge_reason='session_payment')
         getAuthoritativeSessionPaymentAmount(...) -> the REFERENCE price
           (F-PAY-001: free / missing / ambiguous / unreadable all BLOCK)
         decideCheckoutFinalAmount(...) -> the amount that will be charged
           (F-PAY-002: stale-reference check, strict CAD parsing, the
            zero-dollar no-charge outcome, OWNER-ONLY for a changed total,
            a required bounded reason, and the audit-note composition)
         INSERT payment_charge_attempts row with the full lineage from
           the eligibility result (client_payment_method_id,
           card_authorization_signature_id, stripe_account_id,
           stripe_customer_id, stripe_payment_method_id stamped from
           the active card row).
         catch 23505 unique violation -> friendly duplicate message
           (partial unique payment_charge_attempts_active_session
            _payment_uniq is the structural backstop).
         revalidatePath(`/clients/${clientId}/sessions/${sessionId}`)
       return { ok: true; attemptId } | { ok: false; error; blockingReasons? }
```

What the row carries vs leaves null:

| Field | Value |
|---|---|
| `studio_id` | server-resolved from practitioner session |
| `charge_reason` | `'session_payment'` |
| `client_id` | from eligibility (not form) |
| `appointment_id` | stamped when session is appointment-linked (always in v1 chargeability proxy) |
| `session_id` | from URL path; required by `reason_shape_check` |
| `created_by_practitioner_id` | server-resolved |
| `amount_cents` | practitioner-confirmed; bounded `> 0 AND <= 99999999` since 0622 (0073's `200000` was a first estimate, not a Stripe rule) |
| `currency` | `'cad'` |
| `status` | `'ready'` |
| `client_payment_method_id` | from active card row |
| `card_authorization_signature_id` | from `signed_current` |
| `stripe_account_id` | from active card row |
| `stripe_customer_id` | from active card row |
| `stripe_payment_method_id` | from active card row |
| `stripe_livemode` | `false` (explicit; CHECK guarantees it) |
| `internal_note` | required form field |
| `stripe_payment_intent_id` | **null** (future execution PR) |
| `stripe_charge_id` | **null** (future execution PR) |
| `charged_at` | **null** (future execution PR) |
| `failed_at` | **null** (future execution PR) |

The prepare card explicitly does NOT render any "Pay now" or "Charge card" affordance. The disclaimer reads `"This prepares a test-mode payment record. It does not charge the client."` Three structural dormancy guards remained intact at that time (key gate / code gate / DB CHECK) plus a fourth from PR #171 (`payment_charge_attempts_livemode_false_check`). *(Historical: 0101 later dropped that CHECK; live session payments are now enabled — see §3.)* The legacy `manual_fee_charge_attempts` runtime is byte-for-byte untouched.

### The charge step and Change amount (HON-206)

Once a session payment is prepared, the ready panel shows **Booked $X · Charging $Y** before anything is charged (only "Charging $Y" when the booked price did not resolve). **Run charge** arms the confirmation and then stays in place, disabled. **Confirm Stripe charge · $Y** is a separate, differently styled button in a confirmation box below it, so a double click on Run charge cannot run the charge. Arming does not clear an earlier error or blocking reasons above the button (they clear when Confirm is pressed), so Run charge never moves, and Confirm ignores clicks for 500 ms after it appears. It stays in the tab order during that time (`aria-disabled`, not `disabled`). Arming moves focus to **Cancel** inside the box, a group labelled by its question. **Cancel** disarms it and returns focus to Run charge. A refused charge that leaves the attempt `ready` returns focus to Run charge; a declined charge replaces the ready panel with the failure message, which takes focus, and a charge that ends in manual review moves focus to the pending panel.

An owner can press **Change amount** on a `ready` attempt that has no PaymentIntent id. `cancelReadySessionPaymentAction` (owner only) makes one conditional update: `status='ready'`, `charge_reason='session_payment'`, `stripe_payment_intent_id is null`, `charged_at is null` and `visit_bill_id is null` become `status='cancelled'` with `cancelled_at`, `cancelled_by_practitioner_id` and a fixed `cancelled_reason`. It writes no money column. A row the charge claim already moved to `pending_stripe` matches nothing and is refused. The prepare form then reopens with the old amount filled in, and the usual owner-only amount rule and adjustment reason apply to the new attempt, which is a new row. On main today the schema enforces no status transitions on `payment_charge_attempts`: 0073's CHECK only limits `status` to its six values, so `ready -> cancelled` is allowed. It is the same move the settlement retire (0187) and the manual-fee cancel already make. It stays in the allowed set of #2128's pending 0438 forward-only guard once that lands. Until the refresh lands, the old panel shows "Opening the amount..." and accepts no second press. A refused press says whether the attempt was already cancelled (nothing was charged) or its charge has started.

The prepare form's amount and reason come from one pure function, `resolvePrepareFormAmount` in `lib/billing/prepare-form-amount.ts`. Highest precedence first:

1. What the owner has typed since the form last opened, or submitted in a prepare. It is kept in the card's own state, so it survives the prepare, the refresh and a decline, on both the owner's fee-draft path and the local form.
2. The Change amount reopen (`{ cancelledAttemptId, amount, reason }`, with an empty reason), only while the cancelled attempt is still the session's latest attempt. It wins over a recorded still-owes balance.
3. The existing default: the owner's fee draft, or the still-owes balance, or the booked fee.

Change amount never copies the abandoned amount into the shared checkout fee draft (which the settlement controls and quick checkout also read). It resets that draft to the booked default and clears what was typed. No effect writes a fee amount. So once another attempt is the latest, whether it is first seen `ready` or arrives already `failed`, the form offers the booked default, or what the owner typed. It never offers the abandoned amount. Typed values are tied to the booked amount and any still-owes balance they were typed against, and are dropped when either changes.


Record only: the catalog comment on 0187's settlement retire function says it is the only cancellation path for a session-payment attempt. That is no longer true; `cancelReadySessionPaymentAction` is a second `ready -> cancelled` writer, and it does not take the appointment settlement advisory lock. Both writers only move `ready` to `cancelled`, so the race is harmless. 0187 is applied and frozen, so its comment is not edited.

On the dashboard, the card handoff reads **Finish visit and review card charge · $Z**, where $Z is the Final fee entered in the dialog. Select **Waive fee**, or reduce a positive booked fee to zero. Enter the reason and select **Finish & waive fee** on the same screen. Hone completes the visit and records the full waiver using separate guarded commands without collecting payment. A completed visit uses **Record waiver** in the shared checkout controls. If completion succeeds but settlement fails, reopen checkout to review the outstanding outcome. A free booked visit does not need a waiver.

```
client opens /portal -> "Add card" entry
  -> portal verifies a signed card_authorization signature exists
  -> createCardSetupIntentAction
       resolve portal session -> (studio_id, client_id)
       find or claim Stripe Customer mapping via client_stripe_customers
         (uses migration 0032 RPCs: create_or_claim_stripe_customer_provisioning,
          complete_stripe_customer_provisioning)
       create SetupIntent on connected account with metadata + off_session usage
       return { setupIntentId, clientSecret } to the browser
  -> PortalPaymentMethodForm
       Stripe Elements binds the card
       stripe.confirmCardSetup(clientSecret, { payment_method: { card } })
  -> Stripe webhook: setup_intent.succeeded
       handleSetupIntentSucceeded validates metadata + lineage
       INSERT into client_payment_methods with safe fields only:
         brand, last4, exp_month, exp_year,
         stripe_account_id, stripe_livemode, stripe_customer_id,
         stripe_payment_method_id, stripe_setup_intent_id,
         card_authorization_signature_id, status='active'
       webhook also pre-flips any prior active row to status='removed'
       partial unique (studio_id, client_id) WHERE status='active' enforces
         one-active-card-per-(studio,client)
```

The PAN and CVC never touch Hone's servers or DB. The `client_secret` is consumed by the portal browser code once and never persisted.

### Replace card (PR #151)

The same flow handles the Replace card path. When a client already has an active card on file:

- The portal "Your info" zone shows `PortalCardOnFileCard` with the read-only summary AND a "Replace card" button.
- Clicking Replace mounts the existing `PortalPaymentMethodForm` in `mode='replace'`; the server action does NOT branch on mode (it derives state from the DB).
- The same SetupIntent / webhook chain runs. The PR #135 `setup_intent.succeeded` handler:
  - SELECTs first against `(studio, client, account, mode, setup_intent_id)` for idempotency (short-circuits re-delivery).
  - UPDATEs any existing `status='active'` row for the `(studio, client)` pair to `status='removed'` with `removed_at = now()`.
  - INSERTs the new active row with the new `stripe_payment_method_id`, `stripe_setup_intent_id`, and the same `card_authorization_signature_id`.
  - The partial unique `(studio, client) WHERE status='active'` (migration 0058) is the structural backstop.

Result: exactly one active card per `(studio, client)`; the prior row stays as `status='removed'` (audit trail; never hard-deleted). No PaymentIntent, no charge, no refund, no live-mode change.

## 4c. Session payment refund flow (PR #178, test mode only)

After a `succeeded` row exists on `public.payment_charge_attempts` (PR #173 charge path), a practitioner may issue a test-mode refund. The path is reason-agnostic: today only `session_payment` rows reach `succeeded`, but the same helper covers future `late_cancellation_fee` and `no_show_fee` rows without code change.

- **Helper:** `lib/billing/payment-refund.ts:refundPaymentChargeAttempt`. Single allowlisted `refunds.create` call site in the runtime tree (gate-enforced via `scripts/check-stripe-gates.mjs`).
- **Action:** `app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts:refundPaymentChargeAttemptAction` (session payments) and `app/(app)/calendar/[id]/manual-fee-actions.ts:refundFeeAttemptAction` (no-show / late-cancel fees). Accepts `attempt_id` + optional `internal_note` + `session_id` / `client_id` for revalidate; never accepts a browser-supplied amount.
- **Authorization — studio-owner-only (PR #201; hardened PR #296).** Refund **initiation is owner-only**: both action callers require `practitioner.role === "owner"` (active studio member) before any Stripe/DB work and return "Only the studio owner can issue a refund." for non-owners (a denied attempt is `logInternal`-logged with safe IDs only — `payment_refund_denied_not_owner`). **Charging is intentionally member-allowed; refunds (money out) are owner-only.** PR #296 adds a **defense-in-depth owner re-check inside the helper** `refundPaymentChargeAttempt` (reads the actor's `practitioners.role` scoped to the studio, before the claim UPDATE and the `refunds.create`), so a future caller that reaches the helper without the action gate still cannot refund as a non-owner. No migration; no platform-admin path (owner = the per-studio `practitioners.role`, not `ADMIN_EMAILS`).
- **UI:** `RefundSubPanel` inside `SucceededPanel` only (`components/session-payment-prepare-card.tsx`). Two-click confirm with the amount in the second button. Reads `refund_status` from the persisted row so the post-refund state survives refresh.
- **Schema:** migration 0078 adds nine nullable refund columns to `public.payment_charge_attempts` (`refund_status`, `refund_amount_cents`, `refunded_at`, `stripe_refund_id`, `refund_failure_code`, `refund_failure_message_safe`, `refund_internal_note`, `refund_idempotency_key`, `refund_initiated_by_practitioner_id`), 5 CHECK constraints, 1 FK, 2 partial uniques, 1 partial index.

Triple dormancy guard (mirrors PR #173 charge path):
1. `inferStripeLivemode()` short-circuit at function entry. Live env → `outcome:"live_mode_blocked"` before any DB / Stripe call.
2. Row-level CHECK `payment_charge_attempts_livemode_false_check` (the charge attempt row itself cannot be live-mode). *(Historical — 0101 dropped this CHECK; live rows are now permitted and 8 exist.)*
3. Conditional UPDATE claim predicate: `status='succeeded' AND stripe_livemode=false AND (refund_status IS NULL OR refund_status='failed')`. The claim is the only place that flips null/failed → `pending_stripe`.

Idempotency:
- Deterministic key shape: `hone:payment_refund:<attemptId>:v1`.
- Partial-unique `payment_charge_attempts_refund_idempotency_uniq` is the DB-level backstop.
- Network-retry produces the same key; Stripe's 24-hour replay returns the same Refund object.

Stripe call shape:
```ts
stripe.refunds.create(
  {
    charge: attempt.stripe_charge_id,
    amount: refundAmountCents,                  // v1: equals amount_cents
    metadata: {
      hone_payment_charge_attempt_id,
      hone_studio_id,
      hone_client_id,
      hone_charge_reason,                        // session_payment / late_cancellation_fee / no_show_fee
      hone_environment: "test",
    },
  },
  {
    stripeAccount: attempt.stripe_account_id,   // Connect direct-charge mode
    idempotencyKey,                              // hone:payment_refund:<attemptId>:v1
  },
);
```

No `application_fee_amount` on a refund. `refund_application_fee: true` is sent only when the payment carried Hone's fee (docs/16 §12.7). No `reverse_transfer`. No PaymentIntent / SetupIntent create. No charge create.

Outcomes:
- **succeeded** → `refund_status='succeeded'`, `stripe_refund_id`, `refunded_at`. UI shows "Test refund succeeded".
- **Stripe terminal error** → `refund_status='failed'`, sanitised `refund_failure_code` + `refund_failure_message_safe`. UI shows "Test refund failed" with the safe message + code. May be retried.
- **Unknown outcome (network)** → row stays `pending_stripe`; critical `payment_refund_stripe_unknown_outcome` ops_alert fires with the idempotency key. Operator decides whether to re-query Stripe.

What this flow does NOT do (v1):
- No live mode.
- No automatic refund trigger. Manual practitioner click only.
- No partial refund. Full amount only (the schema's `<= amount_cents` CHECK leaves room for a future partial-refund PR without migration).
- No multiple refunds per attempt (partial-unique on `stripe_refund_id`).
- Webhook handling lives in PR #179 (§4d), not here: full out-of-band Stripe-dashboard refunds ARE reconciled by the `charge.refunded` handler; partial refunds fire a critical ops_alert and leave the row alone.
- Dispute (`charge.dispute.created`) handling is alert-only via PR #179 (§4d); this refund flow itself does nothing with disputes. Hone's own fee on a lost one: docs/16 §12.7.
- No refund receipt email. (May land later as a reason-agnostic mirror of PR #175.)
- No SMS.
- No client-portal refund surface.
- No `manual_fee_charge_attempts` touch. The dormant 0032 `stripe_refunds` / `stripe_refund_attempts` tables stay dormant; PR #178 ships refund state ON `payment_charge_attempts` directly.

## 4c-2. The rest of a part payment, and correcting a payment (0622)

A visit recorded as part paid keeps its one record in `appointment_settlements`. What is left is collected on a **balance bill**: a `visit_bills` row whose `opening_settlement_id` names that record. Later payments are ordinary bill payments (cash, a transfer that waits for confirmation, or a card), so every existing rule on limits, retries and refunds applies to them. It does not depend on the `split_payments` switch.

- **What is owed** = the fee recorded with the first payment, plus the tax recorded with it, less every confirmed payment. Tax is never worked out again from today's settings.
- **Every payment sends the balance its screen showed.** If that is no longer the balance, nothing is collected (`balance_changed`). One submit is one payment, however often it is repeated.
- **Limit.** One payment can be up to $999,999.99, the most Stripe takes in one payment, and never more than the balance. A card payment is at least $0.50.
- **Correct payment** (`correct_visit_payment`, owner only, reason required) fixes a recorded cash or transfer payment: its amount, how it was paid, or that it never happened. The old record stays, with who changed it, when and why. The corrected one keeps the day the money was received (`appointment_settlements.received_at`, `visit_external_payments.confirmed_at`), so receipts keep their date. It waits while a card payment, refund or transfer is unfinished.
- **A card payment is never corrected here.** Stripe holds that record, so it can only be refunded.
- **Not possible yet:** refunding the first cash or transfer payment itself.

`scripts/ops/balance-test-studio.sql` makes a studio with eight made-up examples on a test database. It refuses to run where a real card payment exists.

## 4d. Webhook reconciliation for payment_charge_attempts (PR #179, test mode only)

After a charge or refund action runs, the webhook receives the corresponding Stripe event and reconciles state onto the `payment_charge_attempts` row. PR #179 is a one-way mirror: Stripe says X, Hone reflects X if safe; otherwise Hone alerts and leaves the row alone.

- **Module:** `lib/billing/payment-webhook-reconciliation.ts`. Four handlers exported: `handlePaymentIntentSucceeded`, `handlePaymentIntentPaymentFailed`, `handleChargeRefunded`, `handleChargeDisputeCreated`.
- **Dispatched from:** `app/api/stripe/webhook/route.ts` (extended `handleStripeEvent` switch).
- **Idempotency:** existing `stripe_events` ledger from migration 0032 + `claim_stripe_event` RPC. No new ledger needed.
- **Live-mode dormancy guard:** every handler calls `shouldIgnoreLiveModeEvent` first. `event.livemode === true` -> warning ops_alert + return without DB write.
- **Row lookup order:** canonical metadata `hone_payment_charge_attempt_id` -> legacy `hone_session_payment_charge_attempt_id` (PR #173 backward compat) -> fallback by `stripe_payment_intent_id` (PI events) or `stripe_charge_id` (Charge events).
- **Metadata consistency:** `hone_studio_id`, `hone_client_id`, `hone_charge_reason` are checked against the resolved row. Mismatch -> critical `stripe_webhook_metadata_mismatch` ops_alert + NO mutation.

### Event matrix

| Event | When local row is `ready`/`pending_stripe` | When local row already in target state | Mismatch handling |
| --- | --- | --- | --- |
| `payment_intent.succeeded` | Flip to `succeeded`; stamp PI id, Charge id, `charged_at`; clear failure fields. | Idempotent; may stamp missing charge id only. | Local `failed/cancelled/blocked` -> critical `payment_intent_succeeded_local_terminal_mismatch`. No row -> warning `payment_intent_succeeded_no_match`. |
| `payment_intent.payment_failed` | Flip to `failed`; stamp sanitised code + message + `failed_at`. | Idempotent; no field refresh. | Local `succeeded` -> critical `payment_intent_failed_after_local_succeeded`. Local `cancelled/blocked` -> critical `payment_intent_failed_local_terminal_mismatch`. |
| `charge.refunded` (FULL) | `pending_stripe` -> `succeeded` with refund id + `refunded_at`. Out-of-band null/failed -> `succeeded` + warning `charge_refunded_out_of_band_reconciled`. | Idempotent; may stamp missing refund id only. | Partial refund (`amount_refunded < amount`) -> critical `charge_refunded_partial_out_of_band`, NO mutation. |
| `charge.dispute.created` | No mutation. | (n/a) | Critical `payment_charge_dispute_created` with `attempt_id`, `stripe_charge_id`, `stripe_dispute_id`, `amount`, `currency`, `reason`, `status`. |

### What this flow does NOT do (v1)

- No new Stripe SDK call. The reconciliation module does not import `getStripe`; it reads the event payload only.
- No live mode (live-mode events ignored at handler entry).
- No automatic dispute response. Disputes record an ops_alert; operators handle via Stripe Dashboard.
- No automatic refund. Practitioner click via PR #178 is still the only way to issue a Hone refund; webhook reconciles existing Stripe-side refunds.
- No partial-refund row representation. The v1 `payment_charge_attempts` schema is full-refund-only; partials fire critical ops_alerts and leave the row alone.
- No SMS, no email, no client-portal mutation.
- No `manual_fee_charge_attempts` touch. The legacy fee runtime still has no webhook reconciliation.
- No new migration. The existing `stripe_events` table + columns from migrations 0073-0078 cover every state PR #179 writes.

### Zero-row outcome detection (PR #263)

Every payment-OUTCOME write — the charge executor's `writeSucceededOutcome`/`writeFailedOutcome` (`lib/billing/session-payment-charge.ts`), the refund helper's success + terminal-failure writes (`lib/billing/payment-refund.ts`), and the four reconcile UPDATEs above — is a status-conditional `.update().eq(...)`. Each now appends `.select("id")` and treats a ZERO-row result (the row left the guarded state between the read and the write, e.g. a concurrent action/webhook race) as an explicit failure: a structured non-PII ops_alert (`*_zero_rows` / `*_write_failed`, carrying safe ids + status enums only) and, for the webhook handlers, a `zeroRowNoMutation` return instead of falsely claiming a reconcile (the out-of-band "reconciled" alert is now gated behind rows>0). A zero-row outcome is never silently treated as success. App-layer only — no new migration, dependency, Stripe call, or live-mode change. Pinned by `tests/lib/billing/payment-outcome-zero-row.test.ts`.

### Failure-persistence alert symmetry (PR #310)

Pre-live review found a **P1 asymmetry** in `writeFailedOutcome`: when Stripe returned a **failed/non-success** outcome and Hone could not persist the local `failed` state, the **DB-error** branch logged to stderr **only (no ops alert)** and the **zero-row** branch raised a **warning** — both invisible to the critical-only manual-review queue, unlike the succeeded-outcome path (PR #281, critical on both). PR #310 makes them **symmetric**: the DB-error branch now raises a **critical** `session_payment_failed_write_failed`, and the zero-row branch is **promoted warning → critical** `session_payment_failed_write_zero_rows`. Both carry the same safe context as the success alerts — `studioId`, `clientId` (opaque ids), `stripePaymentIntentId`, `route`, and `safeDetails` of `attempt_id` / `attempted_status:"failed"` / `stripe_status` / `db_code` — **no card details, client names/emails/phones, health/treatment notes, or raw Stripe payload**. Because both events start with `session_payment_`, they surface **automatically** in the `/admin/payments/manual-review` critical queue (existing prefix filter) and page operators via `OPS_ALERT_EMAILS` — **no manual-review page change**. **Success/failure persistence-failure alerting is now symmetric.** **Alerting/observability only — no payment behavior changed, no new Stripe calls, no live-payment enablement, no migration.** Pinned by `tests/lib/billing/payment-failure-persistence.test.ts` (+ the promoted-severity assertions in `payment-outcome-zero-row.test.ts`).

### Authoritative success persistence (PR #281)

**A session-payment charge may only return a NORMAL `succeeded` outcome when BOTH are true: Stripe reported the PaymentIntent as `succeeded` AND Hone durably persisted that success on the local `payment_charge_attempts` ledger row.** Before PR #281, `writeSucceededOutcome` returned `void`, so the caller (`runSessionPaymentCharge`'s create/confirm path **and** `reconcileExistingPaymentIntent`) reported a clean `ok:true, outcome:"succeeded"` even when the local success write hit a DB error or affected zero rows — a real-money / unstamped-ledger split reported to the practitioner as fully done.

PR #281 makes success authoritative without a migration, a new public status, or any live-payment change:

- `writeSucceededOutcome` now returns a structured `SuccessPersistenceResult` = `{ persisted: true } | { persisted: false; reason: "db_error" | "zero_rows" }`.
- **Stripe success + DB write error** → critical ops_alert `session_payment_succeeded_write_failed` (PR #263 previously only logged this to stderr; it is now a critical alert) → helper returns `{persisted:false, reason:"db_error"}`. The row stays `pending_stripe`.
- **Stripe success + zero-row update** → critical ops_alert `session_payment_succeeded_write_zero_rows` (kept) → helper returns `{persisted:false, reason:"zero_rows"}`.
- **Stripe success + DB write proven (one row)** → helper returns `{persisted:true}`.
- Both success callers branch: `persisted:true` → existing `ok:true, outcome:"succeeded"`; `persisted:false` → `ok:false, outcome:"needs_manual_review"` (an existing, indeterminate, **non-success** outcome) with the safe message *"Stripe reported the payment as succeeded, but Hone could not confirm the local payment record. Review the payment in Stripe and Hone before retrying."* plus non-sensitive reconciliation ids (`stripePaymentIntentId`, `attemptId`) — no card data, raw Stripe payload, secrets, or sensitive client data.
- **No double-charge:** the `persisted:false` branch returns immediately and issues no retry; the deterministic idempotency key + Stripe's 24h replay already guard the retry path.
- **Webhook reconciliation remains the backstop:** the `payment_intent.succeeded` handler (§4d) still flips a `pending_stripe` row to `succeeded`, so a transient DB-error split is eventually reconciled even though the synchronous result was honestly indeterminate.

### Reconciliation + live-payment readiness (PR #282)

PR #282 is **readiness + reconciliation only — NOT live-payment enablement.** It adds the authoritative post-#281 **reconciliation + controlled live-payment runbook** in [docs/16 §17](./16_LIVE_PAYMENTS_READINESS.md#17-payment-reconciliation--controlled-live-payment-readiness-runbook-pr-282): a Before/During/After first-live-payment checklist, the forbidden actions (no `STRIPE_ALLOW_LIVE_MODE=true`, no live keys, no live charges, no broad card-required flows), a rollback plan, and a set of **read-only (SELECT-only) reconciliation SQL queries** over `payment_charge_attempts`, `ops_alerts`, and `stripe_events` (stuck `pending_stripe`; Stripe-PI-present-but-local-not-succeeded; the #281 `session_payment_succeeded_write_*` criticals; refund-review alerts; unprocessed/unmapped webhook events; recent payment criticals). Operators already see these alerts on the admin **Ops alerts** page (`/admin/ops-alerts`). **No migration, no runtime/behavior change, no new UI, no executable prod-connecting script.** **[HISTORICAL — as of PR #282] Live payments remain disabled; controlled live-payment enablement has not started.** *(Superseded — enablement completed; see §1 and §3.)*

App-layer only — no migration, no schema/env change, no new Stripe call, exactly one `paymentIntents.create` / one `refunds.create` preserved, live-mode block unchanged. **[HISTORICAL — as of PR #282] Live payments remain disabled; controlled live-payment enablement has not started.** *(Superseded — enablement completed; see §1 and §3.)* Pinned by `tests/lib/billing/payment-success-persistence.test.ts` (+ the new DB-error critical-alert assertion in `tests/lib/billing/payment-outcome-zero-row.test.ts`).

### Payment manual-review queue (PR #290)

The **in-app, payment-attempt-centric surface** of the §282 reconciliation checks. PR #281 leaves a Stripe-succeeded-but-not-persisted charge in `payment_charge_attempts.status='pending_stripe'` and records a **critical** ops alert (`session_payment_succeeded_write_failed` / `_zero_rows`; the retrieve-failed / stale-pending / unknown-error paths record `session_payment_needs_manual_review`); refunds do the same (`payment_refund_succeeded_write_failed` / `_stripe_unknown_outcome` / `_stripe_returned_null`). There is **no `needs_manual_review` DB status** — the row stays `pending_stripe`. PR #290 adds a **read-only admin page** `/admin/payments/manual-review` (admin-only via the existing `ADMIN_EMAILS`/`isAdmin` gate + a defensive page re-check; service-role read; `force-dynamic`) with two derived sections that mirror docs/16 §17.7 queries (1) and (3)/(6): (1) **stuck attempts** — `payment_charge_attempts` where `status='pending_stripe'` and `updated_at < now()-60min`; (2) **unresolved critical payment alerts** — `ops_alerts` where `severity='critical'`, `resolved_at IS NULL`, and the event is a payment manual-review event (`session_payment_*` / `payment_intent_*` / `payment_refund_*` / `payment_charge_*` / `charge_refunded_*` / `stripe_webhook_*`). **Critical-only** by design — warning-level reconciliation alerts (no_match, `*_reconcile_zero_rows`, livemode-event-ignored) and card-on-file setup failures stay on the full `/admin/ops-alerts` list. It displays only safe fields (created/updated, studio name+id, `client_id`/`session_id`/`appointment_id` **ids only — no client names**, amount/currency, Hone `status`, `charge_reason`, `failure_code`, the non-secret `stripe_payment_intent_id`, a **live/test-mode** flag, the alert event/severity, and the **redacted** alert message) plus a conservative next-step ("review the PaymentIntent in Stripe, compare with the Hone attempt, do **not** retry/refund blindly, follow docs/16 §17"). **It is strictly READ-ONLY: no resolve/retry/refund/repair button, no payment-attempt mutation, no Stripe API call.** Resolution stays on the existing `/admin/ops-alerts` resolve action (the page links there). A failed read surfaces loudly (generic error) rather than a misleading empty queue. **No migration, no charge/refund/webhook behavior change, Stripe gates unchanged (1 `paymentIntents.create` / 1 `refunds.create` / 0 `charges.create` / 0 `checkout.sessions`), live payments remain disabled.** Pinned by `tests/app/admin/payment-manual-review.test.ts`.

### Critical ops-alert delivery verification (PR #291)

Operations reliability hardening before live payments. Payment failures that need an operator — Stripe-succeeded-but-not-persisted (`session_payment_succeeded_write_*`), refund write failures, webhook terminal-state/livemode/metadata mismatches, disputes — record **critical** `ops_alerts` and email the recipients in `OPS_ALERT_EMAILS` via `lib/ops/alert-email.ts` (after the durable row, never throws). If `OPS_ALERT_EMAILS` is unset/empty that email is a silent no-op and the alert lives only as a DB row + `/admin/ops-alerts` — operators might not see a payment failure quickly. **PR #291 makes `OPS_ALERT_EMAILS` REQUIRED in production:** the env gate `scripts/check-production-env-gates.mjs` (wired into `npm run build`) fails the production build if it does not parse to ≥1 recipient (whitespace-only / comma-only counts as none); enforced only when `VERCEL_ENV === "production"` (local/CI/preview SKIP), names-only output. **Config verification only — no migration, no runtime change to the alert/payment path, no email sent at build time, no new provider, Stripe gates unchanged (1/1/0/0), live payments remain disabled.** The read-only payment manual-review queue (PR #290) is a separate surface and is unaffected. Pinned by `tests/scripts/check-production-env-gates.test.ts`.

### Ops-alert message redaction (PR #285)

Payment/Stripe `recordOpsAlert` call sites (webhook handler failures, refund unknown-outcome, reconciliation criticals, etc.) are safe by default: `recordOpsAlert` now **centrally redacts the message** via `redactOpsAlertMessage` (`lib/ops/redact.ts`) before the stderr log, the `ops_alerts` row, the admin page, and the critical email — scrubbing Stripe secret/restricted keys (`sk_`/`rk_`), webhook secrets (`whsec_`), client secrets (`pi_…_secret_…`), plus emails / phones / Bearer tokens / JWTs / signed URLs / storage paths. It **preserves** non-secret Stripe object ids (`pi_`/`ch_`/`re_`/`cus_`/…) and UUIDs so reconciliation context survives, and the typed `stripe_payment_intent_id` / `stripe_event_id` columns are untouched. No payment behavior / Stripe gate / live-mode change. See docs/03 §ops_alerts.

## 4e. Deposits: how one Stripe payout was worked out

Owner only, behind `HONE_STRIPE_DEPOSITS_ENABLED=true` (off by default, and off means no tab and no Stripe call).
The Deposits tab beside Statements lists the studio's Stripe payouts. Opening one shows client payments, refunds,
fees, adjustments, the unresolved amount and the deposit.

- **Source.** `payouts.list`, `payouts.retrieve` and `balanceTransactions.list({ payout })`, read when the screen
  opens, always on the studio's own connected account. Nothing is stored and nothing is written to Stripe.
- **Every cent.** The lines plus the unresolved amount always equal the deposit. A kind of entry Hone does not know, an
  entry whose amount, fee and net disagree, an entry in another currency and a total that differs from the deposit are
  each listed. `lib/billing/deposit.ts` holds the rule for every entry type; a new Stripe SDK type fails the typecheck
  until someone places it.
- **Manual and instant payouts.** Stripe does not say what is in them, so the full amount is unresolved.
- **Check against Hone.** Each payment and refund is compared with `payment_charge_attempts`, `payment_refunds` and
  `payment_refund_reviews`. A payment Hone never recorded is listed; it is not added to income. A refund still waiting
  for the owner's confirmation is listed as known, not as missing. A refund that failed after its deposit went out, and
  one of several refunds that returned a whole payment (stored on the payment, with no refund id), are explained and not
  counted as problems.
- **Not income.** Statements, Analytics and Books never read a deposit. Books still takes processing fees as a typed
  expense, so do not feed these fees into it as well.
- **Not Hone's own billing.** Subscriptions live on Hone's platform account. This code never reads that account.

## 5. Webhook configuration

Endpoint: `/api/stripe/webhook` (route handler).

**Listens on the connected-account webhook**, not the platform webhook. This is the fix from an earlier issue where the original webhook was configured on the wrong account type. The signing secret must match the connected-account webhook's secret (`STRIPE_WEBHOOK_SECRET`).

Events handled:

| Event | Handler |
|---|---|
| `account.updated` | Sync connected-account status onto `studio_payment_settings` via `sync_studio_account_status` RPC. Preserves first-completion timestamp via coalesce. |
| `capability.updated` | Same handler as `account.updated`. |
| `setup_intent.succeeded` | Insert `client_payment_methods` row with safe metadata. See §4. |
| `setup_intent.setup_failed` | Record sanitized failure code on `stripe_events.payload_summary`. No DB write to `client_payment_methods`. |
| Every other event class | Recorded with `ignoredInPhase1: true` summary, no side effect. Fee charges now produce `payment_charge_attempts` rows (PR #196), so their PaymentIntent events ARE reconciled by the reason-agnostic PR #179 handlers (matched on `hone_charge_reason` metadata); the synchronous action also records the result (see §6). |

Every event is claimed via `claim_stripe_event` (migration 0032 RPC) BEFORE any business logic, so a retried webhook delivery does not double-process.

## 6. Manual fee protection stack (PR #145)

`manual_fee_charge_attempts` (migration 0064) records one practitioner-prepared fee attempt per `(appointment, charge_type)` with full evidence FKs.

### Evidence gates

A row can reach `status='ready'` only when all six checks pass:

1. **Appointment status / type allowlist.** `cancelled → late_cancel`, `no_show → no_show`. Anything else blocks (PR #145 pre-merge fix replaced the asymmetric one-direction checks with a positive allowlist).
2. **Active card on file.** `client_payment_methods` row, `status='active'`, matching `(studio, client, livemode=false)`, non-null `card_authorization_signature_id`.
3. **Signed card authorization.** `client_consent_signatures` row scoped to same `(studio, client)`.
4. **Policy acknowledgement.** Most recent `appointment_policy_acknowledgements` row for the appointment.
5. **Fee amount.** `studios.<type>_fee_cents` non-NULL AND `> 0`. The eligibility helper blocks both NULL and 0 (PR #145 pre-merge fix added the `> 0` requirement; the DB CHECK still allows 0 for settings-clearing semantics, but a 0-cent attempt can never reach `ready`).
6. **No existing active attempt.** No row in `('ready', 'pending_stripe', 'succeeded')` for the same `(appointment, charge_type)`.

### Duplicate protection

Partial unique index `manual_fee_charge_attempts_active_per_appt_type` on `(appointment_id, charge_type) WHERE status IN ('ready', 'pending_stripe', 'succeeded')`. Catches the double-click and two-tab races.

### Internal note

Required, 1..1000 chars. The DB CHECK enforces the length range; the action enforces required.

### Timing classification

`timing_classification = 'practitioner_asserted'` for v1. Hone cannot mechanically decide "this cancellation crossed the late window" because `cancellation_policy_text` is free-form. The card UI shows: "Timing classification is manual for this version. Confirm this appointment qualifies under the policy before preparing the charge."

A future PR adding structured threshold settings (e.g. `studios.cancellation_window_hours`) can flip the value to `'system_derived'`. The column CHECK already allows that value.

## 7. Test-mode cancellation/no-show fee charge (PR #146; unified PR #196/#218)

> **Updated (PR #196/#218):** `lib/billing/manual-fee-charge.ts:runManualFeeCharge` was **removed**. `chargeManualFeeAttemptAction` now executes through the unified `lib/billing/session-payment-charge.ts:runSessionPaymentCharge` against `payment_charge_attempts` (`charge_reason` = `no_show_fee` / `late_cancellation_fee`), via the `claim_session_payment_charge_attempt` RPC (reasons widened in migration 0083). The execution narrative below describes the original manual-fee design and is retained for history.

Action: `chargeManualFeeAttemptAction` in `app/(app)/calendar/[id]/manual-fee-actions.ts`. Helper (historical): `lib/billing/manual-fee-charge.ts:runManualFeeCharge` — **removed in PR #218**; see the note above.

### Concurrency contract

```
1. Resolve practitioner + studio from session.
2. Re-run getManualFeeChargeEligibility server-side.
3. loadCardAndVerifyLineage re-checks card / customer / connected-account
     ids match the attempt row's snapshot.
4. claim_manual_fee_charge_attempt RPC:
     FOR UPDATE row lock
     ready -> pending_stripe atomically
     stamp stripe_idempotency_key = "hone:manual-fee:<attempt_id>:v1"
     return result code (claimed / already_pending / already_succeeded /
       not_ready / not_authorized / not_found)
5. stripe.paymentIntents.create({
     amount, currency,
     customer: card.stripe_customer_id,
     payment_method: card.stripe_payment_method_id,
     confirm: true,
     off_session: true,
     description: `Manual fee for appointment <id>`,
     metadata: { hone_studio_id, hone_appointment_id, hone_client_id,
                 hone_manual_fee_charge_attempt_id, hone_charge_type,
                 hone_environment: "test" },
   }, { stripeAccount: card.stripe_account_id, idempotencyKey });
6. On success: UPDATE attempt to succeeded with PI id, latest_charge,
   stripe_status, charged_at.
   On StripeError: UPDATE to failed with sanitized code + message + PI id.
   On unknown error AFTER claim: leave pending_stripe, return
     needs_manual_review (do not blind retry).
```

### Pending recovery

When the RPC returns `already_pending`:

| State | Action |
|---|---|
| `stripe_payment_intent_id` set | `paymentIntents.retrieve(id, undefined, { stripeAccount })`. Write `succeeded` / `failed` based on retrieved status. |
| `stripe_payment_intent_id` null AND claim age ≤ 60 min | Retry `paymentIntents.create` with the same deterministic idempotency key. Stripe's 24h idempotency window replays the prior response if it landed. |
| `stripe_payment_intent_id` null AND claim age > 60 min | Return `needs_manual_review`. Refuse to blindly retry past safe window even though Stripe's idempotency might technically still apply within 24h. |

### Authentication-required (off-session SCA)

`paymentIntents.create({ confirm: true, off_session: true })` can return a PI in `requires_action` status, or throw a `StripeCardError` with `code='authentication_required'`. Both paths are handled:

- The attempt is marked `failed` with the sanitized code and message.
- The practitioner sees: "The saved card requires customer authentication and could not be charged off-session in this test flow."
- The action does NOT auto-fall-back to an on-session flow. No client email is sent.

### Status machine (test-mode only)

| From | To | Path |
|---|---|---|
| `ready` | `pending_stripe` | RPC claim |
| `pending_stripe` | `succeeded` | Synchronous write or reconcile |
| `pending_stripe` | `failed` | Synchronous write or reconcile |
| `pending_stripe` | `pending_stripe` | Reconciliation no-op (`processing` or unknown error after claim) |
| `ready` | `cancelled` | `cancelManualFeeChargeAttemptAction` (no Stripe call) |
| `succeeded` | `succeeded` | Idempotent click; action short-circuits via `already_succeeded` |

Refused: `ready → succeeded/failed`, `failed → anything`, `cancelled → anything`, `blocked → anything`, `pending_stripe → cancelled`.

## 8. Stripe grep gates

Current expected values. The PR template (`.github/pull_request_template.md`, PR #147) reproduces these:

```
charges.create:
  Must be zero. Current policy is PaymentIntents only.

checkout.sessions:
  Must be zero unless an explicit Checkout PR.

refunds.create:
  Must be zero unless an explicit refund PR.

set_studio_require_card_on_file:
  Must be zero unless an explicit card-required booking PR.

STRIPE_ALLOW_LIVE_MODE=true:
  Must be zero unless an explicit live-mode PR.

paymentIntents.create:
  Exactly ONE occurrence is allowed today (PR #196/#218 unified executor):
    lib/billing/session-payment-charge.ts   (test-mode; session payments
                                              AND late-cancel/no-show fees)

  It is behind:
    - practitioner auth
    - reason-appropriate eligibility recheck (getSessionPaymentEligibility
      for session payments; getManualFeeChargeEligibility for fees)
    - lineage recheck via loadCardAndVerifyLineage
    - claim_session_payment_charge_attempt RPC (FOR UPDATE, conditional
      UPDATE, idempotency key stamp in one transaction)
    - deterministic idempotency key
    - connected-account context { stripeAccount }
    - inferStripeLivemode() mode-aware gate
    - live charge-reason allow-list (live mode permits session_payment ONLY)
      -- lib/billing/live-charge-reason-allowlist.ts, enforced at prepare AND execute

  (The legacy lib/billing/manual-fee-charge.ts call site was deleted in
  PR #218.) Any new paymentIntents.create occurrence is high-risk and
  must be explicitly reviewed.
```

The session-payment occurrence (PR #173) sits behind the equivalent stack on `payment_charge_attempts`: practitioner auth, eligibility recheck, atomic claim RPC, deterministic idempotency key, `{ stripeAccount }` context, and the livemode inference gate.

> **⚠️ CORRECTION (2026-07-27):** earlier revisions of this list ended with "and the
> `payment_charge_attempts_livemode_false_check` DB CHECK". **That constraint no longer
> exists** — migration `0101` **dropped** it (line 38) and replaced it with
> `payment_charge_attempts_live_requires_account_check` (`stripe_livemode = false OR
> stripe_account_id is not null`), which does **not** prevent live rows. The canonical ledger
> holds 8 rows with `stripe_livemode = true`. The gate that is actually load-bearing in live
> mode today is the **charge-reason allow-list**
> (`lib/billing/live-charge-reason-allowlist.ts`) — see §3.

**Do not say** `paymentIntents.create` should be zero. `scripts/check-stripe-gates.mjs` pins **exactly 1** occurrence in the single allowlisted file above (`lib/billing/session-payment-charge.ts`); it is a legitimate test-mode path and deleting it would break session-payment + fee charging. `refunds.create` is pinned at exactly 1 (`lib/billing/payment-refund.ts`, PR #178); `charges.create` and `checkout.sessions` at 0; `STRIPE_ALLOW_LIVE_MODE=true` appears only as the error-message string in `lib/stripe/server.ts`.

## 9. Live charging requirements

**⚠️ HISTORICAL (pre-live).**

> This was the pre-live requirements list. **Live session payments were subsequently enabled**
> through the controlled sequence in [docs/16 §17](./16_LIVE_PAYMENTS_READINESS.md), and Willow
> Electrolysis has **6 succeeded live-mode charges** (most recent 2026-07-26). Read this section
> as the record of what was required, not as an open checklist.

When a live-mode PR is opened (it is not opened today), it must do all of the following. Cherry-picking is not safe.

1. **Lawyer review of consent + cancellation + card-authorization wording** under Ontario law (CASL / PIPEDA / PCI / contract enforceability).
2. **Receipt / charge-notice email.** Status: built in test mode for session payments (PR #175, `lib/email/templates/payment-receipt.ts`); fees ride the same unified `payment_charge_attempts` path (PR #196). Remaining for live: content/legal review of the template copy.
3. **Refund code path.** Status: built in test mode on `payment_charge_attempts` (PR #178; full-amount, reason-agnostic, atomic claim + idempotency). The dormant 0032 `stripe_refund_attempts` / `stripe_refunds` tables remain unused. Remaining for live: deliberate live enablement and a partial-refund decision.
4. **Webhook handlers** for `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.*`. Status: built reason-agnostic for `payment_charge_attempts` (PR #179, metadata-matched, claimed via `claim_stripe_event`); live events are hard-ignored at handler entry. Remaining for live: deliberately relax the livemode guard. (Fee unification is already done — fees ride `payment_charge_attempts` since PR #196 and inherit this reconciliation; the legacy `manual_fee_charge_attempts` runtime was removed in PR #218.)
5. **Strengthen pending reconciliation.** Replace the "trust Stripe idempotency within 60 minutes" path with `paymentIntents.search` by metadata before any retry. The Stripe idempotency window is 24 hours; live mode must never depend on that being long enough.
6. **Manual smoke against a live test charge** with refund.
7. ~~**Deliberately replace `payment_charge_attempts_livemode_false_check`**~~ — **DONE.** Migration `0101` dropped that CHECK and replaced it with `payment_charge_attempts_live_requires_account_check`.
8. **Never enable auto-charge** in the same PR as live mode. Manual click stays manual.

## 10. Do-not-do section

- Do not call `charges.create`. Use PaymentIntents.
- Do not use `checkout.sessions`. Off-session direct charge only.
- Do not use platform customers / platform PaymentMethods. Every Stripe call carries `{ stripeAccount }`.
- Do not store card number, CVC, or `client_secret`. Hone reads brand/last4/expiry/Stripe ids only.
- Do not retry a stale `pending_stripe` attempt past the 60-minute reconciliation window without metadata-based PI discovery (not built today).
- Do not flip live mode without the full checklist in §9.
- Do not auto-charge in any code path. Manual click stays manual.

## 11. SQL recipes

```sql
-- Saved card for a client (active only)
select id, brand, last4, exp_month, exp_year, status,
       stripe_account_id, stripe_livemode,
       card_authorization_signature_id, added_via, added_at
  from public.client_payment_methods
 where studio_id = '<studio uuid>'
   and client_id = '<client uuid>'
 order by added_at desc;

-- Manual fee charge attempts for one appointment
select id, charge_type, status, amount_cents, currency,
       stripe_livemode, stripe_payment_intent_id, stripe_charge_id,
       stripe_idempotency_key, charged_at, failed_at,
       failure_code, failure_message,
       cancelled_at, cancelled_by_practitioner_id, cancelled_reason
  from public.manual_fee_charge_attempts
 where appointment_id = '<appointment uuid>'
 order by created_at desc;

-- Policy acknowledgement for an appointment
select id, action, acknowledged_at, policy_snapshot_hash
  from public.appointment_policy_acknowledgements
 where appointment_id = '<appointment uuid>'
 order by acknowledged_at desc;

-- Stripe events ledger (most recent)
select stripe_event_id, event_type, stripe_account_id, stripe_livemode,
       studio_id, processed_at, processing_error, payload_summary, created_at
  from public.stripe_events
 order by created_at desc
 limit 20;
```


## Session payment amounts are SERVER-AUTHORITATIVE (F-PAY-001)

**Status: IMPLEMENTED — PENDING MERGE AND PRODUCTION VERIFICATION.** Not deployed,
not closed, not production verified.

> **PARTIALLY SUPERSEDED by F-PAY-002 (see the next section).** The security
> repair described here stands: the browser still cannot decide the reference
> price, forge any payment lineage, or bypass the stale-display check. What
> F-PAY-002 changed is that the server-resolved price became the REFERENCE and
> DEFAULT rather than the only possible charge. The three statements below that
> no longer hold are marked inline; everything else is current.

**What was wrong.** `prepareSessionPaymentChargeAction` read `amount_dollars`
from the submitted form and inserted it into `payment_charge_attempts.amount_cents`.
The page computed a correct suggestion and the practitioner could edit the
field, so whatever came back was stored. A request preparing $1.00 against a
$145.00 service was accepted and became a real chargeable row — reproduced
locally: displayed 14500, submitted 100, stored **100**. The executor then
faithfully charged it, because the unsafe decision had already happened at
preparation.

**Pricing precedence** (`lib/billing/session-payment-amount.ts`, pure, no clock,
injected studio-local date):

1. the current **client-specific** price for the booked service;
2. otherwise the booked service's **current menu price**;
3. otherwise preparation is **BLOCKED**.

There is no fallback to `sessions.price_paid_cents`, to a prior attempt, or to
anything the browser sent. A past payment is not an authority for what to charge
today.

**Ambiguity fails closed.** `client_pricing` has no uniqueness constraint on
(studio, client, service) — only a primary key — so two equally-current rows can
disagree. Conflicting equally-current prices **block** preparation with a
"review this client's pricing" reason; picking one would mean charging an amount
decided by database row order. Equally-current rows that agree on the price
resolve normally, because every candidate yields the same number.

**Trusted loading.** `lib/billing/authoritative-session-payment.ts` is
`server-only` and re-reads the live session, the appointment via
`sessions.appointment_id` (never recovered by client id), and current pricing.
The appointment query is scoped by id **and** studio **and** the session's own
client. Service–studio lineage is enforced by migration 0151's composite
`(service_id, studio_id)` relationship rather than an app-level check.

**The form contract.** ~~`session_id`, `expected_amount_cents`,
`internal_note`.~~ *(Superseded by F-PAY-002: the form also carries
`final_amount_dollars` and `adjustment_reason`.)* The retired `amount_dollars`
field is still read by nothing. `expected_amount_cents` remains **stale-display
detection only**: it can cause a rejection, never supply a value. If it does not
match the freshly resolved reference, nothing is inserted and the practitioner is
asked to review the new amount and press Prepare again — a payment is never
prepared against a reference she did not just look at.

**The ceiling** applies to the configured reference and never clamps: a price
above the supported limit blocks with a "review the pricing" message, because
that number is not hers to edit down. *(F-PAY-002 adds a second, independent
ceiling check on the operator-authored total, which likewise rejects and never
clamps — see the next section.)*

~~**No manual override exists.**~~ *(Superseded by F-PAY-002.)* The reasoning
was right about what an override needs — permission, original amount, override
amount, reason and an audit trail — and F-PAY-002 builds exactly that set. What
it does **not** build is structured discount/product accounting; see the "not
built" list in the next section.

**Both surfaces share one authority.** The session-detail card and the
quick-checkout modal call the same loader and render the same component, so they
cannot disagree about the amount or its source. Reopening quick checkout
refetches current pricing.

**Preparation is the pricing boundary; execution is the persisted-attempt
boundary.** Once prepared, `amount_cents` is fixed: later menu or custom-pricing
changes do not rewrite it. `executeSessionPaymentChargeAction` takes
`attempt_id` only, `runSessionPaymentCharge` charges the persisted amount, and
no pricing is re-read during execution. Receipts, refunds and Stripe idempotency
are unchanged.

## The operator authors the final total (F-PAY-002)

**Status: IMPLEMENTED — PENDING MERGE AND PRODUCTION VERIFICATION.** Not
deployed, not closed, not production verified.

**What was wrong.** F-PAY-001 closed a real security hole and, in the same
stroke, removed the till. Chloe, in production: *"I can't do a custom price.
When I prepare charge it's stuck as whatever the price of the service is. I
can't change to discount or add product etc. It needs to 'soft' show the price
of the service so I am reminded what they booked but I also need to be able to
change it."* Every discount, aftercare product and package adjustment had to
happen outside Hone.

**The distinction F-PAY-001 collapsed.** The browser may **request** one number
— the operator-authored final total. The browser may **not** supply the studio,
the practitioner, the practitioner's **role**, the client, the session, the
appointment, the service lineage, the card, the consent signature, the Stripe
account, the Stripe customer or the Stripe payment method. All of those are
still resolved server-side from trusted records, exactly as F-PAY-001 left them.

**The form contract.** `session_id`, `expected_amount_cents`,
`final_amount_dollars`, `adjustment_reason`, `internal_note`. The whole decision
is one pure function, `decideCheckoutFinalAmount`
(`lib/billing/checkout-final-amount.ts`), which the prepare action calls once:

1. **Stale display, first.** A malformed/absent `expected_amount_cents`, or one
   that differs from the freshly resolved reference, rejects. A custom total
   buys no exemption; `$0.00` buys no exemption.
2. **Strict money.** `parseCadAmountToCents`
   (`lib/billing/cad-amount.ts`) accepts ordinary CAD cash-register syntax and
   nothing else: optional `$`, well-formed thousands groups, at most two
   decimals. Rejected, never normalised: blank, negative, `NaN`, `Infinity`,
   `1e2`, `0x64`, `12.345`, `120.`, `.50`, `1,20.00`, values above the ceiling
   and unsafe magnitudes. Cents are computed with **BigInt integer arithmetic**
   from the decimal string, never `Number(x) * 100` — `10.10 * 100` is
   `1009.9999999999999` in IEEE-754, and `10.999` must be a rejection rather
   than a rounded-up real charge.
3. **`$0.00` is calm, not an error.** No attempt row, no Stripe call, no
   migration: *"No charge is required at $0.00."* Recording a deliberately
   comped session as a financial event is separate, unbuilt work.
4. **Unchanged total → the ordinary path.** No owner requirement, no reason.
   Client-in-the-chair checkout stays a two-tap.
5. **Changed total → OWNER ONLY, server-side.** The role comes from
   `getCurrentPractitionerWithStudio()`. There is no `is_owner` form field, and
   the decision module is pure — it cannot read a request even in principle. A
   denial is logged as `session_payment_amount_change_denied_not_owner` with
   safe IDs only.
6. **Changed total → a reason is required**, bounded by
   `SESSION_PAYMENT_ADJUSTMENT_REASON_MAX_LENGTH` (200).

**Audit, without a migration.** The existing `internal_note` carries the
reference amount, the final amount and the practitioner's words as prose:
`Checkout adjusted from $120.00 to $100.00. Reason: Client discount`. An
independent note is preserved alongside it, separated by a blank line. If the
two cannot both fit inside `SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH`, the
submission is **rejected** — neither half is silently truncated. **No code may
parse this note** to infer discount or product semantics; the amount column is
the monetary fact.

**Both surfaces, one authority.** Quick Checkout renders the same
`SessionPaymentPrepareCard` and calls the same server actions, so the editable
total, the owner gate and the reason requirement cannot differ between the
session-detail card and the modal. The browser re-uses the *same* parser the
server uses, so the field cannot decide "this is a $100 adjustment" while the
action decides "this is malformed".

**A decline offers the same total again (HON-206).** The card's "Session
payment prepared" notice lasts only until the prepared attempt appears in the
refreshed attempt list. From then on that attempt decides what shows: `ready`
shows its one Run charge, `pending_stripe` shows no charge or settlement
control, and a declined (`failed`) attempt brings back the prepare form. The
total and reason the person typed survive the prepare and the decline on both
paths, the owner fee draft and the card's own form, so the retry starts from
that total rather than the booked price. A changed booked price or outstanding
balance resets them to the new default.

**The prepared amount stays immutable.** Nothing changed here, and that is the
point: `runSessionPaymentCharge` still charges `attemptRow.amount_cents`, and
`decideExecutionPricingPermission` remains a **permission** check that never
reads, returns or compares an amount. A $145 attempt prepared against a $120
service sends exactly `14500` to Stripe, and a later menu-price move does not
rewrite it. Free / missing / ambiguous / unreadable current pricing still
fails closed at execution.

**Deliberately NOT built.** Product inventory, a product catalogue, line-item
accounting, percentage-discount accounting, a tax engine, inventory decrement,
packages, store credit, itemized Stripe receipts, and a "fully comped session"
financial event. This is a reference price, an editable final total, and a
reason when they differ — nothing more.

**Known limitation: the adjustment context is written, not surfaced.**
`internal_note` has never been rendered by any application surface, and this
change does not add one, so the composed audit line is readable through the
database and the admin surfaces rather than in the payment card. The
non-forgeable half of the record is elsewhere and is unaffected: every adjusted
row carries `created_by_practitioner_id`, and because a changed total is
owner-gated, that practitioner's role was `owner` at the moment of preparation.
Surfacing the note to the practitioner is a small, separate follow-up.
