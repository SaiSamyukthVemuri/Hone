export const TREATMENT_IMAGES_BUCKET = "treatment-images";

export const TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS = 60;

export const TREATMENT_IMAGE_MAX_BYTES = 15 * 1024 * 1024;

export const TREATMENT_IMAGE_ALLOWED_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export type TreatmentImageContentType =
  (typeof TREATMENT_IMAGE_ALLOWED_TYPES)[number];

const EXT_BY_TYPE: Record<TreatmentImageContentType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export type UploadValidationResult =
  | { ok: true; contentType: TreatmentImageContentType }
  | { ok: false; error: string };

export function validateTreatmentImageUpload(input: {
  contentType: string;
  sizeBytes: number;
}): UploadValidationResult {
  const ct = (input.contentType || "").toLowerCase().trim();
  if (!TREATMENT_IMAGE_ALLOWED_TYPES.includes(ct as TreatmentImageContentType)) {
    return { ok: false, error: "Only JPEG, PNG, or WebP images are allowed." };
  }
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    return { ok: false, error: "Image file is empty." };
  }
  if (input.sizeBytes > TREATMENT_IMAGE_MAX_BYTES) {
    return { ok: false, error: "Image is larger than the 15 MB limit." };
  }
  return { ok: true, contentType: ct as TreatmentImageContentType };
}

export function sanitizeFilename(name: string | null | undefined): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(/[^A-Za-z0-9._ -]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : "image";
}

export function buildTreatmentImagePath(input: {
  studioId: string;
  clientId: string;
  id: string;
  contentType: TreatmentImageContentType;
}): string {
  const ext = EXT_BY_TYPE[input.contentType];
  return `${input.studioId}/${input.clientId}/${input.id}.${ext}`;
}

const ALLOWED_FILENAME = /^[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$/;

export type PathValidationResult =
  | { ok: true }
  | { ok: false; reason: string };

export function validateTreatmentImagePath(input: {
  expectedStudioId: string;
  rowStudioId: string;
  rowClientId: string;
  storageBucket: string;
  storagePath: string;
}): PathValidationResult {
  if (input.storageBucket !== TREATMENT_IMAGES_BUCKET) {
    return { ok: false, reason: "wrong_bucket" };
  }
  if (!input.expectedStudioId || input.rowStudioId !== input.expectedStudioId) {
    return { ok: false, reason: "studio_mismatch" };
  }
  const path = input.storagePath ?? "";
  if (path.length === 0 || path.length > 512) {
    return { ok: false, reason: "bad_length" };
  }
  if (/\s/.test(path) || path.includes("\\")) {
    return { ok: false, reason: "illegal_chars" };
  }
  if (path.includes("..") || /%2e|%2f|%5c/i.test(path)) {
    return { ok: false, reason: "traversal" };
  }
  const segments = path.split("/");
  if (segments.length !== 3) {
    return { ok: false, reason: "segment_count" };
  }
  const [studioSeg, clientSeg, filename] = segments;
  if (studioSeg !== input.rowStudioId) {
    return { ok: false, reason: "path_studio_mismatch" };
  }
  if (clientSeg !== input.rowClientId) {
    return { ok: false, reason: "path_client_mismatch" };
  }
  if (!ALLOWED_FILENAME.test(filename)) {
    return { ok: false, reason: "bad_filename" };
  }
  return { ok: true };
}

export const TREATMENT_IMAGE_THUMB_MAX_EDGE = 1024;
export const TREATMENT_IMAGE_THUMB_QUALITY = 80;
export const TREATMENT_IMAGE_THUMB_CONTENT_TYPE = "image/webp" as const;
export const TREATMENT_IMAGE_THUMB_CACHE_CONTROL = "31536000";

const THUMB_SUFFIX = ".thumb.webp";

export function buildTreatmentImageThumbPath(
  originalStoragePath: string,
): string | null {
  const path = originalStoragePath ?? "";
  const segments = path.split("/");
  if (segments.length !== 3) return null;
  const [studioSeg, clientSeg, filename] = segments;
  if (!ALLOWED_FILENAME.test(filename)) return null;
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return null;
  const base = filename.slice(0, dot);
  const thumbFilename = `${base}${THUMB_SUFFIX}`;
  if (!ALLOWED_FILENAME.test(thumbFilename)) return null;
  return `${studioSeg}/${clientSeg}/${thumbFilename}`;
}

export function selectGridImageSource(input: {
  previewUrl: string | null;
  thumbUrl: string | null;
  thumbFailed: boolean;
  broken: boolean;
}): { src: string | null; showPreview: boolean; usingThumb: boolean } {
  const showPreview = !!input.previewUrl && !input.broken;
  const usingThumb = !!input.thumbUrl && !input.thumbFailed;
  return {
    src: usingThumb ? input.thumbUrl : input.previewUrl,
    showPreview,
    usingThumb,
  };
}
