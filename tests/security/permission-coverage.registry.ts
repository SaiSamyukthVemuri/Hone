// The explicit decision for every path that can write or release protected data, held beside the census that finds
// them (permission-census.ts). permission-coverage.test.ts requires that:
//   * every exported server action and every HTTP handler of a route file has an entry here, and no entry is stale;
//   * each entry equals what the code of that entry actually does today (its gate), so a refactor that removes an
//     owner guard, or adds a service-role client, fails here and is reviewed instead of passing unnoticed;
//   * every database command the app calls by name is listed, so a new one needs a decision.
//
// HOW TO READ AN ENTRY (grammar in permission-census.ts):
//   observed(keys)      also asks the permission engine, observe only
//   owner(helper|self)  a non-owner is refused at the top of its body
//   owner?(helper)      the helper only returns a refusal value; read the entry before relying on it
//   receptionist(selected_studio) first awaits the active receptionist guard for the selected studio.
//   staff               reaches the practitioner-and-studio helper. A receptionist is not a practitioner, so none of
//                       these is reachable by one. NO role distinction is found at the top of the body.
//   not_staff(class)    no staff session by design; the class is checked against the path
//   +admin              also uses a service-role client (bypasses row security)
//
// LIMITS, stated so nobody reads more into them than is there. The census sees only what an entry does itself, or
// through a helper it calls at the top level, to three calls deep. "staff" therefore means "no owner guard found
// there", NOT "any practitioner may do this": a guard nested inside a try whose catch carries on, or one that depends
// on a condition, is not seen. Read the entry. These owner-only cases were confirmed by hand and read as "staff":
// updateStudioBookingPrefsAction and updateNewClientAdmissionModeAction (assertOwner inside a try), moveServiceAction.
// Nothing here says the engine governs an entry: only `observed` entries ask it, and only to record the answer.
//
// TO ADD AN ENTRY: write what the code does, in the same words the test derives. A new action, route or database
// command must be added here, with the gate it really has.

export const PATH_DECISIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "app/(app)/appointment-settlement-actions.ts": {
    recordAppointmentSettlementAction: "staff",
    waiveAppointmentFeeAction: "staff",
    supersedeAppointmentSettlementAction: "staff",
  },
  // HON-123 / HON-122. Every action takes its studio and person from the signed-in session through ONE helper that returns null unless the practitioner is
  // the OWNER (checkout money is owner-only, HON-44), and refuses before any read when it does. "owner?(owner)" is that helper. The three that also use the
  // service role (prepare, run, receipt) re-derive the studio from the session and scope every row to it.
  "app/(app)/visit-payment-actions.ts": {
    getSplitStateAction: "owner?(owner)",
    startSplitBillAction: "owner?(owner)",
    recordExternalPaymentAction: "owner?(owner)",
    confirmTransferAction: "owner?(owner)",
    voidTransferAction: "owner?(owner)",
    cancelSplitCardAttemptAction: "owner?(owner)",
    refundExternalPaymentAction: "owner?(owner)",
    prepareSplitCardPaymentAction: "owner?(owner)+admin",
    runSplitCardPaymentAction: "owner(executeSessionPaymentChargeAction)+admin",
    refundCardPaymentAction: "owner?(owner)",
    recheckCardRefundAction: "owner?(owner)",
    resolveRefundReviewAction: "owner?(owner)",
    markRefundReviewedAction: "owner?(owner)",
    sendSplitCardReceiptAction: "owner?(owner)+admin",
  },
  "app/(app)/calendar/[id]/manual-fee-actions.ts": {
    prepareManualFeeChargeAction: "owner(self)+admin",
    chargeManualFeeAttemptAction: "owner(self)+admin",
    cancelManualFeeChargeAttemptAction: "owner(self)+admin",
    closeDeclinedFeeAttemptAction: "owner(self)",
    sendFeeReceiptAction: "owner(self)",
    refundFeeAttemptAction: "owner(self)+admin",
  },
  "app/(app)/calendar/actions.ts": {
    bookAppointmentForClientAction: "observed(appt.book)+admin",
    cancelAppointmentAction: "staff+admin",
    markAppointmentCompleteAction: "staff+admin",
    markAppointmentNoShowAction: "staff+admin",
    createClientForCalendarBookingAction: "staff",
    fetchLastServiceForClientAction: "staff",
    sendPostcareEmailAction: "staff+admin",
  },
  "app/(app)/calendar/appointment-repair-actions.ts": {
    loadAppointmentRepairStateAction: "staff+admin",
    revertAppointmentOutcomeAction: "staff+admin",
    setAppointmentNotesAction: "staff+admin",
  },
  "app/(app)/calendar/calendar-block-actions.ts": {
    createCalendarTimedBlockAction: "staff",
  },
  "app/(app)/calendar/check-practitioner/actions.ts": {
    reassignOpenAppointmentAction: "owner(self)+admin",
  },
  "app/(app)/calendar/find-time-actions.ts": {
    findCalendarOpeningsAction: "staff",
  },
  "app/(app)/calendar/move-appointment-actions.ts": {
    loadMoveSlotsAction: "staff+admin",
    moveAppointmentAction: "observed(appt.move,appt.reassign)+admin",
  },
  "app/(app)/charting-view-actions.ts": {
    setChartingViewAction: "staff",
  },
  "app/(app)/clients/[id]/actions.ts": {
    updateClientAction: "staff",
    archiveClientAction: "staff",
    unarchiveClientAction: "staff",
    addClientPricingAction: "owner(self)",
    deleteClientPricingAction: "owner(self)",
    addClientTagAction: "staff",
    removeClientTagAction: "staff",
  },
  "app/(app)/clients/[id]/booking-actions.ts": {
    fetchSlotsForClientBookingAction: "staff",
    fetchEligiblePractitionersAction: "owner(self)",
  },
  "app/(app)/clients/[id]/budget-context-actions.ts": {
    updateClientBudgetContextAction: "staff",
  },
  "app/(app)/clients/[id]/note-draft-actions.ts": {
    saveNoteDraftAction: "staff",
    discardNoteDraftAction: "staff",
  },
  "app/(app)/clients/[id]/clinical-notes-actions.ts": {
    addClinicalNoteAction: "staff",
    reviseClinicalNoteAction: "staff",
  },
  "app/(app)/clients/[id]/images/actions.ts": {
    uploadTreatmentImageAction: "staff+admin",
    getTreatmentImageSignedUrlAction: "staff",
    updateTreatmentImageNoteAction: "staff",
    archiveTreatmentImageAction: "staff",
    setClientPortraitAction: "staff",
    setTreatmentImageCaptureStageAction: "staff",
  },
  "app/(app)/clients/[id]/intake/actions.ts": {
    markIntakeReviewedAction: "staff",
    saveIntakeNotesAction: "staff",
    requestIntakeUpdateAction: "staff+admin",
    getIntakeLinkAction: "staff+admin",
    resendIntakeEmailAction: "staff+admin",
    saveAssistedIntakeStepAction: "staff+admin",
    handOffAssistedIntakeAction: "staff+admin",
    startAssistedIntakeAction: "staff",
  },
  "app/(app)/clients/[id]/legal-identity-actions.ts": {
    saveLegalIdentityAction: "staff",
  },
  "app/(app)/clients/[id]/personal-notes-actions.ts": {
    updateClientPersonalNotesAction: "staff",
  },
  "app/(app)/clients/[id]/pinned-notes-actions.ts": {
    addClientPinnedNoteAction: "staff",
    editClientPinnedNoteAction: "staff+admin",
    removeClientPinnedNoteAction: "owner(self)",
  },
  "app/(app)/clients/[id]/portal-link-actions.ts": {
    sendPortalLinkAction: "staff+admin",
  },
  "app/(app)/clients/[id]/portal-messages-actions.ts": {
    createPortalMessageAction: "staff+admin",
    markPortalReplySeenAction: "staff+admin",
    archivePortalMessageAction: "staff+admin",
  },
  "app/(app)/clients/[id]/sessions/[sessionId]/actions.ts": {
    addElectrolysisEntryAction: "staff",
    addLaserEntryAction: "staff",
    deleteElectrolysisEntryAction: "staff",
    deleteLaserEntryAction: "staff",
    updateSessionPriceAction: "owner(self)",
    updateNextSessionNoteAction: "staff",
    updateSessionPerformerAction: "staff",
    editSessionStartedAtAction: "staff",
    softDeleteSessionAction: "staff",
  },
  "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts": {
    createSessionBlockAction: "staff",
    updateSessionBlockAction: "staff",
    copyPreviousSessionAreasAction: "staff",
    softDeleteSessionBlockAction: "staff",
    removeSessionAreaAction: "staff",
    createTreatmentAreaWithEntryAction: "staff",
    updateTreatmentAreaWithEntryAction: "staff",
  },
  "app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions.ts": {
    convertAreaToMultiplexAction: "staff",
    areaPhotoCountAction: "staff",
    finishMultiplexSwitchAction: "staff",
  },
  "app/(app)/settings/machines/switch-actions.ts": {
    saveStudioMachinesAction: "owner(self)",
  },
  "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts": {
    loadMachineSetupContext: "staff",
    rememberMachineSelectionAction: "staff",
    clearMachineSelectionAction: "staff",
    recordBlockMachineIdentityAction: "staff",
    registerMachineAction: "staff",
    retireMachineAction: "staff",
    recordReadingsAction: "staff",
    recordSetupSubmissionAction: "staff",
    readingsForBlockAction: "staff",
    listSelectableForCaller: "staff",
    lookupAreaCreateClaimAction: "staff",
  },
  "app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts": {
    prepareSessionPaymentChargeAction: "owner(self)+admin",
    executeSessionPaymentChargeAction: "owner(self)+admin",
    sendPaymentChargeReceiptAction: "owner(self)",
    refundPaymentChargeAttemptAction: "owner(self)+admin",
    cancelReadySessionPaymentAction: "owner(self)+admin",
  },
  "app/(app)/clients/[id]/sessions/[sessionId]/whole-session-copy-actions.ts": {
    getWholeSessionCopySourceAction: "staff",
    commitWholeSessionCopyAction: "staff+admin",
  },
  "app/(app)/clients/[id]/sessions/new/actions.ts": {
    startSessionAction: "staff",
  },
  "app/(app)/clients/[id]/treatment-plans-actions.ts": {
    createTreatmentPlanAction: "staff",
    closeTreatmentPlanAction: "staff",
    attachChartEntryToPlanAction: "staff",
    detachChartEntryFromPlanAction: "staff",
    updateTreatmentPlanNotesAction: "staff",
    createTreatmentPlanStageAction: "staff",
    updateTreatmentPlanStageAction: "staff",
    deleteTreatmentPlanStageAction: "staff",
  },
  "app/(app)/clients/[id]/treatment-time-actions.ts": {
    upsertTreatmentGoalAction: "staff",
  },
  "app/(app)/clients/new/actions.ts": {
    createClientAction: "staff",
  },
  "app/(app)/dashboard/actions.ts": {
    signOut: "not_staff(auth)",
  },
  "app/(app)/dashboard/attention-actions.ts": {
    dismissAttentionAction: "staff",
    restoreAttentionAction: "staff",
  },
  "app/(app)/dashboard/onboarding-actions.ts": {
    setOnboardingStepAction: "owner?(requireOnboardingOwner)",
    acknowledgeWelcomeAction: "owner?(requireOnboardingOwner)",
    skipPaymentsAction: "owner?(requireOnboardingOwner)",
    completeOnboardingAction: "owner?(requireOnboardingOwner)",
    dismissOnboardingAction: "owner?(requireOnboardingOwner)",
    reopenOnboardingAction: "owner?(requireOnboardingOwner)",
    markCelebrationShownAction: "owner?(requireOnboardingOwner)",
  },
  "app/(app)/dashboard/prep-memory/route.ts": {
    GET: "staff",
  },
  "app/(app)/clients/[id]/receipts/[attemptId]/download/route.ts": {
    GET: "owner(self)",
  },
  "app/(app)/clients/[id]/receipts/recorded/[source]/[paymentId]/download/route.ts": {
    GET: "owner(self)",
  },
  "app/(app)/clients/[id]/receipts/download/route.ts": {
    POST: "owner(self)",
  },
  "app/(app)/financials/analytics/clients/export.csv/route.ts": {
    GET: "owner(self)",
  },
  "app/(app)/financials/analytics/export.csv/route.ts": {
    GET: "owner(self)",
  },
  "app/(app)/financials/analytics/sources/export.csv/route.ts": {
    GET: "owner(self)",
  },
  "app/(app)/financials/statement/export.csv/route.ts": {
    GET: "owner(self)",
  },
  "app/(app)/financials/statements/[clientId]/export.csv/route.ts": {
    GET: "owner(self)",
  },
  // A staff email link opened in the viewer's other studio (R2 F1). Its own re-check: the studio must be one of the signed-in user's ACTIVE
  // memberships and the record must be in that studio (RLS-scoped read); only then is the selection changed. It writes nothing but that cookie.
  "app/(app)/open-record-in-studio-action.ts": {
    openRecordInStudioAction: "staff",
  },
  // HON-185: reads only whether the session still selects the studio the tab was rendered for; writes nothing.
  "app/(app)/page-studio-actions.ts": {
    pageStudioStatusAction: "staff",
  },
  "app/(app)/global-search-actions.ts": {
    globalSearchAction: "staff",
  },
  "app/(app)/notifications/actions.ts": {
    markAllNotificationsAsReadAction: "staff",
    markNotificationReadAction: "staff",
  },
  "app/(app)/quick-checkout-actions.ts": {
    getDashboardCheckoutQuoteAction: "owner(self)",
    getDashboardCheckoutStateAction: "owner(self)",
    getQuickCheckoutContextAction: "owner(self)",
    openCheckoutChartAction: "owner(self)",
  },
  "app/(app)/records/actions.ts": {
    addSterileItemRecordAction: "staff",
    addDisinfectantRecordAction: "staff",
    addExposureIncidentRecordAction: "staff",
    markAftercareExplainedAction: "staff",
    updateSterileItemRecordAction: "staff",
    updateDisinfectantRecordAction: "staff",
    updateExposureIncidentRecordAction: "owner(self)",
  },
  "app/(app)/settings/availability/actions.ts": {
    upsertDayDefaultAction: "owner?(ownerOrFailure)+admin",
    saveWeeklyDefaultsAction: "owner?(ownerOrFailure)+admin",
    upsertOverrideAction: "owner?(ownerOrFailure)+admin",
    deleteOverrideAction: "owner?(ownerOrFailure)+admin",
    upsertScopedDayDefaultAction: "owner(assertOwnerWithStudio)+admin",
    resetPractitionerDayAction: "owner(assertOwnerWithStudio)+admin",
    customizePractitionerWeekAction: "owner(assertOwnerWithStudio)+admin",
    resetPractitionerWeekAction: "owner(assertOwnerWithStudio)+admin",
    upsertScopedOverrideAction: "owner(assertOwnerWithStudio)+admin",
    resetPractitionerOverrideAction: "owner(assertOwnerWithStudio)+admin",
    createBlockoutAction: "owner(assertOwnerWithStudio)+admin",
    deleteBlockoutAction: "owner?(ownerOrFailure)",
    createTimedBlockAction: "owner(assertOwnerWithStudio)+admin",
    updateTimedBlockAction: "owner(assertOwnerWithStudio)+admin",
    deleteTimedBlockAction: "owner(assertOwnerWithStudio)",
    createRecurringBreakRuleAction: "owner(assertOwnerWithStudio)+admin",
    updateRecurringBreakRuleAction: "owner(assertOwnerWithStudio)+admin",
    toggleRecurringBreakRuleActiveAction: "owner(assertOwnerWithStudio)+admin",
    deleteRecurringBreakRuleAction: "owner(assertOwnerWithStudio)+admin",
  },
  "app/(app)/settings/booking/actions.ts": {
    updateStudioBookingPrefsAction: "staff",
    updateNewClientAdmissionModeAction: "staff",
  },
  "app/(app)/settings/consent/actions.ts": {
    createConsentTemplateAction: "owner(self)+admin",
    updateConsentTemplateAction: "owner(self)+admin",
    setConsentTemplateStatusAction: "owner(self)+admin",
    setConsentTemplateLiveAction: "owner(self)+admin",
  },
  "app/(app)/settings/data/actions.ts": {
    exportStudioDataAction: "owner(self)",
  },
  "app/(app)/settings/import/actions.ts": {
    previewImportAction: "owner?(ownerContext)",
    confirmImportAction: "owner?(ownerContext)",
  },
  "app/(app)/settings/payments/actions.ts": {
    startStripeConnectOnboardingAction: "owner(self)",
    refreshStripeStatusAction: "owner(self)+admin",
    openStripeDashboardAction: "owner(self)+admin",
  },
  "app/(app)/settings/payments/cancellation-fee-actions.ts": {
    saveCancellationFeeRulesAction: "staff",
    setCancellationFeeRulesEnabledAction: "staff",
  },
  // HON-137 slice B. ownerStudio() returns a refusal unless the signed-in practitioner is the owner AND the studio_taxes rollout is on
  // for that studio (the rollout read is the allowlisted service-role boolean); both run before any command is called.
  "app/(app)/settings/payments/tax-actions.ts": {
    createStudioTaxAction: "owner?(ownerStudio)",
    endStudioTaxAction: "owner?(ownerStudio)",
    withdrawStudioTaxAction: "owner?(ownerStudio)",
    setServiceTaxAction: "owner?(ownerStudio)",
  },
  "app/(app)/settings/payments/fee-amounts-actions.ts": {
    updateStudioFeeAmountsAction: "owner(self)",
  },
  "app/(app)/settings/payments/fee-settings-actions.ts": {
    setManualFeeEnabledAction: "owner?(owner)",
    saveManualFeeRuleAction: "owner?(owner)",
    setManualFeeModeAction: "owner?(owner)",
    setManualFeePercentAction: "owner?(owner)",
  },
  "app/(app)/settings/profile/actions.ts": {
    updateOwnProfileAction: "staff",
    updatePractitionerColorAction: "staff",
    rotateCalendarFeedTokenAction: "staff",
    clearCalendarFeedTokenAction: "staff",
  },
  "app/(app)/settings/profile/google-calendar-actions.ts": {
    startGoogleCalendarConnectAction: "staff",
    chooseDestinationModeAction: "owner?(requireOwnerConnectionContext)",
    startGoogleCalendarEventScopeUpgradeAction: "owner?(requireOwnerConnectionContext)",
    provisionDedicatedCalendarAction: "owner?(requireOwnerConnectionContext)",
    listOwnedCalendarsAction: "owner?(requireOwnerConnectionContext)",
    selectOwnedCalendarAction: "owner?(requireOwnerConnectionContext)",
    disconnectGoogleCalendarAction: "staff",
    listWritableCalendarsAction: "staff",
    selectWriteCalendarAction: "staff",
    designateSelfAsCalendarOwnerAction: "owner?(requireOwnerConnectionContext)",
  },
  "app/(app)/settings/services/actions.ts": {
    // HON-124 item 20: the refusal is now RETURNED by assertOwner (not thrown by assertOwner). moveServiceAction was always owner-only: it used
    // to catch assertOwner's throw and return ok:false, which the detector read as "staff"; recording it as the owner gate corrects the record, no behaviour change.
    createServiceAction: "owner?(assertOwner)",
    updateServiceAction: "owner?(assertOwner)",
    moveServiceAction: "owner?(assertOwner)",
    toggleServiceActiveAction: "owner?(assertOwner)",
  },
  "app/(app)/settings/studio/actions.ts": {
    setStudioManagedAppointmentsAction: "owner(self)",
    updateStudioAction: "owner(self)",
    updateStudioDisplayPreferencesAction: "owner(self)",
    setStudioEmailSettingsAction: "owner(self)",
    setClientSelfServiceAction: "owner(self)",
    updateStudioPostcareAction: "owner(self)",
    updateStudioPolicyAction: "owner(self)",
  },
  "app/(app)/settings/studio/client-portal/actions.ts": { editPortalPresentation: "owner(self)" },
  "app/(app)/settings/studio/sms-settings-actions.ts": {
    setStudioSmsSettingsAction: "owner(self)",
  },
  "app/(app)/settings/team/actions.ts": {
    invitePractitionerAction: "owner(assertOwner)",
    revokeInvitationAction: "owner(assertOwner)",
    removePractitionerAction: "owner(assertOwner)+admin",
  },
  // Deactivate or reactivate a front-desk receptionist. The inline owner check runs before any database call, then the service-role command is
  // scoped to the server-derived studio and owner (see the allowlist entry).
  "app/(app)/settings/team/receptionist-actions.ts": {
    setReceptionistActiveAction: "owner(self)+admin",
  },
  "app/(app)/settings/tracking/actions.ts": {
    saveTrackingProviderConfigAction: "owner?(requireOwner)+admin",
    clearTrackingTokenAction: "owner?(requireOwner)+admin",
  },
  "app/(app)/settings/waitlist/actions.ts": {
    removeWaitlistEntryAction: "owner(self)+admin",
    claimWaitlistEntryAction: "owner(runEntryLifecycleCommand)",
    releaseWaitlistEntryAction: "owner(runEntryLifecycleCommand)",
    expireWaitlistInvitationAction: "owner(runEntryLifecycleCommand)",
    requeueWaitlistEntryAction: "owner(runEntryLifecycleCommand)",
    closeUnbookedWaitlistInvitationAction: "owner(runEntryLifecycleCommand)",
    claimNextWaitlistEntriesAction: "owner(self)+admin",
  },
  "app/(app)/settings/waitlist/consent-actions.ts": {
    recordProspectSmsConsentAction: "owner(self)+admin",
    recordProspectSmsConsentFormAction: "staff",
  },
  "app/(app)/settings/waitlist/follow-up-actions.ts": {
    markHandledAction: "owner?(ownerSession)",
    keepWithdrawalAction: "owner?(ownerSession)",
    eraseAnswersAction: "owner?(ownerSession)",
    linkAppointmentAction: "owner?(ownerSession)",
  },
  "app/(app)/settings/waitlist/invite-actions.ts": {
    inviteToBookAction: "staff",
    inviteToBookFormAction: "staff",
  },
  "app/(app)/settings/waitlist/over-invite/actions.ts": {
    sendOverInviteAction: "owner(self)+admin",
    stopBatchAction: "owner(self)+admin",
    retryFailedDeliveriesAction: "staff",
    retryUnknownDeliveriesAction: "staff",
  },
  "app/(app)/settings/waitlist/profile-actions.ts": {
    setWaitlistAvailabilityAction: "owner?(resolveOwner)+admin",
    addWaitlistEntryAction: "owner?(resolveOwner)+admin",
    importLegacyWaitlistEntryAction: "owner?(resolveOwner)+admin",
    setWaitlistAvailabilityFormAction: "staff",
    addWaitlistEntryFormAction: "staff",
    importLegacyWaitlistEntryFormAction: "staff",
  },
  "app/(app)/settings/waitlist/replies/actions.ts": {
    acknowledgeReplyAction: "owner(self)",
  },
  "app/(app)/settings/waitlist/texts-actions.ts": {
    setWaitlistTextsAction: "owner(self)",
  },
  "app/(app)/settings/waitlist/window-capacity-actions.ts": {
    estimateWindowCapacityAction: "owner(self)+admin",
  },
  "app/(auth)/accept-invitation/actions.ts": {
    acceptInvitationAction: "not_staff(auth)+admin",
    acceptChosenInvitationAction: "not_staff(auth)+admin",
  },
  "app/(auth)/auth/callback/route.ts": {
    GET: "not_staff(auth)",
  },
  "app/(auth)/login/actions.ts": {
    requestPractitionerMagicLinkAction: "not_staff(auth)+admin",
    verifyLoginCodeAction: "not_staff(auth)",
  },
  "app/(auth)/no-access/actions.ts": {
    signOutFromGate: "not_staff(auth)",
    switchStudioAction: "not_staff(auth)",
  },
  "app/actions/demo.ts": {
    submitDemoRequest: "not_staff(public_booking)+admin",
  },
  "app/actions/waitlist.ts": {
    submitWaitlistEntry: "not_staff(public_booking)+admin",
  },
  "app/admin/actions.ts": {
    markDemoContactedAction: "not_staff(platform_admin)+admin",
    retryLeadAlertAction: "not_staff(platform_admin)+admin",
  },
  "app/admin/ops-alerts/actions.ts": {
    sendTestCriticalAlertAction: "not_staff(platform_admin)",
    resolveOpsAlertAction: "not_staff(platform_admin)+admin",
  },
  "app/admin/rollouts/actions.ts": {
    setRolloutModeAction: "not_staff(platform_admin)",
    addPilotStudioAction: "not_staff(platform_admin)",
    removePilotStudioAction: "not_staff(platform_admin)",
  },
  "app/admin/studios/[id]/actions.ts": {
    resendWelcomeEmailAction: "not_staff(platform_admin)+admin",
  },
  "app/admin/studios/new/actions.ts": {
    createStudioWithOwnerInvite: "not_staff(platform_admin)+admin",
  },
  "app/api/admin/runtime/route.ts": {
    GET: "not_staff(platform_admin)",
  },
  "app/api/calendar/change-fingerprint/route.ts": {
    GET: "staff",
  },
  "app/api/clients/[clientId]/images/[imageId]/signed-url/route.ts": {
    GET: "staff",
  },
  "app/api/cron/appointment-reminders/route.ts": {
    GET: "not_staff(cron)+admin",
  },
  "app/api/cron/calendar-reconcile/route.ts": {
    GET: "not_staff(cron)+admin",
  },
  "app/api/cron/calendar-sync/route.ts": {
    GET: "not_staff(cron)",
  },
  "app/api/cron/materialize-recurring-breaks/route.ts": {
    GET: "not_staff(cron)+admin",
  },
  "app/api/cron/drain-profile-photo-deletions/route.ts": {
    GET: "not_staff(cron)",
  },
  "app/api/cron/lead-alerts/route.ts": {
    GET: "not_staff(cron)",
  },
  "app/api/cron/no-show-check/route.ts": {
    GET: "not_staff(cron)",
  },
  "app/api/cron/sweep-note-drafts/route.ts": {
    GET: "not_staff(cron)+admin",
  },
  "app/api/cron/stuck-fee-sweep/route.ts": {
    GET: "not_staff(cron)+admin",
  },
  "app/api/cron/waitlist-decline-owner-email/route.ts": {
    GET: "not_staff(cron)+admin",
  },
  "app/api/cron/waitlist-invitation-batches/route.ts": {
    GET: "not_staff(cron)",
  },
  "app/api/google-calendar/e2e/authorize/route.ts": {
    GET: "not_staff(oauth)",
  },
  "app/api/google-calendar/oauth/callback/route.ts": {
    GET: "not_staff(oauth)+admin",
  },
  // HON-108: read-only GET. Returns only whether the signed-in owner's own studio has finished the Getting started
  // checklist; a non-owner gets 403 before any read. Writes nothing; no-store.
  "app/api/getting-started/status/route.ts": {
    GET: "owner(self)",
  },
  "app/api/notifications/summary/route.ts": {
    GET: "staff",
  },
  "app/(desk)/desk/booking-actions.ts": {
    bookDeskOpeningAction: "receptionist(selected_studio)",
    findDeskOpeningsAction: "receptionist(selected_studio)",
    getDeskBookingOptionsAction: "receptionist(selected_studio)",
    searchDeskBookingClientsAction: "receptionist(selected_studio)",
  },
  "app/(desk)/desk/contact-actions.ts": {
    getDeskAppointmentContactAction: "receptionist(selected_studio)",
  },
  "app/(desk)/desk/page-studio-actions.ts": {
    deskPageStudioStatusAction: "receptionist(selected_studio)",
  },
  "lib/desk/choose-actions.ts": {
    chooseDeskStudioAction: "not_staff(desk)",
  },
  "app/api/stripe/webhook/route.ts": {
    POST: "not_staff(webhook)+admin",
  },
  // HON-90: the US platform's endpoint; the same handler, signature-verified with the US platform's own secret.
  // It holds no database client of its own: the shared handler it delegates to is registered above.
  "app/api/stripe/webhook-us/route.ts": {
    POST: "not_staff(webhook)",
  },
  "app/api/twilio/inbound-sms/route.ts": {
    POST: "not_staff(webhook)+admin",
  },
  "app/api/twilio/message-status/route.ts": {
    POST: "not_staff(webhook)+admin",
  },
  "app/book/[slug]/actions.ts": {
    fetchPublicSlotsAction: "not_staff(public_booking)+admin",
    fetchNextAvailableDateAction: "not_staff(public_booking)+admin",
    publicBookAppointmentAction: "not_staff(public_booking)+admin",
  },
  "app/book/[slug]/signup-actions.ts": {
    requestBookingSignupAction: "not_staff(public_booking)+admin",
  },
  "app/book/[slug]/visit/finish/actions.ts": {
    finishBookingAction: "not_staff(public_booking)+admin",
  },
  "app/book/[slug]/waitlist-actions.ts": {
    submitNewClientBookingWaitlistAction: "not_staff(public_booking)",
  },
  "app/calendar-feed/[token]/route.ts": {
    GET: "not_staff(token_link)+admin",
  },
  "app/cancel/[token]/actions.ts": {
    publicCancelAppointmentAction: "not_staff(token_link)+admin",
    fetchAppointmentForCancelAction: "not_staff(token_link)+admin",
  },
  "app/ingest/[...path]/route.ts": {
    GET: "not_staff(telemetry)",
    HEAD: "not_staff(telemetry)",
    POST: "not_staff(telemetry)",
  },
  "app/intake/[token]/actions.ts": {
    saveIntakeStepAction: "not_staff(token_link)+admin",
    submitIntakeAction: "not_staff(token_link)+admin",
  },
  "app/invitation/[token]/actions.ts": {
    loadInvitationAction: "not_staff(token_link)",
    requestInvitationProofAction: "not_staff(token_link)",
    submitInvitationProofAction: "not_staff(token_link)",
    declineInvitationAction: "not_staff(token_link)",
    noTimesWorkAction: "not_staff(token_link)+admin",
    noLongerNeedAction: "not_staff(token_link)",
    timesDontWorkAction: "not_staff(token_link)",
    bookInvitationSlotAction: "not_staff(token_link)",
  },
  "app/manage/[token]/actions.ts": {
    fetchAppointmentForManageAction: "not_staff(token_link)+admin",
  },
  "app/monitoring/route.ts": {
    POST: "not_staff(telemetry)",
  },
  // Portal V6 (#2249): only an active owner saves the studio's intake questions; the service-role write is scoped to
  // the owner's own studio and guarded by the revision it read.
  "app/(app)/settings/forms/intake-preview/actions.ts": {
    saveStudioQuestions: "owner(self)+admin",
  },
  // Portal V6 (#2249): the client acts from the hone_portal_session cookie, never a staff session; each action scopes
  // its service-role reads and writes to the session's studio and client.
  "app/portal/documents/[kind]/[id]/route.ts": {
    GET: "not_staff(portal)+admin",
  },
  "app/portal/notification-actions.ts": {
    saveReminderChoice: "not_staff(portal)+admin",
  },
  "app/portal/profile-actions.ts": {
    saveProfile: "not_staff(portal)+admin",
  },
  "app/portal/profile-photo-actions.ts": {
    changeProfilePhoto: "not_staff(portal)+admin",
  },
  "app/portal/profile-photo/route.ts": {
    GET: "not_staff(portal)",
  },
  "app/portal/consent-actions.ts": {
    signConsentFormAction: "not_staff(portal)+admin",
  },
  "app/portal/login/actions.ts": {
    requestPortalMagicLinkAction: "not_staff(portal)+admin",
  },
  "app/portal/logout/actions.ts": {
    portalLogoutAction: "not_staff(portal)",
  },
  "app/portal/payment-method-actions.ts": {
    createCardSetupIntentAction: "not_staff(portal)+admin",
    confirmCardPersistedAction: "not_staff(portal)+admin",
  },
  "app/portal/portal-message-actions.ts": {
    markPortalMessageReviewedAction: "not_staff(portal)+admin",
    createPortalMessageReplyAction: "not_staff(portal)+admin",
  },
  "app/portal/rebook-actions.ts": {
    loadPortalRebookSlotsAction: "not_staff(portal)+admin",
    loadPortalRebookNextAvailableAction: "not_staff(portal)+admin",
    bookAnotherAppointmentAction: "not_staff(portal)+admin",
    loadPortalVisitWeekAction: "not_staff(portal)+admin",
    holdPortalSlotAction: "not_staff(portal)+admin",
    releasePortalHoldAction: "not_staff(portal)+admin",
  },
  "app/portal/signup/[token]/actions.ts": {
    verifyPortalSignupAction: "not_staff(portal)+admin",
  },
  "app/portal/verify/[token]/actions.ts": {
    verifyPortalMagicLinkAction: "not_staff(portal)+admin",
    requestReplacementPortalLink: "not_staff(portal)+admin",
  },
  "app/reschedule/[token]/actions.ts": {
    fetchAppointmentForRescheduleAction: "not_staff(token_link)+admin",
    fetchRescheduleSlotsAction: "not_staff(token_link)+admin",
    fetchNextAvailableDateForRescheduleAction: "not_staff(token_link)+admin",
    rescheduleAppointmentViaTokenAction: "not_staff(token_link)+admin",
  },
};

// Database commands the app calls by name (`.rpc("name")`). The set is pinned so a new one needs a decision.
// permission-coverage.test.ts checks the set; tests/db/permission-rpc-privileges.db.test.ts reads the real execute
// privileges of each from a migrated database.
export const RPC_NAMES: readonly string[] = [
  "portal_edit_profile",
  "portal_identification_photo",
  "pending_client_id_photo_object_deletions",
  "ack_client_id_photo_object_deletion",
  "create_studio_tax",
  "end_studio_tax",
  "withdraw_studio_tax",
  "set_studio_tax_service_choice",
  "edit_studio_portal_presentation",
  "acknowledge_waitlist_times_feedback",
  "add_client_clinical_note",
  "add_electrolysis_pass",
  "admin_accept_pending_invitation",
  "admin_complete_onboarding",
  "admin_mark_onboarding_celebrated",
  "admit_new_client_waitlist_entry",
  "appointment_has_blocking_dependents",
  "archive_treatment_image",
  "begin_appointment_sms_message",
  "begin_waitlist_invitation_proof",
  "calendar_event_link_transition",
  "claim_calendar_sync_op",
  "discard_client_note_draft",
  "claim_conversion_delivery",
  "claim_email_send",
  "claim_new_client_waitlist_entries",
  "claim_postcare_send",
  "claim_reminder_sms_send",
  "claim_session_payment_charge_attempt",
  "claim_sms_send",
  "claim_stripe_event",
  "claim_studio_sms_provisioning",
  "claim_waitlist_batch_items",
  "claim_waitlist_invitation_sms",
  "claim_waitlist_join_ack_sms",
  "claim_welcome_email_attempt",
  "complete_stripe_account_provisioning",
  "complete_stripe_customer_provisioning",
  "complete_waitlist_invitation_proof",
  "confirm_visit_external_payment",
  "copy_session_setup",
  "count_competing_waitlist_invitations",
  "count_waitlist_times_feedback",
  "create_block_with_entry",
  "create_block_with_initial_setup",
  "create_block_with_initial_setup_and_identity",
  "create_internal_appointment_v2",
  "create_laser_entry",
  "create_or_claim_stripe_account_provisioning",
  "create_or_claim_stripe_customer_provisioning",
  "create_practitioner_waitlist_entry",
  "create_public_appointment",
  "create_public_appointment_for_new_client",
  "create_recurring_break_rule_and_materialize",
  "create_treatment_image_metadata",
  "create_waitlist_invitation_batch",
  "create_waitlist_public_appointment",
  "decline_new_client_waitlist_invitation",
  "decline_waitlist_invitation_times_unsuitable",
  "decline_waitlist_invitation_with_answers",
  "delete_availability_day_locked",
  "delete_availability_override_locked",
  "delete_recurring_break_rule",
  "dismiss_attention_item",
  "edit_session_started_at",
  "ensure_unspecified_machine",
  "cancel_split_card_attempt",
  "ensure_visit_bill",
  "expire_new_client_waitlist_invitation",
  "export_waitlist_decline_answers",
  "fail_studio_sms_provisioning",
  "finalize_studio_sms_provisioning",
  "find_recurring_break_conflict",
  "find_scoped_calendar_conflict",
  "finish_payment_refund",
  "flag_payment_refund_review",
  "get_studio_payment_settings_display",
  "get_visit_payment_position",
  "has_studio_permission",
  "import_legacy_waitlist_entry",
  "inspect_appointment_email_operation",
  "issue_scoped_new_client_waitlist_invitation",
  "join_new_client_waitlist_with_phone_and_sms_answer",
  "latest_setup_for_client",
  "list_dismissed_attention",
  "list_platform_rollout",
  "list_waitlist_times_feedback",
  "mark_appointment_complete",
  "mark_appointment_no_show",
  "mark_stripe_account_provisioning_failed",
  "mark_stripe_event_processed",
  "mark_waitlist_mobile_verified",
  "materialize_recurring_break_rule",
  "move_or_reassign_appointment",
  "my_pending_invitation",
  "my_pending_invitations",
  "observe_appointment_email_operation",
  "open_new_client_waitlist_admission_round",
  "platform_rollout_enabled_for",
  "practitioner_cancel_appointment",
  "preview_waitlist_over_invite",
  "public_cancel_appointment_with_token",
  "read_waitlist_followup_status",
  "read_waitlist_followups",
  "reconcile_bound_payment_event",
  "reconcile_my_pending_invitation",
  "record_adjusted_appointment_settlement",
  "record_appointment_settlement",
  "record_block_machine_identity",
  "record_calendar_sync_result",
  "record_client_archive_audit_governed",
  "record_email_attempt",
  "record_email_result",
  "record_new_client_waitlist_conversion",
  "record_platform_demo_request",
  "record_platform_early_access_signup",
  "record_setup_submission_with_identity",
  "record_sms_delivery_status",
  "record_sms_result",
  "record_stripe_account_jurisdiction",
  "record_studio_export_audit_governed",
  "record_treatment_setup_group",
  "record_treatment_setup_submission",
  "record_waitlist_invitation_delivery",
  "record_waitlist_invitation_followup",
  "record_waitlist_retention_failure",
  "record_waitlist_sms_consent_by_practitioner",
  "receptionist_appointment_contact",
  "receptionist_book_opening",
  "receptionist_booking_options",
  "receptionist_calendar_v3",
  "receptionist_booking_clients_v3",
  "receptionist_find_openings_v2",
  "receptionist_studio_timezone",
  "record_visit_external_payment",
  "record_welcome_email_result",
  "redeem_and_book_waitlist_invitation",
  "redeem_new_client_waitlist_invitation_verified",
  "register_studio_machine",
  "release_new_client_waitlist_entry",
  "release_stripe_event_claim_with_error",
  "remove_new_client_waitlist_entry",
  "renew_studio_sms_lease",
  "reorder_studio_service",
  "repair_bump_appointment_sync_version",
  "repair_enqueue_orphan_link_delete",
  "replace_waitlist_invitation",
  "record_refund_sent",
  "request_payment_refund",
  "requeue_platform_lead_alert",
  "request_waitlist_withdrawal",
  "reschedule_appointment_v2",
  "resolve_payment_refund_review",
  "mark_payment_refund_reviewed",
  "get_payment_refund_failure_reviews",
  "resolve_active_studio_sms_sender",
  "resolve_new_client_waitlist_invitation",
  "resolve_waitlist_invitation_followup",
  "resolve_waitlist_invitation_recipient_identity",
  "restore_attention_item",
  "restore_attention_item_if_latest",
  "retire_studio_machine",
  "revert_appointment_outcome",
  "run_waitlist_retention_cleanup",
  "save_client_card_on_file_ordered",
  "save_client_note_draft",
  "upsert_client_budget_context",
  "sweep_client_note_drafts",
  "save_weekly_availability",
  "set_appointment_notes",
  "set_client_portrait",
  "set_new_client_admission_mode",
  "set_next_session_note",
  "set_own_calendar_feed_token_hash",
  "set_own_default_machine",
  "set_own_default_machine_frequency",
  "set_practitioner_active_locked",
  "set_session_aftercare_explained",
  "set_session_performer",
  "set_session_price",
  "set_session_treatment_plan",
  "set_studio_managed_appointments",
  "set_studio_payment_jurisdiction",
  "set_studio_receptionist_active",
  "set_treatment_image_capture_stage",
  "set_treatment_image_note",
  "set_waitlist_entry_availability",
  "settle_postcare_send",
  "settle_sms_message",
  "settle_waitlist_batch_item",
  "setup_readings_for_block",
  "show_studio_service",
  "soft_delete_session",
  "soft_delete_session_area",
  "soft_delete_session_block",
  "start_session",
  "stop_waitlist_batch",
  "supersede_appointment_settlement",
  "suppress_waitlist_prospects",
  "sync_machine_profile_contract",
  "sync_studio_account_status",
  "update_block_with_entry",
  "update_client_profile_if_unchanged",
  "update_own_practitioner_profile",
  "update_recurring_break_rule_and_rematerialize",
  "upsert_availability_day_locked",
  "upsert_availability_override_locked",
  "void_visit_external_payment",
  "waitlist_closed_invited_booking_enabled",
  "waitlist_invitation_booking_state",
  "waitlist_prospect_suppression_candidates",
  "waitlist_retention_health",
  "waive_appointment_fee",
  "whole_session_copy_source_descriptor",
  "write_intake_revision",
  "consume_portal_signup_link",
  "create_public_booking_hold",
  "release_public_booking_hold",
  "confirm_public_booking_hold",
];

// The real EXECUTE privileges of every database command above, read from a migrated database by
// tests/db/permission-rpc-privileges.db.test.ts and pinned here. One letter per role, in the order anon, authenticated,
// service_role ("a", "u", "s", or "-" when the role cannot run it), then "D" for security definer or "I" for invoker.
// "ABSENT" means no function of that name exists in the public schema of a database built from the repository
// migrations. The two appointment-email commands are absent on production and in the repository (an unapplied
// operation authority); the app falls back to the legacy path when the call finds no such function. The client-group
// commands and set_studio_managed_appointments are ABSENT because their migrations are not in the repository chain
// yet. When one lands it will no longer be ABSENT and this test fails until its real grants are recorded, which is
// intended. A second group after
// a comma is a second overload. A command the signed-in app user can run ("u") is reachable by a
// receptionist too, once one has a session, so each of those needs its own gate in the function body, not only in the
// action that calls it. Read from a database with the permission engine installed; the engine adds no command the app calls.
export const RPC_PRIVILEGES: Readonly<Record<string, string>> = {
  portal_edit_profile: "--sD",
  portal_identification_photo: "--sD",
  pending_client_id_photo_object_deletions: "--sD",
  ack_client_id_photo_object_deletion: "--sD",
  create_studio_tax: "-u-D",
  edit_studio_portal_presentation: "-u-D",
  acknowledge_waitlist_times_feedback: "--sD",
  add_client_clinical_note: "-u-I",
  discard_client_note_draft: "-u-D",
  end_studio_tax: "-u-D",
  save_client_note_draft: "-u-D",
  set_studio_tax_service_choice: "-u-D",
  sweep_client_note_drafts: "--sD",
  consume_portal_signup_link: "--sD",
  create_public_booking_hold: "--sD",
  release_public_booking_hold: "--sD",
  confirm_public_booking_hold: "--sD",
  upsert_client_budget_context: "-u-I",
  add_electrolysis_pass: "-u-D",
  admin_accept_pending_invitation: "--sD,--sD",
  admin_complete_onboarding: "--sD",
  admin_mark_onboarding_celebrated: "--sD",
  admit_new_client_waitlist_entry: "--sD",
  appointment_has_blocking_dependents: "--sD",
  archive_treatment_image: "-u-D",
  begin_appointment_sms_message: "--sD",
  begin_waitlist_invitation_proof: "--sD",
  calendar_event_link_transition: "--sD",
  cancel_split_card_attempt: "-u-D",
  claim_calendar_sync_op: "--sD",
  claim_conversion_delivery: "--sD",
  claim_email_send: "--sD",
  claim_new_client_waitlist_entries: "--sD",
  claim_postcare_send: "--sD",
  claim_reminder_sms_send: "--sD",
  claim_session_payment_charge_attempt: "--sD",
  claim_sms_send: "--sD",
  claim_stripe_event: "--sD",
  claim_studio_sms_provisioning: "--sD",
  claim_waitlist_batch_items: "--sD",
  claim_waitlist_invitation_sms: "--sD",
  claim_waitlist_join_ack_sms: "--sD",
  claim_welcome_email_attempt: "--sD",
  complete_stripe_account_provisioning: "--sD",
  complete_stripe_customer_provisioning: "--sD",
  complete_waitlist_invitation_proof: "--sD",
  confirm_visit_external_payment: "-u-D",
  copy_session_setup: "--sD",
  count_competing_waitlist_invitations: "-u-D",
  count_waitlist_times_feedback: "--sD",
  create_block_with_entry: "-u-D",
  create_block_with_initial_setup: "-u-D",
  create_block_with_initial_setup_and_identity: "-u-D",
  create_internal_appointment_v2: "--sD",
  create_laser_entry: "-u-D",
  create_or_claim_stripe_account_provisioning: "--sD",
  create_or_claim_stripe_customer_provisioning: "--sD",
  create_practitioner_waitlist_entry: "--sD",
  create_public_appointment: "--sD",
  create_public_appointment_for_new_client: "--sD",
  create_recurring_break_rule_and_materialize: "--sD",
  create_treatment_image_metadata: "-u-D",
  create_waitlist_invitation_batch: "--sD",
  create_waitlist_public_appointment: "--sD",
  decline_new_client_waitlist_invitation: "--sD",
  decline_waitlist_invitation_times_unsuitable: "--sD",
  decline_waitlist_invitation_with_answers: "--sD",
  delete_availability_day_locked: "--sD",
  delete_availability_override_locked: "--sD",
  delete_recurring_break_rule: "--sD",
  dismiss_attention_item: "-u-D",
  edit_session_started_at: "-u-D",
  ensure_unspecified_machine: "-u-D",
  ensure_visit_bill: "-u-D",
  expire_new_client_waitlist_invitation: "--sD",
  export_waitlist_decline_answers: "--sD",
  fail_studio_sms_provisioning: "--sD",
  finalize_studio_sms_provisioning: "--sD",
  find_recurring_break_conflict: "--sD",
  find_scoped_calendar_conflict: "--sD",
  finish_payment_refund: "--sD",
  flag_payment_refund_review: "--sD",
  get_studio_payment_settings_display: "-usD",
  get_visit_payment_position: "-u-D",
  has_studio_permission: "-u-D",
  import_legacy_waitlist_entry: "--sD",
  inspect_appointment_email_operation: "ABSENT",
  issue_scoped_new_client_waitlist_invitation: "--sD",
  join_new_client_waitlist_with_phone_and_sms_answer: "--sD",
  latest_setup_for_client: "-u-I",
  list_dismissed_attention: "-u-D",
  list_platform_rollout: "--sD",
  list_waitlist_times_feedback: "--sD",
  mark_appointment_complete: "--sD",
  mark_appointment_no_show: "--sD",
  mark_stripe_account_provisioning_failed: "--sD",
  mark_stripe_event_processed: "--sD",
  mark_waitlist_mobile_verified: "--sD",
  materialize_recurring_break_rule: "--sD",
  move_or_reassign_appointment: "--sD",
  my_pending_invitation: "-usD",
  my_pending_invitations: "-u-D",
  observe_appointment_email_operation: "ABSENT",
  open_new_client_waitlist_admission_round: "--sD",
  platform_rollout_enabled_for: "--sD",
  practitioner_cancel_appointment: "--sD",
  preview_waitlist_over_invite: "--sD",
  withdraw_studio_tax: "-u-D",
  public_cancel_appointment_with_token: "--sD,--sD",
  read_waitlist_followup_status: "--sD",
  read_waitlist_followups: "--sD",
  reconcile_bound_payment_event: "--sD",
  reconcile_my_pending_invitation: "-usD,-u-D",
  record_adjusted_appointment_settlement: "-u-D",
  record_appointment_settlement: "-u-D",
  record_block_machine_identity: "-u-D",
  record_calendar_sync_result: "--sD",
  record_client_archive_audit_governed: "--sD",
  // These desk commands admit only an authenticated, active receptionist of the requested studio.
  receptionist_appointment_contact: "-u-D",
  receptionist_book_opening: "-u-D",
  receptionist_booking_options: "-u-D",
  receptionist_calendar_v3: "-u-D",
  receptionist_booking_clients_v3: "-u-D",
  receptionist_find_openings_v2: "-u-D",
  receptionist_studio_timezone: "-u-D",
  record_email_attempt: "--sD",
  record_email_result: "--sD",
  record_new_client_waitlist_conversion: "--sD",
  // 0213: service_role only, security definer. The two public lead forms call these through the service-role client; no signed-in or anonymous role can run them.
  record_platform_demo_request: "--sD",
  record_platform_early_access_signup: "--sD",
  record_setup_submission_with_identity: "-u-D",
  record_sms_delivery_status: "--sD",
  record_sms_result: "--sD",
  record_stripe_account_jurisdiction: "--sD",
  record_studio_export_audit_governed: "--sD",
  record_treatment_setup_group: "-u-D",
  record_treatment_setup_submission: "-u-D",
  record_visit_external_payment: "-u-D",
  record_waitlist_invitation_delivery: "--sD",
  record_waitlist_invitation_followup: "--sD",
  record_waitlist_retention_failure: "--sD",
  record_waitlist_sms_consent_by_practitioner: "--sD",
  record_welcome_email_result: "--sD",
  redeem_and_book_waitlist_invitation: "--sD",
  redeem_new_client_waitlist_invitation_verified: "--sD",
  register_studio_machine: "-u-D",
  release_new_client_waitlist_entry: "--sD",
  release_stripe_event_claim_with_error: "--sD",
  remove_new_client_waitlist_entry: "--sD",
  renew_studio_sms_lease: "--sD",
  reorder_studio_service: "-usD",
  repair_bump_appointment_sync_version: "--sD",
  repair_enqueue_orphan_link_delete: "--sD",
  replace_waitlist_invitation: "--sD",
  record_refund_sent: "--sD",
  request_payment_refund: "-u-D",
  requeue_platform_lead_alert: "--sD",
  request_waitlist_withdrawal: "--sD",
  reschedule_appointment_v2: "--sD",
  resolve_payment_refund_review: "-u-D",
  mark_payment_refund_reviewed: "-u-D",
  get_payment_refund_failure_reviews: "-u-D",
  resolve_active_studio_sms_sender: "--sD",
  resolve_new_client_waitlist_invitation: "--sD",
  resolve_waitlist_invitation_followup: "--sD",
  resolve_waitlist_invitation_recipient_identity: "--sD",
  restore_attention_item: "-u-D",
  restore_attention_item_if_latest: "-u-D",
  retire_studio_machine: "-u-D",
  revert_appointment_outcome: "--sD",
  run_waitlist_retention_cleanup: "--sD",
  save_client_card_on_file_ordered: "--sD",
  save_weekly_availability: "--sD",
  set_appointment_notes: "--sD",
  // Retired by 0375: EXECUTE is revoked from every API role (public, anon, authenticated, service_role), so nobody can call it through the
  // Data API any more ("---D": security definer, no role may run it). It stays in this census because the app still NAMES it in
  // setClientPortraitAction, which is gated off (clientPortraitEnabled) and refuses before any RPC; if that action is ever enabled it would
  // fail at the privilege layer, not reach the function. Removing the name from the app is a separate, product-owned change.
  set_client_portrait: "---D",
  set_new_client_admission_mode: "-u-D",
  set_next_session_note: "-u-D",
  set_own_calendar_feed_token_hash: "-u-D",
  set_own_default_machine: "-u-D",
  set_own_default_machine_frequency: "-u-D",
  set_practitioner_active_locked: "--sD",
  set_session_aftercare_explained: "-u-D",
  set_session_performer: "-u-D",
  set_session_price: "-u-D",
  set_session_treatment_plan: "-u-D",
  set_studio_managed_appointments: "ABSENT",
  set_studio_payment_jurisdiction: "--sD",
  set_studio_receptionist_active: "--sD",
  set_treatment_image_capture_stage: "-u-D",
  set_treatment_image_note: "-u-D",
  set_waitlist_entry_availability: "--sD",
  settle_postcare_send: "--sD",
  settle_sms_message: "--sD",
  settle_waitlist_batch_item: "--sD",
  setup_readings_for_block: "-u-I",
  show_studio_service: "-usD",
  soft_delete_session: "-u-D",
  soft_delete_session_area: "-usD",
  soft_delete_session_block: "-u-D",
  start_session: "-u-D,-u-D",
  stop_waitlist_batch: "--sD",
  supersede_appointment_settlement: "-u-D",
  suppress_waitlist_prospects: "--sD",
  sync_machine_profile_contract: "--sD",
  sync_studio_account_status: "--sD",
  update_block_with_entry: "-u-D",
  update_client_profile_if_unchanged: "-u-I",
  update_own_practitioner_profile: "-u-D",
  update_recurring_break_rule_and_rematerialize: "--sD",
  upsert_availability_day_locked: "--sD",
  upsert_availability_override_locked: "--sD",
  void_visit_external_payment: "-u-D",
  waitlist_closed_invited_booking_enabled: "--sD",
  waitlist_invitation_booking_state: "--sD",
  waitlist_prospect_suppression_candidates: "--sD",
  waitlist_retention_health: "--sD",
  waive_appointment_fee: "-u-D",
  whole_session_copy_source_descriptor: "-usD",
  write_intake_revision: "--sD",
};

// Call sites whose command name is not a literal, so the census cannot name the command. Each file is listed and must
// be read by a person; a new one fails the test.
export const DYNAMIC_RPC_FILES: readonly string[] = [
  "app/(app)/settings/payments/cancellation-fee-actions.ts",
  "app/(app)/settings/waitlist/actions.ts",
  "lib/email/send-appointment.ts",
  // Read: runs as the SIGNED-IN user; the machine switches settings code (lib/machines/studio-machine-settings.ts) names get_studio_machine_choices / set_studio_machine_model / set_studio_machine_default through it, and the database re-checks an active owner (or practitioner for the read).
  "lib/machines/studio-machine-rpc.ts",
  "lib/platform-leads/alert-delivery.ts",
  "lib/rollouts/admin-commands.ts",
  "lib/rollouts/charting-rollout.ts",
  "lib/waitlist/followups-owner.ts",
  "lib/waitlist/invitation-booking-summary-read.ts",
  "lib/waitlist/profile-completion-server.ts",
];

// Findings from reading the code for the two gaps in the Roles record (read on 23 Nov 2026). Each names its entries; the
// test checks they exist. They record what was FOUND, and are not a statement that anything is fixed.
export const FINDINGS: ReadonlyArray<{ id: string; entries: readonly string[]; found: string }> = [
  {
    id: "messaging-per-send-role",
    entries: [
      "app/(app)/calendar/actions.ts#sendPostcareEmailAction",
      "app/(app)/clients/[id]/intake/actions.ts#resendIntakeEmailAction",
      "app/(app)/clients/[id]/portal-link-actions.ts#sendPortalLinkAction",
      "app/(app)/clients/[id]/portal-messages-actions.ts#createPortalMessageAction",
      "app/(app)/settings/waitlist/invite-actions.ts#inviteToBookAction",
      "app/(app)/calendar/[id]/manual-fee-actions.ts#sendFeeReceiptAction",
      "app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts#sendPaymentChargeReceiptAction",
      "app/(app)/settings/waitlist/over-invite/actions.ts#sendOverInviteAction",
    ],
    found:
      "No messaging path asks a per-send permission. Owner-only at the top of the body: the fee receipt, the charge receipt and the over-invite send. " +
      "Reached by any active practitioner, with no owner guard found and nothing asking the engine: the postcare email, the intake resend, the portal link, " +
      "the portal message and the waitlist invite. A receptionist reaches none of them, because it is not a practitioner. The retry-deliveries actions " +
      "(over-invite/actions.ts) read as staff here, but their file has owner checks the census does not follow; they are not claimed either way. " +
      "Whether each should need a role is a product decision for the messaging keys, not made here.",
  },
  {
    id: "practitioner-settings-own-only",
    entries: [
      "app/(app)/settings/profile/actions.ts#updateOwnProfileAction",
      "app/(app)/settings/profile/actions.ts#updatePractitionerColorAction",
      "app/(app)/settings/profile/actions.ts#rotateCalendarFeedTokenAction",
      "app/(app)/settings/profile/actions.ts#clearCalendarFeedTokenAction",
      "app/(app)/settings/profile/google-calendar-actions.ts#startGoogleCalendarConnectAction",
      "app/(app)/settings/profile/google-calendar-actions.ts#disconnectGoogleCalendarAction",
      "app/(app)/settings/profile/google-calendar-actions.ts#selectWriteCalendarAction",
      "app/(app)/settings/availability/actions.ts#saveWeeklyDefaultsAction",
    ],
    found:
      "The settings a non-owner can reach act on the signed-in practitioner. Name and colour go through the governed own-preference command with no practitioner id " +
      "in the request, and the feed-token and Google connect and disconnect actions take no practitioner id. selectWriteCalendarAction takes a calendar id from the form and was VERIFIED not to be a cross-user write (23 Nov): " +
      "the actor comes from the session, the id must appear in Google's calendar list fetched with a token minted for the actor's own connection, " +
      "and the update is filtered by the session's studio and practitioner, so it can only touch the caller's own row. Residuals, neither an access hole: " +
      "the check against Google happens at call time (a later change of Google access is not re-checked, harmless because the row is the caller's own), " +
      "and the update uses the service-role client, so the action itself is the guard, not row security. Every availability action is owner-only, so a non-owner has no control over " +
      "their own availability at all: the engine's own-availability key has no app surface. That is a product gap, not an access hole.",
  },
];
