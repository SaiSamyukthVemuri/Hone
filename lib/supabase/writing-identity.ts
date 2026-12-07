import "server-only";

import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import {
  getCurrentPractitionerWithStudio,
  type PractitionerWithStudio,
} from "@/lib/supabase/queries";

export type WritingIdentity =
  | { ok: true; value: PractitionerWithStudio }
  /**
   * DEFINITIVE. Nothing was written and a retry cannot change that, so the
   * caller must release the retry key and unfreeze its controls.
   *
   * `unauthenticated` is definitive in the same way and kept SEPARATE because
   * the callers already distinguish it and their tests drive it. A regression
   * is what put it here: replacing the local `identity()` wrapper dropped its
   * `if (!who) return null` branch, and the action crashed on
   * `who.value.studio` instead of refusing. The wrapper's contract allowed a
   * falsy identity even though production redirects or throws first, so the
   * branch is preserved rather than argued away.
   */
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
}
