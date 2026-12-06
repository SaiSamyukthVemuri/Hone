import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { validateTreatmentImageUpload } from "@/lib/images/treatment-images";

// Multi-file treatment-photo upload. The security-critical SERVER action is
// UNCHANGED — the UI calls it once per file, so every file is independently
// validated, EXIF-stripped, and studio/client/context scoped. vitest env is
// "node" (no DOM) → the UI loop is verified by source pins; the per-file
// validation is unit-tested against the reused validator.
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}
const MGR = read("app/(app)/clients/[id]/images/TreatmentImagesManager.tsx");
// The signer moved into sign-treatment-image.ts (shared with the re-mint route,
// Codex P1 4307807754); the signed-URL surface is both files together.
const ACTION =
  read("app/(app)/clients/[id]/images/actions.ts") + "\n" + read("app/(app)/clients/[id]/images/sign-treatment-image.ts");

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

describe("UI: multi-select + per-file processing (no all-or-nothing, no silent loss)", () => {
  it("the file input allows multiple", () => {
    expect(MGR).toMatch(/type="file"[\s\S]*?multiple/);
  });
  it("onPick reads ALL chosen files", () => {
    // Each picked file gets its upload id once, here (Codex P2 on #1951).
    expect(MGR).toMatch(/setSelectedFiles\(selectUploads\(Array\.from\(e\.target\.files \?\? \[\]\), \(\) => crypto\.randomUUID\(\)\)\)/);
  });
  // The per-file loop moved to lib/images/upload-batch.ts (HON-43 retry); its
  // behaviour (per-file validation, one failure never blocks the rest, thrown
  // uploads caught, failed files kept for retry) is exercised directly in
  // tests/lib/images/upload-batch.test.ts. Here: the screen uses it, one file
  // per action call, with the shared validator.
  it("each file is validated per-file, then uploaded on its OWN action call (one file per call)", () => {
    expect(MGR).toMatch(/await runUploadBatch\(\{\s*files,\s*validate: validateTreatmentImageUpload,/);
    expect(MGR).toMatch(/return uploadTreatmentImageAction\(fd\)/);
    expect(MGR).toMatch(/fd\.set\("file", file\.file\)/);
    expect(MGR).toMatch(/fd\.set\("uploadId", file\.uploadId\)/);
  });
  it("per-file results stay visible, and failed files stay selected for retry", () => {
    expect(MGR).toMatch(/onProgress: setFileResults/);
    expect(MGR).toMatch(/fileResults\.map/);
    expect(MGR).toMatch(/✓ Uploaded/);
    expect(MGR).toMatch(/✗ /);
    expect(MGR).toMatch(/setSelectedFiles\(outcome\.retry\)/);
  });
  it("the whole batch shares ONE validated context (client / session / area)", () => {
    expect(MGR).toMatch(/const context: Record<string, string> = \{ clientId \}/);
    expect(MGR).toMatch(/context\.sessionBlockId = ctxBlockId/);
  });
  it("a single-file selection still works via the same loop (loop of one)", () => {
    expect(MGR).toMatch(/selectedFiles\.length === 1 \? "" : "s"/);
    expect(MGR).toMatch(/selectedFiles\.length === 0/); // button disabled rule
  });
});

describe("security invariants preserved (server action UNCHANGED)", () => {
  it("the upload action still validates + EXIF-strips + studio/client scopes each file", () => {
    expect(ACTION).toMatch(/validateTreatmentImageUpload/);
    expect(ACTION).toMatch(/sanitizeTreatmentImage/);
    expect(ACTION).toMatch(/getCurrentPractitionerWithStudio/);
    expect(ACTION).toMatch(/buildTreatmentImagePath/); // studio/client scoped path
    expect(ACTION).toMatch(/treatment_images/);
    expect(ACTION).toMatch(/insert/);
  });
  it("the action is single-file (get, not getAll) — the UI loops it per file", () => {
    expect(ACTION).toMatch(/formData\.get\("file"\)/);
    expect(ACTION).not.toMatch(/formData\.getAll\("file"\)/);
  });
  it("no payment/email/SMS touched by the UI change", () => {
    expect(MGR).not.toMatch(/stripe|sendEmail|twilio|sendSms/i);
  });
});
