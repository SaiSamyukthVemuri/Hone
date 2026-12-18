export const CLIENT_FACING_PRACTITIONER_FALLBACK = "your practitioner";

const EMAIL_SHAPE = /[^\s@]+@[^\s@]+\.[^\s@]+/;

export function isEmailShapedName(name: string): boolean {
  return EMAIL_SHAPE.test(name);
}

type PractitionerName = { display_name?: string | null; email?: string | null };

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
