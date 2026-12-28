"use client";

import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { DeletePhotoButton } from "./DeletePhotoButton";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { getTreatmentImageSignedUrlAction } from "./actions";
import { PhotoNoteEditor } from "./PhotoNoteEditor";
import { Button } from "@/components/ui/button";
import { createPhotoPreviewController, type PhotoPreviewState } from "@/lib/images/photo-preview-controller";
import { useDialogKeyboard } from "@/components/use-dialog-keyboard";
import { useReturnFocus } from "@/components/use-return-focus";
import { PortraitControl } from "./PortraitControl";
import { CaptureStageControl } from "./CaptureStageControl";
import { PhotoUploadForm, usePhotoSessionDateLabel, type SessionAttachOption } from "./PhotoUploadForm";
import { PhotoMarks } from "./PhotoMarks";
import { GridPhoto } from "./GridPhoto";
import { formatStudioDate } from "@/lib/clients/last-visit";
import { PhotoCardEdit, PhotoDetailsEditor } from "./PhotoDetailsEditor";
import { PHOTO_TYPES, type HistoricalPhotoDetails, type PhotoDetails } from "./photo-details";

type Row = {
  id: string;
  clientScope: boolean;
  visitPhoto: boolean;
  captureStage: Exclude<PhotoDetails["kind"], ""> | null;
  sessionDate: string | null;
  createdAt: string;
  previewUrl: string | null;
  thumbUrl: string | null;
  scopeLabel: string;
  areaLabel: string | null;
  note: string | null;
  details: PhotoDetails;
  history: HistoricalPhotoDetails | null;
};

function CapturedPhotoDetails({ details, showKind }: { details: PhotoDetails; showKind: boolean }) {
  return (
    <>
      {details.title && <p className="break-words text-sm font-semibold text-fg">{details.title}</p>}
      {details.takenOn && <time className="text-xs text-fg-muted" dateTime={details.takenOn}>Captured {formatStudioDate(`${details.takenOn}T00:00:00Z`, "UTC")}</time>}
      {showKind && details.kind && <p className="text-xs text-fg-muted">{PHOTO_TYPES[details.kind]}</p>}
    </>
  );
}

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

type Props = {
  clientId: string;
  images: Row[];
  sessionOptions?: SessionAttachOption[];
  portraitImageId?: string | null;
  portraitEnabled?: boolean;
};

const PhotoGallery = memo(function PhotoGallery({
  clientId,
  images,
  sessionOptions = [],
  portraitImageId = null,
  portraitEnabled = false,
  openPreview,
}: Props & { openPreview: (img: Row) => void }) {
  const photoSessionDateLabel = usePhotoSessionDateLabel();

  return (
    <>
      <section className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
          Treatment Photos
        </h2>
        <p className="mt-1 text-xs text-neutral-500">
          Stored privately. Visible to practitioners in this studio. JPEG, PNG,
          or WebP, up to 15 MB.
        </p>
        <PhotoUploadForm clientId={clientId} sessionOptions={sessionOptions} />
      </section>

      {images.length === 0 ? (
        <div className="rounded-lg border border-neutral-200 p-8 text-center dark:border-neutral-700">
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
                <div className="relative">
                  <GridPhoto
                    key={img.id}
                    clientId={clientId}
                    imageId={img.id}
                    previewUrl={img.previewUrl}
                    thumbUrl={img.thumbUrl}
                    onOpen={() => openPreview(img)}
                  />
                  {(img.clientScope || img.visitPhoto || img.history) && (
                    <PhotoCardEdit
                      clientId={clientId}
                      imageId={img.id}
                      details={img.details}
                      history={img.history}
                      label={img.details.title || img.areaLabel || img.scopeLabel}
                    />
                  )}
                </div>
                <div>
                  <CapturedPhotoDetails details={img.details} showKind={!img.visitPhoto} />
                  {img.sessionDate ? (
                    <>
                      <p
                        className="truncate text-sm font-medium"
                        title={`Session ${photoSessionDateLabel(img.sessionDate)}`}
                      >
                        Session {photoSessionDateLabel(img.sessionDate)}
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
                {img.history ? (
                  img.note && <p className="whitespace-pre-wrap break-words text-xs text-fg-muted">{img.note}</p>
                ) : <PhotoNoteEditor
                  imageId={img.id}
                  clientId={clientId}
                  note={img.note}
                />}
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
                  {!img.history && (img.clientScope || img.visitPhoto) && (
                    <DeletePhotoButton
                      clientId={clientId}
                      imageId={img.id}
                      thumbnail={img.thumbUrl}
                      label={`${img.details.title || img.areaLabel || img.scopeLabel} from ${photoSessionDateLabel(img.createdAt)}`}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p className="text-xs text-neutral-500">
        Stored privately. Visible to practitioners in this studio.
      </p>
    </>
  );
});

export function TreatmentImagesManager(props: Props) {
  const { clientId, images } = props;
  const photoSessionDateLabel = usePhotoSessionDateLabel();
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

  const openPreview = useCallback((img: Row) => {
    previewOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setModal(img);
    void previewRequests.current?.open(img.id);
  }, []);

  return (
    <div ref={galleryFocusRef} tabIndex={-1} role="region" aria-label="Treatment photos" className="flex flex-col gap-6">
      <PhotoGallery {...props} openPreview={openPreview} />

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
                {modalPhoto && <CapturedPhotoDetails details={modalPhoto.details} showKind={!modalPhoto.visitPhoto} />}
                {modal.sessionDate ? (
                  <>
                    <p
                      className="truncate text-sm font-medium"
                      title={`Session ${photoSessionDateLabel(modal.sessionDate)}`}
                    >
                      Session {photoSessionDateLabel(modal.sessionDate)}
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
                    scopeLabel={(modalPhoto ?? modal).scopeLabel}
                    areaLabel={(modalPhoto ?? modal).areaLabel}
                  />
                </div>
                {modalPhoto?.details.note && <p className="whitespace-pre-wrap break-words text-sm text-fg">{modalPhoto.details.note}</p>}
                {modalPhoto && (modalPhoto.clientScope || modalPhoto.visitPhoto || modalPhoto.history) && (
                  <PhotoDetailsEditor imageId={modalPhoto.id} clientId={clientId} details={modalPhoto.details} history={modalPhoto.history} />
                )}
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
                <PhotoMarks key={JSON.stringify([clientId, modal.id, currentPreview?.generation])}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={modalUrl}
                    alt="Treatment photo"
                    onError={() => previewRequests.current?.onImageError(modal.id, currentPreview?.generation ?? -1)}
                    className="block max-h-[70vh] w-auto max-w-full rounded-md object-contain"
                  />
                </PhotoMarks>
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
