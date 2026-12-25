import type { AccessItemId } from "@/lib/team/role-access";

// Every signed-in page, action and route belongs to one line of the preview the owner reads before inviting someone.
// First match wins. "own" is what any signed-in staff member has for themselves and is not a permission to preview.
type Rule = readonly [RegExp, AccessItemId | "own"];

export const GATE_RULES: readonly Rule[] = [
  [/^components\/onboarding\/staff-welcome-action/, "own"],
  [/^app\/\(app\)\/(e2e-fault|page-studio-actions|charting-view-actions|sound-actions|dashboard\/choice-actions|open-record-in-studio)/, "own"],
  [/^app\/api\/(notifications|sounds)|^app\/\(app\)\/notifications/, "own"],
  [/getting-started\/actions|^app\/\(app\)\/message-preview/, "settings-studio"],
  [/^app\/\(app\)\/getting-started/, "own"],
  [/^app\/\(app\)\/earnings\//, "own"],
  [/^app\/api\/getting-started/, "settings-studio"],

  [/reassignOpenAppointmentAction|check-practitioner\/page|fetchEligiblePractitionersAction/, "calendar-override"],
  [/revertAppointmentOutcomeAction/, "calendar-outcome"],
  [/createCalendarTimedBlockAction/, "calendar-block"],
  [/^app\/api\/calendar|\(app\)\/calendar\/(page|upcoming|\[id\]\/page)|dashboard\/(page|unfinished|end-of-day)|loadAppointmentRepairState/, "calendar-see"],
  [/bookAppointmentForClientAction|fetchSlotsForClientBookingAction|findCalendarOpeningsAction|fetchLastServiceForClientAction/, "calendar-book"],
  [/calendar\/\[id\]\/manual-fee-actions/, "payments-take"],
  [/createClientForCalendarBookingAction|sendPostcareEmailAction/, "clients-edit"],
  [/^app\/\(app\)\/calendar\//, "calendar-change"],

  [/^app\/\(app\)\/insurance\/actions.*SettingsAction/, "settings-studio"],
  [/insurance\/month-end\/worksheet/, "reports-download"],
  [/insurance\/(claim-actions|claims\/|superbill\/)/, "payments-take"],
  [/insurance\/(month-end|report)\//, "reports-see"],
  [/^app\/\(app\)\/insurance\//, "clients-edit"],

  [/clients\/duplicates\/|dashboard\/no-next-visit/, "clients-lists"],
  [/global-search-actions|\(app\)\/clients\/(page|groups)/, "clients-find"],
  [/receipts\//, "payments-history"],
  [/ClientPricingAction|updateSessionPriceAction/, "payments-history"],
  [/sessions\/\[sessionId\]\/payment-actions/, "payments-take"],
  [/removeClientPinnedNoteAction|updateExposureIncidentRecordAction/, "clinical-restricted"],
  [/link-visit-actions/, "clinical-link"],
  [/\/consent-request-actions/, "clinical-ask"],
  [/images\/page|SignedUrlAction|signed-url/, "photos-see"],
  [/\/images\/actions/, "photos-change"],
  [/clients\/\[id\]\/intake\//, "clinical-forms"],
  [/clients\/\[id\]\/page/, "clients-contact"],
  [/clients\/\[id\]\/(actions|edit|budget-context|legal-identity|personal-notes|portal-)|clients\/new/, "clients-edit"],
  [/^app\/\(app\)\/clients\/\[id\]\/|prep-memory/, "clinical-chart"],
  [/^app\/\(app\)\/records\//, "clinical-logs"],

  [/appointment-settlement-actions|quick-checkout-actions|visit-payment-actions/, "payments-take"],
  [/financials\/.*(export\.(csv|zip)|print)/, "reports-download"],
  [/^app\/\(app\)\/financials\/|dashboard\/(capacity|attention|projected-revenue)/, "reports-see"],

  [/waitlist\//, "settings-waitlist"],
  [/settings\/data\//, "settings-download"],
  [/settings\/team\//, "settings-team"],
  [/chooseDestinationMode|EventScopeUpgrade|provisionDedicated|OwnedCalendar|designateSelf/, "settings-studio"],
  [/settings\/sounds\/kappa-event-actions/, "settings-studio"],
  [/RecurringBreakRule/, "settings-hours"],
  [/settings\/(profile\/|sounds\/|my-availability\/|calendar\/(page|\[view\]))/, "settings-own"],
  [/^app\/\(app\)\/(settings|dashboard\/onboarding-actions)/, "settings-studio"],
];

// The front desk's own screens, and the preview line each one stands behind.
export const DESK_GATES: Readonly<Record<string, AccessItemId | "own">> = {
  "app/(desk)/desk/page.tsx": "calendar-see",
  "app/(desk-choose)/desk/choose/page.tsx": "own",
  "app/(desk)/desk/booking-actions.ts#getDeskBookingOptionsAction": "calendar-book",
  "app/(desk)/desk/booking-actions.ts#findDeskOpeningsAction": "calendar-book",
  "app/(desk)/desk/booking-actions.ts#bookDeskOpeningAction": "calendar-book",
  "app/(desk)/desk/booking-actions.ts#searchDeskBookingClientsAction": "clients-find",
  "app/(desk)/desk/contact-actions.ts#getDeskAppointmentContactAction": "clients-contact",
  "app/(desk)/desk/page-studio-actions.ts#deskPageStudioStatusAction": "own",
};

export function itemForGate(id: string): AccessItemId | "own" | null {
  if (id.startsWith("app/(desk")) return DESK_GATES[id] ?? null;
  return GATE_RULES.find(([pattern]) => pattern.test(id))?.[1] ?? null;
}
