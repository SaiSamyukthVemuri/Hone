// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { photoDetailsFromRow } from "@/app/(app)/clients/[id]/images/photo-details";

const upload = vi.hoisted(() => vi.fn<(form: FormData) => Promise<{ ok: true }>>().mockResolvedValue({ ok: true }));
const saveDetails = vi.hoisted(() => vi.fn<() => Promise<{ ok: true }>>());
const saveStage = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({
  uploadTreatmentImageAction: upload,
  getTreatmentImageSignedUrlAction: vi.fn(async () => ({ ok: true, url: "https://storage.invalid/full.jpg" })),
  updateTreatmentImageDetailsAction: saveDetails,
  setTreatmentImageCaptureStageAction: saveStage,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { PhotoUploadForm } = await import("@/app/(app)/clients/[id]/images/PhotoUploadForm");
const { TreatmentImagesManager } = await import("@/app/(app)/clients/[id]/images/TreatmentImagesManager");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
function mount(content: ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(content));
}
function change(select: HTMLSelectElement, value: string) {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  upload.mockClear();
  saveDetails.mockReset();
  saveStage.mockClear();
});

const galleryPhoto = {
  id: "photo-a", clientScope: true, visitPhoto: false, captureStage: null, sessionDate: null,
  createdAt: "2026-11-17T12:00:00Z", previewUrl: "https://storage.invalid/photo.jpg", thumbUrl: null,
  scopeLabel: "Client photo", areaLabel: "Cheek · Left", note: null,
  details: photoDetailsFromRow({ photo_area: "Cheek", photo_side: "left" }), history: null,
};

it.each(["before", "after"])("keeps a per-photo Unlabelled choice with a %s batch label", async (batchStage) => {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:synthetic-photo"; }
    static revokeObjectURL() {}
  });
  mount(createElement(PhotoUploadForm, { clientId: "client-a", sessionOptions: [{
    id: "visit-a", startedAt: "2026-11-17T12:00:00Z", recordStatus: "draft", blocks: [],
  }] }));
  act(() => host.querySelector<HTMLInputElement>('input[name="contextKind"][value="session"]')!.click());
  change(host.querySelector("select")!, "visit-a");
  act(() => host.querySelector<HTMLInputElement>(`input[name="captureStage"][value="${batchStage}"]`)!.click());
  const fileInput = host.querySelector<HTMLInputElement>('input[type="file"][name="file"]')!;
  const files = ["unlabelled.png", "default.png", "titled.png"].map((name) => new File(["synthetic"], name, { type: "image/png" }));
  act(() => {
    Object.defineProperty(fileInput, "files", { value: files });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const [first, , third] = host.querySelectorAll<HTMLElement>('[aria-label="Selected photos"] [role="listitem"]');
  const unlabelled = first.querySelector("select")!;
  expect(unlabelled.value).toBe("attachment");
  change(unlabelled, "");
  const title = third.querySelector<HTMLInputElement>("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(title, "Gallery title");
    title.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

  const forms = new Map(upload.mock.calls.map(([form]) => [(form.get("file") as File).name, form]));
  expect(forms.size).toBe(3);
  expect(forms.get("unlabelled.png")?.get("photoKind")).toBe("");
  expect(forms.get("unlabelled.png")?.has("captureStage")).toBe(false);
  expect(forms.get("default.png")?.get("captureStage")).toBe(batchStage);
  expect(forms.get("titled.png")?.get("photoTitle")).toBe("Gallery title");
  expect(forms.get("titled.png")?.get("photoKind")).toBe(batchStage);
});

it("updates the open preview from refreshed gallery details, including a cleared label", async () => {
  const view = (areaLabel: string | null) => createElement(TreatmentImagesManager, { clientId: "client-a", images: [{ ...galleryPhoto, areaLabel }] });
  mount(view(galleryPhoto.areaLabel));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="View larger treatment photo"]')!.click());
  const preview = () => host.querySelector('[role="dialog"]')!;
  expect(preview().textContent).toContain("Cheek · Left");
  act(() => root.render(view("Jaw · Right")));
  expect(preview().textContent).toContain("Jaw · Right");
  expect(preview().textContent).not.toContain("Cheek · Left");
  act(() => root.render(view(null)));
  expect(preview().textContent).not.toMatch(/Jaw · Right|Cheek · Left/);
});

it("keeps the original opener focused when a pending preview note reaches the gallery", async () => {
  let release!: () => void;
  saveDetails.mockReturnValueOnce(new Promise((resolve) => { release = () => resolve({ ok: true }); }));
  const view = (note: string | null, previewUrl: string) => createElement(TreatmentImagesManager, {
    clientId: "client-a", images: [{ ...galleryPhoto, note, previewUrl, details: { ...galleryPhoto.details, note: note ?? "" } }],
  });
  mount(view(null, galleryPhoto.previewUrl));
  const opener = host.querySelector<HTMLButtonElement>('button[aria-label="View larger treatment photo"]')!;
  await act(async () => { opener.focus(); opener.click(); });
  const dialog = host.querySelector('[role="dialog"]')!;
  const edit = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Edit photo details");
  expect(edit).toBeDefined();
  act(() => edit!.click());
  const note = dialog.querySelector("textarea")!;
  const value = "Saved before preview close";
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, value);
    note.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(saveDetails).toHaveBeenCalledWith({ clientId: "client-a", imageId: galleryPhoto.id,
    details: { ...galleryPhoto.details, note: value }, started: expect.objectContaining({ title: galleryPhoto.details.title }) });
  act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(opener);
  const refreshed = "https://storage.invalid/renewed-photo.jpg";
  await act(async () => release());
  act(() => root.render(view(value, refreshed)));
  expect(host.textContent).toContain(value);
  expect(opener.querySelector("img")?.getAttribute("src")).toBe(refreshed);
  expect(document.activeElement).toBe(opener);
});

it("offers Clear label for a visit photo set to Other in the details editor", async () => {
  mount(createElement(TreatmentImagesManager, { clientId: "client-a", images: [{
    ...galleryPhoto, clientScope: false, visitPhoto: true, captureStage: "other",
    details: { ...galleryPhoto.details, kind: "other" },
  }] }));
  const control = host.querySelector('[data-testid="capture-stage"]')!;
  expect(control.querySelector('[data-testid="capture-stage-badge"]')?.textContent).toBe("Other");
  await act(async () => control.querySelector<HTMLButtonElement>('[data-stage-button="clear"]')!.click());
  expect(saveStage).toHaveBeenCalledWith({ imageId: galleryPhoto.id, clientId: "client-a", stage: null });
});

it("carries pre-selection details to just the first photo and submits separate visible notes", async () => {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:synthetic-photo"; }
    static revokeObjectURL() {}
  });
  mount(createElement(PhotoUploadForm, { clientId: "client-a" }));
  function fill(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  fill(host.querySelector<HTMLInputElement>("input:not([type])")!, "Day one");
  fill(host.querySelector("textarea")!, "Left cheek");
  const picker = host.querySelector<HTMLInputElement>('input[name="file"]')!;
  act(() => {
    const files = ["left.png", "right.png"].map((name) => new File(["synthetic"], name, { type: "image/png" }));
    Object.defineProperty(picker, "files", { value: files });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const [first, second] = host.querySelectorAll("textarea");
  expect(first.closest("details:not([open])")).toBeNull();
  expect(first.value).toBe("Left cheek");
  expect(second.value).toBe("");
  fill(second, "Right cheek");
  await act(async () => { host.querySelector("form")!.requestSubmit(); });
  expect(upload.mock.calls.map(([form]) => [form.get("photoTitle"), form.get("photoNote")])).toEqual([
    ["Day one", "Left cheek"], ["", "Right cheek"],
  ]);
  expect(host.querySelector("textarea")!.value).toBe("");
});
