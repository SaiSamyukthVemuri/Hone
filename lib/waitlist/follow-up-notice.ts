import type { CommandOutcome } from "./followups-owner";

export type FollowUpNotice = "done" | "already" | "refused" | "failed";

export function noticeFor(outcome: CommandOutcome): FollowUpNotice {
  switch (outcome) {
    case "done":
      return "done";
    case "already":
      return "already";
    case "unavailable":
      return "failed";
    case "appointment_not_found":
    case "not_found":
    case "not_owner":
    case "already_closed":
    case "appointment_mismatch":
    case "appointment_not_bookable":
    case "appointment_already_linked":
    case "entry_not_waiting":
    default:
      return "refused";
  }
}
