export const CANCELLATION_REASONS = [
  { value: "schedule_changed", label: "Schedule changed" },
  { value: "booked_by_mistake", label: "Booked by mistake" },
  { value: "found_another_provider", label: "Found another provider" },
  { value: "not_ready", label: "Not ready yet" },
  { value: "price_concern", label: "Price concern" },
  { value: "prefer_reschedule", label: "Prefer to reschedule instead" },
  { value: "other", label: "Other" },
] as const;

export type CancellationReasonValue =
  (typeof CANCELLATION_REASONS)[number]["value"];

export const CANCELLATION_NOTE_MAX_LENGTH = 1000;

export const RESCHEDULE_NUDGE_REASONS: ReadonlySet<CancellationReasonValue> =
  new Set(["schedule_changed", "prefer_reschedule"]);

export function isCancellationReasonValue(
  value: string | null | undefined,
): value is CancellationReasonValue {
  if (!value) return false;
  return CANCELLATION_REASONS.some((entry) => entry.value === value);
}

export function getCancellationReasonLabel(
  value: CancellationReasonValue,
): string {
  const entry = CANCELLATION_REASONS.find((r) => r.value === value);
  return entry ? entry.label : "";
}
