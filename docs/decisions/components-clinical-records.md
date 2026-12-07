# Decision record: Clinical records, clients and appointments (components)

| Field | Value |
|---|---|
| **Status** | ACCEPTED |
| **Date** | 2026-12-06 |
| **Scope** | `components/` |
| **Source** | Inline code comments retired by comment-ratchet wave 1 (`/delete-comment`). Each entry restates one comment's reasoning and names the file and symbol it governs. |

Code no longer carries these reasons, so this file does. Change the code and the entry together.

## appointment-completion-gating

- `components/appointment/mark-complete-control.tsx` · `MarkAppointmentCompleteControlProps`: Explicitly marking an appointment completed is allowed once the appointment has started, not only after it has ended. No-show keeps its own ends_at rule and its own control. Governs MarkAppointmentCompleteControl's startsAt prop.

## appointment-consultation-notes

- `components/consultation-notes-card.tsx` · `NoteBlock`: ConsultationNotesCard's NoteBlock appends 'latest of N' when more than one note of a kind exists, so the appointment card never reads as the client's whole clinical record; full history stays on the Consultation tab.
- `components/consultation-notes-card.tsx` · `href`: ConsultationNotesCard gives a consultation appointment the primary 'Record consultation notes' action, because that is the visit where the note gets written and not knowing the tab existed was the original problem. Other appointments get a quiet link so the notes are one tap away without competing with Chart session.

## channel-association

- `components/machines/setting-draft-fields.tsx` · `readiness`: Channel association is offered only where the machine contract declares channels and is never required (associationRequired is false by a recorded practitioner ruling). An unassociated group records no association and must never be shown as 'all channels', which would assert a clinical fact nobody entered. Governs the channel picker in SettingDraftFields.

## client-appointment-timeline-actions

- `components/client-appointment-timeline.tsx` · `TimelineActions`: TimelineActions never offers Chart session on cancelled or no-show rows because there is no treatment to record; they still offer View session when a session is linked (a session logged before the appointment was cancelled).

## client-budget-note-drafts

- `components/client-budget-card.tsx` · `ClientBudgetCardUnavailable`: ClientBudgetCardUnavailable shows a saved budget draft's text read-only, with no form, so the draft is never silently invisible and nothing can be saved over budget data the card could not load.
- `components/client-budget-card.tsx` · `draftKey`: ClientBudgetCard starts from latestDraft (text held after a failed flush or saved since page load) before the page's stored draft, so a remount never shows older text than this tab already has.
- `components/client-budget-card.tsx` · `draftKey`: In ClientBudgetCard (HON-130), the saved budget record is written only by the Save button, and that same transaction clears the autosaved draft.
- `components/client-budget-card.tsx` · `draft`: ClientBudgetCard uses one busy flag for Save and Discard; while it is set every control and input is disabled so the two operations can never overlap.
- `components/client-budget-card.tsx` · `locked`: In ClientBudgetCard, level changes are reported to the draft only from the chip press handler, never from an effect on level. Programmatic resets (a confirmed Discard, adopting the other window's level) change level without a typed change and must not start an autosave that would bring the draft back.
- `components/client-budget-card.tsx` · `locked`: ClientBudgetCard is locked while its own busy flag is set or while the draft registry entry reports an operation started by an earlier mount (for example a tab switch mid-Save).
- `components/client-budget-card.tsx` · `locked`: When ClientBudgetCard adopts the other window's draft (Use theirs), the text the person had typed stays on screen as 'Your version' until they dismiss it, so nothing they typed disappears silently.
- `components/client-budget-card.tsx` · `currentFields`: ClientBudgetCard keeps currentFields in a ref refreshed every render, because when a Discard fails its closure is older than the latest typing and must hand the current values back to the draft saver.
- `components/client-budget-card.tsx` · `l`: ClientBudgetCard.touch ignores edits while the card is locked for a Save. Such an edit would reach the draft but not the submitted form, and the settle after a successful Save would then delete it unseen.
- `components/client-budget-card.tsx` · `r`: After a successful Save, ClientBudgetCard makes the saved text the textarea's new default and remounts it, because React resets an uncontrolled field to its default after a successful form action and the box would otherwise snap back to the text it opened with.
- `components/client-budget-card.tsx` · `cur`: When a Discard fails, ClientBudgetCard leaves the card as it was and re-sends the current field values if they differ from the draft's latest, because edits are ignored while a Discard is out and text typed in the frame before the lock never reached the saver.

## client-component-data-minimisation

- `components/client-search.tsx` · `ClientSearchRow`: Every prop of a client component is serialized to the browser, so callers pass ClientSearch only the fields it renders and searches, never whole client rows (DAT-001). Governs the ClientSearchRow type.

## client-last-visit-summary

- `components/last-visit-card.tsx` · `LastVisitCard`: LastVisitCard renders treated areas through the shared AreaSummaries from the strictly-last-session summary, the same output charting and the Sessions tab use; it never recomputes clinical values. Legacy and laser sessions without treatment areas fall back to a pointer to Open session.

## client-profile-conflict-review

- `components/client-form.tsx` · `Props`: ClientForm sends the loaded `baseline` back with an edit so the server writes only fields that really changed, conditionally on the stored values not having moved.
- `components/client-form.tsx` · `scrollTopForMark`: Opening a field's full text in ClientForm brings the differing region into view by setting the text box's own scrollTop. The box scrolls and the page does not, so the staff member keeps their place in the form.
- `components/client-form.tsx` · `inFlight`: ClientForm offers "Apply my change" only once the conflict review panel has actually rendered (`panelRendered`), so overwriting a concurrent change is always a deliberate click.
- `components/client-form.tsx` · `update`: ClientForm clears `possibleDuplicates` on any edit because a changed field may change which records it matches; the duplicate question is asked again on the next save.
- `components/client-form.tsx` · `nv`: When a field the page did not change moved underneath it (it feeds the duplicate check), ClientForm shows the new stored value and lets the staff member look again; it never writes the old value back.

## client-profile-save-feedback

- `components/client-form.tsx` · `Props`: ClientForm `softSave` (HON-109, edit page only) asks the action to return on success instead of redirecting, so "Saved." appears as soon as the server confirms and the form then soft-navigates to the profile; callers without the flag still get a redirect.
- `components/client-form.tsx` · `SAVED_REDIRECT`: ClientForm only navigates to a server-returned address matching `SAVED_REDIRECT` (an in-app client profile path); anything else is ignored and the form just says Saved.
- `components/client-form.tsx` · `inFlight`: ClientForm shows "Saved." only after the server returned ok, and the `inFlight` ref blocks a second submit in the window before React re-renders.
- `components/client-form.tsx` · `inFlight`: ClientForm bounds the pending state with SAVE_CONFIRM_TIMEOUT_MS: if the save never reports back it shows a neutral unconfirmed line, never a success and never a false failure.
- `components/client-form.tsx` · `outcome`: ClientForm wraps setSaved in flushSync because an update after an await inside a transition is otherwise held until the navigation commits (measured ~0.9 s versus a ~0.4 s server answer). router.push stays inside the transition so the form stays closed to a second submit until the profile is applied.
- `components/client-form.tsx` · `outcome`: ClientForm rethrows the server action's redirect untouched; catching it and showing an error produced a false "could not save" flash after a confirmed save.
- `components/client-form.tsx` · `outcome`: Server actions redact thrown errors in production, so ClientForm shows a generic failure line on a genuine failure and keeps every typed value.

## client-search-matching

- `components/client-search.tsx` · `nameMatches`: Client search uses the shared matcher (folded name in any word order, email, phone digits) so this list, the calendar drawer and global search return the same matches (HON-58). Governs nameMatches in ClientSearch.

## client-timeline-postcare-visibility

- `components/client-appointment-timeline.tsx` · `isPast`: ClientAppointmentTimeline's 'Postcare sent' line shows postcare_email_sent_at, the recorded send timestamp, not a delivery confirmation. It is shown only when a send was recorded.

## clinical-absent-values-rendering

- `components/appointment-prep-memory-card.tsx` · `hasBlockDetail`: AppointmentPrepMemoryCard renders absent outcome values as absent: a missing minute count is never shown as 0 and a missing response is never shown as "no reaction".

## clinical-copy-preservation

- `components/before-today-card.tsx` · `response`: When the no-history branch moved onto the EmptyState primitive, its clinical guidance copy was kept verbatim: a visual change does not reword clinical guidance. Governs the no-history EmptyState in BeforeTodayCard.

## clinical-date-timezone-rendering

- `components/appointment-prep-memory-card.tsx` · `hasBlockDetail`: In AppointmentPrepMemoryCard, a session's `started_at` is a real instant and is rendered in the viewer's time zone, unlike a clinical note's `occurred_at`, which is not shifted.

## clinical-failed-read-disclosure

- `components/consent-signatures-card.tsx` · `latestByTemplateId`: ConsentSignaturesCard's unavailable prop means the consent template read failed; the card then shows 'Couldn't check consent forms' and never the 'no forms configured' empty state or an all-clear summary, which would be false clinical claims.
- `components/last-visit-card.tsx` · `LastVisitCard`: LastVisitCard checks unavailable before anything else and renders ClinicalUnavailableNotice instead of a partial card (CLIN-01-B). The watch and next-visit band comes from the same failed read, so a header with the band silently missing would read as 'nothing to watch for'.

## clinical-note-date-civil

- `components/clinical-notes-section.tsx` · `formatDate`: A clinical note's occurred_at is a calendar date stored at midnight UTC, so converting it to the viewer's zone showed the previous day in every negative UTC offset (all Canadian and US studios). It is formatted with the shared civil-date formatter, which pins the day and localises only the month name. Governs: formatDate / formatClinicalDate.

## clinical-note-draft-concurrency

- `components/clinical-notes-section.tsx` · `KindCard`: Each clinical-note card has a single busy flag covering Save, Discard and the older-note Discard; while it is set every draft control and input is disabled, so no two operations overlap or act on a state another is about to change. Governs: busy in KindCard.
- `components/clinical-notes-section.tsx` · `fields`: Draft edits are ignored while a save or discard is in flight: an edit arriving then would reach the autosaver but not the submitted FormData, and the settle that follows would delete it unseen. A revised note's draft is read-only and never autosaved. Governs: touch() in NoteForm.
- `components/clinical-notes-section.tsx` · `cur`: If a draft discard fails, the editor stays as it was and the current text is handed to the saver, because text typed in the frame before the lock rendered never reached the saver; this keeps it sent and known to the unload guard. Governs: onDiscard in NoteForm.
- `components/clinical-notes-section.tsx` · `cur`: The note editor's Cancel is disabled while an operation is in flight, because closing it mid-operation would let that operation's completion act on a reopened editor. Governs: Cancel button in NoteForm.

## clinical-note-draft-no-silent-loss

- `components/clinical-notes-section.tsx` · `savedElsewhere`: A restored note draft that predates a saved note of the same kind is shown with a saved-elsewhere notice and is never hidden or discarded automatically, since a save that named no draft leaves it in place. Governs: savedElsewhere / draftSavedElsewhere.

## clinical-note-draft-registry-authority

- `components/clinical-notes-section.tsx` · `orphans`: Once a browser tab has a registry entry for a note draft, the registry is the only owner of its existence: a draft this tab discarded or saved is gone regardless of what the page-load list says. Governs: latestDraft() checks in the orphans and latestHasDraft filters.
- `components/clinical-notes-section.tsx` · `latestHasDraft`: Whether the latest note has a pending revision draft is decided by the registry's current state; the page-load list only supplies the stored copy, so a draft discarded or settled in the editor stops being shown. Governs: latestHasDraft.
- `components/clinical-notes-section.tsx` · `ok`: Discarding an orphaned draft goes through the key's registry entry, marks the entry busy for the whole discard, and names the entry's current generation rather than the page-load copy, because another tab may have ended that generation and this tab started a new one. Governs: discardOrphan / discardKey.
- `components/clinical-notes-section.tsx` · `handleSavedRef`: A finished clinical-note save is published through the draft registry and applied by whichever card is mounted, so a card remounted by a tab switch while the save was in flight learns the result instead of keeping an editor with already-submitted text. Governs: subscribeSaved effect in KindCard.

## clinical-note-draft-use-theirs

- `components/clinical-notes-section.tsx` · `applyTheirs`: When a person adopts another window's draft, every field they had typed (body, areas and date) is kept visible as 'your version' until dismissed, not only the body. Governs: applyTheirs / yourVersion.
- `components/clinical-notes-section.tsx` · `applyTheirs`: When adopting another window's draft, each field is applied when present rather than when truthy, so a field the other window deliberately cleared (empty body or no areas) is adopted too. Governs: applyTheirs.

## clinical-note-excerpt-exposure

- `components/last-treatment-memory-card.tsx` · `LastTreatmentMemoryCard`: The last-treatment card never renders a whole clinical note body; it shows a short excerpt and links to the client's authenticated clinical-note history for the rest. Governs LastTreatmentMemoryCard's notesHref.
- `components/last-treatment-memory-card.tsx` · `hasBlockDetail`: Consultation and skin/hair context on the last-treatment card is a short excerpt only; the full dated record stays behind the authenticated client link and long bodies are never shown here. Governs the consultation section of LastTreatmentMemoryCard.

## clinical-unavailable-labelling

- `components/before-today-card.tsx` · `response`: When the clinical read is unavailable, the surviving reminders are labelled 'Client record reminders', distinct from the procedure-record label, so the screen never implies the procedure record was checked. Governs the reminders label in BeforeTodayCard.
- `components/clinical-unavailable-notice.tsx` · `ClinicalUnavailableNotice`: Content rendered under the clinical-unavailable notice may show what did load, but never a clinical absence (such as 'none recorded'), since the clinical read failed. Governs ClinicalUnavailableNotice's children prop.

## consent-snapshot-label

- `components/signed-consent-viewer.tsx` · `photoLine`: The signed photo-consent line shows the response label snapshotted at signing time, falling back to a plain phrasing of the stored response only when no snapshot exists, so the record shows what the client actually agreed to. Governs: photoLine in SignedConsentViewer.

## imported-treatment-memory

- `components/before-today-card.tsx` · `last`: Imported (paper, other-system or spreadsheet) treatment history is loaded read-only through the RLS-backed studio-and-client-scoped helper, with voided rows excluded and the list capped newest-first (PR #259). Governs BeforeTodayCard's importedMemory prop.
- `components/before-today-card.tsx` · `response`: Imported treatment memory renders in its own amber section, never the blue Hone-charted styling, whether or not live charted history exists, and every row carries a provenance note so it is never read as live Hone charting. It offers no edit, void, merge or convert actions. Governs the importedMemory section in BeforeTodayCard.

## intake-acknowledgement-consent

- `components/intake/intake-question-field.tsx` · `checked`: IntakeQuestionField renders an acknowledgement checkbox checked only when the stored answer is exactly `true`; nothing defaults it on or ticks it for the client. The practitioner-assisted editor never renders this step, and the server strips every client-owned key from an assisted save.

## legal-name-form

- `components/legal-identity-form.tsx` · `LegalIdentityForm`: LegalIdentityForm keeps a `stored` baseline (the loaded value, then whatever the last save wrote) and makes each save conditional on it.
- `components/legal-identity-form.tsx` · `warn`: LegalIdentityForm is separate from the client form, so it asks the browser to confirm closing or reloading while the legal name differs from what is stored. In-app link clicks are not intercepted; the visible unsaved notice is the cue.
- `components/legal-identity-form.tsx` · `result`: After a save, LegalIdentityForm adopts the server-normalised values only if the draft still equals what was submitted, so anything typed while the request was pending is kept and stays dirty.

## note-draft-honest-states

- `components/note-draft-status.tsx` · `NoteDraftsUnavailableNotice`: When saved drafts cannot be read, a fixed-wording notice is shown in place of autosave and it never contains any draft text. Governs NoteDraftsUnavailableNotice.
- `components/note-draft-status.tsx` · `NoteDraftStatus`: 'Draft saved' appears only after the server acknowledged that text; a failed draft save keeps the text and reports it in fixed wording with no draft text; the word 'Saved' is never used for drafts because saving the clinical record is the Save button's job. Governs NoteDraftStatus.

## owner-only-settings-refusal

- `components/settings/view-heading.tsx` · `OWNER_ONLY_HEADING`: Every owner-only settings route gives a practitioner the same in-place refusal, never a redirect: a heading naming who the page is for, the route's own sentence and a way back, carrying no studio data. The rail never lists these routes for a practitioner, and tests pin that every owner-only route renders it (R2). Governs OwnerOnlyNotice.

## performer-attribution

- `components/session-performer-line.tsx` · `Props`: The session performer name is resolved on the server from the attribution roster, so a deactivated performer who no longer appears in the active picker is still named (HON-44). Governs SessionPerformerLine's performerName prop.

## pinned-note-delete-confirmation

- `components/client-pinned-notes-card.tsx` · `submitAdd`: Deleting a pinned note is done from inside the Edit panel, behind a confirmation dialog, apart from Save; who may delete is unchanged (owner only). Governs: confirmDeleteId in ClientPinnedNotesCard.

## pinned-note-permissions

- `components/client-pinned-notes-card.tsx` · `pinnedNotePermissions`: The studio owner may edit and remove any pinned caution; a practitioner may edit only a caution they added and may remove none (HON-44). The server action and, since migration 0254, the database enforce the same rule; the UI only withdraws controls that would always be refused. Governs: pinnedNotePermissions.

## pinned-note-single-line

- `components/client-pinned-notes-card.tsx` · `toSingleLine`: Pinned notes are single-line: Enter saves, and pasted line breaks are converted to spaces so editing never introduces stored newlines, preserving what the old single-line input did. Governs: toSingleLine.
- `components/client-pinned-notes-card.tsx` · `PinnedNoteField`: The pinned-note editor uses a wrapping textarea that grows to fit its text, replacing a single-line input that scrolled a 200-character note sideways on a phone (HON-9); keyboard behaviour stays single-line (Enter saves, Escape cancels, no newline can be typed or pasted). Governs: PinnedNoteField.

## portal-messages-gating

- `components/portal-messages-card.tsx` · `Props`: PortalMessagesCard hides the composer when portalEnabled is false (HON-47) and shows a note instead. This is presentation only: the server refuses the message either way.

## postcare-send-gating

- `components/appointment/postcare-section.tsx` · `PostcareSection`: Both appointment surfaces always render the postcare section and pass the client email; a client with no email gets an explicit shared state instead of the section silently not mounting. Governs PostcareSection's clientEmail prop.
- `components/appointment/postcare-section.tsx` · `isConsultation`: Postcare can only be sent for a completed appointment and the surface fails closed: any status that is not literally 'completed' (including null or an unresolved read) shows the not-completed state, matching claim_postcare_send in migration 0177. Configuration problems are reported before this check so an unconfigured studio learns it immediately. Governs the appointmentStatus branch in PostcareSection.

## postcare-send-state

- `components/appointment/postcare-section.tsx` · `isConsultation`: The postcare 'sending' state means a fresh claim with no outcome yet and is computed on the server so the client render never calls Date.now and cannot hit a hydration mismatch. A claim older than five minutes (the sender died) is not treated as sending (PR #311). Governs the sending prop passed from PostcareSection.

## prep-memory-first-pass-settings

- `components/appointment-prep-memory-card.tsx` · `AppointmentPrepMemoryCard`: The readings AppointmentPrepMemoryCard shows for an area are the first pass of the previous session (the memory loader takes the earliest live entry). When a later pass in that session recorded different settings (area.settingsChangedDuringSession, computed separately), the card says so, so the practitioner does not prepare to a value the session moved away from.

## prep-memory-full-chart-link

- `components/appointment-prep-memory-card.tsx` · `AppointmentPrepMemoryCard`: AppointmentPrepMemoryCard `showFullChartLink` is an explicit capability, deliberately not derived from the `embedded` layout flag, because whether a surface may navigate away is a product fact, not a styling one. The Dashboard Today disclosure passes false so expanding a row to read it cannot throw the practitioner off the worklist; the row's own action button still reaches the full chart in one tap.
- `components/appointment-prep-memory-card.tsx` · `hasBlockDetail`: The second full-chart link in AppointmentPrepMemoryCard is also gated on `showFullChartLink`. The blockless fallback copy is shared with the charting card and the new-session panel and is never rewritten per surface; on a surface that may not navigate, the copy is guidance and the row's action button is the control.

## prep-memory-notes-visibility

- `components/appointment-prep-memory-card.tsx` · `hasBlockDetail`: AppointmentPrepMemoryCard renders the last-session notes section for every visit, including blockless laser or legacy visits, because those still have notes and hiding them behind the fallback copy is a dead end for the practitioner.
- `components/appointment-prep-memory-card.tsx` · `hasBlockDetail`: In AppointmentPrepMemoryCard, the plan and cautions lead the notes block, in the established blue treatment-memory colour, because they are what change what the practitioner does at today's visit.

## profile-tab-visibility

- `components/profile-tab-bar.tsx` · `Props`: The profile tab bar renders only the tabs this viewer may open, computed in lib/clients/profile-tabs; Billing is owner-only and absent for everyone else. Governs ProfileTabBar's tabs prop.

## profile-tabs-mobile-select

- `components/profile-tab-bar.tsx` · `url`: On phones the profile sections use a native select instead of a horizontal scroller, which moved under the finger during the pilot (PR #238); the active section stays visible and every section is one tap away. text-base keeps iOS from auto-zooming the focused select. Governs the mobile select in ProfileTabBar.

## reaction-note-display

- `components/last-treatment-memory-card.tsx` · `hasBlockDetail`: At the point of care a client's reaction note is shown whole and wraps, even though the compact pre-treatment summary drops notes over 140 characters. Governs responseNote rendering in LastTreatmentMemoryCard.

## read-failure-vs-empty

- `components/machines/machine-prior-setup.tsx` · `MachinePriorSetupProps`: A failed read is reported with a separate unavailable flag rather than an empty readings list, because 'there is no previous treatment' and 'the read failed' are different facts and only the first is safe to act on. Governs MachinePriorSetupProps.unavailable.
- `components/machines/machine-register-form.tsx` · `Props`: When the published machine-contract read fails, the register form says so rather than claiming no models are available. Governs MachineRegisterForm's contractCheckFailed prop.

## sms-consent-evidence

- `components/sms/WaitlistSmsConsentFieldset.tsx` · `INK`: The waitlist SMS consent question is one shared component used by the join form and by /sms-consent, so the published evidence is the real control. The question is the stored v2 wording; notice lines are disclosure only; neither answer is preselected and No still joins. In preview the radios are disabled and carry no field name so nothing can be submitted from the evidence page. Governs WaitlistSmsConsentFieldset.
- `components/sms/WaitlistSmsConsentFieldset.tsx` · `radio`: On the server-rendered /sms-consent page the preview radios use defaultChecked only, because no event handler may cross from a server component to the element. Governs the preview branch of WaitlistSmsConsentFieldset.

## sms-consent-opt-in-evidence

- `components/sms/AppointmentSmsConsent.tsx` · `AppointmentSmsConsent`: The appointment-SMS opt-in on the public booking form and on the /sms-consent evidence page is one component, so the evidence page shows the real step. It is opt-in only: unticked by default, never required, and declining does not block booking. The studio name is resolved on the server, never taken from form input. Governs: AppointmentSmsConsent.

## treatment-goal-visibility

- `components/treatment-time-card.tsx` · `hasAny`: The treatment-time card is a tracker, so goal-setting UI is hidden because it read as a competing treatment-plan surface (PR #194). Goal data stays in the database and an existing goal's progress is still shown so prior setups lose nothing. Governs GoalSection rendering in TreatmentTimeCard.

## treatment-plan-areas-form-protocol

- `components/treatment-plans-card.tsx` · `fd`: Treatment-plan forms always send treatment_areas; an empty selection sends a single empty string so the action can tell a deliberate clear from an absent field, and the parser normalises it to NULL on both treatment_areas and primary_area. Governs: treatment_areas FormData in the create and edit forms.
- `components/treatment-plans-card.tsx` · `fd`: The plan edit form always sends treatment_areas so the action takes the multi-area path and clears both columns when the selection is empty; an empty selection sends one empty string so the field is present. Governs: PlanNotesEditor submit().

## treatment-plan-banner-layout

- `components/treatment-plan-banner.tsx` · `isClosed`: TreatmentPlanBanner takes a detachSlot so the session page renders its Detach plan control inside the plan card. The plan card owns all plan context and actions (PR #199 retest), so Detach must not float below the card.
- `components/treatment-plan-banner.tsx` · `headingHasAreas`: TreatmentPlanBanner always renders the legacy 'X of Y estimated visits' line, muted under the timeline. Plans created before the multi-area and timeline reframing rely on it for their historical target, and a plan without a timeline still needs something to anchor it.

## treatment-plan-budget-legacy

- `components/treatment-plans-card.tsx` · `fd`: The treatment-plan notes editor sends no budget_notes field: budget is client-level context, the action ignores the key, and the legacy plan column stays intact. Governs: PlanNotesEditor submit().
- `components/treatment-plans-card.tsx` · `cancel`: Budget is now client-level context on the Consultation tab. Budget notes written under the old plan-scoped contract are still shown read-only so no practitioner loses sight of them, but they are never edited and were deliberately not copied forward, because a historical plan note is plan-specific, may be obsolete, and two plans may disagree. Governs: legacy budget note in PlanNotesEditor.

## treatment-plan-detach-placement

- `components/treatment-plan-attachment.tsx` · `res`: On the session page the treatment-plan detach control renders inside the plan banner through its detachSlot, so the plan card owns the action rather than a link floating below it, a change made after a tablet retest (PR #199). Governs: TreatmentPlanAttachment attached state.

## treatment-plan-edit-entry-points

- `components/treatment-plans-card.tsx` · `timelineLabel`: Plan-level editing has a prominent header 'Edit plan' button because the small Notes-section Edit link made timeline, areas and budget hard to find; the small link stays as a second entry for existing muscle memory. Both render only for active plans, since closed plans are read-only (PR #128). Governs: Edit plan button in PlanCard.

## treatment-plan-fixed-stages

- `components/treatment-schedule-editor.tsx` · `fixedMode`: TreatmentScheduleEditor enters fixed-stage mode when isFixedStageSet finds exactly Clearing, Control and Maintenance in order (new plans): names are read-only and there is no add, remove or reorder. Legacy plans with zero or custom stages keep the free-form editor.
- `components/treatment-schedule-editor.tsx` · `scheduleLabelRef`: TreatmentScheduleEditor hides Add stage in fixed-stage mode because the three clinical stages are not user-managed; legacy plans keep it.
- `components/treatment-schedule-editor.tsx` · `label`: StageRow hides Remove in fixed-stage mode because the three clinical stages are not user-removable; legacy plans keep Remove.
- `components/treatment-schedule-editor.tsx` · `StageForm`: In fixed-stage mode StageForm hides the name input and presets because the stage name is a read-only clinical label; the canonical name is still submitted unchanged so the server action needs no special case.

## treatment-plan-legacy-visit-estimate

- `components/treatment-plans-card.tsx` · `timelineLabel`: The muted legacy visit-estimate footnote stays on each plan so plans created before the multi-area and timeline reframing still show their original target, and the exported visit-count number has a UI surface. Governs: the 'Legacy visit estimate' line in PlanCard.

## treatment-plan-override-preserve

- `components/treatment-plans-card.tsx` · `fd`: The plan notes editor does not edit the treatment-goal minutes override but always re-sends its existing value, so saving the notes never clears it by omission. Governs: treatment_goal_minutes_override in PlanNotesEditor submit().

## treatment-plan-timeline-months

- `components/treatment-plans-card.tsx` · `res`: A treatment plan's estimate is expressed as an optional months window (either bound alone is allowed), not a visit count, and the copy stays cautious because estimates change as treatment progresses. Governs: the estimated timeline inputs in TreatmentPlansCard.
