# Decision record: Charting and machine readings (components)

| Field | Value |
|---|---|
| **Status** | ACCEPTED |
| **Date** | 2026-12-06 |
| **Scope** | `components/` |
| **Source** | Inline code comments retired by comment-ratchet wave 1 (`/delete-comment`). Each entry restates one comment's reasoning and names the file and symbol it governs. |

Code no longer carries these reasons, so this file does. Change the code and the entry together.

## body-map-schematic-only

- `components/body-map-area-picker.tsx` · `BodyMapAreaPicker`: BodyMapAreaPicker is a schematic inline-SVG picker with clickable broad zones: it uses no image asset, upload, canvas, drawing or annotation, and sets the same `session_blocks.primary_area` value as the list AreaPicker. It is charting-only, so the shared AreaPicker and the treatment-plan editor are unaffected.
- `components/body-map-area-picker.tsx` · `active`: BodyMapAreaPicker renders a plain zone button for every BODY_ZONES entry because Neck and Other have no glyph label in the figure; the button row is what keeps every zone reachable.

## charting-custom-area-commit

- `components/multi-area-editor.tsx` · `MultiAreaEditor`: MultiAreaEditor adds a canonical area chip immediately on tap, but custom free text stays local draft state in the picker and reaches `commitCustomArea` only on an explicit Add or Enter. Committing per keystroke appended and persisted every prefix of the typed name as a separate area.

## charting-machine-context-read

- `components/charting-visit-draft.tsx` · `inflight`: The machine setup context is read once per visit and shared by every form that needs a saved block's machine; a failed read leaves it unloaded and releases the in-flight flag so a later request can retry without affecting the forms. Governs ensureMachineCtx in VisitDraftProvider.

## charting-machine-identity-write

- `components/machines/machine-first-setup-connected.tsx` · `MachineFirstSetupConnectedProps`: When a saved treatment area already holds xCell Pur readings (legacyReadingsLocked), MachineFirstSetupConnected refuses a native machine before the selector moves or anything is written, and the database refuses it too (migration 0301). The legacy machine stays choosable.
- `components/machines/machine-first-setup-connected.tsx` · `MachineFirstSetupConnectedProps`: MachineFirstSetupConnected reports onIdentityWritePending while a saved area's machine choice is being written, and the host holds its own Save for that time. If the block save committed first, the identity write would be refused as stale and the choice lost silently.
- `components/machines/machine-first-setup-connected.tsx` · `MachineFirstSetupConnectedProps`: In create mode MachineFirstSetupConnected hands the machine choice to the host form through onIdentityDraft so the host's Save writes the new area and its machine identity in one transaction.
- `components/machines/machine-first-setup-connected.tsx` · `sameIdentityChoice`: sameIdentityChoice identifies a registered unit by device id plus mode key; the pick carries no profile id (the server derives it), so comparing profiles would read every successful native change as a different machine. Only the existing workflow (no unit) is compared by profile id.
- `components/machines/machine-first-setup-connected.tsx` · `identityAttemptRef`: MachineFirstSetupConnected tracks the identity this panel itself wrote (written state) on top of the savedIdentity prop, because the prop is the page-load value; an area that recorded an identity here otherwise kept reporting none and a later clear took the preference-only branch and falsely reported success. identityAttemptRef keeps an unconfirmed pick's key until a same-key retry settles it.
- `components/machines/machine-first-setup-connected.tsx` · `selectMachineInner`: selectMachineInner refuses a clear of a saved area's machine identity up front, before the preference is touched, because no command clears a saved identity; it can only be changed to another machine.
- `components/machines/machine-first-setup-connected.tsx` · `version`: Each machine pick on a saved area gets one idempotency key reused by every retry. The database answers a same-key retry from its receipt with the version that write produced, never the block's current version, so a colleague's later edit still conflicts (N-8).
- `components/machines/machine-first-setup-connected.tsx` · `adopted`: selectMachineInner records any machine adopted from a write settled during the call; a refusal that follows returns it as the fallback, or the panel would keep showing the machine from before the call.
- `components/machines/machine-first-setup-connected.tsx` · `settled`: If a different machine is picked while an earlier pick is unconfirmed, selectMachineInner settles the earlier write first so the new pick is written against the version that write produced, never a version it already moved.
- `components/machines/machine-first-setup-connected.tsx` · `saved`: When an identity write's answer is unknown, selectMachineInner keeps the attempt's key so asking again is answered from the receipt or writes once; a definitive refusal clears it because nothing was written.
- `components/machines/machine-first-setup-connected.tsx` · `got`: If a replay is answered from another pick's receipt and the stored identity differs from what was asked, selectMachineInner reverts to the stored machine so the panel shows what the database holds, not what was clicked.
- `components/machines/machine-first-setup-connected.tsx` · `out`: A preference request that throws after a saved area's identity was committed does not revert the choice; the committed identity stays and only a quiet 'not remembered' note is shown.
- `components/machines/machine-first-setup-connected.tsx` · `onSelectMachine`: onSelectMachine holds the host's Save (onIdentityWritePending) for the whole duration of a saved area's pick, preference write included, because it is a write against the block's version. A new area writes nothing here; its pick rides the host's Save.

## charting-machine-panel-autoselect

- `components/machines/machine-first-setup-connected.tsx` · `MachineFirstSetupConnectedProps`: When holdAutoSelect is set (the practitioner already typed charting values on a new area), the machine panel selects nothing by itself, no client-last, remembered or restored machine, because a native pick clears those values.
- `components/machines/machine-first-setup-connected.tsx` · `hasSavedIdentity`: MachineFirstSetupConnected opens the panel at once only for an area with a saved identity; every other charting path waits for a click so no on-mount server action runs on clinical forms.
- `components/machines/machine-first-setup-connected.tsx` · `hold`: Every automatic machine source (client-last, remembered preference, restored selection, remembered-unavailable note) is read only through the hold predicate, on every area. It once applied to new areas only, so an existing area with legacy settings auto-selected a native machine and the kind switch cleared them. A saved unit still wins first.
- `components/machines/machine-first-setup-connected.tsx` · `onlyChoice`: The one-choice preselect applies only in New view, on a new area, when no saved unit, client-last, remembered or held selection exists. The panel reads it once at mount so later view switches never change a selection, and it is a display default that saves nothing.
- `components/machines/machine-first-setup-connected.tsx` · `onlyChoice`: savedDeviceId and savedModeKey come from the area's own saved record, not the panel's current pick, which can be a remembered preference on an area that never saved an identity.
- `components/machines/machine-first-setup-connected.tsx` · `onlyChoice`: In create mode MachineFirstSetupConnected also reports a machine the panel resolved on its own (onResolvedChoice, marked not explicit), so what is shown is what the host's Save records.

## charting-machine-panel-prop-forwarding

- `components/machines/machine-first-setup-connected.tsx` · `onlyChoice`: MachineFirstSetupConnected forwards the remembered or client-last mode as initialModeKey; when nothing forwarded it the panel used each profile's first active mode and recorded readings against the wrong field contract.
- `components/machines/machine-first-setup-connected.tsx` · `onlyChoice`: MachineFirstSetupConnected forwards suggestedMachine (the client's last setup unit), which the panel offers but does not select when nothing is remembered; it is inert in the real route unless forwarded here.
- `components/machines/machine-first-setup-connected.tsx` · `onlyChoice`: unitNames is resolved on the server because only the server can see retired units, and must be forwarded to the panel; omitting it left the lookup inert in production while direct-render tests passed (Codex 2351742d).
- `components/machines/machine-first-setup-connected.tsx` · `onlyChoice`: Every MachineSetupContext field, including recordedSetup, must be forwarded from MachineFirstSetupConnected to the panel. Fields have repeatedly died at this hop while direct-render tests passed (Codex 2351742d, 15cc6c99), so tests/components/machine-first-setup-panel.test.ts derives the field list from the type and fails on an omission.
- `components/machines/machine-first-setup-connected.tsx` · `onlyChoice`: onSettingDraft (create mode) is forwarded rather than recreated; the context-forwarding guard cannot see it because it is not a context field, so a separate source assertion pins it (currently in tests/components/machine-setting-draft.test.ts).
- `components/machines/machine-first-setup-connected.tsx` · `onlyChoice`: settingDraftFrozen and similar values must be forwarded from MachineFirstSetupConnected to the panel; five values in this lane were computed correctly and dropped at exactly this hop.

## charting-machine-setup-context-scope

- `components/machines/machine-first-setup-connected.tsx` · `MachineFirstSetupConnectedProps`: MachineFirstSetupConnected sends the route's clientId and sessionId to loadMachineSetupContext; the server authorizes the pair before reading. Without them the prior-setup read can only ask a studio-wide question and could show another client's settings.
- `components/machines/machine-first-setup-connected.tsx` · `loaded`: ensureContext reports a MultiPlex route to the host only when the loaded context has one; a route-less answer never calls onMultiplexRoute with no route, so the pill the server offered stays and the load can be retried.
- `components/machines/machine-first-setup-connected.tsx` · `loaded`: A failed machine-setup context load is reported in the panel only; charting fields below are unaffected and still save, so the failure is not escalated.
- `components/machines/machine-first-setup-connected.tsx` · `loadTokenRef`: Only the host's multiplexLoadToken starts a MultiPlex context load. A cached context with a route is reused; otherwise the load runs or is joined and answers under the token current when it settles, and the host ignores answers for any token but its current one.
- `components/machines/machine-first-setup-connected.tsx` · `onlyChoice`: MachineFirstSetupConnected passes the MultiPlex request to the panel only when the context carries a route; a route-less context is not a refusal, the host retries the load and the request is applied under the same token when a routed context arrives.
- `components/machines/machine-first-setup-connected.tsx` · `onlyChoice`: The machine catalogue passed to the panel is whatever the server resolved, so the synthetic demo profile reaches the client only when the server's gate allows it.

## charting-new-view-additive

- `components/charting-view-context.tsx` · `NewViewStep`: New-view-only charting elements (step headings, hints) render nothing in Current view, so Current view's markup stays exactly as it was; they are display only and hold no state or control. Governs: NewViewStep, NewViewOnlyStep, NewViewHint.

## charting-override-badge

- `components/entry-row.tsx` · `isOverride`: The override badge shows only when an entry's mode and its block's mode are both recorded and differ. Backfilled blocks and entries with a null mode never trigger it, so missing legacy data is never presented as a practitioner overriding the block.

## charting-probe-selection

- `components/probe-picker.tsx` · `ProbePicker`: ProbePicker only offers brand, material and option combinations present in the lib/probes.ts catalog, so an impossible probe cannot be chosen; the stored value is a catalog key the server re-validates. It is the single picker shared by the block charting form and the whole-session copy editor so the two cannot drift.

## charting-remove-area-soft-delete

- `components/remove-area-button.tsx` · `RemoveAreaButton`: RemoveAreaButton removes an incorrectly recorded treatment area only from a draft chart: it summarises the attached passes and photos, requires a reason (at least 10 characters, enforced by the RPC), and calls an atomic aggregate soft-delete that voids the area, its passes and images in one transaction. The record is preserved, never hard-deleted.

## charting-retained-state

- `components/charting-state-provider.tsx` · `valueRef`: useRetainedState's setter is stable per (store, key) and reads the current value from valueRef, so successive functional updates in one tick compose exactly as with useState. Reading the render-time value instead would drop updates.

## charting-save-visit-orchestration

- `components/charting-visit-save.tsx` · `SaveOutcome`: ChartingVisitSaveProvider's Save visit only calls each section's own registered saver in page order and adds no write of its own. It is not atomic, skips sections that are mid-save or hold an unresolved outcome, allows one run at a time via an in-flight flag, and never finishes the appointment, sends postcare, charges or changes the view.
- `components/charting-visit-save.tsx` · `SaveOutcome`: In charting-visit-save, an "unknown" SaveOutcome means the answer was lost and the save may or may not have happened, so Save visit never retries it.
- `components/charting-visit-save.tsx` · `register`: ChartingVisitSaveProvider's unregister removes only its own entry, because a remount under the same section id may already have replaced it.
- `components/charting-visit-save.tsx` · `order`: Save visit snapshots section order at click time but looks each saver up again when its turn comes, because a section that saves closes its form and may re-register.
- `components/charting-visit-save.tsx` · `api`: The Save visit results list shows only fixed phrases for held or failed sections, because a section's own message can name typed clinical values or come from a thrown error; the detail stays on that section.

## charting-touch-target-floor

- `components/session-payment-prepare-card.tsx` · `r`: Payment controls on the charting surface use `min-h-[44px]` because they are pressed on a phone with a client in the chair, matching the touch-target floor of the other charting surfaces.

## charting-view-preference-save

- `components/use-charting-view-preference.ts` · `useChartingViewPreference`: Choosing a charting view changes it at once in this tab regardless of whether saving the preference succeeds; the save only decides whether a notice appears, and a late reply from an older choice cannot overwrite the notice of a newer one. Governs: useChartingViewPreference.

## charting-view-switch

- `components/charting-view-shell.tsx` · `isNew`: ChartingViewShell keeps the charting-view-content div as the first child in every view so its position never changes and React never remounts it; a view switch must not unmount editors holding unsaved charting values.

## charting-visit-draft-display-only

- `components/charting-visit-draft.tsx` (module): The visit draft context is display-only: forms report to it, but it holds no value a form reads back, saves nothing and submits nothing. Without a provider, reporting is a no-op so forms behave identically everywhere else. Governs VisitDraftProvider and useReportVisitDraft.

## charting-visit-draft-recency

- `components/charting-visit-draft.tsx` · `seq`: The visit summary orders forms by when each was last edited (its activity token changed), not by whether its summary values changed, so editing form A again after B makes A current. Governs report in VisitDraftProvider.

## charting-whole-session-copy

- `components/copy-draft-card.tsx` · `CopyDraftCard`: CopyDraftCard edits a CopyAreaDraft only in parent state and performs no server action or database write. It reuses the block charting form's widgets and mode gating so the two cannot drift, and performed treatment time is deliberately not editable: today's minutes are never copied.
- `components/copy-draft-card.tsx` · `setMode`: CopyDraftCard.setMode clears every reading the new mode does not show, mirroring the data layer's mode gating, so an off-mode value never lingers in the card; the server re-gates regardless.
- `components/copy-draft-card.tsx` · `next`: CopyDraftCard clears thermolysisDurationSeconds when the Apilus modality changes to OmniBlend, because OmniBlend has no thermolysis duration and a hidden reading must not be committed. This mirrors the block charting form.

## electrolysis-entry-duplicate-guard

- `components/log-electrolysis-entry-form.tsx` · `handleSubmit`: Once an electrolysis entry's save answer was lost or unverified the entry may have been saved, so a second submit (including Enter in a field, which bypasses the disabled button) is refused in the submit handler itself until the session is reloaded, preventing a duplicate clinical entry. Governs: handleSubmit and needsReload in the electrolysis entry form.

## machine-draft-registry

- `components/machines/draft-registry.tsx` · `DraftFlags`: Unsaved machine state per BlockSetupForm lives in one registry modelled on level, not edge: each owner has its own useId key, writes its flags in a layout effect keyed on the values, and removes its key only on unmount; `anyDraft` and `anyUnresolved` are derived. Unmounting an owner mid-save drops its hold and retry key, so every control that can unmount the reading entry stays gated on `anyUnresolved`.
- `components/machines/draft-registry.tsx` · `useReportDraft`: useReportDraft writes in an effect keyed on the flag values and removes in an effect with no dependencies, so an owner's entry is removed only on unmount.
- `components/machines/draft-registry.tsx` · `id`: useReportDraft logs an error outside production and test when no DraftRegistryProvider is in scope, because every report would silently no-op and the leave guard and Cancel gate would fail open.
- `components/machines/draft-registry.tsx` · `id`: The removal effect in useReportDraft deliberately has an empty dependency list; adding one would remove the owner's entry on a change rather than on unmount.

## machine-draft-remount-on-identity

- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: The setting draft and reading entry are keyed by device, profile, profile version and mode, because the draft is keyed by group, stage and field but not by mode; without the remount a value typed under one mode could be submitted under another without being re-read (Codex ebc69ff6). Governs: key on MachineSettingDraft and MachineReadingEntry.

## machine-editable-flag

- `components/machines/setting-draft-fields.tsx` · `k`: A machine field's editable:false means the practitioner cannot change the value on the machine, not that it cannot be charted, so the input stays enabled (Codex, 15cc6c99). Governs the reading input in SettingDraftFields.

## machine-identity-freeze-during-save

- `components/machines/machine-first-setup-panel.tsx` · `identityFrozen`: While either a create-mode save or a revision save is unresolved, the machine and mode controls are frozen: the identity is part of the payload both idempotency digests are bound to, and switching away can unmount the component holding the retry key. Governs: identityFrozen.
- `components/machines/machine-first-setup-panel.tsx` · `handledMultiplexSeq`: A MultiPlex mode request that arrives while a create save is pending or unknown is dropped and reported as not applied, never queued, so no click can move the identity under an unresolved save (Codex P1). Governs: the multiplexRequest effect.

## machine-kind-from-saved-identity

- `components/machines/machine-first-setup-panel.tsx` · `savedUnavailable`: The machine kind reported to the host comes from the saved identity, not from whether the unit is still selectable: a saved native area whose unit was retired must still report native, otherwise the legacy fields appeared and a save could write legacy values onto a native area. Governs: savedUnavailable and machineKind.

## machine-mode-scoping

- `components/machines/machine-first-setup-panel.tsx` · `nextPick`: When the machine changes, the mode resets to the new device's own first supported mode; carrying the previous key over would persist a key from a different profile, which has no meaning. Governs: nextMode in chooseDevice.
- `components/machines/machine-first-setup-panel.tsx` · `chosenModel`: Modes are offered from the physical unit (supportedModes(device, profile)), not from the model, because a mode gated on an option the device lacks would only be refused later at capture. A saved unit that is retired or unavailable is still reported by its saved name rather than as no machine. Governs: modes and chosenModel.

## machine-mode-unresolved

- `components/machines/machine-first-setup-panel.tsx` · `modeKeySet`: A stored or remembered mode key that the unit does not offer is shown as an explicit unresolved state with no mode selected, never silently as the unit's first mode, so no reading can be recorded under a mode the record does not hold (Vercel Security Review 01M6VEJJ83G4GZ10DFCKMJAEVP). The check is a null check, so an empty-string key counts as set and unresolved. Governs: modeUnresolved and mode.

## machine-multiplex-outcome-contract

- `components/machines/machine-first-setup-panel.tsx` · `onMultiplexOutcome`: For every MultiPlex request with want set that the panel handles, it reports exactly one outcome: applied, or not applied (not routable, a saved area, frozen, or the choice threw). It is never silent, because the host waits on that outcome to settle its MultiPlex state.

## machine-multiplex-readings-portal

- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: The MultiPlex readings editor is rendered through a portal into the visit form's host element: the visit form owns the layout, while the editor must stay inside the panel's existing draft-registry provider. Governs: placeReadings.

## machine-multiplex-xcell-mode

- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: The MultiPlex unit is reached through the xCell entry's mode and is never listed as a second xCell; it is hidden whenever the existing xCell option is offered, except when it is already the area's chosen identity and no route is active (HON-71). Governs: pickerUnits call in the machine dropdown.

## machine-owner-affordances-server-flag

- `components/machines/machine-first-setup-panel.tsx` · `canManageMachines`: MachineFirstSetupPanel shows owner-only machine management only when the server passes canManageMachines. The panel never works out ownership for itself, and the flag defaults to off.

## machine-panel-entry-arms

- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: The panel records readings when a block and recorder exist, collects a create-mode draft when the host can carry one, and otherwise shows the field contract read-only, because a clinical form that accepted numbers and then discarded them is worse than one that does not ask. Governs: placeReadings branch in MachineFirstSetupPanelImpl.

## machine-picker-single-control

- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: The machine dropdown keeps its empty 'Choose machine' option after a choice because selecting it is the way to clear the selection; there is no separate clear control. Governs: the machine-select element.
- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: The machine is chosen through one always-visible labelled dropdown; the earlier pill row was removed because two controls for one decision is the conflicting set the assignment ruled out (#860 6156583955). Governs: the nothing-chosen arm of MachineFirstSetupPanelImpl.

## machine-reading-group-identity

- `components/machines/machine-reading-entry.tsx` · `MachineReadingEntryProps`: MachineReadingEntry `recordedGroups` is used only to recover which setting groups exist so a change is attributed to the probe it was made on; it restores identities, never values. It is required rather than optional because omitting it silently reintroduces the misattribution defect; an empty array means nothing recorded.
- `components/machines/machine-reading-entry.tsx` · `recordedKeysOf`: recordedKeysOf is the single definition of the recorded group-key set, read at mount and at every re-seed, so the staleness comparison cannot be made against a differently computed baseline.
- `components/machines/machine-reading-entry.tsx` · `fieldGroups`: MachineReadingEntry `groupOrdinal` is monotonic: a removed group's identity is never reissued, because reuse would merge two probes into one revision history. It is seeded from the highest ordinal in the restored draft, since starting at 1 beside seeded g1 and g2 would mint a second g2.
- `components/machines/machine-reading-entry.tsx` · `fieldGroups`: MachineReadingEntry captures `expectedGroupKeys` once, together with the ordinal seed, and sends them with the save for a server-side comparison in the same request as the write. If the recorded set moved, the next identity is no longer valid and the new group would otherwise be filed as a revision of someone else's (Codex review on #860).
- `components/machines/machine-setting-draft.tsx` · `fieldGroups`: MachineSettingDraft `groupOrdinal` is monotonic and never derived from the list, so a removed group's identity is never reused and revision history is not corrupted.
- `components/machines/machine-setting-draft.tsx` · `payload`: MachineSettingDraft parks max(ordinal counter, highest id in the draft) because an add reports before its ordinal advance applies; parking the counter alone reissued the same id after an add, remove and switch back.

## machine-reading-partial-group

- `components/machines/machine-reading-entry.tsx` · `partial`: MachineReadingEntry is saveable only when something is complete and nothing is half-finished. A partially filled group blocks the save rather than being skipped, because skipping would silently discard numbers the practitioner typed and submitting it would be refused.
- `components/machines/machine-reading-entry.tsx` · `out`: MachineReadingEntry names each partially filled setting group in its blocking message instead of skipping it, because leaving it out would discard numbers the practitioner typed.

## machine-reading-range-confirmation

- `components/machines/machine-reading-entry.tsx` · `warnings`: In MachineReadingEntry, a value outside a documented range warns and requires the practitioner's confirmation tick; it is never clamped and never refused. The tick is currently a client-side gate only and is not recorded anywhere.
- `components/machines/machine-reading-entry.tsx` · `warningKeys`: A range-warning confirmation belongs to the value it was given for: its key binds group, field, value and code, so when the value changes or goes, the tick is dropped.

## machine-reading-retry-key

- `components/machines/machine-reading-entry.tsx` · `MachineReadingEntryProps`: MachineReadingEntry `onRecord` submits every settings group in one atomic save, so a partial save is not representable. Its `idempotencyKey` identifies the save and is reused on every retry, which makes retrying after a lost response safe; its lifetime is owned by lib/machines/save-attempt.ts.
- `components/machines/machine-reading-entry.tsx` · `MachineReadingEntryProps`: MachineReadingEntry holds submission while `submissionHeld` is true (a machine or mode change is being written), because the entry still belongs to the old machine while the record may already hold the new one. The draft is kept; the entry remounts for the new machine or works again on refusal.
- `components/machines/machine-reading-entry.tsx` · `seeded`: MachineReadingEntry tracks the whole save as one state machine, with its rules in lib/machines/save-attempt.ts, because the save is a single atomic call: either it committed or it did not. That makes per-group committed, refused and unknown bookkeeping unreachable, and it decides whether a clinical capture is written, written twice, or reported as written when nobody knows.
- `components/machines/machine-reading-entry.tsx` · `transportHold`: MachineReadingEntry reports `transportHold` (pending or unresolved) to the host rather than its own `frozen`, because the host's machine picker, mode picker and Cancel are frozen only to protect the save's retry key while it is at risk. An acknowledged save has no key to protect and must release them (Codex review on #860).
- `components/machines/machine-reading-entry.tsx` · `hasDraft`: MachineReadingEntry reports attention to the New-view visit summary for a refused save or one with an unknown outcome; a request still in flight is not a failure. The report is display-only and is never read back.
- `components/machines/machine-reading-entry.tsx` · `editDraft`: In MachineReadingEntry every draft edit closes the open save, so a changed draft mints a new idempotency key. Otherwise a corrected value after a refusal could be absorbed by the database as a retry of the refused save. Edits are refused at the handler too, not only at the controls.
- `components/machines/machine-reading-entry.tsx` · `key`: MachineReadingEntry takes the idempotency key before calling onRecord and keeps it across retries of the same save; minting one per attempt would make each retry a new save, and never minting would make a deliberate second capture impossible.
- `components/machines/machine-reading-entry.tsx` · `out`: "Record a setting change" in MachineReadingEntry starts a new save with a new key, because inheriting the previous key would make the database absorb deliberately re-read settings as a retry of the capture just recorded. The group ordinal is not reset, so a removed or existing group id is never reissued.
- `components/machines/machine-reading-entry.tsx` · `out`: MachineReadingEntry keeps its own fields frozen after an acknowledged save; the practitioner presses "Record a setting change" to start a new capture rather than editing the recorded one.

## machine-reading-testids

- `components/machines/machine-prior-setup.tsx` · `named`: Prior-setup values carry a test id per group, stage and field so browser proofs read a specific probe's value instead of substring-searching text that also prints dates and units; the stage is included when present so two stages sharing a key do not collide, and unstaged profiles keep the original id. Governs the prior-setup data-testid.
- `components/machines/machine-recorded-setups.tsx` · `at`: Recorded-change test ids include the stage when there is one because two stages reusing a field key produced duplicate ids; unstaged modes keep their original id. Governs the recorded-change data-testid.

## machine-record-atomic-save

- `components/machines/machine-first-setup-panel.tsx` · `MachineFirstSetupPanelProps`: Recording machine settings is one atomic save carrying every settings group in a single call, replacing a per-group loop, so a partial outcome is unreachable; reintroducing per-group calls would bring that back. Governs: MachineFirstSetupPanelProps.onRecord.

## machine-recorded-count-honesty

- `components/machines/machine-first-setup-panel.tsx` · `recordAndCount`: The 'recorded' status line may only claim readings that a save issued by the panel actually returned ok for, so counting is done in the panel wrapper (recordAndCount) rather than inside MachineReadingEntry. Governs: recordAndCount.
- `components/machines/machine-first-setup-panel.tsx` · `written`: After a save, the panel uses the database's own written count rather than the number of readings sent, because a reused (idempotent) submission writes nothing and reports the readings the earlier attempt recorded. Governs: recordAndCount.
- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: The status line shows current settings (the highest revision of each group, absences excluded), never the row count, and shows a number only while the recorded list is known current; after a save, until the host refresh lands, no number is shown because a later revision can have fewer fields. Governs: readingsSaved and readingsExact.

## machine-recorded-setup-visibility

- `components/machines/machine-first-setup-panel.tsx` · `MachineFirstSetupPanelProps`: Settings already recorded against a treatment block are passed in and shown on the panel, because captures are immutable and when they were invisible after a reload the practitioner's only options were to re-record (appending a duplicate capture) or guess. Governs: MachineFirstSetupPanelProps.recordedSetup.
- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: Today's recorded settings render above last visit's reference, and both above the entry fields, following the practitioner's order of questions; burying today's record below last visit would hide the one that prevents a double capture. Governs: MachineRecordedSetups and MachinePriorSetup order.

## machine-register-model-reconcile

- `components/machines/machine-register-form.tsx` · `profileId`: The register form derives the selected profile id on every render, so a model that has left the list can never be submitted while the menu shows another. Governs profileId in MachineRegisterForm.

## machine-resolved-choice-reporting

- `components/machines/machine-first-setup-panel.tsx` · `MachineFirstSetupPanelProps`: The panel reports the machine and mode in force after every resolution, including ones it makes itself from a remembered, restored or suggested choice, because a machine shown on screen must be the machine the area saves; reporting only explicit picks left an auto-selected machine the save never carried. Governs: onResolvedChoice.
- `components/machines/machine-first-setup-panel.tsx` · `resolvedModeKey`: The existing charting workflow is reported as a resolved choice too; the effect re-fires on every new host callback, and reporting nothing for it let a later pass overwrite the host's draft with none so the area saved with no machine. Governs: the onResolvedChoice effect.

## machine-selectable-devices-scope

- `components/machines/machine-first-setup-panel.tsx` · `selectable`: The machine picker lists devices only when the panel has a real practitioner and studio scope, because devices belong to a studio and the filter is studio-scoped. Without that identity the panel shows the catalogue status and nothing else rather than guessing which devices apply.

## machine-selection-persistence

- `components/machines/machine-first-setup-panel.tsx` · `MachineFirstSetupPanelProps`: Restoring the machine and mode from a reopened block's saved capture seeds the panel's selection, but the stored practitioner default stays unchanged; reopening a visit must never claim or change what is remembered. Governs: MachineFirstSetupPanelProps.restoredSelection and restoredSelection().
- `components/machines/machine-first-setup-panel.tsx` · `MachineFirstSetupPanelProps`: The panel's persistence capability is passed in, and a test double passes its own test-store capability, which the status line renders with its own copy, so a test-store render can never read as production persistence. Governs: MachineFirstSetupPanelProps.persistence and PersistenceStatus.
- `components/machines/machine-first-setup-panel.tsx` · `MachineFirstSetupPanelProps`: Choosing a machine must call the persister (onSelectMachine) rather than only setting React state; previously the panel reported database persistence while the stored default never changed and a refresh restored the old machine (Codex 9c6fbbe5). Passing null forgets the selection. Governs: MachineFirstSetupPanelProps.onSelectMachine.
- `components/machines/machine-first-setup-panel.tsx` · `identityFrozen`: A one-choice preselect selects the only usable unit but must not claim anything is remembered, so it is seeded as restoredSelection(deviceId, null) rather than as a stored selection. Governs: the selection initialiser in MachineFirstSetupPanelImpl.
- `components/machines/machine-first-setup-panel.tsx` · `PersistenceStatus`: What is and is not saved is stated in the UI rather than left to a code comment, because practitioners reasonably assume a panel that lets them choose a machine remembers it. Governs: PersistenceStatus.

## machine-selection-write-first

- `components/machines/machine-first-setup-panel.tsx` · `writeFirst`: For a saved area, a machine or mode pick is written first and applied only after the write settles: moving the panel first unmounts the reading entry, so a refusal remounted it empty and the typed readings were lost. A new area writes nothing, so its pick stays immediate. Governs: chooseDevice and chooseMode writeFirst.
- `components/machines/machine-first-setup-panel.tsx` · `write`: On a saved area a thrown selection write (a server failure rather than a refusal) is treated as reverted: the record is unchanged as far as the panel knows, so the panel must not move. Governs: the catch branch of chooseDevice.
- `components/machines/machine-first-setup-panel.tsx` · `write`: When a saved area's pick is refused, the panel stays on the stored machine and gives nothing back, because the write ran before anything moved; restoring typed values there would place hidden legacy fields under a native machine. Governs: the reverted branch of chooseDevice.

## machine-selection-write-ordering

- `components/machines/machine-first-setup-panel.tsx` · `MachineFirstSetupPanelProps`: When a selection write is refused after an earlier unconfirmed pick was already adopted by the database, the action returns that adopted machine as a fallback and the panel moves to it rather than to the machine it remembered, so picker and readings form never disagree with the confirmed identity. Governs: onSelectMachine result.fallback.
- `components/machines/machine-first-setup-panel.tsx` · `selectionRequestRef`: Selection, stored fact and note move together under lib/machines/selection-state. Overlapping machine picks can complete in either order, so only the latest request's completion is applied, tracked with a ref token that handlers started earlier can read without re-rendering. Governs: selectionRequestRef in MachineFirstSetupPanelImpl.
- `components/machines/machine-first-setup-panel.tsx` · `token`: Mode changes and device changes share one request token because both write the same stored selection; two counters would let a stale mode completion land after a newer device pick. Governs: selectionRequestRef use in chooseMode.
- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: Mode buttons are disabled by the same selectionPending flag as the device picker, because both write the same stored selection and letting one start while the other is in flight is the same race; they also share the identity freeze because the mode is part of the held retry key's digest. Governs: mode button disabled state.

## machine-setting-display

- `components/charting-visit-draft.tsx` · `visitMachineLine`: A machine's stored frequency already carries its unit (for example '27.12 MHz'), so the visit machine line shows it exactly as stored and never appends a unit. Governs visitMachineLine.

## machine-setting-draft-parking

- `components/machines/machine-setting-draft.tsx` · `MachineSettingDraftProps`: MachineSettingDraft `restore` hands back values typed under this machine and mode identity after the host switched away and back. Parked values are memory-only, held by the host for the open area, and never stored anywhere.
- `components/machines/machine-setting-draft.tsx` · `MachineSettingDraftReset`: MachineSettingDraftReset is a component rather than a call because the panel decides whether a collector renders; with no machine or mode the host would otherwise keep and save the last draft. A component can clear it as an effect, which the panel's render body cannot.
- `components/machines/machine-setting-draft.tsx` · `MachineSettingDraftReset`: MachineSettingDraftReset reports `null`, not an empty draft, because with no machine chosen there is no setup identity and an empty draft carrying a plausible identity is exactly what the host must be able to trust.
- `components/machines/machine-setting-draft.tsx` · `fieldGroups`: On mount MachineSettingDraft reports a restored draft in full under its own identity, so the host never holds another identity's values; a fresh mount reports the empty draft.
- `components/machines/machine-setting-draft.tsx` · `flipChannel`: MachineSettingDraft shows a note that its settings are saved together with the treatment area by the same Save, because unlike the reading entry form this is not visible from the fields themselves.

## machine-setup-read-failure-distinct

- `components/machines/machine-first-setup-panel.tsx` · `MachineFirstSetupPanelProps`: A failed read of next-visit guidance or of recorded captures is forwarded as its own flag and never flattened into an empty list, so 'could not find out' never renders like 'nothing there'. Governs: priorSetupUnavailable and recordedSetupUnavailable.
- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: MachinePriorSetup receives whether its read failed, so it can tell 'no previous treatment' from 'could not find out' instead of rendering the failure as silence. Governs: MachinePriorSetup unavailable prop.

## machine-stage-field-identity

- `components/machines/machine-prior-setup.tsx` · `fieldIdentity`: A machine field's identity within a mode is its stage key plus field key; keying on the field key alone merged stages that reuse a key (for example Duration and Intensity under two stages) and showed the wrong label (Codex, #860). Governs fieldIdentity.
- `components/machines/machine-prior-setup.tsx` · `labels`: The prior-setup label map is keyed by stage and field because keying by field alone merged two stages that reuse a key (Codex, #860). Governs the labels map in MachinePriorSetup.
- `components/machines/machine-recorded-setups.tsx` · `label`: Change-line labels match on stage as well as field key, so a change line never names another stage's label. Governs the label lookup in MachineRecordedSetups.
- `components/machines/machine-recorded-setups.tsx` · `unitName`: Recorded readings are grouped by the machine's stages because staged profiles repeat native labels and a flat list cannot say which value belongs to which component (Codex, #860); unstaged profiles render one unheaded bucket. Governs the stage grouping in MachineRecordedSetups.

## machine-suggested-offer

- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: The machine used at the client's last visit is offered only while nothing is chosen and only if the picker lists that unit; accepting it goes through chooseDevice (validation, persistence, failure note), and it never selects on its own. Governs: the machine-suggestion block and suggestedMachine.

## machine-unsupported-modes-visible

- `components/machines/machine-first-setup-panel.tsx` · `placeReadings`: Modes a machine model has but Hone cannot chart are listed with the reason, never hidden and never capturable, so the picker does not silently omit a real capability. Governs: unsupportedModes rendering.

## machine-withheld-catalogue

- `components/machines/machine-first-setup-panel.tsx` · `withheld`: The list of withheld machine models with their evidence reasons is not rendered in the treatment form, because it is procurement detail in the middle of charting, but withheld() stays exported for an owner or support machine-readiness surface (#860 6156583955). Tests assert both halves. Governs: withheld().

## mode-gated-readings

- `components/last-treatment-memory-card.tsx` · `hasBlockDetail`: Readings shown for a treatment block are gated by the block's mode, so a thermolysis block never shows stale galvanic readings left from an earlier mode. Governs the readings chips in LastTreatmentMemoryCard and the point-of-care memory loader.

## observation-source-display

- `components/machines/machine-prior-setup.tsx` · `named`: Prior-setup values show their observation source, because reproducing an estimate as though it were a machine reading is a clinical error. Governs the prior-source label in MachinePriorSetup.
- `components/machines/machine-recorded-setups.tsx` · `unitName`: Each recorded value shows its observation source, because an estimated value otherwise looks identical to one transcribed from the machine's display, and they are different clinical facts (Codex, #860). Governs the observation source label in MachineRecordedSetups.

## prior-setup-reference-display

- `components/machines/machine-prior-setup.tsx` · `unitName`: Prior setup names the physical unit only when its name resolves. The unit's id is never shown, because a bare id is noise to a practitioner; an unresolved unit leaves the machine model standing alone.
- `components/machines/machine-prior-setup.tsx` · `iso`: Past machine values are labelled 'Previous treatment' with a date and a note that they are not today's entries, because rendering them like fields to fill made them read as prepopulated; the entry draft always starts blank. Independently timed revisions are never presented as one instant (#860). Governs the heading of MachinePriorSetup.
- `components/machines/machine-prior-setup.tsx` · `iso`: Prior setup values are reference only, never defaults: a value not re-read from the machine today is not a reading, and the record must not acquire one through an unnoticed prefilled box. Governs the prior-setup reference note in MachinePriorSetup.

## probe-lot-current-stock

- `components/probe-lot-select.tsx` · `active`: ProbeLotSelect shortlists current stock only, meaning neither expired nor discarded (migration 0182), using the shared `isCurrentStock` predicate so the client cannot drift from the server-side selectors.
- `components/probe-lot-select.tsx` · `base`: In ProbeLotSelect, typing in the lot field is always a manual edit: it is never auto-replaced by an inventory match and it breaks any existing inventory link.
- `components/probe-lot-select.tsx` · `base`: ProbeLotSelect shows the Discarded badge alongside Expired rather than instead of it, because both facts matter when deciding whether to record that lot for a past treatment.

## recorded-reading-labelling

- `components/machines/machine-prior-setup.tsx` · `MachinePriorSetupProps`: Prior machine setups render against the exact recorded profile version: a reading's label comes only from that retained version, the recorded key is shown when it is unavailable, and units always come from the stored row. Relabelling an old number with a newer contract's words would make the record misstate what was recorded (MPX-03). Governs MachinePriorSetup.
- `components/machines/machine-prior-setup.tsx` · `labels`: The prior-setup label map carries labels only; units always come from the recorded reading so the component can never print today's unit for an old value. Governs the labels map in MachinePriorSetup.
- `components/machines/machine-recorded-setups.tsx` · `at`: Both sides of a recorded change print their own recorded unit, never one shared or catalogue unit, so a profile-version unit move is visible rather than silently harmonised (changesWithin refuses to pair across versions). Governs the change unit labels in MachineRecordedSetups.

## recorded-setting-change-pairing

- `components/machines/machine-recorded-setups.tsx` · `profile`: A 'changed' line is only produced for pairs changesWithin will make: never across probe groups, modes or profile versions, and never for a field re-read at the same value. Deriving the copy from it keeps the UI from claiming a change those rules exclude. Governs the change line in MachineRecordedSetups.

## setting-draft-freeze

- `components/machines/setting-draft-fields.tsx` · `k`: Reading inputs are disabled only while a save is in flight, because that save's payload must not move; this is a separate reason from the machine's editable flag. Governs the frozen prop in SettingDraftFields.

## setting-group-atomic-save

- `components/machines/setting-draft-fields.tsx` · `readiness`: Setting groups are saved in one atomic save, so there is no per-group 'recorded' or 'outcome unknown' badge: the UI must not report a mixed outcome the database can no longer produce. Governs the per-group header in SettingDraftFields.

## setting-group-id-ordinal

- `components/machines/setting-draft-fields.tsx` · `SettingDraftFieldsProps`: Setting-group ids come from a monotonic ordinal, so a removed group's id is retired and never reused by addGroup. Governs groupOrdinal in SettingDraftFields.

## treatment-reading-display-order

- `components/entry-row.tsx` · `thermoParts`: Thermolysis readings display in the machine's order: duration, then intensity, then pulse count and pulse delay. Governs the thermoParts ordering in EntryRow.
