import type { AppointmentStatus } from "@/lib/types/database";

export const NOT_CURRENT_STATUSES = [
  "completed",
  "cancelled",
  "no_show",
] as const satisfies ReadonlyArray<AppointmentStatus>;

export type CurrentAppointmentCandidate = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: AppointmentStatus;
};

export function isCurrentAppointment(
  appt: CurrentAppointmentCandidate,
  nowMs: number,
): boolean {
  if ((NOT_CURRENT_STATUSES as ReadonlyArray<AppointmentStatus>).includes(appt.status)) {
    return false;
  }
  const startMs = Date.parse(appt.starts_at);
  const endMs = Date.parse(appt.ends_at);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return false;
  if (endMs <= startMs) return false;
  return startMs <= nowMs && nowMs < endMs;
}

export function currentAppointmentIds(
  appts: ReadonlyArray<CurrentAppointmentCandidate>,
  nowMs: number,
): Set<string> {
  const out = new Set<string>();
  for (const a of appts) if (isCurrentAppointment(a, nowMs)) out.add(a.id);
  return out;
}
