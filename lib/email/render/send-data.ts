import { appointmentEmailAddress } from "@/lib/booking/studio-location";
import { studioClientContactEmail } from "@/lib/email/studio-identity";
import { googleCalendarUrl } from "./calendar-links";
import type { ActionKey, EmailData } from "./types";

export type SendStudio = {
  name: string;
  timezone: string;
  address?: string | null;
  address_visibility?: unknown;
  owner_email?: string | null;
  postcare_contact_email?: string | null;
};

export type SendStudioContact = Pick<SendStudio, "address" | "address_visibility" | "owner_email" | "postcare_contact_email">;

function optionalText(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

export function sendStudioContact(row: { address?: unknown; address_visibility?: unknown; owner_email?: unknown; postcare_contact_email?: unknown }): SendStudioContact {
  return {
    address: optionalText(row.address),
    address_visibility: row.address_visibility,
    owner_email: optionalText(row.owner_email),
    postcare_contact_email: optionalText(row.postcare_contact_email),
  };
}

export type SendAppointment = {
  startsAt: Date;
  endsAt: Date;
  durationMinutes: number;
  serviceName: string | null;
  practitionerName: string | null;
};

function firstName(name: string | null | undefined): string | null {
  return name?.trim().split(/\s+/)[0] || null;
}

function links(actions: Partial<Record<ActionKey, string | null | undefined>>): EmailData["actions"] {
  const out: EmailData["actions"] = {};
  for (const [key, value] of Object.entries(actions) as [ActionKey, string | null | undefined][]) if (value?.trim()) out[key] = value.trim();
  return out;
}

export function clientEmailData(p: {
  studio: SendStudio;
  clientName: string | null;
  appointment?: SendAppointment | null;
  preparation?: string | null;
  intakeOutstanding?: boolean;
  bookingReference?: string | null;
  change?: EmailData["change"];
  expiresLabel?: string | null;
  actions?: Partial<Record<ActionKey, string | null | undefined>>;
  addToCalendar?: boolean;
  treatmentTimeLine?: string | null;
  returningClient?: boolean;
}): EmailData {
  const studio = {
    name: p.studio.name,
    phone: null,
    email: studioClientContactEmail(p.studio),
    website: null,
    address: appointmentEmailAddress({ address: p.studio.address ?? null, address_visibility: p.studio.address_visibility })?.trim() || null,
  };
  const a = p.appointment ?? null;
  const calendar = a && p.addToCalendar
    ? googleCalendarUrl({ studioName: studio.name, startsAt: a.startsAt, endsAt: a.endsAt, location: studio.address })
    : null;
  return {
    client: { firstName: firstName(p.clientName), fullName: p.clientName?.trim() || null },
    appointment: a ? { ...a, timeZone: p.studio.timezone } : null,
    studio,
    policy: null,
    preparation: p.preparation?.trim() || null,
    intakeOutstanding: p.intakeOutstanding === true,
    bookingReference: p.bookingReference ?? null,
    change: p.change ?? null,
    expiresLabel: p.expiresLabel ?? null,
    treatmentTimeLine: p.treatmentTimeLine?.trim() || null,
    returningClient: p.returningClient === true,
    actions: links({ ...(p.actions ?? {}), ...(calendar ? { addToCalendar: calendar } : {}) }),
    test: false,
  };
}
