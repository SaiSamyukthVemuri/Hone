"use client";

import { useGridPhotoRecovery } from "@/lib/images/use-grid-photo-recovery";

export function ClientPortrait({
  clientId,
  imageId,
  url,
  thumbUrl,
  clientName,
}: {
  clientId: string;
  imageId: string;
  url: string;
  thumbUrl: string | null;
  clientName: string;
}) {
  const { state, imgRef, onError } = useGridPhotoRecovery({ previewUrl: url, thumbUrl, clientId, imageId });

  if (state.stage === "broken" || !state.src) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL; next/image would re-host it
    <img
      ref={imgRef}
      src={state.src}
      alt={`ID photo of ${clientName}`}
      width={56}
      height={56}
      className="h-14 w-14 shrink-0 rounded-full object-cover ring-1 ring-neutral-200 dark:ring-neutral-700"
      data-testid="client-portrait"
      data-stage={state.stage}
      onError={onError}
    />
  );
}
