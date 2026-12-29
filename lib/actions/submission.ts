import "server-only";
import { isDeepStrictEqual } from "node:util";
import { stableUuidV8 } from "@/lib/db/stable-uuid";

export function submissionId(form: FormData, operation: string, studioId: string, actorId: string): string | undefined {
  const nonce = form.get("submission_id");
  if (typeof nonce !== "string" || !nonce) return undefined;
  return stableUuidV8("submission", operation, studioId, actorId, nonce);
}

export const SUBMISSION_CONFLICT = {
  ok: false,
  error: "This submission was already used for different details. Refresh to check the saved record.",
} as const;

export function matchesSubmission(saved: Record<string, unknown>, submitted: Record<string, unknown>): boolean {
  return Object.entries(submitted).every(([key, value]) => isDeepStrictEqual(saved[key], value));
}
