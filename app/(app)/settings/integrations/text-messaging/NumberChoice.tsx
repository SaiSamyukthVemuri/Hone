"use client";

import { useState, type ReactNode } from "react";
import { StatusPill } from "@/components/ui/status-pill";
import { useNoteProgress } from "./SetupSteps";

const OPTIONS = [
  {
    value: "shared",
    title: "Use Hone's shared number",
    recommended: true,
    detail: "The simplest way to start. There is no number to choose or verify, and each text names your studio.",
  },
  {
    value: "own",
    title: "Choose your own number",
    recommended: false,
    detail: "A local Canadian number that only your studio uses. You pick it, then verify your own mobile.",
  },
] as const;

type Choice = (typeof OPTIONS)[number]["value"];

export function NumberChoice({ shared, own }: { shared: ReactNode; own: ReactNode }) {
  const [choice, setChoice] = useState<Choice>("shared");
  const note = useNoteProgress();
  return (
    <>
      <fieldset data-testid="number-choice" className="flex flex-col gap-3 rounded-lg border border-line p-5">
        <legend className="sr-only">How your texts are sent</legend>
        <h3 aria-hidden="true" className="text-sm font-semibold">How your texts are sent</h3>
        {OPTIONS.map((o) => (
          <label
            key={o.value}
            className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-md border border-line p-3 text-sm has-[:checked]:border-current has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus-ring"
          >
            <input
              type="radio"
              name="numberChoice"
              value={o.value}
              checked={choice === o.value}
              onChange={() => {
                setChoice(o.value);
                note({ path: o.value, openStep: null });
              }}
              className="mt-0.5 size-4 shrink-0"
            />
            <span className="flex flex-col gap-1">
              <span className="flex flex-wrap items-center gap-2 font-medium">
                {o.title}
                {o.recommended ? <StatusPill tone="success">Recommended</StatusPill> : null}
              </span>
              <span className="text-fg-muted">{o.detail}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {choice === "shared" ? shared : own}
    </>
  );
}
