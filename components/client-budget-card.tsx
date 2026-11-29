"use client";

// CLIENT BUDGET CONTEXT card.
//
// Renders on the Consultation & Skin/Hair tab as a peer of "Consultation
// notes" and "Skin & hair analysis", but it is explicitly NOT a clinical
// note: it is mutable current context (one row per client, overwritten on
// save), not an append-only dated clinical record.
//
// Bound to updateClientBudgetContextAction via <form action>. The three
// levels are toggle buttons rather than a radio group so a practitioner can
// UNSET a level (press the selected chip again, or use Clear) and return the
// client to "no broad level recorded" — a radio group has no native way back
// to nothing. Each chip is a real <button>, so Tab/Enter/Space work without
// custom key handling, and aria-pressed announces the selection.
//
// The chip and the free text are INDEPENDENT: either can exist without the
// other, and selecting a chip never writes boilerplate into the textarea.
//
// This component is rendered ONLY on the authenticated client profile page
// (app/(app)/clients/[id]/page.tsx) under the "consultation" tab. It must NOT
// be imported by app/book/*, app/portal/*, lib/email/*, lib/sms/*,
// app/intake/*, app/cancel/*, app/reschedule/*, app/api/cron/* or
// app/api/stripe/*.

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { latestDraft, type DraftActions } from "@/lib/note-drafts/draft-registry";
import { useNoteDraft } from "@/lib/note-drafts/use-note-draft";
import { setEditorUnsaved } from "@/lib/note-drafts/unsaved-text";
import { NoteDraftStatus, NoteDraftsUnavailableNotice } from "@/components/note-draft-status";
import { DRAFT_COPY, type NoteDraftFields, type NoteDraftKey, type NoteDraftSaveResult, type StoredNoteDraft } from "@/lib/note-drafts/types";
import { useFormStatus } from "react-dom";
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

// Shown when the budget read FAILED (permission, RLS, network, timeout —
// anything that is not the proven migration-skew condition). It renders no
// textarea, no chips and no Save button, because the whole hazard is a blank
// editable form that a practitioner saves over their real data. Consultation
// notes and Skin & hair analysis are separate cards and stay usable.
export function ClientBudgetCardUnavailable({ draft = null }: { draft?: StoredNoteDraft | null }) {
  return (
    <section
      aria-labelledby="client-budget-heading"
      className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800"
    >
      <h2
        id="client-budget-heading"
        className="text-sm font-medium uppercase tracking-wider text-neutral-500"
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
      {/* A saved draft is never silently invisible: its text is shown read-only (no form, so nothing can be saved over unseen data). */}
      {draft && (
        <div className="rounded-md border border-neutral-300 p-3 text-xs" data-testid="budget-draft-unavailable">
          <p className="font-medium">{DRAFT_COPY.budgetFound}</p>
          <pre className="whitespace-pre-wrap">{draft.fields.budget_notes ?? ""}</pre>
        </div>
      )}
    </section>
  );
}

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
  /** The page could not read the caller's saved drafts: a notice is shown and no draftActions are passed, so no autosave begins. Saving still works. */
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
  // Start from the NEWEST text this tab knows (held after a failed flush, or saved since the page loaded), else the page's stored draft.
  const [start] = useState(() => (draftActions ? latestDraft(draftKey, restored, draftActions.scope) : null));
  const [level, setLevel] = useState<ClientBudgetLevel | null>(
    (start?.fields.budget_level as ClientBudgetLevel | undefined) ?? initial.budgetLevel,
  );
  // HON-130: budget draft. The saved record is written only by the Save button; the same transaction clears the draft.
  const [budgetText, setBudgetText] = useState(start?.fields.budget_notes ?? initial.budgetNotes);
  // Uncontrolled textarea (defaultValue, as before); a reset remounts it with a new key.
  const [notesInit, setBudgetInit] = useState(budgetText);
  const [notesKey, setNotesKey] = useState(0);
  function resetBudgetText(next: string) {
    setBudgetText(next);
    setBudgetInit(next);
    setNotesKey((k) => k + 1);
  }
  // ONE busy flag for the card (Save, Discard): while it is set every control and input is disabled, so the two can never overlap.
  const [busy, setBusy] = useState(false);
  // A confirmed Discard of this key resets the card, whichever mount started it (see subscribeDiscarded).
  const draft = useNoteDraft(draftKey, restored, draftActions ?? { scope: "none", save: async () => ({ status: "error" }), discard: async () => ({ ok: false }) }, Boolean(draftActions), resetAfterDiscard);
  function resetAfterDiscard() {
    setRestoredAt(null);
    resetBudgetText(initial.budgetNotes);
    setLevel(initial.budgetLevel); // a reset is not a typed change: nothing reports it, so it cannot start an autosave
  }
  // Locked by this card's busy flag OR by an operation an earlier mount left out on the key's registry entry (a tab switch mid-Save).
  const locked = busy || draft.opBusy;
  // Typed text no Save has recorded (the Reload in the drafts-unavailable notice asks before throwing it away).
  const unsavedId = useId();
  const hasUnsaved = budgetText.trim() !== initial.budgetNotes.trim() || (level ?? null) !== (initial.budgetLevel ?? null);
  useEffect(() => {
    setEditorUnsaved(unsavedId, hasUnsaved);
    return () => setEditorUnsaved(unsavedId, false);
  }, [unsavedId, hasUnsaved]);
  const [restoredAt, setRestoredAt] = useState<string | null>(start && !start.unsaved ? start.savedAt : null);
  // Use theirs replaces the card with the other window's draft: what the person had typed stays on screen here until they dismiss it.
  const [yourVersion, setYourVersion] = useState<{ level: ClientBudgetLevel | null; notes: string } | null>(null);
  // A chip change is a draft change too, reported from the PRESS handler (never from an effect on `level`): a programmatic reset (a discard, or adopting
  // the other window's level) changes `level` without being a typed change and must never start an autosave that would bring the draft back.
  function chooseLevel(next: ClientBudgetLevel | null) {
    setLevel(next);
    touch({ level: next });
  }
  // The card's CURRENT values, kept fresh every render, for the moment a failed Discard resumes (its closure is older than the typing).
  const currentFields = useRef<NoteDraftFields>({ budget_level: level ?? "", budget_notes: budgetText });
  currentFields.current = { budget_level: level ?? "", budget_notes: budgetText };
  function touch(next: { level?: ClientBudgetLevel | null; notes?: string }) {
    // While the real Save is pending the card is locked (below). An edit that still arrives (a script, an assistive tool) is not taken: it would
    // reach the draft but not the submitted FormData, and the settle that follows a successful Save would then delete it unseen.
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
        draft.settle(); // the save cleared the draft in its own transaction
        // React resets an uncontrolled field to its DEFAULT after a successful form action. The default is the text the card opened with, so the saved
        // text becomes the new default (and the field remounts on it) or the box would snap back to the old text right after "saved".
        resetBudgetText(String(formData.get("budget_notes") ?? ""));
        return { status: "saved", at: Date.now() };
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
      onSubmit={(e) => {
        if (draftsUnavailable) {
          e.preventDefault(); // drafts could not be read: a Save would end a draft nobody could see
          return;
        }
        draft.beginOp();
        setBusy(true);
      }}
      aria-labelledby="client-budget-heading"
      className="flex flex-col gap-4 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800"
    >
      <input type="hidden" name="client_id" value={clientId} />
      {/* The level travels as a hidden field so the chips stay plain
          buttons. An empty string means "no broad level recorded"; the
          server action treats absent and empty identically. */}
      <input type="hidden" name="budget_level" value={level ?? ""} />
      {/* The draft lifecycle this Save ends (same transaction). Empty when autosave is off. */}
      <input type="hidden" name="draft_generation" value={draft.generation() ?? ""} />
      {draftsUnavailable && <NoteDraftsUnavailableNotice />}

      <header className="flex flex-col gap-1">
        <h2
          id="client-budget-heading"
          className="text-sm font-medium uppercase tracking-wider text-neutral-500"
        >
          Budget
        </h2>
        <p className="text-xs text-neutral-500">
          Record financial preferences or limits that can affect how you plan
          treatment. Practitioner-only. Never shown to the client.
        </p>
      </header>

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
                // min-h-11 == 44px: the iPad/phone touch-target floor.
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
                setLevel((t.budget_level || null) as ClientBudgetLevel | null); // adopting the other window's level is not a typed change
              }
            }
          }}
          onDiscard={async () => {
            setBusy(true);
            const ok = await draft.discard().finally(() => setBusy(false));
            if (!ok) {
              // Failed: the card stays exactly as it was and the status says so. Text that reached the form in the one frame before the lock
              // rendered never reached the saver (edits are ignored while a Discard is out): hand the CURRENT values over so they are sent.
              const cur = currentFields.current;
              if (JSON.stringify(cur) !== JSON.stringify(draft.latest())) draft.change(cur);
              return;
            }
            // The reset itself ran when the registry published the confirmed Discard (resetAfterDiscard), for this card and any replacement.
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
        <SaveButton busy={locked} blocked={draftsUnavailable} />
      </footer>
    </form>
  );
}

function SaveButton({ busy, blocked }: { busy: boolean; blocked: boolean }) {
  const { pending: submitting } = useFormStatus();
  const pending = submitting || busy;
  return (
    <button
      type="submit"
      disabled={pending || blocked} // blocked: drafts could not be read
      className="min-h-11 rounded-md bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
    >
      {pending ? "Saving…" : "Save budget"}
    </button>
  );
}
