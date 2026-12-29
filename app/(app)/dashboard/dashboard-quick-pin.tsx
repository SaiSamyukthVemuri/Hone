"use client";

import { useSubmissionId } from "@/components/use-submission-id";

import { useRef, useState, useTransition } from "react";
import { PinnedNoteDeleteButton, PinnedNoteField, pinnedNotePermissions } from "@/components/client-pinned-notes-card";
import type { ClientPinnedNote } from "@/lib/types/database";
import { addClientPinnedNoteAction, editClientPinnedNoteAction, removeClientPinnedNoteAction } from "../clients/[id]/pinned-notes-actions";
import { RowPinnedNotes } from "./row-safety-lines";
import { useTodayRow } from "./today-context";
import { RowDisclosure } from "./today-row";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button, buttonClasses } from "@/components/ui/button";
import { isActionFailure } from "@/lib/actions/action-result";

type DashboardPin = Pick<ClientPinnedNote, "id" | "text" | "created_by_practitioner_id">;
type Client = { clientId: string; clientName: string };

function isSavedPin(value: unknown): value is DashboardPin {
  const pin = value as Partial<DashboardPin> | null | undefined;
  return !!pin && typeof pin.id === "string" && typeof pin.text === "string";
}

export function DashboardQuickPin({ clientId, clientName, pinnedNotes, viewer }: Client & {
  pinnedNotes: readonly DashboardPin[];
  viewer: { isOwner: boolean; practitionerId: string };
}) {
  const [saved, setSaved] = useState<readonly DashboardPin[]>([]);
  const confirmed = saved.filter(pin => pinnedNotes.some(note => note.id === pin.id && note.text === pin.text));
  if (confirmed.length > 0) setSaved(saved.filter(pin => !confirmed.includes(pin)));

  const [removed, setRemoved] = useState<readonly string[]>([]);
  const [removing, setRemoving] = useState<DashboardPin | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [removePending, startRemove] = useTransition();
  const removingInFlight = useRef(false);
  const noteGroup = useRef<HTMLDivElement>(null);
  const byId = new Map(saved.map(pin => [pin.id, pin]));
  const shown = [
    ...saved.filter(pin => !pinnedNotes.some(note => note.id === pin.id)),
    ...pinnedNotes.map(note => byId.get(note.id) ?? note),
  ].filter(note => !removed.includes(note.id));
  function remember(pin: DashboardPin) {
    setSaved(current => [pin, ...current.filter(existing => existing.id !== pin.id)]);
  }

  function confirmRemove() {
    if (!viewer.isOwner || !removing || removingInFlight.current) return;
    const data = new FormData();
    data.set("client_id", clientId);
    data.set("note_id", removing.id);
    removingInFlight.current = true;
    setRemoveError(null);
    startRemove(async () => {
      try {
        const result = await removeClientPinnedNoteAction(data);
        if (isActionFailure(result)) {
          setRemoveError(result.error);
          return;
        }
        setRemoved(current => [...current, removing.id]);
        setSaved(current => current.filter(pin => pin.id !== removing.id));
        setRemoving(null);
        requestAnimationFrame(() => noteGroup.current?.querySelector<HTMLButtonElement>("[data-add-pin]")?.focus());
      } catch {
        setRemoveError("Couldn’t delete the pinned note. Try again.");
      } finally {
        removingInFlight.current = false;
      }
    });
  }

  return (
    <div ref={noteGroup}>
      <RowPinnedNotes pinnedNotes={shown}
        addNote={<RowDisclosure><DashboardPinEditor clientId={clientId} clientName={clientName} onSaved={remember} /></RowDisclosure>}
        renderNote={note => {
          const { canEdit, canRemove } = pinnedNotePermissions(note, viewer);
          return canEdit ? (
            <DashboardPinEditor clientId={clientId} clientName={clientName} note={note} onSaved={remember}
              onRemove={canRemove ? () => { setRemoveError(null); setRemoving(note); } : undefined} />
          ) : note.text;
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        title="Delete pinned note?"
        description={`This removes the note from ${clientName}’s dashboard and client record.`}
        confirmLabel="Delete note"
        busyLabel="Deleting…"
        tone="danger"
        pending={removePending}
        error={removeError}
        onConfirm={confirmRemove}
        onCancel={() => setRemoving(null)}
      >
        {removing && <p className="whitespace-pre-wrap break-words text-sm">{removing.text}</p>}
      </ConfirmDialog>
    </div>
  );
}

function DashboardPinEditor({ clientId, clientName, note, onSaved, onRemove }: Client & { note?: DashboardPin; onSaved: (pin: DashboardPin) => void; onRemove?: () => void }) {
  const beginSubmission = useSubmissionId();
  const [originalText, setOriginalText] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const saving = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const rowIsOpen = useTodayRow().open;

  function open() {
    setOriginalText(note?.text ?? "");
    setText(note?.text ?? "");
    setError(null);
  }

  function close() {
    setOriginalText(null);
    setText("");
    setError(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  function save() {
    const value = text.trim();
    if (!value || originalText === null || saving.current) return;
    const data = new FormData();
    data.set("client_id", clientId);
    const completeSubmission = note ? null : beginSubmission(data);
    data.set("text", value);
    if (note) {
      data.set("note_id", note.id);
      data.set("original_text", originalText);
    }
    saving.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result: unknown = note ? await editClientPinnedNoteAction(data) : await addClientPinnedNoteAction(data);
        if (isActionFailure(result)) {
          setError(result.error);
          return;
        }
        completeSubmission?.();
        const saved = (result as { data?: unknown } | null | undefined)?.data ?? result;
        if (isSavedPin(saved)) onSaved({ id: saved.id, text: saved.text, created_by_practitioner_id: saved.created_by_practitioner_id ?? null });
        close();
      } catch {
        setError(note ? "Couldn’t save changes. Refresh to check the current note." : "Couldn’t save the note. Try again.");
      } finally {
        saving.current = false;
      }
    });
  }

  return originalText !== null ? (
    <form className={note ? "w-full" : "my-2 w-full rounded-md border border-amber-200 bg-amber-50 p-2 dark:border-amber-800 dark:bg-amber-950/30"} onSubmit={e => { e.preventDefault(); save(); }}>
      <fieldset disabled={pending}>
        <PinnedNoteField autoFocus value={text} onChange={setText} onEnter={save} onEscape={close}
          ariaLabel={`${note ? "Edit pinned note" : "Pinned note"} for ${clientName}`} placeholder="What should stay on this client’s dashboard?" />
        {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" variant="primary" disabled={pending || !text.trim()}>{pending ? "Saving…" : "Save pinned note"}</Button>
          <Button type="button" size="sm" variant="quiet" onClick={close}>Cancel</Button>
          {note && onRemove && <PinnedNoteDeleteButton onClick={onRemove} className="ml-auto"
            ariaLabel={`Delete note for ${clientName}: ${note.text}`} />}
        </div>
      </fieldset>
    </form>
  ) : note ? (
    <div className="flex flex-wrap items-center justify-between gap-x-2">
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{note.text}</span>
      {rowIsOpen && <div className="flex shrink-0 items-center gap-0.5 pointer-fine:-my-1.5">
        <button type="button" ref={trigger} className={buttonClasses({ size: "sm", variant: "quiet" })} onClick={open}
          aria-label={`Edit pinned note for ${clientName}: ${note.text}`}>Edit</button>
      </div>}
    </div>
  ) : (
    <button type="button" ref={trigger} className={buttonClasses({ size: "sm", variant: "quiet", className: "-ml-3" })} data-add-pin onClick={open}
      aria-label={`Add pinned note for ${clientName}`}>
      + Add pinned note
    </button>
  );
}
