# 07 Calendar and availability

## Availability model

| Layer | Source | Behavior |
|---|---|---|
| Weekly defaults | `availability_defaults` (rows per day-of-week) | `is_open` + `open_time` + `close_time` define the studio's default window for that weekday. |
| One-off overrides | `availability_overrides` | Per-date open/close override that wins over the weekly default. Used for shortened days, holiday hours, etc. |
| Blockouts | `blockouts` | Multi-day vacation / closed dates. Closes the entire date range; public booking excludes them. |
| Timed blocks | `studio_timed_blocks` (PR #139) | Single-event blocks. May be timed (`starts_at` / `ends_at`) or all-day. Drag-to-block creates these. Excluded from public booking. |
| Existing appointments | `appointments` | Any `confirmed` appointment with `starts_at > now()` reserves its window plus `buffer_minutes_snapshot` trailing. |
| Buffer | `buffer_minutes_snapshot` on each appointment row | Frozen from `studios.buffer_minutes` at insert time via trigger. Migration 0029 added the trailing-only protected interval. |

The composite "is this slot available?" answer is computed by `lib/booking/queries.ts` server-side and used by both public booking and the practitioner Quick-Book flow.

## Practitioner calendar (`/calendar`, `/calendar/[id]`)

Studios with an active practitioner can switch between Day, Week and Month. Day shows each working practitioner in a separate column with their configured color and hours. Studios with practitioner capacity off show shared studio hours in each column. An owner can book from any active practitioner's column. A practitioner can book from their own column.

Click + drag opens the new chooser (PR #139) "Book appointment" or "Block time". Bare click opens Quick-Book (PR #128).

### Browse and find time

Browse keeps the month picker, practitioner selection and booked-time summary together. Day and Week open near the earliest configured working hour or earlier visible event. Scroll up to see earlier hours.

In Find time, choose an active service and search dates in the studio’s timezone. The service supplies the standard bookable duration. Owners in practitioner-capacity studios can compare eligible practitioners. Members search their own schedule. Choosing an opening previews it in the calendar. Book this time opens the existing booking drawer, which checks availability again before confirmation.

Rebook this client on an appointment starts a search from its client, service and practitioner. Current service settings and staff permissions still apply. Selecting an opening creates no appointment and sends no message.

### Receptionist booking (`/desk`)

An active receptionist in an enabled studio opens **Month** at the studio’s local date. Each date shows appointment counts for the selected practitioners. Select a date for its agenda, open Day for individual schedules, or switch to Week to compare practitioners. Opening a visit shows its service, times, status, and the name reception uses for the client. The calendar and booking search use the preferred name when present and the regular client name otherwise. The separate legal identity stays private. Phone and email are requested for that appointment when it is opened.

To book, select a service, date range of up to seven days, and the practitioners to include. Time preferences let reception compare the first matching opening per practitioner or browse additional starts. The existing-client picker shows the desk display name and a masked contact hint. Confirmation checks the studio, active client, service, practitioner and exact opening again. If another booking takes the slot, search for a new opening. If the result is uncertain, check the schedule before retrying.

The success message confirms the booking was saved. This desk action sends no immediate booking confirmation email or SMS. Existing reminder workflows still follow studio settings. Search covers practitioner or studio-wide availability according to the studio’s capacity settings. Shared rooms and machines are outside the reservation model.

### Drag-to-book (PR #128)

Calendar drag selects a time range, opens `QuickBookDrawer`, pre-fills the start time + duration. The `autoOverrideRef` pattern lets the practitioner soft-override an inferred service duration without the form resetting on every keystroke. Submit creates the appointment via `bookAppointmentForClientAction`.

### Drag-to-block (PR #139)

Same drag interaction, but the chooser routes to `QuickBlockDrawer`. Submit creates a `studio_timed_blocks` row.

- **Timed block:** `studio_timed_blocks(starts_at, ends_at)` exact bounds.
- **All-day block:** synthesizes `[utc(date 00:00), utc(date+1 00:00))` so a midnight-spanning block is exclusive at the end. The studio's local timezone is used to anchor the `date 00:00`.

PR #140 / migration 0061 added an RLS policy that lets any **active** practitioner INSERT into `studio_timed_blocks` for their own studio (previously the policy was owner-only ALL, which broke the action). Owners can still UPDATE/DELETE.

**Scope (BLOCK-SCOPE).** Drag-to-block writes no `practitioner_id`, so the row is **studio-wide**. Under practitioner capacity, that closes the time for every practitioner, because 0137 gives a NULL row one reservation per practitioner. `tests/app/calendar/calendar-drag-block-scope.test.ts` pins this current write scope. Whether a practitioner's own drag-block should be scoped to them under capacity (F1) waits for a product rule.

To keep the scope visible, every calendar surface under capacity labels each timed block and recurring break: week, mobile day, month, team day columns, the overlap chooser and the block drawer. A NULL row reads **All practitioners**; a scoped row reads **Only <name>**, using the same words as Settings. In the team day view, a studio-wide block greys every column and a scoped one greys only its own column. A studio with capacity off runs one timeline, so its labels are unchanged.

### Quick-Book

Bare click on an empty slot opens `QuickBookDrawer`:

- Pre-fills the slot start.
- Service picker; duration follows the service's default unless the practitioner overrides.
- Client picker (live search) or "Add new" inline.
- Buffer-aware availability check on submit.
- Soft-override on the inferred duration (`autoOverrideRef` in `QuickBookDrawer.tsx`) so explicit edits stick.

### Appointment detail (`/calendar/[id]`)

- Briefing block: client name, pinned notes, allergies, fitzpatrick, last-session summary, treatment plan progress.
- Lifecycle actions: Mark complete / Mark no-show / Cancel / **Move** (Cancel + Move only for `confirmed + starts_at > now()`).
- Session block surface (when complete): record area + duration + equipment + notes.
- Postcare send button.
- Cancelled section (PR #144): reason label, client note, follow-up-okay badge, "Cancelled N minutes after booking" hint if applicable.
- Manual cancellation/no-show fee card (PR #145 + #146): renders only for `cancelled` / `no_show` status. Test-mode banner. Per-status panels (ready / pending_stripe / succeeded / failed / cancelled).

## Move appointment (practitioner) — migration 0133

A practitioner can move a `confirmed`, still-future appointment to a new time. Unlike the
**public reschedule** flow (which cancels the old row and creates a new one, so the id
changes), a **move UPDATES the same appointment row**: the id, client, service,
practitioner, payment records, and any linked clinical session are all preserved — only
`starts_at` / `ends_at` change. Trigger-owned derived fields (`buffer_minutes_snapshot`,
`blocked_ends_at`, the `studio_calendar_reservations` shadow, `sync_version`) re-derive
themselves; the move code never writes them.

**One shared workflow across every viewport.** The same `MoveAppointmentDialog` +
`MoveAppointmentButton` + the two server actions in `move-appointment-actions.ts` drive
the move on mobile (full-width bottom sheet), tablet, and desktop (centered modal). Entry
points: the appointment detail page (`/calendar/[id]`, all viewports) and the desktop
in-grid preview drawer. There is no separate mobile/desktop mutation path.

- **Atomic backend** — `public.practitioner_move_appointment(...)` (SECURITY DEFINER,
  hardened `search_path`, `service_role`-only EXECUTE). It re-checks the caller is an
  active practitioner of the studio, locks the row (`FOR UPDATE`), enforces
  `confirmed + future`, applies **optimistic concurrency** (the caller's expected
  `starts_at`/`ends_at` must still match — two concurrent moves cannot both win), keeps the
  duration, `UPDATE`s the one row, and writes a `moved` `appointment_audit` event. It does
  **not** catch the GiST exclusion violation (`23P01`); a double-book / block / break /
  blockout conflict bubbles up and the server action maps it to safe copy. On conflict the
  transaction rolls back — the appointment does **not** move.
- **Slot list** — `loadMoveSlotsAction` calls the shared `getAvailableSlots` generator with
  a server-only `excludeReservation` for the appointment's OWN shadow reservation, so its
  current time is offered again while **every other** reservation still blocks. The id fed
  to the exclusion is resolved server-side, never from the browser.
- **Timezone** — the chosen studio-local date + time is converted to a UTC instant with the
  studio timezone (`utcInstantFromLocal`, DST-correct), never the browser timezone.
- **Notification** — after (and only after) the commit, a best-effort, PHI-free
  "your appointment time has changed" **email** is sent (stateless HMAC manage/reschedule
  link; it does **not** reuse the one-time confirmation claim). A provider failure returns
  `degraded` and records a safe ops signal — it never reports the move as failed. SMS for
  moves is deferred (the SMS paths claim the confirmation slot; a dedicated moved-SMS type
  would need a migration).
- **Boundary** — the move touches no Google Calendar sync control and no Stripe state. It is
  additive: migration 0133 adds only the one RPC.

### Two modes (available times + owner custom-time override)

Move has a **closed mode contract** (`mode: "available_slot" | "custom_time"`); an unknown
mode is rejected. Both modes go through the SAME `moveAppointmentAction` + the SAME 0133 RPC
— no second mutation path, no migration change.

- **Available times (default, every authorized practitioner).** The dialog shows generated
  slots. On submit the server **recomputes** the offered slots (same studio / duration /
  own-reservation exclusion) and requires the submitted time to match a current slot **by
  start instant** — browser state is not proof, so a crafted request for a time that was
  never offered is refused (`"That time is no longer available…"`) before the RPC is called.
- **Custom time (owner-only override).** `loadMoveSlotsAction` returns
  `canUseCustomTime = true` **only** when the live server-resolved `practitioner.role ===
  "owner"`; the UI renders the custom option solely from that flag, and the action
  re-authorizes on submit. The owner picks a studio-local time or uses **Type a time
  instead** to enter it as `3:30 PM` or `15:30`. It **may be outside published
  operating hours**. The owner must tick
  *"I understand this time overrides regular availability."* (`outsideAvailabilityConfirmed`).
  A non-owner request is rejected (`"Only the studio owner can move appointments outside
  regular availability."`); a missing acknowledgement is rejected too.

Custom time overrides **only** the studio's published availability. It does **not** bypass any
concrete reservation: the RPC has no operating-hours gate, so an out-of-hours move still
succeeds only when no confirmed appointment, buffer, timed block, recurring-break occurrence,
or full-day blockout conflicts — otherwise the GiST `23P01` rolls it back and the appointment
stays put. Owner role, studio, and practitioner are always resolved server-side; `role` /
`isOwner` / `studioId` / duration / end-time are never accepted as browser authority.

## Public booking exclusion of blocks

The slot-list computation in `fetchPublicAvailableSlotsAction` walks the studio's open window for the requested date and excludes:

1. Any time range covered by a `blockouts` row for that date.
2. Any time range covered by a `studio_timed_blocks` row (timed or all-day).
3. Any time range covered by an existing `confirmed` appointment + its trailing `buffer_minutes_snapshot`.

Only the remaining sub-windows produce bookable slots. The trim happens server-side; the client never sees blocked time as bookable-then-rejected.

## Visual style for blocks (PR #138)

Blocked time renders with a warm-tan background (`#F4F1EA`), a calm border (`#C9C4B6`), an `#8C8579` left accent, `#3F3F3F` text. Hover styles are in Tailwind classes (PR #138 also fixed a hover-precedence bug where an inline style was beating Tailwind hover).

## Calendar feed (`/calendar-feed/<token>.ics`)

Read-only iCal subscription per practitioner.

- `practitioners.calendar_feed_token_hash` is the bearer credential lookup. **CORRECTION (2026-07-27): storage is HASH-ONLY** — migration **0116 dropped the raw `practitioners.calendar_feed_token` column**; the raw token is surfaced only once at generate/rotate. Existing subscriptions kept working (hash lookup), no reconnect was needed. The earlier "token storage is raw today" note and its deferred-hardening list ([docs/03](./03_SECURITY_AND_PRIVACY.md) §8).
- 30-day past + all future window.
- `SUMMARY` is always "Hone appointment" (no service name; lock-screen safe).
- `DESCRIPTION` includes client name, modality (`Electrolysis / Laser / Consultation`; generic, not the specific service name), a `View in Hone` link to `/calendar/<id>` (which is auth-gated).
- Cancelled appointments excluded.
- No intake responses, allergies, EpiPen flags, prices, session notes ever appear.
- Cache headers: short max-age + must-revalidate so token rotations propagate fast. No CDN caching.
- Token route privacy headers (`X-Robots-Tag`, `Referrer-Policy`) apply per `next.config.ts`.

In a practitioner-capacity studio, an owner viewing multiple practitioners in Week starts in **By practitioner**. Team members can also choose this layout. Staff rows show individually selectable visits with a practitioner colour and client name. Show service details for compact cards. With one practitioner visible, Week defaults to the time grid. On phones, the weekday strip selects the date. Both layouts follow the same practitioner filters.

Month shows the number of visits and practitioner indicators for each date. Select a date to open its chronological agenda. Select a visit for its details, or open the day schedule with the current practitioner filters.
