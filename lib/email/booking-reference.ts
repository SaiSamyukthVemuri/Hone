import { createHash } from "node:crypto";

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const LENGTH = 6;

function reference(namespace: string, id: string): string {
  const digest = createHash("sha256").update(`${namespace}:${id}`, "utf8").digest();
  let out = "";
  for (let i = 0; i < LENGTH; i += 1) out += ALPHABET[digest[i] % ALPHABET.length];
  return out;
}

export function emailBookingReference(appointmentId: string): string {
  return reference("hone-booking-ref", appointmentId);
}

export function emailIntakeReference(intakeId: string): string {
  return reference("hone-intake-ref", intakeId);
}

export function emailPaymentReference(chargeAttemptId: string): string {
  return reference("hone-payment-ref", chargeAttemptId);
}

export function emailConsentRequestReference(dedupeKey: string): string {
  return reference("hone-consent-ref", dedupeKey);
}
