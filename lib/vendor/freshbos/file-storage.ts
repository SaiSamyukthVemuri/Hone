/**
 * @license MIT
 * Vendored from Freshbos (https://github.com/wesbos/freshbos) at commit 80e65030bbfa26f36030f5687bbed747009303db,
 * file src/server/file-storage.ts. MIT License, Copyright (c) 2026 Freshbos contributors.
 * See lib/vendor/freshbos/LICENSE. Changes from upstream: none (verbatim). Hone uses only sniffMediaType, safeFilename and the upload limits; the R2 FileStorage interface is replaced by Supabase Storage.
 */
/* eslint-disable hone-comments/no-comments -- upstream source kept verbatim; see lib/vendor/freshbos/UPSTREAM.md */
/**
 * Storage for uploaded and generated files, kept in the R2 bucket bound as FILES (cloudflare.config.ts).
 * Keys always come from the database, never from a URL.
 */
export interface StoredObject {
  body: Uint8Array | ReadableStream;
  size?: number;
}

export interface FileStorage {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  delete?(key: string): Promise<void>;
}

/** Upload size limit. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Media types we accept for upload, mapped to a file extension. */
export const ALLOWED_UPLOAD_TYPES: Record<string, string> = {
  "application/pdf": ".pdf",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/heic": ".heic",
  "image/heif": ".heif",
};

/** Media types that are safe to render inline in the browser. Everything else is served as an attachment. */
export const INLINE_SAFE_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

function startsWith(bytes: Uint8Array, sig: number[], offset = 0): boolean {
  if (bytes.length < offset + sig.length) return false;
  return sig.every((b, i) => bytes[offset + i] === b);
}

/** Detects the media type from magic bytes. Returns null for anything not on the allowlist. */
export function sniffMediaType(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf"; // %PDF-
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif"; // GIF8
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8))
    return "image/webp";
  if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(brand))
      return brand.startsWith("hei") || brand.startsWith("hev") ? "image/heic" : "image/heif";
  }
  return null;
}

export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  return (
    base
      .replaceAll(/[^a-zA-Z0-9._-]/g, "_")
      .replace(/^\.+/, "")
      .slice(0, 120) || "file"
  );
}

/** Headers for serving a stored file to an authenticated user. */
export function fileResponseHeaders(
  mediaType: string,
  filename: string,
  size?: number,
): Record<string, string> {
  const safeType =
    mediaType && mediaType in ALLOWED_UPLOAD_TYPES ? mediaType : "application/octet-stream";
  const disposition = INLINE_SAFE_TYPES.has(safeType) ? "inline" : "attachment";
  const headers: Record<string, string> = {
    "Content-Type": safeType,
    "Content-Disposition": `${disposition}; filename="${safeFilename(filename)}"`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
    "Cache-Control": "private, max-age=300",
  };
  if (size !== undefined) headers["Content-Length"] = String(size);
  return headers;
}
