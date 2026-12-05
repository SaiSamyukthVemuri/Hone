// HON-43 upload/progress/retry. Runs one batch of treatment-photo uploads,
// one server call per file, and reports which files can be retried.
//
// A file whose upload fails (the action refused it or the request threw, for
// example on a dropped phone connection) is returned in `retry` so the screen
// can keep it selected. On a phone it may have come straight from the camera
// and exist nowhere else; clearing it would force a retake. A file the
// validator rejects is not retryable: it would fail the same way again.
// Uploaded files are never returned, so a retry cannot store a photo twice.

import type { UploadValidationResult } from "@/lib/images/treatment-images";

export type UploadFileStatus = "pending" | "uploading" | "uploaded" | "failed";

export type UploadFileResult = {
  name: string;
  status: UploadFileStatus;
  error?: string;
  // 0232: stored, but the chosen capture-stage label was not saved.
  note?: string;
};

export type UploadBatchFile = { name: string; type: string; size: number };

// A picked file plus the id it keeps for every attempt (Codex P2 on #1951). If
// the response to an upload is lost after the server stored the photo, Retry
// resends the SAME id and the server recognises the photo instead of storing a
// duplicate. The id is made ONCE, at selection, never per attempt.
export type SelectedUpload = UploadBatchFile & { file: File; uploadId: string };

export function selectUploads<T extends UploadBatchFile>(
  files: readonly T[],
  makeId: () => string,
): Array<{ name: string; type: string; size: number; file: T; uploadId: string }> {
  return files.map((file) => ({ name: file.name, type: file.type, size: file.size, file, uploadId: makeId() }));
}

export type UploadCallResult = { ok: true; labelNotSaved?: true } | { ok: false; error: string };

export type UploadBatchOutcome<F> = {
  results: UploadFileResult[];
  retry: F[];
  anyUploaded: boolean;
};

export const UPLOAD_THREW_ERROR = "Upload failed. Please try again.";
export const LABEL_NOT_SAVED_NOTE = "label not saved; set it on the photo";

export async function runUploadBatch<F extends UploadBatchFile>({
  files,
  validate,
  upload,
  onProgress,
}: {
  files: readonly F[];
  validate: (input: { contentType: string; sizeBytes: number }) => UploadValidationResult;
  upload: (file: F) => Promise<UploadCallResult>;
  onProgress?: (results: UploadFileResult[]) => void;
}): Promise<UploadBatchOutcome<F>> {
  const results: UploadFileResult[] = files.map((f) => ({ name: f.name, status: "pending" }));
  const retry: F[] = [];
  let anyUploaded = false;
  const report = () => onProgress?.(results.map((r) => ({ ...r })));
  const set = (i: number, status: UploadFileStatus, error?: string, note?: string) => {
    const next: UploadFileResult = { name: results[i].name, status };
    if (error !== undefined) next.error = error;
    if (note !== undefined) next.note = note;
    results[i] = next;
    report();
  };

  report();
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    // Same rules the server enforces (it re-validates every file). An invalid
    // file fails on its own and never blocks the valid ones.
    const v = validate({ contentType: file.type, sizeBytes: file.size });
    if (!v.ok) {
      set(i, "failed", v.error);
      continue;
    }
    set(i, "uploading");
    try {
      const res = await upload(file);
      if (res.ok) {
        set(i, "uploaded", undefined, res.labelNotSaved ? LABEL_NOT_SAVED_NOTE : undefined);
        anyUploaded = true;
      } else {
        set(i, "failed", res.error);
        retry.push(file);
      }
    } catch {
      set(i, "failed", UPLOAD_THREW_ERROR);
      retry.push(file);
    }
  }
  return { results: results.map((r) => ({ ...r })), retry, anyUploaded };
}
