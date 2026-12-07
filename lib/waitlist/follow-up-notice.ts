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
    default:
      return "refused";
  }
}
