"use client";

import { useState, type ChangeEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { OnlyOnceStarted } from "@/components/forms/only-once-started";
import { Button, buttonClasses } from "@/components/ui/button";
import { validateTreatmentImageUpload } from "@/lib/images/treatment-images";
import { runUploadBatch, selectUploads, type SelectedUpload, type UploadFileResult } from "@/lib/images/upload-batch";
import { canLabelPhotoAttachment } from "./photo-context";
import { uploadTreatmentImageAction } from "./actions";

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

export function photoSessionDateLabel(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "session" : d.toLocaleDateString();
}

export function PhotoUploadForm({ clientId, sessionOptions = [], onBusyChange }: {
  clientId: string;
  sessionOptions?: SessionAttachOption[];
  onBusyChange?: (busy: boolean) => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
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
    onBusyChange?.(true);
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
    onBusyChange?.(false);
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

  return (
    <>
        <form onSubmit={onUpload} className="mt-3 flex flex-col gap-3">
          <OnlyOnceStarted>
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
                        Session on {photoSessionDateLabel(s.startedAt)}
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
                      ? `Will attach as: Session photo: Session on ${photoSessionDateLabel(ctxSession.startedAt)}.`
                      : "Will attach as: Session photo: choose a session."
                    : ctxBlockId && ctxSession
                      ? `Will attach as: Treatment area photo, ${ctxBlocks.find((b) => b.id === ctxBlockId)?.areaLabel ?? ""}, Session on ${photoSessionDateLabel(ctxSession.startedAt)}.`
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
          </OnlyOnceStarted>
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
    </>
  );
}
