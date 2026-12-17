import type { FirstVisitSetup } from "@/lib/booking/first-visit-setup";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const FIRST_VISIT_FORMS_CHANGED = "The studio's forms changed while you were booking. Please review them again.";

export type FirstVisitRequest = {
  slug: string;
  serviceId: string;
  practitionerId: string | null;
  startsAt: string;
  name: string;
  email: string;
  phone: string;
  signatureName: string;
  cardSelected: boolean;
  policyAccepted: boolean;
};

const text = (fd: FormData, key: string) => (fd.get(key) ?? "").toString().trim();

export type ContactField = "name" | "email" | "phone";
export const CONTACT_FIELDS: readonly ContactField[] = ["name", "email", "phone"];

// Constraint: the booking page and the server refuse the same contact details with the same words.
export function contactErrors(contact: Record<ContactField, string>): Partial<Record<ContactField, string>> {
  const name = contact.name.trim();
  const email = contact.email.trim();
  const phone = contact.phone.trim();
  const errors: Partial<Record<ContactField, string>> = {};
  if (!name) errors.name = "Enter your full name.";
  else if (name.length > 200) errors.name = "Your name must be 200 characters or fewer.";
  if (!email) errors.email = "Enter your email address.";
  else if (!EMAIL_RE.test(email) || email.length > 254) errors.email = "Enter a valid email address, like name@example.com.";
  if (!phone) errors.phone = "Enter your phone number.";
  else if (phone.length < 7 || phone.length > 40) errors.phone = "Enter a phone number with at least 7 digits.";
  return errors;
}

export function parseFirstVisitRequest(fd: FormData): { ok: true; request: FirstVisitRequest } | { ok: false; error: string } {
  const serviceId = text(fd, "service_id");
  const practitioner = text(fd, "practitioner_id");
  const starts = new Date(text(fd, "starts_at"));
  const name = text(fd, "name");
  const email = text(fd, "email").toLowerCase();
  const phone = text(fd, "phone");
  const signatureName = text(fd, "signature_name");
  if (!UUID_RE.test(serviceId) || Number.isNaN(starts.getTime())) return { ok: false, error: "Pick a time first." };
  if (practitioner && !UUID_RE.test(practitioner)) return { ok: false, error: "Choose a practitioner again." };
  const contact = contactErrors({ name, email, phone });
  const firstError = CONTACT_FIELDS.map((f) => contact[f]).find(Boolean);
  if (firstError) return { ok: false, error: firstError };
  if (signatureName.length > 200) return { ok: false, error: "Your signature must be 200 characters or fewer." };
  return {
    ok: true,
    request: {
      slug: text(fd, "slug"),
      serviceId,
      practitionerId: practitioner || null,
      startsAt: starts.toISOString(),
      name,
      email,
      phone,
      signatureName,
      cardSelected: fd.get("card_selected") === "true",
      policyAccepted: fd.get("policy_accepted") === "true",
    },
  };
}

const BEFORE_INTAKE_FORM_TYPES: ReadonlySet<string> = new Set(["card_authorization", "policy_acknowledgement"]);

// Constraint: before an intake only admin forms are signed; others may state health facts.
export function signedBeforeIntake(form: { form_type: string }): boolean {
  return BEFORE_INTAKE_FORM_TYPES.has(form.form_type);
}

export function formsBeforeBooking<F extends { form_type: string }>(setup: { consents: F[]; intakePolicy: FirstVisitSetup["intakePolicy"] }): F[] {
  return setup.intakePolicy === "before_confirmation" ? setup.consents.filter(signedBeforeIntake) : [...setup.consents];
}

// Constraint: every before-booking form must be agreed at the exact text shown, or nothing is created.
export function formsToSign(
  fd: FormData,
  setup: FirstVisitSetup,
  request: Pick<FirstVisitRequest, "signatureName" | "cardSelected">,
): { ok: true; forms: FirstVisitSetup["consents"] } | { ok: false; error: string } {
  const agreed = new Map(
    fd.getAll("template").flatMap((v) => {
      const [id, hash] = v.toString().split(":");
      return id && hash && fd.get(`agree_${id}`) === "true" ? [[id, hash] as const] : [];
    }),
  );
  const forms = formsBeforeBooking(setup);
  if (request.cardSelected && (setup.cardPolicy === "disabled" || !setup.cardAuthorization)) {
    return { ok: false, error: FIRST_VISIT_FORMS_CHANGED };
  }
  if (setup.cardAuthorization && request.cardSelected) forms.push(setup.cardAuthorization);
  if (setup.cardPolicy === "required" && !request.cardSelected) return { ok: false, error: "Please add a card to book." };
  if (forms.some((t) => agreed.get(t.id) !== t.templateHash)) return { ok: false, error: FIRST_VISIT_FORMS_CHANGED };
  if (forms.length > 0 && request.signatureName.length < 2) return { ok: false, error: "Type your full name to sign." };
  return { ok: true, forms };
}
