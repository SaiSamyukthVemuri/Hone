import type { UploadValidationResult } from "@/lib/images/treatment-images";

export type UploadFileStatus = "pending" | "uploading" | "uploaded" | "failed";

export type UploadFileResult = {
  name: string;
  status: UploadFileStatus;
  error?: string;
  note?: string;
};

export type UploadBatchFile = { name: string; type: string; size: number };

export type SelectedUpload = UploadBatchFile & { file: File; uploadId: string };

export function selectUploads<T extends UploadBatchFile>(
  files: readonly T[],
  makeId: () => string,
): Array<{ name: string; type: string; size: number; file: T; uploadId: string }> {
  return files.map((file) => ({ name: file.name, type: file.type, size: file.size, file, uploadId: makeId() }));
}

export type UploadCallResult = { ok: true; labelNotSaved?: true; detailsNotSaved?: true } | { ok: false; error: string };

export type UploadBatchOutcome<F> = {
  results: UploadFileResult[];
  retry: F[];
  anyUploaded: boolean;
};

export const UPLOAD_THREW_ERROR = "Upload failed. Please try again.";
export const LABEL_NOT_SAVED_NOTE = "label not saved; set it on the photo";
export const DETAILS_NOT_SAVED_NOTE = "new details not saved; edit the photo";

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
    const v = validate({ contentType: file.type, sizeBytes: file.size });
    if (!v.ok) {
      set(i, "failed", v.error);
      continue;
    }
    set(i, "uploading");
    try {
      const res = await upload(file);
      if (res.ok) {
        set(i, "uploaded", undefined, res.detailsNotSaved ? DETAILS_NOT_SAVED_NOTE : res.labelNotSaved ? LABEL_NOT_SAVED_NOTE : undefined);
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
