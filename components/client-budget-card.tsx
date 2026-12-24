"use client";

import { useActionState, useRef, useState } from "react";
import { latestDraft, type DraftActions } from "@/lib/note-drafts/draft-registry";
import { useNoteDraft } from "@/lib/note-drafts/use-note-draft";
import { NoteDraftStatus, NoteDraftsUnavailableNotice } from "@/components/note-draft-status";
import { DRAFT_COPY, type NoteDraftFields, type NoteDraftKey, type NoteDraftSaveResult, type StoredNoteDraft } from "@/lib/note-drafts/types";
import { unstable_rethrow } from "next/navigation";
import { useFormStatus } from "react-dom";
import { actionFailureMessage } from "@/lib/actions/action-result";
import { ChartLeaveGuard } from "@/components/charting-leave-guard";
import { PROFILE_TEXT_ACTION, ProfileKeyValue } from "@/components/profile-panel";
import {
  CLIENT_BUDGET_LEVELS,
  CLIENT_BUDGET_LEVEL_LABELS,
  MAX_BUDGET_NOTE_LENGTH,
  type ClientBudgetLevel,
} from "@/lib/budget/levels";

export type BudgetCardActionState =
  | { status: "idle" }
  | { status: "saved"; at: number }
  | { status: "error"; message: string };

const INITIAL_STATE: BudgetCardActionState = { status: "idle" };

export function ClientBudgetCardUnavailable({ draft = null }: { draft?: StoredNoteDraft | null }) {
  return (
    <section
      aria-labelledby="client-budget-heading"
      className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4"
    >
      <h2
        id="client-budget-heading"
        className="text-[15px] font-semibold tracking-tight text-fg"
      >
        Budget
      </h2>
      <p role="alert" className="text-sm text-neutral-700 dark:text-neutral-300">
        Budget information could not be loaded. Try again.
      </p>
      <p className="text-xs text-neutral-500">
        Nothing has been changed. Any budget already saved for this client is
        still there. Reload the page to try again.
      </p>
      {draft && (
        <div className="rounded-md border border-neutral-300 p-3 text-xs" data-testid="budget-draft-unavailable">
          <p className="font-medium">{DRAFT_COPY.budgetFound}</p>
          <pre className="whitespace-pre-wrap">{draft.fields.budget_notes ?? ""}</pre>
        </div>
      )}
    </section>
  );
}

// Constraint: React resets the form after every action, and its own onReset does not run then.
const keepTypedText = (form: HTMLFormElement | null) => form?.addEventListener("reset", (event) => event.preventDefault());

export function ClientBudgetCard({
  clientId,
  initial,
  action,
  draft: restored = null,
  draftActions,
  draftsUnavailable = false,
}: {
  draft?: StoredNoteDraft | null;
  draftActions?: DraftActions;
  draftsUnavailable?: boolean;
  clientId: string;
  initial: {
    budgetLevel: ClientBudgetLevel | null;
    budgetNotes: string;
  };
  action: (
    formData: FormData,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
}) {
  const draftKey: NoteDraftKey = { clientId, kind: "budget", target: "current" };
  const [start] = useState(() => (draftActions ? latestDraft(draftKey, restored, draftActions.scope) : null));
  const [level, setLevel] = useState<ClientBudgetLevel | null>(
    (start?.fields.budget_level as ClientBudgetLevel | undefined) ?? initial.budgetLevel,
  );
  const [budgetText, setBudgetText] = useState(start?.fields.budget_notes ?? initial.budgetNotes);
  const [notesInit, setBudgetInit] = useState(budgetText);
  const [notesKey, setNotesKey] = useState(0);
  function resetBudgetText(next: string) {
    setBudgetText(next);
    setBudgetInit(next);
    setNotesKey((k) => k + 1);
  }
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(start !== null);
  const committed = useRef<{ level: ClientBudgetLevel | null; notes: string }>({ level: initial.budgetLevel, notes: initial.budgetNotes });
  function cancelEdit() {
    setYourVersion(null);
    resetBudgetText(committed.current.notes);
    setLevel(committed.current.level);
    setEditing(false);
  }
  const draft = useNoteDraft(draftKey, restored, draftActions ?? { scope: "none", save: async () => ({ status: "error" }), discard: async () => ({ ok: false }) }, Boolean(draftActions), resetAfterDiscard);
  function resetAfterDiscard() {
    setRestoredAt(null);
    resetBudgetText(committed.current.notes);
    setLevel(committed.current.level);
  }
  const locked = busy || draft.opBusy;
  const typed = level !== committed.current.level || budgetText !== committed.current.notes;
  const [restoredAt, setRestoredAt] = useState<string | null>(start && !start.unsaved ? start.savedAt : null);
  const [yourVersion, setYourVersion] = useState<{ level: ClientBudgetLevel | null; notes: string } | null>(null);
  function chooseLevel(next: ClientBudgetLevel | null) {
    setLevel(next);
    touch({ level: next });
  }
  const currentFields = useRef<NoteDraftFields>({ budget_level: level ?? "", budget_notes: budgetText });
  currentFields.current = { budget_level: level ?? "", budget_notes: budgetText };
  function touch(next: { level?: ClientBudgetLevel | null; notes?: string }) {
    if (!draftActions || locked) return;
    setRestoredAt(null);
    const l = next.level !== undefined ? next.level : level;
    draft.change({ budget_level: l ?? "", budget_notes: next.notes ?? budgetText });
  }

  const [state, formAction] = useActionState(
    async (
      _prev: BudgetCardActionState,
      formData: FormData,
    ): Promise<BudgetCardActionState> => {
      try {
        const r = await action(formData);
        if (!r.ok) return { status: "error", message: r.error };
        draft.settle();
        const savedNotes = String(formData.get("budget_notes") ?? "");
        committed.current = { level: (String(formData.get("budget_level") ?? "") || null) as ClientBudgetLevel | null, notes: savedNotes };
        resetBudgetText(savedNotes);
        setEditing(false);
        return { status: "saved", at: Date.now() };
      } catch (error) {
        unstable_rethrow(error);
        return { status: "error", message: actionFailureMessage(error, "The budget did not save. Your text is still here. Check your connection and that you are signed in, then try again.") };
      } finally {
        draft.endOp();
        setBusy(false);
      }
    },
    INITIAL_STATE,
  );

  return (
    <form
      action={formAction}
      ref={keepTypedText}
      onSubmit={() => {
        draft.beginOp();
        setBusy(true);
      }}
      aria-labelledby="client-budget-heading"
      className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4"
    >
      <ChartLeaveGuard dirty={typed && !draftActions} />
      <input type="hidden" name="client_id" value={clientId} />
      <input type="hidden" name="budget_level" value={level ?? ""} />
      <input type="hidden" name="draft_generation" value={draft.generation() ?? ""} />
      {draftsUnavailable && <NoteDraftsUnavailableNotice />}

      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2
            id="client-budget-heading"
            className="text-[15px] font-semibold tracking-tight text-fg"
          >
            Budget
          </h2>
          <p className="text-xs text-neutral-500">
            Practitioner-only · not shown to client
          </p>
        </div>
        {!editing && (
          <button type="button" onClick={() => setEditing(true)} className={PROFILE_TEXT_ACTION} aria-label="Edit budget">
            Edit
          </button>
        )}
      </header>

      {!editing ? (
        <div data-testid="budget-summary" className="flex flex-col gap-2">
          <dl className="flex flex-col gap-2.5">
            <ProfileKeyValue label="Budget">{level ? CLIENT_BUDGET_LEVEL_LABELS[level] : "Not recorded"}</ProfileKeyValue>
          </dl>
          {budgetText.trim() && <p className="whitespace-pre-wrap break-words text-xs text-fg">{budgetText}</p>}
          {state.status === "saved" && <p className="text-xs text-emerald-700 dark:text-emerald-400">Saved.</p>}
        </div>
      ) : (
      <>
      <p className="text-xs text-neutral-500">
        Record financial preferences or limits that can affect how you plan
        treatment. Practitioner-only. Never shown to the client.
      </p>

      <div className="flex flex-col gap-2">
        <div
          role="group"
          aria-label="Budget level"
          className="flex flex-wrap gap-2"
        >
          {CLIENT_BUDGET_LEVELS.map((value) => {
            const selected = level === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={selected}
                disabled={locked}
                onClick={() => chooseLevel(selected ? null : value)}
                className={
                  selected
                    ? "min-h-11 rounded-full border border-neutral-900 bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:border-white dark:bg-white dark:text-neutral-900"
                    : "min-h-11 rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300 dark:hover:bg-neutral-900"
                }
              >
                {CLIENT_BUDGET_LEVEL_LABELS[value]}
              </button>
            );
          })}
        </div>
        {level !== null && (
          <div>
            <button
              type="button"
              disabled={locked}
              onClick={() => chooseLevel(null)}
              className="text-xs text-neutral-500 underline underline-offset-2 hover:text-neutral-900 dark:hover:text-neutral-100"
            >
              Clear budget level
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <label
          htmlFor="client-budget-notes"
          className="text-sm font-medium text-neutral-800 dark:text-neutral-200"
        >
          Budget notes
        </label>
        <textarea
          id="client-budget-notes"
          name="budget_notes"
          key={notesKey}
          readOnly={locked}
          defaultValue={notesInit}
          onChange={(e) => {
            setBudgetText(e.target.value);
            touch({ notes: e.target.value });
          }}
          rows={5}
          maxLength={MAX_BUDGET_NOTE_LENGTH}
          placeholder="Anything that shapes how you plan: preferred spend per visit, saving for a specific area, wants to spread sessions out…"
          className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
        />
      </div>

      {yourVersion !== null && (
        <div className="rounded-md border border-neutral-300 p-2 text-xs" data-testid="budget-draft-your-version">
          <p className="font-medium">Your version (not saved in the draft)</p>
          <p>{yourVersion.level ? CLIENT_BUDGET_LEVEL_LABELS[yourVersion.level] : "No level"}</p>
          <pre className="whitespace-pre-wrap">{yourVersion.notes}</pre>
          <button type="button" onClick={() => setYourVersion(null)} className="min-h-[44px] underline">
            Dismiss
          </button>
        </div>
      )}
      {draftActions && (
        <NoteDraftStatus
          state={draft.state}
          restoredAt={restoredAt}
          onRetry={draft.retry}
          onKeepMine={draft.keepMine}
          onKeepAsNew={draft.keepAsNew}
          discardFailed={draft.discardFailed}
          busy={locked}
          onUseTheirs={() => {
            const t = draft.useTheirs();
            if (t) {
              setYourVersion({ level, notes: budgetText });
              if (t.budget_notes !== undefined) resetBudgetText(t.budget_notes);
              if (t.budget_level !== undefined) {
                setLevel((t.budget_level || null) as ClientBudgetLevel | null);
              }
            }
          }}
          onDiscard={async () => {
            setBusy(true);
            const ok = await draft.discard().finally(() => setBusy(false));
            if (!ok) {
              const cur = currentFields.current;
              if (JSON.stringify(cur) !== JSON.stringify(draft.latest())) draft.change(cur);
              return;
            }
          }}
        />
      )}

      <footer className="flex flex-wrap items-center justify-end gap-3">
        {state.status === "error" && (
          <p role="alert" className="text-xs text-red-700 dark:text-red-400">
            {state.message}
          </p>
        )}
        {state.status === "saved" && (
          <p className="text-xs text-emerald-700 dark:text-emerald-400">
            Saved.
          </p>
        )}
        <button type="button" disabled={locked} onClick={cancelEdit} className="min-h-11 rounded-md px-3 py-2 text-sm font-medium text-fg-muted hover:text-fg">
          Cancel
        </button>
        <SaveButton busy={locked} />
      </footer>
      </>
      )}
    </form>
  );
}

function SaveButton({ busy }: { busy: boolean }) {
  const { pending: submitting } = useFormStatus();
  const pending = submitting || busy;
  return (
    <button
      type="submit"
      disabled={pending}
      className="min-h-11 rounded-md bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
    >
      {pending ? "Saving…" : "Save budget"}
    </button>
  );
}
