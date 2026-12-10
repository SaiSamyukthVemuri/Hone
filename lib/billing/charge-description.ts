export function buildChargeDescription(row: {
  charge_reason: string | null;
  session_id: string | null;
  appointment_id: string | null;
}): string {
  switch (row.charge_reason) {
    case "no_show_fee":
      return row.appointment_id
        ? `No-show fee for appointment ${row.appointment_id}`
        : "No-show fee";
    case "late_cancellation_fee":
      return row.appointment_id
        ? `Late cancellation fee for appointment ${row.appointment_id}`
        : "Late cancellation fee";
    case "session_payment":
      return row.session_id
        ? `Session payment for session ${row.session_id}`
        : "Session payment";
    case null:
    default:
      return "Studio payment";
  }
}
