"use client";

import { useMemo, useState, useTransition } from "react";
import type { Question, Step } from "@/lib/intake/questions";
import { MAX_PROMPT_LENGTH, MAX_STUDIO_QUESTIONS, type StudioQuestion } from "@/lib/intake/studio-questions";
import {
  FIXED_SECTION_REASON, MOVABLE_SECTIONS, SECTION_STEP, STANDARD_QUESTION_POLICY, STUDIO_QUESTION_SECTIONS, allows, buildIntakeForm,
  type FormItem, type SectionKey, type StandardItem,
} from "@/lib/intake/intake-form";
import { definitionOf, isStudioItem, restoreDefaults, type EditableForm } from "@/lib/intake/intake-form-edit";
import { publishIntakeForm } from "./actions";
import { moveQuestion } from "./move";
import { IntakePreview } from "./preview";

const MOVES = [
  { offset: -1, label: "up", glyph: "↑" },
  { offset: 1, label: "down", glyph: "↓" },
] as const;
const PREVIEW_VERSION = "form_00000000-0000-4000-8000-000000000000";
const button = "min-h-11 rounded-md border px-4 transition-transform duration-150 ease-out active:scale-[0.97] disabled:opacity-50";
const input = "block min-h-11 w-full rounded-md border bg-transparent px-3 text-base font-normal disabled:opacity-50";

type Props = {
  base: ReadonlyArray<Step>;
  baseVersion: string;
  initial: EditableForm;
  version: number;
  customizable: boolean;
};

export function IntakeFormEditor({ base, baseVersion, initial, version: initialVersion, customizable }: Props) {
  const [form, setForm] = useState(initial);
  const [version, setVersion] = useState(initialVersion);
  const [status, setStatus] = useState("");
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [pending, startTransition] = useTransition();

  const baseQuestion = useMemo(() => new Map<string, Question>(base.flatMap(s => s.questions.map(q => [q.key, q] as const))), [base]);
  const studioCount = STUDIO_QUESTION_SECTIONS.reduce((n, s) => n + form.questions[s].filter(isStudioItem).length, 0);
  const previewSteps = useMemo(
    () => buildIntakeForm(definitionOf(form, baseVersion, PREVIEW_VERSION, base), base),
    [form, baseVersion, base],
  );

  function edit(next: EditableForm) {
    setForm(next);
    setStatus("Unpublished changes");
  }
  function editSection(section: SectionKey, items: FormItem[]) {
    edit({ ...form, questions: { ...form.questions, [section]: items } });
  }
  function update(section: SectionKey, key: string, change: Partial<StandardItem> | Partial<StudioQuestion>) {
    editSection(section, form.questions[section].map(item => item.key === key ? { ...item, ...change } as FormItem : item));
  }

  function publish(next: EditableForm, action: "publish" | "restore_defaults") {
    setStatus("");
    setConfirmRestore(false);
    startTransition(async () => {
      try {
        const result = await publishIntakeForm(next, version, action);
        if (result.version !== undefined) {
          setForm(next);
          setVersion(result.version);
          setStatus(action === "publish" ? "Published for new intakes." : "Defaults restored for new intakes.");
        } else {
          setStatus(result.error);
        }
      } catch {
        setStatus("Couldn’t confirm the change. Refresh to check the form.");
      }
    });
  }

  const sectionsShown = form.section_order.filter(s => customizable || s === "treatment");

  return (
    <form onSubmit={event => { event.preventDefault(); publish(form, "publish"); }} className="flex flex-col gap-6">
      <fieldset disabled={pending} className="flex min-w-0 flex-col gap-4">
        <legend className="sr-only">Intake form</legend>
        <p data-testid="intake-editor-help" className="text-sm leading-relaxed text-neutral-500">
          {customizable
            ? "Changes apply to intakes you send after publishing. Sent intakes keep their questions."
            : "Your questions are added to Treatment goals and history. Sent intakes keep their wording."}
        </p>
        {sectionsShown.map(section => {
          const step = base.find(s => s.id === SECTION_STEP[section])!;
          const items = form.questions[section];
          const at = form.section_order.indexOf(section);
          const movable = customizable && MOVABLE_SECTIONS.includes(section);
          const fixed = customizable ? FIXED_SECTION_REASON[section] : undefined;
          return (
            <section key={section} data-testid={`intake-section-${section}`} aria-label={step.title}
              className="flex flex-col gap-3 rounded-xl border border-neutral-200 p-4 sm:p-5 dark:border-neutral-800">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                  <h3 className="font-medium">{step.title}</h3>
                  {fixed && <p className="text-xs text-neutral-500">{fixed}</p>}
                </div>
                {movable && (
                  <div className="flex shrink-0 gap-1">
                    {MOVES.map(move => {
                      const to = form.section_order[at + move.offset];
                      return (
                        <button key={move.label} type="button" aria-label={`Move ${step.shortLabel} section ${move.label}`}
                          disabled={!to || !MOVABLE_SECTIONS.includes(to)}
                          onClick={() => edit({ ...form, section_order: moveQuestion(form.section_order, at, move.offset) })}
                          className="size-11 rounded-md border transition-transform duration-150 ease-out active:scale-[0.97] disabled:opacity-40">
                          {move.glyph}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <ul className="flex flex-col">
                {items.map((item, i) => {
                  const moves = (
                    <div className="ml-auto flex items-center gap-1">
                      {MOVES.map(move => (
                        <button key={move.label} type="button" aria-label={`Move ${labelOf(item)} ${move.label}`}
                          disabled={!items[i + move.offset] || (!customizable && !isStudioItem(items[i + move.offset]!))}
                          onClick={() => editSection(section, moveQuestion(items, i, move.offset))}
                          className="size-11 rounded-md border transition-transform duration-150 ease-out active:scale-[0.97] disabled:opacity-40">
                          {move.glyph}
                        </button>
                      ))}
                    </div>
                  );
                  if (isStudioItem(item)) {
                    return (
                      <li key={item.key} data-testid={`intake-question-${item.key}`} className="flex flex-col gap-3 border-t border-neutral-200 py-4 dark:border-neutral-800">
                        <label className="text-sm font-medium">
                          Your question
                          <input className={`mt-2 ${input}`} placeholder="What would make your visit more comfortable?"
                            required maxLength={MAX_PROMPT_LENGTH} value={item.label} onChange={e => update(section, item.key, { label: e.target.value })} />
                        </label>
                        <div className="flex flex-wrap items-center gap-3 text-sm">
                          <select aria-label="Answer type" className="min-h-11 rounded-md border bg-transparent px-3"
                            value={item.type} onChange={e => update(section, item.key, { type: e.target.value as StudioQuestion["type"] })}>
                            <option value="short_text">Short answer</option>
                            <option value="long_text">Long answer</option>
                            <option value="yes_no">Yes or no</option>
                          </select>
                          <label className="flex min-h-11 items-center gap-2">
                            <input className="size-4 accent-neutral-900" type="checkbox" checked={item.required}
                              onChange={e => update(section, item.key, { required: e.target.checked })} />
                            Required
                          </label>
                          <button className="min-h-11 underline underline-offset-4" type="button" aria-label={`Remove ${labelOf(item)}`}
                            onClick={() => editSection(section, items.filter(other => other.key !== item.key))}>Remove</button>
                          {moves}
                        </div>
                      </li>
                    );
                  }
                  const question = baseQuestion.get(item.key)!;
                  const policy = STANDARD_QUESTION_POLICY[item.key];
                  const locked = policy && "locked" in policy ? policy.locked : null;
                  if (!customizable) return null;
                  return (
                    <li key={item.key} data-testid={`intake-question-${item.key}`}
                      className="flex flex-col gap-2 border-t border-neutral-200 py-4 first:border-t-0 dark:border-neutral-800">
                      {allows(item.key, "label") ? (
                        <label className="text-sm font-medium">
                          <span className="text-xs font-normal text-neutral-500">Standard question</span>
                          <input className={`mt-1 ${input}`} aria-label={`Wording for ${question.label}`} disabled={item.hidden}
                            required maxLength={MAX_PROMPT_LENGTH} value={item.label ?? question.label}
                            onChange={e => update(section, item.key, { label: e.target.value === question.label ? undefined : e.target.value })} />
                        </label>
                      ) : (
                        <p className="text-sm font-medium">{question.label}</p>
                      )}
                      {locked ? (
                        <p data-testid={`intake-lock-${item.key}`} className="text-xs text-neutral-600 dark:text-neutral-400">
                          <span className="font-medium text-neutral-800 dark:text-neutral-200">Locked</span>{" · "}{locked}
                        </p>
                      ) : (
                        <div className="flex flex-wrap items-center gap-3 text-sm">
                          {allows(item.key, "hide") && (
                            <label className="flex min-h-11 items-center gap-2">
                              <input className="size-4 accent-neutral-900" type="checkbox" checked={item.hidden === true}
                                onChange={e => update(section, item.key, { hidden: e.target.checked ? true : undefined })} />
                              Hide
                            </label>
                          )}
                          {allows(item.key, "required") && (
                            <label className="flex min-h-11 items-center gap-2">
                              <input className="size-4 accent-neutral-900" type="checkbox" disabled={item.hidden}
                                checked={item.required ?? question.required === true}
                                onChange={e => update(section, item.key, { required: e.target.checked === (question.required === true) ? undefined : e.target.checked })} />
                              Required
                            </label>
                          )}
                          {allows(item.key, "move") && moves}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {(customizable || section === "treatment") && STUDIO_QUESTION_SECTIONS.includes(section) && (
                <button type="button" className={`self-start text-sm ${button}`} disabled={studioCount >= MAX_STUDIO_QUESTIONS}
                  onClick={() => editSection(section, [...items, { key: "studio_" + crypto.randomUUID(), label: "", type: "short_text", required: false }])}>
                  + Add question
                </button>
              )}
            </section>
          );
        })}
        <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-neutral-200 bg-white py-3 text-sm dark:border-neutral-800 dark:bg-neutral-950">
          <button className="min-h-11 rounded-md bg-neutral-950 px-4 font-medium text-white transition-transform duration-150 ease-out active:scale-[0.97] dark:bg-white dark:text-neutral-950" type="submit">
            {pending ? "Publishing…" : "Publish"}
          </button>
          <button type="button" className={button} aria-expanded={showPreview} onClick={() => setShowPreview(v => !v)}>
            {showPreview ? "Hide preview" : "Preview"}
          </button>
          {customizable && !confirmRestore && (
            <button type="button" className={button} onClick={() => setConfirmRestore(true)}>Restore defaults</button>
          )}
          <span role="status" className="min-w-0">{status}</span>
        </div>
        {confirmRestore && (
          <div role="alertdialog" aria-labelledby="restore-title" className="flex flex-col gap-3 rounded-xl border border-neutral-300 p-4 text-sm dark:border-neutral-700">
            <p id="restore-title">Restore standard wording, order and visibility? Your own questions stay.</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" className={button} onClick={() => publish(restoreDefaults(form, base), "restore_defaults")}>Restore and publish</button>
              <button type="button" className={button} onClick={() => setConfirmRestore(false)}>Cancel</button>
            </div>
          </div>
        )}
      </fieldset>
      {showPreview && (
        <div data-testid="intake-draft-preview" className="flex flex-col gap-3">
          <p className="text-sm text-neutral-500">How new clients will see the form with these changes.</p>
          {previewSteps
            ? <IntakePreview steps={previewSteps} />
            : <p role="alert" className="text-sm">Give each question wording to see the preview.</p>}
        </div>
      )}
    </form>
  );

  function labelOf(item: FormItem): string {
    if (isStudioItem(item)) return item.label.trim() || "new question";
    return item.label ?? baseQuestion.get(item.key)?.label ?? "question";
  }
}
