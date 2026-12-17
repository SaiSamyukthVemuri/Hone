const APPOINTMENT_RETURN_RE =
  /^\/calendar\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function sanitizeAppointmentReturnTo(
  value: string | string[] | null | undefined,
): string | null {
  const v = Array.isArray(value) ? value[0] : value;
  if (typeof v !== "string") return null;
  return APPOINTMENT_RETURN_RE.test(v) ? v : null;
}
