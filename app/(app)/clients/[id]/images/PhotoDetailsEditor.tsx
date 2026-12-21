"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { cx, FOCUS_RING, LEAF_CONTROL_PRESS } from "@/components/ui/control-base";
import { Button } from "@/components/ui/button";
import { updateTreatmentImageDetailsAction } from "./actions";
import { PhotoDetailsFields } from "./PhotoDetailsFields";
import { PHOTO_TYPES, type HistoricalPhotoDetails, type PhotoDetails } from "./photo-details";

type EditorProps = {
  clientId: string;
  imageId: string;
  details: PhotoDetails;
  history?: HistoricalPhotoDetails | null;
};

export function PhotoCardEdit({ label, ...props }: EditorProps & { label: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState(false);
  function close() {
    dialog.current?.close?.();
    setEditing(false);
  }

  return (
    <>
      <button
        type="button"
        title="Edit title and notes"
        aria-label={`Edit ${label}`}
        aria-haspopup="dialog"
        className={cx("absolute right-2 top-2 inline-flex size-11 items-center justify-center rounded-md border border-line bg-surface text-fg hover:bg-surface-sunken", LEAF_CONTROL_PRESS, FOCUS_RING)}
        onClick={() => { setEditing(true); dialog.current?.showModal?.(); }}
      >
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="m15 5 4 4M3 21l5-1L21 7a2.83 2.83 0 0 0-4-4L4 16Z" />
        </svg>
      </button>
      <dialog
        ref={dialog}
        data-testid="photo-card-edit"
        aria-label="Edit photo details"
        onClose={() => setEditing(false)}
        className="m-auto max-h-[92vh] w-[min(560px,94vw)] space-y-3 rounded-lg border border-line bg-surface p-4 text-fg backdrop:bg-black/40 sm:p-6"
      >
        {editing && (
          <>
            <h2 className="text-lg font-semibold">Edit photo details</h2>
            <PhotoDetailsEditor {...props} onDone={close} />
          </>
        )}
      </dialog>
    </>
  );
}

export function PhotoDetailsEditor({ clientId, imageId, details, history, onDone }: EditorProps & { onDone?: () => void }) {
  const router = useRouter();
  const [draft, setDraft] = useState<PhotoDetails | null>(() => onDone ? history?.annotation ?? details : null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || pending) return;
    setError(null);
    startTransition(async () => {
      const result = await updateTreatmentImageDetailsAction({ imageId, clientId, details: draft });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setDraft(null);
      router.refresh();
      onDone?.();
    });
  }

  const editLabel = history ? "Edit gallery details" : "Edit photo details";

  return (
    <div className="flex flex-col gap-2">
      {history && (history.note || history.stage) && (
        <details className="rounded-md border border-line px-3">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Original chart details</summary>
          <div className="space-y-1 pb-3 text-sm text-fg-muted">
            {history.stage && <p>Originally labelled {PHOTO_TYPES[history.stage]}</p>}
            {history.note && <p className="whitespace-pre-wrap break-words">{history.note}</p>}
          </div>
        </details>
      )}
      {draft ? (
        <form onSubmit={save} className="space-y-3">
          <fieldset disabled={pending}>
            <legend className="sr-only">{editLabel}</legend>
            {history && <p className="mb-2 text-sm text-fg-muted">Gallery details are separate from the archived chart.</p>}
            <PhotoDetailsFields value={draft} onChange={setDraft} />
          </fieldset>
          {error && <p role="alert" className="text-sm text-fg-muted">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" pending={pending} busyLabel="Saving…">Save details</Button>
            <Button type="button" variant="secondary" disabled={pending} onClick={() => { setDraft(null); setError(null); onDone?.(); }}>Cancel</Button>
          </div>
        </form>
      ) : <Button className="self-start" variant="quiet" onClick={() => setDraft(history?.annotation ?? details)}>{editLabel}</Button>}
    </div>
  );
}
