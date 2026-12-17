export function consentRequestEmailEnabled(): boolean {
  return process.env.HONE_CONSENT_REQUEST_EMAIL_ENABLED === "true";
}
