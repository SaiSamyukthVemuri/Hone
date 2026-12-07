import {
  resolveNextAction,
  type NextAction,
  type NextActionInput,
} from "@/lib/dashboard/next-action";

export type RowHistory =
  | { asked: true; hasHistory: boolean }
  | { asked: false };

function decidedWithoutHistory(
  input: Omit<NextActionInput, "hasHistory">,
): boolean {
  return (
    input.sessionId !== null ||
    input.status === "completed" ||
    input.status === "cancelled" ||
    input.status === "no_show"
  );
}

export function resolveDayNextAction(
  input: Omit<NextActionInput, "hasHistory"> & { history: RowHistory },
): NextAction {
  const { history, ...rest } = input;

  if (history.asked) {
    return resolveNextAction({ ...rest, hasHistory: history.hasHistory });
  }

  if (decidedWithoutHistory(rest)) {
    return resolveNextAction({ ...rest, hasHistory: false });
  }

  return { label: "Open client", href: `/clients/${rest.clientId}`, chip: null };
}
