"use client";

import { useSubmissionId } from "@/components/use-submission-id";

import { useLayoutEffect, useRef, useState, useTransition } from "react";
import type { ClientPinnedNote } from "@/lib/types/database";
import { actionFailureMessage, isActionFailure, type ActionResult, type DataResult } from "@/lib/actions/action-result";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";

export const MAX_LENGTH = 200;

export function toSingleLine(value: string): string {
  return value.replace(/\r\n|\r|\n/g, " ");
}

type FieldProps = {
  value: string;
  onChange: (value: string) => void;
  onEnter: () => void;
  onEscape?: () => void;
  ariaLabel: string;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
};

export function PinnedNoteField({
  value,
  onChange,
  onEnter,
  onEscape,
  ariaLabel,
  placeholder,
  autoFocus,
  className = "",
}: FieldProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const cs = getComputedStyle(el);
      const borders = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight + borders}px`;
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    let lastWidth = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === lastWidth) return;
      lastWidth = el.clientWidth;
      fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [value]);
  return (
    <div className={`flex min-w-0 flex-col gap-1 ${className}`}>
      <textarea
        ref={ref}
        rows={1}
        value={value}
        onChange={(e) => onChange(toSingleLine(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onEnter();
          } else if (e.key === "Escape" && onEscape) {
            onEscape();
          }
        }}
        maxLength={MAX_LENGTH}
        autoFocus={autoFocus}
        aria-label={ariaLabel}
        placeholder={placeholder}
        className="w-full min-w-0 resize-none overflow-hidden whitespace-pre-wrap break-words rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
      />
      <span className="self-end text-[11px] tabular-nums text-neutral-500 dark:text-neutral-400" aria-live="polite">
        {value.length}/{MAX_LENGTH}
      </span>
    </div>
  );
}

export function pinnedNotePermissions(
  note: Pick<ClientPinnedNote, "created_by_practitioner_id">,
  viewer: { isOwner: boolean; practitionerId: string },
): { canEdit: boolean; canRemove: boolean } {
  return {
    canEdit:
      viewer.isOwner ||
      (note.created_by_practitioner_id !== null &&
        note.created_by_practitioner_id === viewer.practitionerId),
    canRemove: viewer.isOwner,
  };
}

export function PinnedNoteDeleteButton({
  onClick,
  disabled,
  ariaLabel,
  className = "",
}: {
  onClick: () => void;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant="danger"
      size="sm"
      data-pinned-note-delete=""
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      className={className}
    >
      Delete note
    </Button>
  );
}

type Props = {
  clientId: string;
  viewer: { isOwner: boolean; practitionerId: string };
  notes: ClientPinnedNote[];
  addAction: (formData: FormData) => Promise<DataResult<unknown>>;
  editAction: (formData: FormData) => Promise<DataResult<unknown>>;
  removeAction: (formData: FormData) => Promise<ActionResult>;
};

export function ClientPinnedNotesCard({
  clientId,
  viewer,
  notes,
  addAction,
  editAction,
  removeAction,
}: Props) {
  const beginSubmission = useSubmissionId();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [editOriginal, setEditOriginal] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  function submitAdd() {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (trimmed.length > MAX_LENGTH) {
      setError(`Note must be ${MAX_LENGTH} characters or fewer.`);
      return;
    }
    const fd = new FormData();
    fd.set("client_id", clientId);
    const completeSubmission = beginSubmission(fd);
    fd.set("text", trimmed);
    setError(null);
    startTransition(async () => {
      try {
        const result = await addAction(fd);
        if (isActionFailure(result)) {
          setError(result.error);
          return;
        }
        completeSubmission();
        setText("");
        setAdding(false);
      } catch (err) {
        setError(actionFailureMessage(err, "Could not pin the note. Check your connection and try again."));
      }
    });
  }

  function startEdit(note: ClientPinnedNote) {
    setError(null);
    setEditingId(note.id);
    setEditText(note.text);
    setEditOriginal(note.text);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditText("");
    setEditOriginal("");
    setError(null);
  }

  function submitEdit(noteId: string) {
    const trimmed = editText.trim();
    if (!trimmed) {
      setError("Note text is required.");
      return;
    }
    if (trimmed.length > MAX_LENGTH) {
      setError(`Note must be ${MAX_LENGTH} characters or fewer.`);
      return;
    }
    const fd = new FormData();
    fd.set("client_id", clientId);
    fd.set("note_id", noteId);
    fd.set("text", trimmed);
    fd.set("original_text", editOriginal);
    setError(null);
    startTransition(async () => {
      try {
        const result = await editAction(fd);
        if (isActionFailure(result)) {
          setError(result.error);
          return;
        }
        setEditingId(null);
        setEditText("");
        setEditOriginal("");
      } catch (err) {
        setError(actionFailureMessage(err, "Could not update the note. Check your connection and try again."));
      }
    });
  }

  function submitRemove(noteId: string) {
    setConfirmDeleteId(null);
    const fd = new FormData();
    fd.set("client_id", clientId);
    fd.set("note_id", noteId);
    setError(null);
    startTransition(async () => {
      try {
        const result = await removeAction(fd);
        if (isActionFailure(result)) {
          setError(result.error);
          return;
        }
        setEditingId(null);
        setEditText("");
        setEditOriginal("");
      } catch (err) {
        setError(actionFailureMessage(err, "Could not remove the note. Check your connection and try again."));
      }
    });
  }

  return (
    <section data-testid="pinned-notes-card" className="flex min-w-0 flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-950 dark:border-amber-800 dark:bg-amber-950/20 dark:text-amber-100">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-warning-fg dark:text-amber-200">
          <PinIcon />
          Pinned notes
        </h2>
        {!adding && (
          <button
            type="button"
            onClick={() => { setError(null); setAdding(true); }}
            disabled={pending}
            className="inline-flex min-h-[44px] items-center gap-1 rounded-md px-1.5 text-xs font-medium text-amber-950 hover:bg-amber-100 disabled:opacity-50 dark:text-amber-100 dark:hover:bg-amber-900/40"
          >
            <span aria-hidden>+</span> Add note
          </button>
        )}
      </div>

      {notes.length === 0 ? (
        !adding && (
          <p className="text-sm text-amber-900/70 dark:text-amber-200/70">No pinned notes</p>
        )
      ) : (
        <ul className="flex flex-col gap-1">
          {notes.map((n) =>
            editingId === n.id ? (
              <li
                key={n.id}
                className="flex flex-col gap-2 rounded-md border border-amber-300 bg-white px-3 py-2 dark:border-amber-700 dark:bg-neutral-950"
              >
                <PinnedNoteField
                  value={editText}
                  onChange={setEditText}
                  onEnter={() => submitEdit(n.id)}
                  onEscape={cancelEdit}
                  autoFocus
                  ariaLabel="Edit pinned note"
                />
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {pinnedNotePermissions(n, viewer).canRemove && (
                    <PinnedNoteDeleteButton
                      onClick={() => setConfirmDeleteId(n.id)}
                      disabled={pending}
                      className="mr-auto"
                    />
                  )}
                  <Button type="button" size="sm" variant="secondary" onClick={cancelEdit} disabled={pending}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => submitEdit(n.id)}
                    disabled={pending || editText.trim().length === 0}
                  >
                    {pending ? "Saving…" : "Save"}
                  </Button>
                </div>
              </li>
            ) : (
              <li key={n.id} className="flex items-start justify-between gap-2 text-sm">
                <span className="min-w-0 whitespace-pre-wrap break-words py-2.5 text-amber-950 dark:text-amber-50">
                  {n.text}
                </span>
                {pinnedNotePermissions(n, viewer).canEdit && (
                  <button
                    type="button"
                    onClick={() => startEdit(n)}
                    disabled={pending}
                    aria-label="Edit pinned note"
                    title="Edit note"
                    className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-amber-900 hover:bg-amber-100 disabled:opacity-50 dark:text-amber-200 dark:hover:bg-amber-900/40"
                  >
                    <PencilIcon />
                  </button>
                )}
              </li>
            ),
          )}
        </ul>
      )}

      {adding && (
        <div className="flex flex-col gap-2 rounded-md border border-amber-300 bg-white px-3 py-2 dark:border-amber-700 dark:bg-neutral-950">
          <PinnedNoteField
            value={text}
            onChange={setText}
            onEnter={submitAdd}
            onEscape={() => { setAdding(false); setText(""); setError(null); }}
            autoFocus
            ariaLabel="New pinned note"
            placeholder="e.g. Allergies: Penicillin. Prefers right side first."
          />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => { setAdding(false); setText(""); setError(null); }} disabled={pending}>
              Cancel
            </Button>
            <Button type="button" size="sm" variant="primary" onClick={submitAdd} disabled={pending || text.trim().length === 0}>
              Add
            </Button>
          </div>
        </div>
      )}
      <p className="text-[11px] text-amber-900/80 dark:text-amber-200/70">Visible on every appointment</p>
      {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
      <ConfirmDialog
        open={confirmDeleteId !== null}
        title="Delete this pinned note?"
        description="It will no longer show on this client's appointments. This cannot be undone."
        confirmLabel="Delete note"
        busyLabel="Deleting…"
        tone="danger"
        pending={pending}
        onConfirm={() => confirmDeleteId && submitRemove(confirmDeleteId)}
        onCancel={() => setConfirmDeleteId(null)}
      />
    </section>
  );
}

function PinIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 17v5" />
      <path d="M9 10.76V6h6v4.76a2 2 0 0 0 1.11 1.79l1.78.9A2 2 0 0 1 19 15.24V17H5v-1.76a2 2 0 0 1 1.11-1.79l1.78-.9A2 2 0 0 0 9 10.76z" />
      <path d="M8 2h8" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
    </svg>
  );
}
