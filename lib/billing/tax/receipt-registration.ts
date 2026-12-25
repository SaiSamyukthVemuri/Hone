// Security: Joined only through the sale's immutable, same-studio settings foreign key.
export type TaxRegistrationSnapshot = {
  receipt_settings?: { id: string; studio_id: string; registration_number: string | null } | null;
};

export function receiptRegistration(snapshot: TaxRegistrationSnapshot, studioId: string, settingsId: string) {
  const saved = snapshot.receipt_settings;
  if (!saved || saved.id !== settingsId || saved.studio_id !== studioId) return null;
  return printableRegistration(saved.registration_number);
}

export function printableRegistration(value: string | null | undefined) {
  return value && value.length <= 50 && !/\p{Cc}/u.test(value) ? value : null;
}
