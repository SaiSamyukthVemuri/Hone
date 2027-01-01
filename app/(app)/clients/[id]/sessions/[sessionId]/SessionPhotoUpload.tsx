"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { useRegisterVisitSaver, type SaveOutcome } from "@/components/charting-visit-save";
import { useRouter } from "next/navigation";
import { uploadTreatmentImageAction } from "@/app/(app)/clients/[id]/images/actions";
import { validateTreatmentImageUpload } from "@/lib/images/treatment-images";
import {
  runUploadBatch,
  selectUploads,
  type SelectedUpload,
  type UploadCallResult,
  type UploadFileResult,
} from "@/lib/images/upload-batch";

export async function uploadSessionPhotos({ files, clientId, sessionId, upload, makeId, onProgress }: {
  files: readonly File[] | readonly SelectedUpload[];
  clientId: string;
  sessionId: string;
  upload: (fd: FormData) => Promise<UploadCallResult>;
  makeId: () => string;
  onProgress?: (results: UploadFileResult[]) => void;
}) {
  const selected: SelectedUpload[] = files.map((f) => ("uploadId" in f ? f : selectUploads([f], makeId)[0]));
  return runUploadBatch({
    files: selected,
    validate: validateTreatmentImageUpload,
    upload: (file) => {
      const fd = new FormData();
      fd.set("clientId", clientId);
      fd.set("sessionId", sessionId);
      fd.set("uploadId", file.uploadId);
      fd.set("file", file.file);
      return upload(fd);
    },
    onProgress,
  });
}

export function SessionPhotoUpload({ clientId, sessionId }: {
  clientId: string;
  sessionId: string;
}) {
  return <VisitPhotoQueue key={JSON.stringify([clientId, sessionId])} clientId={clientId} sessionId={sessionId} />;
}

function VisitPhotoQueue({ clientId, sessionId }: { clientId: string; sessionId: string }) {
  const router = useRouter();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<UploadFileResult[]>([]);
  const [retry, setRetry] = useState<SelectedUpload[]>([]);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useRegisterVisitSaver("session-photos", "Session photos", rootRef, () => {
    if (!busy && !sending.current) {
      if (retry.length > 0) return Promise.resolve<SaveOutcome>({ status: "held", message: "Some photos could not be confirmed. Retry or discard the pending uploads first." });
      return Promise.resolve<SaveOutcome>({ status: "nothing" });
    }
    return Promise.resolve<SaveOutcome>({ status: "held", message: "Photos are still uploading. Wait for them to finish." });
  });

  async function send(files: readonly File[] | readonly SelectedUpload[], retrying = false) {
    if (files.length === 0 || sending.current) return;
    sending.current = true;
    setConfirmDiscard(false);
    setBusy(true);
    try {
      // Constraint: A new selection must never replace a failed upload's idempotency key.
      const retained = retrying ? [] : retry;
      const pending = retained.map(({ name }): UploadFileResult => ({ name, status: "failed" }));
      const outcome = await uploadSessionPhotos({
        files, clientId, sessionId,
        upload: uploadTreatmentImageAction,
        makeId: () => crypto.randomUUID(),
        onProgress: (next) => setResults([...pending, ...next]),
      });
      setRetry([...retained, ...outcome.retry]);
      if (outcome.anyUploaded) router.refresh();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function onPick(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    void send(files);
  }

  return (
    <div ref={rootRef} data-testid="session-photo-upload" className="flex w-full flex-col gap-3">
      <div>
        <h2>Session photos</h2>
        <p data-intro="">Add treatment photos taken during this visit.</p>
      </div>
      <div data-dropzone="" className="flex flex-wrap items-center justify-between gap-3">
        <div data-intro="">
          <strong>Add treatment photos</strong>
          <p>Choose images from your device. JPG, PNG, WebP, up to 15 MB each.</p>
        </div>
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 dark:bg-white dark:text-neutral-900">
          <span aria-hidden="true">+</span>
          {busy ? "Uploading…" : "Upload photos"}
          <input
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            disabled={busy}
            onChange={onPick}
          />
        </label>
      </div>
      {results.length > 0 && (
        <ul role="status" className="flex flex-col gap-1 text-xs">
          {results.map((r, i) => (
            <li key={`${r.name}:${i}`}>
              {r.name}: {r.status === "uploaded" ? "uploaded" : r.status === "failed" ? (r.error ?? "failed") : r.status === "uploading" ? "uploading…" : "waiting"}
            </li>
          ))}
        </ul>
      )}
      {retry.length > 0 && !busy && (
        <>
        <button type="button" onClick={() => void send(retry, true)} className="self-start text-sm font-medium underline">
          Retry {retry.length === 1 ? "1 photo" : `${retry.length} photos`}
        </button>
        {confirmDiscard ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <p>Stop retrying these photos? Any photos already saved will stay on the chart.</p>
            <button type="button" className="min-h-11 underline" onClick={() => setConfirmDiscard(false)}>Keep retries</button>
            <button type="button" className="min-h-11 underline" onClick={() => {
              setRetry([]);
              setResults((current) => current.filter((r) => r.status === "uploaded"));
              setConfirmDiscard(false);
            }}>Confirm discard</button>
          </div>
        ) : (
          <button type="button" className="min-h-11 self-start text-sm underline" onClick={() => setConfirmDiscard(true)}>Discard retries</button>
        )}
        </>
      )}
    </div>
  );
}
