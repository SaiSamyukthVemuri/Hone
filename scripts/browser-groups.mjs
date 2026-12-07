#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Browser test groups + deterministic path→group selection.
//
// MEASURED PROBLEM (GitHub Actions, runs 30764322410 / 30765446327 / 30766404661)
//   browser e2e (local stack) ......... 15.9 / 16.4 / 16.8 min
//     └─ "Browser E2E (core memory loop)" step alone .... 14.2 min
//        setup was only ~2.6 min total (Supabase 1.5, Playwright 0.4,
//        migration chain 0.3, npm ci 0.2)
//
// So caching setup is marginal. The cost is 53 specs running strictly
// serially (`fullyParallel: false, workers: 1` in playwright.config.ts).
// The fix is to run only the specs a diff can affect on a PR, and to shard
// the extended suite across SEPARATE JOBS for full/nightly runs: separate
// runners mean separate Supabase stacks, which preserves the isolation the
// single-worker config was protecting.
//
// This module is pure so the mapping is proved by table-driven tests rather
// than by pushing commits.
// ---------------------------------------------------------------------------

/**
 * Every browser group. `specs` are matched against the e2e/ filename.
 * A spec belonging to no group falls into `extended`, never dropped.
 */
export const BROWSER_GROUPS = {
  smoke: {
    description: "fastest proof the app boots, auth works and the memory loop records",
    specs: ["core-memory-loop.spec.ts", "safe-willow-contract.spec.ts"],
  },
  sessions: {
    description: "sessions / treatment-memory charting",
    specs: [
      // UI-06: the flattened dashboard memory cards at 390/768/1440.
      // PATH_TO_GROUP maps /treatment[-_]?memory/i here, and these three cards
      // ARE the treatment-memory surface, so a diff to them selects this group
      // and runs this spec — unlike UI-04, whose /clients/** paths match no
      // pattern at all.
      "ui06-dashboard-chrome.spec.ts",
      "charting-usability-polish.spec.ts",
      // The optional New view of the session chart. Opt-in: it is skipped unless the app server is started with the rollout setting set to "all",
      // so the ordinary lanes only list it; the device matrix runs it through playwright.charting.config.ts.
      "charting-new-view.spec.ts",
      // Budget context is a peer section of the Consultation & Skin/Hair
      // surface, so it belongs with the clinical-notes coverage.
      "client-budget-context.spec.ts",
      "clinical-notes.spec.ts",
      "conditional-numbing-notes.spec.ts",
      // MPX-03: the machine-first panel lives in the settings-block form,
      // the same surface conditional-numbing-notes and
      // repeat-client-fast-charting drive.
      "machine-first-charting.spec.ts",
      // MPX-03: the CREATE-mode journey through the same surface — the panel
      // before a block exists, then the one atomic save that follows. Same
      // group as its sibling for the same reason.
      "machine-create-mode-journey.spec.ts",
      // HON-8: the same journey on the REAL Senior and Junior 3G contracts (the sibling uses synthetic ids only).
      "machine-real-3g.spec.ts",
      // MPX-03: changing the machine or the mode UNDER a typed draft, and the
      // unit going out of service mid-draft. Same surface again - the panel
      // inside the settings-block form - so the same group: a diff to that
      // form must run this spec, and filing it elsewhere would hide it from
      // the only lane its subject can regress in.
      "machine-switch-discards-draft.spec.ts",
      "machine-one-selector.spec.ts",
      // one complete xCell Pur MultiPlex visit (decimals, pulse count, blank optionals, switch away and back, save, reopen, next visit) on
      // desktop, an iPhone-sized emulation and iPhone WebKit; and Save pressed while the MultiPlex pick is still settling. Same surface, same group.
      "xcell-multiplex-visit.spec.ts",
      "multiplex-no-machine.spec.ts",
      "multiplex-new-area-ipad.spec.ts",
      "multiplex-copied-area-ipad.spec.ts",
      "machine-mode-then-save.spec.ts",
      // MPX-03: the LOST RESPONSE on the initial save, and pressing Save
      // again. Same surface once more, so the same group - and this one most
      // of all, because what it proves is that the FORM reuses its retry key,
      // which no database test can see.
      "machine-initial-save-retry.spec.ts",
      "copy-settings-machine-readings.spec.ts",
      "custom-area-commit.spec.ts",
      "galvanic-intensity-retirement.spec.ts",
      "multi-area-charting.spec.ts",
      // SESSION-START-01. /clients/[id]/sessions/new IS a sessions route, so
      // this is its group. Filing it elsewhere to dodge the targeted-lane cost
      // pin would be misfiling to avoid a decision the pin exists to surface.
      "session-start-01-modality-ack.spec.ts",
      // SESSION-START-01 slice 2A measurement rig. Skips itself unless
      // HONE_PERF_TIMING=1, so it adds no runtime to the lane — but every spec
      // on disk must map to a group, and this one drives a sessions journey.
      "session-start-01-latency-measure.spec.ts",
      "multi-area-charting-release.spec.ts",
      "observation-chips-loading.spec.ts",
      "observation-chips-save-cycle.spec.ts",
      "picoblend-precision.spec.ts",
      "probe-inventory-linkage-mobile.spec.ts",
      "probe-lot-history-autofill-mobile.spec.ts",
      "probe-lot-scope-and-copy-mobile.spec.ts",
      "whole-session-copy.spec.ts",
      "blend-machine-order-mobile.spec.ts",
      "finish-appointment-mobile.spec.ts",
      "combined-today-workflow.spec.ts",
      "dashboard-memory-visibility.spec.ts",
      "dashboard-rebook-chart.spec.ts",
      // Chloe D1: the Today treatment-memory disclosure must EXPAND without
      // navigating (it used to sit inside the row-body link and push a route),
      // while the standalone appointment-prep card keeps its full-chart link.
      // Also carries the D2/D3/D4 "this is no longer on the Dashboard" proofs.
      "dashboard-treatment-memory-inline.spec.ts",
      // Chloe fast-feedback pass on the Today row: the current-client
      // highlight, the one-tap consultation-notes navigation, the three-state
      // card-on-file status (including the wrong-Stripe-mode refusal) and the
      // one-click portal-link reminder. It sits with the other Dashboard
      // Today specs.
      "dashboard-current-client-card-status.spec.ts",
      // Chloe: "I want an option to go to the next day." The briefing follows
      // a selected day now, so the risk is the roster and the heading drifting
      // apart — and, off Today, the page claiming a history answer it never
      // asked for. Sits with the other Dashboard Today specs.
      "dashboard-day-navigation.spec.ts",
      // Chloe: "It looks wonky. No pinned notes or anything else I usually
      // see." A future day must carry real preparation — previous treatment
      // and the plan note — without claiming new-vs-returning.
      "dashboard-selected-day-prep.spec.ts",
      // Chloe again, on production: "Not all the pinned notes show up on
      // dashboard. If I pin multiple notes I need to see all of them." Plus
      // the right-side action moving from reading (Review Before Today) to
      // doing (Chart session). Same Today row, so the same group.
      "dashboard-all-pinned-notes.spec.ts",
      // Insurance PEER-1308 D-4: the CLOSED compact row (pinned notes, allergy flag, caution line,
      // intake pill visible) proved without the helper that opens the row details.
      "dashboard-closed-row.spec.ts",
      // HON-65 (Chloe, 4 Nov): Last treatment is visible on the CLOSED row, as owner and practitioner at 1280 and 390.
      "dashboard-last-treatment-closed.spec.ts",
      // practitioner feedback (26 Nov): one action row, yellow pinned notes, blue From-last-visit box, last visit details open on first render.
      "dashboard-visit-card-actions.spec.ts",
      // #1308 phone fixes: no sideways scroll at 320/390 with a 95-character name, and the Today-row name tap navigates.
      "dashboard-phone-overflow.spec.ts",
      // Needs attention: the one heading count, exact unpaid amounts (full, partial, settlement, All outstanding), the gate-OFF default
      // (no Dismiss while 0298 is held), and the gate-ON dismissal cases on a stack that has the migration.
      "dashboard-attention-dismissal.spec.ts",
      "before-today-imported.spec.ts",
      // Point-of-care treatment memory on the live charting screen: the
      // newest-CHARTED-session selector, the setup fields that used to be
      // missing, and the multi-area treatment-time attribution.
      "point-of-care-memory.spec.ts",
      // Repeat-client fast charting: "Start from last session" copies the
      // reusable setup and lands the practitioner in TODAY'S editor in one tap,
      // without manufacturing today's clinical outcome.
      "repeat-client-fast-charting.spec.ts",
      // 0181: a practitioner ACTIVE IN TWO STUDIOS driving the real
      // profile -> "+ Log session" -> modality journey. Every other spec in
      // this group seeds ONE studio, where the old unordered membership pick
      // was always right by construction, which is exactly how the P1 reached
      // production. This is the only fixture that can express the defect.
      "multi-studio-session-start.spec.ts",
    ],
  },
  intake: {
    description: "client intake capture and practitioner review",
    specs: [
      "intake-review-integrity.spec.ts",
      "intake-electrolysis-acknowledgement.spec.ts",
      // Practitioner-assisted completion: the practitioner records the
      // questionnaire, the client completes their own acknowledgements.
      "practitioner-assisted-intake.spec.ts",
      // The studio's real live consent forms completed inside the intake:
      // required treatment checkbox, photo Accept/Deny (both completing), and
      // the stale-template refusal.
      "intake-live-consent-forms.spec.ts",
      // Chloe's actual route (Client -> Health & Forms -> View intake): the
      // recorded intake consent AND the current portal photo status, which no
      // helper test could prove because the gap was a mounting location.
      "intake-review-consent-visibility.spec.ts",
      // The diabetes / thyroid subtype conditionals: absent until the parent
      // condition is reported, required once it is, hidden again on retraction,
      // and read back truthfully on the practitioner review grid.
      "intake-diabetes-thyroid-subtypes.spec.ts",
      // 0340: one intake through every legitimate browser writer in order
      // (token save, token submit, owner review, notes); client and studio
      // never move and the form is never hidden.
      "intake-identity-journey.spec.ts",
    ],
  },
  portal: {
    description: "client portal and tokenised links",
    specs: [
      // UI-05: archiving a portal message now opens the shipped ConfirmDialog
      // instead of window.confirm. Filed in `portal` because PATH_TO_GROUP maps
      // /portal/i here, so a diff to the portal-messages card actually runs it —
      // the targeting lesson from #721.
      "ui05-native-confirm-retirement.spec.ts",
      "appointment-token-hash.spec.ts",
      // B7 / 0176: the only browser proof that a policy edited between render
      // and submit is refused, re-presented, and requires a SECOND consent.
      "public-cancel-policy-change.spec.ts",
      // PR #526: the only browser proof of the consent render -> comparand
      // -> submit chain (stale-form refusal + photo deny).
      "portal-consent-signing-integrity.spec.ts",
      // EMERG-PORTAL-REBOOK-01: the only browser proof that an authenticated
      // returning client can create an appointment at all — including the
      // all-caught-up client the card used to be invisible to — plus the
      // cross-studio isolation of that surface. Filed in `portal` because
      // PATH_TO_GROUP maps /portal/i here, so a diff to the rebooking action,
      // the card or the portal page actually runs it.
      "portal-rebook.spec.ts",
      "portal-rollout.spec.ts",
      "personal-notes-bullets-mobile.spec.ts",
      "pinned-note-edit-mobile.spec.ts",
    ],
  },
  booking: {
    description: "public booking and appointment lifecycle",
    specs: [
      "ui01g-cluster-b-touch-floor.spec.ts",
      "client-booking-outside-hours.spec.ts",
      // BOOK-NEXT-FAST-01: the public "Next available" press — acknowledgement,
      // the day it lands on, that day's slots, and one-press-one-request. It is
      // the /book/[slug] surface, so it belongs with the other public booking
      // specs rather than with the shell interaction family.
      "book-next-available-fast.spec.ts",
      // The public page after a staff change still lists the opening one buffer after an existing visit.
      "public-booking-after-staff-change.spec.ts",
      // 0171: the public reschedule v2 contract (policy hash, exclusion,
      // duration authority, same-time, duplicate submit, post-commit success).
      "public-reschedule-v2.spec.ts",
      // UI-03: the reschedule submit must expose WHY it is disabled. Beside
      // public-reschedule-v2.spec.ts because it drives the same surface.
      //
      // It was first filed with the shared interaction specs, on the reasoning
      // that it proves a control contract rather than a workflow. Codex was
      // right that this is wrong: group membership decides which TARGETED lane
      // runs a spec, and a booking-only diff — a change to RescheduleForm
      // itself — would not have run it. Where a spec is proved matters less
      // than which diffs are allowed to break it unnoticed.
      "ui03-blocked-reason.spec.ts",
      "manual-override-buffer-booking.spec.ts",
      "move-appointment-custom-time.spec.ts",
      "move-appointment-mobile-submit.spec.ts",
      "move-appointment-responsive.spec.ts",
      // HON-124 item 7. The Move appointment dialog's buttons: hover, pressed, keyboard focus, tap size. Never confirms a move.
      "move-dialog-feedback.spec.ts",
      "safe-willow-appointment-lifecycle.spec.ts",
      "create-plan-from-appointment.spec.ts",
      // P0 emergency: the new-client waitlist admission gate on the PUBLIC
      // booking page (waitlist UX for new clients, untouched booking UX for
      // existing clients, and the zero-business-write contract).
      "new-client-waitlist.spec.ts",
      // The invitation answer must survive its own revalidation: the row
      // moves waiting -> invited, the composer unmounts, and the delivery
      // disposition must still be on screen. Same waitlist surface, same group.
      "waitlist-invitation-delivery-status.spec.ts",
      // The owner reaches invite-beyond-the-estimate through normal navigation, confirms once, and every chosen client is sent exactly once.
      "waitlist-over-invite.spec.ts",
      // HON-124 item 7: the recipient chooser's six buttons show hover, pressed and focus, and are 44px under a coarse pointer. No selection is made and nothing is sent.
      "recipient-chooser-feedback.spec.ts",
      // At an estimate of zero, Send asks first; Cancel sends nothing and Invite anyway sends one invitation (desktop and phone).
      "waitlist-invite-anyway.spec.ts",
      // HON-109 option (e): rows hydrate when reached; keyboard and pointer each record exactly once.
      "hon109-waitlist-lazy-rows.spec.ts",
      // SENTRY-BOOKING-ERR-01: the /book/[slug] error boundary contains a failed
      // or stale Server Action and recovers. A diff to app/book/** selects this
      // group, which is the diff that can break it.
      // F2: /settings/booking shows a fixed sentence for any ?error= value, never
      // the query's own text. Here because settings/booking/actions.ts selects
      // this group.
      "settings-booking-error-param.spec.ts",
      // HON-124 item 11: the booking-link copy control on an iPhone-sized viewport: Copied only after the write, a calm failure message with the
      // link text selected, and keyboard-only operation. Here because settings/booking/** selects this group.
      "settings-booking-copy-mobile.spec.ts",
      // Team settings: invite a receptionist, see it pending, cancel it; the front desk list and Deactivate.
      "team-invite-receptionist.spec.ts",
      // HON-124 item 19: a refused settings save explains the next step and shows no raw error text (production build).
      "settings-action-errors-mobile.spec.ts",
      // HON-124 item 14: destructive staff actions (revoke an invitation, remove a team member, cancel an appointment) ask first through the confirm dialog.
      "confirm-dialogs-mobile.spec.ts",
      // Receptionist onboarding across Team settings, acceptance and the desk (desktop and iPhone, about 6 minutes with the build). Kept out of the always-run
      // calendar lane on purpose: the targeted lane is already near its measured budget.
      "receptionist-onboarding-flow.spec.ts",
      "public-booking-error-containment.spec.ts",
      "public-booking-slot-read-failure.spec.ts",
      // TWILIO-EGRESS-FAKE (MSG-006): a public booking with SMS consent reaches
      // the confirmation SMS, and the lane's Twilio egress fake answers it
      // in-process. The booking surface is what drives the send.
      "twilio-egress-fake.spec.ts",
    ],
  },
  calendar: {
    description: "calendar surfaces, services and colours",
    specs: [
      "service-calendar-color-mobile.spec.ts",
      "service-discard-while-saving.spec.ts",
      "service-order-and-colors.spec.ts",
      "disinfectant-notification.spec.ts",
      // Appointment preparation memory on the calendar detail screen: the
      // newest-CHARTED selector at the appointment boundary, the complete
      // per-area setup + outcomes, and the full practitioner narrative.
      "appointment-prep-memory.spec.ts",
      // The practitioner week runs Sunday → Saturday, and the SAME Sunday
      // boundary drives the data range: a grid that starts Sunday while the
      // query starts Monday loses the Sunday appointment silently.
      "calendar-week-starts-sunday.spec.ts",
      // HON-131: Find time's 7-day window is stated and checked beside the field; weeks two to six are searchable; selections kept; nothing booked.
      "calendar-find-time-window.spec.ts",
      "desk-calendar.spec.ts",
      "desk-finder-and-isolation.spec.ts",
      "receptionist-repeat-signin.spec.ts",
      // Owner review of practitioner assignments (#1330): reached from the Calendar toolbar and Team settings, real status
      // (date passed vs treatment recorded), owner-only, and read-only unless the owner presses Change practitioner.
      "review-assignments-navigation.spec.ts",
      // The same link hidden for a solo owner with nothing to review, shown otherwise (Sam, 2 Nov).
      "review-link-solo-owner.spec.ts",
      // HON-48 team day layout matrix (opt-in: self-skips unless CAL_LAYOUT_E2E=1, so a targeted lane lists them but runs nothing).
      // #1424 own-calendar-first default, 1280/390 matrix (opt-in: self-skips unless CAL_OWN_FIRST_E2E=1, so a targeted lane lists it but runs nothing).
      "calendar-own-first.spec.ts",
      "calendar-day-layout.spec.ts",
      // HON-124 item 7. Settings > Profile > Calendar feed buttons: hover, pressed, keyboard focus, tap size. Never makes or shows a feed link.
      "calendar-feed-feedback.spec.ts",
      // HON-124 item 7. The Quick Book drawer's buttons: hover, pressed, keyboard focus, tap size.
      "quick-book-feedback.spec.ts",
      // HON-124 item 7. The appointment page's links: hover, pressed, keyboard focus, tap size.
      "appointment-detail-feedback.spec.ts",
      "calendar-day-layout-single.spec.ts",
      // HON-48 team day view: five synthetic practitioners in one-column-per-
      // practitioner layout, Los Angeles date boundaries, same-practitioner
      // conflict refusal, member create scope and the phone scroll box.
      "team-day-view.spec.ts",
      // HON-48 five-user proof: five synthetic practitioners, simultaneous bookings with one winner, studio isolation, moves, blocks, returning-client lookup,
      // and iPad/iPhone selection. REQUIRED: these run whenever the calendar group is selected (about 3 minutes of serial browser time).
      // HON-106: the live bell count, two sessions and the role/studio isolation, 1440 and 390.
      "notifications-live-bell.spec.ts",
      "hon48-five-user-booking.spec.ts",
      "hon48-five-user-moves-blocks.spec.ts",
      "hon48-five-user-denial.spec.ts",
      "hon48-returning-client-lookup.spec.ts",
      "hon48-tablet-phone-selection.spec.ts",
      // HON-48 Week and Month per practitioner (five synthetic practitioners with different booking counts, a moved booking, a lunch block,
      // a crowded day) at desktop width and at iPhone width. REQUIRED, like the five above.
      "hon48-week-month-per-user.spec.ts",
      // HON-48 commit-visibility measurement rig (opt-in: self-skips unless HON48_TIMING_E2E=1).
      "hon48-commit-visibility-timing.spec.ts",
    ],
  },
  owner_admin: {
    description: "owner/admin, onboarding, studio setup and capacity",
    specs: [
      "cancellation-fee-rules.spec.ts",
      // The shared Button: a disabled one shows no hover or pressed change, an enabled one still does (Save rules, never clicked).
      "disabled-button-feedback.spec.ts",
      "invitation-reconciliation.spec.ts",
      "invite-only.spec.ts",
      // Connected practitioner journey (opt-in: self-skips unless MULTI_PRACTITIONER_JOURNEY_E2E=1, so a targeted lane lists it but runs nothing).
      "practitioner-journey.spec.ts",
      // HON-44: a practitioner's Settings and navigation lack the owner-managed sections, each restricted URL is refused in place, intake
      // review and a missing-form request still work from an assigned visit, and the owner keeps everything (desktop and iPad portrait).
      "practitioner-settings-boundary.spec.ts",
      // FETT photos (HON-43): Photos-tab grid thumbnails survive a reload and
      // the 60 s signed-URL expiry. Here and not in `sessions` for UI-04's two
      // reasons: /clients/** has no PATH_TO_GROUP pattern (a photo diff already
      // runs extended) and `sessions` carries a cost pin. Needs REAL storage,
      // so it SELF-SKIPS in CI (no storage-api); its evidence is a local run.
      "fett-photos-thumbnail-recovery.spec.ts",
      // ENG-002: Photos-tab upload accepts JPEG/PNG/WebP and refuses SVG/HEIF.
      // Same placement and same self-skip as the spec above; both run for real
      // in the non-required `storage photos` job, which has storage-api.
      "treatment-image-upload-formats.spec.ts",
      // FETT photos (HON-43), 0232: the Before/After label end to end at phone
      // width (upload, keyboard relabel/clear, the visit sections) and the
      // receptionist refusal. Same group and the same reasons as the recovery
      // spec above; it uploads, so it SELF-SKIPS in CI (no storage-api).
      "fett-photo-labels.spec.ts",
      "fett-photo-privacy.spec.ts",
      // HON-43 upload retry: a dropped upload stays selected and Retry stores it once (phone + desktop). Uploads, so it SELF-SKIPS without storage-api.
      "fett-photo-upload-retry.spec.ts",
      // ID photo set/replace/remove on the client profile/Photos surface:
      // same group as thumbnail recovery, with the same real-storage
      // requirement (self-skips in CI without storage-api). Does not add to
      // the sessions targeted-lane cost pin.
      "fett-client-portrait.spec.ts",
      "fett-session-photos-handoff.spec.ts",
      // OWNER-CAP Slice 1: /dashboard/capacity. This group's stated scope is
      // already "owner/admin, onboarding, studio setup AND CAPACITY", and the
      // spec is exactly an owner-authority surface — an owner reaches the
      // briefing, an ordinary practitioner is refused it, and the owner-only
      // entry is not advertised in search. No new group: the taxonomy fits.
      "owner-practice-capacity.spec.ts",
      // 0339 (owner-only writes on services and consent wording): the owner still edits services and consent wording
      // through the shipped actions; a practitioner is shown no edit control.
      "owner-only-catalog-edit.spec.ts",
      // HON-124 item 7. The client profile's links: hover, pressed, keyboard focus, tap size. Follows none of them.
      "client-profile-feedback.spec.ts",
      // HON-100: the owner's Statements month controls (arrow, picker, Back/Forward, reload) all name the same month. Owner-only read surface.
      "statements-month-navigation.spec.ts",
      // HON-124 (print): the statement, the record-keeping sections and the clinical-notes export print as the document alone, unclipped and readable, on Letter and A4.
      "print-layout.spec.ts",
      // REL-001: the authenticated app-shell error boundary, including the
      // auth-gate invariants (anonymous still bounces to /login, redirect() and
      // notFound() are not converted into a generic retry screen). It sits with
      // invite-only.spec.ts because this group is where the shell/auth-gate
      // family already lives. Deliberately NOT in `smoke`: that group runs on
      // every targeted PR, and the count pinned in
      // tests/ci/browser-selection.test.ts tracks that lane's cost. Any diff
      // that can reach this boundary is unattributable application code, which
      // already fails safe to EXTENDED coverage, so the spec runs whenever it
      // matters.
      "authenticated-route-error-containment.spec.ts",
      // DAT-002 (E-GAPS): a REAL read failure (a revoked SELECT grant on the
      // disposable stack) reaches the dashboard boundary, the /records section
      // refusal and the global-search refusal, never 0 or empty. Beside the
      // boundary spec above for the same reason: it proves the shell-wide
      // refusal family, and any diff that can reach it is unattributable
      // application code that already fails safe to EXTENDED.
      "dat-002-read-failure-refusal.spec.ts",
      // HON-124 item 7. Record Keeping: section menu, stock tabs, Trace usage and the back link show hover, pressed, keyboard focus, tap size.
      "records-feedback.spec.ts",
      // HON-124 item 7. Record Keeping rows: the sterile and disinfectant row disclosures, their Edit/History summaries and in-row links. Never opens an edit.
      "records-rows-feedback.spec.ts",
      // UI-01: the shared pending-navigation primitive, a sibling concern to
      // the app-shell error boundary above it — PendingLink is what every
      // query-only navigation (day nav, period pills, calendar toolbar) has
      // instead of a route boundary, which structurally cannot render for
      // them. Same placement and same reasoning as the line above: the shell
      // family lives here, and NOT in `smoke`, because any diff that can reach
      // this mechanism is unattributable application code that already fails
      // safe to EXTENDED.
      "perceived-speed.spec.ts",
      // HON-109: the Analytics controls' press acknowledgement (PendingLink / PendingGetForm), same shared vocabulary as the line above.
      "hon109-analytics-feedback.spec.ts",
      // HON-109: the Analytics filter selects always show the applied values after any navigation (Clients: sort, chip, page, Back).
      "hon109-analytics-filters-applied.spec.ts",
      // RESP-CLIENT-INTAKE-01: the same primitive as the line above, adopted on
      // the clinical navigation controls (Client Profile -> Log session /
      // previous session / intake / photos, Intake -> client) and the two raw
      // <a> controls converted to soft navigations. Grouped HERE and not in
      // `sessions`, for the reason perceived-speed gives: the claim under test
      // is the shared pending-navigation vocabulary, which any application diff
      // can reach, so it belongs in the family that fails safe to EXTENDED.
      // Its destinations happen to be clinical, but its subject is the shell.
      "resp-client-intake-01-nav-ack.spec.ts",
      // UI-R01: the interaction foundations (press acknowledgement, the shared
      // spinner, geometry stability). Sits beside perceived-speed.spec.ts for
      // the same reason it gives above — this is the shell-wide interaction
      // vocabulary, reachable from any application diff, so it belongs in the
      // family that fails safe to EXTENDED rather than in `smoke`.
      "ui-r01-interaction-foundations.spec.ts",
      // UI-R02: the DANGER family's press, browser-proved on a real
      // solid-danger control (client archive). Same group and same reasoning
      // as the line above — it measures the shared interaction vocabulary, not
      // one workflow, so any application diff can reach it.
      "ui-r02-danger-press.spec.ts",
      // UX-01 Quick Wins: the day-nav current state, the shell's
      // current-section state, the two flagship controls reaching the touch
      // floor, and the postcare dialogs' keyboard contract. Grouped HERE for
      // the reason perceived-speed gives above — it measures the shell-wide
      // interaction vocabulary rather than one workflow, and its surfaces span
      // dashboard, records, calendar and settings, so any application diff can
      // reach it. Filing it under one of those page groups would under-run it.
      "ux01-quick-wins.spec.ts",
      // UI-02: status text equivalents, proved by computed accessible name.
      // Same group and reasoning again — an accessibility contract on shared
      // status marks, reachable from any application diff.
      "ui02-status-text-equivalent.spec.ts",
      // UI-04: unarchive pending + touch floor on both consumers of
      // unarchiveClientAction (/clients/[id]/edit, /clients?view=archived).
      //
      // WHY HERE AND NOT `sessions`, WHICH IS WHERE THE OTHER CLIENT-SURFACE
      // SPECS LIVE. Two facts decided it:
      //
      //   1. `app/(app)/clients/**` matches NO PATH_TO_GROUP pattern, so a
      //      client-only diff falls through to the unattributed EXTENDED
      //      fallback — the same hole the OWNER-CAP note records for the
      //      capacity page. This spec therefore already runs for every diff
      //      that can actually break it, via extended, whatever group it is in.
      //   2. `sessions` IS part of the targeted selection
      //      (calendar + sessions + smoke) that browser-selection.test.ts pins
      //      at 36 as a deliberate COST pin, because that lane has been
      //      cancelled at its ceiling before.
      //
      // Filing it in `sessions` would therefore have charged six new cases to a
      // hot lane for ZERO targeting benefit: a charting diff cannot break
      // unarchive. `owner_admin` already carries quick-import.spec.ts — client
      // records administration — and archiving a client is records admin rather
      // than charting.
      //
      // I did NOT add a /clients/ path pattern to close fact 1. Today those
      // diffs run everything, which is safe; a pattern would NARROW them from
      // extended to one group, and that is a coverage decision for every client
      // diff in the repository, not a presentation slice's to take in passing.
      "ui04-unarchive-pending.spec.ts",
      // HON-58 / #1292: the clients directory click journey (search, filter, sort, page,
      // overview, book, back, close, Escape, clear) at desktop and phone width. Same group
      // and reasoning as UI-04: /clients/** has no PATH_TO_GROUP pattern.
      "clients-directory-journey.spec.ts",
      // Custom client groups were removed and their tables never applied: the standard directory for an owner and a
      // practitioner at desktop and phone width, with no group control, warning or route. Same group and reasoning.
      "clients-directory-without-groups.spec.ts",
      // #1328 + 0281: the three client-save paths (profile edit with its name revision and audit row, the
      // stale-conflict refusal, the legal-name save and its conflict) at 1280 and 390. Same group and reasoning:
      // /clients/** has no PATH_TO_GROUP pattern.
      "client-profile-save.spec.ts",
      "client-note-drafts.spec.ts",
      // HON-124 item 7. The client form's buttons and links: hover, pressed, keyboard focus, 44px.
      "client-form-feedback.spec.ts",
      "client-form-saved-inline.spec.ts",
      // FETT photos (#892): the photo surface's mounted 44px floor at phone width
      // and the deactivated-practitioner denial. Filed here for the same two
      // reasons as UI-04 above: /clients/** has no PATH_TO_GROUP pattern, so a
      // photo diff already runs extended, and `sessions` carries a cost pin.
      "fett-photos-touch-floor.spec.ts",
      "new-studio-wizard.spec.ts",
      "onboarding.spec.ts",
      "quick-import.spec.ts",
      "welcome-email-admin.spec.ts",
      // HON-124 item 7. Settings > Consent forms buttons: hover, pressed, keyboard focus, tap size.
      "consent-templates-feedback.spec.ts",
      // HON-124 item 7. The six admin header controls: hover, pressed, keyboard focus, 44px, no sideways scroll at 390 px.
      "admin-nav-feedback.spec.ts",
      // HON-62: the weekly-hours editor's native time inputs (keyboard
      // entry, touch tap, save/reload, untouched existing hours).
      "availability-hours-editor.spec.ts",
      // HON-124 item 7. Settings > Availability buttons: hover, pressed, keyboard focus, tap size.
      "availability-feedback.spec.ts",
      // HON-124 item 4: availability Remove shows activity and ignores a second press.
      "pending-states-mobile.spec.ts",
      // HON-62 WebKit discriminator: bare time inputs, no app. It skips outside the
      // non-required WebKit project, so it is a no-op wherever this group runs.
      "webkit-time-input-key-probe.spec.ts",
      "practitioner-availability-compat.spec.ts",
      // SCH-001: an owner booking for another practitioner emails that
      // practitioner (fake Resend capture ledger) and the detail page names them.
      "assigned-practitioner-mail.spec.ts",
      "practitioner-booking-studio-b.spec.ts",
      "practitioner-quick-book-studio-b.spec.ts",
      "practitioner-reassignment-studio-b.spec.ts",
      "practitioner-schedule-owner.spec.ts",
      "practitioner-schedule-studio-b.spec.ts",
    ],
  },
  marketing: {
    description: "public marketing site",
    specs: [
      "marketing-homepage.spec.ts",
      "marketing-pages.spec.ts",
      "public-pages-contact-faq-mobile.spec.ts",
      // MKT-02B. The homepage film: lazy-until-asked, no autoplay under either
      // motion preference, and the poster being preloaded eagerly. Filed here
      // rather than in `smoke` on purpose — it is heavier than a smoke case
      // (it decodes video) and nothing outside the marketing surface can break
      // it.
      "marketing-homepage-film.spec.ts",
      // HON-84. The public /demo form still succeeds for a visitor and saves one lead with one alert row.
      "public-lead-forms.spec.ts",
      // HON-124 item 13. Back to top on the long public pages: keyboard-operable, focus restored, reduced motion honoured.
      "back-to-top.spec.ts",
    ],
  },
  responsive: {
    description: "cross-cutting responsive behaviour",
    specs: [
      "mobile-ux.spec.ts",
      // The desktop header cluster fits at every width from 1024 up for the widest case (owner, Waitlist link,
      // a name that fills the 12ch cap): no sideways page scroll, account button never clipped.
      "header-cluster-fit.spec.ts",
      // SIGNOUT-01: the authenticated Sign out path on BOTH shells, proved by
      // real session destruction in auth.sessions rather than by a pathname.
      //
      // WHY HERE AND NOT `owner_admin`, WHERE THE REST OF THE SHELL/AUTH-GATE
      // FAMILY LIVES (invite-only, authenticated-route-error-containment).
      // Because SELECTION, not taxonomy, decides whether a proof ever runs:
      //
      //   * `app/(app)/MobileMenu.tsx` matches the /mobile/i rule below, so a
      //     MobileMenu-only diff IS attributed, the extended fallback does not
      //     fire, and it selects `responsive` + `smoke`. Filed under
      //     `owner_admin`, this spec would have been SKIPPED for a diff to one
      //     of the two components it exists to protect.
      //   * `app/(app)/AccountMenu.tsx` and `app/(app)/dashboard/actions.ts`
      //     match no rule, so they fall through to EXTENDED and run it anyway.
      //
      // Filing it here covers both directions with no new path rule. The
      // alternative — an exact AccountMenu path rule — would NARROW that file
      // from extended to one group, which is a coverage REDUCTION and the same
      // trade the ui04 note above declines to make for /clients/.
      //
      // Deliberately still not in `smoke`: that group runs on every targeted PR
      // and its size is a pinned cost.
      "signout-session-destruction.spec.ts",
      // SIGNOUT-02 rides with it, for the same reasons in the same order: it
      // drives BOTH shells, and the only file it adds — app/(app)/SignOutMenuItem.tsx
      // — matches no path rule, so a diff touching just the leaf falls through
      // to EXTENDED and runs this anyway. Same group, so the two specs can
      // never be selected apart: a change that runs one and skips the other
      // could ship a control that acknowledges beautifully and no longer signs
      // anybody out, which is exactly the pair of facts SIGNOUT-01 learned had
      // to be checked together.
      "signout-acknowledgement.spec.ts",
      // HON-124 PR 1. Both phone menus (keyboard + touch, aria-current, Escape
      // focus return), the skip link on the marketing and app shells, the app's
      // sticky header against anchors and upward focus, and the public booking
      // progress / double-press / taken-time feedback at 390x844. Books
      // publicly, so it is also in PUBLIC_BOOKING_SPECS below.
      "hon124-nav-booking-mobile.spec.ts",
      // HON-124 item 7. Hover, pressed and keyboard-focus feedback on the shared nav rows and footer links.
      "hon124-hover-states.spec.ts",
    ],
  },
  google: {
    description: "Google Calendar surfaces (fake Google)",
    specs: ["google-calendar-connection.spec.ts", "google-calendar-integrations.spec.ts"],
  },
};

/**
 * Path → group. Order matters only for readability; all matches accumulate.
 * SHARED paths deliberately map to `EXTENDED` (everything), because a shared
 * helper can affect any workflow and filename proximity alone would miss it.
 */
import { GOLDEN_PATHS, goldenPathsFor } from "./golden-paths.mjs";
import { fileURLToPath } from "node:url";
import { buildImportGraph, reachingEntries } from "./import-graph.mjs";

export const EXTENDED = "__extended__";

const SHARED_PATTERNS = [
  // Changing CI itself can alter how every lane runs, so it must not be able
  // to narrow browser coverage. Without this a workflow change would set
  // full_matrix_required=true while selecting NO browser group: the lane
  // would be skipped exactly when the most caution is warranted.
  /^\.github\/workflows\//,
  /^scripts\/(classify-changes|browser-groups|import-graph|ci-plan|test-dependencies|docs-paths|verify-prepush)\.mjs$/,
  /^e2e\/helpers\//,
  /^playwright\.config\./,
  /^lib\/supabase\//,
  /^lib\/auth\//,
  /^middleware\./,
  /^app\/layout\.tsx$/,
  /^app\/globals\.css$/,
  /^components\/(ui|layout|shell)\//,
  /^package(-lock)?\.json$/,
  /^tsconfig/,
  /^next\.config\./,
];

/**
 * SPECS THAT BOOK THROUGH THE PUBLIC FORM (/book/<slug>) or call the public
 * booking action and commands. Found by auditing e2e/ and e2e-payment/ for the
 * bookAppointment helper, navigation to /book or /b/, and the action/command
 * names (1132-COVERAGE-AUDIT). A diff to the public booking action or its
 * booking helpers selects EVERY GROUP that holds one of these.
 *
 * WHY THIS EXISTS. Group membership files a spec under the surface it proves,
 * and PATH_TO_GROUP maps a path to its own surface. The public booking action
 * matched only `booking`, so appointment-token-hash and public-cancel-policy-
 * change (`portal`) and mobile-ux (`responsive`) - which book through that very
 * form - were never selected for a change to it (#1132 ran 44 specs and none of
 * the three). A runtime change to a surface many workflows book through needs
 * every one of them, not the ones whose FILENAME is nearby. The #1131 miss was
 * the same class.
 *
 * tests/ci/classify-changes.test.ts pins the list against a scan of e2e/, so a
 * new spec that books publicly cannot be left out.
 */
export const PUBLIC_BOOKING_SPECS = [
  "appointment-token-hash.spec.ts",
  "book-next-available-fast.spec.ts",
  "core-memory-loop.spec.ts",
  "dashboard-treatment-memory-inline.spec.ts",
  "hon124-nav-booking-mobile.spec.ts",
  "mobile-ux.spec.ts",
  "move-appointment-custom-time.spec.ts",
  "move-appointment-mobile-submit.spec.ts",
  "move-appointment-responsive.spec.ts",
  "new-client-waitlist.spec.ts",
  "new-studio-wizard.spec.ts",
  "onboarding.spec.ts",
  "perceived-speed.spec.ts",
  "portal-rollout.spec.ts",
  "public-booking-after-staff-change.spec.ts",
  "public-booking-error-containment.spec.ts",
  "public-booking-slot-read-failure.spec.ts",
  "public-cancel-policy-change.spec.ts",
  "public-pages-contact-faq-mobile.spec.ts",
  "public-reschedule-v2.spec.ts",
  "safe-willow-appointment-lifecycle.spec.ts",
  "safe-willow-contract.spec.ts",
  "twilio-egress-fake.spec.ts",
  "ui-r01-interaction-foundations.spec.ts",
  "ui03-blocked-reason.spec.ts",
];

/**
 * HON-73. A vitest file: it runs only in the unit lane, and no browser suite (e2e/, e2e-payment/, e2e-google/, e2e-mobile/) or Playwright
 * config imports one; tests/ci/browser-selection.test.ts re-proves that against the tree. Before this, PATH_TO_GROUP matched words in the
 * test's FILENAME ("admin", "calendar", "appointment", "import"), so #1563, fifteen unit-test files and a receipt, ran 111 of 188 browser
 * specs on four targeted shards plus the WebKit and storage-photos lanes. Helpers under tests/ are NOT matched and keep their old selection.
 */
export const VITEST_TEST_FILE = /^tests\/.+\.test\.tsx?$/;

/** Source paths that ARE the public booking surface: the action and the booking helpers. */
export const PUBLIC_BOOKING_PATTERNS = [/^app\/book\//, /^lib\/booking\//];

const PATH_TO_GROUP = [
  { group: "intake", patterns: [/intake/i] },
  { group: "portal", patterns: [/portal/i, /pinned[-_]?note/i, /personal[-_]?note/i] },
  { group: "booking", patterns: [/booking/i, /appointments?/i, /reschedule/i, /\bbook\b/i, /treatment-plans/i] },
  // UI-06. `appointment-prep-memory-card` is matched by the BOOKING rule's
  // /appointments?/i purely because of its filename, and by nothing here — so a
  // diff touching it selected `booking` + `smoke` and never ran
  // ui06-dashboard-chrome.spec.ts, which lives in `sessions` and exists to
  // prove that card. Registering a spec in a group is only half the job; the
  // CHANGED PATH has to select that group. Same hole the OWNER-CAP note below
  // records for the capacity page, and the third time this class has been
  // caught in this stack.
  //
  // The pattern is ANCHORED TO THE CARD rather than a bare /prep[-_]?memory/i,
  // following the OWNER-CAP precedent in this file. A loose pattern would also
  // capture app/(app)/dashboard/prep-memory-read.ts and
  // lib/sessions/appointment-prep-memory.ts, and the first of those currently
  // falls through to EXTENDED — so a loose rule would NARROW that file's
  // coverage from everything to one group. Additive only: the card already
  // selected `booking`, and now also selects `sessions`.
  //
  // Its sibling last-treatment-memory-card already reaches `sessions` via
  // /treatment[-_]?memory/i. before-today-card still matches no rule and keeps
  // its EXTENDED fail-safe; that is pre-existing behaviour for an
  // unattributable path, and narrowing it would reduce coverage, so it is
  // reported rather than changed here.
  { group: "sessions", patterns: [/sessions?\//i, /charting/i, /electrolysis/i, /laser/i, /session[-_]?block/i, /probe/i, /observation[-_]?chip/i, /treatment[-_]?memory/i, /clinical[-_]?note/i, /appointment[-_]?prep[-_]?memory[-_]?card/i] },
  // MACHINES (CI-SELECT-01). lib/machines/**, components/machines/** and the Settings -> Machines page matched no rule, so a diff to the MultiPlex
  // load reducer (lib/machines/multiplex-load.ts) fell through to the unattributed fail-safe and ran the whole extended suite: four shards, the
  // storage-photos lane and the WebKit lane, to prove a form that one group's specs drive.
  //
  // WHY THIS IS SAFE, AND WHAT KEEPS IT SAFE. Every app route that imports these files, directly or through other modules, is a SESSIONS route
  // or the Settings -> Machines page, whose browser coverage is machine-real-3g.spec.ts (it visits /settings/machines) in `sessions`.
  // tests/ci/browser-selection.test.ts walks the real import graph and FAILS if a new route starts importing a mapped file without selecting
  // `sessions` itself, so the mapping cannot silently narrow coverage as the code grows.
  //
  // TWO FILES ARE DELIBERATELY LEFT OUT and keep the extended fail-safe: legacy-machine.ts and profile-contract.ts are also imported by the
  // client page (app/(app)/clients/[id]/page.tsx) and the data export (app/(app)/settings/data/**), which match no group.
  { group: "sessions", patterns: [/^lib\/machines\/(?!legacy-machine\.ts$|profile-contract\.ts$)/, /^components\/machines\//, /^app\/\(app\)\/settings\/machines\//] },
  // CI-SELECT-02. ROUTES whose browser coverage is named by the specs themselves, so the import graph can reach through them.
  //   - the owner's Analytics screens (/financials/analytics/**): the only spec that drives them is statements-month-navigation.spec.ts, in
  //     owner_admin.
  //   - the receptionist Desk (app/(desk)/**): desk-calendar.spec.ts and desk-finder-and-isolation.spec.ts are in calendar and booking, and the
  //     receptionist onboarding specs that sign into it in booking and calendar as well.
  // The rule maps ONLY these route directories. Everything they import is attributed by scripts/import-graph.mjs from the routes that reach it
  // (selectBrowserGroups, step "graph"), and tests/ci/graph-selection.test.ts re-proves that against the real tree on every change.
  //
  // THE DASHBOARD IS DELIBERATELY NOT MAPPED, although its thirteen dashboard-* specs all live in `sessions`. Thirty-one specs across six groups
  // land on /dashboard, so a render fault in ANY dashboard component breaks specs outside `sessions`; attributing it to `sessions` would be the
  // narrowing the test "ONE unattributable app file forces extended" records as WRONG (24 specs instead of all). Everything that only the
  // dashboard page reaches (lib/dashboard, the dashboard components and, through them, the Checkout modal) therefore stays on the extended
  // fail-safe. Quick Checkout's own browser coverage is e2e-payment/quick-checkout-payment.spec.ts, which the `payment` rule already selects.
  { group: "owner_admin", patterns: [/^app\/\(app\)\/financials\/analytics\//] },
  { group: "calendar", patterns: [/^app\/\(desk\)\//] },
  { group: "booking", patterns: [/^app\/\(desk\)\//] },
  { group: "calendar", patterns: [/calendar/i, /\bservices?\b/i, /disinfectant/i] },
  // OWNER-CAP Slice 1. Registering the SPEC in the group above is only half the
  // job: selection maps CHANGED PATHS to groups, and the capacity page matched
  // no rule at all, so a diff touching it fell through to the unattributed
  // EXTENDED fallback and the new spec would only ever have run as part of
  // "everything". These two patterns are deliberately anchored//specific rather
  // than a bare /capacity/i, which would also catch the unrelated studio
  // capacity-toggle helpers.
  { group: "owner_admin", patterns: [/^app\/\(app\)\/dashboard\/capacity\//, /owner-capacity/i, /owner-practice-capacity/i, /statements-month-navigation/i, /onboarding/i, /invitation/i, /invite/i, /\badmin\b/i, /practitioner/i, /studio/i, /import/i] },
  { group: "marketing", patterns: [/^app\/\(marketing\)/, /marketing/i] },
  { group: "google", patterns: [/google[-_]?calendar/i] },
  { group: "responsive", patterns: [/mobile/i, /responsive/i] },
];

/** All spec files for a set of group names, deduplicated and sorted. */
export function specsForGroups(groups) {
  if (groups.includes(EXTENDED)) return null; // null = run everything
  const out = new Set();
  for (const g of groups) {
    for (const s of BROWSER_GROUPS[g]?.specs ?? []) out.add(s);
  }
  return [...out].sort();
}

/**
 * Most selected spec files one TARGETED shard should carry.
 *
 * Measured on CI, 2-5 Dec 2026 (22 targeted runs): setup ~180-262s, the
 * `next build` inside Playwright's webServer ~210-240s, then ~17s of tests per
 * selected spec. #1563's run 47455959776 put 111 specs on three shards (~37
 * each) and cut shard 1 at its 19 min ceiling on both attempts, with all 134
 * of its tests passed and none failed; 97 specs on three took 17.1 min. Split
 * four ways, the slowest shard of that same 111-spec selection projects to
 * 16.7 min from its own per-file JUnit times (Playwright's own --list split).
 */
export const TARGETED_SPECS_PER_SHARD = 25;

/** Extended runs the whole suite on this many shards. */
export const EXTENDED_SHARDS = 4;

/**
 * Shard count for the browser lane. Extended is always EXTENDED_SHARDS.
 * Targeted keeps its three for ordinary selections and adds a shard per
 * TARGETED_SPECS_PER_SHARD specs for large ones, but:
 *  - never more than EXTENDED_SHARDS: a targeted subset must not cost more
 *    runners than the whole suite does;
 *  - never more than the selected file count: `fullyParallel: false` shards
 *    by file, and an empty shard fails "No tests found".
 * Above EXTENDED_SHARDS * TARGETED_SPECS_PER_SHARD specs a shard again
 * carries more than its budget; that is a selection-breadth problem, not a
 * shard-count one.
 */
export function browserShardTotal({ extended, specCount }) {
  if (extended) return EXTENDED_SHARDS;
  const wanted = Math.max(3, Math.ceil(specCount / TARGETED_SPECS_PER_SHARD));
  return Math.max(1, Math.min(specCount, EXTENDED_SHARDS, wanted));
}

/**
 * Decide which browser groups a diff affects.
 * Returns { groups, extended, reason }.
 */
/** Routes whose VISITING specs are all in the groups their path rule names (proved from the specs by tests/ci/graph-selection.test.ts). */
export const VERIFIED_ROUTES = [/^app\/\(app\)\/financials\/analytics\//, /^app\/\(desk\)\//];
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const graphs = new Map();
const graphFor = (root) => {
  if (!graphs.has(root)) graphs.set(root, buildImportGraph(root));
  return graphs.get(root);
};
// What selecting `f` ALONE chooses without the graph: the path rules, plus the public-booking surface (every group holding a spec that books
// through the form). Shared infrastructure is never attributed (null), so a graph answer can never be narrower than a direct selection.
const pathGroupsOf = (f) => {
  const g = new Set();
  if (SHARED_PATTERNS.some((re) => re.test(f))) return g;
  for (const rule of PATH_TO_GROUP) if (rule.patterns.some((re) => re.test(f))) g.add(rule.group);
  if (PUBLIC_BOOKING_PATTERNS.some((re) => re.test(f))) {
    for (const [name, def] of Object.entries(BROWSER_GROUPS)) if (def.specs.some((spec) => PUBLIC_BOOKING_SPECS.includes(spec))) g.add(name);
  }
  return g;
};

/**
 * CI-SELECT-02. The groups an UNATTRIBUTED application file needs, derived from the entries that can execute it, or null when that cannot be
 * proved (not TypeScript, not in the graph, nothing reaches it, e2e/scripts/config import it, or any reaching entry is itself unattributed).
 */
export function deriveGroupsFromGraph(file, root = REPO_ROOT) {
  if (!/^(app|components|lib|hooks)\//.test(file) || !/\.(ts|tsx)$/.test(file)) return null;
  const graph = graphFor(root);
  if (!graph.files.has(file)) return null;
  const { entries, outside } = reachingEntries(graph, file);
  if (outside.length > 0 || entries.length === 0) return null;
  // An import edge proves which routes RUN the file, not which specs VISIT those routes: a spec in any group can navigate to any route, so a
  // route's own group is the answer only where the visiting specs were audited. Every other reaching entry (the calendar, a layout, a shared
  // component's host) stays on the extended fail-safe. tests/ci/graph-selection.test.ts re-proves the audit from the specs' own URLs.
  if (!entries.every((e) => VERIFIED_ROUTES.some((re) => re.test(e)))) return null;
  const groups = new Set();
  for (const e of entries) {
    const g = pathGroupsOf(e);
    if (g.size === 0) return null;
    for (const x of g) groups.add(x);
  }
  return groups;
}

/** group -> reason, for each browser-lane golden path whose code the diff touches. */
export function goldenGroups(files, root = REPO_ROOT) {
  const out = new Map();
  for (const id of goldenPathsFor(files, { codeOnly: true, root })) {
    const p = GOLDEN_PATHS.find((x) => x.id === id);
    if (p.lane !== "browser") continue;
    const spec = p.e2e.replace(/^e2e\//, "");
    const group = Object.entries(BROWSER_GROUPS).find(([, def]) => def.specs.includes(spec))?.[0];
    if (!group) throw new Error(`golden path ${id}: ${p.e2e} is in no browser group. FIX: add it to a group in BROWSER_GROUPS.`);
    if (!out.has(group)) out.set(group, `${group} <- golden path ${id}`);
  }
  return out;
}

export function selectBrowserGroups(files, opts = {}) {
  const list = (files ?? []).map((f) => f.trim()).filter(Boolean);
  if (list.length === 0) {
    return { groups: [EXTENDED], extended: true, reason: "no detectable diff: failing safe to extended coverage" };
  }

  // GOLDEN PATHS (ADR golden-0003). A diff that touches a golden path's code, including a migration that
  // redefines a function its model describes, always runs that path's one end-to-end spec. This only ADDS a
  // group: it is never attribution, so it can neither narrow a selection nor cancel the extended fail-safe.
  const golden = goldenGroups(list, opts.root ?? REPO_ROOT);

  // Docs / ledger / migration-only never need a browser, unless they change a golden path.
  const NON_BROWSER = [/^docs\//, /\.md$/, /^supabase\/migrations\//, /^tests\/(db|migrations|security|audits|scripts|ci)\//, VITEST_TEST_FILE];
  if (list.every((f) => NON_BROWSER.some((re) => re.test(f)))) {
    if (golden.size > 0) return { groups: [...new Set([...golden.keys(), "smoke"])].sort(), extended: false, reason: [...golden.values()].join("; ") };
    return { groups: [], extended: false, reason: "docs / ledger / migration / unit-test-only, no browser coverage needed" };
  }
  // A vitest file is never on a browser suite's import path, so its FILENAME must not pick groups for the rest of the diff either.
  const pathList = list.filter((f) => !VITEST_TEST_FILE.test(f));

  const shared = list.filter((f) => SHARED_PATTERNS.some((re) => re.test(f)));
  if (shared.length > 0) {
    return {
      groups: [EXTENDED],
      extended: true,
      reason: `shared browser/app infrastructure changed (${shared[0]}), a shared helper can affect any workflow, so filename proximity is not enough`,
    };
  }

  const groups = new Set();
  const why = [];
  for (const f of pathList) {
    for (const rule of PATH_TO_GROUP) {
      if (rule.patterns.some((re) => re.test(f))) {
        if (!groups.has(rule.group)) why.push(`${rule.group} <- ${f}`);
        groups.add(rule.group);
      }
    }
  }

  // PUBLIC BOOKING: every group that holds a spec booking through the form.
  const publicBookingChanged = pathList.find((f) => PUBLIC_BOOKING_PATTERNS.some((re) => re.test(f)));
  if (publicBookingChanged) {
    for (const [g, def] of Object.entries(BROWSER_GROUPS)) {
      if (def.specs.some((spec) => PUBLIC_BOOKING_SPECS.includes(spec))) {
        if (!groups.has(g)) why.push(`${g} <- ${publicBookingChanged} (public booking surface)`);
        groups.add(g);
      }
    }
  }

  // A changed spec always selects its own group.
  for (const f of list) {
    const base = f.startsWith("e2e/") ? f.slice(4) : null;
    if (!base) continue;
    for (const [g, def] of Object.entries(BROWSER_GROUPS)) {
      if (def.specs.includes(base)) {
        if (!groups.has(g)) why.push(`${g} <- ${f}`);
        groups.add(g);
      }
    }
  }

  for (const [g, reason] of golden) {
    if (!groups.has(g)) why.push(reason);
    groups.add(g);
  }

  // Fail SAFE on application code we could not attribute to a group.
  //
  // This check is PER FILE, and deliberately so. It used to run only when the
  // whole diff selected ZERO groups, which meant a single co-changed file that
  // DID match a group silently cancelled the safety net for every file that did
  // not. Measured: `app/(app)/dashboard/page.tsx` alone correctly selected
  // extended, but that same file plus one calendar test selected `calendar` +
  // `smoke`, the dashboard, entirely uncovered, because something else in the
  // commit happened to be attributable.
  //
  // The doctrine this restores is the one already written down in CLAUDE.md §3:
  // "Unattributable application code fails safe to extended, NEVER to a narrow
  // group." Attributing a file narrows it on purpose; failing to attribute one
  // must never narrow it by accident.
  const unattributed = list.filter((f) => {
    if (!/^(app|components|lib|hooks)\//.test(f) || PATH_TO_GROUP.some((rule) => rule.patterns.some((re) => re.test(f)))) return false;
    // CI-SELECT-02: not named by a path rule, but the import graph can PROVE which entries execute it.
    const derived = deriveGroupsFromGraph(f, opts.root ?? REPO_ROOT);
    if (!derived) return true;
    for (const g of derived) {
      if (!groups.has(g)) why.push(`${g} <- ${f} (import graph)`);
      groups.add(g);
    }
    return false;
  });
  if (unattributed.length > 0) {
    return {
      groups: [EXTENDED],
      extended: true,
      reason: `application code changed that matches no browser group (${unattributed[0]}), failing safe to extended coverage`,
    };
  }

  if (groups.size === 0) {
    return { groups: [], extended: false, reason: "no browser-affecting paths" };
  }

  // Smoke always accompanies a targeted run: it is the cheapest proof the app
  // still boots and authenticates before the targeted specs are believed.
  groups.add("smoke");
  return { groups: [...groups].sort(), extended: false, reason: why.join("; ") };
}

if (process.argv[1] && process.argv[1].endsWith("browser-groups.mjs")) {
  const files = process.argv.slice(2);
  const r = selectBrowserGroups(files);
  console.log(JSON.stringify({ ...r, specs: specsForGroups(r.groups) }, null, 2));
}
