"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { archiveTreatmentImageAction } from "./actions";
import { PhotoDetailsEditor } from "./PhotoDetailsEditor";
import type { HistoricalPhotoDetails, PhotoDetails } from "./photo-details";

export function PhotoManagementControls({ clientId, photo, onArchive }: {
  clientId: string;
  photo: {
    id: string;
    visitPhoto: boolean;
    sessionId: string | null;
    details: PhotoDetails;
    history: HistoricalPhotoDetails | null;
  };
  onArchive: () => void;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function archive() {
    setError(null);
    startTransition(async () => {
      const result = await archiveTreatmentImageAction({ imageId: photo.id, clientId });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onArchive();
      router.refresh();
    });
  }

  return (
    <details className="rounded-md border border-line px-3">
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Manage photo</summary>
      <div className="flex flex-col gap-3 pb-3">
        {!photo.sessionId || photo.visitPhoto || photo.history
          ? <PhotoDetailsEditor imageId={photo.id} clientId={clientId} details={photo.details} history={photo.history} />
          : <p className="text-sm text-fg-muted">This photo is attached to a locked session.</p>}
        {!photo.history && (confirming ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={pending} onClick={() => { setConfirming(false); setError(null); }}>Cancel</Button>
            <Button variant="danger" pending={pending} onClick={archive}>Archive photo</Button>
          </div>
        ) : (
          <Button variant="quiet" className="self-start" onClick={() => setConfirming(true)}>Archive photo</Button>
        ))}
        {error && <p role="alert" className="text-sm text-fg-muted">{error}</p>}
      </div>
    </details>
  );
}
