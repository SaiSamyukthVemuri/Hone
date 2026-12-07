"use client";

import { useRef, useState, useTransition } from "react";
import { PinnedNoteDeleteButton, PinnedNoteField, pinnedNotePermissions } from "@/components/client-pinned-notes-card";
import type { ClientPinnedNote } from "@/lib/types/database";
import { addClientPinnedNoteAction, editClientPinnedNoteAction, removeClientPinnedNoteAction } from "../clients/[id]/pinned-notes-actions";
import { RowPinnedNotes } from "./row-safety-lines";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button, buttonClasses } from "@/components/ui/button";
import { isActionFailure } from "@/lib/actions/action-result";

type DashboardPin = Pick<ClientPinnedNote, "id" | "text" | "created_by_practitioner_id">;
type Client = { clientId: string; clientName: string };

/** A pin the save action handed back. It is drawn at once, then reconciled with the refreshed page tree by id. */
function isSavedPin(value: unknown): value is DashboardPin {
  const pin = value as Partial<DashboardPin> | null | undefined;
  return !!pin && typeof pin.id === "string" && typeof pin.text === "string";
}

export function DashboardQuickPin({ clientId, clientName, pinnedNotes, viewer }: Client & {
  pinnedNotes: readonly DashboardPin[];
  viewer: { isOwner: boolean; practitionerId: string };
}) {
  // WHY THE SAVED PIN IS KEPT HERE. The refreshed page tree that revalidatePath sends back after a save is the
  // slow path: while other work is in flight it can arrive late, or not at all, and a note the practitioner
  // has just saved must not depend on it. The action returns the saved pin, it is drawn from that value
  // straight away, and a later tree replaces it BY ID (never a duplicate). An entry is dropped once the page
  // data carries the same text for that id, so a later change from elsewhere is not masked.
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
        addNote={<DashboardPinEditor clientId={clientId} clientName={clientName} onSaved={remember} />}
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
  const [originalText, setOriginalText] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const saving = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);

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
          setError(result.error); // the dialog stays open and the typed caution is kept
          return;
        }
        // New shape {ok:true,data}; the OLD shape (the bare pin) and undefined from a not-yet-deployed server both read as "went through".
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
          {/* Chloe (6 Dec 2026): Delete lives inside the editor, apart from Save, and asks first (the ConfirmDialog above).
              onRemove is passed only when pinnedNotePermissions allows removal (owner only), so who may delete is unchanged. */}
          {note && onRemove && <PinnedNoteDeleteButton onClick={onRemove} className="ml-auto"
            ariaLabel={`Delete note for ${clientName}: ${note.text}`} />}
        </div>
      </fieldset>
    </form>
  ) : note ? (
    <div className="flex flex-wrap items-center justify-between gap-x-2">
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{note.text}</span>
      <div className="flex shrink-0 items-center gap-0.5">
        <button type="button" ref={trigger} className={buttonClasses({ size: "sm", variant: "quiet" })} onClick={open}
          aria-label={`Edit pinned note for ${clientName}: ${note.text}`}>Edit</button>
      </div>
    </div>
  ) : (
    <button type="button" ref={trigger} className={buttonClasses({ size: "sm", variant: "quiet" })} data-add-pin onClick={open}
      aria-label={`Add pinned note for ${clientName}`}>
      + Add pinned note
    </button>
  );
}
