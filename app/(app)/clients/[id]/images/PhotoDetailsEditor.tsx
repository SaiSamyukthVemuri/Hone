"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { updateTreatmentImageDetailsAction } from "./actions";
import { PhotoDetailsFields } from "./PhotoDetailsFields";
import type { PhotoDetails } from "./photo-details";

export function PhotoDetailsEditor({ clientId, imageId, details }: {
  clientId: string;
  imageId: string;
  details: PhotoDetails;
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

  if (!draft) return <Button className="self-start" variant="quiet" onClick={() => setDraft(details)}>Edit photo details</Button>;

  return (
    <form onSubmit={save} className="space-y-3">
      <fieldset disabled={pending}>
        <legend className="sr-only">Edit photo details</legend>
        <PhotoDetailsFields value={draft} onChange={setDraft} />
      </fieldset>
      {error && <p role="alert" className="text-sm text-fg-muted">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" pending={pending} busyLabel="Saving…">Save details</Button>
        <Button type="button" variant="secondary" disabled={pending} onClick={() => { setDraft(null); setError(null); }}>Cancel</Button>
      </div>
    </form>
  );
}
