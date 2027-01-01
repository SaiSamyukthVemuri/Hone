"use client";

import { useActionState, useState } from "react";
import { POLICY_ACCEPTED } from "@/lib/legal/policy-acceptance";
import type { InvitationChoice } from "@/lib/auth/invitation-choices";
import { acceptChosenInvitationAction } from "./actions";

export function ChooseInvitationForm({ choices }: { choices: InvitationChoice[] }) {
  const [state, formAction, pending] = useActionState(acceptChosenInvitationAction, null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const selected = choices.find((c) => c.id === chosen) ?? null;

  return (
    <form action={formAction} className="mt-6 flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium text-neutral-900 dark:text-neutral-100">
          Choose the studio to join
        </legend>
        {choices.map((c) => (
          <label
            key={c.id}
            className="flex min-h-[44px] items-center gap-3 rounded-md border border-neutral-200 px-3 py-2 text-sm text-neutral-700 dark:border-neutral-800 dark:text-neutral-200"
          >
            <input
              type="radio"
              name="invitation_id"
              value={c.id}
              checked={chosen === c.id}
              onChange={() => setChosen(c.id)}
              className="h-4 w-4 accent-neutral-900 dark:accent-white"
            />
            <span>
              <strong className="text-neutral-900 dark:text-neutral-100">{c.studioName}</strong> as {c.role}
            </span>
          </label>
        ))}
      </fieldset>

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
          <a href="/privacy" className="underline" target="_blank" rel="noreferrer">
            Privacy Policy
          </a>
          .
        </span>
      </label>

      {selected && selected.role !== "owner" && <p className="text-sm text-neutral-600 dark:text-neutral-300">You agree for your own account only. This does not change the studio&rsquo;s agreement with Hone or what the studio pays.</p>}

      {state?.error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {state.error}
        </p>
      )}

      <button
        type="submit"
        disabled={!agreed || !selected || pending}
        className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
      >
        {pending ? "Joining…" : selected ? `Join ${selected.studioName} as ${selected.role}` : "Choose a studio to join"}
      </button>
    </form>
  );
}
