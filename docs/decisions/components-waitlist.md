# Decision record: Waitlist (components)

| Field | Value |
|---|---|
| **Status** | ACCEPTED |
| **Date** | 2026-12-06 |
| **Scope** | `components/` |
| **Source** | Inline code comments retired by comment-ratchet wave 1 (`/delete-comment`). Each entry restates one comment's reasoning and names the file and symbol it governs. |

Code no longer carries these reasons, so this file does. Change the code and the entry together.

## waitlist-admission-row

- `components/waitlist/admission-row.tsx` · `AdmissionEntry`: AdmissionEntry keeps email and AdmissionRow shows it quietly, never as a heading, because a queue of strangers is where two people share a name and this surface exists to tell them apart.
- `components/waitlist/admission-row.tsx` · `AdmissionEntry`: AdmissionEntry.waitingDays is whole days computed server-side; AdmissionRow does no date or timezone arithmetic, because the boundary depends on the studio's own clock and a browser guess could disagree with the queue order the database used.
- `components/waitlist/admission-row.tsx` · `AdmissionEntry`: AdmissionEntry.invitation fields that are absent mean 'not known', and the admission model deliberately treats unknown as a refusal rather than a negative (fail closed).
- `components/waitlist/admission-row.tsx` · `emphasised`: AdmissionRow's StatusPill carries status as text; colour is only reinforcement, because the states are not distinguishable by hue for a colour-blind practitioner and some are one decision apart in consequence.
- `components/waitlist/admission-row.tsx` · `describedBy`: AdmissionRow's ActionControl renders the refusal reason as text beside the control, never in a tooltip, because tooltips are unreachable by touch, the main pointer on this surface.
- `components/waitlist/admission-row.tsx` · `consequence`: DestructiveDisclosure's cancel-invitation consequence says the person is set aside, because cancelInvitation ends at released, not in the queue, and returning them is a separate explicit act. Copy promising they keep their place would leave a practitioner stopping one step early.
- `components/waitlist/admission-row.tsx` · `facts`: AdmissionActions treats unknown invitation facts as a possibly live link and shows the resend warning, because warning that a link might stop working is recoverable and not warning is not.
- `components/waitlist/admission-row.tsx` · `context`: AdmissionRow is one column on a phone and moves the action column beside the identity column only at sm. There is no md or lg step because a portrait iPad (768px) is still a touch device; controls keep their 44px floor at every width.
- `components/waitlist/admission-row.tsx` · `context`: AdmissionRow uses break-words and never truncates the name, because a clipped name is a misidentification risk on the surface whose job is telling two waiting people apart.

## waitlist-area-picker-a11y

- `components/waitlist/treatment-area-picker.tsx` · `chosen`: The treatment-area fieldset always references its help text and also its error when present, so entering the group announces the constraint and the current problem together rather than one replacing the other. Governs: aria-describedby in TreatmentAreaPicker.
- `components/waitlist/treatment-area-picker.tsx` · `chosen`: Treatment-area regions are rendered as headings, not nested fieldsets, because the region is a visual grouping of one flat multi-select and a nested fieldset would announce a group the person has not entered. Governs: region heading in TreatmentAreaPicker.

## waitlist-availability-unknown

- `components/waitlist/entry-availability.tsx` · `AvailabilityView`: EntryAvailability `AvailabilityView` keeps "unrecorded" (the person has not told us) separate from "unknown" (the read failed), so an operator is never told someone did not answer when the query failed.
- `components/waitlist/entry-availability.tsx` · `EntryAvailability`: EntryAvailability puts `entryName` in the control's own label so a queue of many rows has distinguishable controls.
- `components/waitlist/entry-availability.tsx` · `current`: EntryAvailability renders no status line for the unknown case but still shows the control, because being unable to read an answer is no reason to stop recording one.
- `components/waitlist/entry-availability.tsx` · `current`: EntryAvailability's placeholder option submits an empty string, which the server rejects as "choose one of three" rather than silently writing a default availability.

## waitlist-bearer-link-contact-lock

- `components/waitlist/profile-fields.tsx` · `ProfileFields`: On the waitlist completion surface, reached by possession of a link, the email is read-only text, because an editable email would let whoever holds the link redirect the studio's future invitations. Changing it is a conversation with the studio. Governs the emailLocked prop of the waitlist profile fields.
- `components/waitlist/profile-fields.tsx` · `ProfileFields`: On the completion surface an existing mobile number is read-only, because a bearer link able to replace it would redirect the studio's texts and a consent tick in the same submission would look like agreement for the new number. An entry with no number may supply one, but it is only a candidate, never a verified destination. Governs the mobileLocked prop.
- `components/waitlist/profile-fields.tsx` · `singleNameId`: A locked email is rendered as plain text, not a disabled input, because a disabled input still invites enabling and is a form control a forged post could carry a value for; the surface has no email control at all. Governs the locked email rendering.
- `components/waitlist/profile-fields.tsx` · `singleNameId`: A locked mobile is rendered as plain text, not a disabled input, because a disabled control is still one a forged post could carry a value for; there is no mobile control when a number is on file. Governs the locked mobile rendering.
- `components/waitlist/profile-fields.tsx` · `singleNameId`: When the stored mobile is present but invalid it stays immutable, Save is refused, and a dedicated alert explains why; errors.mobile is used only as the condition, because its text asks for a number and there is deliberately no field to enter one. Governs the locked mobile error in the waitlist profile fields.

## waitlist-collection-disclosure

- `components/waitlist/complete-profile-panel.tsx` · `CompleteProfilePanel`: CompleteProfilePanel `studioName` is required with no fallback because the point-of-collection disclosure must say whose waitlist the details go to; a default would render a weaker disclosure that still looks like one.
- `components/waitlist/complete-profile-panel.tsx` · `result`: CompleteProfilePanel submits through PublicCollectionSubmit, the same disclosure contract as the join surface, because it collects the same categories from the public over a bearer link; being on the list already does not remove the need to disclose.
- `components/waitlist/public-collection-submit.tsx` · `PublicCollectionSubmit`: PublicCollectionSubmit `supportingLines` carries per-surface reassurances only; the disclosure is deliberately not passed this way because it must not vary per surface.
- `components/waitlist/public-collection-submit.tsx` · `PublicCollectionSubmit`: PublicCollectionSubmit renders the collection disclosure unconditionally with its submit control; no prop or arrangement emits the CTA without it.
- `components/waitlist/waitlist-join-form.tsx` · `result`: WaitlistJoinForm uses PublicCollectionSubmit so the CTA and the disclosure arrive together; hand-rolling them separately is how a sibling surface ended up with one and not the other.

## waitlist-consent-defaults

- `components/waitlist/profile-fields.tsx` · `kept`: The availability-preference radio group is never defaulted: an unanswered group has no checked radio. Governs the availability preference radios.
- `components/waitlist/profile-fields.tsx` · `kept`: Operational SMS consent is opt-in: it is never defaulted true and never derived from a mobile number being present. Governs the smsOperationalConsent checkbox.
- `components/waitlist/profile-fields.tsx` · `kept`: The consent explanation is not rendered once the box is ticked, rather than hidden with CSS, which would leave it in the accessibility tree; the label already states what agreeing means and how to stop. Governs the consent note.

## waitlist-contact-promise-copy

- `components/waitlist/waitlist-join-form.tsx` · `WaitlistJoinedPanel`: WaitlistJoinForm renders WAITLIST_CONTACT_PROMISE verbatim from the copy module and puts the studio name on its own line, rather than lower-casing and splicing the promise after the name.

## waitlist-declined-privacy

- `components/waitlist/declined-section.tsx` · `DeclinedSection`: The declined-waitlist section shows names, people's own words and contact details, so it renders only after the page's owner check. It is presentation only, with no reads, actions, forms or sends, and contact details appear only inside each person's closed contact disclosure, never in the list, URL or summary. Governs DeclinedSection.

## waitlist-followup-entry-link

- `components/waitlist/decline-follow-up-section.tsx` · `renderedEntryIds`: The follow-up section offers a link to a person's queue entry only for entries actually rendered on this page. A long queue section pages at 100 entries, so a link to any other entry would point at an anchor that is not there.

## waitlist-followup-erase

- `components/waitlist/decline-follow-up-section.tsx` · `ERASE_CONFIRM_COPY`: Erasing a person's waitlist answers is two-step with no client JavaScript: the confirm button is not in the DOM until a native details disclosure opens. Erase is entry-wide (every response of the person), the copy says so, and it sits behind a 'More actions' disclosure so the primary actions stay unobstructed. Governs: EraseControl and ERASE_CONFIRM_COPY.
- `components/waitlist/decline-follow-up-section.tsx` · `emailLine`: An answer past its erase deadline reads back as erased before the job has physically erased it, so the owner-facing copy says the answers were removed from view, which is true in both states. Governs: the erased-answers line in DeclineFollowUpSection.

## waitlist-followup-owner-labels

- `components/waitlist/decline-follow-up-section.tsx` · `OWNER_ANSWER_LABELS`: The owner's view of a person's answers uses its own labels that name the answers. The person was asked different questions (NO_TIMES_WORK_LABELS), so reusing those question labels would misdescribe what the owner is reading.

## waitlist-followup-owner-only

- `components/waitlist/decline-follow-up-section.tsx` · `LINKABLE_MORE_COPY`: The waitlist follow-up section renders recipients' answers, so it must only be rendered after the page's owner check (a test pins the call order) and performs no reads of its own. It never claims an email was delivered, queued or pending, and nothing auto-resolves: only the owner's action closes a response (HON-7). Governs: DeclineFollowUpSection.

## waitlist-import-provenance-required

- `components/waitlist/add-to-waitlist-panel.tsx` · `state`: When importing a waitlist entry, neither 'when did they join' option is preselected, because the answer decides where the person lands relative to everyone already waiting and must be chosen deliberately. Governs: provenance radio group in AddToWaitlistPanel.

## waitlist-invitation-facts

- `components/waitlist/invitation-facts.tsx` · `InvitationFacts`: Invitation facts are presentation only and show exactly what was recorded, newest first, with nothing inferred: the deadline and the recorded expiry time are separate lines, and a release without a reason says 'reason not recorded'. Governs InvitationFacts.

## waitlist-invitation-summary-privacy

- `components/waitlist/invitation-booking-summary.tsx` · `InvitationBookingSummary`: InvitationBookingSummary shows the owner counts only for invitations sent in the stated 30-day period: no name, contact detail or token, no link to a person and no action.

## waitlist-invite-beyond-estimate

- `components/waitlist/invite-composer.tsx` · `weekdaysKey`: StatefulInviteComposer refreshes the capacity estimate on a draft change, an explicit recheck, and when the tab becomes visible again, because availability moves while the page sits open.
- `components/waitlist/invite-composer.tsx` · `BeyondEstimateConfirm`: BeyondEstimateConfirm's Invite anyway submits the same form with the one explicit allow field the server reads, and is disabled while the send is in flight so a double press cannot send twice. Cancel sends nothing.
- `components/waitlist/invite-composer.tsx` · `atZero`: When the capacity estimate is zero, Send opens a confirmation and only an explicit Invite anyway sends; the estimate is advice and never blocks. The confirmation belongs to the scope it opened for, so changing service or window closes it.

## waitlist-invite-composer

- `components/waitlist/invite-composer.tsx` · `errorId`: InviteComposer's FieldSection is one column at every width because the composer is used on a phone between clients; two columns would halve the touch targets.
- `components/waitlist/invite-composer.tsx` · `errorId`: InviteComposer puts the label id on a wrapping span instead of adding an id prop to the shipped SectionLabel primitive, so the composer does not widen a live primitive for its own needs.
- `components/waitlist/invite-composer.tsx` · `PresetRadio`: PresetRadio is a real radio input (sr-only, still focusable) with the pill as its label, so the choice is submitted natively and the checked state comes from :checked. It replaced a button with aria-pressed that submitted nothing. Selection is shown by border, not colour alone, for colour-blind staff.
- `components/waitlist/invite-composer.tsx` · `WeekdayCheckbox`: WeekdayCheckbox is a real checkbox so the group submits allowed_weekdays natively and an empty group genuinely means any day.
- `components/waitlist/invite-composer.tsx` · `InviteComposer`: InviteComposer remounts StatefulInviteComposer with a key from composerIdentity instead of resetting state in an effect, because useReducer reads its initial argument once; keying resets in the same commit so no frame shows one person's row with another's scope.
- `components/waitlist/invite-composer.tsx` · `InviteComposerProps`: InviteComposerProps.entryId namespaces every id the composer emits, so two mounted composers cannot point at each other's labels and errors.
- `components/waitlist/invite-composer.tsx` · `InviteComposerProps`: InviteComposer receives an already chosen entryName and never lets the person be chosen inside it, because choosing people in the composer made a single invitation and a bulk claim look like one control.
- `components/waitlist/invite-composer.tsx` · `InviteComposerProps`: InviteComposer's action is null until the integration supplies a server action, and while null Send is disabled rather than a button that quietly does nothing. The component never calls the database, resolves the actor or decides permission; it only collects answers.
- `components/waitlist/invite-composer.tsx` · `draftContext`: InviteComposerView validates the draft against the filtered bookable service list, so a serviceId no longer in it invalidates the draft instead of the summary falling back to 'any service' while the payload keeps the stale id.
- `components/waitlist/invite-composer.tsx` · `windowPreset`: InviteComposerView reads the window and days preset modes from reducer state instead of re-deriving them from values, which would remove the custom field the moment a typed number matched a preset.
- `components/waitlist/invite-composer.tsx` · `serviceMissing`: When the chosen service is missing from the list, InviteComposerView treats the draft as invalid and withholds the summary instead of describing it as 'any service', a scope the send would not carry.
- `components/waitlist/invite-composer.tsx` · `outcomeAction`: InviteComposerView disables Send when no action binding exists, in addition to the capability gate. The send result is rendered by InviteOutcomeBoundary above the queue, because a committed admission moves the row to invited and unmounts this composer.
- `components/waitlist/invite-composer.tsx` · `answered`: InviteComposerView also shows the send answer beside Send, because a refusal does not revalidate and the boundary notice is off-screen. The scope key is captured at submit and the answer shows only while the on-screen draft still matches it, so a decline is never shown beside a window nobody sent.
- `components/waitlist/invite-composer.tsx` · `inlineAnswer`: InviteComposerView hides the inline send answer when that answer needs confirmation, because the beyond-estimate confirmation already carries the question. Showing both would put the same question beside Send twice.
- `components/waitlist/invite-composer.tsx` · `answerPairRef`: When a send answer first appears above Send, InviteComposerView scrolls the answer and Send into view with block nearest, because the inserted answer pushed both below the fold on phones. Focus is not moved, an unchanged answer does not re-scroll, and reduced motion gets an instant jump.
- `components/waitlist/invite-composer.tsx` · `via`: InviteComposer's hidden entry id is an identifier, not authority: the server still decides whether this practitioner may act on that entry.
- `components/waitlist/invite-composer.tsx` · `via`: In InviteComposerView the service select is labelled by the visible section heading through aria-labelledby; a separate sr-only label made screen readers announce 'Service' twice.
- `components/waitlist/invite-composer.tsx` · `via`: In InviteComposerView the service select is marked required so assistive technology is told the placeholder option is not a value.
- `components/waitlist/invite-composer.tsx` · `via`: The service select carries aria-invalid and aria-describedby itself, because a screen-reader user lands on the control, not the error paragraph, and would otherwise not learn why Send is blocked.
- `components/waitlist/invite-composer.tsx` · `via`: In InviteComposerView the custom window input maps an empty box to NaN, not 0, so the draft stays invalid instead of becoming a number nobody typed.
- `components/waitlist/invite-composer.tsx` · `via`: In InviteComposerView the weekday checkboxes render only while the Custom days preset is selected; the preset radio still submits custom, so a set with nothing ticked reaches the payload as an explicit empty set rather than a missing answer.
- `components/waitlist/invite-composer.tsx` · `via`: InviteComposerView withholds the scope summary for any invalid draft, not only a vanished service, because the summary describes what will be sent and an incomplete draft sends nothing.
- `components/waitlist/invite-composer.tsx` · `via`: In InviteComposerView the answer-and-Send pair (answerPairRef) sets scroll margins honoured by scrollIntoView: top is the measured app header (--settings-top from the settings shell, 4.5rem fallback) plus about 4rem for the sticky title bar under 700px, and only 1rem from 700px where that bar is static; bottom is 16px for the keyboard or home bar.
- `components/waitlist/invite-composer.tsx` · `via`: InviteComposerView renders the primary Send full width and first in the DOM, because on a phone it is the control the thumb reaches for; putting Cancel first for desktop visual order would put it under the thumb.

## waitlist-invite-outcome-attribution

- `components/waitlist/invite-outcome-boundary.tsx` · `SubmittedInvitation`: InviteOutcomeResult `entryId` only attributes an answer to a prospect; it is never used as authority for anything.
- `components/waitlist/invite-outcome-boundary.tsx` · `OUTCOME_ENTRY_FIELD`: InviteOutcomeBoundary reads only `OUTCOME_ENTRY_FIELD` from the submission and resolves the prospect name from the server-rendered roster, because the composer guard allows only declared intent fields as hidden inputs. The field name comes from `COMPOSER_FIELD_NAMES.entryId`, never a literal; a guessed name silently lost attribution while message assertions still passed.
- `components/waitlist/invite-outcome-boundary.tsx` · `useInviteOutcomeFor`: useInviteOutcomeFor returns the latest answer only for this prospect so the composer can show a refusal beside its Send button; the boundary's notice sits above the whole queue and was out of view for rows far down the page.
- `components/waitlist/invite-outcome-boundary.tsx` · `tone`: InviteOutcomeBoundary does not announce a "needs confirmation" notice as an outcome; it is a question the composer asks the owner beside Send.
- `components/waitlist/invite-outcome-boundary.tsx` · `tone`: InviteOutcomeBoundary's single notice names the prospect, because one notice serves every row and without the name a practitioner who invited two people in a row cannot tell whose answer they are reading.
- `components/waitlist/invite-outcome-boundary.tsx` · `entryId`: InviteOutcomeBoundary captures the entry id from the submission before awaiting the action, so the answer cannot be attributed to whichever row is rendered when it returns; a later submission replaces the state wholesale.
- `components/waitlist/invite-outcome-boundary.tsx` · `entryName`: InviteOutcomeBoundary resolves the prospect name from the server roster before awaiting the action, because the row may have left the list by the time the answer renders.

## waitlist-join-submission

- `components/waitlist/waitlist-join-form.tsx` · `submit`: WaitlistJoinForm refuses a second submit in the handler while pending as well as disabling the CTA.
- `components/waitlist/waitlist-join-form.tsx` · `validated`: WaitlistJoinForm's client validation only tells someone about a blank field without a round trip; the server revalidates the submission independently and nothing downstream may trust the client check.
- `components/waitlist/waitlist-join-form.tsx` · `result`: WaitlistJoinForm treats a join-supplied mobile as an unverified candidate (`showMobileCandidateNote`), because the form proves no possession of the number and treating it as verified would let anyone enrol a victim against a phone they control.

## waitlist-lazy-hydration

- `components/waitlist/lazy-details.tsx` · `Gate`: Waitlist rows render their forms inside a LazyDetails whose body sits in a Suspense boundary that suspends during hydration until the row is reached (hover, focus, toggle or already open), so React keeps the server HTML dehydrated; hydrating every row made a cold press wait 128-298 ms (HON-109). Server render, no-script behaviour and form submission are unchanged, and it relies on the children's identity changing only when the server sends a new tree. Governs: LazyDetails.
- `components/waitlist/lazy-details.tsx` · `SETTLED`: The settled gate is a thenable marked fulfilled so React's use() reads it synchronously; the server render and an already-reached row must never suspend. Governs: SETTLED in lazy-details.
- `components/waitlist/lazy-details.tsx` · `firstChildren`: When a server action refreshes the page, Next applies the new tree in a transition, and a still-closed gate would suspend it forever so the screen kept the old tree after a successful action. A row whose children changed since the first render is therefore treated as reached. Governs: refreshed in LazyDetails.
- `components/waitlist/lazy-details.tsx` · `reach`: React retries a dehydrated boundary at higher priority with its old props before committing the transition, so the gate opens during render the moment new server children are seen; opening is idempotent. Governs: gate?.open() on refresh in LazyDetails.
- `components/waitlist/lazy-details.tsx` · `promise`: The Suspense body element is memoised on the gate promise and children: the hydration-snapshot flip re-renders the component, and handing a still-dehydrated boundary a new element makes React client-render it, suspend with a null fallback, and throw away the row's server HTML. Governs: body useMemo in LazyDetails.

## waitlist-legal-name

- `components/waitlist/profile-fields.tsx` · `firstId`: The 'I have one legal name' option is shown only when the single-name command is available (WAIT_04B_CAPABILITIES.singleLegalName); ticking it hides and empties the last-name field, and no family name is ever invented or split from the first name. Governs the singleNameOption prop.
- `components/waitlist/profile-fields.tsx` · `singleNameId`: Waitlist names are captured as two fields, not one, because a single name box cannot be addressed properly later and splitting it afterwards is a guess the product refuses to make. Governs the name fields in the waitlist profile fields.

## waitlist-over-invite

- `components/waitlist/over-invite-confirm.tsx` · `OVER_INVITE_CONFIRM_LABEL`: Callers of the over-invite confirmation compute expiringSoon with a 24-hour horizon to match its label; that count is studio-wide and informational, so a change in it alone does not re-ask the owner. The caller owns the batch's previous results, since omitting them re-attempts everything. A failed delivery that reached the provider can be resent if reopened, and only the server's duplicate guard prevents that. Governs OverInviteConfirm.
- `components/waitlist/over-invite-confirm.tsx` · `OVER_INVITE_NO_TIMES_LABEL`: The 'find no times to book' acknowledgement is required only when no appointments are estimated; the server refuses the send without it and a test pins its wording verbatim. Governs OVER_INVITE_NO_TIMES_LABEL.
- `components/waitlist/over-invite-confirm.tsx` · `blockImplicitSubmit`: Some browsers submit a form on Enter in a checkbox or text box, so the over-invite form ignores Enter everywhere except buttons and textareas; an invitation batch is never sent by a stray keypress. Governs blockImplicitSubmit.
- `components/waitlist/over-invite-confirm.tsx` · `OverInviteConfirm`: The over-invite form renders no entryId inputs of its own; the recipient chooser is the only source of entryId, so combining them can never post a person twice. Governs the recipientChooser prop.
- `components/waitlist/over-invite-confirm.tsx` · `OverInviteConfirm`: The over-invite batch key is generated once per page render, so a double submit sends one batch. Governs the batchKey prop.
- `components/waitlist/over-invite-link.tsx` · `OverInviteLink`: The link to the invite-beyond-the-estimate page renders only for an owner (a non-owner gets no element at all, not a hidden one), and the page behind it makes its own owner check too. Governs OverInviteLink.

## waitlist-over-invite-authority

- `components/waitlist/over-invite-form.tsx` · `OverInviteForm`: The over-invite chooser receives candidate names only, so no email address reaches the browser. The 'Send N more' line follows the actual selection count, and the hidden shown numbers and batch key exist only for re-asking and idempotency: the server recomputes everything and treats none of them as authority. Governs: OverInviteForm.
- `components/waitlist/over-invite-form.tsx` · `fresh`: After the server re-asks with fresh numbers they replace the page's original ones and stay until the server asks again; reverting on a later notice would drop the very checkbox that notice asks for. Governs: latest in OverInviteForm.

## waitlist-profile-completion-trust

- `components/waitlist/complete-profile-panel.tsx` · `mobileOnFile`: CompleteProfilePanel reads whether a mobile is on file from the stored entry, never from the draft, because the draft is browser state and could carry a mobile for an entry that has none.
- `components/waitlist/complete-profile-panel.tsx` · `result`: CompleteProfilePanel builds the patch with `completionPatchFromProfile(..., stored)` so the stored entry decides the patch arm and a submission cannot claim to supply a first number for an entry that already has one.
- `components/waitlist/complete-profile-panel.tsx` · `result`: CompleteProfilePanel locks the mobile field only when the entry already holds a number; it stays open otherwise because legacy entries have none and supplying one is the point of the visit.

## waitlist-queue-anchor-reveal

- `components/waitlist/workspace-queue.tsx` · `frame`: Bookmarks and delivered messages may link to the waitlist queue with only a URL fragment, which the server cannot see, so the client reveals the target group before scrolling to it. Governs: the anchor-reveal effect in the waitlist workspace queue.

## waitlist-recipient-chooser

- `components/waitlist/recipient-chooser.tsx` · `RecipientChooser`: The over-invite recipient chooser selects nobody by default and caps nothing; every selected id is posted as a hidden input so the form carries the whole selection across pages while only one page of checkboxes renders, and its buttons and search box never submit, so browsing never sends invitations. Governs: RecipientChooser.

## waitlist-reply-contact

- `components/waitlist/reply-contact.tsx` · `ACTION`: ReplyContact offers only plain links and clipboard copies: opening a link or pressing Copy changes no state, marks nothing handled and sends nothing. A waitlist response is closed only by its own form on the card.

## waitlist-sms-consent

- `components/waitlist/complete-profile-panel.tsx` · `CompleteProfilePanel`: CompleteProfilePanel `onSubmit` receives SMS consent as a separate argument from the profile patch, because consent is an act with its own record (`buildProspectSmsConsentRecord`) and merging the two would let a profile write imply an agreement.

## waitlist-texts-permission

- `components/waitlist/waitlist-texts-setting.tsx` · `WaitlistTextsSetting`: The studio's waitlist-texts switch defaults off and is a permission, not a send: a text still requires the person's recorded consent and an approved studio sender, and the card says what turning it on does and does not do. Governs: WaitlistTextsSetting.
