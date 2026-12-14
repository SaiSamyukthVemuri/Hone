import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buttonClasses } from "@/components/ui/button";
const ROOT = process.cwd();
const DIRECTORY = "app/(app)/clients/[id]/images";
const read = (file = "TreatmentImagesManager.tsx") => readFileSync(join(ROOT, DIRECTORY, file), "utf8");
const MANAGER = "TreatmentImagesManager.tsx";
const UPLOAD = "PhotoUploadForm.tsx";
const NOTE = "PhotoNoteEditor.tsx";
describe("UI-01J: short controls are on the primitive", () => {
  it.each([[MANAGER, 2], ["DeletePhotoButton.tsx", 3], [UPLOAD, 2], [NOTE, 3]] as const)("%s uses the shared button for all %i controls", (file, count) => {
    const src = read(file);
    expect((src.match(/<Button\b/g) ?? []).length).toBe(count);
    expect((src.match(/<\/Button>/g) ?? []).length).toBe(count);
  });
  it.each([MANAGER, UPLOAD, NOTE])("%s leaves no hand-rolled short recipe or focus indicator", (file) => {
    const src = read(file);
    expect(src).not.toMatch(/px-3 py-1\b(?![.\d])/);
    expect(src).not.toMatch(/className="rounded-md bg-neutral-900 px-4 py-2/);
    expect(src).not.toMatch(/className="text-neutral-500 underline/);
    expect(src).not.toMatch(/focus-visible:/);
    expect(src).not.toMatch(/outline-none/);
  });
  it("uses the same upload and note controls in the gallery and client profile", () => {
    expect(read(MANAGER)).toMatch(/<PhotoUploadForm\b/);
    expect(read(MANAGER)).toMatch(/<PhotoNoteEditor\b/);
    const profile = readFileSync(join(ROOT, DIRECTORY, "../_profile/tabs/PhotosTab.tsx"), "utf8");
    expect(profile).toMatch(/<PhotoUploadForm\b/);
    expect(profile).toMatch(/<PhotoManagementControls\b/);
    expect(read("PhotoManagementControls.tsx")).toMatch(/<PhotoDetailsEditor\b/);
    expect(read(MANAGER)).toMatch(/<PhotoDetailsEditor\b/);
  });
});
describe("UI-01J: the thumbnail wrapper is deliberately NOT converted", () => {
  it("keeps its plain <button> around the <img>", () => {
    const src = read();
    expect((src.match(/<button\b/g) ?? []).length).toBe(0);
    const cell = readFileSync(join(ROOT, "app/(app)/clients/[id]/images/GridPhoto.tsx"), "utf8");
    expect((cell.match(/<button\b/g) ?? []).length).toBe(1);
    expect(cell).toMatch(/className="block overflow-hidden rounded-md"/);
    expect(cell).toMatch(/aria-label="View larger treatment photo"/);
  });
});
describe("UI-01J: intent and behaviour preserved", () => {
  it("Archive reports in-flight through the primitive, per image", () => {
    expect(read()).toContain("<DeletePhotoButton");
    const src = read("DeletePhotoButton.tsx");
    expect(src).toContain("pending={pending}");
    expect(src).toContain('busyLabel="Deleting…"');
  });
  it("the upload submit keeps its count-aware label AND gains a busy label", () => {
    const src = read(UPLOAD);
    expect(src).toMatch(/busyLabel="Uploading…"/);
    expect(src).toMatch(/Attach \$\{selectedFiles\.length\} images/);
    expect(src).toMatch(/"Attach image"/);
    expect(src).toMatch(/type="submit"/);
    expect(src).toMatch(/disabled=\{selectedFiles\.length === 0\}/);
  });
  it("note save/cancel keep their emphasis and their pending gate", () => {
    const src = read(NOTE);
    expect(src).toMatch(/variant="primary"[\s\S]{0,120}busyLabel="Saving…"/);
    expect(src).toMatch(/variant="secondary"[\s\S]{0,80}disabled=\{pending\}/);
  });
  it("View larger stays underlined and Delete uses a labelled button", () => {
    expect((read().match(/className="underline"/g) ?? []).length).toBe(1);
    expect(read("DeletePhotoButton.tsx")).toContain("aria-label={`Delete");
  });
  it("the close-preview control keeps its accessible name and shrink-0", () => {
    const src = read();
    expect(src).toMatch(/aria-label="Close preview"/);
    expect(src).toMatch(/className="shrink-0"/);
  });
});
describe("FETT photos: the remaining photo controls reach the floor", () => {
  it.each([
    ["Choose images", "Choose treatment images", "file"],
    ["Take photo", "Take a treatment photo", "cameraFile"],
  ])("the %s native file target inherits the shared 44px floor", (text, accessibleName, name) => {
    const pickers = [...read(UPLOAD).matchAll(/<label\b([^>]*?)>\s*(Take photo|Choose images)\s*<input\b([^>]*?)\/>\s*<\/label>/g)];
    const picker = pickers.find((match) => match[2] === text);
    expect(picker, `the ${text} label/input pair`).toBeDefined();
    const label = picker![1];
    const input = picker![3];
    const classes = label.match(/className=\{buttonClasses\(\{ className: "([^"]*)" \}\)\}/);
    expect(classes, "label uses the actual shared button class recipe").toBeTruthy();
    expect(classes![1]).toContain("min-h-[44px]");
    const cls = buttonClasses({ className: classes![1] });
    for (const required of ["min-h-[44px]", "inline-flex", "items-center", "relative", "focus-within:outline-2"]) {
      expect(cls).toContain(required);
    }
    expect(input).toContain('type="file"');
    expect(input).toContain(`name="${name}"`);
    expect(input).toContain(`aria-label="${accessibleName}"`);
    expect(input).toContain('className="absolute inset-0 h-full min-h-[44px] w-full cursor-pointer opacity-0 disabled:cursor-wait"');
    expect(input).toContain("disabled={uploading}");
    expect(input).toContain("onChange={onPick}");
  });
  it("each attach-as radio row is a 44px flex target", () => {
    const src = read(UPLOAD);
    const row = src.match(/<label\s+key=\{value\}\s+className="([^"]*)"/);
    expect(row, "the radio row label").toBeTruthy();
    const cls = (row as RegExpMatchArray)[1];
    expect(cls).toContain("min-h-[44px]");
    expect(cls).toMatch(/(^|\s)flex(\s|$)/);
  });
  it("both the session and the treatment-area selects carry the floor", () => {
    const selects = [...read(UPLOAD).matchAll(/<select[\s\S]*?className="([^"]*)"/g)].map((m) => m[1]);
    expect(selects).toHaveLength(2);
    for (const cls of selects) expect(cls).toContain("min-h-[44px]");
  });
});
describe("FETT photos: editable note touch floor", () => {
  it("the note textarea has an explicit 44px minimum", () => {
    const textarea = read(NOTE).match(/<textarea[\s\S]*?className="([^"]*)"/);
    expect(textarea, "editable photo note").toBeTruthy();
    expect(textarea![1]).toContain("min-h-[44px]");
  });
});
