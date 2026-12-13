"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { updateTreatmentImageNoteAction } from "./actions";
import { TREATMENT_NOTE_MAX_LENGTH } from "./note-constants";

export function PhotoNoteEditor({
  imageId,
  clientId,
  note,
}: {
  imageId: string;
  clientId: string;
  note: string | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(note ?? "");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function startEdit() {
    setValue(note ?? "");
    setError(null);
    setEditing(true);
  }
  function cancel() {
    setValue(note ?? "");
    setError(null);
    setEditing(false);
  }
  function save() {
    setError(null);
    startTransition(async () => {
      const res = await updateTreatmentImageNoteAction({
        imageId,
        clientId,
        note: value,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setEditing(false);
      router.refresh();
    });
  }

  if (!editing) {
    return (
      <div className="mt-2">
        {note ? (
          <p className="whitespace-pre-wrap break-words text-xs text-neutral-700 dark:text-neutral-300">
            {note}
          </p>
        ) : null}
        <Button
          variant="quiet"
          size="sm"
          onClick={startEdit}
          className="mt-1"
        >
          {note ? "Edit note" : "Add note"}
        </Button>
      </div>
    );
  }

  return (
    <div className="mt-2">
      <textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        maxLength={TREATMENT_NOTE_MAX_LENGTH}
        rows={2}
        placeholder="Add a note for this photo…"
        className="min-h-[44px] w-full rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs text-neutral-800 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
      />
      <div className="mt-1 flex items-center gap-2">
        <Button
          variant="primary"
          size="sm"
          onClick={save}
          pending={pending}
          busyLabel="Saving…"
        >
          {pending ? "Saving…" : "Save"}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={cancel}
          disabled={pending}
        >
          Cancel
        </Button>
      </div>
      {error && (
        <p className="mt-1 text-xs text-red-700" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
