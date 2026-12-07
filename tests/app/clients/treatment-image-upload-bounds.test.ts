import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  validateTreatmentImageUpload,
} from "@/lib/images/treatment-images";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const ACTIONS = read("app/(app)/clients/[id]/images/actions.ts");
describe("validateTreatmentImageUpload bounds the byte length (applied to buffered bytes)", () => {
  const CT = "image/jpeg";
  it("rejects a non-finite length", () => {
    const r = validateTreatmentImageUpload({ contentType: CT, sizeBytes: Number.NaN });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("Image file is empty.");
  });
});
describe("upload action: pre/post-buffer byte-length guards + ordering", () => {
  const idxFileSizeValidate = ACTIONS.indexOf("sizeBytes: file.size");
  const idxArrayBuffer = ACTIONS.indexOf("await file.arrayBuffer()");
  const idxBufferValidate = ACTIONS.indexOf("sizeBytes: inputBytes.byteLength");
  const idxSanitize = ACTIONS.indexOf("await sanitizeTreatmentImage({");
  const idxOutputCap = ACTIONS.indexOf(
    "sanitized.bytes.byteLength > TREATMENT_IMAGE_MAX_BYTES",
  );
  const idxUpload = ACTIONS.indexOf(".upload(storagePath, sanitized.bytes");
  it("validates file.size BEFORE arrayBuffer()", () => {
    expect(idxFileSizeValidate).toBeGreaterThan(-1);
    expect(idxArrayBuffer).toBeGreaterThan(-1);
    expect(idxFileSizeValidate).toBeLessThan(idxArrayBuffer);
  });
  it("re-validates the buffered byteLength AFTER arrayBuffer() and BEFORE the sanitizer", () => {
    expect(idxBufferValidate).toBeGreaterThan(idxArrayBuffer);
    expect(idxBufferValidate).toBeLessThan(idxSanitize);
  });
  it("caps the SANITIZED output length BEFORE the storage upload", () => {
    expect(idxOutputCap).toBeGreaterThan(idxSanitize);
    expect(idxUpload).toBeGreaterThan(-1);
    expect(idxOutputCap).toBeLessThan(idxUpload);
  });
  it("regression: real instanceof File guard, no public URL, no withMetadata", () => {
    expect(ACTIONS).toMatch(/file instanceof File/);
    expect(ACTIONS).not.toMatch(/getPublicUrl/);
    expect(ACTIONS).not.toMatch(/withMetadata/);
  });
});
