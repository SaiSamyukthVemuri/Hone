"use client";

import { DeletePhotoButton } from "./DeletePhotoButton";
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
  return (
    <details className="rounded-md border border-line px-3">
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Manage photo</summary>
      <div className="flex flex-col gap-3 pb-3">
        {!photo.sessionId || photo.visitPhoto || photo.history
          ? <PhotoDetailsEditor imageId={photo.id} clientId={clientId} details={photo.details} history={photo.history} />
          : <p className="text-sm text-fg-muted">This photo is attached to a locked session.</p>}
        {!photo.history && (!photo.sessionId || photo.visitPhoto) && (
          <div>
            <DeletePhotoButton clientId={clientId} imageId={photo.id} label={photo.details.title || "this photo"} onDeleted={onArchive} />
          </div>
        )}
      </div>
    </details>
  );
}
