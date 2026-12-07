"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import { FormattedDateTime } from "@/components/formatted-date-time";
import {
  uploadTreatmentImageAction,
  getTreatmentImageSignedUrlAction,
  archiveTreatmentImageAction,
  updateTreatmentImageNoteAction,
} from "./actions";
import { TREATMENT_NOTE_MAX_LENGTH } from "./note-constants";
import { Button, buttonClasses } from "@/components/ui/button";
import { createPhotoPreviewController, type PhotoPreviewState } from "@/lib/images/photo-preview-controller";
import { useDialogKeyboard } from "@/components/use-dialog-keyboard";
import { useReturnFocus } from "@/components/use-return-focus";
import { PortraitControl } from "./PortraitControl";
import { canLabelPhotoAttachment } from "./photo-context";
import { CaptureStageControl } from "./CaptureStageControl";
import {
  validateTreatmentImageUpload,
} from "@/lib/images/treatment-images";
import { runUploadBatch, selectUploads, type SelectedUpload, type UploadFileResult } from "@/lib/images/upload-batch";
import { GridPhoto } from "./GridPhoto";

type Row = {
  id: string;
  clientScope: boolean;
  visitPhoto: boolean;
  captureStage: "before" | "after" | null;
  sessionDate: string | null;
  createdAt: string;
  previewUrl: string | null;
  thumbUrl: string | null;
  scopeLabel: string;
  areaLabel: string | null;
  note: string | null;
};

export type SessionAttachOption = {
  id: string;
  startedAt: string;
  recordStatus: string | null;
  blocks: { id: string; areaLabel: string }[];
};

type PhotoContextKind = "client" | "session" | "block";

const CAPTURE_STAGE_SUMMARY = {
  before: "Labelled: Before treatment.",
  after: "Labelled: After treatment.",
} as const;

function ContextTags({
  scopeLabel,
  areaLabel,
}: {
  scopeLabel: string;
  areaLabel: string | null;
}) {
  const badge =
    "rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300";
  return (
    <div className="flex flex-wrap gap-1">
      <span className={badge}>{scopeLabel}</span>
      {areaLabel && <span className={badge}>{areaLabel}</span>}
      <span className="rounded-full px-2 py-0.5 text-[11px] font-medium text-neutral-400">
        Clinical reference
      </span>
    </div>
  );
}

function PhotoNoteEditor({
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

export function TreatmentImagesManager({
  clientId,
  images,
  sessionOptions = [],
  portraitImageId = null,
  portraitEnabled = false,
}: {
  clientId: string;
  images: Row[];
  sessionOptions?: SessionAttachOption[];
  portraitImageId?: string | null;
  portraitEnabled?: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<SelectedUpload[]>([]);
  const [uploading, setUploading] = useState(false);
  const [fileResults, setFileResults] = useState<UploadFileResult[]>([]);
  const [retryPending, setRetryPending] = useState(false);

  const hasSessions = sessionOptions.length > 0;
  const [contextKind, setContextKind] = useState<PhotoContextKind>("client");
  const [ctxSessionId, setCtxSessionId] = useState<string>("");
  const [captureStage, setCaptureStage] = useState<"" | "before" | "after">("");
  const [ctxBlockId, setCtxBlockId] = useState<string>("");
  const ctxSession = sessionOptions.find((s) => s.id === ctxSessionId) ?? null;
  const ctxBlocks = ctxSession?.blocks ?? [];
  const canLabelUpload = canLabelPhotoAttachment(contextKind, ctxSession);
  const sessionDateLabel = (iso: string): string => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "session" : d.toLocaleDateString();
  };

  const [modal, setModal] = useState<Row | null>(null);
  const [preview, setPreview] = useState<PhotoPreviewState | null>(null);
  const previewOpener = useRef<HTMLElement | null>(null);
  const { anchorRef: galleryFocusRef, arm: returnToGallery } = useReturnFocus<HTMLDivElement>(modal !== null);
  const previewRequests = useRef<ReturnType<typeof createPhotoPreviewController> | null>(null);
  if (!previewRequests.current) {
    previewRequests.current = createPhotoPreviewController({
      request: (imageId) => getTreatmentImageSignedUrlAction({ imageId }),
      write: setPreview,
    });
  }
  const currentPreview = preview?.imageId === modal?.id ? preview : null;
  const modalUrl = currentPreview?.url ?? null;
  const modalLoading = currentPreview?.status === "loading";
  const modalError = currentPreview?.status === "error";

  useEffect(() => () => previewRequests.current?.dispose(), []);

  const closePreview = useCallback(() => {
    if (previewOpener.current && !previewOpener.current.isConnected) returnToGallery();
    previewRequests.current?.close();
    setModal(null);
  }, [returnToGallery]);
  const modalPhoto = modal ? images.find((image) => image.id === modal.id) ?? null : null;

  const { panelRef } = useDialogKeyboard<HTMLDivElement>({
    open: modal !== null,
    busy: false,
    onClose: closePreview,
  });

  function onPick(e: ChangeEvent<HTMLInputElement>) {
    setError(null);
    setFileResults([]);
    setRetryPending(false);
    setSelectedFiles(selectUploads(Array.from(e.target.files ?? []), () => crypto.randomUUID()));
  }

  async function onUpload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const files = selectedFiles;
    if (files.length === 0) {
      setError("Choose one or more images first.");
      return;
    }

    const context: Record<string, string> = { clientId };
    if (contextKind === "session") {
      if (!ctxSessionId) {
        setError("Choose a session, or switch to Client photo.");
        return;
      }
      context.sessionId = ctxSessionId;
    } else if (contextKind === "block") {
      if (!ctxSessionId || !ctxBlockId) {
        setError("Choose a treatment area, or switch to Client photo.");
        return;
      }
      context.sessionId = ctxSessionId;
      context.sessionBlockId = ctxBlockId;
    }

    setUploading(true);
    const outcome = await runUploadBatch({
      files,
      validate: validateTreatmentImageUpload,
      upload: (file) => {
        const fd = new FormData();
        for (const [k, val] of Object.entries(context)) fd.set(k, val);
        if (canLabelUpload && captureStage) fd.set("captureStage", captureStage);
        fd.set("uploadId", file.uploadId);
        fd.set("file", file.file);
        return uploadTreatmentImageAction(fd);
      },
      onProgress: setFileResults,
    });
    setUploading(false);
    setSelectedFiles(outcome.retry);
    setRetryPending(outcome.retry.length > 0);
    if (outcome.results.every((r) => r.status === "uploaded")) {
      setContextKind("client");
      setCtxSessionId("");
      setCtxBlockId("");
      setCaptureStage("");
    }
    if (outcome.anyUploaded) router.refresh();
  }

  function openPreview(img: Row) {
    previewOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setModal(img);
    void previewRequests.current?.open(img.id);
  }

  async function onArchive(id: string) {
    setError(null);
    setBusyId(id);
    let res: Awaited<ReturnType<typeof archiveTreatmentImageAction>>;
    try {
      res = await archiveTreatmentImageAction({ imageId: id, clientId });
    } catch {
      setBusyId(null);
      setError("Could not reach Hone to archive this photo. Reload the page and check before trying again.");
      return;
    }
    setBusyId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    router.refresh();
  }

  return (
    <div ref={galleryFocusRef} tabIndex={-1} role="region" aria-label="Treatment photos" className="flex flex-col gap-6">
      <section className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
          Treatment Photos
        </h2>
        <p className="mt-1 text-xs text-neutral-500">
          Stored privately. Visible to practitioners in this studio. JPEG, PNG,
          or WebP, up to 15 MB.
        </p>
        <form onSubmit={(e) => void onUpload(e)} className="mt-3 flex flex-col gap-3">
          {hasSessions ? (
            <fieldset disabled={uploading} className="flex flex-col gap-2 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
              <legend className="px-1 text-xs font-medium text-neutral-500">
                Photo context
              </legend>
              <div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:gap-4">
                {(
                  [
                    ["client", "Client photo"],
                    ["session", "Session photo"],
                    ["block", "Treatment area photo"],
                  ] as const
                ).map(([value, label]) => (
                  <label
                    key={value}
                    className="flex min-h-[44px] items-center gap-2 text-sm text-neutral-700 dark:text-neutral-200"
                  >
                    <input
                      type="radio"
                      name="contextKind"
                      value={value}
                      checked={contextKind === value}
                      onChange={() => {
                        setContextKind(value);
                        setError(null);
                      }}
                    />
                    {label}
                  </label>
                ))}
              </div>

              {(contextKind === "session" || contextKind === "block") && (
                <label className="flex flex-col gap-1 text-xs text-neutral-500">
                  Session
                  <select
                    value={ctxSessionId}
                    onChange={(e) => {
                      setCtxSessionId(e.target.value);
                      setCtxBlockId("");
                    }}
                    className="min-h-[44px] w-full rounded-md border border-neutral-300 px-2 py-2 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  >
                    <option value="">Select a session…</option>
                    {sessionOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        Session on {sessionDateLabel(s.startedAt)}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {contextKind === "block" &&
                ctxSessionId &&
                (ctxBlocks.length > 0 ? (
                  <label className="flex flex-col gap-1 text-xs text-neutral-500">
                    Treatment area
                    <select
                      value={ctxBlockId}
                      onChange={(e) => setCtxBlockId(e.target.value)}
                      className="min-h-[44px] w-full rounded-md border border-neutral-300 px-2 py-2 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                    >
                      <option value="">Select a treatment area…</option>
                      {ctxBlocks.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.areaLabel}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <p className="text-xs text-neutral-500">
                    No treatment areas recorded for this session.
                  </p>
                ))}

              {canLabelUpload && (
                <div
                  role="radiogroup"
                  aria-label="Taken before or after treatment"
                  className="flex flex-wrap gap-x-4"
                  data-testid="upload-capture-stage"
                >
                  {(
                    [
                      ["", "Not labelled"],
                      ["before", "Before treatment"],
                      ["after", "After treatment"],
                    ] as const
                  ).map(([value, label]) => (
                    <label
                      key={value || "none"}
                      className="flex min-h-[44px] items-center gap-2 text-sm text-neutral-700 dark:text-neutral-200"
                    >
                      <input
                        type="radio"
                        name="captureStage"
                        value={value}
                        checked={captureStage === value}
                        onChange={() => setCaptureStage(value)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              )}

              <p className="text-xs text-neutral-400" data-testid="upload-attach-summary">
                {contextKind === "client"
                  ? "Will attach as: Client photo."
                  : contextKind === "session"
                    ? ctxSession
                      ? `Will attach as: Session photo: Session on ${sessionDateLabel(ctxSession.startedAt)}.`
                      : "Will attach as: Session photo: choose a session."
                    : ctxBlockId && ctxSession
                      ? `Will attach as: Treatment area photo, ${ctxBlocks.find((b) => b.id === ctxBlockId)?.areaLabel ?? ""}, Session on ${sessionDateLabel(ctxSession.startedAt)}.`
                      : "Will attach as: Treatment area photo: choose a session and area."}
                {canLabelUpload && captureStage
                  ? ` ${CAPTURE_STAGE_SUMMARY[captureStage]}`
                  : null}
              </p>
            </fieldset>
          ) : (
            <p className="text-xs text-neutral-500">
              No sessions yet for this client: photos attach to the client.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <label className={buttonClasses({ className: "min-h-[44px] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent" })}>
              Take photo
              <input
                type="file"
                name="cameraFile"
                aria-label="Take a treatment photo"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                disabled={uploading}
                onChange={onPick}
                className="absolute inset-0 h-full min-h-[44px] w-full cursor-pointer opacity-0 disabled:cursor-wait"
              />
            </label>
            <label className={buttonClasses({ className: "min-h-[44px] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent" })}>
              Choose images
              <input
                type="file"
                name="file"
                aria-label="Choose treatment images"
                multiple
                accept="image/jpeg,image/png,image/webp"
                disabled={uploading}
                onChange={onPick}
                className="absolute inset-0 h-full min-h-[44px] w-full cursor-pointer opacity-0 disabled:cursor-wait"
              />
            </label>
          <span className="text-sm text-neutral-600 dark:text-neutral-300">
            {selectedFiles.length > 0 ? (
              <span className="font-medium">
                {selectedFiles.length} image
                {selectedFiles.length === 1 ? "" : "s"}{" "}
                {retryPending ? "not uploaded yet" : "selected"}
              </span>
            ) : (
              "No images chosen yet."
            )}
          </span>
          <Button
            type="submit"
            variant="primary"
            size="md"
            disabled={selectedFiles.length === 0}
            pending={uploading}
            busyLabel="Uploading…"
          >
            {uploading
              ? "Uploading…"
              : retryPending
                ? selectedFiles.length > 1
                  ? `Retry ${selectedFiles.length} failed uploads`
                  : "Retry failed upload"
                : selectedFiles.length > 1
                ? `Attach ${selectedFiles.length} images`
                : "Attach image"}
          </Button>
          </div>
          {fileResults.length > 0 && (
            <ul className="mt-3 flex flex-col gap-1">
              {fileResults.map((f, i) => (
                <li
                  key={`${f.name}-${i}`}
                  className="flex items-center justify-between gap-3 text-xs"
                >
                  <span className="truncate text-neutral-600 dark:text-neutral-300">
                    {f.name}
                  </span>
                  <span
                    className={
                      f.status === "uploaded"
                        ? "shrink-0 text-green-600 dark:text-green-400"
                        : f.status === "failed"
                          ? "shrink-0 text-red-600 dark:text-red-400"
                          : "shrink-0 text-neutral-500"
                    }
                  >
                    {f.status === "pending" && "Waiting"}
                    {f.status === "uploading" && "Uploading…"}
                    {f.status === "uploaded" && (f.note ? `✓ Uploaded (${f.note})` : "✓ Uploaded")}
                    {f.status === "failed" && `✗ ${f.error ?? "Failed"}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </form>
        {error && (
          <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>
        )}
      </section>

      {images.length === 0 ? (
        <div className="rounded-lg border border-dashed border-neutral-300 p-8 text-center dark:border-neutral-700">
          <p className="text-sm font-medium">No treatment photos yet</p>
          <p className="mt-1 text-sm text-neutral-500">
            Attach a photo to keep visual treatment references with this client.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {images.map((img) => {
            return (
              <div
                key={img.id}
                className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
              >
                <GridPhoto
                  key={img.id}
                  clientId={clientId}
                  imageId={img.id}
                  previewUrl={img.previewUrl}
                  thumbUrl={img.thumbUrl}
                  onOpen={() => openPreview(img)}
                />
                <div>
                  {img.sessionDate ? (
                    <>
                      <p
                        className="truncate text-sm font-medium"
                        title={`Session ${sessionDateLabel(img.sessionDate)}`}
                      >
                        Session {sessionDateLabel(img.sessionDate)}
                      </p>
                      <p className="mt-0.5 text-xs text-neutral-500">
                        Uploaded <FormattedDateTime iso={img.createdAt} />
                      </p>
                    </>
                  ) : (
                    <p className="text-sm font-medium">
                      Uploaded <FormattedDateTime iso={img.createdAt} />
                    </p>
                  )}
                </div>
                <ContextTags
                  scopeLabel={img.scopeLabel}
                  areaLabel={img.areaLabel}
                />
                <PhotoNoteEditor
                  imageId={img.id}
                  clientId={clientId}
                  note={img.note}
                />
                {portraitEnabled && <PortraitControl clientId={clientId} imageId={img.id} clientScope={img.clientScope} isPortrait={img.id === portraitImageId} />}
                <CaptureStageControl clientId={clientId} imageId={img.id} visitPhoto={img.visitPhoto} stage={img.captureStage} />
                <div className="flex gap-3 text-xs">
                  <Button
                    variant="quiet"
                    size="sm"
                    onClick={() => openPreview(img)}
                    className="underline"
                  >
                    View larger
                  </Button>
                  <Button
                    variant="quiet"
                    size="sm"
                    onClick={() => void onArchive(img.id)}
                    pending={busyId === img.id}
                    busyLabel="Archiving…"
                    className="underline"
                  >
                    Archive
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p className="text-xs text-neutral-500">
        Stored privately. Visible to practitioners in this studio.
      </p>

      {modal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Treatment photo preview"
          onClick={closePreview}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div
            ref={panelRef}
            data-testid="photo-preview-panel"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-full w-full max-w-2xl flex-col overflow-auto rounded-lg bg-white p-4 dark:bg-neutral-900"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                {modal.sessionDate ? (
                  <>
                    <p
                      className="truncate text-sm font-medium"
                      title={`Session ${sessionDateLabel(modal.sessionDate)}`}
                    >
                      Session {sessionDateLabel(modal.sessionDate)}
                    </p>
                    <p className="text-xs text-neutral-500">
                      Uploaded <FormattedDateTime iso={modal.createdAt} />
                    </p>
                  </>
                ) : (
                  <p className="text-sm font-medium">
                    Uploaded <FormattedDateTime iso={modal.createdAt} />
                  </p>
                )}
                <div className="mt-1">
                  <ContextTags
                    scopeLabel={modal.scopeLabel}
                    areaLabel={modal.areaLabel}
                  />
                </div>
                <PhotoNoteEditor
                  imageId={modal.id}
                  clientId={clientId}
                  note={modal.note}
                />
                {modalPhoto && (
                  <CaptureStageControl
                    clientId={clientId}
                    imageId={modalPhoto.id}
                    visitPhoto={modalPhoto.visitPhoto}
                    stage={modalPhoto.captureStage}
                  />
                )}
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={closePreview}
                aria-label="Close preview"
                className="shrink-0"
              >
                Close
              </Button>
            </div>
            <div className="mt-3 flex min-h-[200px] items-center justify-center">
              {modalLoading ? (
                <p className="text-sm text-neutral-500">Loading preview…</p>
              ) : modalUrl && !modalError ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={`${modal.id}:${currentPreview?.generation}`}
                  src={modalUrl}
                  alt="Treatment photo"
                  onError={() => previewRequests.current?.onImageError(modal.id, currentPreview?.generation ?? -1)}
                  className="max-h-[70vh] w-auto rounded-md object-contain"
                />
              ) : (
                <p className="text-sm text-neutral-400">Image not available</p>
              )}
            </div>
            <p className="mt-3 text-xs text-neutral-500">
              Stored privately. Visible to practitioners in this studio.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
