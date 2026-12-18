export type AppointmentDisplayStatus =
  | "upcoming"
  | "done"
  | "completed"
  | "no_show"
  | "cancelled";

export function appointmentDisplayStatus(
  status: string,
  endsAt: string,
): AppointmentDisplayStatus {
  if (status === "cancelled") return "cancelled";
  if (status === "no_show") return "no_show";
  if (status === "completed") return "completed";
  const endsMs = new Date(endsAt).getTime();
  if (Number.isFinite(endsMs) && endsMs <= Date.now()) return "done";
  return "upcoming";
}

export const NO_SHOW_CARD_CLASS = "border-dashed";

export function appointmentStatusTag(
  status: AppointmentDisplayStatus,
): string | null {
  if (status === "done") return "Done";
  if (status === "completed") return "Completed";
  if (status === "no_show") return "No-show";
  return null;
}
