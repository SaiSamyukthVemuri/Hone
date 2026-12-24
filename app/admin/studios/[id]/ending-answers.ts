import type { EndingResult } from "./access-ending-actions";

export const ENDING_ANSWER: Record<Exclude<EndingResult["status"], "queued" | "invalid">, string> = {
  pays: "This studio pays for its plan now, so there is no complimentary access to end.",
  not_complimentary: "This studio does not have complimentary access. Nothing was sent.",
  already_ending: "An end is already set for this studio. Open the studio to see it.",
  too_soon: "The owner gets at least 90 days. Choose a later day.",
  too_late: "The owner would get less than 90 days. Keep the access, then set a later day.",
  not_owner: "This address is no longer the sign-in address of an active owner. Reload the page.",
  changed: "This changed in another tab or by another person. Reload the page.",
  already_sent: "The owner already got this notice. Reload the page.",
  in_progress: "The last email is still being sent. Wait a minute.",
  plans_closed: "This owner cannot choose a plan on this site yet, so nothing was sent.",
  failed: "That did not work. Nothing was sent. Try again.",
};
