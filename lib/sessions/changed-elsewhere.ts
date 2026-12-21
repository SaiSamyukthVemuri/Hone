// Constraint: never 40001 for a stale save; PostgREST before v16 retries it without end.
export const CHANGED_ELSEWHERE_SQLSTATE = "HN409";

export const CHANGED_ELSEWHERE_MESSAGE =
  "Someone else changed this while you were editing. Your text is kept here. Load the latest to review it, then save again.";

export const CHANGED_ELSEWHERE_RELOAD_MESSAGE =
  "Someone else changed this while you were editing. Reload the page to see the latest, then choose again.";

export function isChangedElsewhere(error: { code?: string | null } | null | undefined): boolean {
  return error?.code === CHANGED_ELSEWHERE_SQLSTATE;
}
