"use client";

import { useEffect, useRef, useState, type Ref } from "react";
import { CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import {
  ANSWER_PROBLEM_COPY,
  DECLINE_ANSWER_MAX,
  NO_TIMES_WORK_LABELS,
  NO_TIMES_WORK_NOTICE,
  validateNoTimesWork,
  type NoTimesWorkAnswers,
  type NoTimesWorkValidation,
} from "@/lib/waitlist/decline-responses";

const NOTICE_ID = "no-times-notice";

export function NoTimesWorkForm({
  pending,
  onSubmit,
  onNoLongerNeed,
}: {
  pending: boolean;
  onSubmit: (answers: NoTimesWorkAnswers) => void;
  onNoLongerNeed: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState("");
  const [better, setBetter] = useState("");
  const [shown, setShown] = useState<Extract<NoTimesWorkValidation, { ok: false }>["problems"]>({});
  const openRef = useRef<HTMLButtonElement>(null);
  const whyRef = useRef<HTMLTextAreaElement>(null);
  const betterRef = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(false);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    (open ? whyRef.current : openRef.current)?.focus();
  }, [open]);

  function submit() {
    const v = validateNoTimesWork({ why, better });
    if (v.ok) {
      setShown({});
      onSubmit(v.answers);
    } else {
      setShown(v.problems);
      (v.problems.why ? whyRef.current : betterRef.current)?.focus();
    }
  }

  const field = (id: "why" | "better", label: string, value: string, set: (v: string) => void, ref: Ref<HTMLTextAreaElement>) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`no-times-${id}`} className="text-sm text-[#0A0A0A]">
        {label}
      </label>
      <textarea
        ref={ref}
        id={`no-times-${id}`}
        name={id}
        required
        aria-required="true"
        aria-invalid={shown[id] ? "true" : undefined}
        aria-describedby={shown[id] ? `${NOTICE_ID} no-times-${id}-error` : NOTICE_ID}
        maxLength={DECLINE_ANSWER_MAX}
        autoComplete="off"
        spellCheck={false}
        rows={3}
        value={value}
        onChange={(e) => {
          set(e.target.value);
          // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the binding omits this key from rest
          if (shown[id]) setShown(({ [id]: _cleared, ...rest }) => rest);
        }}
        disabled={pending}
        className={`${FOCUS_RING} w-full border border-[#0A0A0A] px-3 py-2 text-sm disabled:opacity-60`}
      />
      {shown[id] ? (
        <p id={`no-times-${id}-error`} role="alert" className="text-sm text-[#8A1C1C]">
          {ANSWER_PROBLEM_COPY[shown[id] as keyof typeof ANSWER_PROBLEM_COPY]}
        </p>
      ) : null}
    </div>
  );

  const noLongerNeed = (
    <button
      type="button"
      onClick={onNoLongerNeed}
      disabled={pending}
      className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full px-4 text-sm text-[#6B6B6B] underline disabled:opacity-60`}
    >
      {NO_TIMES_WORK_LABELS.noLongerNeed}
    </button>
  );

  if (!open) {
    return (
      <div className="flex flex-col gap-3" data-testid="no-times-work-form">
        <button
          ref={openRef}
          type="button"
          onClick={() => setOpen(true)}
          disabled={pending}
          className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full border border-[#0A0A0A] px-4 text-sm text-[#0A0A0A] disabled:opacity-60`}
        >
          None of these times work
        </button>
        {noLongerNeed}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="no-times-work-form">
      <p id={NOTICE_ID} className="text-sm text-[#6B6B6B]" data-testid="no-times-notice">
        {NO_TIMES_WORK_NOTICE}
      </p>
      {field("why", NO_TIMES_WORK_LABELS.why, why, setWhy, whyRef)}
      {field("better", NO_TIMES_WORK_LABELS.better, better, setBetter, betterRef)}
      <button
        type="button"
        onClick={submit}
        disabled={pending}
        className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full border border-[#0A0A0A] px-4 text-sm text-[#0A0A0A] disabled:opacity-60`}
      >
        {pending ? "Working…" : "Send response"}
      </button>
      <button
        type="button"
        onClick={() => setOpen(false)}
        disabled={pending}
        className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full px-4 text-sm text-[#6B6B6B] underline disabled:opacity-60`}
      >
        Back
      </button>
    </div>
  );
}
