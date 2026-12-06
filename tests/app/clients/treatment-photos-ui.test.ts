import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

const MANAGER = read(
  "app/(app)/clients/[id]/images/TreatmentImagesManager.tsx",
);
const PAGE = read("app/(app)/clients/[id]/images/page.tsx");
const PROFILE_PAGE = read("app/(app)/clients/[id]/page.tsx");

describe("navigation", () => {
  it("the Photos tab surfaces a link to the images route", () => {
    expect(PROFILE_PAGE).toMatch(/activeTab === "photos"/);
    expect(PROFILE_PAGE).toMatch(/Open treatment photos/);
    expect(PROFILE_PAGE).toMatch(/\/clients\/\$\{client\.id\}\/images/);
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
  it("keeps the accessible native file input with the image MIME allowlist", () => {
    expect(MANAGER).toMatch(/type="file"/);
    expect(MANAGER).toMatch(/accept="image\/jpeg,image\/png,image\/webp"/);
    expect(MANAGER).toContain('className="absolute inset-0 h-full min-h-[44px] w-full cursor-pointer opacity-0 disabled:cursor-wait"');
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
  it("renders a gallery grid with View + Archive actions", () => {
    expect(MANAGER).toMatch(/grid/);
    expect(MANAGER).toMatch(/images\.map/);
    expect(MANAGER).toMatch(/View larger/);
    expect(MANAGER).toMatch(/>\s*Archive\s*</);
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
    expect(MANAGER).toMatch(/archiveTreatmentImageAction/);
    expect(MANAGER).not.toMatch(/createAdminClient|storage\.from\(|getPublicUrl|\.createSignedUrl\(|\.upload\(/);
  });
  it("the manager adds no annotation/drawing/canvas/OCR/AI/Jane", () => {
    expect(MANAGER).not.toMatch(/<canvas|getContext\(|toDataURL|tesseract|createWorker|\bOCR\b/i);
    expect(MANAGER).not.toMatch(/annotat|sketch|drawing/i);
    expect(MANAGER).not.toMatch(/jane\.app|\/thumbs\//i);
  });
});

describe("phone photo acquisition", () => {
  it("offers separate camera and multi-image library inputs through the same upload path", () => {
    expect(MANAGER).toContain("Take photo");
    expect(MANAGER).toMatch(/aria-label="Take a treatment photo"[\s\S]*?capture="environment"[\s\S]*?onChange=\{onPick\}/);
    expect(MANAGER).toMatch(/aria-label="Choose treatment images"[\s\S]*?multiple[\s\S]*?onChange=\{onPick\}/);
    expect(MANAGER).toMatch(/focus-within:outline-2/);
    expect(MANAGER).toMatch(/disabled=\{uploading\}/);
  });
});
