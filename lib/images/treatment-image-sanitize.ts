import "server-only";
import sharp from "sharp";
import {
  TREATMENT_IMAGE_ALLOWED_TYPES,
  TREATMENT_IMAGE_THUMB_MAX_EDGE,
  TREATMENT_IMAGE_THUMB_QUALITY,
  type TreatmentImageContentType,
} from "./treatment-images";

const FORMAT_TO_TYPE: Record<string, TreatmentImageContentType> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function supportedRasterHeader(bytes: Buffer): TreatmentImageContentType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
    return "image/png";
  }
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

const MAX_INPUT_PIXELS = 100_000_000;

const GENERIC_ERROR = "Upload a valid JPEG, PNG, or WebP image.";

export type SanitizeResult =
  | {
      ok: true;
      bytes: Buffer;
      contentType: TreatmentImageContentType;
      thumbBytes: Buffer | null;
    }
  | { ok: false; error: string };

export async function sanitizeTreatmentImage(input: {
  bytes: Buffer;
  declaredContentType: TreatmentImageContentType;
}): Promise<SanitizeResult> {
  if (!input.bytes || input.bytes.length === 0) {
    return { ok: false, error: GENERIC_ERROR };
  }

  const headerType = supportedRasterHeader(input.bytes);
  if (!headerType || headerType !== input.declaredContentType) {
    return { ok: false, error: GENERIC_ERROR };
  }

  let detectedType: TreatmentImageContentType | undefined;
  try {
    const meta = await sharp(input.bytes, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: "error",
    }).metadata();
    detectedType = meta.format ? FORMAT_TO_TYPE[meta.format] : undefined;
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }

  if (!detectedType || !TREATMENT_IMAGE_ALLOWED_TYPES.includes(detectedType)) {
    return { ok: false, error: GENERIC_ERROR };
  }
  if (detectedType !== input.declaredContentType) {
    return { ok: false, error: GENERIC_ERROR };
  }

  try {
    const base = sharp(input.bytes, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: "error",
    }).rotate();

    const thumbPipeline = base.clone();

    let bytes: Buffer;
    if (detectedType === "image/jpeg") {
      bytes = await base.jpeg({ quality: 90 }).toBuffer();
    } else if (detectedType === "image/png") {
      bytes = await base.png({ compressionLevel: 9 }).toBuffer();
    } else {
      bytes = await base.webp({ quality: 90 }).toBuffer();
    }

    if (!bytes || bytes.length === 0) {
      return { ok: false, error: GENERIC_ERROR };
    }

    let thumbBytes: Buffer | null = null;
    try {
      const candidate = await thumbPipeline
        .resize({
          width: TREATMENT_IMAGE_THUMB_MAX_EDGE,
          height: TREATMENT_IMAGE_THUMB_MAX_EDGE,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: TREATMENT_IMAGE_THUMB_QUALITY })
        .toBuffer();
      if (candidate && candidate.length > 0 && candidate.length < bytes.length) {
        thumbBytes = candidate;
      }
    } catch {
      thumbBytes = null;
    }

    return { ok: true, bytes, contentType: detectedType, thumbBytes };
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
}
