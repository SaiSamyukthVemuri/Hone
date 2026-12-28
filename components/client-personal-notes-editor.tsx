"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { unstable_rethrow } from "next/navigation";
import { isServerActionTransportFailure } from "@/lib/reliability/server-action-transport";
import { PROFILE_TEXT_ACTION } from "@/components/profile-panel";
import {
  insertBullet,
  bulletEnter,
  bulletBackspace,
} from "@/lib/notes/bullets";

const MAX_NOTE_LENGTH = 20000;

export type PersonalNotesAction = (
  prev: PersonalNotesActionState,
  formData: FormData,
) => Promise<PersonalNotesActionState>;

type Snapshot = { personal_notes: string; private_warnings: string | null };
const INTERRUPTED = "Hone could not confirm this save. Keep this tab open. Check your connection and sign in again in another tab if needed, then check the save.";

export type PersonalNotesActionState =
  | { status: "idle" }
  | { status: "saved"; at: number }
  | { status: "error"; message: string }
  | { status: "uncertain"; message: string; sent: Snapshot; before: Snapshot };

const INITIAL_STATE: PersonalNotesActionState = { status: "idle" };

export function ClientPersonalNotesEditor({
  clientId,
  initial,
  action,
  checkAction,
}: {
  clientId: string;
  initial: {
    personal_notes: string;
    private_warnings: string;
  };
  checkAction: (sent: Snapshot, before: Snapshot) => Promise<"matched" | "unchanged" | "conflict" | "unavailable">;
  action: (formData: FormData) => Promise<
    { ok: true } | { ok: false; error: string }
  >;
}) {
  const [warningsOpen, setWarningsOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [savedNotes, setSavedNotes] = useState<string | null>(null);
  const shownNotes = savedNotes ?? initial.personal_notes;
  const [warningsDraft, setWarningsDraft] = useState<string | null>(null);
  const warningsDraftRef = useRef<string | null>(null);
  function editWarnings(value: string) {
    warningsDraftRef.current = value;
    setWarningsDraft(value);
  }

  const [savedWarnings, setSavedWarnings] = useState<string | null>(null);
  const shownWarnings = savedWarnings ?? initial.private_warnings;
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const [state, formAction, pending] = useActionState(
    async (
      prev: PersonalNotesActionState,
      formData: FormData,
    ): Promise<PersonalNotesActionState> => {
      const draft = warningsDraftRef.current;
      if (!formData.has("private_warnings") && draft !== null) {
        formData.set("private_warnings", draft);
      }
      const checking = prev.status === "uncertain";
      const sent = checking ? prev.sent : {
        personal_notes: String(formData.get("personal_notes") ?? ""),
        private_warnings: formData.has("private_warnings") ? String(formData.get("private_warnings")) : null,
      };
      const before = checking ? prev.before : {
        personal_notes: shownNotes,
        private_warnings: sent.private_warnings === null ? null : shownWarnings,
      };
      try {
        if (checking) {
          const result = await checkAction(sent, before);
          if (result === "unchanged") return { status: "error", message: "Your changes are not on file. Review them and press Save to try again." };
          if (result === "conflict") return { ...prev, message: "The saved notes changed. Review the client in another tab before making further changes." };
          if (result !== "matched") return { ...prev, message: INTERRUPTED };
        } else {
          const result = await action(formData);
          if (!result.ok) return { status: "error", message: result.error };
        }
      } catch (error) {
        unstable_rethrow(error);
        if (!isServerActionTransportFailure(error) &&
            !(error instanceof TypeError && error.message === "network error") &&
            !(error instanceof Error && error.message === "An unexpected response was received from the server.")) throw error;
        return { status: "uncertain", message: INTERRUPTED, sent, before };
      }
      setSavedNotes(sent.personal_notes);
      if (sent.private_warnings !== null) setSavedWarnings(sent.private_warnings);
      const changedNotes = notesRef.current && notesRef.current.value !== sent.personal_notes;
      const changedWarnings = warningsDraftRef.current !== null &&
        warningsDraftRef.current !== (sent.private_warnings ?? shownWarnings);
      if (!changedWarnings) {
        warningsDraftRef.current = null;
        setWarningsDraft(null);
      }
      if (changedNotes || changedWarnings) return { status: "error", message: "You have newer edits. Review them and press Save." };
      setEditing(false);
      return { status: "saved", at: Date.now() };
    },
    INITIAL_STATE,
  );

  const hasWarnings = shownWarnings.length > 0;
  const checking = state.status === "uncertain";
  function applyEdit(edit: { value: string; cursor: number } | null): boolean {
    const ta = notesRef.current;
    if (!ta || !edit) return false;
    ta.value = edit.value;
    ta.setSelectionRange(edit.cursor, edit.cursor);
    ta.focus();
    return true;
  }
  function addBullet() {
    const ta = notesRef.current;
    if (!ta) return;
    const at = ta.selectionStart ?? ta.value.length;
    applyEdit(insertBullet(ta.value, at, MAX_NOTE_LENGTH));
  }
  function onNotesKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const ta = e.currentTarget;
    if (ta.selectionStart !== ta.selectionEnd) return;
    if (e.key === "Enter") {
      const edit = bulletEnter(ta.value, ta.selectionStart, MAX_NOTE_LENGTH);
      if (edit) {
        e.preventDefault();
        applyEdit(edit);
      }
    } else if (e.key === "Backspace") {
      const edit = bulletBackspace(ta.value, ta.selectionStart);
      if (edit) {
        e.preventDefault();
        applyEdit(edit);
      }
    }
  }

  return (
    <form
      action={formAction}
      onSubmit={event => {
        // Constraint: A completed form action resets uncontrolled inputs even when the result is an error.
        event.preventDefault();
        if (pending) return;
        const data = new FormData(event.currentTarget);
        startTransition(() => formAction(data));
      }}
      className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4 md:px-5 md:py-[18px]"
    >
      <input type="hidden" name="client_id" value={clientId} />

      <section className="flex flex-col gap-2">
        <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="text-lg font-semibold tracking-tight text-fg">
              Personal notes
            </h2>
            <p className="text-xs text-neutral-500">
              Private relationship notes for your own memory. Not shown to clients.
            </p>
          </div>
          {editing ? (
            <button
              type="button"
              onClick={addBullet}
              className="shrink-0 rounded-md border border-neutral-300 px-2.5 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-900"
            >
              {"•"} Add bullet
            </button>
          ) : (
            <button type="button" onClick={() => setEditing(true)} className={PROFILE_TEXT_ACTION} aria-label="Edit personal notes">
              Edit
            </button>
          )}
        </header>
        {!editing ? (
          <>
            <input type="hidden" name="personal_notes" value={shownNotes} />
            {shownNotes.trim() ? (
              <p data-testid="personal-notes-text" className="whitespace-pre-wrap break-words text-sm text-fg">{shownNotes}</p>
            ) : (
              <p className="text-[13px] text-fg-muted">No personal notes.</p>
            )}
          </>
        ) : (
        <>
        <p className="text-[11px] text-neutral-500">
          Use bullets for quick things to remember. Press Enter to add another;
          Enter on an empty bullet exits.
        </p>
        <textarea
          ref={notesRef}
          name="personal_notes"
          defaultValue={shownNotes}
          autoFocus
          onKeyDown={onNotesKeyDown}
          rows={10}
          maxLength={MAX_NOTE_LENGTH}
          placeholder="Kids&rsquo; names, pets, partner or job, vacations, conversation follow-ups, preferences, things to ask about next time…"
          className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
        />
        </>
        )}
      </section>

      <details
        className="group rounded-md border border-neutral-300 bg-neutral-50 px-3 py-2 open:bg-white dark:border-neutral-700 dark:bg-neutral-900 dark:open:bg-neutral-950"
        open={warningsOpen}
        onToggle={(e) => setWarningsOpen(e.currentTarget.open)}
        data-testid="private-warnings"
      >
        <summary className="flex min-h-[44px] cursor-pointer items-center justify-between gap-2 text-sm">
          <span className="inline-flex items-center gap-2 font-medium text-neutral-800 dark:text-neutral-200">
            <svg aria-hidden="true" data-testid="private-warnings-lock" viewBox="0 0 24 24" className="size-3.5 fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]">
              <rect x="5" y="11" width="14" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
            Private warnings
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] text-neutral-500">
            <span className="group-open:hidden">Tap to open</span>
            <span className="hidden group-open:inline">Tap to close</span>
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-3.5 fill-none stroke-current stroke-2 transition-transform group-open:rotate-180 [stroke-linecap:round] [stroke-linejoin:round]">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </span>
        </summary>
        {warningsOpen && (
          <div className="mt-3 flex flex-col gap-2">
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              Sensitive practitioner-only notes. Keep this closed when a
              client can see your screen.
            </p>
            <textarea
              name="private_warnings"
              value={warningsDraft ?? shownWarnings}
              onChange={(e) => editWarnings(e.target.value)}
              rows={6}
              maxLength={MAX_NOTE_LENGTH}
              placeholder="Repeated lateness, ignored aftercare, uncomfortable interaction, boundaries, safety notes…"
              className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
            />
            {hasWarnings && (
              <p className="text-[11px] text-neutral-500">
                Existing private warnings are saved on this client.
              </p>
            )}
          </div>
        )}
        {!warningsOpen && warningsDraft !== null && warningsDraft !== shownWarnings && (
          <p className="mt-1 text-[11px] text-neutral-500">
            Unsaved changes. They are kept and saved with Save.
          </p>
        )}
      </details>

      {(editing || warningsOpen || state.status !== "idle" || (warningsDraft !== null && warningsDraft !== shownWarnings)) && (
      <footer className="flex items-center justify-end gap-3">
        {(state.status === "error" || checking) && (
          <p
            role="alert"
            className="text-xs text-red-700 dark:text-red-400"
          >
            {state.message}
          </p>
        )}
        {state.status === "saved" && !editing && warningsDraft === null && !pending && (
          <p className="text-xs text-emerald-700 dark:text-emerald-400">
            Saved.
          </p>
        )}
        {editing && (
          <button type="button" disabled={pending || checking} onClick={() => setEditing(false)} className="rounded-md px-3 py-2 text-sm font-medium text-fg-muted hover:text-fg">
            Cancel
          </button>
        )}
        {(checking || editing || warningsOpen || (warningsDraft !== null && warningsDraft !== shownWarnings)) && <SaveButton checking={checking} pending={pending} />}
      </footer>
      )}
    </form>
  );
}

function SaveButton({ checking, pending }: { checking: boolean; pending: boolean }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded-md bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
    >
      {checking ? (pending ? "Checking…" : "Check save") : (pending ? "Saving…" : "Save")}
    </button>
  );
}
