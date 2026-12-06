import { describe, expect, it } from "vitest";
import { validateTreatmentImageUpload } from "@/lib/images/treatment-images";
describe("per-file validation (same rules on client + server)", () => {
  it("accepts jpeg/png/webp within the 15MB limit", () => {
    for (const ct of ["image/jpeg", "image/png", "image/webp"]) {
      expect(validateTreatmentImageUpload({ contentType: ct, sizeBytes: 1000 }).ok).toBe(true);
    }
  });
  it("rejects an unsupported type (per file)", () => {
    expect(validateTreatmentImageUpload({ contentType: "application/pdf", sizeBytes: 1000 }).ok).toBe(false);
    expect(validateTreatmentImageUpload({ contentType: "image/gif", sizeBytes: 1000 }).ok).toBe(false);
  });
  it("rejects an oversized (>15MB) or empty file (per file)", () => {
    expect(validateTreatmentImageUpload({ contentType: "image/jpeg", sizeBytes: 16 * 1024 * 1024 }).ok).toBe(false);
    expect(validateTreatmentImageUpload({ contentType: "image/jpeg", sizeBytes: 0 }).ok).toBe(false);
  });
});
