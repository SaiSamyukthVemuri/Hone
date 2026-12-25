import type { ActionKey, FieldKey, Inline, RichText, Section, SectionKind, TemplateContent } from "./types";
import type { SampleKind } from "./sample-data";

export const MANAGE_LABEL = "Manage appointment";

const t = (text: string): Inline => ({ type: "text", text });
const f = (key: FieldKey): Inline => ({ type: "field", key });
const para = (...children: Inline[]): RichText => [{ type: "paragraph", children }];

export const TEMPLATE_KEYS = [
  "booking_confirmation", "appointment_reminder", "appointment_rescheduled", "appointment_cancelled",
  "waitlist_invitation", "waitlist_confirmation", "intake_reminder", "intake_request", "portal_message",
  "appointment_missed", "client_cancel_confirmation", "refund_confirmation", "waitlist_invitation_reminder",
  "waitlist_invitation_withdrawn", "postcare_aftercare",
] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

// Constraint: only these keys can reach a send path, so the editor says every other design is not used yet.
export const SENDABLE_TEMPLATE_KEYS = [
  "booking_confirmation", "appointment_reminder", "appointment_rescheduled", "appointment_cancelled",
  "waitlist_invitation", "intake_reminder", "intake_request", "portal_message", "appointment_missed",
] as const satisfies ReadonlyArray<TemplateKey>;
export type SendableTemplateKey = (typeof SENDABLE_TEMPLATE_KEYS)[number];

export function templateDesignIsUsed(key: TemplateKey): key is SendableTemplateKey {
  return (SENDABLE_TEMPLATE_KEYS as ReadonlyArray<TemplateKey>).includes(key);
}

export const TEMPLATE_GROUPS = ["Booking", "Waitlist", "Intake and consent", "Portal", "Payments", "Care"] as const;
export type TemplateGroup = (typeof TEMPLATE_GROUPS)[number];

const SAMPLE_PHRASE: Readonly<Record<SampleKind, string>> = {
  booking: "a sample booking",
  waitlist: "a sample waitlist client",
  forms: "a sample intake form request",
  portal: "a sample portal message",
  payment: "a sample refund",
};

export function sampleCaption(key: TemplateKey): string {
  return `Preview uses ${SAMPLE_PHRASE[TEMPLATES[key].sample]}. Nothing is sent.`;
}

export type TemplateDefinition = {
  key: TemplateKey;
  label: string;
  group: TemplateGroup;
  sample: SampleKind;
  notSentYet?: true;
  description: string;
  trigger: string;
  requirement: "required" | "optional";
  fields: ReadonlyArray<FieldKey>;
  actions: ReadonlyArray<ActionKey>;
  removableSections: ReadonlyArray<SectionKind>;
  defaultContent: () => TemplateContent;
};

const APPOINTMENT_FIELDS: ReadonlyArray<FieldKey> = [
  "client.firstName", "appointment.date", "appointment.weekday", "appointment.startTime", "appointment.endTime",
  "appointment.duration", "appointment.timeZone", "appointment.service", "appointment.practitioner", "appointment.location",
  "studio.name", "studio.phone", "studio.email", "studio.website", "studio.address",
];

const STUDIO_FIELDS: ReadonlyArray<FieldKey> = ["client.firstName", "studio.name", "studio.phone", "studio.email", "studio.website", "studio.address"];
const NOTICE_ONLY: ReadonlyArray<SectionKind> = ["text", "closing"];

const plainHero = (tag: string, heading: Inline[]): Section => ({
  id: "hero", kind: "hero", tag: [t(tag)], heading, details: { duration: false, practitioner: false, service: false },
});

const APPOINTMENT_ACTIONS: ReadonlyArray<ActionKey> = [
  "manage", "reschedule", "cancel", "addToCalendar", "completeIntake", "openPortal", "managePreferences", "directions", "bookAgain",
];

const REMOVABLE: ReadonlyArray<SectionKind> = ["calendar", "location", "text", "preparation", "portal", "closing", "previousTime", "bookAgain"];

function appointmentSections(opts: { tag: string; heading: Inline[]; portal: boolean }): Section[] {
  const sections: Section[] = [
    { id: "hero", kind: "hero", tag: [t(opts.tag)], heading: opts.heading, details: { duration: true, practitioner: true, service: false } },
    { id: "manage", kind: "primaryAction", label: [t(MANAGE_LABEL)] },
    { id: "calendar", kind: "calendar", label: [t("Add to calendar")] },
    {
      id: "forms",
      kind: "formsOutstanding",
      title: [t("Forms to complete")],
      body: para(t("Please complete your forms before your visit. It takes about 10 minutes.")),
      label: [t("Complete your forms")],
    },
    { id: "location", kind: "location", map: false },
    { id: "preparation", kind: "preparation", title: [t("Before your visit")] },
    {
      id: "changes",
      kind: "policy",
      title: [t("Need to make a change?")],
      body: para(t("Use the button above to review your options for rescheduling or cancelling.")),
    },
  ];
  if (opts.portal) {
    sections.push({
      id: "portal",
      kind: "portal",
      body: para(t("Your appointments, forms and care instructions are in your secure client portal.")),
      label: [t("Open your client portal")],
    });
  }
  sections.push({ id: "closing", kind: "closing" });
  return sections;
}

function rescheduledSections(): Section[] {
  const [hero, manage, calendar, forms, location, preparation, changes, closing] = appointmentSections({
    tag: "Appointment moved",
    heading: [t("Your new time, "), f("client.firstName"), t(".")],
    portal: false,
  });
  return [hero, { id: "previous", kind: "previousTime", title: [t("Previously")] }, manage, calendar, forms, location, preparation, changes, closing];
}

function cancelledSections(): Section[] {
  return [
    { id: "hero", kind: "hero", tag: [t("Appointment cancelled")], heading: [t("Your appointment is cancelled.")], details: { duration: false, practitioner: true, service: false } },
    { id: "notice", kind: "cancellationNotice" },
    {
      id: "book-again",
      kind: "bookAgain",
      body: para(t("We'd be glad to see you another time.")),
      label: [t("Book a new appointment")],
    },
    { id: "closing", kind: "closing" },
  ];
}

function clientCancelledSections(): Section[] {
  return [
    { id: "hero", kind: "hero", tag: [t("Cancellation confirmed")], heading: [t("Your appointment is cancelled, "), f("client.firstName"), t(".")], details: { duration: false, practitioner: true, service: false } },
    { id: "notice", kind: "cancellationNotice" },
    {
      id: "book-again",
      kind: "bookAgain",
      body: para(t("When you're ready, you can book a new time.")),
      label: [t("Book a new appointment")],
    },
    { id: "closing", kind: "closing" },
  ];
}

// Constraint: care wording comes from the aftercare settings; this template only frames it.
function aftercareSections(): Section[] {
  return [
    { id: "hero", kind: "hero", tag: [t("Aftercare")], heading: [t("Thanks for coming in, "), f("client.firstName"), t(".")], details: { duration: false, practitioner: false, service: false } },
    {
      id: "lead",
      kind: "text",
      title: [],
      body: para(t("A message from "), f("studio.name"), t(", with what to do for the next little while. Please read it when you have a moment.")),
    },
    { id: "aftercare", kind: "careText", source: "aftercare", title: [t("Aftercare")] },
    { id: "warning-signs", kind: "careText", source: "warningSigns", title: [t("What's not normal")] },
    { id: "products", kind: "careText", source: "products", title: [t("Product recommendations")] },
    { id: "disclaimer", kind: "notice", notice: "careDisclaimer" },
    { id: "review", kind: "review", label: [t("Leave a review")] },
    { id: "closing", kind: "closing" },
  ];
}

const NOT_SENT_YET = " Hone doesn't send it yet: it needs to be switched on first.";

function missedSections(): Section[] {
  return [
    { id: "hero", kind: "hero", tag: [t("Missed appointment")], heading: [t("We missed you, "), f("client.firstName"), t(".")], details: { duration: false, practitioner: true, service: false } },
    {
      id: "note",
      kind: "text",
      title: [],
      body: para(t("We're sorry we didn't get to see you. If something came up, we'd be glad to find you a new time.")),
    },
    {
      id: "book-again",
      kind: "bookAgain",
      body: para(t("Choose a time that suits you.")),
      label: [t("Book a new appointment")],
    },
    { id: "closing", kind: "closing" },
  ];
}

const SELF_SERVICE_ACTIONS: ReadonlyArray<ActionKey> = APPOINTMENT_ACTIONS.filter((a) => a !== "manage");

export const TEMPLATES: Readonly<Record<TemplateKey, TemplateDefinition>> = {
  booking_confirmation: {
    key: "booking_confirmation",
    sample: "booking",
    trigger: "When an appointment is booked",
    requirement: "optional",
    label: "Booking confirmation",
    group: "Booking",
    description: "Sent when an appointment is booked.",
    fields: APPOINTMENT_FIELDS,
    actions: SELF_SERVICE_ACTIONS,
    removableSections: REMOVABLE,
    defaultContent: () => ({
      subject: [t("Your appointment with "), f("studio.name"), t(" is confirmed")],
      sections: appointmentSections({ tag: "Booking confirmed", heading: [t("You're booked, "), f("client.firstName"), t(".")], portal: true }),
      footer: { contact: true },
    }),
  },
  appointment_reminder: {
    key: "appointment_reminder",
    sample: "booking",
    trigger: "Before each appointment, on the studio's reminder schedule",
    requirement: "optional",
    label: "Appointment reminder",
    group: "Booking",
    description: "Sent before each appointment, on your reminder schedule.",
    fields: APPOINTMENT_FIELDS,
    actions: SELF_SERVICE_ACTIONS,
    removableSections: REMOVABLE,
    defaultContent: () => ({
      subject: [t("Reminder: your appointment with "), f("studio.name")],
      sections: appointmentSections({ tag: "Appointment reminder", heading: [t("See you soon, "), f("client.firstName"), t(".")], portal: false }),
      footer: { contact: true },
    }),
  },
  appointment_rescheduled: {
    key: "appointment_rescheduled",
    sample: "booking",
    trigger: "When an appointment moves to a new time",
    requirement: "required",
    label: "Appointment moved",
    group: "Booking",
    description: "Sent when an appointment moves to a new time.",
    fields: APPOINTMENT_FIELDS,
    actions: APPOINTMENT_ACTIONS,
    removableSections: REMOVABLE,
    defaultContent: () => ({
      subject: [t("Your appointment with "), f("studio.name"), t(" has moved")],
      sections: rescheduledSections(),
      footer: { contact: true },
    }),
  },
  appointment_cancelled: {
    key: "appointment_cancelled",
    sample: "booking",
    trigger: "When the studio cancels an appointment",
    requirement: "required",
    label: "Appointment cancelled",
    group: "Booking",
    description: "Sent when your studio cancels an appointment.",
    fields: APPOINTMENT_FIELDS,
    actions: ["bookAgain", "managePreferences"],
    removableSections: REMOVABLE,
    defaultContent: () => ({
      subject: [t("Your appointment with "), f("studio.name"), t(" is cancelled")],
      sections: cancelledSections(),
      footer: { contact: true },
    }),
  },
  appointment_missed: {
    key: "appointment_missed",
    sample: "booking",
    trigger: "When staff mark an appointment as a no-show",
    requirement: "optional",
    label: "Missed appointment",
    group: "Booking",
    description: "For a client who missed an appointment. Hone doesn't send it yet: missed-appointment emails need to be switched on first.",
    fields: APPOINTMENT_FIELDS,
    actions: ["bookAgain", "managePreferences"],
    removableSections: ["text", "closing", "bookAgain"],
    defaultContent: () => ({
      subject: [t("We missed you at "), f("studio.name")],
      sections: missedSections(),
      footer: { contact: true },
    }),
  },
  client_cancel_confirmation: {
    key: "client_cancel_confirmation",
    sample: "booking",
    trigger: "When a client cancels their own appointment",
    requirement: "optional",
    notSentYet: true,
    label: "Cancellation confirmation",
    group: "Booking",
    description: "Confirms to a client that the appointment they cancelled themselves is cancelled." + NOT_SENT_YET,
    fields: APPOINTMENT_FIELDS,
    actions: ["bookAgain", "managePreferences"],
    removableSections: ["text", "closing", "bookAgain"],
    defaultContent: () => ({
      subject: [t("You cancelled your appointment with "), f("studio.name")],
      sections: clientCancelledSections(),
      footer: { contact: true },
    }),
  },
  refund_confirmation: {
    key: "refund_confirmation",
    sample: "payment",
    trigger: "When a refund of a client's payment is completed",
    requirement: "optional",
    notSentYet: true,
    label: "Refund confirmation",
    group: "Payments",
    description: "Tells a client a refund of their payment is complete, in full or in part." + NOT_SENT_YET,
    fields: [...STUDIO_FIELDS, "refund.amount", "refund.originalAmount"],
    actions: [],
    removableSections: NOTICE_ONLY,
    defaultContent: () => ({
      subject: [t("Your refund from "), f("studio.name")],
      sections: [
        plainHero("Refund", [t("Your refund is on its way.")]),
        { id: "lead", kind: "text", title: [], body: para(f("studio.name"), t(" refunded "), f("refund.amount"), t(" of your "), f("refund.originalAmount"), t(" payment.")) },
        { id: "arrival", kind: "text", title: [], body: para(t("A card refund usually reaches your account in 5 to 10 business days.")) },
        { id: "closing", kind: "closing" },
      ],
      footer: { contact: true },
    }),
  },
  waitlist_invitation_reminder: {
    key: "waitlist_invitation_reminder",
    sample: "waitlist",
    trigger: "About a day before a waitlist invitation expires, if it is still open",
    requirement: "optional",
    notSentYet: true,
    label: "Waitlist invitation reminder",
    group: "Waitlist",
    description: "Reminds someone on your waitlist that their invitation to book expires soon. It never contains the booking link." + NOT_SENT_YET,
    fields: STUDIO_FIELDS,
    actions: [],
    removableSections: NOTICE_ONLY,
    defaultContent: () => ({
      subject: [t("Reminder: your invitation to book with "), f("studio.name"), t(" expires soon")],
      sections: [
        plainHero("Waitlist opening", [t("Your invitation expires soon.")]),
        { id: "lead", kind: "text", title: [], body: para(t("To book, open the invitation email we sent you and use the link in it. For your security, this reminder does not include the link.")) },
        { id: "expiry", kind: "expiry" },
        { id: "closing", kind: "closing" },
      ],
      footer: { contact: true },
    }),
  },
  waitlist_invitation_withdrawn: {
    key: "waitlist_invitation_withdrawn",
    sample: "waitlist",
    trigger: "When the studio withdraws an invitation or removes someone from the waitlist",
    requirement: "optional",
    notSentYet: true,
    label: "Waitlist invitation withdrawn",
    group: "Waitlist",
    description: "Tells someone that you withdrew their invitation or took them off your waitlist." + NOT_SENT_YET,
    fields: STUDIO_FIELDS,
    actions: [],
    removableSections: NOTICE_ONLY,
    defaultContent: () => ({
      subject: [t("Your invitation to book with "), f("studio.name"), t(" was withdrawn")],
      sections: [
        plainHero("Waitlist", [t("Your invitation was withdrawn.")]),
        { id: "lead", kind: "text", title: [], body: para(f("studio.name"), t(" has withdrawn the invitation to book that we sent you. The link in that email no longer works.")) },
        { id: "closing", kind: "closing" },
      ],
      footer: { contact: true },
    }),
  },
  postcare_aftercare: {
    key: "postcare_aftercare",
    sample: "booking",
    trigger: "After a visit, when aftercare is sent",
    requirement: "optional",
    notSentYet: true,
    label: "Aftercare",
    group: "Care",
    description: "Care instructions after a visit. The care wording comes from your aftercare settings, so you never enter it twice. Hone doesn't use this design for aftercare yet.",
    fields: APPOINTMENT_FIELDS,
    actions: [],
    removableSections: ["text", "careText", "review", "closing"],
    defaultContent: () => ({
      subject: [t("A message from "), f("studio.name")],
      sections: aftercareSections(),
      footer: { contact: true },
    }),
  },
  waitlist_invitation: {
    key: "waitlist_invitation",
    sample: "waitlist",
    trigger: "When an opening is offered to someone on the waitlist",
    requirement: "required",
    label: "Waitlist opening",
    group: "Waitlist",
    description: "Sent when a consultation opening is offered to someone on your waitlist.",
    fields: STUDIO_FIELDS,
    actions: ["claimOpening"],
    removableSections: NOTICE_ONLY,
    defaultContent: () => ({
      subject: [t("Your invitation to book a consultation with "), f("studio.name")],
      sections: [
        plainHero("Waitlist opening", [t("A consultation opening is available.")]),
        { id: "lead", kind: "text", title: [], body: para(t("A consultation opening is available at "), f("studio.name"), t(". Choose a time that works for you.")) },
        { id: "claim", kind: "actionButton", action: "claimOpening", label: [t("Choose a time")] },
        { id: "expiry", kind: "expiry" },
        { id: "security", kind: "notice", notice: "waitlistSecurity" },
        { id: "opt-out", kind: "notice", notice: "waitlistOptOut" },
        { id: "closing", kind: "closing" },
      ],
      footer: { contact: true },
    }),
  },
  waitlist_confirmation: {
    key: "waitlist_confirmation",
    sample: "waitlist",
    trigger: "When a new client joins the waitlist",
    requirement: "required",
    label: "Waitlist confirmation",
    group: "Waitlist",
    description: "Sent when a new client joins your waitlist from your booking page.",
    fields: STUDIO_FIELDS,
    actions: [],
    removableSections: NOTICE_ONLY,
    defaultContent: () => ({
      subject: [t("You're on the waitlist · "), f("studio.name")],
      sections: [
        plainHero("Waitlist", [t("You're on the new-client waitlist for "), f("studio.name"), t(".")]),
        { id: "next", kind: "text", title: [t("What happens next")], body: para(t("We'll contact you when consultation and treatment availability can be offered.")) },
        { id: "no-booking", kind: "notice", notice: "waitlistNoBooking" },
        { id: "closing", kind: "closing" },
      ],
      footer: { contact: true },
    }),
  },
  intake_reminder: {
    key: "intake_reminder",
    sample: "booking",
    trigger: "Before an appointment while the intake form is incomplete",
    requirement: "optional",
    label: "Intake form reminder",
    group: "Intake and consent",
    description: "Sent before an appointment when the client's intake form is still incomplete.",
    fields: APPOINTMENT_FIELDS,
    actions: ["completeIntake"],
    removableSections: NOTICE_ONLY,
    defaultContent: () => ({
      subject: [t("Please complete your intake form")],
      sections: [
        { id: "hero", kind: "hero", tag: [t("Intake form")], heading: [t("Please complete your intake form")], details: { duration: false, practitioner: true, service: true } },
        { id: "lead", kind: "text", title: [], body: para(t("We still need your intake form before your appointment. Completing it ahead of time helps your practitioner prepare.")) },
        { id: "complete", kind: "actionButton", action: "completeIntake", label: [t("Complete intake form")] },
        { id: "ignore", kind: "notice", notice: "intakeIgnore" },
        { id: "closing", kind: "closing" },
      ],
      footer: { contact: true },
    }),
  },
  intake_request: {
    key: "intake_request",
    sample: "forms",
    trigger: "When staff ask a client to complete an updated intake form",
    requirement: "required",
    label: "Updated intake form request",
    group: "Intake and consent",
    description: "Sent when you ask a client to complete an updated intake form.",
    fields: STUDIO_FIELDS,
    actions: ["completeIntake"],
    removableSections: NOTICE_ONLY,
    defaultContent: () => ({
      subject: [t("Please complete your updated intake form")],
      sections: [
        plainHero("Intake form", [t("Please complete your updated intake form")]),
        { id: "lead", kind: "text", title: [], body: para(f("studio.name"), t(" has asked you to review and complete an updated intake form.")) },
        { id: "complete", kind: "actionButton", action: "completeIntake", label: [t("Complete intake form")] },
        { id: "closing", kind: "closing" },
      ],
      footer: { contact: true },
    }),
  },
  portal_message: {
    key: "portal_message",
    sample: "portal",
    trigger: "When staff send a secure message in the client portal",
    requirement: "required",
    label: "New portal message",
    group: "Portal",
    description: "Sent when you send a client a secure message in their client portal. The message itself is never in the email.",
    fields: STUDIO_FIELDS,
    actions: ["openPortal"],
    removableSections: NOTICE_ONLY,
    defaultContent: () => ({
      subject: [t("New secure message from "), f("studio.name")],
      sections: [
        plainHero("Secure message", [t("You have a new secure message.")]),
        { id: "lead", kind: "text", title: [], body: para(f("studio.name"), t(" sent you a message in your client portal.")) },
        { id: "open", kind: "actionButton", action: "openPortal", label: [t("Open my portal")] },
        { id: "privacy", kind: "notice", notice: "portalPrivacy" },
        { id: "closing", kind: "closing" },
      ],
      footer: { contact: true },
    }),
  },
};

export function isTemplateKey(value: unknown): value is TemplateKey {
  return typeof value === "string" && (TEMPLATE_KEYS as readonly string[]).includes(value);
}

// Constraint: a template here has a design but no send path yet; wiring one means dropping its notSentYet mark.
export const TEMPLATES_NOT_YET_IN_USE: readonly TemplateKey[] = TEMPLATE_KEYS.filter((key) => TEMPLATES[key].notSentYet);
