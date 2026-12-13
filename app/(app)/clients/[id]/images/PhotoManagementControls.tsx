"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { archiveTreatmentImageAction } from "./actions";
import { CaptureStageControl } from "./CaptureStageControl";
import { PhotoNoteEditor } from "./PhotoNoteEditor";
import { PortraitControl } from "./PortraitControl";

export function PhotoManagementControls({ clientId, photo, portraitEnabled, isPortrait, onArchive }: {
  clientId: string;
  photo: {
    id: string;
    note: string | null;
    visitPhoto: boolean;
    clientScope: boolean;
    captureStage: "before" | "after" | null;
  };
  portraitEnabled: boolean;
  isPortrait: boolean;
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
        <PhotoNoteEditor imageId={photo.id} clientId={clientId} note={photo.note} />
        <CaptureStageControl clientId={clientId} imageId={photo.id} visitPhoto={photo.visitPhoto} stage={photo.captureStage} />
        {portraitEnabled && <PortraitControl clientId={clientId} imageId={photo.id} clientScope={photo.clientScope} isPortrait={isPortrait} />}
        {confirming ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={pending} onClick={() => { setConfirming(false); setError(null); }}>Cancel</Button>
            <Button variant="danger" pending={pending} onClick={archive}>Archive photo</Button>
          </div>
        ) : (
          <Button variant="quiet" className="self-start" onClick={() => setConfirming(true)}>Archive photo</Button>
        )}
        {error && <p role="alert" className="text-sm text-fg-muted">{error}</p>}
      </div>
    </details>
  );
}
