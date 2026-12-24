// Constraint: off everywhere, Kappa included, until the operator enables missed-appointment emails.
export function noShowEmailFlagOn(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.HONE_NO_SHOW_EMAIL_ENABLED === "true";
}
