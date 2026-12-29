import "server-only";
import { isDeepStrictEqual } from "node:util";
import { stableUuidV8 } from "@/lib/db/stable-uuid";

export function submissionId(form: FormData, operation: string, studioId: string, actorId: string): string | undefined {
  const keys = form.getAll("submission_id");
  const nonce = keys[0];
  if (keys.length !== 1 || typeof nonce !== "string" || !nonce.trim()) return undefined;
  return stableUuidV8("submission", operation, studioId, actorId, nonce);
}

export const SUBMISSION_REQUIRED = {
  ok: false,
  error: "This form is out of date. Copy your changes, refresh the page, and check for a saved record before submitting again.",
} as const;

export const SUBMISSION_CONFLICT = {
  ok: false,
  error: "This submission was already used for different details. Refresh to check the saved record.",
} as const;

export function matchesSubmission(saved: Record<string, unknown>, submitted: Record<string, unknown>): boolean {
  return Object.entries(submitted).every(([key, value]) => isDeepStrictEqual(saved[key], value));
}
