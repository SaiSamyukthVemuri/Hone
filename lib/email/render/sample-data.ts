import { invitationExpiryLabel } from "@/lib/waitlist/invitation-deadline";
import { WAIT_INVITATION_TTL_HOURS } from "@/lib/waitlist/invitation-window";
import { googleCalendarUrl } from "./calendar-links";
import type { ActionKey, BrandingOverrides, ConsentFormsOutstanding, EmailData, StudioFacts } from "./types";

export const SAMPLE_SCENARIO_KEYS = ["default", "botanical", "multi", "us", "canada", "missing"] as const;
export type SampleScenarioKey = (typeof SAMPLE_SCENARIO_KEYS)[number];

export type SampleKind = "booking" | "waitlist" | "forms" | "portal" | "payment";

export type SampleScenario = { label: string; branding: BrandingOverrides; data: EmailData };

const SAMPLE_LINK = "https://example.com/sample";

const SAMPLE_POSTCARE = {
  aftercare: "Keep the area clean and dry for 24 hours.\n\n- Avoid makeup on the area until tomorrow.\n- Skip hot showers, saunas and the gym for a day.\n- Use **SPF 30** or higher if the area will be in the sun.",
  warningSigns: "Redness that lasts more than three days, or any swelling, heat or discharge.",
  products: "A fragrance-free aloe gel can soothe the area.",
  reviewUrl: SAMPLE_LINK,
  reviewPrompt: null,
};

function at(now: Date, days: number, hourLocal: number, tz: string): Date {
  const base = new Date(now.getTime() + days * 86_400_000);
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(base);
  const guess = new Date(`${ymd}T${String(hourLocal).padStart(2, "0")}:30:00Z`);
  const shown = Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(guess));
  return new Date(guess.getTime() + (hourLocal - shown) * 3_600_000);
}

export function sampleEmailData(input: {
  now: Date;
  tz: string;
  studio: StudioFacts;
  client: string | null;
  service: string | null;
  practitioner: string | null;
  minutes: number;
  policy: EmailData["policy"];
  preparation: string | null;
  intake: boolean;
  portal: boolean;
  consent?: ConsentFormsOutstanding | null;
}): EmailData {
  const startsAt = at(input.now, 2, 14, input.tz);
  const endsAt = new Date(startsAt.getTime() + input.minutes * 60_000);
  const event = { studioName: input.studio.name, startsAt, endsAt, location: input.studio.address };
  return {
    client: { firstName: input.client, fullName: input.client ? `${input.client} Sample` : null },
    appointment: {
      startsAt,
      endsAt,
      durationMinutes: input.minutes,
      timeZone: input.tz,
      serviceName: input.service,
      practitionerName: input.practitioner,
    },
    studio: input.studio,
    policy: input.policy,
    preparation: input.preparation,
    intakeOutstanding: input.intake,
    consentForms: input.consent ?? null,
    bookingReference: "HN-7Q4K2",
    change: { previousStartsAt: new Date(startsAt.getTime() - 26 * 3_600_000), cancelledBy: "client" },
    actions: {
      manage: SAMPLE_LINK,
      reschedule: SAMPLE_LINK,
      cancel: SAMPLE_LINK,
      addToCalendar: googleCalendarUrl(event),
      ...(input.intake ? { completeIntake: SAMPLE_LINK } : {}),
      ...(input.portal ? { openPortal: SAMPLE_LINK } : {}),
      bookAgain: SAMPLE_LINK,
      claimOpening: SAMPLE_LINK,
      completeIntake: SAMPLE_LINK,
    },
    expiresLabel: "tomorrow at 5:00 PM",
    refund: { amountLabel: "$30.00 CAD", originalAmountLabel: "$90.00 CAD" },
    postcare: SAMPLE_POSTCARE,
    test: false,
  };
}

export function sampleScenario(key: SampleScenarioKey, now: Date = new Date()): SampleScenario {
  switch (key) {
    case "default":
      return {
        label: "A. Default studio, no logo",
        branding: {},
        data: sampleEmailData({
          now, tz: "America/Toronto", client: "Jordan", service: "Electrolysis", practitioner: null, minutes: 30,
          studio: { name: "Northside Electrolysis", phone: null, email: "hello@northside.example", website: null, address: "120 Example Street, Toronto, ON" },
          policy: { noticeHours: 24, cancellationFee: null, noShowFee: null },
          preparation: null, intake: false, portal: true,
        }),
      };
    case "botanical":
      return {
        label: "B. Botanical design, custom branding",
        branding: {
          designKey: "botanical",
          primaryColor: "#2F4A3A",
          closing: [{ type: "paragraph", children: [{ type: "text", text: "We look forward to seeing you." }] }],
          signature: [{ type: "paragraph", children: [{ type: "text", text: "Warmly, the Fern & Field team", italic: true }] }],
        },
        data: sampleEmailData({
          now, tz: "America/Vancouver", client: "Riley", service: "Electrolysis", practitioner: "Rowan", minutes: 45,
          studio: { name: "Fern & Field Electrolysis", phone: "(604) 555-0182", email: "studio@fernfield.example", website: "https://fernfield.example", address: "48 Sample Avenue, Vancouver, BC" },
          policy: { noticeHours: 48, cancellationFee: "$25.00 CAD", noShowFee: "$45.00 CAD" },
          preparation: "Please avoid tweezing for three days before your visit.", intake: false, portal: true,
        }),
      };
    case "multi":
      return {
        label: "C. Multi-practitioner studio",
        branding: { designKey: "soft_colour" },
        data: sampleEmailData({
          now, tz: "America/Edmonton", client: "Alex", service: "Laser hair removal", practitioner: "Maya", minutes: 60,
          studio: { name: "Lumen Skin Studio", phone: "(780) 555-0119", email: "book@lumen.example", website: "https://lumen.example", address: "Suite 210, 9 Example Road, Edmonton, AB" },
          policy: { noticeHours: 24, cancellationFee: "$30.00 CAD", noShowFee: null },
          preparation: "Shave the area the night before.", intake: true, portal: true,
          consent: { link: "intake", forms: [{ title: "Laser treatment consent", updated: true }] },
        }),
      };
    case "us":
      return {
        label: "D. US studio (USD)",
        branding: { designKey: "classic" },
        data: sampleEmailData({
          now, tz: "America/Chicago", client: "Taylor", service: "Electrolysis", practitioner: "Dana", minutes: 30,
          studio: { name: "Bluebird Laser & Electrolysis", phone: "(512) 555-0143", email: "hello@bluebird.example", website: "https://bluebird.example", address: "300 Sample Blvd, Austin, TX" },
          policy: { noticeHours: 24, cancellationFee: "$40.00 USD", noShowFee: "$40.00 USD" },
          preparation: null, intake: false, portal: false,
        }),
      };
    case "canada":
      return {
        label: "E. Canadian studio (CAD)",
        branding: { designKey: "minimal" },
        data: sampleEmailData({
          now, tz: "America/Halifax", client: "Morgan", service: "Electrolysis", practitioner: null, minutes: 15,
          studio: { name: "Harbourview Hair Removal", phone: "(902) 555-0167", email: null, website: null, address: "7 Example Wharf, Halifax, NS" },
          policy: { noticeHours: 24, cancellationFee: "$20.00 CAD", noShowFee: null },
          preparation: null, intake: false, portal: false,
        }),
      };
    case "missing":
      return {
        label: "Missing details",
        branding: {},
        data: {
          ...sampleEmailData({
            now, tz: "America/Toronto", client: null, service: null, practitioner: null, minutes: 30,
            studio: { name: "Northside Electrolysis", phone: null, email: null, website: null, address: null },
            policy: null, preparation: null, intake: false, portal: false,
          }),
          bookingReference: null,
          change: null,
          postcare: null,
          actions: {},
        },
      };
  }
}

export function shapeForTemplate(template: { sample: SampleKind; actions: ReadonlyArray<ActionKey> }, data: EmailData): EmailData {
  const actions: EmailData["actions"] = {};
  for (const key of template.actions) if (data.actions[key]) actions[key] = data.actions[key];
  if (template.sample === "booking") return { ...data, actions };
  return {
    ...data,
    actions,
    appointment: null,
    policy: null,
    preparation: null,
    intakeOutstanding: false,
    bookingReference: null,
    change: null,
    expiresLabel: template.sample === "waitlist" ? data.expiresLabel ?? null : null,
  };
}

export function sampleForTemplate(template: { sample: SampleKind; actions: ReadonlyArray<ActionKey> }, data: EmailData, now: Date): EmailData {
  const shaped = shapeForTemplate(template, data);
  if (template.sample !== "waitlist") return shaped;
  const expiresAt = new Date(now.getTime() + WAIT_INVITATION_TTL_HOURS * 3_600_000);
  return { ...shaped, expiresLabel: invitationExpiryLabel(expiresAt, data.appointment?.timeZone) };
}
