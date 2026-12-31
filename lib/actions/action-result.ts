import { absorbUnconfirmedResponse, isServerActionTransportFailure } from "@/lib/reliability/server-action-transport";

export type ActionResult = { ok: true } | { ok: false; error: string };

export const ACTION_OK: ActionResult = { ok: true };

export function actionFailed(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

export type DataResult<T> = { ok: true; data: T } | { ok: false; error: string };

export const GENERIC_SAVE_FAILURE = "Could not save. Check your connection and try again. If it keeps happening, contact support.";
export const LOST_REQUEST_FAILURE = "Could not reach Hone, so this may not have saved. Check your connection, then check the page before trying again.";

export function actionFailureMessage(err: unknown, fallback: string = GENERIC_SAVE_FAILURE): string {
  return isServerActionTransportFailure(err) ? LOST_REQUEST_FAILURE : fallback;
}

export function isActionFailure(result: unknown): result is { ok: false; error: string } {
  return typeof result === "object" && result !== null && (result as { ok?: unknown }).ok === false && typeof (result as { error?: unknown }).error === "string";
}

export function lostResponse(message: string) {
  return (error: unknown) => {
    absorbUnconfirmedResponse(error);
    return actionFailed(message);
  };
}
