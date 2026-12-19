export const REVERTIBLE_STATUSES = ["completed", "no_show", "cancelled"] as const;
export type RevertibleStatus = (typeof REVERTIBLE_STATUSES)[number];

export const MIN_REPAIR_REASON_LENGTH = 10;

export const MAX_APPOINTMENT_NOTES_LENGTH = 2000;

export const REPAIR_WINDOW_MS = 72 * 60 * 60 * 1000;

export const BASELINE_ACTION: Record<RevertibleStatus, string> = {
  completed: "marked_complete",
  no_show: "marked_no_show",
  cancelled: "cancelled",
};

export type RepairResult = { ok: true } | { ok: false; error: string };

export type ReplacementChoice = {
  formerName: string;
  options: { id: string; displayName: string }[];
};

export type AppointmentRepairState =
  | { repairable: true; replacement?: ReplacementChoice }
  | { repairable: false; reason: string };
