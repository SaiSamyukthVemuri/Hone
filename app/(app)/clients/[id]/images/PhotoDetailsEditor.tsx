"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { updateTreatmentImageDetailsAction } from "./actions";
import { PhotoDetailsFields } from "./PhotoDetailsFields";
import { PHOTO_TYPES, type HistoricalPhotoDetails, type PhotoDetails } from "./photo-details";

export function PhotoDetailsEditor({ clientId, imageId, details, history }: {
  clientId: string;
  imageId: string;
  details: PhotoDetails;
  history?: HistoricalPhotoDetails | null;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<PhotoDetails | null>(null);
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
            <Button type="button" variant="secondary" disabled={pending} onClick={() => { setDraft(null); setError(null); }}>Cancel</Button>
          </div>
        </form>
      ) : <Button className="self-start" variant="quiet" onClick={() => setDraft(history?.annotation ?? details)}>{editLabel}</Button>}
    </div>
  );
}
