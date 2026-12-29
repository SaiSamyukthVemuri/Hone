import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getTreatmentImageSignedUrlAction, uploadTreatmentImageAction } from "@/app/(app)/clients/[id]/images/actions";

const sharpLoaded = vi.hoisted(() => vi.fn());
vi.mock("sharp", (importOriginal) => {
  sharpLoaded();
  return importOriginal<typeof import("sharp")>();
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ studio: { id: "studio" } }),
}));
const upload = vi.fn(async () => ({ error: null }));
const rpc = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    storage: { from: () => ({ upload, createSignedUrl: async () => ({ data: { signedUrl: "signed" } }) }) },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc,
    from(table: string) {
      const data = table === "clients" ? { id: "client" } : {
        studio_id: "studio",
        client_id: "client",
        storage_bucket: "treatment-images",
        storage_path: "studio/client/photo.jpg",
      };
      return {
        select() { return this; },
        eq() { return this; },
        is() { return this; },
        maybeSingle: async () => ({ data, error: null }),
      };
    },
  }),
}));

it("signs without loading Sharp and rejects a truncated JPEG before any write", async () => {
  expect(await getTreatmentImageSignedUrlAction({ imageId: "photo" })).toEqual({ ok: true, url: "signed" });
  expect(sharpLoaded).not.toHaveBeenCalled();

  const form = new FormData();
  form.set("clientId", "client");
  form.set("uploadId", "a6e2dde4-1903-43ae-8ada-5c53eb2c1029");
  form.set("file", new File([Uint8Array.of(0xff, 0xd8, 0xff)], "photo.jpg", { type: "image/jpeg" }));
  expect(await uploadTreatmentImageAction(form)).toEqual({ ok: false, error: "Upload a valid JPEG, PNG, or WebP image." });
  expect(sharpLoaded).toHaveBeenCalledOnce();
  expect(upload).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const ACTIONS = read("app/(app)/clients/[id]/images/actions.ts");
const SANITIZE = read("lib/images/treatment-image-sanitize.ts");
describe("upload action uses the sanitized output", () => {
  it("calls sanitizeTreatmentImage with the decoded bytes + declared type", () => {
    expect(ACTIONS).toContain('const { sanitizeTreatmentImage } = await import("@/lib/images/treatment-image-sanitize")');
    expect(ACTIONS).toMatch(/sanitizeTreatmentImage\(\{\s*bytes: inputBytes,\s*declaredContentType: valid\.contentType/);
  });
  it("rejects an invalid image BEFORE any storage upload", () => {
    expect(ACTIONS).toMatch(/if \(!sanitized\.ok\) return \{ ok: false, error: sanitized\.error \}/);
    const gate = ACTIONS.indexOf("sanitizeTreatmentImage(");
    const upload = ACTIONS.indexOf(".upload(");
    expect(gate).toBeGreaterThan(-1);
    expect(upload).toBeGreaterThan(gate);
  });
  it("uploads the SANITIZED bytes + sanitized content type (not the raw file)", () => {
    expect(ACTIONS).toMatch(/\.upload\(storagePath, sanitized\.bytes, \{\s*contentType: sanitized\.contentType/);
    expect(ACTIONS).not.toMatch(/\.upload\(storagePath, body,/);
  });
  it("builds the path + stores metadata from the sanitized output", () => {
    expect(ACTIONS).toMatch(/contentType: sanitized\.contentType,/);
    expect(ACTIONS).toMatch(/content_type: sanitized\.contentType,/);
    expect(ACTIONS).toMatch(/size_bytes: sanitized\.bytes\.length,/);
  });
});
describe("sanitizer is server-side, format-restricted, metadata-stripping", () => {
  it("is a server-only sharp module", () => {
    expect(SANITIZE).toMatch(/import "server-only"/);
    expect(SANITIZE).toMatch(/import sharp from "sharp"/);
  });
  it("guards against decompression bombs (limitInputPixels)", () => {
    expect(SANITIZE).toMatch(/limitInputPixels/);
  });
  it("only outputs jpeg/png/webp and requires detected == declared", () => {
    expect(SANITIZE).toMatch(/jpeg:\s*"image\/jpeg"/);
    expect(SANITIZE).toMatch(/png:\s*"image\/png"/);
    expect(SANITIZE).toMatch(/webp:\s*"image\/webp"/);
    expect(SANITIZE).toMatch(/detectedType !== input\.declaredContentType/);
  });
  it("never logs bytes / uses a single generic error", () => {
    expect(SANITIZE).not.toMatch(/console\./);
    expect(SANITIZE).toMatch(/Upload a valid JPEG, PNG, or WebP image\./);
  });
});
describe("no public exposure (unchanged from PR #271–#276)", () => {
  it("signed URLs are not persisted; no raw path rendered in the manager", () => {
    expect(ACTIONS).not.toMatch(/signed_url|preview_url|public_url/);
    const manager = read("app/(app)/clients/[id]/images/TreatmentImagesManager.tsx");
    expect(manager).not.toMatch(/storage_path|storage_bucket/);
  });
  it("adds no OCR/AI/annotation/comparison", () => {
    for (const src of [ACTIONS, SANITIZE]) {
      expect(src).not.toMatch(/tesseract|\bOCR\b|annotat|sketch|side-by-side/i);
    }
  });
});
