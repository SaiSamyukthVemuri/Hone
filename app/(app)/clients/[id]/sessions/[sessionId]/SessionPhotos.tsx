"use client";

import Link from "next/link";
import type { SessionPhoto } from "./session-photos";
import { useGridPhotoRecovery } from "@/lib/images/use-grid-photo-recovery";

const GROUPS = [
  { key: "before", heading: "Before" },
  { key: "after", heading: "After" },
  { key: null, heading: "Other" },
] as const;

export function SessionPhotos({ clientId, photos }: { clientId: string; photos: SessionPhoto[] }) {
  if (photos.length === 0) return null;
  return (
    <section
      className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800"
      aria-labelledby="session-photos-heading"
      data-testid="session-photos"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="session-photos-heading" className="text-lg font-medium">
          Photos from this visit
        </h2>
        <Link
          href={`/clients/${clientId}/images`}
          className="inline-flex min-h-[44px] items-center text-sm font-medium underline"
        >
          Open Photos
        </Link>
      </div>
      {photos.some((p) => p.captureStage) ? (
        GROUPS.map((g) => {
          const inGroup = photos.filter((p) => p.captureStage === g.key);
          if (inGroup.length === 0) return null;
          return (
            <div key={g.heading} className="flex flex-col gap-2" data-testid={`session-photos-group-${g.heading.toLowerCase()}`}>
              <h3 className="text-sm font-medium text-neutral-700 dark:text-neutral-200">{g.heading}</h3>
              <PhotoGrid clientId={clientId} photos={inGroup} />
            </div>
          );
        })
      ) : (
        <PhotoGrid clientId={clientId} photos={photos} />
      )}
    </section>
  );
}

function PhotoGrid({ clientId, photos }: { clientId: string; photos: SessionPhoto[] }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {photos.map((p) => (
        <SessionPhotoCell key={`${p.id}:${p.url}:${p.thumbUrl ?? ""}`} clientId={clientId} photo={p} />
      ))}
    </ul>
  );
}

function SessionPhotoCell({ clientId, photo: p }: { clientId: string; photo: SessionPhoto }) {
  const { state, imgRef, onError } = useGridPhotoRecovery({
    previewUrl: p.url,
    thumbUrl: p.thumbUrl,
    clientId,
    imageId: p.id,
  });

  const area = p.areaLabel;
  const described = [p.title, area].filter(Boolean).join(", ");
  return (
    <li className="flex flex-col gap-1">
      {state.stage === "broken" || !state.src ? (
        <p className="flex aspect-square w-full items-center justify-center rounded-md bg-neutral-100 p-2 text-center text-xs text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300">
          Photo unavailable. Reload to view.
        </p>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL
        <img
          ref={imgRef}
          src={state.src}
          alt={described ? `Treatment photo, ${described}` : "Treatment photo from this visit"}
          className="aspect-square w-full rounded-md object-cover"
          data-stage={state.stage}
          onError={onError}
        />
      )}
      {p.title && <span className="break-words text-xs font-medium">{p.title}</span>}
      {area && <span className="text-xs text-neutral-600 dark:text-neutral-300">{area}</span>}
      {p.note && <span className="text-xs text-neutral-500">{p.note}</span>}
    </li>
  );
}
