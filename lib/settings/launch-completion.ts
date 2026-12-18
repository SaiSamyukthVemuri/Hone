import type { Studio } from "@/lib/types/database";
import type { NewClientReadiness } from "@/lib/booking/new-client-readiness";

type Text = string | null | undefined;
const nonEmpty = (s: Text): boolean => typeof s === "string" && s.trim().length > 0;

export type LaunchStudioFacts = Pick<
  Studio,
  "send_confirmation_emails" | "postcare_aftercare_text" | "cancellation_policy_text" | "no_show_policy_text"
>;

export const hasAftercare = (studio: Pick<LaunchStudioFacts, "postcare_aftercare_text">): boolean => nonEmpty(studio.postcare_aftercare_text);
export const hasBothPolicies = (studio: Pick<LaunchStudioFacts, "cancellation_policy_text" | "no_show_policy_text">): boolean =>
  nonEmpty(studio.cancellation_policy_text) && nonEmpty(studio.no_show_policy_text);

export function isLaunchComplete(readiness: NewClientReadiness, studio: LaunchStudioFacts): boolean {
  return (
    readiness.status === "ready" &&
    studio.send_confirmation_emails === true &&
    hasAftercare(studio) &&
    hasBothPolicies(studio)
  );
}

export function launchDestinationVisible(role: string, complete: boolean): boolean {
  return role === "owner" && !complete;
}
