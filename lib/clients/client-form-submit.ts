export type SaveActionResult = { ok: false; error: string } | { ok: true; redirectTo: string } | undefined;

export type SaveOutcome<R> =
  | { kind: "redirect"; redirect: unknown }
  | { kind: "refused"; result: Extract<R, { ok: false }> }
  | { kind: "saved"; redirectTo?: string }
  | { kind: "failed" };

export function isRedirectError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const digest = (error as { digest?: unknown }).digest;
  if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) return true;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && message.startsWith("NEXT_REDIRECT");
}

export async function runClientSave<R extends SaveActionResult>(
  action: (formData: FormData) => Promise<R>,
  formData: FormData,
): Promise<SaveOutcome<R>> {
  try {
    const result = await action(formData);
    if (result && (result as { ok?: boolean }).ok === false) {
      return { kind: "refused", result: result as Extract<R, { ok: false }> };
    }
    if (result && (result as { ok?: boolean }).ok === true) return { kind: "saved", redirectTo: (result as { redirectTo?: string }).redirectTo };
    return { kind: "saved" };
  } catch (error) {
    if (isRedirectError(error)) return { kind: "redirect", redirect: error };
    return { kind: "failed" };
  }
}

export const SAVE_CONFIRM_TIMEOUT_MS = 20_000;
export const SAVE_UNCONFIRMED_MESSAGE =
  "Still saving. If this does not finish, reload the page to check whether your change was saved.";
