import type { ActionKey, FieldKey, Inline, RichText, Section, SectionKind, TemplateContent } from "./types";

const t = (text: string): Inline => ({ type: "text", text });
const f = (key: FieldKey): Inline => ({ type: "field", key });
const para = (...children: Inline[]): RichText => [{ type: "paragraph", children }];

export const TEMPLATE_KEYS = ["booking_confirmation", "appointment_reminder", "appointment_rescheduled", "appointment_cancelled"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export type TemplateDefinition = {
  key: TemplateKey;
  label: string;
  group: "Booking";
  description: string;
  fields: ReadonlyArray<FieldKey>;
  actions: ReadonlyArray<ActionKey>;
  removableSections: ReadonlyArray<SectionKind>;
  defaultContent: () => TemplateContent;
};

const APPOINTMENT_FIELDS: ReadonlyArray<FieldKey> = [
  "client.firstName", "appointment.date", "appointment.weekday", "appointment.startTime", "appointment.endTime",
  "appointment.duration", "appointment.timeZone", "appointment.service", "appointment.practitioner", "appointment.location",
  "studio.name", "studio.phone", "studio.email", "studio.website", "studio.address",
  "policy.noticePeriod", "policy.deadline", "policy.cancellationFee", "policy.noShowFee",
];

const APPOINTMENT_ACTIONS: ReadonlyArray<ActionKey> = [
  "manage", "reschedule", "cancel", "addToCalendar", "completeIntake", "openPortal", "managePreferences", "directions", "bookAgain",
];

const REMOVABLE: ReadonlyArray<SectionKind> = ["calendar", "location", "text", "preparation", "portal", "closing", "previousTime", "bookAgain"];

function appointmentSections(opts: { tag: string; heading: Inline[]; portal: boolean }): Section[] {
  const sections: Section[] = [
    { id: "hero", kind: "hero", tag: [t(opts.tag)], heading: opts.heading, details: { duration: true, practitioner: true, service: false } },
    { id: "manage", kind: "primaryAction", label: [t("Manage appointment")] },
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

export const TEMPLATES: Readonly<Record<TemplateKey, TemplateDefinition>> = {
  booking_confirmation: {
    key: "booking_confirmation",
    label: "Booking confirmation",
    group: "Booking",
    description: "Sent when an appointment is booked.",
    fields: APPOINTMENT_FIELDS,
    actions: APPOINTMENT_ACTIONS,
    removableSections: REMOVABLE,
    defaultContent: () => ({
      subject: [t("Your appointment with "), f("studio.name"), t(" is confirmed")],
      sections: appointmentSections({ tag: "Booking confirmed", heading: [t("You're booked, "), f("client.firstName"), t(".")], portal: true }),
      footer: { contact: true },
    }),
  },
  appointment_reminder: {
    key: "appointment_reminder",
    label: "Appointment reminder",
    group: "Booking",
    description: "Sent before each appointment, on your reminder schedule.",
    fields: APPOINTMENT_FIELDS,
    actions: APPOINTMENT_ACTIONS,
    removableSections: REMOVABLE,
    defaultContent: () => ({
      subject: [t("Reminder: your appointment with "), f("studio.name")],
      sections: appointmentSections({ tag: "Appointment reminder", heading: [t("See you soon, "), f("client.firstName"), t(".")], portal: false }),
      footer: { contact: true },
    }),
  },
  appointment_rescheduled: {
    key: "appointment_rescheduled",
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
    label: "Appointment cancelled",
    group: "Booking",
    description: "Sent when an appointment is cancelled, by the client or by your studio.",
    fields: APPOINTMENT_FIELDS,
    actions: ["bookAgain", "managePreferences"],
    removableSections: REMOVABLE,
    defaultContent: () => ({
      subject: [t("Your appointment with "), f("studio.name"), t(" is cancelled")],
      sections: cancelledSections(),
      footer: { contact: true },
    }),
  },
};

export function isTemplateKey(value: unknown): value is TemplateKey {
  return typeof value === "string" && (TEMPLATE_KEYS as readonly string[]).includes(value);
}
