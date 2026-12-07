import "server-only";
import type { ClaimedJob } from "./job-result";
import type { AppointmentState, LinkRow } from "./link-transition-store";

export type FenceDecision =
  | { kind: "noop"; code: "ok_noop_superseded" | "ok_noop_no_active_link" | "ok_noop_tombstone_deleted" }
  | { kind: "conflict" }
  | { kind: "proceed"; mode: "create" | "update" | "delete" };

export function jobSyncVersion(job: ClaimedJob): number {
  const v = job.payload?.["sync_version"];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function evaluateStaleFence(input: {
  job: ClaimedJob;
  appointment: AppointmentState | null;
  link: LinkRow | null;
}): FenceDecision {
  const { job, appointment, link } = input;
  const jobVersion = jobSyncVersion(job);

  if (
    link &&
    (link.studioId !== job.studioId ||
      link.honeEntityId !== job.honeEntityId ||
      link.honeEntityType !== job.honeEntityType)
  ) {
    return { kind: "conflict" };
  }

  if (job.opType === "event.delete") {
    if (!link) return { kind: "noop", code: "ok_noop_no_active_link" };
    if (appointment && appointment.status === "confirmed" && appointment.syncVersion > jobVersion) {
      return { kind: "noop", code: "ok_noop_superseded" };
    }
    return { kind: "proceed", mode: "delete" };
  }

  if (!appointment) return { kind: "noop", code: "ok_noop_superseded" };
  if (appointment.status !== "confirmed") return { kind: "noop", code: "ok_noop_superseded" };
  if (jobVersion < appointment.syncVersion) return { kind: "noop", code: "ok_noop_superseded" };
  if (!link) return { kind: "noop", code: "ok_noop_no_active_link" };

  if (link.googleEventId !== null && link.lastHoneVersion >= jobVersion) {
    return { kind: "noop", code: "ok_noop_superseded" };
  }
  if (link.googleEventId === null) return { kind: "proceed", mode: "create" };
  return { kind: "proceed", mode: "update" };
}
