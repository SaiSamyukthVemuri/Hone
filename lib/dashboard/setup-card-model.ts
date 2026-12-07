import type {
  NewClientBlocker,
  NewClientBlockerKey,
  NewClientReadiness,
} from "@/lib/booking/new-client-readiness";
import { isLaunchComplete, type LaunchStudioFacts } from "@/lib/settings/launch-completion";

export const OWNER_CHOICE_KEYS: ReadonlySet<NewClientBlockerKey> = new Set([
  "admission_closed",
  "wait_admission",
]);

export type SetupCardState =
  | { kind: "hidden" }
  | {
      kind: "incomplete";
      remaining: number;
      next: NewClientBlocker | null;
      listMayBeIncomplete: boolean;
    }
  | { kind: "paused_by_owner"; choices: NewClientBlocker[] }
  | { kind: "finish_launch" }
  | { kind: "unknown" };

export function buildSetupCardState(input: {
  isOwner: boolean;
  readiness: NewClientReadiness | null;
  studio: LaunchStudioFacts;
}): SetupCardState {
  const { isOwner, readiness, studio } = input;
  if (!isOwner || !readiness) return { kind: "hidden" };

  if (readiness.status === "unknown") return { kind: "unknown" };

  if (readiness.status === "not_ready") {
    const structural = readiness.blockers.filter((b) => !OWNER_CHOICE_KEYS.has(b.key));
    const choices = readiness.blockers.filter((b) => OWNER_CHOICE_KEYS.has(b.key));
    if (structural.length > 0 || readiness.unavailable.length > 0) {
      return {
        kind: "incomplete",
        remaining: structural.length,
        next: structural[0] ?? readiness.nextStep,
        listMayBeIncomplete: readiness.unavailable.length > 0,
      };
    }
    return { kind: "paused_by_owner", choices };
  }

  return isLaunchComplete(readiness, studio) ? { kind: "hidden" } : { kind: "finish_launch" };
}
