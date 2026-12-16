"use client";

import { useState, useTransition } from "react";
import { MAX_PROMPT_LENGTH, MAX_STUDIO_QUESTIONS, type StudioQuestion } from "@/lib/intake/studio-questions";
import { saveStudioQuestions } from "./actions";
import { moveQuestion } from "./move";

const MOVES = [
  { offset: -1, label: "up", glyph: "\u2191" },
  { offset: 1, label: "down", glyph: "\u2193" },
] as const;

export function StudioQuestions({ initial, version }: { initial: StudioQuestion[]; version: string | null }) {
  const [questions, setQuestions] = useState(initial);
  const [revision, setRevision] = useState(version);
  const [status, setStatus] = useState("");
  const [pending, startTransition] = useTransition();

  function edit(next: StudioQuestion[]) {
    setQuestions(next);
    setStatus("Unsaved changes");
  }

  function update(key: string, change: Partial<StudioQuestion>) {
    edit(questions.map(q => q.key === key ? { ...q, ...change } : q));
  }

  function save() {
    setStatus("");
    startTransition(async () => {
      try {
        const result = await saveStudioQuestions(questions, revision);
        if (result.revision) {
          setRevision(result.revision);
          setStatus("Saved for new intakes.");
        } else {
          setStatus(result.error ?? "Couldn’t save. Please try again.");
        }
      } catch {
        setStatus("Couldn’t confirm the save. Refresh to check your questions.");
      }
    });
  }

  return (
    <form onSubmit={event => { event.preventDefault(); save(); }} className="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
      <fieldset disabled={pending} className="flex min-w-0 flex-col gap-4">
        <legend className="mb-1 font-medium">Studio questions</legend>
        <p className="text-sm leading-relaxed text-neutral-500">
          Add up to {MAX_STUDIO_QUESTIONS} questions to Treatment goals and history. Saving creates a new version for new intakes.
          Intakes already sent keep the questions and wording they were sent with.
        </p>
        {questions.map((q, i) => (
          <div key={q.key} className="flex flex-col gap-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <label className="text-sm font-medium">
              Question {i + 1}
              <input className="mt-2 block min-h-11 w-full rounded-md border bg-transparent px-3 text-base font-normal"
                placeholder="What would make your visit more comfortable?"
                required maxLength={MAX_PROMPT_LENGTH} value={q.label} onChange={e => update(q.key, { label: e.target.value })} />
            </label>
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <select aria-label={`Answer type for question ${i + 1}`} className="min-h-11 rounded-md border bg-transparent px-3"
                value={q.type} onChange={e => update(q.key, { type: e.target.value as StudioQuestion["type"] })}>
                <option value="short_text">Short answer</option>
                <option value="long_text">Long answer</option>
                <option value="yes_no">Yes or no</option>
              </select>
              <label className="flex min-h-11 items-center gap-2">
                <input className="size-4 accent-neutral-900" type="checkbox" checked={q.required} onChange={e => update(q.key, { required: e.target.checked })} />
                Required
              </label>
              <div className="ml-auto flex items-center gap-1">
                {MOVES.map(move => (
                  <button key={move.label} type="button" aria-label={`Move question ${i + 1} ${move.label}`} title={`Move ${move.label}`}
                    disabled={i + move.offset < 0 || i + move.offset >= questions.length}
                    onClick={() => edit(moveQuestion(questions, i, move.offset))}
                    className="size-11 rounded-md border border-line-strong hover:bg-surface-sunken active:scale-[0.97] transition-transform duration-150 ease-out disabled:opacity-40">
                    {move.glyph}
                  </button>
                ))}
              </div>
              <button className="min-h-11 underline underline-offset-4" type="button" aria-label={`Remove question ${i + 1}`}
                onClick={() => edit(questions.filter(item => item.key !== q.key))}>Remove</button>
            </div>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <button type="button" className="min-h-11 rounded-md border px-4 disabled:opacity-50" disabled={questions.length >= MAX_STUDIO_QUESTIONS}
            onClick={() => edit([...questions, { key: "studio_" + crypto.randomUUID(), label: "", type: "short_text", required: false }])}>
            + Add question
          </button>
          <button className="min-h-11 rounded-md bg-neutral-950 px-4 font-medium text-white dark:bg-white dark:text-neutral-950" type="submit">
            {pending ? "Saving…" : "Save questions"}
          </button>
          <span role="status">{status}</span>
        </div>
      </fieldset>
    </form>
  );
}
