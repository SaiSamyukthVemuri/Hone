import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const MANAGER = read(
  "app/(app)/clients/[id]/images/TreatmentImagesManager.tsx",
) + "\n" + read("app/(app)/clients/[id]/images/PhotoUploadForm.tsx");
const DELETE_BUTTON = read("app/(app)/clients/[id]/images/DeletePhotoButton.tsx");
const PAGE = read("app/(app)/clients/[id]/images/page.tsx");
const PROFILE_PAGE = read("app/(app)/clients/[id]/page.tsx");
describe("navigation", () => {
  it("the Photos tab surfaces a link to the images route", () => {
    expect(PROFILE_PAGE).toMatch(/activeTab === "photos" && photosData && \(\s*<PhotosTab[\s\S]{0,160}clientId=\{client\.id\}/);
    // The Photos tab body moved into PhotosTab.
    const tab = read("app/(app)/clients/[id]/_profile/tabs/PhotosTab.tsx");
    expect(tab).toMatch(/Browse older photos/);
    expect(tab).toMatch(/const imagesHref = `\/clients\/\$\{clientId\}\/images`;/);
  });
  it("keeps the Browse older photos link at the 44px touch floor on every pointer", () => {
    const tab = read("app/(app)/clients/[id]/_profile/tabs/PhotosTab.tsx");
    const link = tab.match(/<PendingLink href=\{imagesHref\}[^>]*>\s*Browse older photos/)?.[0];
    expect(link).toBeDefined();
    expect(link).not.toMatch(/size: "sm"/);
  });
});
describe("page heading + private wording", () => {
  it("heading is 'Treatment Photos' with private-storage wording", () => {
    expect(PAGE).toMatch(/Treatment Photos/);
    expect(PAGE).toMatch(/Stored privately/);
    expect(PAGE).toMatch(/Visible to practitioners in this studio/);
  });
});
describe("styled upload UI", () => {
  it("uses a styled 'Choose image' control + 'Attach image' button", () => {
    expect(MANAGER).toMatch(/Choose image/);
    expect(MANAGER).toMatch(/Attach image/);
  });
  it("shows the selected count and disables Attach until files are chosen", () => {
    expect(MANAGER).toMatch(/\{selectedFiles\.length\} image/);
    expect(MANAGER).toMatch(/selected/);
    expect(MANAGER).toMatch(/disabled=\{selectedFiles\.length === 0\}/);
    expect(MANAGER).toMatch(/pending=\{uploading\}/);
    const BUTTON = readFileSync(
      join(process.cwd(), "components/ui/button.tsx"),
      "utf8",
    );
    expect(BUTTON).toMatch(/disabled=\{disabled \|\| pending\}/);
  });
});
describe("gallery + empty state", () => {
  it("renders a gallery grid with View and confirmed Delete actions", () => {
    expect(MANAGER).toMatch(/grid/);
    expect(MANAGER).toMatch(/images\.map/);
    expect(MANAGER).toMatch(/View larger/);
    expect(MANAGER).toMatch(/<DeletePhotoButton\s+clientId=\{clientId\}\s+imageId=\{img\.id\}/);
    expect(DELETE_BUTTON).toMatch(/>\s*Delete\s*</);
    expect(DELETE_BUTTON).toContain("Delete photo from gallery?");
    expect(DELETE_BUTTON).toContain("onClick={remove}>Delete photo");
  });
  it("renders the empty state when there are no photos", () => {
    expect(MANAGER).toMatch(/No treatment photos yet/);
    expect(MANAGER).toMatch(
      /Attach a photo to keep visual treatment references with this client\./,
    );
  });
});
describe("UI-only: no storage/security change, no annotation/OCR/AI, no exposure", () => {
  it("the manager only calls the existing server actions (no storage internals)", () => {
    expect(MANAGER).toMatch(/uploadTreatmentImageAction/);
    expect(MANAGER).toMatch(/getTreatmentImageSignedUrlAction/);
    expect(DELETE_BUTTON).toContain("await archiveTreatmentImageAction({ clientId, imageId })");
    expect(MANAGER + DELETE_BUTTON).not.toMatch(/createAdminClient|storage\.from\(|getPublicUrl|\.createSignedUrl\(|\.upload\(/);
  });
  it("the manager adds no annotation/drawing/canvas/OCR/AI/Jane", () => {
    expect(MANAGER).not.toMatch(/<canvas|getContext\(|toDataURL|tesseract|createWorker|\bOCR\b/i);
    expect(MANAGER).not.toMatch(/annotat|sketch|drawing/i);
    expect(MANAGER).not.toMatch(/jane\.app|\/thumbs\//i);
  });
});
