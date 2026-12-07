# Decision record: UI interaction, focus and accessibility (components)

| Field | Value |
|---|---|
| **Status** | ACCEPTED |
| **Date** | 2026-12-06 |
| **Scope** | `components/` |
| **Source** | Inline code comments retired by comment-ratchet wave 1 (`/delete-comment`). Each entry restates one comment's reasoning and names the file and symbol it governs. |

Code no longer carries these reasons, so this file does. Change the code and the entry together.

## area-picker-explicit-commit

- `components/area-picker.tsx` · `pickOther`: In AreaPicker's explicit commit mode, pickOther only toggles the input and never calls onChange, because a parent that treats the callback as 'append an area' would persist a partial draft. Only the Add area button or Enter commits, through onCommitCustom.
- `components/area-picker.tsx` · `selected`: AreaPicker's explicit custom input calls preventDefault on Enter and commits the area, because the picker sits inside the settings block form and Enter would otherwise submit it.

## button-press-feedback

- `components/ui/button.tsx` · `VARIANT`: Each button variant's active state is a distinct third colour step, not a repeat of hover, because with reduced motion the tactile scale is suppressed and a mouse user pressing an already-hovered button otherwise saw no feedback. Governs the variant classes in Button.
- `components/ui/button.tsx` · `buttonClasses`: Buttons set cursor-pointer because Tailwind v4 preflight leaves buttons at cursor default and iOS Safari only applies :active to a pointer-cursor control; relative is the positioning context for the pending spinner. Governs the base classes in buttonClasses.

## button-primitive

- `components/ui/button.tsx` · `ButtonVariant`: The Button primitive has no 'use client' directive and must not gain one: it holds no state or browser API so server-rendered clinical pages never hydrate because of it, and pending is a prop so useFormStatus stays with the caller's client boundary. It has exactly four variants (primary, secondary, quiet, danger), the set the call-site census justified. Governs Button.
- `components/ui/button.tsx` · `buttonClasses`: buttonClasses is exported so a next/link Link can look like a button without asChild or Slot polymorphism. It must never be applied to an element nested inside another interactive element, because an anchor inside an anchor has undefined activation behaviour. Governs buttonClasses.
- `components/ui/button.tsx` · `Button`: Button defaults to type='button' because a bare button inside a form submits it, an accident a shared primitive should not allow. Governs Button's type default.

## component-testability-without-jsdom

- `components/machines/machine-first-setup-connected.tsx` · `relayRecordResult`: relayRecordResult is exported and pure so the recorder-result relay can be driven by a test; when it was an inline ternary the outcome code was dropped at this hop while a source scan claimed otherwise (Codex finding on #860). Its only job is to lose nothing.
- `components/waitlist/invite-composer.tsx` · `scopeKey`: InviteComposerView is a pure exported render function so the surface can be proved against any reducer state without mounting it: tests drive the reducer and check that what is visible, what validates and what would be submitted agree.

## confirm-dialog-error-and-focus

- `components/client-tags-card.tsx` · `removeTarget`: ClientTagsCard follows the ConfirmDialog error contract: on a failed removal the dialog stays open so the failure can be read and the removal retried, and the card renders its own error only while no removal is targeted. The dialog owns the message while open and the card owns it afterwards, so a failure is never shown twice.
- `components/portal-messages-card.tsx` · `archivedMessages`: Cards that confirm a destructive action with ConfirmDialog (PortalMessagesCard, TreatmentScheduleEditor StageRow) render their own error only when the dialog is closed, so a failure is never shown twice: the dialog owns the message while open and the card owns it afterwards.
- `components/portal-messages-card.tsx` · `archivedMessages`: PortalMessagesCard mounts one ConfirmDialog for the whole card, driven by archiveTarget, rather than one per row: only one confirmation is ever open, and a row that disappears on success cannot unmount its own open dialog.
- `components/treatment-schedule-editor.tsx` · `scheduleLabelRef`: TreatmentScheduleEditor owns the focus anchor (the schedule label) and passes its ref to each StageRow, because the stage-removal dialog lives inside the row and the revalidation after removal replaces that row's controls; the row only arms the focus return.
- `components/treatment-schedule-editor.tsx` · `StageRow`: StageRow keys useReturnFocus on its dialog open state but anchors it on the editor's section label, which survives the revalidation that replaces the row's controls.
- `components/treatment-schedule-editor.tsx` · `r`: StageRow arms the section-label focus only after a successful removal; on cancel or failure the opener still exists, so ConfirmDialog's own opener restoration is kept.
- `components/treatment-schedule-editor.tsx` · `r`: On a failed removal StageRow sets the error and leaves the ConfirmDialog open, per the dialog's error contract, so the failure is readable and the action retryable.
- `components/treatment-schedule-editor.tsx` · `label`: StageRow mounts its ConfirmDialog inside the row so the dialog unmounts together with the stage it removes.

## confirm-dialog-focus-management

- `components/confirm-dialog.tsx` · `openerRef`: ConfirmDialog captures the opener and restores focus on close in an effect keyed only on `open`, so a re-render while pending flips never yanks focus back to the page.
- `components/confirm-dialog.tsx` · `focusables`: While ConfirmDialog is pending and every control is disabled, Tab keeps focus on the panel so focus cannot move behind the modal.

## copy-to-clipboard-fallback

- `components/copy-button.tsx` · `Props`: The shared CopyButton shows 'Copied' only after the clipboard write succeeds. On failure it announces in a polite live region and selects the visible text so the person can copy by hand; the announcement clears after a few seconds, but a revealed fallback field stays until dismissed or a retry succeeds, so someone mid press-and-hold does not lose it (HON-124 item 11). Governs CopyButton.
- `components/copy-button.tsx` · `ok`: Text selection after a failed copy waits one animation frame so the revealed fallback field exists before it is selected. Governs the requestAnimationFrame call in CopyButton.

## datetime-client-local-rendering

- `components/formatted-date-time.tsx` · `FormattedDateTime`: FormattedDateTime renders an empty string on the server and fills the text in a client effect, with suppressHydrationWarning. The server cannot know the viewer's timezone, so formatting on the server would show the wrong local time and cause hydration mismatches.

## destructive-action-confirmation

- `components/confirm-action-form.tsx` · `Props`: Destructive server-action buttons confirm through the in-DOM ConfirmDialog instead of window.confirm; the caller's server action is unchanged and still performs its own owner and role checks, so this component only gates the press. One request is sent per confirmation, and a failure keeps the dialog open with a fixed safe sentence, never the action's own error text (HON-124 item 14). Governs ConfirmActionForm.

## destructive-action-focus-return

- `components/client-tags-card.tsx` · `ClientTagsCard`: After a destructive removal the opener is gone from the screen, so focus returns to the section heading via useReturnFocus, the same contract as the other UI-05 surfaces. Governs ClientTagsCard's heading focus.
- `components/client-tags-card.tsx` · `result`: Heading focus is armed only after a successful removal; on failure the dialog and its opener stay on screen and the dialog primitive's own focus restoration is correct. Governs armHeadingFocus in ClientTagsCard.
- `components/confirm-action-form.tsx` · `Props`: After a successful destructive action the row holding the trigger usually disappears, which would drop focus to body. With afterSuccess set, focus moves to a stable tabIndex -1 target once the trigger has left the page, and the message is written to a live region outside the row so it survives. Governs ConfirmActionForm's afterSuccess prop.
- `components/confirm-action-form.tsx` · `moveFocusAfterRemoval`: moveFocusAfterRemoval polls with plain timers rather than component effects because it must keep running after the row that started it unmounts. Governs moveFocusAfterRemoval.

## dialog-focus-management

- `components/use-dialog-keyboard.ts` · `useDialogKeyboard`: While a dialog's request is in flight Escape is suppressed, so an in-flight request is never abandoned by closing the dialog. Governs useDialogKeyboard's busy option.
- `components/use-dialog-keyboard.ts` · `openerRef`: The dialog focus capture-and-restore effect is keyed only on open; keying it on busy too would rerun its cleanup whenever a request starts or finishes and pull focus out of the open dialog, the same trap confirm-dialog documents. Governs the focus effect in useDialogKeyboard.
- `components/use-dialog-keyboard.ts` · `opener`: Focus is restored to the opener only if it is still connected, because focus() on a detached node silently drops the user at body; when the action removes the opener itself, callers use use-return-focus instead. Governs the cleanup in useDialogKeyboard.
- `components/use-dialog-keyboard.ts` · `focusables`: When every control in a dialog is disabled mid-submit, Tab parks focus on the panel so it cannot walk out behind the modal. Governs the Tab handler in useDialogKeyboard.
- `components/use-dialog-keyboard.ts` · `FOCUSABLE`: The dialog focus trap treats only the first summary of a details element as a tab stop, because only that one is natively focusable, and it respects an explicit tabindex -1. Governs the FOCUSABLE selector.

## double-submit-guard

- `components/confirm-action-form.tsx` · `inFlight`: A ref-based in-flight flag guarantees one request per confirmation even when two presses land before the disabled state paints. Governs the inFlight ref in ConfirmActionForm.

## empty-section-suppression

- `components/machines/machine-recorded-setups.tsx` · `entries`: When nothing is recorded the recorded-setups section renders nothing, because a heading over no content reads as a surface that failed to load. Governs the early return in MachineRecordedSetups.

## field-accessible-state

- `components/ui/field.tsx` · `fieldControlClass`: fieldControlClass paints the error border from `aria-invalid` rather than a separate prop, so the accessible state and the visual state cannot disagree.
- `components/ui/field.tsx` · `fieldControlClass`: fieldControlClass styles the invalid border via `aria-[invalid=true]` so there is no second prop that can disagree with the accessible state.
- `components/ui/field.tsx` · `FieldLabelProps`: FieldLabel takes exactly one form control, because a <label> wrapping two controls is associated with the first only and the second silently loses its accessible name.
- `components/ui/field.tsx` · `FieldLabelProps`: FieldLabel `required` marks the field visually and to assistive tech only; the control itself must still carry the native `required` attribute for validation.
- `components/ui/field.tsx` · `FieldLabel`: FieldLabel wraps its control so association is implicit and no id/htmlFor pair can go stale or collide.

## focus-outline-styling

- `components/client-tags-card.tsx` · `result`: Programmatic focus targets use tabIndex -1 and outline-hidden, never outline-none, per DESIGN.md LAW 3 and LAW 6. Governs the Tags heading in ClientTagsCard.

## form-dirty-guard

- `components/settings/form-dirty-guard.tsx` (module): FormDirtyGuard snapshots a server-rendered form's fields, re-baselines on submit so a saved form reads clean, and rolls the baseline back when the server refuses the save via an error search param. Because a second refusal redirects to the identical URL, the server passes a token that changes on every render and the guard settles a pending submit on each token change. It never changes a field or an action. Governs FormDirtyGuard.
- `components/settings/form-dirty-guard.tsx` · `baselineAfterArrival`: After a submit's server response arrives, the baseline returns to the pre-submit value on refusal and otherwise stays at the snapshot taken at submit, so edits typed while the save was in flight remain dirty. Governs baselineAfterArrival.
- `components/settings/form-dirty-guard.tsx` · `onReset`: A save that succeeds without a redirect makes React reset the form, and the reset event fires before the values change, so the resting snapshot is taken on the next tick and the baseline becomes the empty form. Governs the reset listener in FormDirtyGuard.

## ios-safari-input-zoom

- `components/ui/field.tsx` (module): fieldControlClass uses `text-base pointer-fine:text-sm` because iOS Safari zooms the viewport when a focused control is under 16px; any coarse pointer (phone or tablet) gets 16px, while a width breakpoint would hand a portrait iPad 14px. It is a class-string helper rather than an <Input> wrapper so native props, refs and server-action bindings are untouched.

## ios-safari-modal-paint

- `components/confirm-dialog.tsx` · `confirmClass`: ConfirmDialog's header is shrink-0 and never sticky, for iOS Safari paint safety.
- `components/confirm-dialog.tsx` · `confirmClass`: ConfirmDialog's footer is shrink-0 with safe-area-inset-bottom padding so it stays painted on iOS Safari while the keyboard and URL bar animate.

## page-header-heading-level

- `components/ui/page-header.tsx` · `PageHeaderProps`: PageHeader's title defaults to h1, but a page that already sits under a heading passes its real depth; the settings shell renders an h1 'Settings', so a hard-coded h1 gave settings pages two top-level headings. Governs PageHeader's headingLevel prop.
- `components/ui/page-header.tsx` · `Title`: PageHeader renders its title with the same classes at every heading level. The level changes the document outline, never the visual size, so a page that passes its real depth gets correct semantics without a typography change.

## page-header-layout

- `components/ui/page-header.tsx` · `PageHeaderProps`: PageHeader takes a single action slot rather than a children array, because a header with competing actions is the layout it exists to prevent and no surface needed two. Governs PageHeader's action prop.

## pending-control-feedback

- `components/ui/button.tsx` · `Button`: Button keeps the busyLabel label-swap behaviour unchanged because existing call sites and ui-foundations tests depend on it, but it resizes the control mid-press; new call sites should use the geometry-stable spinner form. Governs the busyLabel branch in Button.
- `components/ui/button.tsx` · `Button`: A pending Button without busyLabel keeps its label in flow at opacity-0 so it cannot resize and its accessible name cannot collapse, centres a decorative spinner over it, and announces the state through aria-busy. Governs the pending branch in Button.

## pending-controls-not-disabled

- `components/profile-tab-bar.tsx` · `url`: The profile section select is not disabled while a navigation is in flight, because browsers blur a control the moment it becomes disabled and a keyboard user lost focus to body (PB-F1); a section change writes no state, so a second change is harmless. Governs the mobile select in ProfileTabBar.

## pending-get-form-navigation

- `components/pending-get-form.tsx` · `PendingGetFormContext`: PendingGetForm keys its <form> on the full applied address (path plus search string) so every navigation remounts the uncontrolled fields from server values and an unsubmitted choice never survives next to figures for another period. A per-control fix was made twice and regressed on the next control (Codex P2 x2, HON-109).
- `components/pending-get-form.tsx` · `NATIVE_PENDING_MAX_MS`: PendingGetForm clears its native pending mark on Escape, on any edit and after NATIVE_PENDING_MAX_MS, because a cancelled native navigation fires no event; the form is GET so a repeat submit is harmless.
- `components/pending-get-form.tsx` · `router`: PendingGetForm reads the router from context rather than useRouter(), so outside a mounted app router (a server-render test, a static export) it is null and the form stays a plain native GET form instead of throwing. Any replacement of the context import must keep this native fallback.
- `components/pending-get-form.tsx` · `submitter`: PendingGetForm leaves any submission the browser would handle differently (a submitter with formaction, formtarget or formmethod, or a native form) to the browser rather than routing it client-side.
- `components/pending-get-form.tsx` · `submitter`: For a native submit PendingGetForm only marks pending and does not swallow a second press, so a cancelled navigation cannot lock the form.

## pending-navigation-announcement

- `components/pending-link.tsx` · `PendingLinkProps`: While a navigation is in flight, screen readers hear a label describing the request ('Opening…'), never the outcome ('Opened'). Governs PendingLink's pendingLabel prop.
- `components/profile-tab-bar.tsx` · `isPendingTarget`: A pending tab only sets aria-busy; aria-current moves when the navigation commits, so no tab is announced as current before it is. Governs the desktop tabs in ProfileTabBar.
- `components/profile-tab-bar.tsx` · `isPendingTarget`: A pending tab fades its label with opacity-0, never invisible or hidden, because visibility:hidden removes the label from the accessibility tree and collapses the button's accessible name mid-flight. Governs the tab label span in ProfileTabBar.
- `components/profile-tab-bar.tsx` · `isPendingTarget`: The pending live region is mounted at all times and only its text changes, because a role=status node inserted already holding its message is not reliably announced. It is empty at rest, describes the request rather than the outcome, and serves both the desktop tabs and the mobile select. Governs the status span in ProfileTabBar.

## pending-navigation-state

- `components/profile-tab-bar.tsx` · `pendingTab`: The pending tab is derived from React's transition pending flag rather than stored, so a settled, superseded or failed transition clears the mark with no timers or abort bookkeeping, a second tap simply replaces the request, and a stale request is unreadable once pending is false. Governs pendingTab in ProfileTabBar.

## postgrest-numeric-coercion

- `components/entry-row.tsx` · `pulseDelayLabel`: PostgREST can return Postgres numeric values as strings, so pulse delay is coerced before formatting to two decimals; it is shown only when more than one pulse was done and a value was recorded. Governs pulseDelayLabel in EntryRow.

## progressive-enhancement-forms

- `components/pending-button.tsx` · `PendingButtonProps`: A form that keeps its server action attached (so it still posts before hydration or without JavaScript) but runs its own preventDefault submit handler has in-flight state useFormStatus cannot see, so the caller reports it through the pending prop. Governs PendingButton's pending prop.

## react-strictmode-effects

- `components/charting-visit-draft.tsx` · `alive`: The alive ref is set true inside the effect body because React StrictMode runs setup, cleanup, setup; resetting it only in cleanup would leave it false. Governs the alive ref effect in VisitDraftProvider.

## settings-focus-management

- `components/settings/focus-heading.ts` · `SETTINGS_HEADING_SELECTOR`: After a Settings navigation, focusSettingsHeading is tried immediately and again as the new view mounts, because the new route's heading can commit after the pathname changes and after the mobile drawer that held focus is hidden. It only moves focus while focus is nowhere (focusIsNowhere), so it never pulls focus out of a field the person already moved to.
- `components/settings/focus-heading.ts` · `stayFocusTarget`: stayFocusTarget returns focus to the Menu button only when the mobile drawer was open as the unsaved-changes dialog appeared, because the rail link that held focus is hidden once the drawer closes. Any other held click came from page content or the desktop rail, so focus returns to that anchor and the drawer is left alone.

## settings-hash-redirect

- `components/settings/hash-redirect.tsx` · `apply`: HashRedirect uses useLayoutEffect, not useEffect, so a moved-section redirect runs before the first paint and the old settings page never flashes. A server redirect cannot see URL fragments, so this client step is required.

## settings-navigation-focus

- `components/settings/settings-shell.tsx` · `shortcut`: A settings route change closes the drawer and moves focus to the new view's heading without scrolling and never into a field; it does not move focus on first load, which would steal focus from the page. Governs the route-change effect in SettingsShell.
- `components/settings/settings-shell.tsx` · `retry`: Because the new view's heading can mount after the effect and the closing drawer drops focus to body, focus is retried as the view mounts, only while focus is nowhere, for a bounded time. Governs the retry in SettingsShell.

## settings-unsaved-changes-guard

- `components/settings/unsaved-changes.tsx` · `onClick`: UnsavedChangesProvider's beforeunload handler sets e.returnValue = '' as well as calling preventDefault, because some browsers show the native leave prompt only when returnValue is set.
- `components/settings/unsaved-changes.tsx` · `anchor`: UnsavedChangesProvider registers its document click listener in the capture phase so it runs before the framework's link handler and can hold the navigation.
- `components/settings/unsaved-changes.tsx` · `url`: UnsavedChangesProvider.leave navigates with router.push, which raises no click, so the click guard cannot re-trap the confirmed navigation. The dirty set is not cleared: a form that unmounts clears its own key, and a form that stays mounted on a same-page link stays guarded.

## skeleton-loading-placeholder

- `components/ui/skeleton.tsx` · `Props`: Skeleton is CSS only: Tailwind animate-pulse plus a hone-skeleton marker that app/globals.css uses to stop the animation under prefers-reduced-motion. It paints at the line colour because a skeleton is structure, not content, and must never be mistaken for a filled field. Governs Skeleton.
- `components/ui/skeleton.tsx` · `Skeleton`: Each skeleton bar is aria-hidden; the loading announcement belongs to its container (a loading route or an aria-busy region) so a screen reader does not read many meaningless placeholders. Governs Skeleton's aria-hidden.

## ui-card-surface-tokens

- `components/ui/card.tsx` · `TONE`: Card's sunken tone uses bg-surface-sunken, the same ground SURFACE_PRESS (components/ui/control-base.ts) applies on press, so a pressed row and a sunken panel cannot drift apart. Change both together.

## ui-disclosure-row-feedback

- `components/ui/control-base.ts` · `DISCLOSURE_ROW_FEEDBACK`: Logbook disclosure rows draw an inset keyboard-focus ring because they sit in an overflow-hidden rounded card that would clip an outer ring. Governs: DISCLOSURE_ROW_FEEDBACK.

## ui-empty-state

- `components/ui/empty-state.tsx` · `EmptyStateProps`: EmptyState's description prop is required on purpose. An empty state that only says 'nothing here' gives a practitioner nothing actionable, which is the defect the primitive exists to stop.
- `components/ui/empty-state.tsx` · `EmptyStateProps`: EmptyState's headingLevel is opt-in so adding it never restructures an existing page outline; it excludes h1 because PageHeader owns the page's single h1; and the component never sets role=status because an empty state is usually a resting state, not a live event. A list that empties in place must add its own live region.
- `components/ui/empty-state.tsx` · `Title`: EmptyState renders the title with the same classes whether it is a p or an h2-h6. The heading level changes only the document outline, so a caller opting into semantics never gets an unrequested typography change.

## ui-nav-row-feedback

- `components/ui/control-base.ts` · `NAV_ROW_FOCUS`: App navigation rows share one feedback definition so hover, pressed and keyboard-focus steps cannot drift per surface; the pressed step exists because :hover never fires on touch, and a row marking the current page keeps its fill and takes only the focus ring. Press and state transitions are CSS-only classes in app/globals.css that reduced motion collapses. Governs: NAV_ROW_FOCUS and NAV_ROW_FEEDBACK.
- `components/ui/control-base.ts` · `NAV_ROW_FEEDBACK_ON_DARK`: Navigation rows on the dark admin header use lighter fills and a white inset focus ring, because the shared focus-ring colour equals the bar's colour and would be invisible there. Governs: NAV_ROW_FEEDBACK_ON_DARK.

## ui-pending-mark-layout

- `components/pending-link.tsx` · `PendingLink`: PendingLink adds position relative to its own anchor instead of relying on call sites, because the pending mark is absolutely positioned so the control cannot change width mid-tap. A caller that forgot the class would let the mark escape to the nearest positioned ancestor.
- `components/profile-tab-bar.tsx` · `isPendingTarget`: The desktop profile tab's pending spinner is absolutely positioned over the faded label, so the tab's width and the row's scroll position do not move when a navigation starts. It is decorative; the live region carries the announcement.

## ui-press-treatment-families

- `components/ui/control-base.ts` · `LEAF_CONTROL_PRESS`: LEAF_CONTROL_PRESS is an opt-in scale layer for compact leaf controls, not a complete press treatment: reduced motion removes the scale, so callers must supply their own active colour. While pressed, a scaled control is a containing block and stacking context, so it must not anchor fixed-position menus or overlays. The scale stays at 0.98 because lower reads as a bounce and resamples text. Governs: LEAF_CONTROL_PRESS.
- `components/ui/control-base.ts` · `SURFACE_PRESS`: SURFACE_PRESS is only for neutral-surface families (rows, cards, quiet or outlined controls); on a filled control it turns white text on near-white. A universal CONTROL_PRESS was retired because every attempt traded one requirement for another (stacking context, contrast, reduced-motion feedback), so controls are classified into a family first and get that family's treatment (UI-R01, UI-R03). Governs: SURFACE_PRESS.

## ui-primitives-shared-classes

- `components/ui/control-base.ts` (module): Shared class fragments for the UI primitives exist because a source census found hundreds of inconsistent button and label spellings and most interactive elements under 44px; each rule lives once in a primitive because a call site can forget and a base string cannot. The module stays dependency-free: no clsx, tailwind-merge or cva. Governs: components/ui/control-base.ts.

## ui-profile-tab-scroll-restore

- `components/profile-tab-bar.tsx` · `restRef`: After a profile tab change, new content starts directly under the sticky tab bar: if the page was scrolled past the bar's resting place it is brought back there, and otherwise nothing scrolls. It never jumps to the page header or to an anchor.

## ui-programmatic-focus-target

- `components/portal-messages-card.tsx` · `archivedMessages`: Headings that receive focus after a destructive action (PortalMessagesCard, TreatmentScheduleEditor) use tabIndex={-1} so they stay out of the Tab order, and outline-hidden rather than outline-none, per DESIGN.md LAW 3 and LAW 6.

## ui-section-label-sizes

- `components/ui/section-label.tsx` · `Props`: SectionLabel has a 12px 'section' size and an 11px 'caption' size; 11px was the most common off-scale size in the app and is kept as a real tier for field names inside cards, not treated as drift. Governs: SectionLabel size.

## ui-spinner-accessibility

- `components/ui/spinner.tsx` · `SpinnerProps`: Spinner is aria-hidden unless a label is passed, because it is almost always rendered next to something that already announces the pending state (Button's aria-busy, PendingLink's role=status). Announcing from the spinner too would double the announcement; pass label only when the spinner is the control's only voice.

## ui-status-pill-layout

- `components/ui/status-pill.tsx` · `StatusPill`: StatusPill carries h-fit and flex-none so the pill does not stretch vertically or shrink when it sits on a flex line beside a wrapping title, which is where most pills live.

## ui-touch-target-floor

- `components/client-budget-card.tsx` · `selected`: Budget level chips in ClientBudgetCard use min-h-11 (44px), the touch-target floor for iPad and phone use.
- `components/consultation-notes-card.tsx` · `href`: ConsultationNotesCard's secondary link uses inline-flex with min-h-[44px] so it keeps the 44px touch target at phone width without being styled as a second button; min-height has no effect on a plain inline link.
- `components/waitlist/invite-composer.tsx` · `WeekdayCheckbox`: WeekdayCheckbox sets min-w-[3.25rem] because the 44px height floor with three-letter labels would otherwise make the box taller than wide and read as a mis-render.

## unmount-focus-recovery

- `components/copy-button.tsx` · `focusCopyButton`: When the revealed fallback field and its Dismiss button unmount, focus would fall to body, stranding a keyboard user and escaping a modal's focus handling, so focus is returned to the always-mounted copy control. Governs focusCopyButton in CopyButton.
