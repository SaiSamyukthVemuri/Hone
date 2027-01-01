"use client";

import { useActionState, useState } from "react";
import { POLICY_ACCEPTED } from "@/lib/legal/policy-acceptance";
import { acceptChosenInvitationAction, acceptInvitationAction } from "./actions";

export function AcceptForm({
  studioName,
  role,
  studio,
  invitationId,
}: {
  studioName: string;
  role: string;
  studio?: string;
  invitationId?: string;
}) {
  const [state, formAction, pending] = useActionState(
    invitationId ? acceptChosenInvitationAction : acceptInvitationAction,
    null,
  );
  const [agreed, setAgreed] = useState(false);

  return (
    <form action={formAction} className="mt-6 flex flex-col gap-4">
      {studio && <input type="hidden" name="studio" value={studio} />}
      {invitationId && <input type="hidden" name="invitation_id" value={invitationId} />}
      <label className="flex items-start gap-3 text-sm text-neutral-700 dark:text-neutral-200">
        <input
          type="checkbox"
          name="consent"
          value={POLICY_ACCEPTED}
          checked={agreed}
          onChange={(e) => setAgreed(e.target.checked)}
          className="mt-0.5 h-4 w-4 accent-neutral-900 dark:accent-white"
        />
        <span>
          I agree to the current{" "}
          <a href="/terms" className="underline" target="_blank" rel="noreferrer">
            Terms of Service
          </a>{" "}
          and{" "}
          <a
            href="/privacy"
            className="underline"
            target="_blank"
            rel="noreferrer"
          >
            Privacy Policy
          </a>
          .
        </span>
      </label>

      {role !== "owner" && <p className="text-sm text-neutral-600 dark:text-neutral-300">You agree for your own account only. This does not change the studio&rsquo;s agreement with Hone or what the studio pays.</p>}

      {state?.error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {state.error}
        </p>
      )}

      <button
        type="submit"
        disabled={!agreed || pending}
        className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
      >
        {pending ? "Joining…" : `Join ${studioName} as ${role}`}
      </button>
    </form>
  );
}
