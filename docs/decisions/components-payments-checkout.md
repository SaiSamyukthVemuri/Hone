# Decision record: Payments, checkout and settlement (components)

| Field | Value |
|---|---|
| **Status** | ACCEPTED |
| **Date** | 2026-12-06 |
| **Scope** | `components/` |
| **Source** | Inline code comments retired by comment-ratchet wave 1 (`/delete-comment`). Each entry restates one comment's reasoning and names the file and symbol it governs. |

Code no longer carries these reasons, so this file does. Change the code and the entry together.

## billing-visit-money-display

- `components/visit-money-block.tsx` · `VisitMoneyBlock`: VisitMoneyBlock (components/visit-money-block.tsx) renders Collected, Refunded and Net only from moneyRows in lib/billing/visit-money.ts. Every screen that shows visit money uses that one helper so labels and row order are identical everywhere.

## checkout-completion-gating

- `components/appointment/mark-complete-control.tsx` · `MarkAppointmentCompleteControlProps`: Dashboard checkout continues to the payment step only after the appointment's completion has been confirmed; cancelling the confirmation completes nothing. Governs MarkAppointmentCompleteControl's checkout option.

## checkout-entry-label-refunded

- `components/checkout-button.tsx` · `CheckoutButton`: The checkout entry point takes a label because 'Checkout' is false for a fully refunded visit, which still needs a route to record how it was settled (PAY-SETTLE, migration 0187); the default stays 'Checkout' so existing call sites are unchanged. Governs: CheckoutButton label.

## checkout-fee-adjustment

- `components/checkout-fee-fields.tsx` · `splitBillFeeFields`: splitBillFeeFields carries the fee the owner reviewed into the split bill; without it the bill would charge the booked price instead of the adjusted one. It refuses only drafts that could never be valid or were made against a different booked fee; the server re-validates with the same rules as normal completion.
- `components/checkout-fee-fields.tsx` · `seen`: splitBillFeeFields always sends reference_fee_cents (the fee the owner saw), even when unchanged. It is a claim about the current price, and the server refuses the split with fee_changed if the price moved since.
- `components/checkout-fee-fields.tsx` · `useCheckoutFeeDraft`: useCheckoutFeeDraft discards an edited draft whenever the server's reference fee changes, so an opened payment always uses an amount the owner can see. No fee draft is stored outside the checkout.
- `components/checkout-fee-fields.tsx` · `writeFeeAdjustment`: writeFeeAdjustment always sets reference_fee_cents and final_fee_cents, even when equal, because the server compares the reference with the current price and refuses a price that changed while checkout was open. The adjustment reason is sent only with a real adjustment.
- `components/quick-checkout-modal.tsx` · `fee`: When starting a split bill, QuickCheckoutModal sends the fee the owner reviewed (the dashboard draft or later edits) via splitBillFeeFields, never the booked price by default.

## checkout-final-amount

- `components/session-payment-prepare-card.tsx` · `PrepareForm`: PrepareForm `amount` is the server's resolved reference price for the booked service or the client's specific pricing; it is the reminder and the default for the final charge, never the cage.
- `components/session-payment-prepare-card.tsx` · `parsed`: PrepareForm parses the final amount with the server's own `parseCadAmountToCents`, imported rather than rewritten, so the field and the action cannot disagree about what is an adjustment or malformed.
- `components/session-payment-prepare-card.tsx` · `fd`: PrepareForm submits `expected_currency` only so the server can refuse if the jurisdiction currency has changed; the server prepares in its own jurisdiction currency and never uses this value.
- `components/session-payment-prepare-card.tsx` · `fd`: PrepareForm keeps the final charge front and centre, never behind a disclosure, and large enough to use with a client standing there.
- `components/session-payment-prepare-card.tsx` · `fd`: PrepareForm's final-charge input uses `inputMode="decimal"`, not `numeric`, because the iPad keyboard must offer a decimal point for amounts like $10.50.
- `components/session-payment-prepare-card.tsx` · `fd`: PrepareForm requires an adjustment reason exactly when the final total differs from the reference, and only then, so the ordinary charge-what-was-booked checkout stays two taps.
- `components/session-payment-prepare-card.tsx` · `fd`: PrepareForm's owner-only amount hint is honest UI, not a gate: the owner gate is enforced server-side in decideCheckoutFinalAmount against the authenticated practitioner, and the hint only saves a non-owner from filling in a reason for a submission that will be refused.
- `components/session-payment-prepare-card.tsx` · `fd`: PrepareForm announces the owner-only hint with role="status" and aria-live="polite" because it appears mid-typing and says the submission will be refused.
- `components/session-payment-prepare-card.tsx` · `fd`: PrepareForm's internal note is optional so a client-present quick checkout stays few-tap; blank input is stored as NULL server-side and a real note is preserved and length-capped.

## checkout-modal-context-refresh

- `components/quick-checkout-modal.tsx` · `openRef`: QuickCheckoutModal tracks openRef and a requestSeq counter so a context response that lands after the modal closed, or after a newer request started, is ignored and cannot overwrite current state.
- `components/quick-checkout-modal.tsx` · `seq`: QuickCheckoutModal.fetchContext surfaces a load error only on the loud initial load; a silent refetch after a payment step keeps the last good context so the card's own success state stays visible.
- `components/quick-checkout-modal.tsx` · `seq`: QuickCheckoutModal re-fetches trusted server context every time it opens, so a stale local view (for example a charge that succeeded in another tab) is never treated as authoritative.

## checkout-non-fault-states

- `components/session-payment-prepare-card.tsx` · `PrepareResult`: SessionPaymentPrepareCard treats a $0.00 checkout (`noChargeRequired`) as a calm factual outcome, not a red validation failure, because nothing is prepared and nothing is wrong (F-PAY-002).
- `components/session-payment-prepare-card.tsx` · `router`: SessionPaymentPrepareCard keeps `prepareNoCharge` separate from `prepareError` because "no charge is required at $0.00" is a factual outcome, and the red alert would tell the practitioner they did something wrong.
- `components/session-payment-prepare-card.tsx` · `stripeUnavailable`: SessionPaymentPrepareCard renders "no card on file" as a calm fact when it is the only blocking reason, because completing and charting a visit takes no payment and the visit stays outstanding. Any other reason, alone or alongside it, keeps the amber list (HON-45).
- `components/session-payment-prepare-card.tsx` · `stripeUnavailable`: For an explicit $0 service SessionPaymentPrepareCard renders a calm "No payment due" state and never Prepare, Run charge or the amber pricing-blocked warning; even if a route reaches the card directly there is no money-moving control (FREE-01).
- `components/session-payment-prepare-card.tsx` · `fd`: PrepareForm shows the no-charge-required notice only while the current input is still zero, so it stops asserting a $0.00 fact once a real total is typed.

## checkout-payment-state-badges

- `components/appointment-checkout-cell.tsx` · `SETTLED_LABEL`: AppointmentCheckoutCell shows a text-labelled badge, never colour alone, for paid, processing and refunded visits so a paid visit never shows a misleading Checkout. SETTLED_LABEL is kept in this file next to the emerald verified-payment branch, not imported, so anyone editing one sees the other.
- `components/appointment-checkout-cell.tsx` · `badge`: AppointmentCheckoutOutcome offers 'Record outcome' only for refunded_full. A partial or unreadable refund stays 'refunded' with no settlement entry, because the studio still holds card money and the payment card would hide every control anyway; the row state already carries the answer, so the cell makes no second eligibility guess.
- `components/appointment-checkout-cell.tsx` · `badge`: AppointmentCheckoutOutcome labels a chargeable visit 'Not paid yet' as a neutral fact (never green, no amount) and claims nothing for no_session or unavailable. It is owner-only because both callers render it and load payment state only for owners; a non-owner version needs an amount-free derivation first, not a flag flip here.

## checkout-prepared-banner

- `components/session-payment-prepare-card.tsx` · `stripeUnavailable`: SessionPaymentPrepareCard shows the "Session payment prepared" banner only while `!activeAttempt`, so it disappears as soon as the persisted ready row arrives and never conflicts with later succeeded or refunded panels.

## checkout-pricing-authority

- `components/session-payment-prepare-card.tsx` · `freeVisit`: In SessionPaymentPrepareCard, current pricing governs whether a ready attempt may still act, but never hides money that has moved: pending_stripe and succeeded attempts keep their panel, receipt and refund controls. Either the server resolved one authoritative amount or preparation is blocked with a reason; the historical session price is not a pricing authority (F-PAY-001).
- `components/session-payment-prepare-card.tsx` · `outstanding`: SessionPaymentPrepareCard uses a recorded still-owes balance as the outstanding amount but keeps today's service price as the reference for Stripe's stale-price check, because the two can differ.
- `components/session-payment-prepare-card.tsx` · `ReadyPanel`: ReadyPanel `runChargeVisible` withdraws only the money-moving section when current pricing is not resolved; the prepared attempt itself is transaction history and is always rendered, otherwise a prepared payment appeared to vanish while still blocking preparation.

## checkout-settlement-gating

- `components/session-payment-prepare-card.tsx` · `SessionPaymentPrepareCard`: SessionPaymentPrepareCard enables settlement controls only when `appointmentId` is present, because a payment disposition is a fact about a visit and without an appointment there is nothing to attest (PAY-SETTLE, migration 0187).
- `components/session-payment-prepare-card.tsx` · `SessionPaymentPrepareCard`: SessionPaymentPrepareCard `canRecordSettlement` is the UI copy of the database rule that only a completed appointment can carry a disposition; it defaults to true for the session page, which only renders the card for a real session.

## checkout-settlement-refresh

- `components/session-payment-prepare-card.tsx` · `SessionPaymentPrepareCard`: SessionPaymentPrepareCard `onSettlementRecorded` is a pass-through to AppointmentSettlementControls and the only refresh-shaped prop the card accepts; it wraps no payment action. The quick checkout modal supplies a client-state refetch because a server re-render does not reach its view; the session page omits it and relies on the server refresh.
- `components/session-payment-prepare-card.tsx` · `result`: After a fee waiver is recorded, SessionPaymentPrepareCard ignores a failure in `onSettlementRecorded` because the waiver has already been saved.

## checkout-split-payments-gating

- `components/quick-checkout-modal.tsx` · `titleId`: QuickCheckoutModal shows the split-payment panel only when the server reports split_payments enabled for the studio (HON-123); every other studio's checkout is unchanged.
- `components/quick-checkout-modal.tsx` · `splitBill`: QuickCheckoutModal shows an existing split bill whatever the split_payments rollout says, because its pending transfers, refund rechecks and reviews must stay reachable; only starting a bill and new collection require the flag.

## checkout-waiver-owner-only-stated

- `components/appointment-settlement-controls.tsx` · `isOwner`: Waiving a fee is owner-only, and a non-owner is told so in a short line instead of simply not seeing the control. A missing button with no explanation reads as a defect.

## dashboard-checkout-eligibility-refresh

- `components/dashboard-checkout-entry.tsx` · `DashboardCheckoutEntry`: DashboardCheckoutEntry is owner-only and receives the same financially scoped facts as its status badge. The method chosen here is an intention; the checkout modal re-reads eligibility after completion.
- `components/dashboard-checkout-entry.tsx` · `quoteRequest`: DashboardCheckoutEntry treats its props as a page-load snapshot (HON-11): opening the dialog re-reads payment state and card status, and a failed read keeps the snapshot.
- `components/dashboard-checkout-entry.tsx` · `readInFlight`: DashboardCheckoutEntry tracks the in-flight read by request id (`readInFlight`) so a stale read from a closed and reopened dialog never blocks or clears the current one.
- `components/dashboard-checkout-entry.tsx` · `live`: DashboardCheckoutEntry replaces its snapshot only with a fresh read that is still a new payment; a fresh read saying paid elsewhere or unavailable keeps the snapshot.
- `components/dashboard-checkout-entry.tsx` · `readFresh`: DashboardCheckoutEntry deliberately ignores a failed fresh eligibility read; the state already shown stays in force.
- `components/dashboard-checkout-entry.tsx` · `request`: While the DashboardCheckoutEntry dialog is open and Stripe is unavailable, it re-reads eligibility on focus, on visibility and every RECHECK_MS, so a chart or card added from another device is picked up without a reload.
- `components/dashboard-checkout-entry.tsx` · `request`: DashboardCheckoutEntry ignores a failed quote read so finishing treatment stays available even when pricing cannot be read.

## dashboard-checkout-method-default

- `components/dashboard-checkout-entry.tsx` · `readFresh`: In DashboardCheckoutEntry, an unchosen default method follows fresh eligibility and a flip to Stripe is announced. An owner's explicit choice is left alone, except a Stripe choice is dropped when a fresh read makes Stripe unavailable (no chart, no card, status unverified).
- `components/dashboard-checkout-entry.tsx` · `confirmLabel`: DashboardCheckoutEntry passes `stripe` instead of an unchosen e-transfer default once the visit is Stripe-eligible, so the payment review prefers Stripe from its own fresh facts.

## payment-action-result-forward-compat

- `components/session-payment-prepare-card.tsx` · `SendReceiptResult`: SendReceiptResult keeps its failure `outcome` as a loose string so any future action-layer outcome renders as a generic failure message rather than crashing the card.
- `components/session-payment-prepare-card.tsx` · `RefundResult`: RefundResult keeps its failure `outcome` as a loose string so a future action-level reason renders as a generic failure rather than crashing the UI.
- `components/session-payment-prepare-card.tsx` · `UnknownStatusPanel`: UnknownStatusPanel renders bare metadata for any payment attempt status the component does not know yet, so the page never silently drops the row.

## payment-card-setup-blocked

- `components/payment-method-card.tsx` · `PaymentMethodCard`: PaymentMethodCard `cardSetupBlockedByEnvironment` comes from the server-side publishable-key gate; when true, the Add card option cannot appear in the portal, so the copy says so instead of over-promising.

## payment-idempotency

- `components/split-visit-payments.tsx` · `subsRef`: Each distinct payment intent gets one submission id: a retry of the same command reuses it and a different command never does. Governs subFor and submissionFor in SplitVisitPayments.
- `components/split-visit-payments.tsx` · `boundRef`: A card attempt's submission id is bound to the attempt it produced, and any definite outcome of that attempt, by any path, releases it. Governs releaseCardAttempt.
- `components/split-visit-payments.tsx` · `awaitingRef`: A refund whose answer was lost keeps its submission id bound to its row until the ledger or a definite recheck of that row releases it. Governs the awaiting refs in SplitVisitPayments.
- `components/split-visit-payments.tsx` · `apply`: A definite answer ends a payment intent so the next request is a new command; a refusal or lost answer keeps the submission id and the typed values. Governs apply in SplitVisitPayments.
- `components/split-visit-payments.tsx` · `fp`: A card charge's intent fingerprint is fixed at the start, so editing the amount while the payment is being checked never changes which submission id the answer settles. Governs the card charge handler in SplitVisitPayments.
- `components/split-visit-payments.tsx` · `r`: A typed refund is cleared only when its intent is finished; a lost answer keeps the typed values so the retry is the same command with the same id. Governs the refund submit handler in SplitVisitPayments.

## payment-processor-detail-owner-only

- `components/session-payment-prepare-card.tsx` · `refunded`: SessionPaymentPrepareCard shows practitioners a compact "Paid" or "Refunded" summary; processor identifiers move into the owner-only disclosure and are never shown in the default charting view.
- `components/session-payment-prepare-card.tsx` · `FailedPanel`: The failed panel shows practitioners `humanChargeFailure(failureCode)`; the raw processor code and message stay owner-only.

## payment-status-display

- `components/payment/payment-summary-card.tsx` · `headlineText`: PaymentSummaryCard states payment status in words alongside the coloured dot, so status is never conveyed by colour alone.
- `components/session-payment-prepare-card.tsx` · `refunded`: The succeeded panel in SessionPaymentPrepareCard keys its container on the summary kind so only a paid charge is styled emerald; refunded, pending and unresolved states are never dressed as paid.

## receipt-panel

- `components/session-payment-prepare-card.tsx` · `persistedSent`: ReceiptSubPanel lets persisted receipt status take precedence; local state is only for immediate feedback before revalidation catches up.
- `components/session-payment-prepare-card.tsx` · `persistedSending`: ReceiptSubPanel offers View receipt in every receipt state, including before a send and when the client has no email, because viewing sends and changes nothing; Send receipt stays separate (HON-140).

## refund-display-state

- `components/session-payment-prepare-card.tsx` · `display`: RefundSubPanel derives its display from one `refundDisplayState` reading of our refund column and the provider's status (migration 0240), so a provider-failed or canceled refund is never shown as succeeded, an unknown is never shown as failed, and a new refund is offered only when none can be in flight or done. Persisted state takes precedence over local state.
- `components/session-payment-prepare-card.tsx` · `refundAmountFormatted`: RefundSubPanel uses one heading, REFUND_REVIEW_HEADING (the same words as the card header), for every unresolved refund state; only the explanation under it differs by cause.

## settlement-amount-validation-authority

- `components/appointment-settlement-controls.tsx` · `parseAmountToCents`: The client-side amount parser is deliberately strict but only gives immediate feedback; the server re-parses and the database bounds the value, so it never decides anything. Governs: parseAmountToCents.

## settlement-correction-owner-append-only

- `components/appointment-settlement-controls.tsx` · `receivedCents`: Once a visit is settled the record is shown as a fact with no inline edit control for anyone; a correction is owner-only and append-only, and is deliberately not a casual affordance beside the amount box. Governs: the settled branch of AppointmentSettlementControls.
- `components/appointment-settlement-controls.tsx` · `RECEIVED_METHODS`: Recording that money for a 'Still owes' visit arrived outside Hone is owner-only and calls the existing supersede command, which owns every rule (owner check, required reason, stale target, card-money refusal); the form adds no fee, deposit or policy rule of its own (HON-45 G1). Governs: ReceivedPaymentCorrection.

## settlement-part-payment-display

- `components/appointment-settlement-controls.tsx` · `Props`: The settlement display receives the quoted price at record time so that a part payment is never shown as the visit fully paid. Governs: settledQuotedCents in AppointmentSettlementControls.

## settlement-record-refresh

- `components/appointment-settlement-controls.tsx` · `Props`: After a settlement is recorded the caller's onRecorded hook runs because router.refresh() re-renders only the server tree; QuickCheckoutModal holds its checkout context in client state, so without the hook its buttons stayed and only the command's already_settled refusal prevented a second record. Governs: AppointmentSettlementControls onRecorded.
- `components/appointment-settlement-controls.tsx` · `r`: After a successful settlement the caller's refresh is awaited while the submission is still pending so the record buttons never reappear; a refresh failure is swallowed because the settlement is already committed, and the server command still refuses a duplicate. Governs: submit() in AppointmentSettlementControls.

## settlement-waiver-reason

- `components/appointment-settlement-controls.tsx` · `operation`: A fee waiver must always carry a short reason: the fee-adjustment reason when the fee was cut to zero, otherwise the note field. Governs: submit() in AppointmentSettlementControls.

## split-bill-refunds

- `components/session-payment-prepare-card.tsx` · `SessionPaymentPrepareCard`: SessionPaymentPrepareCard `visitBilled` (HON-123) withdraws the whole-payment refund control when the visit has a split-payments bill; refunds then go through the split panel.
- `components/session-payment-prepare-card.tsx` · `SessionPaymentPrepareCard`: SessionPaymentPrepareCard `onDraftObserved` tells the quick checkout the fee draft as it stands so a split bill is made at the reviewed fee; it is observation only.
- `components/session-payment-prepare-card.tsx` · `confirmWaiver`: SessionPaymentPrepareCard calls `onDraftObserved` in an effect with no dependency list so it reports after every render; it is observation only and the parent keeps the value in a ref.

## split-payment-card-polling

- `components/split-visit-payments.tsx` · `out`: runCard deliberately omits per-render helpers from its dependencies, since listing them would recreate it every render and restart the poll; the loop is guarded by a generation ref so a stale closure can never act on a newer check. Governs runCard in SplitVisitPayments.
- `components/split-visit-payments.tsx` · `pendingId`: Closing the split-payments panel bumps the poll generation so the loop stops immediately rather than rechecking until its limit (#1827). The cleanup also clears the checking ref so StrictMode's mount, cleanup, mount pass lets the second mount start its own check. Governs the unmount effect in SplitVisitPayments.

## split-payment-checkout

- `components/split-visit-payments.tsx` · `btn`: The split-payments panel shows only for studios the server has enabled, and every amount rule belongs to the database; the panel reports what the database answered and keeps what was typed on refusal. While a card payment's outcome is unknown it shows 'Checking payment status' and offers no charge control, since a second click could charge twice; rechecking is safe because the attempt id is the Stripe idempotency key (HON-123, HON-122). Governs SplitVisitPayments.
- `components/split-visit-payments.tsx` · `SplitVisitPaymentsProps`: When a studio's split-payments rollout is off, an existing bill's ledger and recovery actions (confirm or void a transfer, refund recheck, review acknowledgement) stay available, while new collection and new refunds, which the database refuses, are withdrawn. Governs the collectionEnabled prop.
- `components/split-visit-payments.tsx` · `collectable`: The database judges a tender by its mode: cash and transfers count real money only, so an old test payment never blocks them, while a card is judged by its own row's mode. The screen never offers what the database would refuse. Governs collectable in SplitVisitPayments.
- `components/split-visit-payments.tsx` · `out`: When the connection drops during a card charge it is unknown whether Stripe took the payment, so the panel never offers a second charge and asks for the status again. Governs the lost_response dispatch in runCard.

## split-payment-refunds

- `components/split-visit-payments.tsx` · `refundable`: A live deployment cannot refund a Stripe test payment (the server refuses before any refund row exists), so such payments are not offered as refundable. Governs refundable in SplitVisitPayments.
- `components/split-visit-payments.tsx` · `refundEffectCopy`: Refund confirmation copy states what the refund really does and never promises a reopened balance, because returned money does not make the client owe it again. Governs refundEffectCopy.
- `components/split-visit-payments.tsx` · `paymentId`: The refund form's selected payment is reconciled against the ledger each render, so a payment no longer refundable (refunded elsewhere or under review) never stays selected under a stale id. Governs reconcileRefundSelection in the refund form.
