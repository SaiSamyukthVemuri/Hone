export const DESIGN_KEYS = ["hone_default", "minimal", "classic", "soft_colour", "botanical"] as const;
export type DesignKey = (typeof DESIGN_KEYS)[number];

export type ButtonShape = "square" | "rounded" | "pill";
export type FontStack = "sans" | "serif";
export type HeroStyle = "band" | "leaves" | "simple" | "soft";
export type HeaderStyle = "left" | "centered";
export type FooterStyle = "simple" | "detailed";

export type HexColor = `#${string}`;

export type BrandingOverrides = {
  designKey?: DesignKey;
  displayName?: string | null;
  logoUrl?: string | null;
  primaryColor?: HexColor;
  accentColor?: HexColor;
  headerColor?: HexColor;
  backgroundColor?: HexColor;
  buttonColor?: HexColor;
  buttonShape?: ButtonShape;
  fontStack?: FontStack;
  heroStyle?: HeroStyle;
  headerStyle?: HeaderStyle;
  footerStyle?: FooterStyle;
  signature?: RichText | null;
  closing?: RichText | null;
};

export const FIELD_KEYS = [
  "client.firstName",
  "client.fullName",
  "appointment.date",
  "appointment.weekday",
  "appointment.startTime",
  "appointment.endTime",
  "appointment.duration",
  "appointment.timeZone",
  "appointment.service",
  "appointment.practitioner",
  "appointment.location",
  "studio.name",
  "studio.phone",
  "studio.email",
  "studio.website",
  "studio.address",
  "policy.noticePeriod",
  "policy.deadline",
  "policy.cancellationFee",
  "policy.noShowFee",
  "refund.amount",
  "refund.originalAmount",
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export const ACTION_KEYS = [
  "manage",
  "reschedule",
  "cancel",
  "addToCalendar",
  "completeIntake",
  "openPortal",
  "managePreferences",
  "directions",
  "bookAgain",
  "claimOpening",
] as const;

export const NOTICE_KEYS = ["waitlistSecurity", "waitlistOptOut", "waitlistNoBooking", "intakeIgnore", "portalPrivacy", "careDisclaimer"] as const;
export type NoticeKey = (typeof NOTICE_KEYS)[number];
export type ButtonAction = "claimOpening" | "completeIntake" | "openPortal";
export type ActionKey = (typeof ACTION_KEYS)[number];

export const CARE_SOURCES = ["aftercare", "warningSigns", "products"] as const;
export type CareSource = (typeof CARE_SOURCES)[number];

export type Inline =
  | { type: "text"; text: string; bold?: boolean; italic?: boolean }
  | { type: "field"; key: FieldKey }
  | { type: "link"; href: string; text: string };

export type RichBlock =
  | { type: "paragraph"; children: Inline[] }
  | { type: "subheading"; children: Inline[] }
  | { type: "list"; ordered: boolean; items: Inline[][] }
  | { type: "divider" };

export type RichText = RichBlock[];

export type DetailToggles = { duration: boolean; practitioner: boolean; service: boolean };

export type Section =
  | { id: string; kind: "hero"; hidden?: boolean; tag: Inline[]; heading: Inline[]; details: DetailToggles }
  | { id: string; kind: "primaryAction"; hidden?: boolean; label: Inline[] }
  | { id: string; kind: "calendar"; hidden?: boolean; label: Inline[] }
  | { id: string; kind: "location"; hidden?: boolean; map: boolean }
  | { id: string; kind: "text"; hidden?: boolean; title: Inline[]; body: RichText }
  | { id: string; kind: "preparation"; hidden?: boolean; title: Inline[] }
  | { id: string; kind: "formsOutstanding"; hidden?: boolean; title: Inline[]; body: RichText; label: Inline[] }
  | { id: string; kind: "policy"; hidden?: boolean; title: Inline[]; body: RichText }
  | { id: string; kind: "portal"; hidden?: boolean; body: RichText; label: Inline[] }
  | { id: string; kind: "previousTime"; hidden?: boolean; title: Inline[] }
  | { id: string; kind: "cancellationNotice"; hidden?: boolean }
  | { id: string; kind: "bookAgain"; hidden?: boolean; body: RichText; label: Inline[] }
  | { id: string; kind: "actionButton"; hidden?: boolean; action: ButtonAction; label: Inline[] }
  | { id: string; kind: "notice"; hidden?: boolean; notice: NoticeKey }
  | { id: string; kind: "expiry"; hidden?: boolean }
  | { id: string; kind: "careText"; hidden?: boolean; source: CareSource; title: Inline[] }
  | { id: string; kind: "review"; hidden?: boolean; label: Inline[] }
  | { id: string; kind: "closing"; hidden?: boolean };

export type SectionKind = Section["kind"];

export type TemplateContent = {
  subject: Inline[];
  sections: Section[];
  footer: { contact: boolean };
};

export type AppointmentFacts = {
  startsAt: Date;
  endsAt: Date;
  durationMinutes: number;
  timeZone: string;
  serviceName: string | null;
  practitionerName: string | null;
};

export type StudioFacts = {
  name: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  address: string | null;
};

export type PolicyFacts = {
  noticeHours: number;
  cancellationFee: string | null;
  noShowFee: string | null;
};

export type ConsentFormsOutstanding = {
  link: "intake" | "portal";
  forms: ReadonlyArray<{ title: string; updated: boolean }>;
};

// Constraint: already resolved for the visit: visit text, then service, then studio.
export type PostcareFacts = {
  aftercare: string | null;
  warningSigns: string | null;
  products: string | null;
  reviewUrl: string | null;
  reviewPrompt: string | null;
};

export type EmailData = {
  client: { firstName: string | null; fullName: string | null };
  appointment: AppointmentFacts | null;
  studio: StudioFacts;
  policy: PolicyFacts | null;
  preparation: string | null;
  intakeOutstanding: boolean;
  consentForms?: ConsentFormsOutstanding | null;
  bookingReference: string | null;
  change: { previousStartsAt: Date | null; cancelledBy: "client" | "studio" | null; reason?: string | null } | null;
  expiresLabel?: string | null;
  treatmentTimeLine?: string | null;
  returningClient?: boolean;
  refund?: { amountLabel: string; originalAmountLabel: string } | null;
  postcare?: PostcareFacts | null;
  actions: Partial<Record<ActionKey, string>>;
  test: boolean;
};

export type RenderedEmail = { subject: string; html: string; text: string };
