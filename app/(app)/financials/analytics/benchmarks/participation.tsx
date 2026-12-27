"use client";

import { useActionState } from "react";
import { changeBenchmarkParticipation } from "./actions";

type Props = { studioId: string; studioName: string; enabled: boolean; joined: boolean; revision: number };

export function Participation({ studioId, studioName, enabled, joined, revision }: Props) {
  const save = changeBenchmarkParticipation.bind(null, studioId, revision);
  const [message, action, pending] = useActionState(save, "");
  return (
    <section className="max-w-4xl space-y-3 rounded-xl border border-line bg-surface p-5 text-sm text-fg">
      <h2 className="text-base font-semibold">Network participation</h2>
      <p role="status">{studioName} {joined ? "has opted in." : "is not sharing appointment outcomes."}</p>
      {!enabled && <p>Network comparisons and new enrollments are paused.</p>}
      {(enabled || joined) && (
        <form action={action} className="max-w-2xl space-y-4">
          <input type="hidden" name="decision" value={joined ? "leave" : "join"} />
          <p>Hone uses appointment outcomes and distinct client counts to calculate monthly rates. Other participating owners see rounded network medians only. They cannot see studio names, client records or individual studio rates.</p>
          {joined ? (
            <p>Opting out stops future contributions and network access. If this studio contributed to the current comparison, Hone withdraws it for everyone. Previously viewed results cannot be recalled.</p>
          ) : (
            <>
              <p>Participation starts with the next full calendar month. A comparison needs at least 20 eligible studios. You can opt out here at any time.</p>
              <label className="flex min-h-11 cursor-pointer items-center gap-3">
                <input name="agree" value="v1" type="checkbox" required disabled={pending} className="size-5 shrink-0 accent-black" />
                I authorize Hone to include this studio in the monthly comparison.
              </label>
            </>
          )}
          {message && <p role="alert">{message}</p>}
          <button type="submit" disabled={pending} className="min-h-11 rounded-lg bg-fg px-4 py-2 font-semibold text-surface disabled:opacity-60">
            {pending ? "Saving…" : joined ? "Opt out of benchmarks" : "Opt in to benchmarks"}
          </button>
        </form>
      )}
    </section>
  );
}
