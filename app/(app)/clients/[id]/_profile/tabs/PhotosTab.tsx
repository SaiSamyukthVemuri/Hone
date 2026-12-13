"use client";

import { useRef, useState } from "react";
import { PendingLink } from "@/components/pending-link";
import { ProfilePanel } from "@/components/profile-panel";
import { buttonClasses } from "@/components/ui/button";
import { CONTROL_MIN_TOUCH, FOCUS_RING, LEAF_CONTROL_PRESS, TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { useGridPhotoRecovery } from "@/lib/images/use-grid-photo-recovery";
import type { PhotosTabData, ProfilePhoto } from "./photos-data";
import { EmptyState, TabContent, TabIcon, TabTop } from "./tab-layout";

type Filter = "all" | "before" | "after" | "other";

const FILTERS: ReadonlyArray<{ key: Filter; label: string }> = [
  { key: "all", label: "All" },
  { key: "before", label: "Before" },
  { key: "after", label: "After" },
  { key: "other", label: "Other" },
];

const STAGE_BADGE = { before: "Before", after: "After" } as const;

export function matchesFilter(photo: Pick<ProfilePhoto, "captureStage">, filter: Filter): boolean {
  if (filter === "all") return true;
  if (filter === "other") return photo.captureStage === null;
  return photo.captureStage === filter;
}

const CONSENT_TONE = {
  ok: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200",
  warn: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200",
  neutral: "border-neutral-300 bg-neutral-50 text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900/50 dark:text-neutral-300",
} as const;

function PhotoVisual({ clientId, photo }: { clientId: string; photo: ProfilePhoto }) {
  const { state, imgRef, onError } = useGridPhotoRecovery({
    previewUrl: photo.previewUrl,
    thumbUrl: photo.thumbUrl,
    clientId,
    imageId: photo.id,
  });
  return (
    <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden bg-surface-sunken text-fg-muted">
      {state.stage === "broken" || !state.src ? (
        <span className="text-xs">Image not available</span>
      ) : (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          ref={imgRef}
          src={state.src}
          alt={`Treatment photo${photo.areaLabel ? `, ${photo.areaLabel}` : ""}`}
          loading="lazy"
          onError={onError}
          data-stage={state.stage}
          className="size-full object-cover"
        />
      )}
      {photo.captureStage && (
        <span className="absolute left-2.5 top-2.5 rounded-[5px] border border-line bg-white px-2 py-1 text-[11px] font-semibold text-fg">
          {STAGE_BADGE[photo.captureStage]}
        </span>
      )}
    </div>
  );
}

function FullPhoto({ clientId, photo, alt, className }: { clientId: string; photo: ProfilePhoto; alt: string; className: string }) {
  const { state, imgRef, onError } = useGridPhotoRecovery({
    previewUrl: photo.previewUrl,
    thumbUrl: null,
    clientId,
    imageId: photo.id,
  });
  if (state.stage === "broken" || !state.src) return <span className="text-xs text-fg-muted">Image not available</span>;
  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img ref={imgRef} src={state.src} alt={alt} onError={onError} data-stage={state.stage} className={className} />
  );
}

export const COMPARE_MAX = 2;

export function toggleSelection(selected: readonly string[], id: string): string[] {
  if (selected.includes(id)) return selected.filter((x) => x !== id);
  if (selected.length >= COMPARE_MAX) return [...selected];
  return [...selected, id];
}

export function PhotosTab({ clientId, data }: { clientId: string; data: PhotosTabData }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<ProfilePhoto | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const compareRef = useRef<HTMLDialogElement | null>(null);
  const shown = data.photos.filter((p) => matchesFilter(p, filter));
  const imagesHref = `/clients/${clientId}/images`;
  const pair = selected
    .map((id) => data.photos.find((p) => p.id === id))
    .filter((p): p is ProfilePhoto => p !== undefined);

  const openCompare = () => {
    if (pair.length !== COMPARE_MAX) return;
    setComparing(true);
    const d = compareRef.current;
    if (d && typeof d.showModal === "function" && !d.open) d.showModal();
  };
  const closeCompare = () => {
    compareRef.current?.close?.();
    setComparing(false);
  };
  const clearSelection = () => {
    closeCompare();
    setSelected([]);
  };

  const openPhoto = (p: ProfilePhoto) => {
    setOpen(p);
    const d = dialogRef.current;
    if (d && typeof d.showModal === "function" && !d.open) d.showModal();
  };
  const closePhoto = () => {
    dialogRef.current?.close?.();
    setOpen(null);
  };

  return (
    <TabContent testId="profile-photos-tab">
      <TabTop
        title="Photos"
        description="Document changes over time. Compare the same treatment area."
        action={
          <PendingLink href={imagesHref} pendingLabel="Opening treatment photos…" className={buttonClasses({ variant: "primary" })}>
            <TabIcon name="image" className="size-[15px]" />
            Add photo
          </PendingLink>
        }
      />
      {data.consent && (
        <p role="status" data-testid="photos-consent" className={cx("w-fit rounded-md border px-3 py-2 text-[13px] font-medium", CONSENT_TONE[data.consent.tone])}>
          {data.consent.label}
        </p>
      )}
      <ProfilePanel title="Treatment photos" testId="photos-panel">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Show photos" className="flex flex-wrap items-center gap-[9px]">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={cx(
                "inline-flex items-center rounded-[7px] border px-[13px] text-[13px] font-medium",
                CONTROL_MIN_TOUCH,
                FOCUS_RING,
                LEAF_CONTROL_PRESS,
                filter === f.key ? "border-accent bg-accent text-on-accent" : "border-line-strong bg-surface text-fg hover:bg-surface-sunken",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {selected.length > 0 && (
            <button
              type="button"
              onClick={clearSelection}
              className={cx("inline-flex items-center rounded-[5px] px-2 text-xs font-medium text-fg-muted", CONTROL_MIN_TOUCH, TEXT_LINK_FEEDBACK, FOCUS_RING)}
            >
              Clear
            </button>
          )}
          <button
            type="button"
            data-testid="photos-compare"
            onClick={openCompare}
            disabled={pair.length !== COMPARE_MAX}
            className={buttonClasses({ variant: "secondary", size: "sm" })}
          >
            Compare ({selected.length}/{COMPARE_MAX})
          </button>
        </div>
        </div>
        {shown.length === 0 ? (
          <EmptyState icon={<TabIcon name="image" className="size-5" />} title="No photos">
            Add a photo to build the client&apos;s visual history.
          </EmptyState>
        ) : (
          <ul data-testid="photos-grid" className="grid grid-cols-1 gap-[13px] min-[391px]:grid-cols-2 min-[1001px]:grid-cols-3">
            {shown.map((p) => (
              <li
                key={p.id}
                data-testid="photo-card"
                data-selected={selected.includes(p.id) ? "true" : undefined}
                className={cx(
                  "min-w-0 overflow-hidden rounded-[9px] border border-line bg-surface",
                  selected.includes(p.id) && "outline-2 outline-offset-2 outline-accent [outline-style:solid]",
                )}
              >
                <PhotoVisual clientId={clientId} photo={p} />
                <div className="p-2.5 md:p-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="min-w-0 text-sm font-semibold text-fg [overflow-wrap:anywhere]">{p.areaLabel ?? "Client photo"}</h3>
                    <time dateTime={p.takenAt} className="shrink-0 text-[11px] text-fg-muted">{p.dateLabel}</time>
                  </div>
                  <p className="mb-2 mt-[3px] text-xs text-fg-muted [overflow-wrap:anywhere]">{p.note || "No note"}</p>
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      aria-pressed={selected.includes(p.id)}
                      onClick={() => setSelected((s) => toggleSelection(s, p.id))}
                      disabled={!selected.includes(p.id) && selected.length >= COMPARE_MAX}
                      className={buttonClasses({ variant: "secondary", size: "sm" })}
                    >
                      {selected.includes(p.id) ? "Selected ✓" : "Select for compare"}
                    </button>
                    <button
                      type="button"
                      onClick={() => openPhoto(p)}
                      aria-label={`Open ${p.areaLabel ?? "client"} photo from ${p.dateLabel}`}
                      className={cx("inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[5px] px-2 text-xs font-medium text-fg", TEXT_LINK_FEEDBACK, FOCUS_RING)}
                    >
                      Open
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-fg-muted">
            {data.more ? "Showing the newest photos. " : ""}
            Upload, label and archive photos on the treatment photos page.
          </p>
          <PendingLink href={imagesHref} pendingLabel="Opening treatment photos…" className={buttonClasses({ variant: "secondary", size: "sm" })}>
            Open treatment photos
          </PendingLink>
        </div>
      </ProfilePanel>
      <dialog
        ref={dialogRef}
        aria-label={open ? `${open.areaLabel ?? "Client photo"} · ${open.dateLabel}` : "Treatment photo"}
        onClose={() => setOpen(null)}
        className="m-auto max-h-[90vh] w-[min(720px,92vw)] rounded-lg border border-line bg-surface p-0 text-fg backdrop:bg-black/40"
      >
        {open && (
          <div className="flex flex-col gap-3 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold">{open.areaLabel ?? "Client photo"}</h2>
                <p className="text-xs text-fg-muted">
                  {open.captureStage ? `${STAGE_BADGE[open.captureStage]} · ` : ""}
                  {open.dateLabel}
                </p>
              </div>
              <button type="button" onClick={closePhoto} className={buttonClasses({ variant: "secondary", size: "sm" })}>
                Close
              </button>
            </div>
            <FullPhoto
              clientId={clientId}
              photo={open}
              alt={`Treatment photo${open.areaLabel ? `, ${open.areaLabel}` : ""}`}
              className="max-h-[65vh] w-full rounded-md object-contain"
            />
            {open.note && <p className="text-sm">{open.note}</p>}
          </div>
        )}
      </dialog>
      <dialog
        ref={compareRef}
        data-testid="photos-compare-dialog"
        aria-label="Compare two photos"
        onClose={() => setComparing(false)}
        className="m-auto max-h-[92vh] w-[min(1000px,94vw)] rounded-lg border border-line bg-surface p-0 text-fg backdrop:bg-black/40"
      >
        {comparing && pair.length === COMPARE_MAX && (
          <div className="flex flex-col gap-3 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold">Compare photos</h2>
                <p className="text-xs text-fg-muted">Display only. Nothing is saved.</p>
              </div>
              <button type="button" onClick={closeCompare} className={buttonClasses({ variant: "secondary", size: "sm" })}>
                Close
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 min-[391px]:grid-cols-2 md:gap-[14px]">
              {pair.map((p) => (
                <figure key={p.id} className="min-w-0">
                  <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden rounded-[7px] border border-line bg-surface-sunken text-fg-muted">
                    <FullPhoto
                      clientId={clientId}
                      photo={p}
                      alt={`Treatment photo${p.areaLabel ? `, ${p.areaLabel}` : ""}, ${p.dateLabel}`}
                      className="size-full object-contain"
                    />
                    {p.captureStage && (
                      <span className="absolute left-2.5 top-2.5 rounded-[5px] border border-line bg-white px-2 py-1 text-[11px] font-semibold text-fg">
                        {STAGE_BADGE[p.captureStage]}
                      </span>
                    )}
                  </div>
                  <figcaption className="mt-1.5 text-xs text-fg-muted">
                    {(p.areaLabel ?? "Client photo") + " · " + p.dateLabel}
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        )}
      </dialog>
    </TabContent>
  );
}
