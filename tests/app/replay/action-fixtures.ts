// Each write has a positive fixture. Only the first group exercises a
// concurrent pair. The storage-outage census is independent of both groups.
export const concurrentWrites = {
  "app/book/first-visit-studio-managed": [
    "startFirstVisitBookingAction",
  ],
  "app/portal/rebook-action": [
    "holdPortalSlotAction", "releasePortalHoldAction",
  ],
  "app/replay/admin-commands": [
    "discardStudioDraftAction", "keepAccessAction", "markDemoContactedAction",
    "resolveOpsAlertAction", "sendTestCriticalAlertAction", "stopSupportAction",
    "withdrawInvitationAction",
  ],
  "app/replay/booking-signup": [
    "requestBookingSignupAction", "verifyPortalSignupAction",
  ],
  "app/replay/books": [
    "answerFeeOverlapAction", "bulkCategorizeAction", "checkStripeFeesAction",
    "discardReceiptAction", "importBatchAction", "reconcileCurrencyAction",
    "reverseBatchAction", "saveBudgetsAction", "saveCategoriesAction",
    "saveExpenseAction", "saveIncomeAction", "saveRecurringAction",
    "setStripeFeesFromAction", "uploadReceiptAction", "voidExpenseAction",
    "voidIncomeAction",
  ],
  "app/replay/calendar-commands": [
    "markAppointmentNoShowAction", "revertAppointmentOutcomeAction", "setAppointmentNotesAction",
    "setVisitAftercareAction", "supersedeAppointmentSettlementAction",
  ],
  "app/replay/client-changes": [
    "archiveClientAction", "deleteClientPricingAction", "removeClientTagAction",
    "unarchiveClientAction", "updateClientAction",
  ],
  "app/replay/clinical": [
    "addClinicalNoteAction", "addElectrolysisEntryAction", "addLaserEntryAction",
    "archiveTreatmentImageAction", "attachChartEntryToPlanAction", "closeTreatmentPlanAction",
    "commitWholeSessionCopyAction", "completeSessionChartAction", "createSessionBlockAction",
    "createTreatmentAreaWithEntryAction", "deleteElectrolysisEntryAction", "deleteLaserEntryAction",
    "deleteTreatmentPlanStageAction", "detachChartEntryFromPlanAction", "discardNoteDraftAction",
    "editClientPinnedNoteAction", "editSessionStartedAtAction", "getIntakeLinkAction",
    "linkChartToVisitAction", "markIntakeReviewedAction", "removeClientPinnedNoteAction",
    "removeSessionAreaAction", "reopenSessionChartAction", "retireMachineAction",
    "reviseClinicalNoteAction", "saveIntakeNotesAction", "saveLegalIdentityAction",
    "saveNoteDraftAction", "setClientPortraitAction", "setTreatmentImageCaptureStageAction",
    "softDeleteSessionAction", "softDeleteSessionBlockAction", "startSessionAction",
    "updateClientBudgetContextAction", "updateClientPersonalNotesAction", "updateNextSessionNoteAction",
    "updateSessionPerformerAction", "updateSessionPriceAction", "updateTreatmentAreaWithEntryAction",
    "updateTreatmentImageDetailsAction", "updateTreatmentImageNoteAction", "updateTreatmentPlanNotesAction",
    "updateTreatmentPlanStageAction", "upsertTreatmentGoalAction",
  ],
  "app/replay/create-actions": [
    "addClientPinnedNoteAction", "addClientPricingAction", "addClientTagAction",
    "addDisinfectantRecordAction", "addExposureIncidentRecordAction", "addSterileItemRecordAction",
    "archivePortalMessageAction", "createClientAction", "createClientForCalendarBookingAction",
    "createConsentTemplateAction", "createPortalMessageAction", "createPortalMessageReplyAction",
    "createServiceAction", "createTreatmentPlanAction", "createTreatmentPlanStageAction",
    "markPortalMessageReviewedAction", "markPortalReplySeenAction", "requestPortalMagicLinkAction",
    "requestReplacementPortalLink", "sendPortalLinkAction", "verifyPortalMagicLinkAction",
  ],
  "app/replay/intake-resend.faults": [
    "resendIntakeEmailAction",
  ],
  "app/replay/payment-commands": [
    "cancelManualFeeChargeAttemptAction", "closeDeclinedFeeAttemptAction", "executeSessionPaymentChargeAction",
    "markRefundReviewedAction", "refundFeeAttemptAction", "refundPaymentChargeAttemptAction",
    "runSplitCardPaymentAction", "sendFeeReceiptAction", "sendPaymentChargeReceiptAction",
    "sendSplitCardReceiptAction",
  ],
  "app/replay/preferences": [
    "acknowledgeWelcomeAction", "chooseAttentionAction", "chooseDeskStudioAction",
    "chooseOverviewAction", "chooseTodayViewAction", "confirmStudioTimezoneAction",
    "dismissOnboardingAction", "openOwnedStudio", "openRecordInStudioAction",
    "portalLogoutAction", "portalSwitchAction", "reopenOnboardingAction",
    "saveSoundPreferencesAction", "saveStudioDetailsAction", "setChartingViewAction",
    "setOnboardingStepAction", "signOut", "signOutFromGate",
    "skipPaymentsAction", "switchStudioAction",
  ],
  "app/replay/scheduling-and-claims": [
    "claimNextWaitlistEntriesAction", "createBlockoutAction", "createRecurringBreakRuleAction",
    "createTimedBlockAction", "rotateCalendarFeedTokenAction",
  ],
  "app/replay/settings-commands": [
    "answerSupportRequestAction", "clearCalendarFeedTokenAction", "confirmTaxCollectionAction",
    "customizePractitionerWeekAction", "deleteOverrideAction", "deleteRecurringBreakRuleAction",
    "disableTaxCollectionAction", "editPortalPresentation", "endStudioTaxAction",
    "eraseAnswersAction", "keepWithdrawalAction", "linkAppointmentAction",
    "markAftercareExplainedAction", "markHandledAction", "moveServiceAction",
    "removePractitionerAction", "resetPractitionerDayAction", "resetPractitionerOverrideAction",
    "resetPractitionerWeekAction", "saveCancellationFeeRulesAction", "saveWeeklyDefaultsAction",
    "setCancellationFeeRulesEnabledAction", "setReceptionistActiveAction", "setServiceTaxAction",
    "setSterileItemUsedUpAction", "setStudioManagedAppointmentsAction", "stopSupportAccessAction",
    "toggleRecurringBreakRuleActiveAction", "updateNewClientAdmissionModeAction", "updateOwnProfileAction",
    "updatePractitionerColorAction", "updateRecurringBreakRuleAction", "upsertDayDefaultAction",
    "upsertOverrideAction", "upsertScopedDayDefaultAction", "upsertScopedOverrideAction",
    "withdrawStudioTaxAction",
  ],
  "app/replay/settings-rows": [
    "clearTrackingTokenAction", "deleteBlockoutAction", "deleteTimedBlockAction",
    "invitePractitionerAction", "markAllNotificationsAsReadAction", "markNotificationReadAction",
    "revokeInvitationAction", "saveManualFeeRuleAction", "saveTrackingProviderConfigAction",
    "setClientSelfServiceAction", "setConsentTemplateBookingRequirementAction", "setConsentTemplateLiveAction",
    "setConsentTemplateStatusAction", "setManualFeeEnabledAction", "setManualFeeModeAction",
    "setManualFeePercentAction", "setStudioEmailSettingsAction", "setStudioSmsSettingsAction",
    "toggleServiceActiveAction", "updateConsentTemplateAction", "updateDisinfectantRecordAction",
    "updateExposureIncidentRecordAction", "updateServiceAction", "updateSterileItemRecordAction",
    "updateStudioAction", "updateStudioBookingPrefsAction", "updateStudioDisplayPreferencesAction",
    "updateStudioFeeAmountsAction", "updateStudioPolicyAction", "updateStudioPostcareAction",
    "updateTimedBlockAction",
  ],
  "app/replay/stripe-connect": [
    "openStripeDashboardAction", "refreshStripeStatusAction", "startStripeConnectOnboardingAction",
  ],
  "app/replay/waitlist-owner": [
    "acknowledgeReplyAction", "addWaitlistEntryFormAction", "claimWaitlistEntryAction",
    "closeUnbookedWaitlistInvitationAction", "expireWaitlistInvitationAction", "importLegacyWaitlistEntryFormAction",
    "inviteToBookAction", "inviteToBookFormAction", "releaseWaitlistEntryAction",
    "removeWaitlistEntryAction", "requeueWaitlistEntryAction", "retryFailedDeliveriesAction",
    "retryUnknownDeliveriesAction", "sendOverInviteAction", "setWaitlistAvailabilityFormAction",
    "stopBatchAction",
  ],
  "app/replay/waitlist-recipient": [
    "bookInvitationSlotAction", "declineInvitationAction", "noLongerNeedAction",
    "noTimesWorkAction", "requestInvitationProofAction", "submitInvitationProofAction",
    "timesDontWorkAction",
  ],
  "app/settings/tax-actions": [
    "createStudioTaxAction",
  ],
  "app/visit-payment-actions": [
    "prepareSplitCardPaymentAction",
  ],
  "lib/intake/studio-questions": [
    "saveStudioQuestions",
  ],
  "lib/portal/profile": [
    "changeProfilePhoto",
  ],
} as const;

export const successfulWrites = {
  "app/actions/lead-forms-config-failure": [
    "submitDemoRequest",
  ],
  "app/actions/waitlist-insert-payload": [
    "submitWaitlistEntry",
  ],
  "app/admin/access-ending-action": [
    "resendAccessEndingAction", "startAccessEndingAction",
  ],
  "app/admin/held-settle": [
    "recordHeldAgainAction", "settleHeldAction",
  ],
  "app/admin/lead-alert-retry-action": [
    "retryLeadAlertAction",
  ],
  "app/admin/new-studio-action": [
    "createStudioAction", "extendFreeAccessAction", "reviseOfferAction",
    "saveStudioDraftAction", "sendOfferAction",
  ],
  "app/admin/owner-invitation-renewal": [
    "resendWelcomeEmailAction", "sendNewOwnerInvitationAction",
  ],
  "app/admin/platform-fee-exemption": [
    "setPlatformFeeExemptionAction",
  ],
  "app/admin/platform-fee-notice": [
    "recordPlatformFeeNoticeAction", "sendPlatformFeeNoticeAction",
  ],
  "app/admin/rollouts-actions": [
    "addPilotStudioAction", "removePilotStudioAction", "setRolloutModeAction",
  ],
  "app/admin/taxes": [
    "emailOwnersAction", "endTaxAction", "startTaxAction",
  ],
  "app/admin/terms-notice-action": [
    "termsNoticeAction", "termsNoticeChoiceAction", "termsNoticeDeliveryAction",
  ],
  "app/appointment-settlement-jurisdiction-missing": [
    "recordAppointmentSettlementAction", "waiveAppointmentFeeAction",
  ],
  "app/auth/login-code-action": [
    "verifyLoginCodeAction",
  ],
  "app/auth/login-rate-limit": [
    "requestPractitionerMagicLinkAction",
  ],
  "app/book/invitation-conversion": [
    "publicBookAppointmentAction",
  ],
  "app/book/new-client-waitlist-durable-commit": [
    "submitNewClientBookingWaitlistAction",
  ],
  "app/calendar/b8-manual-postcare-command": [
    "sendPostcareEmailAction",
  ],
  "app/calendar/booking-post-commit-safety": [
    "bookAppointmentForClientAction",
  ],
  "app/calendar/calendar-drag-block-scope": [
    "createCalendarTimedBlockAction",
  ],
  "app/calendar/cancel-notification-log-bounded": [
    "cancelAppointmentAction",
  ],
  "app/calendar/check-practitioner": [
    "reassignOpenAppointmentAction",
  ],
  "app/calendar/finish-completion-contract": [
    "markAppointmentCompleteAction",
  ],
  "app/calendar/manual-fee-endpoint-authority": [
    "chargeManualFeeAttemptAction",
  ],
  "app/calendar/manual-fee-implementation": [
    "prepareManualFeeChargeAction",
  ],
  "app/cancel/free-consult-waitlist-only": [
    "publicCancelAppointmentAction",
  ],
  "app/clients/assisted-intake-entry": [
    "handOffAssistedIntakeAction", "saveAssistedIntakeStepAction",
  ],
  "app/clients/capture-stage-ui": [
    "uploadTreatmentImageAction",
  ],
  "app/clients/start-intake-with-client": [
    "requestIntakeUpdateAction", "startAssistedIntakeAction",
  ],
  "app/dashboard/attention-dismiss-wiring": [
    "dismissAttentionAction", "restoreAttentionAction",
  ],
  "app/dashboard/onboarding-completion-revalidation": [
    "completeOnboardingAction", "markCelebrationShownAction",
  ],
  "app/finish-visit-and-waive-fee": [
    "finishVisitAndWaiveFeeAction",
  ],
  "app/hon11-open-checkout-chart-action": [
    "openCheckoutChartAction",
  ],
  "app/intake/booking-intake-deferred-consent": [
    "submitBookingIntakeAction",
  ],
  "app/intake/diabetes-thyroid-submit-gate": [
    "saveIntakeStepAction", "submitIntakeAction",
  ],
  "app/invitation/accept-chooser": [
    "acceptChosenInvitationAction",
  ],
  "app/invitation/accept-completion": [
    "acceptInvitationAction",
  ],
  "app/invitation/accept-offer": [
    "acceptOfferAction",
  ],
  "app/machines/machine-setup-actions": [
    "recordBlockMachineIdentityAction", "recordReadingsAction", "recordSetupSubmissionAction",
  ],
  "app/portal/card-replace-in-flight-charge": [
    "createCardSetupIntentAction",
  ],
  "app/portal/consent-stale-form-integrity": [
    "signConsentFormAction",
  ],
  "app/portal/finish-booking-intake": [
    "finishBookingAction",
  ],
  "app/portal/notification-actions": [
    "saveReminderChoice",
  ],
  "app/portal/rebook-action": [
    "bookAnotherAppointmentAction",
  ],
  "app/reschedule/token-delivery-and-post-commit": [
    "rescheduleAppointmentViaTokenAction",
  ],
  "app/selfserve-invitation-and-page-review": [
    "markBookingPageReviewedAction",
  ],
  "app/sessions/convert-multiplex-actions": [
    "convertAreaToMultiplexAction", "finishMultiplexSwitchAction",
  ],
  "app/sessions/prepare-final-amount-authority": [
    "prepareSessionPaymentChargeAction",
  ],
  "app/sessions/prepare-session-payment-tax": [
    "cancelReadySessionPaymentAction",
  ],
  "app/settings/data/export-emission-parity": [
    "exportStudioDataAction",
  ],
  "app/settings/google-calendar-destination-actions": [
    "chooseDestinationModeAction", "provisionDedicatedCalendarAction", "selectOwnedCalendarAction",
  ],
  "app/settings/google-calendar-oauth": [
    "designateSelfAsCalendarOwnerAction", "disconnectGoogleCalendarAction", "selectWriteCalendarAction",
    "startGoogleCalendarConnectAction",
  ],
  "app/settings/google-calendar-scope-upgrade": [
    "startGoogleCalendarEventScopeUpgradeAction",
  ],
  "app/settings/import/operator-assisted-gate": [
    "confirmImportAction",
  ],
  "app/settings/machine-switch-actions": [
    "saveStudioMachinesAction",
  ],
  "app/settings/new-studio-texts": [
    "setWaitlistTextsAction",
  ],
  "app/settings/platform-fee-acceptance": [
    "acceptPlatformFeeAction",
  ],
  "app/settings/subscription-cancel-period-end": [
    "changeSubscription",
  ],
  "app/settings/waitlist-profile-actions": [
    "addWaitlistEntryAction", "importLegacyWaitlistEntryAction", "setWaitlistAvailabilityAction",
  ],
  "app/settings/waitlist-sms-consent-action": [
    "recordProspectSmsConsentAction", "recordProspectSmsConsentFormAction",
  ],
  "app/signup-sign-in-limits": [
    "confirmOwnerCode", "startOwnerSignIn",
  ],
  "app/support-access/support-access": [
    "requestSupportAction",
  ],
  "app/visit-payment-actions": [
    "cancelSplitCardAttemptAction", "confirmTransferAction", "recheckCardRefundAction",
    "recordExternalPaymentAction", "refundCardPaymentAction", "refundExternalPaymentAction",
    "resolveRefundReviewAction", "startSplitBillAction", "voidTransferAction",
  ],
  "desk/desk-booking-actions": [
    "bookDeskOpeningAction",
  ],
  "lib/booking/first-visit-card": [
    "beginFirstVisitCard",
  ],
  "lib/calendar/move-appointment-actions": [
    "moveAppointmentAction",
  ],
  "lib/portal/profile": [
    "saveProfile",
  ],
  "lib/staff-welcome": [
    "completeStaffWelcome",
  ],
  "lib/subscriptions/another-studio-checkout": [
    "beginAnotherStudioCheckout", "beginStudioCheckout",
  ],
  "lib/subscriptions/owner-billing-settings": [
    "openOwnerBilling", "payOutstandingInvoice", "updateBillingCard",
  ],
  "lib/subscriptions/restart-action": [
    "restartSubscription",
  ],
  "lib/subscriptions/studio-plan-checkout": [
    "beginStudioPlanCheckout",
  ],
} as const;

export const readOnlyActions = [
  "areaPhotoCountAction",
  "checkFirstVisitCard",
  "confirmCardPersistedAction",
  "deskPageStudioStatusAction",
  "estimateWindowCapacityAction",
  "fetchAppointmentForCancelAction",
  "fetchAppointmentForManageAction",
  "fetchAppointmentForRescheduleAction",
  "fetchEligiblePractitionersAction",
  "fetchLastServiceForClientAction",
  "fetchNextAvailableDateAction",
  "fetchNextAvailableDateForRescheduleAction",
  "fetchPublicSlotsAction",
  "fetchRescheduleSlotsAction",
  "fetchSlotsForClientBookingAction",
  "findCalendarOpeningsAction",
  "findDeskOpeningsAction",
  "firstVisitPractitionersAction",
  "firstVisitSlotsAction",
  "getDashboardCheckoutQuoteAction",
  "getDashboardCheckoutStateAction",
  "getDeskAppointmentContactAction",
  "getDeskBookingOptionsAction",
  "getQuickCheckoutContextAction",
  "getSplitStateAction",
  "getTreatmentImageSignedUrlAction",
  "getWholeSessionCopySourceAction",
  "globalSearchAction",
  "importHistoryAction",
  "listOwnedCalendarsAction",
  "listSelectableForCaller",
  "listWritableCalendarsAction",
  "loadAppointmentRepairStateAction",
  "loadInvitationAction",
  "loadMachineSetupContext",
  "loadMoveSlotsAction",
  "loadOlderInvoices",
  "loadPortalRebookNextAvailableAction",
  "loadPortalRebookSlotsAction",
  "loadPortalVisitWeekAction",
  "lookupAreaCreateClaimAction",
  "pageStudioStatusAction",
  "portalEntryForManageToken",
  "previewImportAction",
  "readingsForBlockAction",
  "searchDeskBookingClientsAction",
] as const;
export const disabledActions = [
  "copyPreviousSessionAreasAction",
] as const;
