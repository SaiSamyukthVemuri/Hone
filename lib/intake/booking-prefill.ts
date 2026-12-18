import type { Step } from "./questions";

type Responses = Record<string, unknown>;
export type ReferralQuestion = { label: string; required: boolean };
type BookingContact = { name: string | null; email: string | null; pendingEmail: string | null; phone: string | null };

const blank = (value: unknown) => typeof value !== "string" || value.trim().length === 0;

export function prefillIntakeFromBooking(
  saved: Responses,
  client: BookingContact,
  { firstBooking, steps }: { firstBooking: boolean; steps: ReadonlyArray<Step> },
): { responses: Responses; hiddenKeys: string[]; askReferral: boolean; referral: ReferralQuestion | null } {
  const known: Record<string, string | null> = {
    legal_name: client.name?.trim() || null,
    email: (client.email ?? client.pendingEmail)?.trim() || null,
    phone: client.phone?.trim() || null,
  };
  const responses: Responses = { ...saved };
  for (const [key, value] of Object.entries(known)) if (value && blank(responses[key])) responses[key] = value;
  const hiddenKeys = (["email", "phone"] as const).filter((key) => !blank(responses[key]) && known[key] !== null);
  const issued = steps.flatMap((step) => step.questions).find((question) => question.key === "referral_source");
  const referral = issued ? { label: issued.label, required: issued.required === true } : null;
  const askReferral = firstBooking && referral !== null && blank(saved.referral_source);
  return { responses, hiddenKeys: askReferral ? [...hiddenKeys, "referral_source"] : hiddenKeys, askReferral, referral };
}
