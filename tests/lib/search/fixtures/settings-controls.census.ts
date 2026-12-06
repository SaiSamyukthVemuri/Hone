// Settings CONTROL census — the audited list behind Global Search V2-A.1.
//
// WHY THIS FILE EXISTS
// V2-A shipped a route-level coverage tripwire: every authenticated page had to
// carry an explicit searchability decision. It passed, and search was still
// incomplete — Sam typed the literal visible label "Booking horizon" in
// production and got nothing, because the Booking PAGE was registered while six
// of its eight controls were not. Route coverage answers "can I find this
// page?". It cannot answer "can I find the exact setting I am looking at?".
//
// This census is the second contract. Every row is a control a practitioner can
// actually see and act on, transcribed from the rendered source, and carries an
// explicit decision: it is either searchable (and names the registry entry that
// makes it so) or excluded (and says why).
//
// tests/lib/search/settings-control-coverage.test.ts enforces three things
// against it:
//   1. every `searchable` row resolves — its exact visible label finds its
//      registry entry, and that entry points at the right page;
//   2. every row is still REAL — the visible label string still exists in the
//      page's source tree, so a renamed or deleted control fails here loudly
//      instead of silently becoming unfindable;
//   3. nothing new slipped in — a structural sweep of the label-bearing files
//      must not surface a control this census has never heard of.
//
// Adding a Settings control? Add a row here. That is the whole ceremony.

export type ControlDecision = "searchable" | "excluded";

export type SettingsControl = {
  /** Route the control lives on. */
  page: string;
  /** The EXACT visible label, transcribed from source. Not a paraphrase. */
  label: string;
  /** Short helper/description copy shown near it, where there is one. */
  helper?: string;
  /** Who can see it, matching the page's own gate. */
  role: "practitioner" | "owner";
  /** Studio feature flag the control depends on, if any. */
  flag?: "googleCalendar";
  decision: ControlDecision;
  /** For `searchable`: the NAV_ENTRIES id that must resolve this label. */
  entryId?: string;
  /** For `excluded`: why search deliberately does not advertise it. */
  reason?: string;
};

export const SETTINGS_CONTROLS: readonly SettingsControl[] = [
  // --------------------------------------------------------------- waitlist
  // WAIT-02's operator queue. It configures nothing: it lists people waiting
  // and offers one terminal action per row. There is no setting here to find,
  // and the route itself carries an explicit NON_SEARCHABLE_ROUTES decision
  // because the surface is pilot-gated per studio.
  {
    page: "/settings/waitlist",
    label: "Remove",
    role: "owner",
    decision: "excluded",
    reason:
      "Per-row operational action on the new-client waitlist queue, not a configurable setting. It appears once per waiting person, so it has no single destination to advertise, and the page it lives on is deliberately not advertised either while the capability is pilot-gated per studio (NON_SEARCHABLE_ROUTES).",
  },

  // ---------------------------------------------------------------- profile
  {
    page: "/settings/profile",
    label: "Your name",
    helper: "How you show up to your team and in session logs",
    role: "practitioner",
    decision: "searchable",
    entryId: "settings-your-name",
  },
  {
    page: "/settings/profile",
    label: "Email",
    role: "practitioner",
    decision: "excluded",
    reason:
      "Read-only display of the signed-in account address; there is nothing to configure, and the Profile page entry already covers reaching it.",
  },
  {
    page: "/settings/profile",
    label: "Calendar color",
    helper: "Your appointments will appear in this color on the calendar",
    role: "practitioner",
    decision: "searchable",
    entryId: "settings-calendar-color",
  },
  {
    page: "/settings/profile",
    label: "Calendar feed",
    helper: "Subscribe to this private calendar URL",
    role: "practitioner",
    decision: "searchable",
    entryId: "settings-calendar-feed",
  },
  {
    page: "/settings/profile",
    label: "Google Calendar",
    role: "practitioner",
    flag: "googleCalendar",
    decision: "searchable",
    entryId: "settings-google-calendar-own",
  },

  // ----------------------------------------------------------------- studio
  {
    page: "/settings/studio/details",
    label: "Studio name",
    role: "owner",
    decision: "searchable",
    entryId: "settings-studio-name",
  },
  {
    page: "/settings/studio/details",
    label: "Legal entity name",
    helper: "If different from studio name",
    role: "owner",
    decision: "searchable",
    entryId: "settings-legal-entity",
  },
  {
    page: "/settings/studio/details",
    label: "Owner email",
    role: "owner",
    decision: "excluded",
    reason:
      "Read-only display of the studio owner's address; not configurable here, and the Studio page entry already covers reaching it.",
  },
  {
    page: "/settings/calendar/display",
    label: "Birthday reminder color",
    helper: "Choose the accent color used for birthday reminders",
    role: "owner",
    decision: "searchable",
    entryId: "settings-birthday-color",
  },
  {
    page: "/settings/calendar/display",
    label: "Time format",
    helper: "How times are shown on your calendar, dashboard, and availability",
    role: "owner",
    decision: "searchable",
    entryId: "settings-time-format",
  },
  {
    page: "/settings/studio/email",
    label: "Email notifications",
    helper: "All emails are sent from hello@hone.care",
    role: "owner",
    decision: "searchable",
    entryId: "settings-reminders",
  },
  {
    page: "/settings/studio/email",
    label: "Send 24-hour reminders",
    role: "owner",
    decision: "searchable",
    entryId: "settings-reminders",
  },
  {
    page: "/settings/studio/email",
    label: "Send 2-hour reminders",
    role: "owner",
    decision: "searchable",
    entryId: "settings-reminders",
  },
  {
    page: "/settings/studio/email",
    label: "Send confirmation emails when appointments are booked",
    role: "owner",
    decision: "searchable",
    entryId: "settings-reminders",
  },
  {
    page: "/settings/studio/email",
    label: "Email me when a new booking is created",
    role: "owner",
    decision: "searchable",
    entryId: "settings-reminders",
  },
  {
    page: "/settings/studio/email",
    label: "Automatically mark no-shows",
    role: "owner",
    decision: "searchable",
    entryId: "settings-reminders",
  },
  {
    page: "/settings/studio/email",
    label: "Send follow-up email to no-shows",
    role: "owner",
    decision: "searchable",
    entryId: "settings-reminders",
  },
  {
    page: "/settings/studio/email",
    label: "Show treatment time to clients in emails",
    role: "owner",
    decision: "searchable",
    entryId: "settings-reminders",
  },

  // ---------------------------------------------------------------- booking
  // The page at the heart of the reported failure. All eight controls.
  {
    page: "/settings/booking/link",
    label: "New clients",
    role: "owner",
    decision: "searchable",
    entryId: "settings-new-client-admission",
  },
  {
    page: "/settings/booking/link",
    label: "Your booking link",
    role: "owner",
    decision: "searchable",
    entryId: "settings-booking-link",
  },
  {
    page: "/settings/booking/link",
    label: "Booking URL slug",
    helper: "Lowercase letters, numbers, and dashes",
    role: "owner",
    decision: "searchable",
    entryId: "settings-booking-slug",
  },
  {
    page: "/settings/booking/window",
    label: "Timezone",
    role: "owner",
    decision: "searchable",
    entryId: "settings-timezone",
  },
  {
    page: "/settings/booking/window",
    label: "Default duration (min)",
    role: "owner",
    decision: "searchable",
    entryId: "settings-default-duration",
  },
  {
    page: "/settings/booking/window",
    label: "Time between appointments",
    helper: "Automatically blocks time after each appointment",
    role: "owner",
    decision: "searchable",
    entryId: "settings-buffer",
  },
  {
    page: "/settings/booking/window",
    label: "Booking horizon",
    helper: "Choose how far ahead clients can book online",
    role: "owner",
    decision: "searchable",
    entryId: "settings-booking-horizon",
  },
  {
    page: "/settings/booking/window",
    label: "Public address (booking page and appointment emails)",
    helper: "For home-based studios, leave this blank",
    role: "owner",
    decision: "searchable",
    entryId: "settings-public-address",
  },
  {
    page: "/settings/booking/window",
    label: "Booking page intro",
    role: "owner",
    decision: "searchable",
    entryId: "settings-booking-intro",
  },

  // ----------------------------------------------------------- availability
  // HON-48: My availability. One searchable destination; its controls are the
  // reused weekly-hours and date-override editors, scoped to the signed-in user.
  {
    page: "/settings/my-availability",
    label: "My availability",
    role: "practitioner",
    decision: "searchable",
    entryId: "settings-my-availability",
  },
  {
    page: "/settings/availability",
    label: "Weekly hours",
    role: "owner",
    decision: "searchable",
    entryId: "settings-weekly-hours",
  },
  {
    page: "/settings/availability",
    label: "Special hours",
    role: "owner",
    decision: "searchable",
    entryId: "settings-special-hours",
  },
  {
    page: "/settings/availability",
    label: "Blocked time",
    role: "owner",
    decision: "searchable",
    entryId: "settings-blocked-time",
  },
  {
    page: "/settings/availability",
    label: "Repeating breaks",
    role: "owner",
    decision: "searchable",
    entryId: "settings-repeating-breaks",
  },
  {
    page: "/settings/availability",
    label: "Block time",
    role: "owner",
    decision: "searchable",
    entryId: "settings-block-time",
  },

  // --------------------------------------------------------------- services
  {
    page: "/settings/services",
    label: "Service menu order",
    helper: "The booking page groups services by modality and uses this order within each group.",
    role: "owner",
    decision: "searchable",
    entryId: "settings-service-order",
  },
  // Editing a field requires selecting its service. Link search to the menu.
  {
    page: "/settings/services",
    label: "Service name",
    role: "owner",
    decision: "excluded",
    reason:
      "The field belongs to the selected service. Open Services and choose that service to edit it.",
  },
  {
    page: "/settings/services",
    label: "Modality",
    role: "owner",
    decision: "excluded",
    reason:
      "The field belongs to the selected service. Open Services and choose that service to edit it.",
  },
  {
    page: "/settings/services",
    label: "Duration",
    role: "owner",
    decision: "excluded",
    reason:
      "The field belongs to the selected service. Open Services and choose that service to edit it.",
  },
  {
    page: "/settings/services",
    label: "Price",
    role: "owner",
    decision: "excluded",
    reason:
      "The field belongs to the selected service. Open Services and choose that service to edit it.",
  },
  {
    page: "/settings/services",
    label: "Booking description",
    role: "owner",
    decision: "excluded",
    reason:
      "The field belongs to the selected service. Open Services and choose that service to edit it.",
  },
  {
    page: "/settings/services",
    label: "Pre-appointment instructions",
    helper: "Shown in confirmation and reminder emails",
    role: "owner",
    decision: "excluded",
    reason:
      "The field belongs to the selected service. Open Services and choose that service to edit it.",
  },

  {
    page: "/settings/services",
    label: "Calendar colour",
    role: "owner",
    decision: "searchable",
    entryId: "settings-services",
  },

  // --------------------------------------------------------------- machines
  {
    page: "/settings/machines",
    label: "Register a machine",
    role: "owner",
    decision: "searchable",
    entryId: "settings-machines",
  },
  {
    page: "/settings/machines",
    label: "Registered machines",
    role: "owner",
    decision: "excluded",
    reason:
      "A read-only list of units already registered, with nothing to configure. Reached through the Machines entry, so a second destination would only duplicate it.",
  },

  // ------------------------------------------------------------------- team
  {
    page: "/settings/team",
    label: "Invite a practitioner",
    role: "owner",
    decision: "searchable",
    entryId: "settings-invite-practitioner",
  },
  {
    page: "/settings/team",
    label: "Practitioners",
    role: "owner",
    decision: "searchable",
    entryId: "settings-practitioners-list",
  },
  {
    page: "/settings/team",
    label: "Pending invitations",
    role: "owner",
    decision: "searchable",
    entryId: "settings-pending-invitations",
  },

  {
    page: "/settings/team",
    label: "Invite a team member",
    role: "owner",
    decision: "searchable",
    entryId: "settings-invite-practitioner",
  },

  // --------------------------------------------------------------- billing
  {
    page: "/settings/subscription",
    label: "Payment method",
    role: "owner",
    decision: "excluded",
    reason: "Billing is available in Settings only for owners of eligible subscribed studios. Global Search has no subscription-eligibility context.",
  },
  {
    page: "/settings/subscription",
    label: "Tax ID",
    role: "owner",
    decision: "excluded",
    reason: "Tax ID management depends on the studio's eligibility and its Stripe portal configuration.",
  },
  {
    page: "/settings/subscription",
    label: "Invoices",
    role: "owner",
    decision: "excluded",
    reason: "Subscription invoices are reached through the eligibility-gated Billing page.",
  },
  {
    page: "/settings/subscription",
    label: "Cancellation",
    role: "owner",
    decision: "excluded",
    reason: "Cancellation is reached through Billing and is hidden once the subscription is ending.",
  },

  // ---------------------------------------------------------------- consent
  {
    page: "/settings/consent",
    label: "Consent forms",
    role: "owner",
    decision: "searchable",
    entryId: "settings-consent",
  },

  // -------------------------------------------------------- forms & postcare
  {
    page: "/settings/forms/intake-preview",
    label: "Intake form preview",
    helper: "This is the current health intake form",
    role: "owner",
    decision: "searchable",
    entryId: "settings-intake-preview",
  },
  {
    page: "/settings/forms/postcare",
    label: "Postcare",
    role: "owner",
    decision: "searchable",
    entryId: "settings-postcare",
  },
  {
    page: "/settings/forms/postcare",
    label: "Aftercare instructions",
    role: "owner",
    decision: "searchable",
    entryId: "settings-aftercare",
  },
  {
    page: "/settings/forms/postcare",
    label: "Postcare contact email",
    role: "owner",
    decision: "searchable",
    entryId: "settings-postcare-contact",
  },
  {
    page: "/settings/forms/cancellation-policy",
    label: "Cancellation and no-show policy",
    role: "owner",
    decision: "searchable",
    entryId: "settings-policies",
  },
  {
    page: "/settings/forms/postcare",
    label: "Warning signs / when to contact you",
    role: "owner",
    decision: "excluded",
    reason:
      "A field within the Postcare email editor; the Postcare and Aftercare instructions entries both land on that editor, so a third row would duplicate the same destination.",
  },
  {
    page: "/settings/forms/postcare",
    label: "Product recommendations",
    role: "owner",
    decision: "excluded",
    reason:
      "A field within the Postcare email editor; reached by the Postcare entry, which anchors at that editor.",
  },
  {
    page: "/settings/forms/postcare",
    label: "Review link (optional)",
    role: "owner",
    decision: "excluded",
    reason:
      "An optional field within the Postcare email editor; reached by the Postcare entry, which anchors at that editor.",
  },
  {
    page: "/settings/forms/postcare",
    label: "Review prompt wording (optional)",
    role: "owner",
    decision: "excluded",
    reason:
      "An optional field within the Postcare email editor; reached by the Postcare entry, which anchors at that editor.",
  },

  // --------------------------------------------------------------- payments
  // No anchors are added on this page: its files are payment runtime, owned by
  // a parallel track, and this change must not touch them. Every payment
  // control therefore resolves to the page-level Payments entry.
  {
    page: "/settings/payments/setup",
    label: "Stripe connection",
    role: "owner",
    decision: "searchable",
    entryId: "settings-payments",
  },
  {
    page: "/settings/payments/card-on-file",
    label: "Card-on-file readiness",
    role: "owner",
    decision: "searchable",
    entryId: "settings-card-on-file",
  },
  {
    page: "/settings/payments/fees",
    label: "Cancellation & no-show fees",
    role: "owner",
    decision: "searchable",
    entryId: "settings-fee-amounts",
  },
  {
    page: "/settings/payments/fees",
    label: "Late cancellation fee",
    role: "owner",
    decision: "searchable",
    entryId: "settings-fee-amounts",
  },
  {
    page: "/settings/payments/fees",
    label: "No-show fee",
    role: "owner",
    decision: "searchable",
    entryId: "settings-fee-amounts",
  },

  // ----------------------------------------------------------- integrations
  {
    page: "/settings/integrations/google-calendar",
    label: "Google Calendar",
    role: "owner",
    decision: "searchable",
    entryId: "settings-google-calendar",
  },

  // --------------------------------------------------------------- tracking
  {
    page: "/settings/integrations/marketing",
    label: "Provider",
    role: "owner",
    decision: "searchable",
    entryId: "settings-tracking",
  },
  {
    page: "/settings/integrations/marketing",
    label: "Pixel / Dataset ID",
    role: "owner",
    decision: "excluded",
    reason:
      "Credential entry field. Search must not advertise credential inputs, and the registry payload is guarded against credential vocabulary. Reached via Marketing & analytics.",
  },
  {
    page: "/settings/integrations/marketing",
    label: "Test event code (optional)",
    role: "owner",
    decision: "excluded",
    reason:
      "Credential-adjacent provider debugging field. Reached via Marketing & analytics; not worth its own advertised row.",
  },

  // ----------------------------------------------------------------- import
  // IMPORT-01 retitled the page (and its registry entry) from "Quick import":
  // execution is operator-assisted, so the destination must not be named after
  // a self-service run the server refuses.
  {
    page: "/settings/import",
    label: "Import clients and history",
    role: "owner",
    decision: "searchable",
    entryId: "settings-import",
  },
  {
    page: "/settings/import",
    label: "Contact support",
    role: "owner",
    decision: "excluded",
    reason:
      "A mailto: link to Hone, not a studio setting, and it shares the page's href — a second searchable row would collapse into the page entry under dedupe and hide one of the two. The page entry's own description already says the model is operator-assisted.",
  },

  // ------------------------------------------------------------------- data
  {
    page: "/settings/data",
    label: "Export your data",
    role: "owner",
    decision: "searchable",
    entryId: "settings-data-export",
  },
  {
    page: "/settings/data",
    label: "Import clients from CSV",
    role: "owner",
    decision: "searchable",
    entryId: "settings-data-import-csv",
  },
  {
    page: "/settings/data",
    label: "How importing works",
    role: "owner",
    decision: "excluded",
    reason:
      "IMPORT-01. Cross-link from the Data page's import card to /settings/import, which search already resolves on its own entry. Advertising it separately would put two rows in front of one destination.",
  },
  {
    page: "/settings/data",
    label: "Delete all studio data",
    role: "owner",
    decision: "searchable",
    entryId: "settings-data-delete",
  },

  // ----------------------------------------------------------------- launch
  {
    page: "/settings/launch",
    label: "Ready for booking checklist",
    role: "owner", // WS-D: the launch checklist is owner-only
    decision: "searchable",
    entryId: "settings-launch",
  },
];

/**
 * Files whose visible control labels are swept STRUCTURALLY, so a newly-added
 * control cannot slip past the census unnoticed.
 *
 * Deliberately NOT "parse every <label> in the React tree" — that is brittle
 * and would rot. This is a declared list of files that use one of two verified
 * label idioms, each with the number of labels it must keep yielding. If a file
 * stops matching (idiom changed, file restructured), `minLabels` fails and the
 * sweep is fixed rather than silently returning nothing.
 */
export const STRUCTURAL_LABEL_SOURCES: ReadonlyArray<{
  file: string;
  /** Routes that render this file; a swept label may be decided on any. */
  pages: ReadonlyArray<string>;
  minLabels: number;
}> = [
  {
    file: "app/(app)/settings/booking/BookingView.tsx",
    pages: ["/settings/booking/link", "/settings/booking/window"],
    minLabels: 7,
  },
  {
    file: "app/(app)/settings/studio/StudioSettingsForm.tsx",
    pages: ["/settings/studio/details"],
    minLabels: 3,
  },
  {
    file: "app/(app)/settings/calendar/StudioDisplayPreferencesForm.tsx",
    pages: ["/settings/calendar/display"],
    minLabels: 2,
  },
  {
    file: "app/(app)/settings/profile/ProfileForm.tsx",
    pages: ["/settings/profile"],
    minLabels: 2,
  },
  {
    file: "app/(app)/settings/profile/ColorPicker.tsx",
    pages: ["/settings/profile"],
    minLabels: 1,
  },
];
