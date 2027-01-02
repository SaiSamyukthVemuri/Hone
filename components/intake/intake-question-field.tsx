"use client";

import type { RefCallback } from "react";
import { OnlyOnceStarted } from "@/components/forms/only-once-started";
import { SavedText } from "@/components/forms/saved-text";
import { useEarlyAnswer } from "@/lib/forms/early-answers";
import { studioAnswerLimit } from "@/lib/intake/studio-questions";
import { NONE_VALUE, type Question } from "@/lib/intake/questions";

type FieldProps = {
  noneValue?: string;
  q: Question;
  value: unknown;
  notesValue: unknown;
  onChange: (v: unknown) => void;
  onNotesChange: (v: unknown) => void;
  error?: string;
};

// Constraint: A box can draw a saved answer differently (an old date, line ends). That is no new answer.
function changedSince(box: HTMLInputElement | HTMLTextAreaElement, saved: unknown): boolean {
  const drawn = box.cloneNode() as typeof box;
  drawn.value = typeof saved === "string" ? saved : "";
  return box.value !== drawn.value;
}

export function IntakeQuestionField({
  noneValue = NONE_VALUE,
  q,
  value,
  notesValue,
  onChange,
  onNotesChange,
  error,
}: FieldProps) {
  const showTopLabel = q.type !== "checkbox";
  const early = useEarlyAnswer<HTMLInputElement | HTMLTextAreaElement>((box) => {
    if (changedSince(box, value)) onChange(box.value);
  });
  const earlyNotes = useEarlyAnswer<HTMLTextAreaElement>((box) => {
    if (changedSince(box, notesValue)) onNotesChange(box.value);
  });
  const isGroup = GROUP_TYPES.has(q.type);
  return (
    <div
      data-question={q.key}
      className={`flex scroll-mt-6 flex-col gap-2 rounded-md ${error ? "outline outline-2 outline-offset-4 outline-red-600" : ""}`}
    >
      {showTopLabel && (
        <div className="flex flex-col gap-0.5">
          <label
            id={`${q.key}_label`}
            htmlFor={isGroup ? undefined : q.key}
            className="text-sm font-medium text-neutral-800"
          >
            {q.label}
            {q.required && <span className="ml-1 text-red-600">*</span>}
          </label>
          {q.helpText && (
            <span className="text-xs text-neutral-500">{q.helpText}</span>
          )}
        </div>
      )}

      {renderControl(q, value, onChange, early, error, noneValue)}

      {error && (
        <p id={`${q.key}_error`} className="text-xs text-red-700" role="alert">
          {error}
        </p>
      )}

      {q.followUpNotesPrompt && shouldShowFollowUp(q, value) && (
        <div className="mt-1 flex flex-col gap-1.5 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-3">
          <label
            htmlFor={`${q.key}_notes`}
            className="text-xs font-medium text-neutral-700"
          >
            {q.followUpNotesPrompt}
          </label>
          <SavedText saved={notesValue}>
            <textarea
              ref={earlyNotes}
              id={`${q.key}_notes`}
              value={typeof notesValue === "string" ? notesValue : ""}
              onChange={(e) => onNotesChange(e.target.value)}
              rows={3}
              className="w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm leading-relaxed focus:border-neutral-900 focus:outline-none"
            />
          </SavedText>
        </div>
      )}
    </div>
  );
}

const GROUP_TYPES = new Set<Question["type"]>(["yes_no", "single_select", "multi_select"]);

function groupProps(q: Question, error?: string) {
  return {
    id: q.key,
    role: "group",
    "aria-labelledby": `${q.key}_label`,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? `${q.key}_error` : undefined,
  } as const;
}

function textProps(q: Question, error?: string) {
  return {
    id: q.key,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? `${q.key}_error` : undefined,
  } as const;
}

export function shouldShowFollowUp(q: Question, value: unknown): boolean {
  if (q.type === "yes_no") return value === "yes";
  return false;
}

function renderControl(
  q: Question,
  value: unknown,
  onChange: (v: unknown) => void,
  early: RefCallback<HTMLInputElement | HTMLTextAreaElement>,
  error?: string,
  noneValue: string = NONE_VALUE,
): React.ReactNode {
  const baseInputClass =
    "w-full min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 py-2 text-base leading-normal focus:border-neutral-900 focus:outline-none";

  if (q.type === "short_text") {
    return (
      <input
        ref={early}
        {...textProps(q, error)}
        maxLength={studioAnswerLimit(q)}
        type="text"
        value={typeof value === "string" ? value : ""}
        onChange={(e) => onChange(e.target.value)}
        className={baseInputClass}
        inputMode={q.key === "phone" || q.key === "emergency_contact_phone" ? "tel" : undefined}
        autoComplete={
          q.key === "email"
            ? "email"
            : q.key === "phone"
              ? "tel"
              : q.key === "legal_name"
                ? "name"
                : undefined
        }
      />
    );
  }
  if (q.type === "long_text") {
    return (
      <SavedText saved={value}>
        <textarea
          ref={early}
          {...textProps(q, error)}
          maxLength={studioAnswerLimit(q)}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          rows={4}
          className={`${baseInputClass} leading-relaxed`}
        />
      </SavedText>
    );
  }
  if (q.type === "date") {
    return (
      <input
        ref={early}
        {...textProps(q, error)}
        type="date"
        value={typeof value === "string" ? value : ""}
        onChange={(e) => onChange(e.target.value)}
        className={baseInputClass}
      />
    );
  }
  if (q.type === "yes_no") {
    const sel = value;
    return (
      <div {...groupProps(q, error)} className="flex gap-2">
        {[
          { v: "yes", label: "Yes" },
          { v: "no", label: "No" },
        ].map((opt) => (
          <button
            key={opt.v}
            type="button"
            aria-pressed={sel === opt.v}
            onClick={() => onChange(opt.v)}
            className={`min-h-[44px] flex-1 rounded-md border px-4 py-2 text-sm font-medium ${
              sel === opt.v
                ? "border-neutral-900 bg-neutral-900 text-white"
                : "border-neutral-300 bg-white text-neutral-700"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    );
  }
  if (q.type === "single_select") {
    return (
      <div {...groupProps(q, error)} className="flex flex-col gap-2">
        {(q.options ?? []).map((opt) => {
          const selected = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={selected}
              onClick={() => onChange(opt.value)}
              className={`min-h-[44px] rounded-md border px-4 py-3 text-left text-sm ${
                selected
                  ? "border-neutral-900 bg-neutral-900 text-white"
                  : "border-neutral-300 bg-white text-neutral-700"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    );
  }
  if (q.type === "multi_select") {
    const selected = new Set(
      Array.isArray(value) ? (value as unknown[]).filter((v): v is string => typeof v === "string") : [],
    );
    return (
      <div {...groupProps(q, error)} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {(q.options ?? []).map((opt) => {
          const isSel = selected.has(opt.value);
          const isNone = opt.value === noneValue;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={isSel}
              onClick={() => {
                if (isNone) {
                  onChange(isSel ? [] : [noneValue]);
                  return;
                }
                const next = new Set(selected);
                next.delete(noneValue);
                if (isSel) next.delete(opt.value);
                else next.add(opt.value);
                onChange(Array.from(next));
              }}
              className={`min-h-[44px] rounded-md border px-4 py-3 text-left text-sm ${
                isSel
                  ? "border-neutral-900 bg-neutral-900 text-white"
                  : "border-neutral-300 bg-white text-neutral-700"
              } ${isNone ? "sm:col-span-2" : ""}`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    );
  }
  if (q.type === "checkbox") {
    const checked = value === true;
    const helpId = q.helpText ? `${q.key}_help` : undefined;
    const errorId = error ? `${q.key}_error` : undefined;
    const describedBy = [helpId, errorId].filter(Boolean).join(" ") || undefined;
    return (
      <OnlyOnceStarted>
      <div className="flex flex-col gap-1.5">
        <label className="flex items-start gap-3 rounded-md border border-neutral-300 bg-white px-3 py-3 text-sm leading-relaxed text-neutral-700">
          <input
            id={q.key}
            type="checkbox"
            autoComplete="off"
            checked={checked}
            onChange={(e) => onChange(e.target.checked)}
            aria-required={q.required || undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className="mt-0.5 h-5 w-5 flex-none rounded border-neutral-400"
          />
          <span>
            {q.label}
            {q.required && <span className="ml-1 text-red-600">*</span>}
          </span>
        </label>
        {q.helpText && (
          <span id={helpId} className="text-xs text-neutral-500">
            {q.helpText}
          </span>
        )}
      </div>
      </OnlyOnceStarted>
    );
  }
  return null;
}
