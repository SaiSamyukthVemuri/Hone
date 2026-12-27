# 16 Live payments readiness

## VERIFIED PAYMENT POSTURE — 2026-07-27

Direct production evidence, read-only. Distinguish these dimensions carefully; they are not
the same claim.

| Dimension | Verified state |
|---|---|
| **Live-capable** | ✅ Yes. Mode-scoped Stripe Connect (0103) with live/test isolation for settings, cards and attempts. |
| **Controlled live-payment proof** | ✅ Yes, and **ongoing**. **12 charge attempts exist, all `succeeded`.** |
| **Willow Electrolysis Connect readiness** | ✅ **Live-mode account, `stripe_account_status='enabled'`, `charges_enabled=true`, `payouts_enabled=true`.** |
| **Willow live production exercise** | ✅ **6 succeeded LIVE-mode charges, most recent 2026-07-26.** Willow is genuinely taking live payments. |
| Controlled test studio | ✅ Live account enabled; 2 succeeded live charges (most recent 2026-07-05). |
| Test-mode charges | 3 on Willow (incl. one `late_cancellation_fee` and one `no_show_fee`), 1 on the test studio. |
| **Public-booking card collection** | ❌ **OFF and unwired.** `require_card_on_file` is **false on every studio**; `pending_booking_payment_sessions` = **0 rows**. A Stripe gate proves the `set_studio_require_card_on_file` path has zero runtime occurrences. |
| **Portal card storage (card-on-file)** | ✅ In use — 8 `client_payment_methods`, 9 `client_stripe_customers`. |
| **Session payments** | ✅ Live and exercised — this is the only charge reason permitted in live mode. |
| **Manual-fee hold** | 🔒 **HELD.** `lib/billing/live-charge-reason-allowlist.ts` blocks every non-`session_payment` reason in live mode, at both prepare and execute. The 2 fee charges that exist are **test-mode only**. |
| **Refunds** | Deployed; **0 rows in `stripe_refunds`** on this baseline. The path was proven in earlier controlled testing, but there is no current-baseline production refund. |
| **Disputes** | **Alert-only.** `stripe_disputes` = **0 rows** — none has ever occurred. `charge.dispute.created` raises a critical ops alert; there is no automated response. |
| **Deposits / packages / partial payments** | ❌ **Not built.** No schema, no code. |
| **Broad self-service readiness** | ❌ **Not ready.** A new studio starts in test mode and is enabled per-studio only after supervised onboarding + approval. |
| Currency / fees | `default_charge_currency = 'cad'` on all rows; `stripe_application_fee_bps` is NULL (no platform fee taken). |
| Automatic / batch / public-triggered charging | ❌ **Not built and not planned.** Charging is one manual practitioner click on a `ready` attempt. |

Supporting counts: `stripe_events` 123 · `stripe_account_provisioning_attempts` 9 ·
`appointment_payments`, `stripe_charge_attempts`, `stripe_payment_audit`, `payment_consents`
all **0 rows** (the canonical ledger is `payment_charge_attempts`).

**Do not claim Willow is merely "ready" for payments** — she is past readiness and is
transacting in live mode. Equally, **do not extrapolate that to broad launch**: two approved
studios under supervision is not self-serve readiness.

Canonical cross-references:
[current-state.md §7](./production/current-state.md) ·
[capability-register.md §7](./production/capability-register.md) ·
[known-limitations.md L4/L5](./production/known-limitations.md).

---

> **⚠️ EVERYTHING BELOW IS HISTORICAL.** This document is the **pre-live readiness review plus
> the controlled live-enablement runbook that was used**. The "Status (PR #201)" and "NOT READY
> FOR LIVE PAYMENTS" notes, the blocker tables, and **any "live payments remain disabled / not
> ready / not active / has not started" statement anywhere below** are the **historical
> pre-live record** (2026-06-08 → 06-12), retained as history and superseded by the verified
> table above. The "Controlled live enablement" runbook (§17) is the go-live procedure that was
> actually executed.
>
> Migration-max references in this doc (e.g. "0105") are **historical**. **Do not hardcode the
> production migration max in this runbook** — it goes stale on every migration. Derive it
> from: `ls supabase/migrations | tail` → `supabase migration list --linked` →
> `scripts/verify-production.mjs`. The canonical current value (**0157**) is tracked in
> [docs/production/current-state.md](./production/current-state.md) and
> [docs/production/migration-ledger.md](./production/migration-ledger.md); process in
> [docs/runbooks/migration-first-process.md](./runbooks/migration-first-process.md).

> **[HISTORICAL — Status (PR #201, 2026-06-12); superseded, see banner above]:** docs/18 §16 is the current gate-preparation state. Live receipt template readiness shipped (live branch unreachable; wording needs legal/accounting review); refunds are now owner-only across all charge reasons; stale pending_stripe recovery verified already-shipped; payment audit trail decided as ledger-row-based. Live payments remain disabled; controlled enablement is future PR #202 and is blocked on the PR #196 late-cancel smoke, legal/accounting review, and Willow Stripe live-account readiness.

**[HISTORICAL — 2026-06-10] Status: NOT READY FOR LIVE PAYMENTS** *(superseded 2026-07-08 — supervised live session payments are now live for approved studios; see the banner above)* (original review PR #168, 2026-06-08; reaffirmed after PRs #170-#187, 2026-06-10; **fully re-audited in [docs/18_LIVE_PAYMENTS_AUDIT.md](./18_LIVE_PAYMENTS_AUDIT.md), PR #192, 2026-06-10; both are retained as the historical review + checklists**). Test-mode session payments are built end-to-end (prepare, charge, receipt, refund, webhook reconciliation, billing UX) and practitioner-verified; the live paths have since been enabled for approved studios. At the 2026-06-10 date live was still blocked and fees not active. Several §5 blockers carry resolution notes below; the open ones are: legal review of card-authorization wording, tax/HST decision, statement descriptor review, off-session SetupIntent confirmation review, live runbook, dispute-response runbook, Willow live Stripe onboarding, supervised first live charge, late cancellation/no-show fee charging on `payment_charge_attempts`, and `manual_fee_charge_attempts` unification or retirement.

This document is a snapshot of the live-payments readiness review. It exists because Chloe asked, verbatim: *"We need a way to start taking live cards now, not just test. No more cash. We have 3 clients signed up already. We need to get everything live."*

The honest answer right now is **no, we cannot safely take live money yet**. This document explains why, what is already production-safe, and exactly which future PRs unblock live card setup and live manual fees. The audit ran read-only against production data; no code or configuration was changed.

---

## 1. Executive summary

The Stripe charge backend has been installed in production since PR #146 (migration 0032) and PR #135 (migration onwards). The system is **structurally dormant** behind three independent guards (described in §3), so no live money has ever moved through Hone. The dormancy is intentional and survives every shipped PR.

**Three categories of readiness, three answers:**

| Category | Status |
|---|---|
| Live card setup (SetupIntent only, no money movement) | **Not ready.** 7 client-facing copy strings advertise "Test mode only" and would be misleading in live mode; the `card_authorization` consent template Willow has on file is titled "test" (not a reviewed legal document); both studios have `stripe_payouts_enabled=false`. |
| Live manual fees (cancellation + no-show charging) | **Not ready.** Every blocker above plus: no operator runbook for stuck or duplicate charges, the legacy `manual_fee_charge_attempts` runtime has no receipt/charge-notice email and no webhook reconciliation (unification onto `payment_charge_attempts` still open), and the `manual_fee_charge_attempts.stripe_livemode = false` CHECK constraint blocks live writes structurally. (Receipt, refund, and webhook reconciliation DO exist in test mode for session payments on `payment_charge_attempts`: PRs #175, #178, #179.) |
| Stripe Connect onboarding + status sync | **Ready.** Both studios have a connected test-mode account with `charges_enabled=true` and `details_submitted=true`. The webhook handler updates these flags atomically via the `sync_studio_account_status` RPC; idempotency is enforced via the `stripe_events` table. |

Estimated effort to unblock live card setup: **1 small PR** (#169, UI copy + template review). Estimated effort to unblock live manual fees: **6 to 8 sequential PRs** plus a separate legal-review cycle.

This PR (#168) does not enable live payments. It only documents the state and adds guardrail tests so a future PR cannot accidentally flip live mode without acknowledging this checklist.

---

## 2. Current state (production, 2026-06-08)

### 2.1 Studio payment settings

From a read-only query against production:

```text
studio_payment_settings
  studio_id                       9d37c51a-6237-42ef-b9d3-28a567c2bfa8 (Willow)
  stripe_account_id               acct_1Tb59mFJ6u7ZVoZ6
  stripe_account_status           enabled
  stripe_charges_enabled          true
  stripe_payouts_enabled          FALSE       <- blocker for actual money movement
  stripe_onboarding_completed_at  2026-05-25 20:36:33+00
  stripe_livemode                 false       <- test mode
  require_card_on_file            false
  default_charge_currency         cad
  stripe_application_fee_bps      null

  studio_id                       (id withheld; kept in the private operator records) (second studio)
  stripe_account_id               acct_1Tb9QtFFilRr6Xng
  stripe_account_status           enabled
  stripe_charges_enabled          true
  stripe_payouts_enabled          FALSE
  stripe_onboarding_completed_at  2026-06-05 01:48:00+00
  stripe_livemode                 false
  require_card_on_file            false
  default_charge_currency         cad
  stripe_application_fee_bps      null
```

Observations:
- Both studios completed Stripe Connect onboarding on test mode. Neither has a live account.
- `stripe_charges_enabled=true` means Stripe will accept PaymentIntent creation on the test account, but `stripe_payouts_enabled=false` means even successful charges would not flow to a bank account. Payouts are blocked because Stripe is missing a verified bank account or one of the verification documents.
- `stripe_application_fee_bps=null` means Hone takes a 0% platform fee on each charge. If Hone is meant to take a platform fee, this must be set before live charging or the policy will silently be 0%.
- `require_card_on_file=false` means appointment booking does not require a card; this matches the current product surface.

### 2.2 Card authorization consent template

From a read-only query against production:

```text
form_type                       card_authorization
studio_id                       9d37c51a-... (Willow)
title                           "test"                <- not a reviewed legal document
status                          active
is_live                         true                   (PR #167 backfill)
body                            <unread; treated as test placeholder>
```

The template is currently live in the client portal because PR #167's backfill set `is_live = (status = 'active')` to preserve pre-migration behavior. Before any live charge, the body must be reviewed by Chloe and legal counsel for Ontario law (CASL, PIPEDA, PCI obligations, contract enforceability), and the title must change from "test" to its real product name.

### 2.3 paymentIntents.create call sites

```text
$ grep -rln 'paymentIntents\.create' app/ lib/ --include='*.ts' --include='*.tsx'
lib/billing/manual-fee-charge.ts
lib/billing/session-payment-charge.ts
```

Exactly two occurrences as of PR #173 (the section above was written at PR #168 when there was one). Both allowlisted and count-pinned by `scripts/check-stripe-gates.mjs` (`exactly: 2`). These are the only paths that could ever cause money to move; both are behind test-mode livemode gates and `*_livemode_false_check` DB CHECKs.

### 2.4 "Test mode only" UI copy

Seven client-facing or practitioner-facing strings advertise test mode. Every one of them would be factually wrong if STRIPE_ALLOW_LIVE_MODE were enabled tomorrow:

| File | Line | Copy |
|---|---|---|
| `app/portal/PortalPaymentMethodForm.tsx` | 72 | `"Your current card will be replaced after the new card is saved. No charge will be made. Test mode only."` |
| `app/portal/PortalCardOnFileCard.tsx` | 64 | `Test mode only. No live card will be charged.` |
| `app/(app)/settings/payments/PaymentsSettings.tsx` | 166 | `Test mode: not collecting payments from clients yet` |
| `app/(app)/settings/payments/PaymentsSettings.tsx` | 455 | `okLabel="Test mode only"` |
| `app/(app)/settings/payments/PaymentsSettings.tsx` | 456 | `notYetLabel="Test mode only (live mode is not enabled)"` |
| `app/(app)/calendar/[id]/ManualFeeChargeCard.tsx` | 114 | `Test mode only. No live card will be charged.` |
| `app/(app)/calendar/[id]/ManualFeeChargeCard.tsx` | 435 | `Test mode only. No live card will be charged.` |

A future PR that enables live mode must remove or conditionalize every one of these strings before the flip. The guardrail test in this PR pins the count + locations so a refactor cannot quietly drop or duplicate any of them.

---

## 3. What is test-mode-only by design

The system has three independent, defense-in-depth guards that together prevent any live charge today. All three must be deliberately changed to enable live money.

### Guard 1: Stripe key gate (`lib/stripe/server.ts`)

```ts
export function assertStripeKeyAllowed(raw: string): void {
  const isTestKey = raw.startsWith("sk_test_");
  const isLiveKey = raw.startsWith("sk_live_");
  if (!isTestKey && !isLiveKey) {
    throw new Error("Invalid Stripe secret key format.");
  }
  if (isLiveKey && process.env.STRIPE_ALLOW_LIVE_MODE !== "true") {
    throw new Error(
      "Stripe live mode is disabled for Phase 1. " +
        "Set STRIPE_ALLOW_LIVE_MODE=true behind a separate review before using sk_live_.",
    );
  }
  ...
}
```

A live key (sk_live_*) throws unless STRIPE_ALLOW_LIVE_MODE=true is set in the environment. The flag is unset in production today (verified in `.env.local.example` line 153). The literal string `STRIPE_ALLOW_LIVE_MODE=true` appears in exactly one runtime file (`lib/stripe/server.ts`); `scripts/check-stripe-gates.mjs` enforces that.

### Guard 2: Manual fee live-mode early return (`lib/billing/manual-fee-charge.ts`)

```ts
if (inferStripeLivemode() === true) {
  return {
    ok: false,
    outcome: "live_mode_blocked",
    message: LIVE_MODE_BLOCKED_MESSAGE,
  };
}
```

`inferStripeLivemode()` reads `process.env.STRIPE_SECRET_KEY` and returns `true` if it starts with `sk_live_`. If the operator somehow got past Guard 1 and loaded a live key, this guard still short-circuits the only `paymentIntents.create` call in the codebase.

### Guard 3: Database CHECK constraint (migration 0065)

```sql
ALTER TABLE public.manual_fee_charge_attempts
  ADD CONSTRAINT manual_fee_charge_attempts_livemode_false_check
    CHECK (stripe_livemode = false);
```

Even if Guards 1 and 2 were both bypassed, the database refuses to record a live-mode charge attempt. A live row literally cannot be written. This guarantee survives a forgotten env var, a misconfigured Vercel deploy, or a rushed PR.

### Lineage check (eligibility helper)

The `getManualFeeChargeEligibility` helper in `lib/billing/manual-fee-eligibility.ts` rejects any client_payment_methods row with `stripe_livemode != false`. So even if the card lookup found a live card on a live account, the manual fee path would refuse to charge it.

---

## 4. What is already production-safe

The following sub-systems are correctly built, hardened, and ready to handle real client traffic when the live-mode guards are deliberately flipped. None of these need additional work for Phase 1 live card setup.

### 4.1 Stripe Connect onboarding + status sync

- Express accounts created via in-app `/settings/payments` flow (PR #119, PR #135 onwards).
- Connected-account webhook endpoint configured at `/api/stripe/webhook` (deliberately not the platform webhook).
- `account.updated` and `capability.updated` events flip `stripe_charges_enabled`, `stripe_payouts_enabled`, `stripe_account_status` atomically via the `sync_studio_account_status` RPC.
- Idempotency enforced via `stripe_events` table + `claim_stripe_event` / `mark_stripe_event_processed` RPC pair (migration 0032).
- Per-studio currency pinned to CAD (CHECK constraint).

### 4.2 Card-on-file SetupIntent flow

- `createCardSetupIntentAction` in `app/portal/payment-method-actions.ts` is server-only and gated on portal session + signed card_authorization + active studio Stripe account.
- Atomic webhook handler `setup_intent.succeeded` (lines 364 to 602 of webhook route):
  - Reads metadata (`hone_studio_id`, `hone_client_id`, `hone_card_authorization_signature_id`); all three required or the event is recorded as ignored.
  - Idempotent SELECT on `(studio, client, account, livemode, setup_intent_id)` short-circuits a duplicate delivery without pre-flipping the active row.
  - Atomic pre-flip of any existing `status='active'` row to `status='removed'` (with `removed_at=now()`), then INSERT new active row (PR #135).
  - INSERT unique-constraint failure (23505) is treated as idempotent success.
- Partial unique index `client_payment_methods_one_active_per_pair` (`(studio_id, client_id) WHERE status='active'`) is the structural backstop against two-active-cards regression.
- Replace card flow (PR #151) reuses the same SetupIntent path; no separate code branch can leak duplicate cards.

### 4.3 Manual fee charge correctness (test mode)

- Single allowlisted `paymentIntents.create` call site at `lib/billing/manual-fee-charge.ts:723`.
- Deterministic idempotency key: `hone:manual-fee:${attemptId}:v1`. Same attempt always produces the same key.
- Three-layer duplicate protection:
  1. Application: `claim_manual_fee_charge_attempt` RPC takes a row-level lock and transitions `ready -> pending_stripe` in one transaction, stamping the idempotency key.
  2. Stripe: `paymentIntents.create` is called with the deterministic key; Stripe replays the prior response within its 24h window.
  3. Database: partial unique index `manual_fee_charge_attempts_idempotency_uniq` on `(stripe_idempotency_key)` where non-null.
- Pending recovery is bounded: a stale `pending_stripe` row past 60 minutes is parked in `needs_manual_review` instead of being blindly retried.
- Ops alerts cover every failure path (`manual_fee_charge_failed`, `manual_fee_needs_manual_review`, etc.) with severity tiers + safe-details payloads (no PII).

### 4.4 Webhook safety

- Stripe signature verification via `stripe.webhooks.constructEvent` (HMAC + timestamp tolerance).
- Generic 400 on signature failure; full error logged internally.
- Event-type allowlist; unknown events recorded with `ignoredInPhase1: true` summary and no business logic.
- `stripe_events` table records the event id, type, account, livemode, studio, processed_at, processing_error, and a structured payload summary. No raw body, no secrets, no PII.
- On handler exception: ops alert (`severity=critical`), claim released with error, HTTP 500 returned so Stripe retries.

---

## 5. What blocks live payments

This is the strict blocker list. Each blocker links to the future PR that unblocks it.

### 5.1 Card authorization template (legal blocker)

Willow's `card_authorization` template is titled `"test"`. There is no evidence in the codebase that the body has been reviewed by Chloe or legal counsel.

For a Canadian (Ontario) studio, the live card authorization must explicitly cover:
- The specific circumstances permitting a charge (cancellation, no-show, late cancellation, completion).
- Fee amounts or the formula by which they will be computed.
- The client's affirmation that the charge is authorized off-session, after the fact, with no further consent step.
- Chargeback waiver if the studio's policy depends on it.
- Compliance posture with CASL (Canada's anti-spam law) and PIPEDA (privacy).

Before any live charge: a human (Chloe + legal) reviews the body, updates the title from "test" to the real product name, and the row is re-confirmed `is_live=true`. **Suggested PR #169 (legal review intake, not a Hone-code PR).**

### 5.2 "Test mode only" UI copy (factual blocker)

Seven strings in client and practitioner UI assert "Test mode only." If live mode were enabled tomorrow without removing them, the portal would tell clients "no charge will be made... test mode only" while a real charge was about to happen. That is misleading at minimum and could be a regulatory issue.

The PR that enables live mode must:
- Remove the "Test mode only" tails from every copy line above.
- Conditionally render the dormancy disclaimer on `STRIPE_ALLOW_LIVE_MODE != 'true'` if any of these strings should remain in non-prod contexts.
- Add tests that pin the absence of the "Test mode only" string in live builds.

**Suggested PR #170 (copy + conditional disclaimer).**

### 5.3 Stripe payouts not enabled (operational blocker)

Both production studios have `stripe_payouts_enabled=false`. Even if charges succeeded, the money would sit in the Stripe balance and could not flow to a bank account. The blocker is on Stripe's side (verification documents, bank account on file). Chloe must complete that step from the Stripe dashboard before live charging.

This is **not a code change** but it must be verified before live mode. The operator runbook (§7) covers the check.

### 5.4 Receipt path missing (client experience blocker)

`paymentIntents.create` does not pass `receipt_email`, and Hone does not pre-populate the email on the Stripe Customer. On a successful live charge, the client receives no receipt automatically. Live mode without a receipt path puts the entire dispute risk on Chloe.

A future PR must either:
- Pre-populate the Stripe Customer email at SetupIntent time so Stripe auto-sends, or
- Render a Hone-side receipt template and send it via Resend on `payment_intent.succeeded`.

**Suggested PR #171 (receipt email).**

**Resolution for the payment_charge_attempts surface (PR #175, 2026-06-09).** A Hone-side receipt template (`lib/email/templates/payment-receipt.ts`) is rendered and sent via Resend after a successful test-mode session-payment charge, with an atomic claim so the receipt sends at most once, and a `payment_receipt_sent_record_update_failed` internal log if the sent-record write fails after dispatch. Still open for live: content/legal review of the template, and the legacy manual-fee path still sends nothing (unify fees onto `payment_charge_attempts` or add a separate notice before live fees).

### 5.5 Refund path missing (PARTIALLY RESOLVED by PR #178)

> **Status (2026-06-09):** PARTIALLY RESOLVED. PR #178 shipped a reason-agnostic test-mode manual refund path on `payment_charge_attempts` (migration 0078 + `lib/billing/payment-refund.ts` + UI sub-panel). It covers `session_payment` rows today (the only reason with succeeded rows in prod); the same helper refunds future `late_cancellation_fee` / `no_show_fee` rows without code change. Still pending for full live-payments readiness: refunds on `manual_fee_charge_attempts` (the legacy dormant fee runtime), live-mode refunds, automatic refund triggers, dispute response, and webhook reconciliation of `charge.refunded` events for out-of-band refunds.

**Original finding (preserved for audit history):** There is no `refunds.create` call site in the runtime code. The `stripe_refund_attempts` + `stripe_refunds` tables exist (migration 0032) but are dormant. The `check-stripe-gates.mjs` rule enforces zero occurrences of `refunds.create`.

If Chloe needs to refund a charge (accidental duplicate, dispute resolution, mis-classified fee), she must use the Stripe dashboard manually today. That works but introduces operational risk: no audit row in Hone, no link from the original `manual_fee_charge_attempts` row to the refund.

**Resolution (PR #178, 2026-06-09).** Test-mode-only manual refunds on `payment_charge_attempts`:

- `lib/billing/payment-refund.ts:refundPaymentChargeAttempt` (new). Reason-agnostic helper; the discriminator is the row's `charge_reason`, recorded as Stripe-refund metadata (`hone_charge_reason`). Triple dormancy guard: (1) `inferStripeLivemode()` short-circuit at function entry, (2) row-level CHECK `payment_charge_attempts_livemode_false_check`, (3) conditional UPDATE claim requires `status='succeeded' AND stripe_livemode=false AND (refund_status IS NULL OR refund_status='failed')` before the Stripe call runs.
- Migration 0078 adds 9 nullable refund columns + 5 CHECK constraints + 1 FK + 2 partial uniques + 1 partial index. No live-mode CHECK relaxed.
- Stripe-gate-script allowlist: `refunds.create` now `exactly: 1` with allowlist `["lib/billing/payment-refund.ts"]`. Adding a second site is a deliberate review event.
- Deterministic idempotency key: `hone:payment_refund:<attemptId>:v1`. Network-retry produces the same key; Stripe's 24-hour replay catches duplicates. Partial-unique `payment_charge_attempts_refund_idempotency_uniq` is the DB-level backstop.
- v1 scope: **full refund only** (helper writes `refund_amount_cents = amount_cents`). The schema's `refund_amount_cents <= amount_cents` CHECK leaves room for a future partial-refund PR without migration.
- One refund per attempt (partial-unique on `stripe_refund_id`). Failed refunds may be retried; succeeded + in-flight refunds are refused.
- Unknown Stripe outcome (network error after claim) leaves the row at `refund_status='pending_stripe'` and records a critical `payment_refund_stripe_unknown_outcome` ops_alert with the deterministic idempotency key so an operator can re-query Stripe and reconcile.
- UI: new `RefundSubPanel` inside `SucceededPanel` ONLY. Reads `refund_status` from the persisted row so the already-refunded / pending / failed states survive page refresh (mirrors PR #175 receipt sub-panel). Two-click confirm with the amount in the second button. Copy strictly avoids "Live refund" / "Refund complete" / "Money returned" / "Official refund receipt".

**Still pending for live-payments readiness (NOT shipped in PR #178):**

- Live-mode refunds: blocked at entry by `inferStripeLivemode()` short-circuit. Live mode is a separate readiness gate elsewhere on this doc.
- Refunds on `manual_fee_charge_attempts`: the legacy dormant fee runtime still has no refund path. The PR #171 docs explicitly mark `manual_fee_charge_attempts` as the TEMPORARY runtime; live `late_cancellation_fee` / `no_show_fee` charging must move onto `payment_charge_attempts` first (then PR #178's helper covers them by virtue of being reason-agnostic).
- Automatic refund triggers (cancellation-window-cross, no-show-mis-classified): explicit non-goal; manual practitioner click only.
- Webhook reconciliation of `charge.refunded` for out-of-band Stripe-dashboard refunds: still required for live mode. PR #178 owns only the in-Hone refund path.
- Refund receipt email: not in v1. May land as a reason-agnostic mirror of PR #175 in a future PR.
- Dispute response automation: not in v1. Still pending.

**Suggested follow-up PR (post-#178):** webhook reconciliation of `charge.refunded` + `charge.dispute.created` (pair with PR #176-or-later for full live-mode webhook coverage).

### 5.6 Cancellation / no-show policy alignment (policy blocker)

The fee model today is fixed-amount via `studios.late_cancel_fee_cents` and `studios.no_show_fee_cents`. The `manual_fee_charge_attempts.timing_classification` column has only one value today (`practitioner_asserted`), meaning the system does not mechanically classify "this cancellation crossed the late window." The practitioner manually asserts the charge type.

This is correct for v1 (free-form policy text) but it puts dispute risk on Chloe: a client could claim the cancellation was inside the window and Hone cannot disprove it structurally.

Before live charging, verify with Chloe:
- Is the policy actually a flat amount, or window-based ("50% within 24h, 100% no-show")?
- If window-based, a follow-up PR must add structured threshold columns (`studios.cancellation_window_hours`, `studios.late_cancel_window_hours`) and switch `timing_classification` to `'system_derived'` for the auto-classified cases.

**Suggested PR #173 (policy alignment; only if Chloe's real policy is window-based).**

### 5.7 No test coverage on the charge path (regression blocker)

`runManualFeeCharge` and the webhook `setup_intent.succeeded` handler have no unit tests. The eligibility helper has no edge-case tests. A future refactor (renaming a metadata field, changing the idempotency key shape) could silently break the charge path. Before live mode, this surface needs at least:
- Happy-path test for `runManualFeeCharge` (mock the Stripe client).
- Live-mode-blocked test asserting the early return.
- Webhook idempotency test (same event twice, only one row inserted).
- Eligibility edge cases: no active card, no signed authorization, wrong livemode, archived client.

**Suggested PR #174 (charge path test coverage).**

**Partial resolution (PRs #171-#187, 2026-06-09/10).** The Vitest suite now sits at ~1,480 tests with per-PR coverage of the session-payment surface: eligibility helpers, charge/refund/receipt source invariants, webhook reconciliation matrices, Stripe-gate count pins, and live-mode dormancy guards. Most of it is source-grep invariant pinning per project convention rather than mocked-Stripe happy-path execution; a mocked `runManualFeeCharge` happy-path test and a Supabase-local webhook idempotency test remain open before live mode.

### 5.8 No live-charge operator runbook (operational blocker)

`docs/11_RUNBOOK.md` does not document live-charge troubleshooting. Before live mode, the runbook must cover:
- How to identify a stuck `pending_stripe` charge.
- How to reconcile a charge attempt against Stripe (PaymentIntent id; metadata mapping).
- How to prove a duplicate (same idempotency key, same client, two PaymentIntents).
- How to interpret common Stripe error codes (card_declined, authentication_required, expired_card, processing_error).
- Whether to retry, refund, or escalate per failure type.

**Suggested PR #175 (operator runbook). This PR (#168) puts a holding stub in `docs/11`; the full runbook is a separate cycle.**

### 5.9 Live-mode webhook handlers missing (correctness blocker)

The webhook route handles `setup_intent.*` and `account.updated` / `capability.updated`. It does NOT handle `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.created`. These events are recorded with `ignoredInPhase1: true` and no business logic runs.

Before live mode, the webhook must:
- Match `payment_intent.*` on metadata (`hone_manual_fee_charge_attempt_id`) and update the attempt row's status without trusting client-supplied data.
- Handle `charge.refunded` to update `stripe_refunds` rows.
- Handle `charge.dispute.created` to alert the operator (ops_alert with `severity=critical`).

**Suggested PR #176 (live-mode webhook handlers).**

**Resolution for the payment_charge_attempts surface (PR #179, 2026-06-09).** Four handlers in `lib/billing/payment-webhook-reconciliation.ts` dispatched from `app/api/stripe/webhook/route.ts`:

| Event | Behavior |
| --- | --- |
| `payment_intent.succeeded` | Flip `ready`/`pending_stripe` rows to `succeeded` with PI id + Charge id + `charged_at`. Critical ops_alert on terminal-local-state mismatch; warning ops_alert on no-match. |
| `payment_intent.payment_failed` | Flip `ready`/`pending_stripe` rows to `failed` with sanitised code/message. Critical ops_alert if local row is already `succeeded`. |
| `charge.refunded` (full) | Reconcile `pending_stripe` -> `succeeded`; reconcile out-of-band null/failed -> `succeeded` with warning `charge_refunded_out_of_band_reconciled`. |
| `charge.refunded` (partial) | Critical ops_alert `charge_refunded_partial_out_of_band`; NO row mutation (v1 schema cannot represent partial). |
| `charge.dispute.created` | Critical ops_alert `payment_charge_dispute_created` with charge/dispute identifiers. No automated dispute response. |

The existing `stripe_events` ledger from migration 0032 provides idempotency (partial unique on `(stripe_account_id, stripe_livemode, stripe_event_id)`); no new ledger table was needed. Row-lookup order: canonical metadata `hone_payment_charge_attempt_id` -> legacy `hone_session_payment_charge_attempt_id` -> fallback by `stripe_payment_intent_id` / `stripe_charge_id`. Metadata mismatch on studio/client/reason fires a critical `stripe_webhook_metadata_mismatch` and refuses to mutate.

Live-mode events are still hard-blocked at the handler entry (`event.livemode===true` -> warning ops_alert + no mutation).

**Still pending for full live-payments readiness:**

- `manual_fee_charge_attempts` webhook reconciliation: the legacy fee runtime still has no webhook handler. PR #171 marked the manual_fee table as the TEMPORARY runtime; live fee charging must move onto `payment_charge_attempts` first (then PR #179's handlers cover it by virtue of being reason-agnostic).
- Live-mode handling itself: PR #179's dormancy guard returns BEFORE any mutation when `event.livemode=true`. Enabling live mode requires the existing dormancy posture to be re-evaluated and the guard relaxed deliberately (separate live-enablement PR).
- `refund.created`, `refund.updated` and `refund.failed` are handled since 22 October 2026: they carry a refund's later status, such as one that fails days after it was made, and settle the platform fee of a payment that carried one. `charge.refund.updated`, Stripe's older name for the same news, is ignored.
- Refund receipt email: a future PR may add a reason-agnostic mirror of PR #175.
- Tax / HST, statement_descriptor, off-session SetupIntent legal review still open.

### 5.11 Stale `client_payment_methods.card_authorization_signature_id` pointer (RESOLVED by PR #177)

> **Status (2026-06-08):** RESOLVED by PR #177 (migration 0077 + refresh helper + tightened charge-only gate). The original audit-history below is preserved verbatim so a future reader sees the finding shape exactly as PR #176 reported it. The resolution clause sits below the finding.

**Found:** 2026-06-08 during the PR #175 post-merge receipt smoke gating check.

**State observed (prod, studio `9d37c51a-6237-42ef-b9d3-28a567c2bfa8` "My Studio", client `910b9fb2-…25a1`):**

| Source | Signature id | Template version | Timestamp |
| --- | --- | --- | --- |
| latest `client_consent_signatures` row for the live `card_authorization` template (the one `getCardAuthorizationStatus` reads) | `cd3af5cb-33b1-4c6b-8ebf-6170b8dfa278` | 1 | signed 2026-06-08 19:37:18 |
| `client_payment_methods.card_authorization_signature_id` (the pointer stamped when the card was added) | `a6b1fdbe-5738-4a42-bfef-22703edb0dd4` | (against a pre-2026-06-08 template) | card added 2026-06-04 01:19:54 |

Live template id `70a3aede-…854b9` was created 2026-06-08 19:34:27. The card row pre-dates the current live template by ~4 days.

**Why the prepare gate still passes today.** `getCardAuthorizationStatus` (`lib/consent/current-card-authorization.ts:119-127`) selects the LATEST signature for `(studio_id, client_id, template_id)` by `signed_at desc` and compares its `template_version` to the live template's `version`. It does NOT compare the latest signature id to `client_payment_methods.card_authorization_signature_id`. The helper returns `kind='signed_current'` and PR #172's eligibility helper (`lib/billing/session-payment-eligibility.ts:215-222`) lets Prepare proceed.

**Why this is a live-payments blocker, not just a v1 nit.** When a charge is made against this card in live mode, the legal artefact Hone has on the card row's audit trail is the OLD signature `a6b1fdbe`. The OPERATIONAL artefact that the gate said is current is the NEW signature `cd3af5cb`. They are not the same row. If a dispute or chargeback ever asks "show me the signed authorization for the card that was charged", Hone today returns the old signature (because the card row points to it). The studio's defence rests on a signature whose body may differ from what the practitioner believes was authorized.

This is acceptable in test mode where no money moves; it is not acceptable in live mode.

**Proposed fix (NOT in this PR; ticketed as readiness blocker).**

Two options, either or both:

1. **Refresh the pointer when a fresh signature lands.** In `app/portal/consent-form-actions.ts` (or whichever path inserts `client_consent_signatures` for `form_type='card_authorization'`), after the signature row is created, run an UPDATE against `client_payment_methods` matching `(studio_id, client_id, stripe_livemode, status='active', removed_at IS NULL)` setting `card_authorization_signature_id = <new signature id>`. Backfill once with a script for any existing rows where `latest signature id != pointer`.

2. **Tighten the gate at charge time.** In `getCardAuthorizationStatus`, additionally read the card row and verify `card_authorization_signature_id` is one of the signatures for the live template at the current version. Return `kind='signed_current'` only when both the latest signature is current AND the card row's pointer is current. This is stricter and matches the auditing intent.

Option 1 is the natural product behaviour (the card's authorization pointer reflects the freshest signed body). Option 2 is the gate-side defence-in-depth. The recommended live-payments readiness PR sequence ships option 1 plus a one-shot backfill, then option 2 as a CHECK / runtime assertion. Both are additive: no `paymentIntents.create` change, no live-mode flag change, no migration that relaxes the existing `payment_charge_attempts_livemode_false_check`.

**Impact on the PR #175 receipt smoke.** The smoke pauses here. The PR #175 patch (silent-success on DB-update-after-email-success) is already merged + deployed and is provably correct against the test suite. Driving a live Prepare → Execute → Receipt sequence in prod today would do so against a card with a stale authorization pointer, which is exactly the failure mode this finding identifies. The smoke is deferred until either (a) the pointer is repaired, (b) a new card with a fresh post-2026-06-08 signature is added, or (c) the gate is tightened per option 2.

**Suggested PR #177-or-later:** "Card authorization pointer refresh on re-sign + backfill". Pair with a runtime invariant check on Prepare so a future drift is caught at gate time rather than at audit time. (This finding itself is recorded as PR #176, which is docs-only and intentionally does not ship the fix.)

**Resolution (PR #177, 2026-06-08).** Three interdependent pieces shipped together:

1. **Pointer refresh on re-sign** (`lib/payment-methods/refresh-card-authorization-pointer.ts`). The portal sign action (`app/portal/consent-actions.ts`) now calls `refreshActiveCardAuthorizationPointersForSignature` after a successful insert when `template.form_type === 'card_authorization'`. The helper updates every active, non-removed `client_payment_methods` row for `(studio_id, client_id, stripe_livemode=inferStripeLivemode())` so its `card_authorization_signature_id` equals the new signature id. Fail-soft on DB error (records a critical `card_authorization_pointer_refresh_failed` ops_alert; never rolls back the signature). Deliberately does NOT call any auth-status gate so the re-sign path can never deadlock against a stale pointer.

2. **One-shot backfill** (`supabase/migrations/0077_refresh_card_authorization_signature_pointers.sql`). Refreshes existing prod rows so the new charge-time gate does not block known-valid current signatures. Strictly scoped: active + non-removed cards only; only when a current signed signature exists; `IS DISTINCT FROM` for idempotency. No CHECK relaxed; no Stripe; no DML against `manual_fee_charge_attempts` or `payment_charge_attempts`. Applied to prod 2026-06-08 BEFORE PR #177 code merge; NOTICE confirmed `refreshed 1 active client_payment_methods card_authorization_signature_id pointer(s)`.

3. **Tightened charge-only gate** (`lib/consent/current-card-authorization.ts:getChargeReadyCardAuthorizationStatus`). New helper wraps the base PR #170 `getCardAuthorizationStatus` and adds the card-row pointer-equality check. Returns the existing four variants unchanged plus a new `signed_current_but_card_pointer_stale` variant carrying the cardId + stale pointer for debugging. Wired into `lib/billing/session-payment-eligibility.ts` (PREPARE gate) and `lib/billing/session-payment-charge.ts` (EXECUTE recheck). Practitioner-facing remedy copy: "Client must re-sign the current card authorization for the card on file."

**Deadlock prevention (load-bearing):** the charge-ready helper is used ONLY by charge gates (session payment prepare + execute). Portal re-sign (`app/portal/consent-actions.ts`), Add Card / Replace Card (`app/portal/payment-method-actions.ts`), and the manual fee path (`lib/billing/manual-fee-eligibility.ts`, which already had its own pointer check) continue to use the base helper or no gate. A client with a stale pointer can self-heal by re-signing through the portal; the new refresh helper updates the pointer in the same action.

**Known production row repair (verified 2026-06-08 in prod):**
- Card row: `2cb98ea1-df0c-4900-a9ae-5366c05683b9` (studio `9d37c51a-…2bfa8` / client `910b9fb2-…25a1`)
- Pointer BEFORE: `a6b1fdbe-5738-4a42-bfef-22703edb0dd4`
- Pointer AFTER: `cd3af5cb-33b1-4c6b-8ebf-6170b8dfa278` ✅ (matches the latest signed_current signature)
- Stale pointer count BEFORE: 1
- Rows updated by migration: 1
- Stale pointer count AFTER: 0

**Live-mode invariants unchanged:** `manual_fee_charge_attempts_livemode_false_check` and `payment_charge_attempts_livemode_false_check` both intact post-migration (verified by `pg_constraint` lookup). No CHECK constraint was relaxed by 0077.

**Receipt smoke unblock.** The PR #175 receipt smoke can now resume against the repaired prod row (or against any future card whose pointer is auto-maintained by the new refresh helper).

### 5.10 Manual fee DB CHECK constraint blocks live writes (intentional blocker)

```sql
manual_fee_charge_attempts_livemode_false_check
  CHECK (stripe_livemode = false)
```

This CHECK refuses any `INSERT` or `UPDATE` that would land a `stripe_livemode=true` row in the attempts table. It is the third dormancy guard from §3.

The live-mode-enablement PR must drop this constraint or replace it with a less restrictive one. **Suggested PR #177 (DB CHECK replacement, paired with code changes; this must be the LAST code change before flipping STRIPE_ALLOW_LIVE_MODE=true).**

---

## 6. Readiness checklists

### 6.1 Stripe Connect

```text
[x] Willow connected account exists (acct_1Tb59mFJ6u7ZVoZ6)
[x] charges_enabled = true (test mode)
[x] details submitted / onboarding complete (2026-05-25)
[ ] payouts_enabled = true                                 <- BLOCKER (Stripe dashboard)
[x] currency = CAD
[x] test vs live account/key status understood (test only)
[ ] live account onboarding complete                       <- BLOCKER (separate dashboard step)
[ ] live charges_enabled = true                            <- BLOCKER
[ ] live payouts_enabled = true                            <- BLOCKER
[ ] application_fee_bps decision made                      <- BLOCKER (null today = 0%)
```

### 6.2 Card authorization

```text
[x] card_authorization template exists for Willow
[x] template is_live = true (after PR #167 backfill)
[ ] wording reviewed by Chloe                              <- BLOCKER (title is "test")
[ ] legal review complete or accepted risk documented      <- BLOCKER
[x] client must sign before adding card (createCardSetupIntentAction enforces)
[x] signature snapshot stored (client_consent_signatures table; PR #137)
```

### 6.3 Card-on-file

```text
[x] Add card uses SetupIntent only (createCardSetupIntentAction)
[x] Replace card uses SetupIntent only (PR #151)
[x] no charge when adding/replacing card (verified in code + Stripe semantics)
[x] one active card per (studio, client) (partial unique index 0058)
[x] old cards marked removed (atomic pre-flip in webhook 0058)
[x] stripe_livemode recorded (client_payment_methods.stripe_livemode column)
```

### 6.4 Manual fees

```text
[ ] manual fee policy matches Chloe's real policy           <- VERIFY (flat amount vs window-based)
[ ] cancellation/no-show windows correct                    <- VERIFY
[x] amount/percentage model correct for v1 (fixed amount)
[x] duplicate charge prevention verified (3 independent layers)
[x] idempotency verified (deterministic key, Stripe replay)
[x] manual review path clear (needs_manual_review status; ops_alert)
[x] failure path creates ops alert (every failure path covered)
[x] live charge blocked until explicit enablement (3 dormancy guards)
[ ] receipt path                                            <- BLOCKER (PR #171)
[ ] refund path                                             <- BLOCKER (PR #172)
[ ] test coverage                                           <- BLOCKER (PR #174)
[ ] operator runbook                                        <- BLOCKER (PR #175)
[ ] live-mode webhook handlers                              <- BLOCKER (PR #176)
[ ] DB CHECK relaxed                                        <- BLOCKER (PR #177)
```

### 6.5 Receipts and refunds

```text
[ ] receipt behavior decided (Stripe auto vs Hone-sent)     <- BLOCKER
[ ] receipt template exists                                 <- BLOCKER
[ ] refund path exists                                      <- BLOCKER (no refunds.create today)
[ ] operator can find PaymentIntent in Stripe dashboard     <- partial (metadata only; no in-app surface)
[ ] manual refund process documented                        <- BLOCKER (no runbook)
[ ] client communication plan clear                         <- BLOCKER
```

### 6.6 Webhooks

```text
[x] setup_intent.succeeded idempotent (atomic claim + idempotency SELECT)
[ ] payment_intent.succeeded handler                        <- BLOCKER (PR #176)
[ ] payment_intent.payment_failed handler                   <- BLOCKER (PR #176)
[ ] charge.refunded handler                                 <- BLOCKER (PR #176)
[ ] charge.dispute.created handler                          <- BLOCKER (PR #176)
[x] webhook signature verified (Stripe SDK constructEvent)
[x] webhook failure alerting exists (ops_alert with severity=critical)
[ ] live webhook secret distinct from test secret           <- VERIFY (env separation)
```

### 6.7 Environment

```text
[x] STRIPE_ALLOW_LIVE_MODE unset / false in production
[x] sk_test_ key present today; sk_live_ not present
[x] STRIPE_ALLOW_LIVE_MODE=true blocked structurally (lib/stripe/server.ts)
[x] Vercel env vars documented (.env.local.example, docs/10)
[ ] rollback plan documented for live mode                  <- BLOCKER (PR #175 covers)
[ ] live key rotation procedure documented                  <- BLOCKER
```

---

## 7. Operator runbook stub (live payments)

This is a placeholder until PR #175. Today, the only operator action required is to verify that nothing is live.

### 7.1 Verify dormancy

From a terminal with the supabase CLI configured:

```bash
# Confirm no studio is on live mode.
supabase db query --linked "
  select studio_id, stripe_account_id, stripe_livemode, stripe_charges_enabled
  from public.studio_payment_settings;
"
# Expect: stripe_livemode=false for every row.

# Confirm no live-mode charge attempt exists.
# (PR #218 deleted the legacy manual_fee_charge_attempts executor; the
# canonical ledger is payment_charge_attempts — see the PR #281 / §17
# update below.)
supabase db query --linked "
  select count(*) from public.payment_charge_attempts where stripe_livemode = true;
"
# Expect: 0 (the payment_charge_attempts_livemode_false_check CHECK blocks any such write).

# Confirm STRIPE_ALLOW_LIVE_MODE is not set to 'true' in production.
# Run from the Vercel dashboard: Project -> Settings -> Environment Variables
# Expect: STRIPE_ALLOW_LIVE_MODE absent OR explicitly 'false'.
```

### 7.2 Verify no PaymentIntent will be created today

```bash
# The check-stripe-gates script enforces this on every CI run, but the
# operator can confirm manually.
npm run check:stripe-gates
# Expect: PASS paymentIntents.create -- 1 occurrence in lib/billing/session-payment-charge.ts only.
#         (PR #218 deleted lib/billing/manual-fee-charge.ts; the canonical
#         charge executor is now lib/billing/session-payment-charge.ts.)
# Expect: PASS refunds.create        -- 1 occurrence in lib/billing/payment-refund.ts only.
# Expect: PASS charges.create        -- 0 occurrences.
# Expect: PASS checkout.sessions     -- 0 occurrences.
# Expect: PASS STRIPE_ALLOW_LIVE_MODE=true -- 1 occurrence in lib/stripe/server.ts only.
```

### 7.3 Live payments are not enabled

If a client or Chloe asks "is the card charging live yet?" the answer is **no**. Direct them to this document. Until each blocker in §5 is resolved by a future PR, all charge surfaces remain dormant.

---

## 8. Go / no-go checklist

A future PR may flip STRIPE_ALLOW_LIVE_MODE=true ONLY when every line below is checked. Every line is justified in §5 or §6.

```text
[ ] PR #169 merged   (legal review of card_authorization wording)
[ ] PR #170 merged   ("Test mode only" copy removed + conditional dormancy disclaimer)
[ ] PR #171 merged   (receipt email path)
[ ] PR #172 merged   (refund code path + UI)
[ ] PR #173 merged   (cancellation policy alignment, if window-based)
[ ] PR #174 merged   (charge path test coverage)
[ ] PR #175 merged   (operator runbook for live charges)
[ ] PR #176 merged   (payment_intent.* + charge.refunded + charge.dispute.* handlers)
[ ] PR #177 merged   (manual_fee_charge_attempts CHECK relaxed + matching code)
[ ] Stripe live account onboarded for Willow
[ ] stripe_payouts_enabled=true on Willow live account
[ ] stripe_application_fee_bps decided + applied
[ ] live webhook endpoint configured in Stripe dashboard
[ ] STRIPE_ALLOW_LIVE_MODE=true added to Vercel production env
[ ] STRIPE_SECRET_KEY rotated to sk_live_*
[ ] NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY rotated to pk_live_*
[ ] STRIPE_WEBHOOK_SECRET rotated to whsec_* from the live webhook
[ ] Chloe confirms she has reviewed every checkbox
[ ] First live charge is a test against a Chloe-controlled card with a known amount
[ ] Live ops_alerts subscription verified
[ ] Rollback plan documented (how to flip back to test if a live charge surfaces an issue)
```

Until every box is checked, **do not flip STRIPE_ALLOW_LIVE_MODE=true**.

---

## 9. Risk register

| Risk | Current mitigation | Remaining gap | Decision |
|---|---|---|---|
| Wrong client charged | Atomic eligibility check + lineage FKs (client_payment_methods + client_stripe_customers) + idempotency key bound to attempt id | None for v1 | Accept |
| Duplicate charge | 3-layer protection: app claim RPC + Stripe idempotency window + DB partial unique on `stripe_idempotency_key` | None | Accept |
| Client disputes fee | Signed card_authorization snapshot in client_consent_signatures (immutable, hashed) | Template body unreviewed (titled "test") | BLOCKER (PR #169) |
| Live / test mode confusion | 3 independent dormancy guards (key gate, code gate, DB CHECK); ops_alerts on every failure | 7 UI strings advertise "Test mode only" and would mislead in live mode | BLOCKER (PR #170) |
| No refund workflow | Stripe dashboard fallback works | No in-app refund UI; no link from attempt row to refund row | BLOCKER (PR #172) |
| No receipt to client | None | No automatic email on successful live charge | BLOCKER (PR #171) |
| Stuck pending charge | 60-minute reconciliation window in runManualFeeCharge; `needs_manual_review` status + ops_alert | No operator runbook for resolving | BLOCKER (PR #175) |
| Stripe webhook lost | Stripe retries; ops_alert on handler failure; idempotency table prevents double-processing on retry | `payment_intent.*` events not handled today | BLOCKER (PR #176) |
| Live key leak | Server-only env, never sent to browser; key-format gate in lib/stripe/server.ts | Rotation procedure not documented | BLOCKER (PR #175) |
| Payout not configured | None | `stripe_payouts_enabled=false` on both studios today | BLOCKER (Stripe dashboard, no Hone PR) |
| Platform fee not set | None | `stripe_application_fee_bps=null` for both studios; Hone takes 0% | DECISION (Chloe) |
| Card authorization expired | None | Stripe customers do not have stored email; receipt + dispute notification rely on Hone-side notification | BLOCKER (PR #171 partial) |

---

## 10. Honest non-claims

This document does NOT do any of the following:

- Enable live payments. The three dormancy guards from §3 are unchanged.
- Modify any Stripe key, secret, env var, webhook secret, or Vercel configuration.
- Add or remove `paymentIntents.create` call sites (still exactly 1, in lib/billing/manual-fee-charge.ts).
- Add or remove `refunds.create` call sites (still 0).
- Change webhook handler behavior (still ignores everything except `setup_intent.*` and account/capability).
- Change manual fee charge logic (still `runManualFeeCharge` with live-mode early return).
- Change UI copy (the 7 "Test mode only" strings remain; PR #170 will remove them).
- Change the card authorization consent template (still titled "test"; PR #169 covers legal review).
- Modify any database table, RLS policy, RPC, or index.
- Add any SMS or email behavior.
- Change `STRIPE_ALLOW_LIVE_MODE` default (still unset / `false`).

The Stripe gates remain intact. The only artifacts of this PR are this document plus the guardrail tests that pin the dormancy guarantees.

---

## 11. Next steps

Sequencing recommendation:

1. **Today**: Open PR #168 (this readiness doc) for review.
2. **Week 1**: Independent track: Chloe + legal review the card authorization wording (PR #169 holding stub; the real action is outside the codebase).
3. **Week 1**: Open PR #170 (UI copy + conditional dormancy disclaimer).
4. **Week 2**: Open PR #171 (receipt email path) and PR #172 (refund code path) in parallel.
5. **Week 3**: Open PR #173 (policy alignment) if Chloe's policy is window-based; otherwise skip.
6. **Week 3**: Open PR #174 (charge path test coverage).
7. **Week 3**: Open PR #175 (operator runbook + rollback plan).
8. **Week 4**: Open PR #176 (live-mode webhook handlers).
9. **Week 4**: Open PR #177 (DB CHECK relax + final code change; merge LAST before flipping the env var).
10. **Week 4**: After every box in §8 is checked, flip `STRIPE_ALLOW_LIVE_MODE=true` in Vercel production env and rotate keys.
11. **Week 4**: First live charge is a controlled test against a Chloe-known card.

This sequence is conservative on purpose. Live payments do not benefit from speed; they benefit from every blocker being closed before the first real dollar moves.

---

## 12. Session payment product model (PR #169)

PR #168 audited what was built and concluded NOT READY. PR #169 (this section, added 2026-06-08) defines the product model for what gets built next, before any money-moving code lands. Chloe clarified that "no more cash" means she wants to charge cards through Stripe for three reasons: completed treatment sessions, late cancellation fees, and no-show fees. The manual fee path (PR #145, PR #146) covers the second and third reasons in test mode today. The first reason -- charging the client after the session is delivered -- does not exist yet and is the primary product gap.

This section is **docs only**. No code, no migration, no Stripe behavior change.

### 12.1 Charge after session vs charge at booking

**Decision: charge AFTER the session, with a practitioner-confirmed amount.**

Electrolysis pricing is not knowable at booking time:

- Final treatment duration is determined by what happens in the chair (skin response, area treated, hair density at the actual visit).
- Practitioner judgement adjusts the price for a difficult area, a discount, a make-good after a mistake.
- Tax + corrections happen in real time; the booking price is at best a quote.

If Hone auto-charged the service's `services.price_cents` at booking, every meaningful session would need an adjustment after the fact (refund + re-charge, or a credit-and-reapply pattern). Both of those move real money twice and double the dispute surface. The right shape is to defer the charge until the practitioner sits down at the end of the session and confirms what the client owes.

If Chloe ever wants checkout-at-booking (deposits, prepayments, package sales), that is a different product with different cancellation conversion rules, different tax timing, and a different Stripe flow. Do not conflate them.

### 12.2 Canonical charge reasons

The system supports exactly three reasons today and for the foreseeable future:

```text
session_payment          -- client received a treatment session; practitioner charges the agreed amount
late_cancellation_fee    -- client cancelled inside the policy window; studio charges the configured fee
no_show_fee              -- client did not attend; studio charges the configured fee
```

Any new reason (deposit, package, gift card, store credit) is out of scope for v1 and requires its own design review. The reason is a parameter on the charge attempt row, not a separate code path.

### 12.3 One charge primitive, not parallel implementations

**Architectural decision: one charge-execution helper, parameterized by `charge_reason`.**

The proven pattern from `lib/billing/manual-fee-charge.ts:runManualFeeCharge` is:

1. Claim the row atomically (`claim_*_charge_attempt` RPC under `FOR UPDATE`; transitions to `pending_stripe`; stamps the deterministic idempotency key).
2. Create a Stripe PaymentIntent on the connected account with `idempotencyKey: 'hone:<reason>:<attemptId>:v1'`.
3. Persist the result (PI id, charge id, charged_at, failure code) into the attempt row.
4. On unknown error after claim, park as `needs_manual_review` and emit a `severity=critical` ops_alert; the next click hits a reconciliation path that calls `paymentIntents.retrieve` instead of blindly retrying.
5. Defense-in-depth: three independent dormancy guards (key gate, code gate, DB CHECK) prevent live writes until each one is deliberately removed.

This pattern is correct. The session payment PR (the future PR #181 in §12.13) must reuse it, not parallel it. The audit recommended a separate table for session payments because the **preconditions** differ (completed appointment vs cancelled/no_show, practitioner-entered amount vs studio default fee, no policy acknowledgement required); the **charge-execution body** is identical and stays in one helper.

Concretely:

- **Same**: the helper that calls `stripe.paymentIntents.create`, the idempotency-key shape, the claim RPC pattern, the ops_alert payload, the test-mode live-mode early return, the metadata layout.
- **Different**: the **eligibility helper** (one per reason family), the **amount source** (studio fee table vs practitioner input), and the **consent template** that authorizes the charge.

### 12.4 V1 session payment flow

```text
practitioner starts a session from the appointment detail page
  -> chart blocks / electrolysis or laser entries as today (no payment-side change)
session is completed; practitioner enters the final amount on the session detail
  page (existing sessions.price_paid_cents field; PR #181 will extend this with a
  "charge this amount" action)
practitioner clicks "Prepare session charge"
  -> server-side eligibility check:
       appointment.status='completed'
       sessions.appointment_id = appointment.id (linked; PR #156)
       active client_payment_methods row with non-null
         service_charge_authorization_signature_id (new template type)
       amount_cents > 0 and <= studio-configured ceiling
       client is not archived
       no in-flight attempt for this (appointment_id, session_id, charge_reason='session_payment')
  -> inserts row into the charge attempts table with status='ready'
practitioner reviews the prepared charge (client, session, card, amount)
  -> clicks "Charge card"
  -> runChargeAttempt({ attemptId, reason: 'session_payment' })
  -> Stripe PaymentIntent created off-session against the saved card
  -> webhook payment_intent.succeeded reconciles the row to status='succeeded'
  -> receipt is emailed to the client (PR #171 deliverable)
```

What the system does NOT do automatically:

- Charge from `services.price_cents`. The service price is a quoted reference; the practitioner must confirm.
- Charge based on appointment duration, session duration, treatment area, hair count, or machine settings.
- Charge silently in the background after marking an appointment complete.
- Charge multiple sessions in one PaymentIntent (one PI per session per attempt).

### 12.5 Off-session card requirement

**Positive finding from the audit: the existing SetupIntent flow already uses `usage: "off_session"`.**

From `lib/stripe/setup-intent.ts:202`:

```ts
const setupIntent = await stripe.setupIntents.create(
  {
    customer: params.stripeCustomerId,
    payment_method_types: ["card"],
    usage: "off_session",
    metadata: { ... },
  },
  { stripeAccount: ..., idempotencyKey: ... },
);
```

This means every card on file today can already be charged later without the client present. **No SetupIntent rework is needed before live session payments.** The card-on-file infrastructure built in PR #135 + PR #151 was designed correctly for this from day one.

Replace card (PR #151) reuses the same SetupIntent path, so cards saved via either flow inherit the off-session posture.

### 12.5f Reason-agnostic test-mode receipt path (PR #175, migration 0076, 2026-06-08)

PR #175 shipped the test-mode receipt path on the canonical `payment_charge_attempts` ledger. A practitioner viewing a `succeeded` row can click "Send test receipt" to deliver one Stripe test-mode receipt email to the client. The path is reason-agnostic: today only `session_payment` rows reach it, but `late_cancellation_fee` and `no_show_fee` rows will work without code changes once those writers land on the canonical ledger.

Migration 0076 adds five nullable receipt-state columns (`receipt_status`, `receipt_sent_at`, `receipt_email_to`, `receipt_failure_code`, `receipt_failure_message_safe`) plus three CHECKs (`receipt_status in {sending, sent, failed}`, failure-code length ≤ 100, failure-message length ≤ 1000) plus a partial index `payment_charge_attempts_receipt_sending_idx` on `where receipt_status = 'sending'` for stuck-receipt dashboards. No live-mode CHECK is relaxed.

The body explicitly says: "This is a Stripe test-mode receipt. No live card was charged.", "No tax calculation is included on this receipt.", and "Refund handling is not enabled in Hone yet." Forbidden copy ("tax receipt", "official invoice", "live payment completed", "payment complete") is absent from both the template and the UI, pinned by negative source-grep tests.

The receipt action is a deliberate practitioner click; `runSessionPaymentCharge` does NOT auto-send. This is intentional per the PR #175 spec; an auto-send PR can land later once the receipt copy + dedup proves itself.

This PR closes the docs/16 §5.4 blocker for test mode only. Live-mode receipts are still deferred; the live-enablement PR sequence in §11 / §12.13 carries them.

### 12.5e Session payment UX hardening (PR #174, 2026-06-08, no schema change)

PR #174 refactored `SessionPaymentPrepareCard` so every post-refresh state (succeeded / failed / pending_stripe / ready / cancelled / blocked) renders rich detail driven by the persisted `payment_charge_attempts` row, not by React local state. The eligibility helper's SELECT and the `SessionPaymentExistingAttemptSummary` type were widened to carry every post-execute field (`stripe_payment_intent_id`, `stripe_charge_id`, `charged_at`, `failed_at`, `failure_code`, `failure_message_safe`).

A new `AttemptStatusPanel` dispatcher switches on `attempt.status` and returns one of six per-status subcomponents. The pattern mirrors `ManualFeeChargeCard.tsx`. React local state is now confined to in-session feedback during the same render cycle as the action submit; a page refresh always shows the persisted state.

Copy contracts (each pinned by negative + positive source-grep tests):

- Succeeded heading: "Test charge succeeded" (NOT "Payment complete").
- Succeeded panel: PaymentIntent + Charge id + charged_at + "This was a Stripe test-mode charge. No live card was charged. No receipt was sent in this PR."
- Failed heading: "Test charge failed" + sanitised failure message + failure code + failed_at + "Prepare a new session payment attempt if you need to try again."
- Forbidden copy absent from actionable JSX: Pay now, Charge card, Collect payment, Payment complete, Live payment, Receipt sent.

No live mode. No receipt. No refund. No webhook business logic. No SMS / email. No client-portal change. No new Stripe call sites. The readiness conclusion is unchanged: NOT READY FOR LIVE PAYMENTS. The remaining blockers (receipt path, refund path, payment_intent.* webhook handlers) are still pending.

### 12.5d Session payment EXECUTE flow (PR #173, migration 0075, 2026-06-08, test mode only)

PR #173 shipped the test-mode execution helper that takes a prepared `session_payment` row (PR #172) and creates ONE Stripe PaymentIntent on the connected account against the saved test card. The helper (`lib/billing/session-payment-charge.ts:runSessionPaymentCharge`) is a faithful port of `runManualFeeCharge` adapted for `payment_charge_attempts`. Migration 0075 added the atomic claim RPC `claim_session_payment_charge_attempt` (mirror of the manual fee RPC from migration 0065).

The Stripe gate (`scripts/check-stripe-gates.mjs` + `tests/lib/billing/live-mode-blockers.test.ts`) was updated deliberately to allow exactly 2 allowlisted `paymentIntents.create` call sites (the manual fee charge + the new session payment charge). Every other negative gate stayed at zero. `STRIPE_ALLOW_LIVE_MODE=true` remains allowlisted to `lib/stripe/server.ts` only.

The execution helper is gated by:
1. `inferStripeLivemode() === true` early return.
2. Row-level `stripe_livemode = false` re-check.
3. Reason guard (`charge_reason='session_payment'`).
4. **PR #170 current-card-authorization recheck at execution time** (the signature stamped at prepare must still match `getCardAuthorizationStatus().signatureId` AND be `kind='signed_current'`).
5. Full card / studio / customer-mapping lineage recheck.
6. Atomic claim via the new RPC BEFORE any Stripe call.
7. Deterministic idempotency key `hone:session_payment:<attemptId>:v1`.
8. On error after claim, ops_alert at appropriate severity; row stays `pending_stripe` for manual reconciliation.

No live mode. No receipt. No refund. No webhook business logic added. No SMS / email. The readiness conclusion is unchanged: NOT READY FOR LIVE PAYMENTS. The receipt + refund + webhook reconciliation work is still pending (the docs/16 §11 sequence). PR #173 makes the test-mode end-to-end charge path exercisable in the studio detail page.

### 12.5c Session payment PREPARE flow (PR #172, 2026-06-08, test mode only)

PR #172 shipped the first runtime writer of `public.payment_charge_attempts`. A practitioner on the session detail page (`/clients/[id]/sessions/[sessionId]`) can now Prepare a `session_payment` charge attempt by submitting an amount + internal note. The action `prepareSessionPaymentChargeAction` inserts one row with `charge_reason='session_payment'`, `status='ready'`, `stripe_livemode=false`. **No Stripe call. No PaymentIntent. No charge. No refund. No webhook. No SMS or email.**

Chargeability proxy (Audit 1 in the PR #172 audit confirmed there is no `sessions.completed_at` column today):

```text
sessions.appointment_id IS NOT NULL
AND appointments.status = 'completed'
AND sessions.started_at IS NOT NULL
```

Freeform (unlinked) sessions are deferred to a future product decision. Migration 0073's `reason_shape_check` deliberately left `appointment_id` OPTIONAL for `session_payment` so a later relax does not need a schema change.

Card authorization gate (reused from PR #170): the prepare path calls `lib/consent/current-card-authorization.ts:getCardAuthorizationStatus` and requires `kind='signed_current'`. Old signatures against a pre-edit template version do NOT satisfy the gate. The `card_authorization_signature_id` stamped on the row is the same id the helper returned, so the audit trail is unambiguous.

The prepare flow does NOT change the readiness conclusion: live payments are still NOT READY. Every blocker in §5 remains. PR #172 only fills the prepare half of the runtime; the execution helper (the `runManualFeeCharge` counterpart) is deferred to a separate PR. The Stripe gates remain intact (1 allowlisted `paymentIntents.create`, 1 allowlisted `STRIPE_ALLOW_LIVE_MODE=true` string).

### 12.5b Canonical payment_charge_attempts ledger (PR #171, migrations 0073 + 0074, 2026-06-08)

PR #171 created the dormant canonical `public.payment_charge_attempts` table in production (migration 0073; 0 rows; first writes land in PR #181 in test mode). The schema is the single destination for all three charge reasons (`session_payment`, `late_cancellation_fee`, `no_show_fee`). Full schema detail lives in `supabase/migrations/0073_payment_charge_attempts.sql` and `docs/09` migration log; full decision rationale lives in `docs/13`.

**Temporary two-table state (dated checkpoint, 2026-06-08):**

- `manual_fee_charge_attempts` (migration 0064 + 0065) remains the test-mode runtime ledger for `late_cancel` and `no_show` fee preparations. The proven helper `lib/billing/manual-fee-charge.ts:runManualFeeCharge` still reads + writes ONLY this table.
- `payment_charge_attempts` (migration 0073) is the future canonical charge ledger. The future helper (PR #181) writes the first rows here for `session_payment`.
- The two-table state is temporary.
- **Runtime fee charging must be migrated or unified onto `payment_charge_attempts` before live `late_cancellation_fee` or `no_show_fee` charging ships.** The unification (or formal deprecation of `manual_fee_charge_attempts`) is a separate PR (PR #178 placeholder in the sequence below); it must land before the live-mode CHECK relax for fees.

**Gate (do not bypass):**

```text
Before live late_cancellation_fee or no_show_fee charging,
manual_fee_charge_attempts must either be migrated into
payment_charge_attempts or formally deprecated with no
live-money rows.
```

The `payment_charge_attempts_livemode_false_check` CHECK constraint is the named structural dormancy guard for the new table. The future live-mode-enablement PR (per the §11 sequence) must drop or replace it deliberately, paired with the runtime helper code change. The constraint name is the search anchor.

### 12.6 Card authorization wording requirement

**PR #170 status (2026-06-08):** the product-ready DRAFT body now lives in code at `lib/consent/card-authorization-draft.ts:CARD_AUTHORIZATION_DRAFT_V1_BODY` (around 2.5 kB; covers all 7 spec topics: card on file, completed-session off-session charges, late cancellation, no-show, receipts/refunds/disputes, payment processing + privacy, scope + revocation; preserves chargeback rights with an explicit "does not waive my dispute rights" line; does not claim legal approval). PR #170 also shipped the current-version signature gate, so once an owner pastes the body into Settings → Consent forms (which bumps the version via `updateConsentTemplateAction`), historical signatures against the placeholder body stop counting for new SetupIntent or manual fee work. The legal review (Chloe + counsel) is still required before any live payment; PR #170 made the draft + the gate available but did not flip the legal-approval state.

**Confirmed gap from production query (2026-06-08): Willow's two `card_authorization` templates have `body = "test"` (4 characters).**

```text
form_type='card_authorization'
studio_id=9d37c51a-...          body="test"   is_live=true   status=active
studio_id=38cb3a8b-...          body="test"   is_live=true   status=active
```

Both are flagged `is_live=true` (PR #167 backfill preserved the pre-PR portal visibility), but the body is a placeholder. Before any live charge:

The body must explicitly authorize, in plain language:

1. **Off-session charging for completed sessions** -- the client agrees that the studio can charge their saved card for treatment after the session ends, without a signature or further consent at charge time.
2. **Late cancellation fees** -- the client understands the studio's cancellation policy (linked or quoted in the body) and agrees that a fee may be charged on their saved card if they cancel inside the window.
3. **No-show fees** -- the client agrees that a fee may be charged on their saved card if they do not attend a scheduled appointment.
4. **Chargeback / dispute posture** -- the client acknowledges the studio's evidence record (signed authorization, appointment history, session notes) in the event of a dispute.

CASL + PIPEDA + Ontario consumer-contract considerations apply; a lawyer review is the only correct way to finalize the wording. The Hone codebase does not validate the body text against required phrases (and should not -- the legal wording is the studio's responsibility, not Hone's); the wording review is a non-code artifact tracked in the go/no-go checklist.

The card_authorization template's title also needs to change from `"test"` to a real product name (for example: `"Card on file authorization"`); the body is the load-bearing piece, but a `"test"`-titled live consent row erodes trust if a client ever sees it in their portal Forms and records list.

### 12.7 Application fee decision

**Decision: 0% Hone platform fee per transaction in v1.** This stays the rule for every payment of a studio whose fee is not enabled, and for every payment that is not eligible. A studio without an enabled fee works as before.

**Studios in Canada and the US (HON-90, decided 7 December 2026, extended to Canada 23 December 2026; built, switched off): 0.5%.** The studio pays Hone 50 basis points of each saved-card treatment payment (`session_payment`), in the currency of the payment (CAD or USD), on top of Stripe's own processing fees. The client's price and receipt do not change. Examples: $100.00 USD paid by card, $0.50 USD to Hone; $100.00 CAD paid by card, $0.50 CAD to Hone.

| Question | Answer |
|---|---|
| Base | The amount Stripe charges, treatment tax included. In a visit paid in parts, each card part on its own. Not eligible: cash, e-transfers, other payments outside Hone, late cancellation and no-show fees. |
| Rounding | To the nearest cent, half up: `floor((amount * 50 + 5000) / 10000)`. A CHECK in 0597 holds it. $225.00 gives $1.13; under $1.00 gives none. |
| Switch | `HONE_PLATFORM_FEE`, off unless its value is exactly `on`, is checked first. Off: no new fee anywhere, and a Canadian payment or refund makes no extra database read, with one exception: when two presses on one payment meet, the press that finds it claimed by the other reads the stored fee once. |
| Stored | `claim_session_payment_with_platform_fee` claims the payment and stores rate and cents in one transaction. Whoever wins the claim stores the fee; every other press is told the stored one. So the fee sent as `application_fee_amount` is always the stored one, and one Stripe key never goes out with two fees. It never changes, whatever happens to the setting. If the answer of the claim is lost, nothing is sent: the person reads "Nothing was charged" and the next press sends the stored fee. |
| Fee not enabled, US | Without a recorded exemption, a live treatment payment is refused before anything is claimed when the switch is off, the studio's fee is not enabled or migration 0597 is missing. The person reads that nothing was charged and that the owner can see what is needed in Settings, Payments. There, and before connecting Stripe, the owner of such a studio reads that card payments are not open yet and what comes first. Connecting Stripe stays possible. |
| Fee not enabled, Canada, a studio that already took a live card payment through Hone | The payment goes through as it always did: the same Stripe request, the same database reads, no refusal, no question. |
| Fee not enabled, Canada, a studio that never took one | Switch off: as it always was. Switch on: the same rule as in the US. The owner reads in Settings, Payments that card payments are not open yet, accepts the fee there before Stripe setup once it is prepared, and a live treatment payment is refused until the fee is enabled. The claim asks `studio_took_card_payment` inside its own transaction, so no separate read can fail or hang. A payment that was already claimed is not stopped. |
| Refund in Hone | Sent with `refund_application_fee: true` when the payment carried a fee: Stripe returns the proportional part, and all of it when the charge is fully refunded. |
| Refund made elsewhere (the studio's Stripe Dashboard, or another program through the Stripe API) | Stripe keeps Hone's fee. The signed webhook returns the missing part once for each refund, never more than the proportional share. It uses the payment row the event already loaded, so a payment without a fee costs no extra read. This also works with the switch off. |
| A refund that Stripe reports as failed later | Seen in both Stripe sandboxes on 23 and 24 December 2026. A refund made in Hone: Stripe takes the returned part back from the studio itself, as a separate application fee that nothing ties to the payment; the first fee still shows the part as returned. The studio's balance entry of the failed refund (`failure_balance_transaction`) names the exact amount, so Hone counts it: `platform_fee_returns` gets an entry with a negative amount and `failed_refund`. When Stripe does not give that entry, or gives it in another currency, what was returned is unknown: Hone sends nothing, keeps the payment unchecked and raises the critical alert `platform_fee_taken_back_unknown` once, until the operator closes it as below. A refund made elsewhere: the part Hone returned stays with the studio, and `platform_fee_return_differs` tells the operator. **A lost dispute after such a failure:** Stripe allows no more to be returned on the first fee than what is left of it. Hone returns that, records what the studio really has, and raises `platform_fee_return_differs` with the missing amount. The operator returns the rest by hand on the separate application fee in Stripe. No Stripe event tells Hone of it, but the studio's balance entry for it names the failed refund (seen in both sandboxes on 24 December 2026). The daily check asks for that entry for 540 days, and the owner's Check Stripe now in Books asks at once. Hone then records it as an entry with `returned_for`, up to what Stripe took back for that refund, so the statement, the QuickBooks and payments files, Admin and Books show the same amount. Stripe also refuses another refund of that charge to the same card, so the studio pays the client another way. |
| One cent of difference | Stripe's figure is the record. Hone's own calculation is used only for the part Hone sends itself. A complete refund always returns the whole fee. |
| A lost dispute | Stripe does not return the fee, whatever the outcome (seen in both sandboxes on 24 December 2026). When a dispute is decided against the studio, Hone returns the same share of its fee as the share of the payment that was lost, once for each dispute, and never more than the fee together with what refunds returned. The rule has no switch: it applies to every payment that carried a fee. Nothing is returned while the dispute is open, after a won one, or for an inquiry. The signed event `charge.dispute.closed` starts it, and `charge.dispute.created` when Stripe opens a dispute as already lost. The daily check asks each account that has a payment with a fee for its disputes of the last 18 months, so a lost one whose event never came is found too. A payment without a fee costs no Stripe read. |
| A dispute that is lost and then not lost any more | Stripe allows it, rarely. The studio keeps what Hone returned, nothing is taken back, and the critical alert `platform_fee_dispute_no_longer_lost` tells the operator once. |
| The disputed money and Stripe's dispute fee | Separate from Hone's fee. Hone's statement does not take them off, and says so on a statement with a fee returned for a dispute. |
| A studio with an exemption | An operator records it on the studio's page in Admin with a reason, the person and the time (`studio_platform_fee_exemptions`, append-only). The studio takes card payments without the fee, in Canada and the US, whether the switch is on or off, and is not shown it. Nothing can be prepared, accepted or enabled for it, and the claim checks it in its own transaction. Recording one stops a running fee at once; payments already claimed keep theirs. Ending one starts nothing: the fee has to be prepared, announced and accepted again. Until then the rows "Fee not enabled" apply. A Canadian studio that already takes card payments needs no exemption to go on as today. |
| Another agreed rate | Not built. The database can store a lower rate for one studio, up to 0.5%, but the application shows and accepts 0.5% only. |
| Reconciliation | The daily `stuck-fee-sweep` compares every new fee with Stripe's application fee, 100 in a run, the longest untried first, so a payment that never settles cannot keep newer ones out. Until then, and after each refund until it is settled, what was returned is unknown: the statement and Admin say so, and the files leave the cell blank with a note. The lost disputes are asked for at the same time, the longest unasked account first, so a run that is cut off goes on there. A difference raises a critical operator alert and changes nothing. In Books, where it is used, the owner's Check Stripe now and the accountant's export start the same comparison for that one studio at once. |
| Who sees it | The studio owner: Settings, Payments, the financial statement, and the QuickBooks and accountant files. Never the client, and never the dashboard. |
| Hone's own subscriptions | No fee. They are not Connect charges. |

**Switching it on for one studio** (operator, a separate approval for each step):

1. The owner of Hone approves the wording. `PLATFORM_FEE_WORDING_VERSION` in `lib/billing/platform-fee-copy.ts` gets its final name in the same change. While its name starts with `draft`, the database refuses to prepare or enable any studio with it (`refused_draft_wording`).
2. Three steps in this order. Migration 0597 is applied. Then the exemptions that were agreed are recorded, as `service_role` or in the Supabase SQL editor: `select public.set_studio_platform_fee_exemption('<studio>', true, '<who>', '<which agreement>');` It answers `ok`. Only then the application is deployed, because from that moment it refuses the live card payments of a US studio without a recorded exemption, also while `HONE_PLATFORM_FEE` is unset. `scripts/ops/platform-fee-refusal-stop.sql` must answer `GO` right before the deployment (`docs/billing/ACTIVATION-RUNBOOK.md`). Every studio still has no fee. A later exemption is recorded in Admin on the studio's page.
3. Set `HONE_PLATFORM_FEE=on` and redeploy. Still nobody pays: no studio is prepared. From now on a Canadian studio that never took a card payment cannot take its first one before steps 4, 6 and 7, so prepare those studios on the same day.
A studio that never took a live card payment needs no operator after migration `0666`: its owner ticks the box and accepts in Settings, Payments, and the fee is on (`open_studio_platform_fee`). That starts only when `PLATFORM_FEE_WORDING_VERSION` is a final name: never `draft...`, and on the live site never `test-site...`. Two kinds of studio without a card payment for a treatment still need an operator: a US studio whose only live card payment was a no-show or late cancellation fee (it counts as having taken one, so it is prepared and told 30 days before), and a new studio that was prepared with an older wording version (prepare it again with the current one). Steps 4 to 7 are for the other studios, and to stop a fee or change its rate.
4. Prepare the studio, as `service_role`: `select public.set_studio_platform_fee('<studio>', false, 50, '<who>', '<why>', '<approval reference>', '<wording version>');` The fee is now shown to the studio owner in Settings, Payments. A US studio, and a Canadian one that never took a card payment, must accept before Stripe onboarding opens. A Canadian studio that already takes card payments is never blocked.
5. A studio that already took a card payment through Hone: tell every active owner, as the proposed Terms promise. With migration `0669` do steps 4 and 5 in Admin, on the studio's page, under Hone platform fee: read the email, send it to the owners, and some minutes later press "Check delivery and record the day". It works only while `HONE_PLATFORM_FEE` is on. It prepares the fee, saves the day of the emails and switches nothing on. It saves no day while an email is on its way; one that bounced can be sent again. If Hone cannot read the delivery, or an email has no clear answer, look it up at the email provider. An email shown as Unknown never counts, also when you say that you looked: record the day by hand, as below. By hand, also without `0669`: email the owners, then record the day with the same command and an eighth value, the date: `..., '<wording version>', '<YYYY-MM-DD>');` It cannot be enabled before 30 whole days have passed since that day, so on the 31st day after it (`refused_notice`). Another rate or wording starts again: the old day is dropped, and the owner must be told and must accept again. A new studio needs only the acceptance.
6. The studio owner accepts the fee in Settings, Payments. That switches nothing on.
7. Switch it on: the same command with `true`. It answers `refused_exempt`, `refused_not_prepared`, `refused_not_accepted`, `refused_notice`, `refused_draft_wording` or `refused_region` (no recorded country and currency that agree) when a condition is missing. Every change is kept in `studio_platform_fee_audit`. Enable a studio only while `HONE_PLATFORM_FEE` is on. If a new Canadian studio was enabled while it was off and has taken treatment payments since, its payments go on without a fee until its owner was told 30 days before: record the day with the same command, `true` and the date. These studios have `enabled` and no `fee_started_at` in `studio_platform_fee_settings`.
8. After the first live payment: the attempt's `platform_fee_cents` equals the application fee at Stripe, and `platform_fee_checked_at` is set after the next daily check.

To stop one studio, as `service_role`, with `null` in the place of the rate: `select public.set_studio_platform_fee('<studio>', false, null, '<who>', '<why>');` Never write a rate here: `false` with a rate prepares a fee that is not on, keeps no stop, and the owner can then still switch it on. It answers `ok` when the fee was on and `unchanged` when it was not; since migration `0666` the stop is kept in both cases, and after it only an operator can switch the fee on, never the owner alone. Read it back: `select actor, reason, stopped_at from public.studio_platform_fee_stops where studio_id = '<studio>' order by stopped_at desc limit 1;` No row means no stop. To stop all: unset `HONE_PLATFORM_FEE` and redeploy. While the old and the new deployment overlap for some seconds, two presses on one payment still send one fee, the stored one: a press that finds the payment claimed after it read it reads the stored fee again, and sends nothing if it cannot. New live US payments are then refused, not taken without the fee; Canadian payments go on without it. After `false` for one Canadian studio that took a card payment before, its payments also go on without the fee. Refunds of payments that carried a fee still return it. Do not roll the application back to a version without this code while a studio has payments that carried a fee: that version takes no fee and returns none on a refund.

**Closing a payment that stays unknown** (alert `platform_fee_taken_back_unknown`, operator, a separate approval because it writes to production). In Stripe, on the studio's own account, find the refund named in the alert and the balance entry of its failure, and read how much application fee it shows. Then, as `service_role`: `select public.record_platform_fee_state('<attempt_id of the alert>', '<the payment's application fee, fee_...>', <platform_fee_cents of the payment>, '[{"id":"operator:<re_...>","amount":-<cents taken back>,"created":<time of the failure, Unix seconds>,"failed_refund":"<re_...>"}]');` Use `0` when nothing was taken back. It answers `ok`, and the payment shows a known figure at once. The daily check and a later lost dispute use this entry and never count that refund again. `returns_conflict` means the returned part itself is not on record yet: put it in the same list first, as `{"id":"fr_...","amount":<cents>,"created":<Unix seconds>}` from the application fee's refunds. Entries are never changed or removed, and each failed refund has one: the same amount again changes nothing, another amount is refused. So read the figure twice.

Both connected-account webhook endpoints must also send `charge.dispute.closed` before the first studio is switched on: `/api/stripe/webhook` (the Canadian platform) and `/api/stripe/webhook-us` (the US platform). `charge.dispute.created` is already on the list of events. Without the closed event, a lost dispute is settled by the next daily check instead. A restricted Stripe key also needs to read disputes, balance transactions and application fees and to write application fee refunds.

**Open with Stripe:** which Stripe account and which company structure is right for Canadian payments. The calculation, the database and the screens do not depend on it. What does: which platform account receives the Canadian application fees, whether it may collect them, tax on Hone's fee, and the name in the wording. No Canadian studio is switched on before that is answered.

The posture below is the v1 decision. It still describes every studio whose fee is not enabled.

From PR #168 audit: `studio_payment_settings.stripe_application_fee_bps = null` for both pilot studios. The migration 0032 invariant is that the application MUST NOT pass `application_fee_amount` on PaymentIntent creation; the RPC + the runtime code both enforce zero.

Posture for v1:

- Studio is the merchant of record.
- Stripe pays out 100% of the captured amount (less Stripe's own processing fees) to the studio's connected account.
- Hone takes nothing per transaction.
- Hone bills its own subscription / platform fee out of band, not through Stripe's `application_fee_amount` field.

This is a deliberate business choice, not a default. If Sam decides Hone should take a per-transaction cut later, that is its own PR with its own decision log and requires Chloe + the studio to consent on the connect-onboarding side (Stripe shows the application fee on the studio's payouts dashboard). Do not silently set `stripe_application_fee_bps`.

### 12.8 Tax handling decision

**Decision: practitioner enters the all-in / gross amount; Hone does not calculate tax in v1.**

The session payment helper records the amount charged. The studio remains responsible for tax pricing, tax remittance, and tax line items on receipts. This is consistent with the "no more cash" framing -- the studio was already collecting cash gross of tax and remitting separately; the live charge path matches that.

Hone does NOT in v1:

- Calculate GST / HST / PST.
- Render tax lines on receipts.
- Track a separate tax_cents field.
- Issue tax invoices.

A future PR can layer Stripe Tax on top if Chloe (or a future studio) needs automated tax handling. That is a separate product, requires per-jurisdiction configuration, and is out of v1 scope.

### 12.9 Paid status derivation

**Decision: paid status is DERIVED from successful charge attempt rows. No separate `appointments.paid` or `sessions.paid` boolean.**

Why:

- A boolean dual-writes with the actual evidence (the charge attempt row + Stripe PaymentIntent state). Dual writes drift; the boolean would be wrong every time a webhook is delayed, a charge is refunded, or a manual fee is reconciled.
- The charge attempt row carries the full audit trail (idempotency key, Stripe PI id, charged_at, failure_code, refund history) that a boolean does not.
- The portal Forms and records surface (PR #159) already reads signatures directly without joining templates; the same pattern applies: read the charge attempts row directly.

The "paid" UI badge on the appointment detail page (future PR) reads the existence of a `status='succeeded'` charge attempt for the appointment_id + reason='session_payment' pair. If a refund lands later, the refund row recolors the badge to "refunded" without flipping any boolean.

`sessions.price_paid_cents` (migration 0003) is a separate historical field that exists for record-keeping (what the client paid for this session, regardless of whether Hone moved the money or it was paid in cash). It is NOT the source of truth for "did Hone charge this?" -- the charge attempt row is.

### 12.10 Merchant of record and statement descriptor

**Decision: the studio's connected account is the merchant of record.**

On the client's credit-card statement and on the Stripe-issued receipt, the merchant name shown is the studio (Willow Electrolysis), not Hone. This matches the standard Stripe Express + Connect platform pattern and avoids any client confusion about who they paid.

The statement descriptor on the PaymentIntent (the short label that shows on the bank statement) should identify the studio. The session payment PR will set `statement_descriptor_suffix` from the studio's configured short name; Stripe combines this with the connected account's base descriptor at posting time. Hone's name does not appear on the client's statement.

The implications:

- A dispute (chargeback) is filed against the studio's connected account. The studio is the responder.
- The studio's tax / business registration is what the receipt carries.
- Where Hone takes an application fee (§12.7, studios with an enabled fee), that shows on the studio's Stripe payouts dashboard, not on the client's receipt.

### 12.11 Risk separation: session payments vs cancellation / no-show fees

The three charge reasons have different dispute risk profiles. Enable them in order:

| Reason | Dispute risk | Why | Enable when |
|---|---|---|---|
| `session_payment` | Lower | Client received a service. The chair-time is the evidence. | First. Easier to defend, easier to recover from a mistaken charge. |
| `late_cancellation_fee` | Higher | Client did not receive a service. Defense depends on (a) signed policy acknowledgement, (b) explicit timing classification. | After session_payment is proven in live mode. |
| `no_show_fee` | Highest | Client did not receive a service, AND the studio cannot prove the client was reachable. Defense depends on the same evidence plus reminder delivery records. | Last. Only after no-show evidence collection is hardened. |

This ordering means **PR #181 (the future session payment build) can ship before the late_cancellation_fee and no_show_fee paths flip to live**. The manual fee CHECK constraint (migration 0065) keeps cancellation+no_show in test mode independently of session_payment. The DB CHECK relaxation PR (#177 in the original sequence) becomes a per-reason decision, not a single switch.

### 12.12 Future schema sketch (informational; defer to schema PR)

The next schema PR (estimated `0073_session_payment_charge_attempts.sql`, confirmed against `supabase/migrations/` at build time) has two viable shapes. PR #169 does not pick a winner; the schema PR's audit will. Both are documented here so the trade-off is searchable.

**Option A: separate `session_payment_charge_attempts` table.**

```sql
create table public.session_payment_charge_attempts (
  id                                uuid primary key default gen_random_uuid(),
  studio_id                         uuid not null references public.studios(id) on delete cascade,
  session_id                        uuid not null references public.sessions(id) on delete restrict,
  appointment_id                    uuid not null references public.appointments(id) on delete restrict,
  client_id                         uuid not null references public.clients(id) on delete restrict,
  confirmed_by_practitioner_id      uuid not null references public.practitioners(id) on delete restrict,
  amount_cents                      integer not null check (amount_cents > 0 and amount_cents <= 10_000_00),
  currency                          text not null default 'cad' check (currency in ('cad')),
  status                            text not null default 'ready'
                                      check (status in ('ready','pending_stripe','succeeded','failed','cancelled','needs_manual_review')),
  client_payment_method_id          uuid not null references public.client_payment_methods(id) on delete restrict,
  service_charge_authorization_signature_id uuid not null references public.client_consent_signatures(id) on delete restrict,
  stripe_account_id                 text not null,
  stripe_livemode                   boolean not null default false check (stripe_livemode = false),
  stripe_payment_intent_id          text,
  stripe_charge_id                  text,
  stripe_idempotency_key            text,
  charged_at                        timestamptz,
  failed_at                         timestamptz,
  failure_code                      text,
  failure_message_safe              text,
  cancelled_at                      timestamptz,
  cancelled_by_practitioner_id      uuid references public.practitioners(id) on delete set null,
  internal_note                     text not null,
  created_at                        timestamptz not null default now(),
  updated_at                        timestamptz not null default now()
);
```

Pros: each reason owns its own table; the eligibility helper for each reason has no nullable-field branching; the manual_fee_charge_attempts schema and constraints stay frozen (lower regression risk on the proven test-mode path).

Cons: two tables to keep in sync structurally (constraint shapes, RLS, ops_alert events); two CHECK constraints to relax independently when going live.

**Option B: unified `payment_charge_attempts` table.**

Generalize `manual_fee_charge_attempts` to `payment_charge_attempts` with:

- `charge_reason text not null check (charge_reason in ('session_payment','late_cancellation_fee','no_show_fee'))`
- `session_id uuid` (nullable; required only when reason='session_payment')
- `appointment_policy_acknowledgement_id uuid` (nullable; required only when reason in ('late_cancellation_fee','no_show_fee'))
- `service_charge_authorization_signature_id uuid` (nullable; required only when reason='session_payment')
- Two partial CHECKs enforcing the nullability rules above.

Pros: one charge primitive code path with a single result table; one CHECK constraint to relax when going live.

Cons: migration is heavier (rename existing table, drop+re-add CHECKs, update RLS policies, update every reference); schema has nullable fields that are required-given-context (CHECK enforces but the type system does not).

**Recommendation (informational, not binding):** prefer Option B (unified table). The argument in §12.3 for a single charge primitive carries through to the data model. The nullable-with-CHECK pattern is already used elsewhere in the schema (PR #167's `is_live` CHECK, PR #156's `appointment_id` nullable FK). A single CHECK + a single set of indexes + a single set of ops_alerts is easier to reason about than two.

But the trade-off depends on how tight the rename migration can be. The schema PR's audit will decide.

### 12.13 Updated MVP sequence

The §11 sequence stays valid for the cancellation + no-show fee track. Session payments add their own track, parallel to (not replacing) it. Both tracks share the live-mode-enablement gate (§8).

| New PR | Track | Depends on | Description |
|---|---|---|---|
| PR #169 (this PR) | Both | -- | Product model + go/no-go reorganization; docs + guardrails only. |
| PR #170 | Both | -- | Legal review of card_authorization template body (was "PR #169" in the original §11; renumbered after this PR consumed the slot). The body must cover all three charge reasons or each reason gets its own template (see §12.6). |
| PR #171 | Both | PR #170 | Remove "Test mode only" UI copy from the 7 known locations; add a conditional dormancy disclaimer that reads `STRIPE_ALLOW_LIVE_MODE`. |
| PR #172 | Both | -- | Receipt email path. Required before live charges of any reason because the client must see what they were charged for. |
| PR #173 | Both | -- | Refund code path + practitioner UI button. Required before live charges of any reason because mistakes happen. |
| PR #174 | Cancel/no-show | -- | Cancellation / no-show policy alignment (only if Chloe's real policy is window-based). |
| PR #175 | Both | PR #172, PR #173 | Charge-path test coverage. |
| PR #176 | Both | PR #172 | Operator runbook + rollback plan. |
| PR #177 | Both | -- | `payment_intent.*` + `charge.refunded` + `charge.dispute.*` webhook handlers. |
| PR #178 | Both | PR #170-PR #177 | Cancel + no-show DB CHECK relax (was "PR #177" in the original §11). |
| **Session payment track** | | | |
| PR #179 | session_payment | -- | Add `service_charge_authorization` to `consent_form_templates.form_type` CHECK constraint; new template authored per studio. |
| PR #180 | session_payment | PR #179 | Schema migration: `session_payment_charge_attempts` (Option A) or `payment_charge_attempts` rename (Option B). Schema-PR audit picks the shape. |
| PR #181 | session_payment | PR #180 | Session payment eligibility helper + `runSessionPaymentCharge` calling the shared charge primitive; "Charge session" UI on appointment + session detail pages; test-mode only. |
| PR #182 | session_payment | PR #181 | Add the "Mark complete" button to the appointment detail page (today removed per a previous review; needs to come back paired with the session payment flow so the practitioner has a single "finish + charge" path). |
| PR #183 | session_payment | PR #181, PR #182 | Session payment DB CHECK relax (mirror of PR #178 for the session payment table). |
| Operator | -- | -- | `stripe_payouts_enabled=true` via Stripe dashboard; `stripe_application_fee_bps` decision (0% per §12.7); live key rotation. |

Sequence rule: session_payment can flip to live ONLY after PR #170 to PR #173 + PR #175 to PR #177 + PR #179 to PR #183 + the operator-side Stripe work. Cancellation + no-show fees flip to live independently after PR #170 to PR #178 + the operator work. Each reason has its own DB CHECK relax PR (PR #178 for cancel/no-show, PR #183 for session_payment) so live-enablement is per-reason, not all-or-nothing.

### 12.14 Readiness conclusion update

**[HISTORICAL — 2026-06-10]** The §1 conclusion stood at that date: **NOT READY FOR LIVE PAYMENTS** for any reason. *(Superseded — see the VERIFIED PAYMENT POSTURE table at the top of this document; live session payments are enabled for approved studios and production-exercised.)*

Refined:

- **Ready to BUILD the session payment infrastructure?** Yes. The audit found no architectural blocker: the SetupIntent is correctly off-session, the manual fee pattern is generalizable, the schema sketch is clear. PR #179 - #183 can ship sequentially.
- **Ready to FLIP session_payment to live?** No. Same blockers as the cancellation track (legal review, receipt path, refund path, test coverage, runbook, webhook handlers) plus the session payment track's own work (new consent template, new attempts table, charge UI).
- **Ready to FLIP late_cancellation_fee or no_show_fee to live?** No. Plus higher dispute risk per §12.11 means these two should follow session_payment, not lead.

### 12.15 What this PR does not do

PR #169 is docs + guardrails ONLY. Nothing in this PR:

- Enables live payments. The three dormancy guards from §3 are unchanged.
- Creates or modifies any database table, RLS policy, RPC, or index. No new migration. The latest migration in tree is still `0072_consent_templates_is_live.sql` from PR #167.
- Modifies any Stripe key, secret, env var, webhook secret, or Vercel configuration.
- Adds or removes any `paymentIntents.create` call site. Still exactly one; since PR #196 unification (and PR #218's removal of the dead legacy executor `lib/billing/manual-fee-charge.ts`) it lives in `lib/billing/session-payment-charge.ts`.
- Adds or removes any `refunds.create` call site. Still zero.
- Changes webhook handler behavior. Still ignores everything except `setup_intent.*` and account/capability.
- Changes manual fee charge logic. Still `runManualFeeCharge` with live-mode early return.
- Changes UI copy. The 7 "Test mode only" strings remain; PR #171 will remove them.
- Changes the card authorization consent template. Body still says `"test"` in production; PR #170 covers the legal review.
- Adds any SMS or email behavior.
- Changes `STRIPE_ALLOW_LIVE_MODE` default. Still unset / `false`.

The Stripe gates remain intact. The only artifacts of this PR are the new section above plus the guardrail tests that pin the section's claims.

---

## 17. Payment reconciliation + controlled live-payment readiness runbook (PR #282)

> **This section is the authoritative, post-#281 reconciliation + controlled-enablement runbook.** It supersedes the §7 stub (kept above for history; §7.1/§7.2 references corrected for the `payment_charge_attempts` ledger). **PR #282 adds readiness + reconciliation only — it is NOT live-payment enablement.** Controlled live-payment enablement remains a **separate, explicit, owner-approved future step**.

### 17.1 Current status

- **UPDATE (2026-07-05, post-live-proof): production is now LIVE-CAPABLE and live billing has been PROVEN on a controlled test studio** (two live charges + live receipts + a full live refund, reconciled via the live webhook; prod DB migration max = 0112; payment mode isolation + state-driven messaging landed in PRs #332–#339). `STRIPE_ALLOW_LIVE_MODE=true` with an `sk_live_` key is set in Vercel Production. **Willow still requires her own live onboarding + supervised first charge; public booking card collection is off; manual fees remain a supervised hold.** See the **"Current production state (post-live-proof)"** callout under §17.13 for the authoritative current-state summary. The two bullets immediately below are the **historical** pre-flip snapshot (2026-07-02), kept for the enablement record.
- **(historical — 2026-07-02) Enablement-sequence progress: live payments remain DISABLED, but the codebase is now DB-, runtime-, and copy-ready.** Completed: **PR A / #322** — migration `0101` (live-payment DB readiness), **merged AND applied to production** (prod migration max = `0101`); **PR B / #323** — runtime/webhook/receipt guards relaxed to the **env-gated model** (`inferStripeLivemode()`), so the money paths are **live-CAPABLE but inert** while the env is test; the safety-lock (`live-mode-disabled`/`-blockers`/`-gate-prep`) was **repointed** to assert the env-gated model; **copy fast-follow / #324** — internal practitioner/fee-card + settings copy neutralized so nothing reads false in live. Live is off **solely because the env is test** (`STRIPE_ALLOW_LIVE_MODE` unset, `sk_test_`). **The finalized operator runbook for the actual env flip + first live charge is [§17.14](#1714-controlled-live-payment-env-flip--first-live-charge--operator-runbook-pr-c) — that is the authoritative "how to turn it on" procedure; §17.12 remains the code-side prep ledger.**
- **(historical — 2026-07-02) Live payments were DISABLED at the time of this snapshot.** `STRIPE_ALLOW_LIVE_MODE` was unset / `false` in production; the env/key gate (`lib/stripe/server.ts`) rejects an `sk_live_` key unless the flag is `"true"`; the Stripe gates pass (15 PASS). *(Superseded by the 2026-07-05 UPDATE above — production is now live-capable.)* **The ordered, consolidated "how to turn it on" checklist is [§17.12](#1712-controlled-enablement-sequence--the-ordered-checklist-pr-297-prep-only) (PR #297) + the finalized [§17.14](#1714-controlled-live-payment-env-flip--first-live-charge--operator-runbook-pr-c) runbook — flipping the env flag alone is NOT enough.** A CI safety-lock (`tests/lib/billing/live-mode-disabled.test.ts`, PR #297, repointed in #323) fails if any dormancy gate is relaxed without a deliberate change.
- **PR #281 (payment success persistence) is COMPLETE and authoritative.** A normal `succeeded` outcome now requires **Stripe success AND a proven Hone ledger write**. If Stripe succeeds but Hone cannot persist the success (DB error or zero-row update), the charge path returns `needs_manual_review` (never a clean success) and a **critical** ops alert fires (`session_payment_succeeded_write_failed` / `session_payment_succeeded_write_zero_rows`). See docs/06 §4d.
- **PR #310 (payment FAILURE persistence) makes the failed-outcome path symmetric.** If Stripe returns a **failed/non-success** outcome and Hone cannot persist the local `failed` state, the DB-error branch now fires a **critical** `session_payment_failed_write_failed` (previously stderr-only, no alert) and the zero-row branch is **promoted warning → critical** `session_payment_failed_write_zero_rows` — so failure-persistence failures are now as observable as success-persistence failures and surface in the critical `/admin/payments/manual-review` queue (existing `session_payment_` prefix). Alerting/observability only — no payment behavior change, no new Stripe calls, no migration. See docs/06 §4d.
- **Webhook reconciliation remains the eventual-consistency backstop.** The `payment_intent.succeeded` handler (`lib/billing/payment-webhook-reconciliation.ts`, PR #179) reconciles a `ready|pending_stripe` row to `succeeded`, so a transient #281 DB-error split self-heals even though the synchronous result was honestly indeterminate.
- **Operators already have full visibility** via the admin **Ops alerts** page (`/admin/ops-alerts`): unresolved-critical-first, with event, message, PaymentIntent id, and redacted details; critical alerts also email `OPS_ALERT_EMAILS`. No new dashboard is required for reconciliation. **(PR #291) `OPS_ALERT_EMAILS` is now REQUIRED in production** — the env gate (`scripts/check-production-env-gates.mjs`, wired into `npm run build`) fails the production build if it does not list ≥1 recipient, so the proactive critical-alert email channel cannot silently ship disabled before live payments. The payment manual-review queue (PR #290) remains the read-only in-app surface; this gate is delivery-config verification only (no runtime/payment change, live payments remain disabled).

### 17.2 Required gates before any live-mode change

Every line must hold (most are CI-enforced):

- [ ] Stripe gates pass — **one** `paymentIntents.create`, **one** `refunds.create`, **zero** `charges.create`, **zero** `checkout.sessions` (`npm run check:stripe-gates`).
- [ ] Local success persistence is authoritative (PR #281 — `tests/lib/billing/payment-success-persistence.test.ts`).
- [ ] Webhook **signature verification** confirmed — `constructEvent` over the raw body with `STRIPE_WEBHOOK_SECRET`; `400 "Invalid signature."` on any failure (`app/api/stripe/webhook/route.ts`).
- [ ] Webhook **replay procedure** documented (§17.6).
- [ ] **Refund path** documented and test-verified (`lib/billing/payment-refund.ts`; refund is owner-only, reason-agnostic, idempotent, manual-review on persist failure). **Owner-only is defense-in-depth as of PR #296: enforced in BOTH action callers AND re-checked inside the helper (actor `practitioners.role`, scoped to the studio) before the claim + `refunds.create`; denied non-owner attempts are safe-ID logged.**
- [ ] **Manual-review handling** documented (§17.4 / §17.5).
- [ ] **Reconciliation checks** return clean (§17.7 read-only SQL).
- [ ] **Rollback plan** documented (§17.8).
- [ ] Owner business approval recorded; Willow live Stripe account onboarded + payouts enabled; legal/accounting review of card-authorization wording, statement descriptor, and tax/HST complete (the open §5 / docs/18 blockers).

### 17.3 Forbidden actions without explicit owner approval

Do **NOT**, as part of readiness work, do any of the following — each is a separate, owner-approved live-enablement decision:

- Set `STRIPE_ALLOW_LIVE_MODE=true` (in any environment).
- Add or rotate to live Stripe keys (`sk_live_*` / live `whsec_*` / live publishable key).
- Run a live charge or any live payment flow.
- Enable card-required / card-on-file-mandatory flows broadly.
- Onboard a studio to live mode (`studio_payment_settings.stripe_livemode=true`).

### 17.4 Before the first controlled live payment

- Confirm the **business decision / owner approval** is recorded.
- Confirm the **test-mode payment flow** works end-to-end (prepare → charge → receipt → refund) — docs/12 payment smoke chain.
- Confirm the **refund flow** works in test mode.
- Confirm **webhook delivery** is live-endpoint-configured in the Stripe dashboard, and the **replay procedure** (§17.6) is understood.
- Confirm the **connected account** state (Willow): onboarded, `charges_enabled`, `payouts_enabled`.
- Confirm the **manual-review procedure** (§17.5).
- Confirm the **reconciliation checks** (§17.7) return clean (zero stuck/mismatched rows, zero unresolved payment criticals).
- Confirm the **rollback procedure** (§17.8) is ready.

### 17.5 During the first controlled live payment

- **One studio only.** **One operator** watching production logs + the Ops alerts page. **One small controlled payment.**
- Verify the **Stripe dashboard** shows the PaymentIntent `succeeded`.
- Verify the **Hone payment ledger** row: `payment_charge_attempts.status='succeeded'`, PI id + charge id + `charged_at` stamped.
- Verify the **webhook event** was received + processed (`stripe_events`).
- Verify **no critical ops alert** fired (especially the #281 `session_payment_succeeded_write_*` pair).
- Verify the **refund path** if appropriate — in a sandbox/test context, not necessarily a real refund.
- **Stop immediately on any mismatch** and execute the rollback (§17.8).

### 17.6 Webhook replay / reconciliation procedure

- Events are claimed idempotently via `claim_stripe_event` and recorded in `public.stripe_events` with a `payload_summary` + processed state.
- To replay: re-send the event from the **Stripe dashboard** (Developers → Webhooks → event → Resend) or via the Stripe CLI. The handler is idempotent — a re-delivered, already-processed event is a no-op; a previously-unmatched event re-runs the matcher.
- A `payment_intent.succeeded` with no matching local row raises `payment_intent_succeeded_no_match` (warning); a terminal-state mismatch raises a **critical** alert — both visible on the Ops alerts page. Reconcile the named PaymentIntent against the ledger before any retry.

### 17.7 Read-only reconciliation checks (SELECT-only)

All snippets are **read-only** (`SELECT` only — no `INSERT`/`UPDATE`/`DELETE`/`DROP`/`ALTER`). Run them in the Supabase SQL editor (read-only role) or any read replica. They never call Stripe. Run these before/after a controlled live payment and on a schedule once live.

```sql
-- (1) Payment attempts stuck in pending_stripe too long (> 60 min).
-- The synchronous reconcile window is 60 min; the webhook is the backstop.
-- A non-empty result means a charge may be unreconciled — investigate before retry.
select id, studio_id, charge_reason, amount_cents, stripe_payment_intent_id, updated_at
from public.payment_charge_attempts
where status = 'pending_stripe'
  and updated_at < now() - interval '60 minutes'
order by updated_at asc;
```

```sql
-- (2) Stripe PaymentIntent present but the local row is NOT succeeded.
-- Catches a #281-style "Stripe moved money but Hone did not persist success"
-- split (row left in pending_stripe with a stamped/known PI). Cross-check each
-- PI id against the Stripe dashboard.
select id, studio_id, charge_reason, status, stripe_payment_intent_id, stripe_status, charged_at, updated_at
from public.payment_charge_attempts
where stripe_payment_intent_id is not null
  and status <> 'succeeded'
  and status <> 'failed'
order by updated_at asc;
```

```sql
-- (3) The PR #281 critical success-persistence alerts (UNRESOLVED).
-- Any row here = Stripe succeeded but Hone could not persist; reconcile the
-- attempt_id / PaymentIntent before it is retried.
select created_at, event, severity, stripe_payment_intent_id, message, safe_details
from public.ops_alerts
where event in ('session_payment_succeeded_write_failed',
                'session_payment_succeeded_write_zero_rows')
  and resolved_at is null
order by created_at desc;
```

```sql
-- (4) Refund-review / refund write-failure alerts (UNRESOLVED).
select created_at, event, severity, stripe_payment_intent_id, message
from public.ops_alerts
where event like 'payment_refund_%'
  and severity in ('warning', 'critical')
  and resolved_at is null
order by created_at desc;
```

```sql
-- (5) Unprocessed / unmapped Stripe webhook events (recent).
-- A claimed-but-not-processed event, or a succeeded event that matched no
-- local row (see the no_match ops alert in (6)), needs operator reconciliation.
select event_id, type, livemode, processed_at, claimed_at, created_at
from public.stripe_events
where processed_at is null
  and created_at > now() - interval '7 days'
order by created_at desc;
```

```sql
-- (6) Recent payment/Stripe critical ops alerts (last 7 days), unresolved first.
-- The operator's single sweep for anything money-related that needs a human.
select created_at, event, severity, stripe_event_id, stripe_payment_intent_id, message, resolved_at
from public.ops_alerts
where severity = 'critical'
  and (event like 'session_payment_%'
       or event like 'payment_intent_%'
       or event like 'payment_refund_%'
       or event like 'charge_%'
       or event like 'stripe_webhook_%')
  and created_at > now() - interval '7 days'
order by (resolved_at is null) desc, created_at desc;
```

### 17.8 Rollback plan

If anything looks wrong at any point during or after a controlled live payment:

1. **Disable the live-mode env flag** — set `STRIPE_ALLOW_LIVE_MODE` to unset / `false` in Vercel production (re-arms the key gate — `sk_live_` is rejected immediately).
2. **Revert / pause live Stripe key usage** — rotate back to `sk_test_*` if a live key was added; the key gate then refuses live mode regardless of the flag.
3. **Pause the charging path if needed** — stop new charges (e.g. revert the enabling deploy) until reconciled.
4. **Inspect ops alerts** — the admin Ops alerts page + the §17.7 queries; resolve or escalate every payment critical.
5. **Inspect the Stripe dashboard** — confirm the true state of each PaymentIntent / charge / refund.
6. **Document the outcome** — what happened, what was reconciled, and the go/no-go for the next attempt.

### 17.9 After the first controlled live payment

- Run the §17.7 reconciliation checks — expect all clean.
- Sample production logs — expect no payment errors / 5xx.
- Confirm no unresolved payment ops alert.
- Document the outcome.
- **Do not broaden** (more studios / larger amounts / card-required flows) until repeated clean controlled runs.

### 17.10 What PR #282 does NOT do

- Does NOT enable live payments, set `STRIPE_ALLOW_LIVE_MODE=true`, add live Stripe keys, run live charges, or start controlled live-payment enablement.
- Does NOT change any charge / refund / webhook runtime behavior.
- Does NOT add a migration, a new DB table/column/RLS/RPC, or a new admin UI.
- Does NOT add an executable script that connects to production. The reconciliation checks are read-only SQL snippets the operator runs deliberately.

The only artifacts of PR #282 are this section + the documentation updates + the guardrail test (`tests/docs/payment-reconciliation-readiness.test.ts`) that pins these claims. **[HISTORICAL — as of PR #290, 2026-06-30] Live payments remain disabled; controlled live-payment enablement has not started.** *(Superseded: enablement completed; live session payments are in use for approved studios — see the VERIFIED PAYMENT POSTURE table at the top of this document.)*

### 17.11 Manual-review queue surface (PR #290)

The §17.7 read-only reconciliation checks now have an **in-app, admin-only, read-only surface**: `/admin/payments/manual-review` (PR #290). It renders exactly two of the §17.7 checks for the operator without needing the Supabase SQL editor:

- **Stuck payment attempts** — `payment_charge_attempts` where `status='pending_stripe'` and `updated_at < now()-60min` (query (1)).
- **Unresolved critical payment alerts** — `ops_alerts` where `severity='critical'`, `resolved_at IS NULL`, and the event is a payment manual-review event (queries (3)/(6), critical-only). Warning-level reconciliation alerts and card-on-file setup failures stay on the full `/admin/ops-alerts` list.

Access is the existing `ADMIN_EMAILS` / `isAdmin` operator gate (the `/admin` layout redirects non-admins; the page re-checks and `notFound()`s) and reads via the service-role client (so `studio_id`-NULL alerts are visible). It displays only safe fields (studio name + ids, `client_id`/`session_id`/`appointment_id` **ids — no client names**, amount/currency, Hone status, `charge_reason`, `failure_code`, the non-secret PaymentIntent id, a live/test-mode flag, the alert event/severity, and the **redacted** alert message) plus the conservative next-step from this runbook.

**It is strictly READ-ONLY.** There is **no** resolve / retry / refund / repair action on this page — resolution stays on `/admin/ops-alerts` (the queue links there), and any actual reconciliation follows §17 (review the PaymentIntent in Stripe, compare with the Hone attempt, do **not** retry/refund blindly). No Stripe API call, no payment-attempt mutation, no migration. **[HISTORICAL — as of PR #297] Live payments remain disabled; controlled live-payment enablement has not started.** *(Superseded — the sequence in this very section was subsequently executed; live session payments are enabled for approved studios.)* Pinned by `tests/app/admin/payment-manual-review.test.ts`.

### 17.12 Controlled enablement sequence — the ordered checklist (PR #297, prep only)

**This subsection is the single source of truth for HOW live payments get turned on.** It consolidates what was previously scattered across §6 / §11 / §12.13 / §17. **PR #297 changes NOTHING operational — it documents the sequence and adds a CI safety-lock (`tests/lib/billing/live-mode-disabled.test.ts`) that fails if any gate below is relaxed without a deliberate, reviewed change.** Live payments remain **DISABLED** today.

**Flipping the env flag alone is NOT enough.** `STRIPE_ALLOW_LIVE_MODE=true` only re-arms the key gate; the **runtime dormancy guards, the DB CHECK, the claim-RPC mirror, and the webhook live-event ignore all independently keep live mode off** and must each be relaxed first, in their own deliberate PRs. The env flip is the **LAST** step.

Already SHIPPED backstops (do not re-do): payment success persistence + `needs_manual_review` (**PR #281**); read-only payment manual-review queue `/admin/payments/manual-review` (**PR #290**); `OPS_ALERT_EMAILS` **required in production** so critical alerts email operators (**PR #291**); refunds **owner-only**, hardened with a helper-level re-check (**PR #201 + #296**).

**Enable in this exact order — each numbered step is its own reviewed change; do not reorder:**

1. **Business / legal go/no-go.** Receipt vs invoice + tax wording, refund + cancellation policy text, card-on-file authorization wording, statement descriptor, privacy/Terms updates, retention + dispute process — all reviewed and approved (legal/accounting). The PR #196 late-cancel smoke closed.
2. **Live Stripe account readiness.** The studio's **live** connected account: onboarding complete, `charges_enabled = true`, **`payouts_enabled = true`**, currency CAD, `application_fee_bps` decision made.
3. **Live webhook endpoint readiness.** A **live connected-account** webhook endpoint configured with `account.updated`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.created`, `setup_intent.succeeded`; its live `whsec_` captured.
4. **DB CHECK replacement** — ✅ **DONE in migration `0101` (PR #322 / PR A).** Dropped `payment_charge_attempts_livemode_false_check` (`check (stripe_livemode = false)`, migration 0073) and replaced it with the narrower structural `payment_charge_attempts_live_requires_account_check` (`check (stripe_livemode = false or stripe_account_id is not null)`) — a live row must carry a connected account; test-mode rows are unconstrained; `stripe_livemode` default stays `false`. Inert (runtime + env still block live charging; no live row is created). The legacy `manual_fee_charge_attempts_livemode_false_check` (0065) is deliberately untouched.
5. **Claim-RPC mirror relaxation** — ✅ **DONE in the same migration `0101` (PR #322).** `claim_session_payment_charge_attempt` (body from migration 0083) had its `if v_row.stripe_livemode <> false then return not_ready` block removed so it can claim live rows once they exist; every other guard (reason / status / authorization / PI-id / idempotency / conditional claim) and the `service_role`-only grant are unchanged.
6. **Charge runtime guard relaxation** — ✅ **DONE in PR #323.** `session-payment-charge.ts`: removed the `inferStripeLivemode() === true` early return; the row + card/settings/customer lineage guards now compare against `inferStripeLivemode()` (mode-consistency, not hardcoded false); prepare-insert writes `stripe_livemode: inferStripeLivemode()`; `hone_environment` metadata is dynamic.
7. **Refund runtime guard relaxation** — ✅ **DONE in PR #323.** `payment-refund.ts`: removed the env early return; the row guard + `.eq("stripe_livemode", livemode)` claim predicate + `hone_environment` metadata are env-gated.
8. **Receipt runtime / wording relaxation** — ✅ **DONE in PR #323 (guard) + ✅ WORDING LEGAL-APPROVED (2026-07-04).** `payment-receipt.ts`: the `stripe_livemode !== inferStripeLivemode()` guard makes the sender live-CAPABLE and passes the row's real mode to the template. The live receipt now carries the **lawyer-approved wording** (no tax-invoice claim, no refund promise, Hone not merchant of record, "Payment method: Card ending in {last4}"). No live receipt is sent while the env is test (no live row exists).

   **Copy status (updated 2026-07-02, internal-copy fast-follow):** the ~52 internal practitioner/fee-card "test charge"/"test-mode" labels (deferred from #323) are now NEUTRALIZED so they read correctly in live; the settings test-mode banner + #323 mode-gated portal copy remain the explicit while-live-off warning.

   **✅ LEGAL/ACCOUNTING COPY SIGN-OFF COMPLETE (2026-07-04):** the lawyer-approved live **receipt** wording (`lib/email/templates/payment-receipt.ts` live branch), the client-facing **card-on-file authorization** wording, and the **replace-card** wording (`app/portal/PortalCardOnFileCard.tsx` + `PortalPaymentMethodForm.tsx`) are now in place, with test-mode warnings still mode-gated while live is off. **This clears the last remaining COPY precondition for the #324 env flip.** The remaining #324 preconditions are Willow's live Connect onboarding + the §17.14 human go/no-go checklist — not copy.
9. **Webhook live-event relaxation** — ✅ **DONE in PR #323.** `shouldIgnoreLiveModeEvent` now MODE-MATCHES: it processes events whose `event.livemode` equals `inferStripeLivemode()` and safely ignores mismatched-mode events (warning `stripe_webhook_livemode_event_ignored`); the per-handler row backstops compare against `inferStripeLivemode()`.
10. **Card-authorization livemode scoping** — ✅ **Already dynamic (no #323 change needed).** `current-card-authorization.ts` + `refresh-card-authorization-pointer.ts` already scope lookups to `inferStripeLivemode()`; live card-on-file rows resolve once they exist.
11. **Static gates green.** `scripts/check-stripe-gates.mjs` (1 `paymentIntents.create` / 1 `refunds.create` / 0 `charges.create` / 0 `checkout.sessions` + `STRIPE_ALLOW_LIVE_MODE=true` allowlisted to `lib/stripe/server.ts`) and `scripts/check-production-env-gates.mjs` (Upstash + `OPS_ALERT_EMAILS`) both pass. The PR #297 safety-lock test will need updating in lockstep with steps 4-10 (that is the point — it forces the relaxation to be explicit).
12. **Env flip — LAST.** In Vercel **Production** only: `STRIPE_SECRET_KEY=sk_live_*`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_live_*` (this is the exact env var name the code reads — `lib/stripe/publishable-key.ts`; it is `NEXT_PUBLIC_`-inlined at build time, so a **redeploy** is required for the browser to pick it up), `STRIPE_WEBHOOK_SECRET=<live whsec_*>`, then `STRIPE_ALLOW_LIVE_MODE=true`. (Preview/Development still forbid live keys regardless.)

**First controlled live payment (see §17.5):** one studio, one operator watching production logs + `/admin/ops-alerts`, one small controlled charge. Verify the Stripe dashboard PaymentIntent succeeded; the Hone ledger row (`status='succeeded'`, PI/charge ids + `charged_at`); the webhook event processed (`stripe_events`); **no critical ops alert** (esp. the #281 `session_payment_succeeded_write_*` pair). **Run the §17.7 read-only reconciliation SQL / the `/admin/payments/manual-review` queue BEFORE and AFTER.**

**Rollback / kill-switch (see §17.8):** set **`STRIPE_ALLOW_LIVE_MODE` back to unset / `false`** (re-arms the key gate; `sk_live_` is rejected immediately) → revert `sk_live_*` → `sk_test_*` → pause the charging path (revert the enabling deploy) if needed → inspect `/admin/ops-alerts` + the §17.7 queries + the **Stripe dashboard** to confirm the true state of every PaymentIntent.

**Live payments remain disabled; controlled live-payment enablement has not started.**

### 17.13 Read-only production verification (PR #308)

The final pre-live review found a **P0 gap**: the repo requires a specific production migration max (the repo-derived expected max — currently **0105**; verify-production derives it, so it tracks the repo), but the review could **not independently confirm remote production state**. `scripts/verify-production.mjs` closes that gap — an **operator-run, READ-ONLY** health check that proves remote production matches the repo's required state and **reports** the current live/test payment posture. Production is now **live-capable** (live billing was proven on a controlled test studio); run it before **Willow's own live onboarding**, before broadening sensitive-data use, or any time remote production state must be independently confirmed. It is **not** a CI gate (CI has no production link, by design) and **not** a live-payment enablement script.

**Command (run from the production-linked Mac):**

```
node --env-file=.env.local scripts/verify-production.mjs
```

**Local prerequisites:**
- **Linked Supabase CLI** — `supabase/.temp/project-ref` present; `supabase db query --linked` works. The script reads remote prod exclusively through `supabase db query --linked` (READ-ONLY; it never runs `db push` or `db execute`, never applies a migration, never writes).
- **`.env.local`** with the runtime/read env (as used for local dev against prod).
- **Upstash env** (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`) **for the heartbeat check**. Without them the heartbeat is reported **INCOMPLETE** (fail-closed), not PASS.

**What it checks (automated):**
1. Remote migration max = the **repo-derived expected max** (`supabase_migrations.schema_migrations`). `verify-production.mjs` derives the expected value from the highest `NNNN_*.sql` in `supabase/migrations/` (PR #314) rather than hardcoding it, so it tracks the repo automatically; the current value is **0105** (applied to prod via the migration-first process).
2. Required migration effects: **0093** treatment-image bucket exists + **private** + `treatment_images` RLS policies + `treatment_images_enforce_integrity` trigger; **0097** `client_intake_forms` intake-link columns; **0098** `appointments` intake-reminder columns + window indexes + `claim_email_send`/`record_email_result` `intake_reminder_7d`/`_3d` branches; **0099** `treatment_images.practitioner_note`.
3. **RLS enabled** on the curated critical tables (clients, appointments, client_intake_forms, sessions, session_blocks, treatment_images, payment_charge_attempts, ops_alerts, and the `record_keeping_*` tables).
4. **Unresolved critical payment/refund/stripe ops alerts = 0** (count only — never message bodies).
5. **Stripe gates 1/1/0/0** (spawns `scripts/check-stripe-gates.mjs`).
6. **Reminder scheduler heartbeat fresh** (≤ 45 min; mirrors `REMINDER_STALE_AFTER_MINUTES`).

**What it reports (observations — INFO lines, never pass/fail gates, counts/booleans only):** the runtime Stripe mode of the loaded env-file (key SHAPE `sk_live_`/`sk_test_` + `STRIPE_ALLOW_LIVE_MODE`, never the secret value); `studio_payment_settings` row counts by mode (live / test / null-mode placeholder); live connected-account counts with `charges_enabled` / `payouts_enabled` / `account_status=enabled` (**counts only — no account ids**); active card counts by mode; `payment_charge_attempts` counts by mode + status; live webhook-event totals with errored / unprocessed counts; and unresolved **warning** payment ops-alert count. These are for operator visibility and do **not** affect the PASS/FAIL/INCOMPLETE summary or exit code.

**Output — PASS / FAIL / INCOMPLETE:**
- **PASS** — the check verified the expected state.
- **FAIL** — the expected state is wrong or a required check could not be run (e.g. CLI not linked). **Exit code is non-zero.**
- **INCOMPLETE** — a required check could not be verified from this environment (e.g. Upstash env absent for the heartbeat). Treated as **not verified**, exit non-zero — never a silent pass.
- The final line is **`PRODUCTION VERIFIED ✓`** (all automated checks passed) **or** **`NOT VERIFIED ✗`**. `PRODUCTION VERIFIED ✓` means only the **automated** checks passed — the manual checks below are still required.

**Safety:** the script performs no production writes, applies no migration, triggers no cron, sends no email, and makes no Stripe API writes (only the local source-gate script). Every query returns scalars only; it prints **no secrets, no client names/emails/phones, no tokens, no health data, no notes, and no ops-alert message bodies** — only PASS/FAIL/INCOMPLETE + counts/booleans/version/table/column names.

**Manual checks still required (NOT covered by the script):**
- **Vercel PRODUCTION env presence** — `OPS_ALERT_EMAILS` set; Upstash vars set; **`STRIPE_ALLOW_LIVE_MODE`** and the `STRIPE_SECRET_KEY` mode match the intended deployment posture (production is **live-capable**; the flag is `true` alongside the `sk_live_` key). (Vercel env vars are write-only; the proof is the last green production deploy passing `check-production-env-gates.mjs` plus a dashboard glance — not a value read.)
- **Stripe dashboard** — mode / keys / connected-account state for the studio being operated.
- **storage.objects policies** — `storage.objects` policies are owned by `supabase_storage_admin` and are **not introspectable** from the linked query role, so this stays manual. In the Supabase dashboard (Storage → policies) confirm the hardened end state: **objects are service-role-only** — there is **no `authenticated`/`anon` policy granting access to `treatment-images`** (migration 0093 dropped the 0092 authenticated select/insert policies and added none, so the `authenticated` role is deny-by-default on `storage.objects`), and **no foreign-bucket policy OR-combines onto `storage.objects`** (a permissive policy scoped to another bucket must not widen access to the `treatment-images` objects). All object access is server-mediated (service-role upload + short-TTL `createSignedUrl` after a studio+client ownership check + the `validateTreatmentImagePath` binding); the private bucket + these are the isolation guarantees. The db-integration lane pins the service-role-only end state on the real migrated DB (`tests/db/treatment-image-hardening.db.test.ts`), but the live prod policy list itself can only be eyeballed here.
- **Optional read-only Vercel production log sample** — `vercel logs <deployment> --json` filtered for `error`/5xx.
- **Reminder scheduler external dashboard** — if the heartbeat was INCOMPLETE, confirm the **Reminder scheduler** card in `/admin`.

This is a **read-only health check**, not an enablement step. A studio's live enablement still follows the operator sequence (§17.14 detail; §17.15 the Willow/Chloe condensation).

### Current production state (post-live-proof) — the truth this runbook now describes

As of the app-wide payment-messaging work (PRs #332–#339) and the controlled live test:

- **Production is LIVE-CAPABLE.** `STRIPE_ALLOW_LIVE_MODE=true` with a `sk_live_` key in Vercel Production; prod DB migration max = the current repo-derived expected max (derive it — see the banner at the top of this doc; canonical in current-state.md / migration-ledger.md); the runtime read-out is the Dashboard "Live payments" stat.
- **Live billing is PROVEN on a controlled test studio** — two live charges + live receipts + a full live refund, all reconciled via the live webhook, zero errors/alerts. Payment mode isolation (0103/0104/0105) and state-driven messaging are in place.
- **Willow still requires her OWN onboarding + checks.** Willow is not yet fully live: she needs her own live Stripe Connect onboarding (charges + payouts enabled, CAD bank verified), her §17.14.2 account review, a client card-on-file authorization + live card in the portal, the §5 pre-charge verification, and the one small supervised first charge. Nothing here authorizes an unsupervised Willow charge.
- **Public booking card collection is OFF** — no booking-time card/deposit setting exists; public booking never asks a client for a card. Card-on-file is a portal-only flow after the client signs the authorization.
- **Out of launch scope** (do not present as available/automatic): partial payments, deposits, packages/gift cards/subscriptions, application fees, a second studio, broad self-serve rollout. **Manual no-show / late-cancellation fees remain a supervised HOLD** — fee amounts are configuration only; a practitioner runs each fee explicitly and only if explicitly approved.

### 17.14 Controlled live-payment env flip + first live charge — operator runbook (PR C)

> **READ THIS FIRST.** **Live payments are still OFF.** This section is DOCUMENTATION ONLY. **This PR does not flip the env, does not touch Stripe, does not create any webhook endpoint, does not run any payment, and changes no code behavior or copy.** The actual env flip and the first live charge are **separate operator actions**, taken by hand **after** this runbook merges AND every go-condition below is met. **Legal/accounting sign-off on the live receipt + client-facing card-authorization wording remains MANDATORY before the env flip; if legal changes any wording, a separate copy-only PR (updating `lib/email/templates/payment-receipt.ts` + the portal card-authorization strings) must merge before the flip.** Scope is **one supervised studio (Willow / Chloe) and one small supervised charge** — nothing else.

**Why the flip is more than a flag.** Stripe Connect accounts are **mode-specific**: Willow's current `acct_…` is a **test** account. A live account requires a **fresh live Express onboarding**, which can only happen **after** the deployment is in live mode (onboarding calls `getStripe()` with the live key). All runtime lookups scope by `stripe_livemode = inferStripeLivemode()`, so once the deployment is live, the test settings/cards/customers go **dormant** (not deleted) and Willow must onboard fresh in live. Two ordering traps: (a) `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is **build-time inlined** → a **fresh build** is required, not a cache-reuse redeploy; (b) `assertStripeKeyAllowed` (`lib/stripe/server.ts`) **throws** if `sk_live_` is set while `STRIPE_ALLOW_LIVE_MODE !== "true"` → **never** deploy the live key with the flag unset.

#### 17.14.1 Final go/no-go checklist (ALL must be ✅ before the first charge)

1. [x] ✅ **DONE (2026-07-04):** Legal/accounting **written** sign-off on the live **receipt** wording AND the client-facing **card-authorization** wording (§17.14.2) — the lawyer-approved copy is merged into `payment-receipt.ts` (template) + `PortalCardOnFileCard.tsx` + `PortalPaymentMethodForm.tsx`.
2. [ ] Live Connect **webhook endpoint** created (connected-accounts, 8 events — §17.14.4) and its `whsec_` is in hand.
3. [ ] All four live env vars set in Vercel Production (§17.14.5) and a **fresh** production build/deploy succeeded; `VERCEL_ENV=production`.
4. [ ] Deployment healthy: `hone.care` loads, **no `getStripe`/`STRIPE_SECRET_KEY` throw** in logs, `node scripts/check-stripe-gates.mjs` = **15 PASS**, `node --env-file=.env.local scripts/verify-production.mjs` = **PRODUCTION VERIFIED ✓** (this asserts remote migration max == the repo-derived expected max — do not hardcode a number here).
5. [ ] Willow **live** Connect account fully enabled (§17.14.3): `charges_enabled`, `payouts_enabled`, `details_submitted` all true; `requirements.currently_due` **empty**; CAD bank verified; statement descriptor reviewed; dispute email/recovery/2FA reviewed.
6. [ ] Live `studio_payment_settings` row present (`stripe_livemode=true`, `stripe_account_status='enabled'`, `charges_enabled=true`).
7. [ ] Supervised client (recommend **Chloe's own real card**) has **signed the card-authorization consent** and **added a live active card** on file via the portal.
8. [ ] Read-only SQL clean (§17.14.8): `payment_charge_attempts where stripe_livemode=true` count = **0**; unresolved critical ops_alerts = **0**.
9. [ ] Rollback + kill-switch (§17.14.10) rehearsed; operator watching all surfaces (§17.14.9); amount **small**; card operator-controlled.

**If ANY line is unchecked → STOP (see §17.14.11 no-go conditions).**

#### 17.14.2 Legal/accounting sign-off requirements (MANDATORY before the flip)

> **✅ SATISFIED (2026-07-04).** The lawyer approved the live receipt, card-on-file authorization, and replace-card wording, and the approved text is now implemented (copy-only PR + one display-only `last4` read). The requirements below are retained for the record; the actual strings in the code are the source of truth.

- **Live receipt wording** — the live branch of `lib/email/templates/payment-receipt.ts` (currently DRAFT, marked "PENDING legal/accounting review"). Legal/accounting must approve the exact strings: lead "Receipt for card payment processed by {studio}."; no-tax "No tax calculation is included on this receipt unless separately stated by the studio."; support "For questions about this payment or refund eligibility, contact the studio."; subject "Receipt from {studio}: {reason} {amount}". They confirm: **no** tax-receipt / official-invoice / charitable-receipt claim, **no** refund-policy promise, accurate for a CA aesthetics service.
- **Client-facing card-authorization wording** — the #323 mode-gated live portal strings: `PortalCardOnFileCard` "Your card on file may be charged by the studio for authorized fees per the policy you agreed to."; `PortalPaymentMethodForm` "Your current card will be replaced after the new card is saved. It may be charged for authorized fees per the studio's policy." They confirm the authorization/consent language is accurate and enforceable.
- **If approved AS-IS → no code change.** **If reworded → a separate copy-only PR** (`payment-receipt.ts` template + the two portal strings) must merge **before** the env flip. This runbook PR does **not** change that copy.

#### 17.14.3 Willow live Stripe Connect readiness (LIVE account, Stripe live Dashboard → synced to `studio_payment_settings`)

- [ ] `charges_enabled = true`
- [ ] `payouts_enabled = true`
- [ ] `details_submitted = true`
- [ ] `requirements.currently_due` **empty** (and `eventually_due` reviewed)
- [ ] **CAD** external bank account added + **verified**
- [ ] **Statement descriptor** reviewed on the connected account (the app sets none in code — `session-payment-charge.ts` sets no `statement_descriptor`; the account default is what the client sees)
- [ ] **Dispute email / recovery / 2FA** reviewed (dispute-notification email set, 2FA on, Radar reviewed)

#### 17.14.4 Live webhook endpoint

- **URL:** `https://hone.care/api/stripe/webhook` (the existing route — no code change).
- **Type:** a **Connect** webhook endpoint in the Stripe **live** Dashboard with **"Listen to events on Connected accounts" enabled** (the handler reads `event.account`).
- **Signing secret** → becomes `STRIPE_WEBHOOK_SECRET` (§17.14.5).
- **Required events** (the handler acts on exactly these; all others are recorded as `ignoredInPhase1`):
  - `account.updated`
  - `capability.updated`
  - `setup_intent.succeeded`
  - `setup_intent.setup_failed`
  - `payment_intent.succeeded`
  - `payment_intent.payment_failed`
  - `charge.refunded`
  - `charge.dispute.created`

#### 17.14.5 Exact Vercel Production env vars

| Var | Value | Read at | Notes |
|---|---|---|---|
| `STRIPE_ALLOW_LIVE_MODE` | `true` | runtime | the master switch |
| `STRIPE_SECRET_KEY` | `sk_live_…` | runtime | |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `pk_live_…` | **build** | requires a fresh build |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` (the **live** endpoint's secret) | runtime | |
| `STRIPE_CONNECT_COUNTRY` | confirm `CA` | runtime | already defaults to `CA` |

(`OPS_ALERT_EMAILS`, `RESEND_API_KEY`, `UPSTASH_REDIS_REST_URL/TOKEN` must already be set — alerts, receipts, heartbeat — and are unchanged.)

#### 17.14.6 Exact env-flip order

1. **Legal/accounting sign-off** complete (§17.14.2). If reworded, the copy-only PR is merged.
2. **Create the live Connect webhook endpoint** (§17.14.4) → obtain `whsec_`.
3. In Vercel **Production**, set **all four** live vars (§17.14.5) **in one batch, before any redeploy**; confirm `STRIPE_CONNECT_COUNTRY=CA`.
4. Trigger **one fresh production build/deploy** (full build, so `pk_live_` is inlined).
5. **Verify health** (go/no-go items 3–4).
6. **NEVER deploy `sk_live_` while `STRIPE_ALLOW_LIVE_MODE` is false/unset** — that deploy hard-fails every Stripe route (`assertStripeKeyAllowed` throws).

#### 17.14.7 First live charge procedure (all in-app, supervised)

1. **Willow live onboarding** — Settings → Payments → complete live Connect onboarding.
2. **Confirm the live settings row** — `studio_payment_settings` has `stripe_livemode=true`, `stripe_account_status='enabled'`, `charges_enabled=true` (synced via the `account.updated` webhook).
3. **Supervised client signs the card-authorization consent** (recommend Chloe's own real card).
4. **Supervised client adds a live card** on file via the portal → `setup_intent.succeeded` → `client_payment_methods` (`stripe_livemode=true`, `status=active`).
5. **Prepare one small charge** — session payment or a small manual fee, CAD, small amount.
6. **Run charge**, then the separate **Confirm Stripe charge · $amount** button (check the Booked · Charging line first; use Change amount to correct it) → direct charge on the connected account (`confirm:true`, off-session, **0 application fee**, no `statement_descriptor` in code) → "Charge succeeded."
7. **Verify webhook reconciliation** — `payment_intent.succeeded` reconciles the row idempotently (already `succeeded` from the synchronous path).
8. **Send the receipt** — **only if** the live receipt wording is legal-approved (§17.14.2).
9. **(Recommended close-out) Refund through the app** to return the funds and validate the live refund lifecycle (`charge.refunded` → `refund_status='succeeded'`). This is the existing refund path — not a new charge.

#### 17.14.8 Read-only SQL checks (via `supabase db query --linked`, SELECT-only)

**Before (post-flip health + pre-charge):**
```
select max(version) from supabase_migrations.schema_migrations;                          -- expect 0101
select count(*) from payment_charge_attempts where stripe_livemode = true;               -- expect 0
select count(*) from ops_alerts where severity='critical' and resolved_at is null;       -- expect 0
-- after Willow onboards live:
select stripe_livemode, stripe_account_status, charges_enabled, payouts_enabled
  from studio_payment_settings where studio_id = '<willow_studio_id>';                    -- live row, enabled, both true
-- after the client adds a live card:
select count(*) from client_payment_methods
  where stripe_livemode = true and status='active' and studio_id='<willow_studio_id>';    -- expect 1
```
**After the charge:**
```
select id, status, stripe_livemode, amount_cents, currency, refund_status
  from payment_charge_attempts where stripe_livemode = true
  order by created_at desc limit 1;                                                       -- one row, succeeded, livemode true
select count(*) from ops_alerts where severity='critical' and resolved_at is null;       -- expect 0
```
Also run `node --env-file=.env.local scripts/verify-production.mjs` (read-only) — expect **PRODUCTION VERIFIED ✓** (which asserts remote migration max == the repo-derived expected max — never hardcode it here).

#### 17.14.9 Operator surfaces to watch (during + after)

- **Stripe live Dashboard** — the PaymentIntent + Charge on Willow's account (small CAD amount, 0 application fee).
- **Connect account health** — Willow's account status, requirements, payouts.
- **Webhook delivery** — Stripe → Webhooks: the live endpoint delivering 200 (no 4xx/5xx retries).
- **Vercel production logs** — no `getStripe` / `STRIPE_SECRET_KEY` / `sync_studio_account_status` errors.
- **Ops alerts** — `/admin/ops-alerts` + the read-only SQL count (critical/warning).
- **Manual-review queue** — `/admin/payments/manual-review` (any `needs_manual_review`).
- **Practitioner UI** — the "Charge succeeded" panel.
- **Resend** — delivery of the (approved) live receipt.

#### 17.14.10 Rollback / kill switch

- **Kill-switch (fastest):** in Vercel Production **unset/flip `STRIPE_ALLOW_LIVE_MODE`** and **redeploy** → `getStripe()` fails closed on the live key → no further live charges (~1–3 min redeploy window; acceptable under supervision).
- **Bad charge:** a live charge is **real money** — **refund it via the app (while still live) or in the Stripe Dashboard** *before* rolling back keys. Rollback does **not** un-charge.
- **Full revert to test:** restore `STRIPE_SECRET_KEY=sk_test_`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_`, the **test** `STRIPE_WEBHOOK_SECRET`, unset `STRIPE_ALLOW_LIVE_MODE` → **fresh redeploy** → test mode restored.
- **Live rows stay dormant, not deleted** — mode-scoping (`stripe_livemode`) hides them from the test deployment; nothing is destroyed.

#### 17.14.11 Exact no-go conditions (STOP if ANY is true)

- Legal/accounting copy not signed off (or reworded but the copy-only PR not merged).
- Any Willow Connect check (§17.14.3) failing, or `requirements.currently_due` non-empty.
- Deployment unhealthy: `getStripe` throw, `check-stripe-gates` ≠ 15 PASS, `verify-production` not `PRODUCTION VERIFIED ✓`, or remote migration max ≠ the repo-derived expected max (verify-production reports this).
- Any unresolved **critical** ops alert.
- No live `studio_payment_settings` row, or no live active card on file.
- A pre-existing `stripe_livemode=true` charge row (unexpected state).
- Rollback/kill-switch not rehearsed, or no operator watching the surfaces.
- Anything other than **one small charge** on **one operator-controlled card** at **one studio (Willow)**.

#### 17.14.12 Explicitly out of scope

Deposits · packages · gift cards · subscriptions · application fees · `checkout.sessions` · Stripe Terminal · any second studio · any broad or self-serve rollout · more than one small supervised charge. Each is a separate, future, owner-approved decision — none is enabled by the flip.

---

**This runbook (PR C) is documentation only. Live payments remain OFF. It flips no env, touches no Stripe, runs no payment, creates no webhook endpoint, changes no code or copy, adds no migration, and adds no Stripe SDK call. The env flip + first live charge are separate operator actions after this merges, after legal/accounting sign-off, and after every §17.14.1 go-condition is met.**

### 17.15 Willow/Chloe first-live-charge operator checklist

> **READ FIRST — Live payments are still OFF.** This checklist is DOCUMENTATION ONLY. It **does not authorize the env flip** and changes no code/env/Stripe/webhook/copy. The **env flip and the first live charge are separate, supervised operator actions**, taken by hand only after every box below is satisfied. Scope is **Willow / Chloe only, one small supervised live charge** — **no** deposits, **no** packages, **no** application fees, **no** checkout, **no** Stripe Terminal, **no** second studio, **no** broad rollout, **no** self-serve.

This is the concise operator condensation of §17.14; §17.14 remains the authoritative detail. Merged-state prerequisites already satisfied: ✅ legal/accounting copy approved + merged · ✅ production DB at migration 0105 (0103 Connect provisioning + 0104 one-active-card-per-mode APPLIED + proven; 0105 mode-scoped attempt uniqueness — apply migration-first after its PR merges) · ✅ runtime/webhook/receipt live-capable · ✅ `check-stripe-gates` 15 PASS · live payments OFF. **Go order: §1 → §2 → §3 → §4 → §5 (all green) → §6 → §7 (→ §8), with §9 rehearsed and §10 clear before charging.**

#### 1. Willow live Stripe Connect onboarding (in-app, Settings → Payments, LIVE)
- [ ] `charges_enabled = true`
- [ ] `payouts_enabled = true`
- [ ] `details_submitted = true`; `requirements.currently_due` empty (`eventually_due` reviewed)
- [ ] CAD bank account added + verified
- [ ] Statement descriptor reviewed on the connected account
- [ ] Dispute-notification email set; 2FA on the Stripe account; Radar reviewed

#### 2. Live connected-account webhook endpoint (Stripe LIVE Dashboard)
- [ ] Endpoint URL `https://hone.care/api/stripe/webhook`
- [ ] "Listen to events on Connected accounts" enabled
- [ ] Events subscribed exactly: `account.updated`, `capability.updated`, `setup_intent.succeeded`, `setup_intent.setup_failed`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.created`
- [ ] Copy its `whsec_` for §3

#### 3. Vercel Production env vars (set ALL in one batch, before any redeploy)
- [ ] `STRIPE_ALLOW_LIVE_MODE=true`
- [ ] `STRIPE_SECRET_KEY=sk_live_…`
- [ ] `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_live_…` (build-time inlined → needs a fresh build)
- [ ] `STRIPE_WEBHOOK_SECRET=whsec_…` (the live endpoint's)
- [ ] Confirm `STRIPE_CONNECT_COUNTRY=CA`
- [ ] ⚠️ NEVER deploy `sk_live_` while `STRIPE_ALLOW_LIVE_MODE` is unset/false (hard-fails every Stripe route)

#### 4. Fresh production deploy
- [ ] Trigger one fresh production build/deploy (full build so `pk_live_` inlines)
- [ ] `hone.care` loads; Vercel logs show no `getStripe`/`STRIPE_SECRET_KEY` throw

#### 5. Pre-charge verification
- [ ] `node scripts/check-stripe-gates.mjs` = 15 PASS
- [ ] `node --env-file=.env.local scripts/verify-production.mjs` = PRODUCTION VERIFIED ✓ (asserts remote migration max == the repo-derived expected max — do not pin a number)
- [ ] Read-only SQL (`supabase db query --linked`):
  - [ ] `select count(*) from payment_charge_attempts where stripe_livemode = true;` → 0
  - [ ] `select count(*) from ops_alerts where severity='critical' and resolved_at is null;` → 0
  - [ ] live `studio_payment_settings` row: `stripe_livemode=true`, `stripe_account_status='enabled'`, `charges_enabled=true`
- [ ] Supervised client (recommend Chloe's own real card) has signed the card-authorization consent + added a live active card on file via the portal

#### 6. One small supervised live charge
- [ ] Practitioner prepares a small charge (session payment or small manual fee), CAD
- [ ] Run charge (two-click confirm) → "Charge succeeded."
- [ ] `payment_intent.succeeded` webhook reconciles the row (idempotent)
- [ ] Receipt sends with the approved live wording ("Payment method: Card ending in {last4}", no tax-invoice / merchant-of-record implication)

#### 7. Post-charge verification
- [ ] Stripe LIVE Dashboard: one PaymentIntent + Charge on Willow's account, `succeeded`, correct small CAD amount, 0 application fee; webhook delivered 200
- [ ] DB: exactly one `payment_charge_attempts` row `stripe_livemode=true, status='succeeded'`; 0 critical unresolved ops_alerts
- [ ] Client received the live receipt; no test-mode wording
- [ ] Watch: Connect account health · webhook deliveries · Vercel logs · `/admin/ops-alerts` · `/admin/payments/manual-review` · Resend

#### 8. Optional refund (recommended close-out)
- [ ] Issue a refund via the app's refund path → returns funds + validates the live refund lifecycle
- [ ] `charge.refunded` reconciles → `refund_status='succeeded'`

#### 9. Rollback / kill switch
- [ ] Kill switch (fastest): unset `STRIPE_ALLOW_LIVE_MODE` + redeploy → `getStripe()` fails closed (no further live charges; ~1–3 min)
- [ ] Bad charge: refund it via the app (or Stripe Dashboard) BEFORE rolling back keys — rollback does not un-charge
- [ ] Full revert: restore `sk_test_` + `pk_test_` + the test `STRIPE_WEBHOOK_SECRET` + unset the flag → fresh redeploy → test mode restored
- [ ] Live rows stay dormant, not deleted (mode-scoping hides them)

#### 10. Hard no-go conditions (STOP if ANY is true)
- [ ] Any §1 Connect check failing, or `currently_due` non-empty
- [ ] Unhealthy deploy: `getStripe` throw · gates ≠ 15 PASS · `verify-production` not ✓ · verify-production reports remote migration max ≠ the repo-derived expected max
- [ ] Any unresolved critical ops alert
- [ ] No live `studio_payment_settings` row, or no live active card on file
- [ ] A pre-existing `stripe_livemode=true` charge row (unexpected)
- [ ] Rollback/kill-switch not rehearsed, or no operator watching
- [ ] Anything beyond one small charge, one operator-controlled card, one studio (Willow) — no deposits/packages/application fees/checkout/Terminal/second studio/broad rollout/self-serve

**§17.15 is documentation only. Live payments remain OFF. It does not authorize the env flip; the env flip and the first live charge are supervised operator actions taken after every box above is satisfied. Willow/Chloe only; one small live charge only.**
