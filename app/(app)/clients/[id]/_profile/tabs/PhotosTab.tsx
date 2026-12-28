"use client";

import { useRef, useState, type ReactNode } from "react";
import { Presence } from "@/components/motion/presence";
import { PendingLink } from "@/components/pending-link";
import { ProfilePanel } from "@/components/profile-panel";
import { buttonClasses } from "@/components/ui/button";
import { CONTROL_MIN_TOUCH, FOCUS_RING, LEAF_CONTROL_PRESS, TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { useGridPhotoRecovery } from "@/lib/images/use-grid-photo-recovery";
import type { PhotosTabData, ProfilePhoto } from "./photos-data";
import { DeletePhotoButton } from "../../images/DeletePhotoButton";
import { PhotoCardEdit } from "../../images/PhotoDetailsEditor";
import { PhotoManagementControls } from "../../images/PhotoManagementControls";
import { PhotoUploadForm } from "../../images/PhotoUploadForm";
import { PHOTO_TYPES } from "../../images/photo-details";
import { EmptyState, TabContent, TabIcon, TabTop } from "./tab-layout";

type Filter = "all" | "before" | "after" | "other";

const FILTERS: ReadonlyArray<{ key: Filter; label: string }> = [
  { key: "all", label: "All" },
  { key: "before", label: "Before" },
  { key: "after", label: "After" },
  { key: "other", label: "Other" },
];

const PHOTO_FILTER_INPUT = cx("w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-fg", CONTROL_MIN_TOUCH, FOCUS_RING);

export function matchesFilter(photo: Pick<ProfilePhoto, "captureStage">, filter: Filter): boolean {
  if (filter === "all") return true;
  if (filter === "other") return photo.captureStage === null || photo.captureStage === "other";
  return photo.captureStage === filter;
}

function photoTitle(photo: ProfilePhoto): string {
  return photo.details.title || photo.areaLabel || "Client photo";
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
          alt={photoTitle(photo)}
          loading="lazy"
          onError={onError}
          data-stage={state.stage}
          className="size-full object-cover"
        />
      )}
      {photo.captureStage && (
        <span className="absolute left-2.5 top-2.5 rounded-[5px] border border-line bg-surface px-2 py-1 text-[11px] font-semibold text-fg">
          {PHOTO_TYPES[photo.captureStage]}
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

export function PhotosTab({ clientId, data, galleryFallback }: {
  clientId: string;
  data: PhotosTabData;
  galleryFallback?: ReactNode;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [area, setArea] = useState("");
  const [date, setDate] = useState("");
  const [session, setSession] = useState("");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const uploadRef = useRef<HTMLDialogElement | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = data.photos.find((photo) => photo.id === openId);
  const [selected, setSelected] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const compareRef = useRef<HTMLDialogElement | null>(null);
  const shown = data.photos.filter((p) => matchesFilter(p, filter)
    && (!area || p.areaLabel === area)
    && (!date || p.day === date)
    && (!session || p.sessionId === session));
  const areaChoices = [...new Set(data.photos.flatMap((p) => p.areaLabel ? [p.areaLabel] : []))].sort();
  const sessionChoices = new Map<string, string>();
  for (const { sessionId, sessionDateLabel, dateLabel } of data.photos) {
    if (sessionId && !sessionChoices.has(sessionId)) sessionChoices.set(sessionId, sessionDateLabel ?? dateLabel);
  }
  const filtersActive = filter !== "all" || Boolean(area || date || session);

  function openUpload() {
    setUploadOpen(true);
    uploadRef.current?.showModal?.();
  }
  function closeUpload() {
    if (uploadBusy) return;
    uploadRef.current?.close?.();
    setUploadOpen(false);
  }
  const imagesHref = `/clients/${clientId}/images`;
  const deselect = (id: string) => setSelected((ids) => ids.filter((item) => item !== id));
  const pair = selected
    .map((id) => data.photos.find((p) => p.id === id))
    .filter((p): p is ProfilePhoto => p !== undefined)
    .sort((a, b) => a.day.localeCompare(b.day) || a.takenAt.localeCompare(b.takenAt));
  const daySpan = pair.length === COMPARE_MAX
    ? Math.round((Date.parse(pair[1].day) - Date.parse(pair[0].day)) / 86_400_000)
    : null;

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
    setOpenId(p.id);
    const d = dialogRef.current;
    if (d && typeof d.showModal === "function" && !d.open) d.showModal();
  };
  const closePhoto = () => {
    dialogRef.current?.close?.();
    setOpenId(null);
  };

  return (
    <TabContent testId="profile-photos-tab">
      <TabTop
        title="Photos"
        description="Document changes over time. Compare the same treatment area."
        action={
          <div className="flex flex-wrap gap-2">
            <button type="button" className={buttonClasses({ variant: "primary" })} onClick={openUpload}>
              <TabIcon name="image" className="size-[15px]" />
              Add photo
            </button>
            <button
              type="button"
              data-testid="photos-compare"
              onClick={openCompare}
              disabled={pair.length !== COMPARE_MAX}
              className={buttonClasses({ variant: "secondary" })}
            >
              Compare photos ({selected.length}/{COMPARE_MAX})
            </button>
          </div>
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
        </div>
        </div>
        {data.sessionScope && (
          <PendingLink href={`/clients/${clientId}?tab=photos`} pendingLabel="Opening all photos…" className={buttonClasses({ variant: "quiet" })}>
            Show all sessions
          </PendingLink>
        )}
        <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-xs text-fg-muted">
            Treatment area
            <select className={PHOTO_FILTER_INPUT} value={area} onChange={(e) => setArea(e.target.value)}>
              <option value="">All areas</option>
              {areaChoices.map((label) => <option key={label}>{label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-muted">
            Date
            <input className={PHOTO_FILTER_INPUT} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-muted">
            Session
            <select className={PHOTO_FILTER_INPUT} value={session} onChange={(e) => setSession(e.target.value)}>
              <option value="">All sessions</option>
              {[...sessionChoices].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        {shown.length === 0 ? (
          <EmptyState icon={<TabIcon name="image" className="size-5" />} title={filtersActive ? "No matching photos" : "No photos"}>
            {filtersActive ? "Try changing the filters." : "Add a photo to build the client’s visual history."}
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
                <div className="relative">
                  <PhotoVisual clientId={clientId} photo={p} />
                  {(!p.sessionId || p.visitPhoto || p.history) && (
                    <PhotoCardEdit
                      clientId={clientId}
                      imageId={p.id}
                      details={p.details}
                      history={p.history}
                      label={`${photoTitle(p)} from ${p.dateLabel}`}
                    />
                  )}
                </div>
                <div className="p-2.5 md:p-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="min-w-0 text-sm font-semibold text-fg [overflow-wrap:anywhere]">{photoTitle(p)}</h3>
                    <time dateTime={p.takenAt} className="shrink-0 text-[11px] text-fg-muted">{p.dateLabel}</time>
                  </div>
                  {p.details.title && p.areaLabel && <p className="mt-1 break-words text-xs text-fg-muted">{p.areaLabel}</p>}
                  {p.note && <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-xs text-fg-muted">{p.note}</p>}
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1">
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
                      aria-label={p.details.title ? `Open ${p.details.title} from ${p.dateLabel}` : `Open ${p.areaLabel ?? "client"} photo from ${p.dateLabel}`}
                      className={cx("inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[5px] px-2 text-xs font-medium text-fg", TEXT_LINK_FEEDBACK, FOCUS_RING)}
                    >
                      Open
                    </button>
                    {!p.history && (!p.sessionId || p.visitPhoto) && (
                      <DeletePhotoButton
                        clientId={clientId}
                        imageId={p.id}
                        label={`${photoTitle(p)} from ${p.dateLabel}`}
                        thumbnail={p.thumbUrl}
                        onDeleted={() => deselect(p.id)}
                      />
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {data.more ? (
          <PendingLink href={imagesHref} pendingLabel="Opening older photos…" className={buttonClasses({ variant: "secondary", className: "mt-4" })}>
            Browse older photos
          </PendingLink>
        ) : galleryFallback}
      </ProfilePanel>
      <dialog
        ref={uploadRef}
        aria-labelledby="photo-upload-title"
        onCancel={(event) => {
          if (uploadBusy) event.preventDefault();
        }}
        onClose={() => setUploadOpen(false)}
        className="m-auto max-h-[92vh] w-[min(640px,94vw)] rounded-lg border border-line bg-surface p-4 text-fg backdrop:bg-black/40 sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="photo-upload-title" className="text-lg font-semibold">Add photo</h2>
            <p className="text-xs text-fg-muted">JPEG, PNG or WebP up to 15 MB per photo.</p>
          </div>
          <button type="button" disabled={uploadBusy} onClick={closeUpload} className={buttonClasses({ variant: "secondary", size: "sm" })}>
            Close
          </button>
        </div>
        <Presence returnFocus={false}>
          {uploadOpen && <PhotoUploadForm clientId={clientId} sessionOptions={data.sessionOptions} onBusyChange={setUploadBusy} />}
        </Presence>
      </dialog>
      <dialog
        ref={dialogRef}
        aria-label={open ? `${photoTitle(open)} · ${open.dateLabel}` : "Treatment photo"}
        onClose={() => setOpenId(null)}
        className="m-auto max-h-[90vh] w-[min(720px,92vw)] rounded-lg border border-line bg-surface p-0 text-fg backdrop:bg-black/40"
      >
        <Presence returnFocus={false}>
          {open && (
            <div className="flex flex-col gap-3 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold">{photoTitle(open)}</h2>
                  <p className="text-xs text-fg-muted">
                    {open.captureStage ? `${PHOTO_TYPES[open.captureStage]} · ` : ""}
                    <time dateTime={open.takenAt}>{open.dateLabel}</time>
                  </p>
                </div>
                <button type="button" onClick={closePhoto} className={buttonClasses({ variant: "secondary", size: "sm" })}>
                  Close
                </button>
              </div>
              <FullPhoto
                clientId={clientId}
                photo={open}
                alt={photoTitle(open)}
                className="max-h-[65vh] w-full rounded-md object-contain"
              />
              {open.details.title && open.areaLabel && <p className="break-words text-sm text-fg-muted">{open.areaLabel}</p>}
              {open.sessionId && open.sessionDateLabel && (
                <PendingLink href={`/clients/${clientId}/sessions/${open.sessionId}`} pendingLabel="Opening the linked session…" className={buttonClasses({ variant: "quiet", className: "self-start" })}>
                  Session on {open.sessionDateLabel}
                </PendingLink>
              )}
              {open.details.note && <p className="whitespace-pre-wrap break-words text-sm text-fg">{open.details.note}</p>}
              <PhotoManagementControls
                key={open.id}
                clientId={clientId}
                photo={open}
                onArchive={() => { deselect(open.id); closePhoto(); }}
              />
            </div>
          )}
        </Presence>
      </dialog>
      <dialog
        ref={compareRef}
        data-testid="photos-compare-dialog"
        aria-label="Compare two photos"
        onClose={() => setComparing(false)}
        className="m-auto max-h-[92vh] w-[min(1000px,94vw)] rounded-lg border border-line bg-surface p-0 text-fg backdrop:bg-black/40"
      >
        <Presence returnFocus={false}>
          {comparing && pair.length === COMPARE_MAX && (
            <div className="flex flex-col gap-3 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold">Compare photos</h2>
                  {daySpan !== null && Number.isFinite(daySpan) && <p className="text-xs text-fg-muted">{daySpan === 0 ? "Same capture date" : `${daySpan} ${daySpan === 1 ? "day" : "days"} apart`}</p>}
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
                        alt={`${photoTitle(p)}, ${p.dateLabel}`}
                        className="size-full object-contain"
                      />
                      {p.captureStage && (
                        <span className="absolute left-2.5 top-2.5 rounded-[5px] border border-line bg-surface px-2 py-1 text-[11px] font-semibold text-fg">
                          {PHOTO_TYPES[p.captureStage]}
                        </span>
                      )}
                    </div>
                    <figcaption className="mt-2 space-y-1 break-words text-xs text-fg-muted">
                      <p className="text-sm font-semibold text-fg">{photoTitle(p)}</p>
                      <p><time dateTime={p.takenAt}>{p.dateLabel}</time>{p.details.title && p.areaLabel ? ` · ${p.areaLabel}` : ""}</p>
                      {p.note && <p className="whitespace-pre-wrap">{p.note}</p>}
                    </figcaption>
                  </figure>
                ))}
              </div>
            </div>
          )}
        </Presence>
      </dialog>
    </TabContent>
  );
}
