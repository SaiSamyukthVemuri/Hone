// HON-48. The name a CLIENT sees for a practitioner, in any email, reminder or
// page sent to a client.
//
// A practitioner's email address is never shown to a client. The display name
// is used when it is set; a blank one shows the copy below (product decision,
// 5 Dec 2026), never the email and not the studio name. A display name that is
// itself an email address counts as blank: sign-up seeds display_name from the
// sign-in email when the invitation carried no name (migrations 0081, 0141,
// 0218), so many real rows hold exactly that.
//
// Staff-facing surfaces (the calendar, records, a practitioner's own
// notification) are not this function's concern.

// Lowercase (Sam, 5 Dec 2026): every client surface places the name mid-sentence
// or after a label ("with …", "Cancelled by: …", "contact …"). A future surface
// that starts a sentence or a line with it capitalises it there.
export const CLIENT_FACING_PRACTITIONER_FALLBACK = "your practitioner";

const EMAIL_SHAPE = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/** True when a display name contains an email address. One rule for every client-facing surface. */
export function isEmailShapedName(name: string): boolean {
  return EMAIL_SHAPE.test(name);
}

type PractitionerName = { display_name?: string | null; email?: string | null };

/**
 * The client-facing name for an assigned practitioner. Null only when there is
 * no practitioner at all, so each caller keeps its own "no practitioner" copy.
 */
export function clientFacingPractitionerName(
  practitioner: PractitionerName | null | undefined,
): string | null {
  if (!practitioner) return null;
  const name = practitioner.display_name?.trim() ?? "";
  if (!name || isEmailShapedName(name)) return CLIENT_FACING_PRACTITIONER_FALLBACK;
  const email = practitioner.email?.trim().toLowerCase();
  if (email && name.toLowerCase().includes(email)) return CLIENT_FACING_PRACTITIONER_FALLBACK;
  return name;
}
