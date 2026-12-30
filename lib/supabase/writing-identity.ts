import "server-only";

import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { studioSwitchedMessage } from "@/lib/studio/page-studio";
import {
  getCurrentPractitionerWithStudio,
  type PractitionerWithStudio,
} from "@/lib/supabase/queries";

export type WritingIdentity =
  | { ok: true; value: PractitionerWithStudio }
  | { ok: false; code: "rejected" | "unauthenticated"; error: string };

export const IDENTITY_REFUSED_NO_MEMBERSHIP =
  "Your access to this studio has changed, so nothing was saved. Sign in " +
  "again, or ask the studio owner to restore your access.";

export const IDENTITY_REFUSED_CHOOSE_STUDIO =
  "Choose which studio you are working in before saving. Nothing was saved.";

export const IDENTITY_NOT_SIGNED_IN = "Sign in first.";

export async function resolveWritingIdentity(): Promise<WritingIdentity> {
  try {
    const value = await getCurrentPractitionerWithStudio();
    if (!value) {
      return {
        ok: false,
        code: "unauthenticated",
        error: IDENTITY_NOT_SIGNED_IN,
      };
    }
    return { ok: true, value };
  } catch (cause) {
    return refusedWritingIdentity(cause);
  }
}

export function refusedWritingIdentity(cause: unknown): Extract<WritingIdentity, { ok: false }> {
  if (cause instanceof IdentityRefusalError && cause.kind === "studio-switched") {
    return { ok: false, code: "rejected", error: `${studioSwitchedMessage(cause.sessionStudioName)}.` };
  }
  if (cause instanceof IdentityRefusalError) {
    return {
      ok: false,
      code: "rejected",
      error:
        cause.kind === "studio-choice-required"
          ? IDENTITY_REFUSED_CHOOSE_STUDIO
          : IDENTITY_REFUSED_NO_MEMBERSHIP,
    };
  }
  throw cause;
}
