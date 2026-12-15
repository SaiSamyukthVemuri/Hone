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
};

const text = (fd: FormData, key: string) => (fd.get(key) ?? "").toString().trim();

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
  if (name.length < 1 || name.length > 200) return { ok: false, error: "Please enter your name." };
  if (!EMAIL_RE.test(email) || email.length > 254) return { ok: false, error: "Please enter a valid email address." };
  if (phone.length < 7 || phone.length > 40) return { ok: false, error: "Please enter a phone number." };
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
    },
  };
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
  const forms = [...setup.consents];
  if (request.cardSelected && (setup.cardPolicy === "disabled" || !setup.cardAuthorization)) {
    return { ok: false, error: FIRST_VISIT_FORMS_CHANGED };
  }
  if (setup.cardAuthorization && request.cardSelected) forms.push(setup.cardAuthorization);
  if (setup.cardPolicy === "required" && !request.cardSelected) return { ok: false, error: "Please add a card to book." };
  if (forms.some((t) => agreed.get(t.id) !== t.templateHash)) return { ok: false, error: FIRST_VISIT_FORMS_CHANGED };
  if (forms.length > 0 && request.signatureName.length < 2) return { ok: false, error: "Type your full name to sign." };
  return { ok: true, forms };
}
