# 04 Booking and portal flows

## Staff-only services

1. As the owner, open **Settings → Services → + Add service**. Enter the service name, duration, price and modality. Choose **Staff only** before saving. Public and staff-only services keep their original visibility for life.
2. Use **Book appointment** on the client profile or book through the calendar. Staff can use Find Time and Front Desk can book subject to the usual permissions and eligibility. Staff-only consultations do not satisfy public consultation readiness.
3. Chart the booked visit and use **Checkout**. A walk-in chart must first be linked to its visit. A client can still see their own appointment and receive the usual private messages. Keep sensitive notes out of the service name.
4. Use **Archive service** to retire a staff-only service. **Restore for staff** allows new staff bookings again. Neither action publishes it. **Hide from booking** still removes a public service from both menus.

## Public booking

Surface: `/book/<studio-slug>`.

```
visitor opens /book/<slug>
  -> PublicBookForm renders
  -> "Next available day" / explicit date picker (PR #131)
  -> fetchPublicAvailableSlotsAction(slug, date)
        rate-limit (Upstash, fails open)
        resolve studio by slug
        compute available windows from availability + overrides + blockouts
            and existing appointments + buffer minutes
        return slot list (server-trimmed; never includes blocked time)
  -> visitor picks slot, fills name/email/phone/notes, ticks SMS consent if shown
  -> publicBookAppointmentAction
        rate-limit
        resolve studio by slug; refuse if studio is inactive
        find-or-create client via RPC by normalized email
        validate the slot is still free; pick consultation if first-time client
        generate column-based cancellation_token
        insert appointment via RPC with double-booking and buffer guards
        insert appointment_audit row
        send confirmation email via Resend (cancel/reschedule/manage links)
        send confirmation SMS if studio + client opted in
        revalidate /calendar surfaces for the studio
  -> visitor lands on a thank-you page
```

### Referral attribution (PR #163, migration 0069)

The public booking form carries an optional **"How did you hear about us?"** dropdown after the "Anything else?" notes textarea. Options live in `lib/booking/referral-source.ts`:

| Internal value | Display label |
|---|---|
| `google` | Google |
| `instagram` | Instagram |
| `friend_or_referral` | Friend or referral |
| `existing_client` | Existing client |
| `studio_website` | Studio website |
| `other` | Other |
| `prefer_not_to_say` | Prefer not to say |

The dropdown's empty entry (`""`) means the visitor did not answer; the action layer normalises it to `null`. A non-empty value MUST be in the canonical option set; an unknown value is rejected with the visitor-facing generic booking error so a probing caller cannot enumerate the option set. No free-text "Other details" field in v1; the option list is closed.

The answer is stored as a lowercase string in the nullable `appointments.referral_source` column (migration 0069). The practitioner sees it on the calendar appointment detail page in a small "How they heard about us" row (only rendered when the value is non-null) and in the practitioner new-booking notification email body. Client-facing surfaces (confirmation email, reminder emails, portal, public booking confirmation page) deliberately do NOT render the value.

v1 is appointment-level: a returning client who books again may answer differently each time. A future PR can promote any of these values to a client-level first-touch or latest-touch attribution model without changing the per-appointment shape here.

### New / existing client split

The booking form chooses the path based on `find_or_create_client_for_booking`:

- **New client (no `clients` row in this studio):** the visitor can only pick a consultation service. The booking RPC enforces this via the `isConsultationService(service)` predicate. Reason: the studio needs a consult before any treatment.
- **Existing client:** the visitor sees the studio's full active service list. The booking proceeds as normal. One exception, EMERG-01: at a studio whose new-client intake is waitlisted (EMERG-01's env list) or whose stored new-client admission mode is anything but open, a **free consultation** is cancel-only, so the client portal does not offer or book it to a client who is not yet ESTABLISHED. An established client has, at that studio, an appointment with status `completed` (set only by `mark_appointment_complete`), or a valid charted treatment session (`sessions.deleted_at` null, `record_status` not `void`, not linked to an appointment marked `no_show`, with at least one live session block, electrolysis entry or laser entry). A past `confirmed` booking alone never counts, nor do `no_show`, `cancelled`, a future booking, an empty session, a chart on a no-show visit (until that record is corrected) or an imported treatment record. The answer is exact however long the history (Sam approved this rule on 7 Dec). The rule gates only offering and booking a NEW free consultation: a client who already holds one keeps it, and can still manage or cancel it. An established client keeps it (`lib/portal/queries.ts:getPortalBookableServices`). A client who cancelled one joins the waitlist again, as the cancel page tells them.

### Booking steps (V6) and waitlist invitations (#2257)

When a studio has `booking_steps_v6_enabled`, the old one-page public form is refused with `booking_steps_required` and clients book through `/book/<slug>/visit` (email link, hold, required forms, confirm). One caller keeps the direct path: a new client booking from a waitlist invitation (`/invitation/<token>`) that presents both the invitation token and its proven capability. That request still runs the invitation check, which must authorize the exact service and start time, and the booking redeems the invitation once (`redeem_and_book_waitlist_invitation`, or redeem-then-book with the command flag off). A replayed proof books nothing more. Required forms for an invited client follow the post-booking intake email, as they did before V6. Any other request to a V6 studio, including an existing-client form or only one invitation half, still gets `booking_steps_required`. Tests: `tests/app/book/waitlist-command-no-write-before-proof.test.ts`, `tests/db/waitlist-emailed-link-end-to-end.db.test.ts`.

### Inline first-visit booking (HON-142, migration 0471)

At a V6 studio with new-client admission open, a new client books on `/book/<slug>` without an email detour (`app/book/[slug]/FirstVisitBooking.tsx`). They pick a service, a practitioner (chosen for them when only one can do the service; otherwise named options with an initials avatar, because practitioners have no profile picture field yet), then a time in a Week or Month view bounded by the studio's booking horizon (the Month grid labels its weekday columns). Changing the day, week, month or view clears the picked time. At a studio with practitioner capacity, "Any available" shows a time only when at least one practitioner who can do the service is free then: the shared slot loader (`loadSlotsForAuthorizedDates` in `lib/booking/public-slot-range.ts`) takes the union of each eligible practitioner's own hours and bookings, using the same candidates as `resolve_public_any_available_practitioner`, which assigns the hold. The union applies only while `practitioner_capacity_booking_enabled` is on, because with it off the 0470 hold validates studio-wide (`anyAvailableUnionServiceId`). Portal visit and rebook slots use the same union wherever the booking confirms through a hold (V6 studios and the scoped first visit); the legacy rebook card keeps studio-wide slots because its confirmation rechecks studio-wide. Another client's hold on a named practitioner hides that time only for that practitioner; an unassigned hold still hides it studio-wide, as `create_public_booking_hold` decides. They type their details, agree to each before-booking form at the exact text shown and sign with their typed name.

`start_first_visit_booking` then creates a fresh, isolated client (`clients.first_visit_isolated_at`), a 0470 hold and a booking-scoped session (`client_portal_sessions.scope = 'booking'`, bound to `booking_hold_id`). It never matches an existing client: an address already used at the studio is kept only as `pending_email`, so nothing is claimed or disclosed. Confirmation and appointment reminder emails for that client go to the `pending_email` address. A refused hold writes nothing. A booking-scoped session never opens the full portal (`lib/portal/session.ts`); it can act only on its own hold (`lib/booking/booking-access.ts`). When an action or the finish page names that hold, the booking session is used even if a portal session for another studio is open in the same browser. When the intake is due before confirmation the client goes straight to the intake on the finish page; otherwise the visit is confirmed at once and the confirmation email is sent after the response. On the finish page the reserved-time banner (with its countdown and Change time) shows only while the hold is open; once the visit is confirmed it is replaced by the confirmed card, which repeats the service and the visit time in the studio's time zone (`tests/app/book/finish-sign-intake-mounted.test.ts`). The booking-scope sessions are revoked once the visit is booked. A studio that manages appointments itself (`studios.studio_managed_appointments`) takes no inline first visit: every first-visit action refuses, and the portal booking context refuses holds and confirmation for booking-scoped and portal sessions alike (`tests/app/book/first-visit-studio-managed.test.ts`).

Owner settings, all defaulting to today's behaviour:

- **Intake** (`studios.booking_intake_policy`, Booking settings): before confirmation, after booking, or not asked online. When not asked online, a portal booking creates no intake and its confirmation email carries no intake link, and opening the portal creates or requests none either. The portal still shows an intake that staff requested.
- **Each consent form** (`consent_form_templates.booking_requirement`, Consent forms): before booking, after booking in the portal, or not part of booking. Card authorization belongs to the card step and photo consent is never required to book. An intake finished inside booking (`submitBookingIntakeAction`, which checks the booking session owns the intake) shows and requires only the treatment consents set to before booking; a deferred one stays outstanding in the portal. The standalone intake link still collects every live treatment consent.
- **Card on file** (`studios.booking_card_policy`): disabled until the card field from the payments work lands, except that a studio which already required a card on file (`studio_payment_settings.require_card_on_file`, the studio-wide row first) starts at `required`. `booking_card_requirement_met` is the only gate; with `required`, the studio needs a live card authorization form or no first visit can be booked.

#### Returning clients (migration 0495)

When the typed address belongs to an existing client (including a client the inline flow created earlier with that address), a trigger records that client in `clients.first_visit_match_client_id`; the booker is never told. The confirmation email to that address says that signing in to the client portal with it moves the visit to their account. A verified portal sign-in (magic link or signup link, `createPortalSession` in `lib/portal/session.ts`) then calls `link_first_visit_to_verified_client` (`lib/portal/first-visit-link.ts`), which moves the isolated client's appointments and their policy acknowledgements to the verified client, revokes the isolated client's sessions, clears the verified client's `awaiting_first_booking` (an update does not fire 0470's insert trigger) and archives the isolated client with `first_visit_linked_client_id`. Signatures, intake and holds stay on the archived record because they are immutable evidence. Nothing is linked while a hold is still open (the next sign-in links it), or when the isolated client has a card, a Stripe customer, a payment, a charge attempt or a clinical session; those stay put. A failed link never blocks sign-in. The three new columns are internal state and stay out of the clients export (`lib/export/resource-registry.ts`); the 0495 rollback keeps `first_visit_linked_client_id` and `first_visit_linked_at` once any client was linked, so the provenance survives. The client page shows staff a possible existing client until it is linked, and the client it moved to afterwards (`lib/clients/first-visit-match.ts`). Tests: `tests/db/first-visit-returning-client-link.db.test.ts`, `tests/lib/portal/first-visit-link.test.ts`, `tests/lib/email/returning-client-confirmation.test.ts`, `tests/lib/clients/first-visit-match.test.ts`, `tests/migrations/0495-first-visit-returning-client-link.test.ts`.

Outstanding forms use one rule everywhere (`lib/consent/outstanding-forms.ts`): a form is done once it was accepted at its current text, either signed or inside the submitted intake. Card authorization keeps its version rule and an earlier photo-consent answer still counts. Booking, confirmation and the portal checklist therefore agree. Tests: `tests/lib/consent/outstanding-forms.test.ts`, `tests/lib/booking/first-visit.test.ts`, `tests/lib/booking/public-slot-range.test.ts`, `tests/app/book/first-visit-slot-selection.test.ts`, `tests/app/intake/booking-intake-deferred-consent.test.ts`, `tests/lib/booking/booking-access.test.ts`, `tests/lib/booking/other-clients-hold-reservations.test.ts`, `tests/app/portal/rebook-action.test.ts`, `tests/app/api/cron/reminder-archived-client.test.ts`, `tests/db/first-visit-inline-booking.db.test.ts`.

### Next available day (PR #131)

The "Next available day" button on `/book/<slug>` calls a helper that walks forward from the visitor's local "today" through the studio's booking horizon, returning the first day with at least one bookable slot. Used when the public booking horizon is long and the picker would otherwise default to a date with no availability.

### Confirmation email content

- Studio name, service name, formatted starts-at in the studio's timezone.
- `/cancel/<token>`, `/reschedule/<token>`, `/manage/<token>` links.
- Intake link if the client has an `in_progress` intake.
- Optional treatment-time hint line (`show_treatment_time_to_clients`).
- Owner-of-studio CC-style "new booking" notification email (configurable per studio via `notify_practitioner_on_new_booking`; PR #47).

### How the appointment is written (migration 0170)

Public booking does **not** insert the appointment row itself. `app/book/[slug]/actions.ts`
calls one command, `public.create_public_appointment(...)`, which creates the appointment **and**
its `appointment_audit` row in a single transaction.

Before 0170 the route inserted the appointment and then wrote the audit row ~80 lines later in a
second statement whose error was never inspected, so a confirmed public booking could exist with
no audit trail. Production carries exactly one such appointment.

Authoritative values are derived inside the command from current database state, not accepted
from the caller: duration comes from the **locked** `services` row, the end time from that
duration, `status` is a literal `confirmed`, and the practitioner is the studio's active owner
(unchanged behaviour — the public surface still offers no practitioner selection). The command
has no parameter for a custom duration, an end time, a status, an owner-only outside-hours
override, or arbitrary audit details.

The command also enforces the public availability contract itself — practitioner membership,
service eligibility, full-day blockouts, the working-hours window, timed blocks, recurring-break
occurrences and buffer/overlap — because the shared `validate_appointment_availability` fences
those checks behind `if v_cap then` and is therefore a no-op for the capacity-OFF studios that
actually take public bookings. It validates the **submitted instant** rather than re-deriving the
offer grid, and only ever projects UTC → local, so it cannot diverge from the TypeScript slot
engine on a DST edge. The GiST exclusions and the `HB001` buffer trigger remain the final
race-safe authority; the command deliberately does not catch `23P01`.

Both functions are `SECURITY DEFINER`, `search_path = ''`, and **service_role only** — `anon` and
`authenticated` cannot execute either.

**What this does NOT do.** `authenticated` still holds direct `INSERT`/`UPDATE`/`DELETE` on
`appointments`; that revocation is a later PR and only after every remaining writer has migrated.
Other narrow appointment writers still exist (postcare email-state columns on the practitioner
surface). The appointment DML boundary is **not** closed.

> Migration 0170 is **repo-only and unapplied** at the time of writing — hosted max remains 0169
> (`docs/production/migration-state.json` is the canonical record). Merging the code alone enables
> no production capability; the command must be applied during an authorized window first.

## Public reschedule v2 — migration 0171

The public reschedule route is now command-bound in the same way. `reschedule_appointment_v2`
owns the whole mutation in **one transaction**:

```
verified original token
  → locked original booking contract
  → exact current public replacement slot
  → current displayed-policy proof
  → cancel original (cancellation_kind = 'rescheduled')
  → create successor (rescheduled_from_appointment_id)
  → complete reverse lineage (rescheduled_to_appointment_id)
  → both audit rows
  → the required policy acknowledgement
  → return authoritative successor fields
```

**The booked contract is preserved, not re-derived.** Duration comes from the LOCKED ORIGINAL
appointment, never from the service's current default — a studio that lengthens a service after a
client books must not silently relength that booking. The service, the practitioner, the notes and
the referral source are copied from the original; the legacy RPC silently dropped
`referral_source`. There is no public practitioner selection and no reassignment.

**Practitioner continuity is scoped to the capacity mode, and this is deliberate:**

| Mode | Rule |
|---|---|
| **Capacity OFF** | The practitioner is preserved **exactly as booked** — active, **inactive**, or null. Current roster state and current service eligibility are **not** conditions of a self-service reschedule, because they are not conditions of the slots being offered either: the capacity-OFF loader generates from studio-wide availability and studio-wide reservations and never consults `practitioners.active` or `service_practitioners`. Refusing here would refuse every slot the page had just offered, permanently and unsatisfiably. |
| **Capacity ON** | The preserved practitioner is load-bearing (it selects the availability rows and the `resource_key` timeline, and `appointments_capacity_requires_practitioner` makes it mandatory on a confirmed row), so it must still belong to the studio, still be active, and still satisfy service eligibility where a list exists — otherwise `practitioner_unavailable`, original left confirmed. Never a different practitioner. |

Both `validate_public_reschedule_slot` and the command fence this behind the same
`v_cap_on = studio flag AND non-null practitioner` predicate the TypeScript loader computes, so the two
halves cannot disagree. Do **not** claim inactive practitioners are refused in all modes — they are
refused under capacity ON only.

**Exact replacement-slot semantics.** `public_reschedule_slot_candidates` is a sibling of 0170's
booking helper that differs in exactly two ways: it excludes the original appointment's OWN shadow
reservation (`source_kind='appointment'`, `source_id=original`), and it honours the studio's current
capacity mode (practitioner-scoped availability precedence and `resource_key` reservations when ON).
The same exclusion is now passed by the TypeScript read surfaces, so the offered set and the accepted
set cannot diverge. It reuses 0170's `public_booking_local_to_utc` rather than adding a third DST
implementation. Rescheduling to the appointment's current start is refused as `same_time`.

**Policy freshness.** `acknowledged_policy=true` alone proves only that a box was ticked, not what
was ticked. The page hashes the policy snapshot it actually rendered and posts that server-generated
hash back; the command re-derives the current hash from the studio row and compares. A mismatch, or
a missing hash, is `policy_changed` and mutates nothing. Policy TEXT is never accepted as mutation
input. The SQL hash is byte-identical to `buildPolicySnapshot()` — including the requirement
predicate, which must match JavaScript `String.prototype.trim()` rather than Postgres `btrim()`
(the latter strips only spaces, so a whitespace-only policy would demand an acknowledgement the page
never rendered a checkbox for).

**Google.** The already-deployed dormant transition logic becomes reachable for the first time.
`enqueue_calendar_outbound` returns early on a cancellation whose `cancellation_kind='rescheduled'`,
and REBINDS the predecessor's `calendar_event_links` row to a successor carrying
`rescheduled_from_appointment_id`. The legacy RPC wrote neither column, so with outbound intent ON a
reschedule would have produced a delete-plus-create pair. **No Google flag, connection, worker
control or scope is changed by this PR.**

**Financial safety fails closed.** `appointment_payments`, `payment_charge_attempts` and
`manual_fee_charge_attempts` are all `ON DELETE RESTRICT` against an appointment and have no defined
reschedule semantics. Rather than move, duplicate or orphan money, the command returns
`payment_state_requires_studio`, leaves the original confirmed, and the visitor is asked to contact
the studio. Terminal-dead attempts (`cancelled`, `failed`) are excluded so a failed charge cannot
strand a client forever.

**No post-commit read can fail a committed reschedule.** The command returns the successor's
`starts_at`, `ends_at`, `duration_minutes`, `practitioner_id` and `created_at`, so the route builds
its confirmation payload from the return rather than re-selecting the row. The old code returned
`{ok:false}` when that re-read failed — which both lied to the visitor and destroyed the only copy
of the raw successor token, since only its SHA-256 is persisted and the confirmation email is the
sole carrier. Email, SMS, notification and metadata failures are now all fail-soft.

**Practitioner attribution.** The notification and the client-facing practitioner name resolve from
the command's returned `practitioner_id` by exact `(id, studio_id)`. The route previously selected
"the current active owner with `role='owner'`", which is not the appointment's practitioner.

> Migration 0171 is **repo-only and unapplied** — hosted max remains 0170
> (`docs/production/migration-state.json` is the canonical record).
>
> **The legacy `public.reschedule_appointment` is deliberately retained**, unsigned and
> unrevoked, so 0171 can be applied while the currently deployed application is still calling it.
> Retirement of that service-role-only RPC is a **later cleanup migration**, after the production
> deployment of this PR is proven. It is NOT retired today.

## Cancel / reschedule / manage

| URL | Surface |
|---|---|
| `/manage/<token>` | Single neutral entry point added in newer email/SMS templates. Renders a summary, both policies, and two buttons: "Reschedule" and "Cancel". Lets the client choose without committing. |
| `/cancel/<token>` | Cancel surface. Policy reminder card, optional cancellation insight section (PR #144: reason dropdown / note / follow-up checkbox), reschedule nudge for schedule-shaped reasons, required policy acknowledgement before cancel. |
| `/reschedule/<token>` | Reschedule surface. Pick a new slot from the same studio's availability **at the ORIGINAL appointment's duration, with the original's own reservation excluded**. Issues a new hash-only token; `reschedule_appointment_v2` (migration 0171) cancels the original with `reason='Rescheduled via email link'` and `cancellation_kind='rescheduled'`, inserts the successor with `rescheduled_from_appointment_id`, completes the reverse lineage, writes both audits and the policy acknowledgement — all in one transaction. See "Public reschedule v2" above. **Reschedule safety (PR #149):** every read + submit path refuses the token unless the original appointment is `status='confirmed'` AND `starts_at > now()`; the slot list hides same-day past slots via the shared `filterFutureSlots` helper; the command independently re-verifies identity, token, state, horizon, availability and exact slot membership under the studio lock. Public reschedule actions never return raw DB or RPC error text; token-state and appointment-state failures collapse to the generic "This reschedule link can't be used right now." copy while a structured `logInternal` line records the detail server-side. |

### Cancellation reason capture (PR #144)

When the client picks a reason from the dropdown, the server validates it against `CANCELLATION_REASONS` and derives the label snapshot server-side (never trusts the form-submitted label). Audit row carries:

```json
{
  "source": "public_token",
  "reason": "schedule_changed",
  "reason_label": "Schedule changed",
  "note": "I had a conflict come up.",
  "follow_up_allowed": true
}
```

`appointments.cancellation_reason` now stores the human label snapshot (for clean rendering on the appointment detail page and CSV exports).

### Reschedule nudge

When the picked reason is `schedule_changed` or `prefer_reschedule`, the cancel form surfaces a small callout above the destructive button:

> **Would another time work better?**
> You can reschedule this appointment instead of cancelling.
> [Reschedule instead]   or continue cancelling below

"Reschedule instead" links to `/reschedule/<token>` (same token). Cancellation is never blocked by the nudge.

## Client portal

Surface: `/portal` (post-magic-link), `/portal/login`, `/portal/verify/<token>`.

### Studio client portal

The redesigned portal is the default; an owner can switch their studio to the classic portal. Both use the same `/portal` route, client session, appointment rows, form signatures, messages and payment method. The redesigned overview surfaces outstanding tasks and upcoming appointments. Studio owners can save and preview their own portal wording before publishing. Public contact copy uses the name the studio provides, with the studio name as the fallback. Service preparation, aftercare, versioned consent and card authorization each keep their existing editor and source of truth. See the [default and rollback procedure](./11_RUNBOOK.md#client-portal-default-and-rollback).

A client reschedule cancels the old appointment and creates a confirmed replacement for the same studio and client. A staff move updates the existing booking. Both views select future confirmed appointments for that identity, order the results by time and appointment ID, and show the studio’s time zone. A failed appointment read gives the client a retry. Only a successful empty read produces the empty-calendar message.

### Magic-link sign-in

See [docs/03 §3](./03_SECURITY_AND_PRIVACY.md#3-portal-session-model). Generic-success response on `requestPortalMagicLinkAction` regardless of match. GET on `/portal/verify/<token>` is non-consuming so email scanners do not burn the token; POST consumes via conditional UPDATE.

### Card on file: Add vs Replace (PR #135, PR #151, PR #158)

The portal card-on-file surface has two affordances depending on whether the client already has an active card:

- **No active card AND card authorization NOT signed** (`/portal` "Needs you" zone, PR #158): the unsigned `card_authorization` template appears in the existing "Review and sign forms" block AND a calm placeholder appears in the card section explaining the implication: `"Card authorization needed before adding a card. Before you can add a card on file, please review and sign the card authorization form above. Once that form is signed, the secure card form will appear here. No charge will be made when you add a card."` A `Review card authorization` button deep-links to `#forms-to-sign` (the unsigned-forms section carries that id since PR #158). Add card is intentionally NOT rendered in this state. Chloe's smoke-test feedback ("I don't know how to add a card. It should give you instructions.") is what drove this placeholder; before PR #158 the card section was silently hidden and the only on-page mention of card_authorization was the form entry in the list above.
- **No active card AND card authorization signed** (`/portal` "Needs you" zone, only when the publishable-key gate also resolved ok): a calm "Add card on file" button mounts `PortalPaymentMethodForm` in `mode='add'`. Supporting copy reads: `"You have signed card authorization. You can now add a card on file. No charge will be made when you add a card."` Submitting confirms a SetupIntent on the connected account; the webhook's `setup_intent.succeeded` arm inserts the `client_payment_methods` row.
- **Active card on file** (`/portal` "Your info" zone, when the same publishable-key gate is open): `PortalCardOnFileCard` renders the read-only card summary AND a "Replace card" button. Replace mounts `PortalPaymentMethodForm` in `mode='replace'` with explicit copy ("Your current card will be replaced after the new card is saved. No charge will be made.") and an inline Cancel.
- **Studio has no active `card_authorization` template at all** (`/portal` "Your info" zone): a single calm line: `"Card setup is not available yet. This studio has not enabled online card setup. Please contact the studio if you have a question about payment."` (PR #158 replaced the prior `"Card-on-file authorization is not configured yet."` line with this wording.)

Replace reuses the same `createCardSetupIntentAction` server action. The action does not branch on the `mode` prop; it derives the client's current card state from the DB. The webhook's `setup_intent.succeeded` handler (PR #135) pre-flips any existing `status='active'` row for the `(studio_id, client_id)` pair to `status='removed'` BEFORE inserting the new active row, inside the same transaction. The PR #135 idempotency SELECT on `(studio, client, account, mode, setup_intent_id)` short-circuits a Stripe re-delivery without re-flipping the new active row to removed. The partial unique `(studio_id, client_id) WHERE status='active'` from migration 0058 is the structural backstop.

What this preserves:

- **One active card per (studio, client).** Always.
- **Card authorization signature linkage.** The replacement card still requires a signed `card_authorization` template; the latest signature row is linked via `card_authorization_signature_id` on the new `client_payment_methods` row.
- **Manual fee charge eligibility (PR #145).** The eligibility helper continues to require an active card with a non-null `card_authorization_signature_id`; after a Replace, the new active card carries the same FK, so prepared fee attempts that reference the prior `client_payment_method_id` will fail their lineage recheck. Future fee attempts pick the new card.

What Replace does NOT do:

- No card delete. The prior row stays as `status='removed'` with `removed_at` stamped.
- No charge. No PaymentIntent. No refund. No invoice. No receipt.
- **Public-booking card collection remains OFF and unwired** (`require_card_on_file` is false on every studio; `pending_booking_payment_sessions` is empty). *(The earlier `STRIPE_ALLOW_LIVE_MODE=false` rationale is superseded — live mode IS enabled platform-wide for approved studios; what keeps card collection off at booking is that the path is simply not wired.)*
- No practitioner-side card replace UI. `client_payment_methods.added_via` accepts `practitioner` but no UI exists today.

### Portal layout (PR #136 zones, PR #159 cleanup)

The classic portal home (`/portal`) renders one header + one Needs you block + four top-level information sections. The legacy "Your info" wrapper used to group everything below Needs you under a single heading; PR #159 retired it after Chloe's smoke-test feedback ("the portal's a little cluttered looking").

**Header (PR #159).** Studio name eyebrow, greeting, one-line intro. Top-right cluster carries the contact-the-studio action (`Email <studio>` button, gated on `studio.postcare_contact_email`) and the Sign out button. Same `mailto:` shape as the previous bottom-of-page block; the bottom block is now removed to avoid duplicating the affordance.

**Needs you**: anything the client must act on. Renders inline cards (not links to detail pages):
- Outstanding intake.
- Outstanding consent forms (treatment, photo, card authorization). The unsigned-forms section carries `id="forms-to-sign"` since PR #158 so the card-authorization placeholder can deep-link to it. **PR #167:** only templates with `is_live=true` AND `status='active'` reach this list; draft / not-live templates stay editable in `Settings -> Consent forms` but never render in the portal. The signing action applies the same two-clause gate so a client who guessed a draft template id still gets the generic "no longer available" error rather than the legal text.
- "Card authorization needed before adding a card" placeholder (PR #158) when `card_authorization` template exists, client has not signed, and no active card.
- Unreviewed messages from the studio.
- Add card form (when `card_authorization` is signed AND no active card AND publishable key gate resolved).

**Appointments** (top-level, PR #159): next confirmed appointment + a `View N more upcoming` disclosure for later upcoming appointments. Manage / Cancel / Reschedule live on `/manage/<token>`, linked from each row.

**Care instructions** (top-level, PR #159): rendered open by default via `<details open>`. Chloe asked for this explicitly; collapsing behind a disclosure made the surface easy to miss. The summary line reads `"Review these before and after your appointment."` Pre-care entries appear before postcare entries; both sub-blocks render only when their content exists.

**Pre-appointment instructions are studio/service-owned (PR #160).** The pre-care text lives on `services.pre_care_instructions` (nullable, migration 0025) and is edited from `Settings → Services`. The same field feeds three surfaces: the portal Care instructions section (PR #159), the booking confirmation email (`buildClientConfirmationEmail`), and the 24h + 2h reminder emails (`build24hReminderEmail` / `build2hReminderEmail`). Before PR #160 the confirmation email also rendered a hardcoded "Please arrive 5 minutes early. Wear comfortable clothing. Avoid caffeine before your appointment." paragraph above the editable text; that constant was removed so Chloe (and Laura later) own the wording end to end. When a service has no prep text on file, the prep block is omitted entirely from both the email and the portal.

**Forms and records** (top-level, PR #159): read-only history grouping for past messages + Completed forms. The "Signed forms" heading is renamed to "Completed forms"; each row uses a soft border-top divider list (no bordered cards) so the surface reads as a record, not as an actionable card. Caption verb is `"Completed "` for non-photo rows; photo-consent rows retain `"Consent granted · "` / `"Consent denied · "` because the response itself is the record. Footnote: `"A viewable copy of signed forms is coming soon."` honestly sets the expectation for the future signed-form viewer.

**Payment method** (no top-level wrapper; uses the inner h3 heading shipped by PR #135): four states (no template configured / authorization needed / signed but no card / active card) per PR #158. Active card surface uses `<PortalCardOnFileCard>` with the Replace card affordance from PR #151.

### Messages and replies

PR #129 introduced one-way studio-to-client messages with client replies (PR #129) and RLS hardening (PR #130). Threads are visible in `/portal`; the client can reply from the same surface. The studio-side surface lives at the client profile.

Email notification for a reply (PR #129): when the client replies, an email goes to the studio owner with a deep-link to the client profile; no message content in the email.

### Mark reviewed

Practitioner-side message thread surface has a "Mark reviewed" action that flips the studio-side read status on the message (and on its replies). Clients do not see this state.

### Archived client behavior

`clients.status = 'archived'`. An archived client:

- Cannot receive new appointments (booking RPC refuses).
- Cannot sign into the portal (`getCurrentPortalSession()` refuses).
- Cannot receive messages (the practitioner-side compose action refuses).
- Stays visible to the studio in read-only mode.

## Edge cases

| Case | Behavior |
|---|---|
| Same email in two studios | Each studio has its own `clients` row. Portal sign-in goes through `/portal/login?studio=<slug>`; the action narrows the find-or-create to that studio. |
| Archived client tries to sign in | `findActiveClientsForPortalLogin` only returns `status='active'`. No magic link is sent; the generic success message hides the archived state. |
| Invalid / unknown / expired cancel token | All three collapse to the same generic "this cancellation link can't be used right now" message. |
| Previously used or expired portal magic link | An active session for that exact studio and client opens the portal. Otherwise the visitor can request a fresh email from the link itself. |
| No availability in the booking window | `PublicBookForm` shows "no available slots in this window" plus the "Next available day" button. |
| Drag-to-block carved out of availability | The public booking slot list excludes any window intersecting a `studio_timed_blocks` row. The all-day block uses `[utc(date 00:00), utc(date+1 00:00))` so a midnight-spanning block is exclusive of the end. |

## What the cancellation flow taught us (PR #144 origin)

A real client at Willow Electrolysis booked a New Client Consultation and cancelled it 7 minutes after booking. The audit row showed `reason: ""` because the form had a free-form textarea the client left blank. Chloe could see the cancellation but not why.

PR #144 added the structured insight section (reason dropdown, optional note, follow-up checkbox, reschedule nudge) so future cancellations carry the WHY. On the practitioner side, the appointment detail page now surfaces:

- Cancellation reason label (snapshotted).
- Client note (if provided).
- "Follow-up okay" badge (if the client opted in).
- "Cancelled N minutes after booking" badge (if `cancelled_at - created_at ≤ 15 minutes`).
- Collapsible suggested follow-up message (template; practitioner copies into an email manually; no auto-send).
